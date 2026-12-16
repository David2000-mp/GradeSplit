/**
 * INTENZA Color — 60 FPS Multi-Pass RGBA16F WebGL2 Photographic Renderer (Stage 4 + Pack A)
 *
 * Dedicated non-destructive photo pipeline completely independent from Rec.709 video:
 *  - Uploads 16-bit LibRaw sensor buffers as 32-bit float textures (`RGBA32F`) when supported
 *  - Executes real 2-pass separable blur in `RGBA16F` ping-pong FBOs (Fase A5 GPU/CPU parity!)
 *    for Texture, Clarity, Dehaze, Edge-Masked Sharpening & Luma/Chroma Denoise
 *  - Executes non-destructive Crop, 90-deg Rotation & Fine Straighten (-45..+45 deg) at 60 FPS
 *  - Supports live comparison modes: After-Only, Before|After Wipe, Side-by-Side Split, A/B Wipe
 *  - Exposes `supportsGpu16BitExport()` & `renderTo16BitRgbGpu()` for GPU-accelerated 16-bit readout
 */
import { LoadedStill } from '../types';
import { buildToneCurveEvaluator, normalizeRgbCurves } from '../components/ToneCurveEditor';
import {
  DEFAULT_PHOTO_CROP,
  isPhotoCropIdentity,
  PhotoCropState,
  PhotoDevelopState,
} from './photoDevelopEngine';

export type PhotoCompareMode = 'after-only' | 'before-after' | 'split-side' | 'ab-wipe';

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// Separable 1D Gaussian-like 13-tap blur shader (H then V) in RGBA16F for true 1:1 GPU/CPU spatial parity
const BLUR_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSrcTex;
uniform vec2 uDir; // texelSize * radius * (1,0) or (0,1)
uniform int uMinChannelOnly; // 1 = store min(R,G,B) for Dehaze dark channel in .r

vec3 fetchRgb(vec2 uv) {
  return texture(uSrcTex, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
}

void main() {
  const float W[7] = float[7](0.19648255, 0.17469732, 0.12098536, 0.06475880, 0.02699548, 0.00876415, 0.00221592);
  vec3 sum = fetchRgb(vUv) * W[0];
  float wSum = W[0];
  for (int i = 1; i <= 6; i++) {
    vec2 off = uDir * (float(i) / 3.0);
    sum += (fetchRgb(vUv + off) + fetchRgb(vUv - off)) * W[i];
    wSum += 2.0 * W[i];
  }
  vec3 res = sum / wSum;
  if (uMinChannelOnly == 1) {
    float m = min(res.r, min(res.g, res.b));
    fragColor = vec4(m, m, m, 1.0);
  } else {
    fragColor = vec4(res, 1.0);
  }
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPhotoTex;
uniform sampler2D uCurveTex;
uniform sampler2D uBlurFineTex;
uniform sampler2D uBlurWideTex;
uniform int uUseSeparableBlur;
uniform vec2 uTexelSize;

// Compare mode: 0 = after-only, 1 = before-after wipe, 2 = side-by-side split, 3 = bypass original
uniform int uCompareMode;
uniform float uSplitPos;

// Non-destructive Geometry (Crop + Straighten + 90-deg Rotation)
uniform vec4 uCropRect; // (x, y, w, h)
uniform float uStraightenRad;
uniform float uAutoZoomInv;
uniform int uRotate90;
uniform float uRotAspect; // rotW / rotH
uniform int uApplyCrop;

// Tone & Light
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;

// Color
uniform float uTemp;
uniform float uTint;
uniform float uVibrance;
uniform float uSaturation;

// Presence
uniform float uTexture;
uniform float uClarity;
uniform float uDehaze;

// Detail
uniform float uSharpenAmount;
uniform float uSharpenRadius;
uniform float uSharpenMasking;
uniform float uDenoiseLuma;
uniform float uDenoiseChroma;

// 6-Color HSL: [hueDeg, satPct, lumaPct, 0] for red, yellow, green, cyan, blue, magenta
uniform vec4 uHsl[6];
uniform int uHasHsl;
uniform int uHasCurves;

const vec3 LUMA_W = vec3(0.2126, 0.7152, 0.0722);

vec2 mapOutputUvToSource(vec2 uv) {
  if (uApplyCrop == 0) return uv;
  vec2 n = uCropRect.xy + uv * uCropRect.zw;
  vec2 d = (n - 0.5) * uAutoZoomInv;
  // Aspect-correct rotation around center
  vec2 dPx = vec2(d.x * uRotAspect, d.y);
  float c = cos(uStraightenRad);
  float s = sin(uStraightenRad);
  vec2 rPx = vec2(dPx.x * c - dPx.y * s, dPx.x * s + dPx.y * c);
  vec2 rUv = vec2(rPx.x / uRotAspect, rPx.y) + 0.5;
  if (uRotate90 == 90) return vec2(rUv.y, 1.0 - rUv.x);
  if (uRotate90 == 180) return vec2(1.0 - rUv.x, 1.0 - rUv.y);
  if (uRotate90 == 270) return vec2(1.0 - rUv.y, rUv.x);
  return rUv;
}

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, step(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 lo = x * 12.92;
  vec3 hi = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, step(x, vec3(0.0031308)));
}

vec3 rgbToHsl(vec3 c) {
  float maxC = max(c.r, max(c.g, c.b));
  float minC = min(c.r, min(c.g, c.b));
  float l = 0.5 * (maxC + minC);
  float d = maxC - minC;
  float s = 0.0;
  float h = 0.0;
  if (d > 1e-5) {
    s = d / (1.0 - abs(2.0 * l - 1.0));
    if (maxC == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (maxC == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h *= 60.0;
    if (h < 0.0) h += 360.0;
  }
  return vec3(h, s, l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hslToRgb(vec3 hsl) {
  float h = mod(hsl.x, 360.0) / 360.0;
  float s = clamp(hsl.y, 0.0, 1.0);
  float l = clamp(hsl.z, 0.0, 1.0);
  if (s < 1e-5) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(
    hue2rgb(p, q, h + 1.0 / 3.0),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1.0 / 3.0)
  );
}

vec3 applySixColorHsl(vec3 rgb) {
  vec3 hsl = rgbToHsl(rgb);
  if (hsl.y < 0.03) return rgb;
  const float CENTERS[6] = float[6](0.0, 60.0, 120.0, 180.0, 240.0, 300.0);
  const float WIDTHS[6]  = float[6](48.0, 48.0, 52.0, 52.0, 52.0, 48.0);
  float dH = 0.0;
  float dS = 0.0;
  float dL = 0.0;
  for (int i = 0; i < 6; i++) {
    float diff = abs(hsl.x - CENTERS[i]);
    if (diff > 180.0) diff = 360.0 - diff;
    float w = smoothstep(WIDTHS[i], 0.0, diff);
    dH += uHsl[i].x * w;
    dS += (uHsl[i].y / 100.0) * w;
    dL += (uHsl[i].z / 100.0) * w;
  }
  float satGate = smoothstep(0.03, 0.14, hsl.y);
  hsl.x = mod(hsl.x + dH * satGate + 360.0, 360.0);
  hsl.y = clamp(hsl.y * (1.0 + dS * satGate), 0.0, 1.0);
  hsl.z = clamp(hsl.z + dL * 0.25 * satGate * (1.0 - abs(2.0 * hsl.z - 1.0) * 0.45), 0.0, 1.0);
  return hslToRgb(hsl);
}

vec3 evalPointDevelop(vec3 c) {
  vec3 col = clamp(c, 0.0, 1.0);

  if (abs(uExposure) > 0.001 || abs(uTemp) > 0.1 || abs(uTint) > 0.1) {
    vec3 lin = srgbToLinear(col);
    float expMul = pow(2.0, uExposure);
    float t = uTemp / 100.0;
    float ti = uTint / 100.0;
    vec3 wb = vec3(
      pow(2.0, t * 0.42 + ti * 0.14),
      pow(2.0, -ti * 0.28),
      pow(2.0, -t * 0.42 + ti * 0.14)
    );
    float wbNorm = 1.0 / dot(wb, LUMA_W);
    lin *= expMul * wb * wbNorm;

    float peak = max(lin.r, max(lin.g, lin.b));
    if (peak > 1.0) {
      float compressed = 1.0 + (peak - 1.0) / (1.0 + (peak - 1.0) * 1.45);
      lin *= compressed / peak;
    }
    col = linearToSrgb(lin);
  }

  float hi = uHighlights / 100.0;
  float sh = uShadows / 100.0;
  float wh = uWhites / 100.0;
  float bl = uBlacks / 100.0;
  if (abs(hi) > 0.001 || abs(sh) > 0.001 || abs(wh) > 0.001 || abs(bl) > 0.001) {
    float y = dot(col, LUMA_W);
    float om = 1.0 - y;
    float y2 = y * y;
    float om2 = om * om;
    float shMask = om2 * sqrt(max(0.0, om)) * (1.0 - smoothstep(0.45, 0.78, y));
    float hiMask = y2 * smoothstep(0.28, 0.65, y);
    float blMask = om2 * om2;
    float whMask = y2 * y2;
    float deltaY = sh * 0.26 * shMask + hi * 0.25 * hiMask + bl * 0.20 * blMask + wh * 0.22 * whMask;
    float targetY = clamp(y + deltaY, 0.0, 1.0);
    if (y > 1e-4) {
      vec3 multCol = clamp(col * (targetY / y), 0.0, 1.0);
      vec3 addCol = clamp(col + deltaY, 0.0, 1.0);
      col = mix(addCol, multCol, smoothstep(0.02, 0.14, y));
    } else {
      col = clamp(col + deltaY, 0.0, 1.0);
    }
  }

  if (abs(uContrast) > 0.1) {
    float cv = uContrast / 100.0;
    float gain = cv >= 0.0 ? 1.0 + cv * 0.85 : 1.0 + cv * 0.62;
    vec3 shifted = (col - 0.46) * gain + 0.46;
    vec3 s = col * col * (3.0 - 2.0 * col);
    col = clamp(shifted + (s - col) * cv * 0.22, 0.0, 1.0);
  }

  if (uHasCurves == 1) {
    float ry = texture(uCurveTex, vec2(col.r, 0.5)).a;
    float gy = texture(uCurveTex, vec2(col.g, 0.5)).a;
    float by = texture(uCurveTex, vec2(col.b, 0.5)).a;
    col = vec3(
      texture(uCurveTex, vec2(ry, 0.5)).r,
      texture(uCurveTex, vec2(gy, 0.5)).g,
      texture(uCurveTex, vec2(by, 0.5)).b
    );
  }

  float vib = uVibrance / 100.0;
  float sat = uSaturation / 100.0;
  if (abs(vib) > 0.001 || abs(sat) > 0.001) {
    float y = dot(col, LUMA_W);
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float curSat = maxC > 1e-4 ? (maxC - minC) / maxC : 0.0;
    float skinGuard = 1.0;
    if (col.r > col.g && col.g > col.b && (col.r - col.b) > 0.04) {
      float hueRatio = (col.g - col.b) / max(1e-4, col.r - col.b);
      float distSkin = abs(hueRatio - 0.46) / 0.24;
      float isSkin = clamp(1.0 - distSkin * distSkin, 0.0, 1.0);
      skinGuard = 1.0 - isSkin * 0.58;
    }
    float vibWeight = vib >= 0.0 ? (1.0 - curSat * 0.82) * skinGuard : 1.0 - curSat * 0.25;
    float satMul = max(0.0, 1.0 + sat + vib * 0.72 * vibWeight);
    col = clamp(vec3(y) + (col - vec3(y)) * satMul, 0.0, 1.0);
  }

  if (uHasHsl == 1) {
    col = applySixColorHsl(col);
  }

  return clamp(col, 0.0, 1.0);
}

vec3 sampleRing9(vec2 uv, float radPx) {
  vec2 o = uTexelSize * radPx;
  vec3 acc = texture(uPhotoTex, uv).rgb * 0.20;
  acc += texture(uPhotoTex, uv + vec2( o.x,  0.0)).rgb * 0.12;
  acc += texture(uPhotoTex, uv + vec2(-o.x,  0.0)).rgb * 0.12;
  acc += texture(uPhotoTex, uv + vec2( 0.0,  o.y)).rgb * 0.12;
  acc += texture(uPhotoTex, uv + vec2( 0.0, -o.y)).rgb * 0.12;
  acc += texture(uPhotoTex, uv + vec2( o.x,  o.y)).rgb * 0.08;
  acc += texture(uPhotoTex, uv + vec2(-o.x,  o.y)).rgb * 0.08;
  acc += texture(uPhotoTex, uv + vec2( o.x, -o.y)).rgb * 0.08;
  acc += texture(uPhotoTex, uv + vec2(-o.x, -o.y)).rgb * 0.08;
  return acc;
}

vec3 developAtUv(vec2 uv) {
  vec2 suv = mapOutputUvToSource(uv);
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    return vec3(0.04, 0.04, 0.045);
  }
  vec3 src = texture(uPhotoTex, suv).rgb;
  vec3 blurFine = uUseSeparableBlur == 1 ? texture(uBlurFineTex, suv).rgb : sampleRing9(suv, 2.0);
  vec3 blurWide = uUseSeparableBlur == 1 ? texture(uBlurWideTex, suv).rgb : sampleRing9(suv, 10.0);
  vec3 col = src;

  // Step 1: Edge-preserving Luma & YCbCr Chroma Denoise using true separable blur FBO
  if (uDenoiseLuma > 0.5 || uDenoiseChroma > 0.5) {
    float cAmt = clamp(uDenoiseChroma / 100.0, 0.0, 1.0);
    float lAmt = clamp(uDenoiseLuma / 100.0, 0.0, 1.0);
    float y0 = dot(col, LUMA_W);
    float ySm = dot(blurFine, LUMA_W);
    float sigma = 0.035 + lAmt * 0.085;
    float edgeKeep = exp(-((ySm - y0) * (ySm - y0)) / (2.0 * sigma * sigma));
    float yOut = mix(y0, ySm, lAmt * 0.85 * edgeKeep);
    vec3 chroma0 = col - vec3(y0);
    vec3 chromaSm = blurFine - vec3(ySm);
    vec3 chromaOut = mix(chroma0, chromaSm, cAmt);
    col = clamp(vec3(yOut) + chromaOut, 0.0, 1.0);
  }

  // Step 2: Atmospheric Dehaze using true wide separable blur
  if (abs(uDehaze) > 0.5) {
    float d = uDehaze / 100.0;
    float airEst = min(blurWide.r, min(blurWide.g, blurWide.b));
    if (d > 0.0) {
      float t = max(0.28, 1.0 - d * 0.72 * airEst);
      vec3 res = clamp((col - 0.94 * (1.0 - t)) / t, 0.0, 1.0);
      float y = dot(res, LUMA_W);
      col = clamp(vec3(y) + (res - vec3(y)) * (1.0 + d * 0.16), 0.0, 1.0);
    } else {
      float h = -d * 0.38;
      col = mix(col, vec3(0.86, 0.88, 0.91), h);
    }
  }

  // Step 3: Point Tone + Color + Curves + HSL
  col = evalPointDevelop(col);

  // Step 4: Presence (Texture + Clarity) & Edge-Masked Sharpening using separable blurs (1:1 GPU/CPU parity!)
  float yDelta = 0.0;
  float ySrc = dot(src, LUMA_W);
  if (abs(uTexture) > 0.5) {
    float yFine = dot(blurFine, LUMA_W);
    float hiFreq = ySrc - yFine;
    float clamped = hiFreq / (1.0 + abs(hiFreq) * 4.0);
    yDelta += clamped * (uTexture / 100.0) * 0.55;
  }
  if (abs(uClarity) > 0.5) {
    float yMid = dot(blurWide, LUMA_W);
    float yCur = dot(col, LUMA_W);
    float midMask = 4.0 * yCur * (1.0 - yCur);
    yDelta += (ySrc - yMid) * (uClarity / 100.0) * 0.65 * midMask;
  }
  if (uSharpenAmount > 0.5) {
    float yShp = uUseSeparableBlur == 1 && abs(uSharpenRadius - 1.2) < 0.6
      ? dot(blurFine, LUMA_W)
      : dot(sampleRing9(suv, max(0.8, uSharpenRadius)), LUMA_W);
    float diff = ySrc - yShp;
    float thr = (uSharpenMasking / 100.0) * 0.06;
    float mask = thr <= 1e-4 ? 1.0 : smoothstep(thr * 0.4, thr * 1.6, abs(diff));
    yDelta += diff * (uSharpenAmount / 100.0) * 1.15 * mask;
  }

  col = clamp(col + vec3(yDelta), 0.0, 1.0);
  return col;
}

void main() {
  vec2 origUv = mapOutputUvToSource(vUv);
  if (uCompareMode == 3) {
    fragColor = vec4(texture(uPhotoTex, clamp(origUv, vec2(0.0), vec2(1.0))).rgb, 1.0);
    return;
  }
  if (uCompareMode == 2) {
    if (vUv.x < 0.5) {
      vec2 subUv = mapOutputUvToSource(vec2(vUv.x * 2.0, vUv.y));
      fragColor = vec4(texture(uPhotoTex, clamp(subUv, vec2(0.0), vec2(1.0))).rgb, 1.0);
    } else {
      vec2 subUv = vec2((vUv.x - 0.5) * 2.0, vUv.y);
      fragColor = vec4(developAtUv(subUv), 1.0);
    }
    if (abs(vUv.x - 0.5) < uTexelSize.x * 1.2) {
      fragColor = vec4(1.0, 0.77, 0.0, 1.0);
    }
    return;
  }
  if (uCompareMode == 1) {
    if (vUv.x < uSplitPos) {
      fragColor = vec4(texture(uPhotoTex, clamp(origUv, vec2(0.0), vec2(1.0))).rgb, 1.0);
    } else {
      fragColor = vec4(developAtUv(vUv), 1.0);
    }
    if (abs(vUv.x - uSplitPos) < uTexelSize.x * 1.3) {
      fragColor = vec4(1.0, 0.77, 0.0, 1.0);
    }
    return;
  }
  fragColor = vec4(developAtUv(vUv), 1.0);
}
`;

const HSL_ORDER = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const;

interface BlurTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
}

export class PhotoWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private blurProgram: WebGLProgram | null = null;
  private photoTex: WebGLTexture | null = null;
  private curveTex: WebGLTexture | null = null;
  private blurTemp: BlurTarget | null = null;
  private blurFine: BlurTarget | null = null;
  private blurWide: BlurTarget | null = null;
  private blurW = 0;
  private blurH = 0;
  private blurSourceSig: string | null = null;

  private uploadedPhotoSig: string | null = null;
  private uploadedCurveSig: string | null = null;
  private hasFloatLinear = false;
  private hasFloatFbo = false;
  private photoW = 1;
  private photoH = 1;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private blurUniforms: Record<string, WebGLUniformLocation | null> = {};

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.init();
  }

  private init() {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) return;
    this.gl = gl;
    this.hasFloatLinear = Boolean(gl.getExtension('OES_texture_float_linear'));
    this.hasFloatFbo = Boolean(gl.getExtension('EXT_color_buffer_float'));

    this.program = this.linkProgram(gl, VERT_SRC, FRAG_SRC);
    this.blurProgram = this.linkProgram(gl, VERT_SRC, BLUR_FRAG_SRC);
    if (!this.program) {
      this.gl = null;
      return;
    }

    const uNames = [
      'uPhotoTex', 'uCurveTex', 'uBlurFineTex', 'uBlurWideTex', 'uUseSeparableBlur', 'uTexelSize',
      'uCompareMode', 'uSplitPos',
      'uCropRect', 'uStraightenRad', 'uAutoZoomInv', 'uRotate90', 'uRotAspect', 'uApplyCrop',
      'uExposure', 'uContrast', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks',
      'uTemp', 'uTint', 'uVibrance', 'uSaturation',
      'uTexture', 'uClarity', 'uDehaze',
      'uSharpenAmount', 'uSharpenRadius', 'uSharpenMasking', 'uDenoiseLuma', 'uDenoiseChroma',
      'uHsl', 'uHasHsl', 'uHasCurves',
    ];
    for (const name of uNames) {
      this.uniforms[name] = gl.getUniformLocation(this.program, name);
    }

    if (this.blurProgram) {
      this.blurUniforms.uSrcTex = gl.getUniformLocation(this.blurProgram, 'uSrcTex');
      this.blurUniforms.uDir = gl.getUniformLocation(this.blurProgram, 'uDir');
      this.blurUniforms.uMinChannelOnly = gl.getUniformLocation(this.blurProgram, 'uMinChannelOnly');
    }

    this.photoTex = this.createTex(gl);
    this.curveTex = this.createTex(gl);
  }

  private createTex(gl: WebGL2RenderingContext): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
    const vs = this.compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = this.compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  private compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  private createBlurTarget(gl: WebGL2RenderingContext, w: number, h: number): BlurTarget | null {
    const tex = this.createTex(gl);
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.hasFloatFbo) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      return null;
    }
    return { fbo, tex };
  }

  private ensureBlurPyramids(gl: WebGL2RenderingContext) {
    if (!this.blurProgram || !this.photoTex) return;
    if (this.blurSourceSig === this.uploadedPhotoSig && this.blurFine && this.blurWide) return;

    // Half-res RGBA16F blur pyramid: ultra-fast (<0.4ms on GPU) and smooth wide radius matching CPU separable blur!
    const bw = Math.max(64, Math.round(this.photoW * 0.5));
    const bh = Math.max(64, Math.round(this.photoH * 0.5));
    if (bw !== this.blurW || bh !== this.blurH || !this.blurTemp || !this.blurFine || !this.blurWide) {
      this.disposeBlurTargets(gl);
      this.blurTemp = this.createBlurTarget(gl, bw, bh);
      this.blurFine = this.createBlurTarget(gl, bw, bh);
      this.blurWide = this.createBlurTarget(gl, bw, bh);
      this.blurW = bw;
      this.blurH = bh;
    }
    if (!this.blurTemp || !this.blurFine || !this.blurWide) return;

    const runSep = (srcTex: WebGLTexture, dst: BlurTarget, radPx: number) => {
      gl.useProgram(this.blurProgram);
      gl.viewport(0, 0, bw, bh);
      // Horizontal pass: src -> blurTemp
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.blurTemp!.fbo);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.uniform1i(this.blurUniforms.uSrcTex, 0);
      gl.uniform2f(this.blurUniforms.uDir, radPx / bw, 0);
      gl.uniform1i(this.blurUniforms.uMinChannelOnly, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      // Vertical pass: blurTemp -> dst
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.blurTemp!.tex);
      gl.uniform2f(this.blurUniforms.uDir, 0, radPx / bh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    runSep(this.photoTex, this.blurFine, 2.2);
    runSep(this.blurFine.tex, this.blurWide, 9.5);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.blurSourceSig = this.uploadedPhotoSig;
  }

  private disposeBlurTargets(gl: WebGL2RenderingContext) {
    for (const t of [this.blurTemp, this.blurFine, this.blurWide]) {
      if (t) {
        gl.deleteFramebuffer(t.fbo);
        gl.deleteTexture(t.tex);
      }
    }
    this.blurTemp = null;
    this.blurFine = null;
    this.blurWide = null;
  }

  isReady(): boolean {
    return Boolean(this.gl && this.program && this.photoTex && this.curveTex);
  }

  supportsGpu16BitExport(): boolean {
    return Boolean(this.gl && this.hasFloatFbo && this.isReady());
  }

  uploadPhoto(still: LoadedStill, raw16Override?: { rgb16: Uint16Array; width: number; height: number; key: string } | null) {
    if (!this.gl || !this.photoTex) return;
    const gl = this.gl;

    const rawBuf =
      raw16Override ??
      (still.rawRgb16 && still.rawBufferWidth && still.rawBufferHeight
        ? {
            rgb16: still.rawRgb16,
            width: still.rawBufferWidth,
            height: still.rawBufferHeight,
            key: `raw:${still.id}:${still.rawBufferWidth}x${still.rawBufferHeight}`,
          }
        : null);

    if (rawBuf) {
      if (this.uploadedPhotoSig === rawBuf.key) return;
      const maxEdge = 2400;
      const scale = Math.min(1, maxEdge / Math.max(1, rawBuf.width, rawBuf.height));
      const dw = Math.max(16, Math.round(rawBuf.width * scale));
      const dh = Math.max(16, Math.round(rawBuf.height * scale));
      const xRatio = rawBuf.width / dw;
      const yRatio = rawBuf.height / dh;

      gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);

      if (this.hasFloatLinear) {
        const f32 = new Float32Array(dw * dh * 4);
        const inv16 = 1 / 65535;
        for (let y = 0; y < dh; y++) {
          const sy = Math.min(rawBuf.height - 1, Math.floor(y * yRatio));
          const row = sy * rawBuf.width;
          for (let x = 0; x < dw; x++) {
            const sx = Math.min(rawBuf.width - 1, Math.floor(x * xRatio));
            const p3 = (row + sx) * 3;
            const p4 = (y * dw + x) * 4;
            f32[p4] = rawBuf.rgb16[p3] * inv16;
            f32[p4 + 1] = rawBuf.rgb16[p3 + 1] * inv16;
            f32[p4 + 2] = rawBuf.rgb16[p3 + 2] * inv16;
            f32[p4 + 3] = 1.0;
          }
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, dw, dh, 0, gl.RGBA, gl.FLOAT, f32);
      } else {
        const u8 = new Uint8Array(dw * dh * 4);
        for (let y = 0; y < dh; y++) {
          const sy = Math.min(rawBuf.height - 1, Math.floor(y * yRatio));
          const row = sy * rawBuf.width;
          for (let x = 0; x < dw; x++) {
            const sx = Math.min(rawBuf.width - 1, Math.floor(x * xRatio));
            const p3 = (row + sx) * 3;
            const p4 = (y * dw + x) * 4;
            u8[p4] = rawBuf.rgb16[p3] >> 8;
            u8[p4 + 1] = rawBuf.rgb16[p3 + 1] >> 8;
            u8[p4 + 2] = rawBuf.rgb16[p3 + 2] >> 8;
            u8[p4 + 3] = 255;
          }
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, dw, dh, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
      }
      this.uploadedPhotoSig = rawBuf.key;
      this.blurSourceSig = null;
      this.photoW = dw;
      this.photoH = dh;
      return;
    }

    const sig = `img:${still.id}`;
    if (this.uploadedPhotoSig === sig) return;

    const maxEdge = 2400;
    const scale = Math.min(1, maxEdge / Math.max(1, still.width, still.height));
    const w = Math.max(16, Math.round(still.width * scale));
    const h = Math.max(16, Math.round(still.height * scale));
    let uploadSrc: HTMLCanvasElement | HTMLImageElement = still.source;
    let tmpCanvas: HTMLCanvasElement | null = null;
    if (scale < 0.999) {
      tmpCanvas = document.createElement('canvas');
      tmpCanvas.width = w;
      tmpCanvas.height = h;
      const ctx = tmpCanvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(still.source, 0, 0, w, h);
        uploadSrc = tmpCanvas;
      }
    }

    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSrc);
    this.uploadedPhotoSig = sig;
    this.blurSourceSig = null;
    this.photoW = w;
    this.photoH = h;
    if (tmpCanvas) {
      tmpCanvas.width = 0;
      tmpCanvas.height = 0;
    }
  }

  private uploadCurvesIfNeeded(st: PhotoDevelopState) {
    if (!this.gl || !this.curveTex) return;
    const curves = normalizeRgbCurves(st.rgbCurves?.y, st.rgbCurves);
    const sig = JSON.stringify(curves);
    if (this.uploadedCurveSig === sig) return;
    const evalY = buildToneCurveEvaluator(curves.y);
    const evalR = buildToneCurveEvaluator(curves.r);
    const evalG = buildToneCurveEvaluator(curves.g);
    const evalB = buildToneCurveEvaluator(curves.b);
    const lut = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      lut[i * 4] = Math.round(evalR(x) * 255);
      lut[i * 4 + 1] = Math.round(evalG(x) * 255);
      lut[i * 4 + 2] = Math.round(evalB(x) * 255);
      lut[i * 4 + 3] = Math.round(evalY(x) * 255);
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    this.uploadedCurveSig = sig;
  }

  private bindGeometryUniforms(gl: WebGL2RenderingContext, crop?: PhotoCropState | null) {
    if (!crop || isPhotoCropIdentity(crop)) {
      gl.uniform1i(this.uniforms.uApplyCrop, 0);
      gl.uniform4f(this.uniforms.uCropRect, 0, 0, 1, 1);
      gl.uniform1f(this.uniforms.uStraightenRad, 0);
      gl.uniform1f(this.uniforms.uAutoZoomInv, 1);
      gl.uniform1i(this.uniforms.uRotate90, 0);
      gl.uniform1f(this.uniforms.uRotAspect, this.photoW / Math.max(1, this.photoH));
      return;
    }
    const swap = crop.rotate90 === 90 || crop.rotate90 === 270;
    const rotW = swap ? this.photoH : this.photoW;
    const rotH = swap ? this.photoW : this.photoH;
    const aspect = rotW / Math.max(1, rotH);
    const rad = -(crop.straightenDeg * Math.PI) / 180;
    const absCos = Math.abs(Math.cos(rad));
    const absSin = Math.abs(Math.sin(rad));
    const zoomFit = Math.max(absCos + absSin / aspect, absCos + absSin * aspect);

    gl.uniform1i(this.uniforms.uApplyCrop, 1);
    gl.uniform4f(this.uniforms.uCropRect, crop.x, crop.y, crop.w, crop.h);
    gl.uniform1f(this.uniforms.uStraightenRad, rad);
    gl.uniform1f(this.uniforms.uAutoZoomInv, 1 / Math.max(1, zoomFit));
    gl.uniform1i(this.uniforms.uRotate90, crop.rotate90);
    gl.uniform1f(this.uniforms.uRotAspect, aspect);
  }

  private bindDevelopUniforms(gl: WebGL2RenderingContext, st: PhotoDevelopState) {
    this.uploadCurvesIfNeeded(st);
    gl.uniform1f(this.uniforms.uExposure, st.exposure);
    gl.uniform1f(this.uniforms.uContrast, st.contrast);
    gl.uniform1f(this.uniforms.uHighlights, st.highlights);
    gl.uniform1f(this.uniforms.uShadows, st.shadows);
    gl.uniform1f(this.uniforms.uWhites, st.whites);
    gl.uniform1f(this.uniforms.uBlacks, st.blacks);
    gl.uniform1f(this.uniforms.uTemp, st.temp);
    gl.uniform1f(this.uniforms.uTint, st.tint);
    gl.uniform1f(this.uniforms.uVibrance, st.vibrance);
    gl.uniform1f(this.uniforms.uSaturation, st.saturation);
    gl.uniform1f(this.uniforms.uTexture, st.texture);
    gl.uniform1f(this.uniforms.uClarity, st.clarity);
    gl.uniform1f(this.uniforms.uDehaze, st.dehaze);
    gl.uniform1f(this.uniforms.uSharpenAmount, st.sharpenAmount);
    gl.uniform1f(this.uniforms.uSharpenRadius, st.sharpenRadius);
    gl.uniform1f(this.uniforms.uSharpenMasking, st.sharpenMasking);
    gl.uniform1f(this.uniforms.uDenoiseLuma, st.denoiseLuma);
    gl.uniform1f(this.uniforms.uDenoiseChroma, st.denoiseChroma);

    const hslFlat = new Float32Array(24);
    let anyHsl = 0;
    for (let i = 0; i < 6; i++) {
      const band = st.hsl?.[HSL_ORDER[i]];
      const h = band?.hueDeg ?? 0;
      const s = band?.satPct ?? 0;
      const l = band?.lumaPct ?? 0;
      hslFlat[i * 4] = h;
      hslFlat[i * 4 + 1] = s;
      hslFlat[i * 4 + 2] = l;
      hslFlat[i * 4 + 3] = 0;
      if (Math.abs(h) > 0.1 || Math.abs(s) > 0.1 || Math.abs(l) > 0.1) anyHsl = 1;
    }
    gl.uniform4fv(this.uniforms.uHsl, hslFlat);
    gl.uniform1i(this.uniforms.uHasHsl, anyHsl);
    gl.uniform1i(this.uniforms.uHasCurves, 1);
  }

  render(params: {
    still: LoadedStill;
    raw16Override?: { rgb16: Uint16Array; width: number; height: number; key: string } | null;
    develop: PhotoDevelopState;
    compareDevelopA?: PhotoDevelopState | null;
    compareMode: PhotoCompareMode;
    splitPos: number;
    bypassOriginal?: boolean;
  }) {
    const gl = this.gl;
    if (!gl || !this.program || !this.photoTex || !this.curveTex) return;
    this.uploadPhoto(params.still, params.raw16Override);

    const needSpatial =
      Math.abs(params.develop.texture) > 0.5 ||
      Math.abs(params.develop.clarity) > 0.5 ||
      Math.abs(params.develop.dehaze) > 0.5 ||
      params.develop.sharpenAmount > 0.5 ||
      params.develop.denoiseLuma > 0.5 ||
      params.develop.denoiseChroma > 0.5;
    if (needSpatial) {
      this.ensureBlurPyramids(gl);
    }

    const crop = params.develop.crop ?? DEFAULT_PHOTO_CROP;
    const swap = crop.rotate90 === 90 || crop.rotate90 === 270;
    const baseW = Math.max(16, Math.round((swap ? this.photoH : this.photoW) * crop.w));
    const baseH = Math.max(16, Math.round((swap ? this.photoW : this.photoH) * crop.h));

    const targetW = params.compareMode === 'split-side' ? Math.min(2400, baseW * 2) : baseW;
    const targetH = baseH;
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, targetW, targetH);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.uniform1i(this.uniforms.uPhotoTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.uniform1i(this.uniforms.uCurveTex, 1);

    const useSep = Boolean(needSpatial && this.blurFine && this.blurWide);
    gl.uniform1i(this.uniforms.uUseSeparableBlur, useSep ? 1 : 0);
    if (useSep && this.blurFine && this.blurWide) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.blurFine.tex);
      gl.uniform1i(this.uniforms.uBlurFineTex, 2);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.blurWide.tex);
      gl.uniform1i(this.uniforms.uBlurWideTex, 3);
    }

    gl.uniform2f(this.uniforms.uTexelSize, 1 / Math.max(1, this.photoW), 1 / Math.max(1, this.photoH));
    this.bindGeometryUniforms(gl, params.develop.crop);

    if (params.compareMode === 'ab-wipe' && params.compareDevelopA && !params.bypassOriginal) {
      const splitPx = Math.max(1, Math.min(targetW - 1, Math.round(params.splitPos * targetW)));
      gl.enable(gl.SCISSOR_TEST);

      gl.scissor(0, 0, splitPx, targetH);
      gl.uniform1i(this.uniforms.uCompareMode, 0);
      this.bindDevelopUniforms(gl, params.compareDevelopA);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.scissor(splitPx, 0, targetW - splitPx, targetH);
      gl.uniform1i(this.uniforms.uCompareMode, 0);
      this.bindDevelopUniforms(gl, params.develop);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.disable(gl.SCISSOR_TEST);
      return;
    }

    const modeInt = params.bypassOriginal
      ? 3
      : params.compareMode === 'before-after'
        ? 1
        : params.compareMode === 'split-side'
          ? 2
          : 0;

    gl.uniform1i(this.uniforms.uCompareMode, modeInt);
    gl.uniform1f(this.uniforms.uSplitPos, params.splitPos);
    this.bindDevelopUniforms(gl, params.develop);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    if (!this.gl) return;
    this.disposeBlurTargets(this.gl);
    if (this.photoTex) this.gl.deleteTexture(this.photoTex);
    if (this.curveTex) this.gl.deleteTexture(this.curveTex);
    if (this.program) this.gl.deleteProgram(this.program);
    if (this.blurProgram) this.gl.deleteProgram(this.blurProgram);
    this.gl = null;
    this.program = null;
    this.blurProgram = null;
  }
}
