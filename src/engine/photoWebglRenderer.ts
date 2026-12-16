/**
 * INTENZA Color — 60 FPS WebGL2 GPU Photographic Develop Renderer (Stage 4)
 *
 * Dedicated non-destructive photo pipeline completely independent from the
 * Rec.709 video / PowerGrade WebGL renderer.
 * - Uploads source photograph once as RGBA8 texture
 * - Encodes Y/R/G/B curves into a 256x1 RGBA8 LUT texture (sub-millisecond updates)
 * - Executes Exposure, Contrast, Highlights/Shadows, Whites/Blacks, WB, Vibrance,
 *   Saturation, RGB Curves, 6-Color HSL, Texture, Clarity, Dehaze, Edge-Masked
 *   Sharpening, and Luma/Chroma Noise Reduction directly on GPU.
 * - Supports live comparison modes: After-Only, Before|After Wipe, Side-by-Side Split,
 *   and A/B Compare (with secondary develop state!).
 */
import { LoadedStill } from '../types';
import { buildToneCurveEvaluator, normalizeRgbCurves } from '../components/ToneCurveEditor';
import { PhotoDevelopState } from './photoDevelopEngine';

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

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPhotoTex;
uniform sampler2D uCurveTex;
uniform vec2 uTexelSize;

// Compare mode: 0 = after-only, 1 = before-after wipe, 2 = side-by-side split, 3 = bypass original
uniform int uCompareMode;
uniform float uSplitPos;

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
  // 1. Scene-linear Exposure & White Balance
  vec3 lin = srgbToLinear(clamp(c, 0.0, 1.0));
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

  vec3 col = linearToSrgb(lin);

  // 2. Highlights, Shadows, Whites, Blacks
  float hi = uHighlights / 100.0;
  float sh = uShadows / 100.0;
  float wh = uWhites / 100.0;
  float bl = uBlacks / 100.0;
  if (abs(hi) > 0.001 || abs(sh) > 0.001 || abs(wh) > 0.001 || abs(bl) > 0.001) {
    float y = dot(col, LUMA_W);
    float shMask = pow(1.0 - y, 2.35) * (1.0 - smoothstep(0.45, 0.78, y));
    float hiMask = pow(y, 2.1) * smoothstep(0.28, 0.65, y);
    float blMask = pow(1.0 - y, 3.8);
    float whMask = pow(y, 3.6);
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

  // 3. Perceptual S-Curve Contrast
  if (abs(uContrast) > 0.1) {
    float cv = uContrast / 100.0;
    float gain = cv >= 0.0 ? 1.0 + cv * 0.85 : 1.0 + cv * 0.62;
    vec3 shifted = (col - 0.46) * gain + 0.46;
    vec3 s = col * col * (3.0 - 2.0 * col);
    col = clamp(shifted + (s - col) * cv * 0.22, 0.0, 1.0);
  }

  // 4. Independent RGB Curves (Y -> R/G/B) from 1D LUT texture
  if (uHasCurves == 1) {
    // Master Y curve stored in .a, R/G/B stored in .r/.g/.b
    float ry = texture(uCurveTex, vec2(col.r, 0.5)).a;
    float gy = texture(uCurveTex, vec2(col.g, 0.5)).a;
    float by = texture(uCurveTex, vec2(col.b, 0.5)).a;
    col = vec3(
      texture(uCurveTex, vec2(ry, 0.5)).r,
      texture(uCurveTex, vec2(gy, 0.5)).g,
      texture(uCurveTex, vec2(by, 0.5)).b
    );
  }

  // 5. Smart Vibrance + Saturation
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

  // 6. 6-Color HSL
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
  vec3 src = texture(uPhotoTex, uv).rgb;
  vec3 col = src;

  // Pre-tone Luma + Chroma Noise Reduction
  if (uDenoiseLuma > 0.5 || uDenoiseChroma > 0.5) {
    float cAmt = clamp(uDenoiseChroma / 100.0, 0.0, 1.0);
    float lAmt = clamp(uDenoiseLuma / 100.0, 0.0, 1.0);
    vec3 smC = sampleRing9(uv, 1.6 + cAmt * 3.0);
    vec3 smL = sampleRing9(uv, 1.0 + lAmt * 2.0);
    float y0 = dot(col, LUMA_W);
    float ySm = dot(smL, LUMA_W);
    float sigma = 0.035 + lAmt * 0.085;
    float edgeKeep = exp(-((ySm - y0) * (ySm - y0)) / (2.0 * sigma * sigma));
    float yOut = mix(y0, ySm, lAmt * 0.85 * edgeKeep);
    vec3 chroma0 = col - vec3(y0);
    vec3 chromaSm = smC - vec3(dot(smC, LUMA_W));
    vec3 chromaOut = mix(chroma0, chromaSm, cAmt);
    col = clamp(vec3(yOut) + chromaOut, 0.0, 1.0);
  }

  // Atmospheric Dehaze
  if (abs(uDehaze) > 0.5) {
    float d = uDehaze / 100.0;
    vec3 wide = sampleRing9(uv, 11.0);
    float airEst = min(wide.r, min(wide.g, wide.b));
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

  // Point Tone + Color + Curves + HSL
  col = evalPointDevelop(col);

  // Presence (Texture + Clarity) & Edge-Masked Sharpening in Luminance
  float yDelta = 0.0;
  float ySrc = dot(src, LUMA_W);
  if (abs(uTexture) > 0.5) {
    float yFine = dot(sampleRing9(uv, 1.8), LUMA_W);
    float hiFreq = ySrc - yFine;
    float clamped = hiFreq / (1.0 + abs(hiFreq) * 4.0);
    yDelta += clamped * (uTexture / 100.0) * 0.55;
  }
  if (abs(uClarity) > 0.5) {
    float yMid = dot(sampleRing9(uv, 9.0), LUMA_W);
    float yCur = dot(col, LUMA_W);
    float midMask = 4.0 * yCur * (1.0 - yCur);
    yDelta += (ySrc - yMid) * (uClarity / 100.0) * 0.65 * midMask;
  }
  if (uSharpenAmount > 0.5) {
    float yShp = dot(sampleRing9(uv, max(0.8, uSharpenRadius)), LUMA_W);
    float diff = ySrc - yShp;
    float thr = (uSharpenMasking / 100.0) * 0.06;
    float mask = thr <= 1e-4 ? 1.0 : smoothstep(thr * 0.4, thr * 1.6, abs(diff));
    yDelta += diff * (uSharpenAmount / 100.0) * 1.15 * mask;
  }

  col = clamp(col + vec3(yDelta), 0.0, 1.0);
  return col;
}

void main() {
  if (uCompareMode == 3) {
    fragColor = vec4(texture(uPhotoTex, vUv).rgb, 1.0);
    return;
  }
  if (uCompareMode == 2) {
    // Side-by-side split: left = original, right = edited
    if (vUv.x < 0.5) {
      vec2 subUv = vec2(vUv.x * 2.0, vUv.y);
      fragColor = vec4(texture(uPhotoTex, subUv).rgb, 1.0);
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
    // Interactive Before|After wipe
    if (vUv.x < uSplitPos) {
      fragColor = vec4(texture(uPhotoTex, vUv).rgb, 1.0);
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

export class PhotoWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private photoTex: WebGLTexture | null = null;
  private curveTex: WebGLTexture | null = null;
  private uploadedPhotoSig: string | null = null;
  private uploadedCurveSig: string | null = null;
  private hasFloatLinear = false;
  private photoW = 1;
  private photoH = 1;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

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

    const vs = this.compile(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      this.gl = null;
      return;
    }

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      this.gl = null;
      return;
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.program = prog;

    const uNames = [
      'uPhotoTex', 'uCurveTex', 'uTexelSize',
      'uCompareMode', 'uSplitPos',
      'uExposure', 'uContrast', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks',
      'uTemp', 'uTint', 'uVibrance', 'uSaturation',
      'uTexture', 'uClarity', 'uDehaze',
      'uSharpenAmount', 'uSharpenRadius', 'uSharpenMasking', 'uDenoiseLuma', 'uDenoiseChroma',
      'uHsl', 'uHasHsl', 'uHasCurves',
    ];
    for (const name of uNames) {
      this.uniforms[name] = gl.getUniformLocation(prog, name);
    }

    this.photoTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.curveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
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

  isReady(): boolean {
    return Boolean(this.gl && this.program && this.photoTex && this.curveTex);
  }

  uploadPhoto(still: LoadedStill, raw16Override?: { rgb16: Uint16Array; width: number; height: number; key: string } | null) {
    if (!this.gl || !this.photoTex) return;
    const gl = this.gl;

    // Stage 5: True high-precision GPU upload directly from 16-bit LibRaw sensor buffer!
    const rawBuf = raw16Override ?? (still.rawRgb16 && still.rawBufferWidth && still.rawBufferHeight
      ? { rgb16: still.rawRgb16, width: still.rawBufferWidth, height: still.rawBufferHeight, key: `raw:${still.id}:${still.rawBufferWidth}x${still.rawBufferHeight}` }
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
        // Upload full 32-bit float RGBA texture (zero 8-bit quantization in GPU preview!)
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
      this.photoW = dw;
      this.photoH = dh;
      return;
    }

    const sig = `img:${still.id}`;
    if (this.uploadedPhotoSig === sig) return;

    // Limit GPU preview upload to max 2400px edge for instantaneous 60 FPS editing;
    // full native resolution is always preserved for CPU 8-bit/16-bit export!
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

    const targetW = params.compareMode === 'split-side' ? Math.min(2400, this.photoW * 2) : this.photoW;
    const targetH = this.photoH;
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    gl.viewport(0, 0, targetW, targetH);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.uniform1i(this.uniforms.uPhotoTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.uniform1i(this.uniforms.uCurveTex, 1);

    gl.uniform2f(this.uniforms.uTexelSize, 1 / Math.max(1, this.photoW), 1 / Math.max(1, this.photoH));

    // A/B Wipe Mode: draw State A on left scissor, State B on right scissor!
    if (params.compareMode === 'ab-wipe' && params.compareDevelopA && !params.bypassOriginal) {
      const splitPx = Math.max(1, Math.min(targetW - 1, Math.round(params.splitPos * targetW)));
      gl.enable(gl.SCISSOR_TEST);

      // Left half = Look A
      gl.scissor(0, 0, splitPx, targetH);
      gl.uniform1i(this.uniforms.uCompareMode, 0);
      this.bindDevelopUniforms(gl, params.compareDevelopA);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Right half = Current (B)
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
    if (this.photoTex) this.gl.deleteTexture(this.photoTex);
    if (this.curveTex) this.gl.deleteTexture(this.curveTex);
    if (this.program) this.gl.deleteProgram(this.program);
    this.gl = null;
    this.program = null;
  }
}
