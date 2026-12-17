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
  PhotoInputColorSpace,
} from './photoDevelopEngine';
import type { CompiledLut3D } from './lutGenerator';
import { resolvePhotoLookLut } from './photoLookEngine';
import { prepareColorGrading } from './photoColorGradingEngine';
import { hasActiveMaskClarity, MAX_PHOTO_MASKS, PhotoLocalMask } from './photoMasksEngine';
import { DEFAULT_PHOTO_OPTICS } from './photoOpticsEngine';
import {
  buildBradfordWbMatrix,
  getInputToLinearSrgbMatrix,
  Mat3x3,
} from './photoColorScience';

function toGlMat3(m: Mat3x3, out: Float32Array, offset = 0): Float32Array {
  // Convert row-major Mat3x3 to WebGL column-major mat3 without allocating a new typed array
  out[offset] = m[0];
  out[offset + 1] = m[3];
  out[offset + 2] = m[6];
  out[offset + 3] = m[1];
  out[offset + 4] = m[4];
  out[offset + 5] = m[7];
  out[offset + 6] = m[2];
  out[offset + 7] = m[5];
  out[offset + 8] = m[8];
  return out;
}

const IDENTITY_GL_MAT3: Mat3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function buildCurvesSignature(c: { y: number[]; r: number[]; g: number[]; b: number[] }): string {
  return (
    `${c.y[0]},${c.y[1]},${c.y[2]},${c.y[3]},${c.y[4]}|` +
    `${c.r[0]},${c.r[1]},${c.r[2]},${c.r[3]},${c.r[4]}|` +
    `${c.g[0]},${c.g[1]},${c.g[2]},${c.g[3]},${c.g[4]}|` +
    `${c.b[0]},${c.b[1]},${c.b[2]},${c.b[3]},${c.b[4]}`
  );
}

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
uniform highp sampler3D uLookTex;
uniform int uHasLook;
uniform float uLookIntensity;
uniform float uLookSize;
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

// Stage C: Input color-space & linear transfer + Bradford WB matrix
uniform mat3 uInputMat;
uniform int uInputTransfer; // 0 = sRGB, 1 = Linear, 2 = Adobe RGB gamma 2.1992
uniform mat3 uWbMat;
uniform int uHasWb;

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

// Stage E: 3-Way Color Grading (Shadows / Midtones / Highlights + Blending / Balance)
uniform int uHasCg;
uniform vec4 uCgSh;
uniform vec4 uCgMid;
uniform vec4 uCgHi;
uniform vec2 uCgParams; // (pivot, blendWidth)

// Stage E: Local Masks (up to 4 simultaneous Linear / Radial / Luminance masks)
uniform int uMaskCount;
uniform int uMaskOverlayIdx;
uniform int uShowClipping;
uniform vec4 uMaskMeta[4]; // (kind: 0=linear,1=radial,2=luma; invert; opacity01; feather)
uniform vec4 uMaskGeom[4]; // linear:(x1,y1,x2,y2), radial:(cx,cy,rx,ry), luma:(min,max,0,0)
uniform vec4 uMaskAdjA[4]; // (expMul, contrast, highlights, shadows)
uniform vec4 uMaskAdjB[4]; // (temp, tint, saturation, clarity)
uniform mat3 uMaskWbMat[4];
uniform int uMaskHasWb[4];

// Stage E: Optics, Film Grain, Halation, Vignette & Lens Corrections
uniform vec4 uOpticsGrain;    // (amount, size, roughness, resScale)
uniform vec4 uOpticsHalation; // (amount, threshold, spread, 0)
uniform vec4 uOpticsVignette; // (amount, midpoint, feather, roundness)
uniform vec4 uOpticsLens;     // (caRedCyan, caBlueYellow, defringeAmount, lensVignette)
uniform vec2 uPhotoDims;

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
  vec3 a = abs(c);
  vec3 lo = a / 12.92;
  vec3 hi = pow((a + 0.055) / 1.055, vec3(2.4));
  return sign(c) * mix(hi, lo, step(a, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 x = clamp(c, 0.0, 1.0);
  vec3 lo = x * 12.92;
  vec3 hi = 1.055 * pow(x, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, step(x, vec3(0.0031308)));
}

// C1/C3: Decode LibRaw input (sRGB / Adobe RGB / Wide / ProPhoto, linear or gamma) -> display sRGB
vec3 decodeInputToSrgb(vec3 raw) {
  if (uInputTransfer == 0) {
    // Fast path: already sRGB-gamma; still apply uInputMat if wide/prophoto
    vec3 lin = srgbToLinear(clamp(raw, 0.0, 1.0));
    return linearToSrgb(uInputMat * lin);
  }
  vec3 lin = raw;
  if (uInputTransfer == 2) {
    lin = pow(max(raw, vec3(0.0)), vec3(563.0 / 256.0));
  }
  return linearToSrgb(uInputMat * lin);
}

// C1: Exact C1-continuous asymptotic highlight soft-shoulder roll-off in linear space
vec3 applyHighlightShoulderLinear(vec3 lin) {
  float peak = max(lin.r, max(lin.g, lin.b));
  float knee = 0.82;
  if (peak <= knee) return lin;
  float x = peak - knee;
  float span = 0.18;
  float compressed = knee + (span * x) / (x + span);
  vec3 outLin = lin * (compressed / peak);
  float desat = min(0.42, (x / (x + 0.95)) * 0.42);
  float lum = dot(outLin, LUMA_W);
  return mix(outLin, vec3(lum), desat);
}

// C4: Exact Björn Ottosson OKLab / OKLCh transforms in linear space
vec3 safeCbrt3(vec3 v) {
  return sign(v) * pow(abs(v), vec3(1.0 / 3.0));
}

vec3 linearSrgbToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  vec3 lms = safeCbrt3(vec3(l, m, s));
  return vec3(
    0.2104542553 * lms.x + 0.7936177850 * lms.y - 0.0040720468 * lms.z,
    1.9779984951 * lms.x - 2.4285922050 * lms.y + 0.4505937099 * lms.z,
    0.0259040371 * lms.x + 0.7827717662 * lms.y - 0.8086757660 * lms.z
  );
}

vec3 oklabToLinearSrgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 applyOklchSixColorHsl(vec3 linRgb) {
  vec3 lab = linearSrgbToOklab(linRgb);
  float C0 = length(lab.yz);
  if (C0 < 0.004) return linRgb;
  float hDeg = degrees(atan(lab.z, lab.y));
  if (hDeg < 0.0) hDeg += 360.0;
  const float CENTERS[6] = float[6](29.2, 109.8, 142.5, 195.0, 264.1, 328.4);
  const float WIDTHS[6]  = float[6](46.0, 44.0, 48.0, 52.0, 52.0, 48.0);
  float dH = 0.0;
  float dS = 0.0;
  float dL = 0.0;
  for (int i = 0; i < 6; i++) {
    float diff = abs(hDeg - CENTERS[i]);
    if (diff > 180.0) diff = 360.0 - diff;
    float w = smoothstep(WIDTHS[i], 0.0, diff);
    dH += uHsl[i].x * w;
    dS += (uHsl[i].y / 100.0) * w;
    dL += (uHsl[i].z / 100.0) * w;
  }
  float satGate = smoothstep(0.004, 0.032, C0);
  float hRad = radians(hDeg + dH * satGate);
  float C1 = max(0.0, C0 * (1.0 + dS * satGate));
  float L1 = clamp(lab.x + dL * 0.22 * satGate * (1.0 - abs(2.0 * lab.x - 1.0) * 0.45), 0.0, 1.0);
  return oklabToLinearSrgb(vec3(L1, C1 * cos(hRad), C1 * sin(hRad)));
}

// Stage E: 3-Way Photographic Color Grading (1:1 CPU parity)
vec3 applyColorGrading(vec3 col) {
  float y = clamp(dot(col, LUMA_W), 0.0, 1.0);
  float p = uCgParams.x;
  float bw = uCgParams.y;
  float wShRaw = 1.0 - smoothstep(max(0.02, p - bw), min(0.98, p + bw * 0.55), y);
  float wHiRaw = smoothstep(max(0.02, p - bw * 0.55), min(0.98, p + bw), y);
  float wSh = wShRaw * smoothstep(0.0, 0.04, y);
  float wHi = wHiRaw * (1.0 - smoothstep(0.96, 1.0, y));
  float wMid = max(0.0, 1.0 - wShRaw - wHiRaw) * smoothstep(0.02, 0.14, y) * (1.0 - smoothstep(0.86, 0.98, y))
    + 4.0 * y * (1.0 - y) * 0.45 * (0.4 + 0.6 * (bw / 0.54));
  vec3 tint = uCgSh.rgb * wSh + uCgMid.rgb * wMid + uCgHi.rgb * wHi;
  float dl = uCgSh.a * wSh + uCgMid.a * wMid + uCgHi.a * wHi;
  return clamp(col + tint + vec3(dl), 0.0, 1.0);
}

// Stage E: Local Mask Weight Evaluator (Linear / Radial / Luminance, 1:1 CPU parity)
float evalMaskWeight(int idx, vec2 suv, float y) {
  vec4 meta = uMaskMeta[idx];
  if (meta.z <= 0.002) return 0.0;
  vec4 g = uMaskGeom[idx];
  float w = 0.0;
  if (meta.x < 0.5) {
    vec2 d = g.zw - g.xy;
    float len2 = dot(d, d);
    w = len2 < 1e-6 ? 1.0 : 1.0 - smoothstep(0.0, 1.0, dot(suv - g.xy, d) / len2);
  } else if (meta.x < 1.5) {
    vec2 rad = max(vec2(0.02), g.zw);
    float dist = length((suv - g.xy) / rad);
    float f = clamp(meta.w, 0.01, 1.0);
    w = 1.0 - smoothstep(max(0.0, 1.0 - f), 1.0, dist);
  } else {
    float lo = min(g.x, g.y);
    float hi = max(g.x, g.y);
    float f = max(0.01, meta.w);
    float loEdge = lo <= 0.001 ? 1.0 : smoothstep(lo - f, lo + f * 0.25, y);
    float hiEdge = hi >= 0.999 ? 1.0 : 1.0 - smoothstep(hi - f * 0.25, hi + f, y);
    w = loEdge * hiEdge;
  }
  if (meta.y > 0.5) w = 1.0 - w;
  return clamp(w * meta.z, 0.0, 1.0);
}

vec3 applyLocalMasksPoint(vec3 col, vec2 suv) {
  for (int i = 0; i < 4; i++) {
    if (i >= uMaskCount) break;
    float y0 = clamp(dot(col, LUMA_W), 0.0, 1.0);
    float mw = evalMaskWeight(i, suv, y0);
    if (mw <= 0.0005) continue;
    vec4 adjA = uMaskAdjA[i];
    vec4 adjB = uMaskAdjB[i];
    vec3 mcol = col;
    if (abs(adjA.x - 1.0) > 0.002 || uMaskHasWb[i] == 1) {
      vec3 lin = srgbToLinear(mcol);
      // Stage F: Exact CIE Bradford 3x3 chromatic adaptation matching CPU photoMasksEngine 1:1
      if (uMaskHasWb[i] == 1) {
        lin = uMaskWbMat[i] * lin;
      }
      lin *= adjA.x;
      lin = applyHighlightShoulderLinear(lin);
      mcol = linearToSrgb(lin);
    }
    if (abs(adjA.z) > 0.2 || abs(adjA.w) > 0.2) {
      float hi = adjA.z / 100.0;
      float sh = adjA.w / 100.0;
      float y = clamp(dot(mcol, LUMA_W), 0.0, 1.0);
      float om = 1.0 - y;
      float shM = om * om * sqrt(max(0.0, om)) * (1.0 - smoothstep(0.45, 0.78, y));
      float hiM = y * y * smoothstep(0.28, 0.65, y);
      float dY = sh * 0.26 * shM + hi * 0.25 * hiM;
      float tY = clamp(y + dY, 0.0, 1.0);
      if (y > 1e-4) {
        mcol = mix(clamp(mcol + dY, 0.0, 1.0), clamp(mcol * (tY / y), 0.0, 1.0), smoothstep(0.02, 0.14, y));
      } else {
        mcol = clamp(mcol + dY, 0.0, 1.0);
      }
    }
    if (abs(adjA.y) > 0.2) {
      float cv = adjA.y / 100.0;
      float gain = cv >= 0.0 ? 1.0 + cv * 0.85 : 1.0 + cv * 0.62;
      float y = clamp(dot(mcol, LUMA_W), 0.0, 1.0);
      float sy = y * y * (3.0 - 2.0 * y);
      float yOut = clamp((y - 0.46) * gain + 0.46 + (sy - y) * cv * 0.22, 0.0, 1.0);
      vec3 rc = clamp((mcol - 0.46) * gain + 0.46, 0.0, 1.0);
      vec3 lc = y > 1e-4 ? clamp(mcol * (yOut / y), 0.0, 1.0) : rc;
      mcol = mix(rc, lc, smoothstep(0.015, 0.08, y) * 0.75);
    }
    if (abs(adjB.z) > 0.2) {
      float y = dot(mcol, LUMA_W);
      mcol = clamp(vec3(y) + (mcol - vec3(y)) * max(0.0, 1.0 + adjB.z / 100.0), 0.0, 1.0);
    }
    col = clamp(mix(col, mcol, mw), 0.0, 1.0);
  }
  return col;
}

// Stage E: Deterministic PCG-style 2D Hash + Organic Silver Halide Film Grain (1:1 CPU parity)
float pcgHash2D(ivec2 p, uint seed) {
  uint h = uint(p.x) * 374761393u + uint(p.y) * 668265263u + seed * 2147483647u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return (float(h) / 2147483648.0) - 1.0;
}

float valueNoise2D(vec2 p, uint seed) {
  vec2 fl = floor(p);
  vec2 f = p - fl;
  vec2 s = f * f * (3.0 - 2.0 * f);
  ivec2 i = ivec2(fl);
  float n00 = pcgHash2D(i, seed);
  float n10 = pcgHash2D(i + ivec2(1, 0), seed);
  float n01 = pcgHash2D(i + ivec2(0, 1), seed);
  float n11 = pcgHash2D(i + ivec2(1, 1), seed);
  return mix(mix(n00, n10, s.x), mix(n01, n11, s.x), s.y);
}

float evalFilmGrain(vec2 pxCoord, float luma) {
  float amt = uOpticsGrain.x;
  if (amt <= 0.25) return 0.0;
  float effSize = max(0.5, uOpticsGrain.y * max(0.85, uOpticsGrain.w));
  float invS = 1.0 / effSize;
  float fine = valueNoise2D(pxCoord * invS, 17u);
  float coarse = valueNoise2D(pxCoord * invS * 0.47, 53u);
  float rough = clamp(uOpticsGrain.z / 100.0, 0.0, 1.0);
  float n = fine * (1.0 - rough * 0.45) + coarse * (rough * 0.65);
  float y = clamp(luma, 0.0, 1.0);
  float bell = 0.22 + 0.78 * (4.0 * y * (1.0 - y));
  return n * (amt / 100.0) * 0.14 * bell;
}

float evalVignetteGain(vec2 uv) {
  float amount = uOpticsVignette.x;
  if (abs(amount) < 0.25) return 1.0;
  float aspect = uPhotoDims.x / max(1.0, uPhotoDims.y);
  vec2 d = (uv - 0.5) * 2.0;
  float rRound = clamp(uOpticsVignette.w / 100.0, -1.0, 1.0);
  float ax = aspect >= 1.0 ? 1.0 + max(0.0, rRound) * (aspect - 1.0) : 1.0;
  float ay = aspect < 1.0 ? 1.0 + max(0.0, rRound) * (1.0 / aspect - 1.0) : 1.0;
  vec2 s = abs(d) * vec2(ax, ay);
  float e = rRound < 0.0 ? 2.0 - rRound * 2.5 : 2.0;
  float dist = pow(pow(s.x, e) + pow(s.y, e), 1.0 / e) / 1.41421356;
  float mid = 0.22 + (clamp(uOpticsVignette.y, 0.0, 100.0) / 100.0) * 0.78;
  float f = 0.08 + (clamp(uOpticsVignette.z, 0.0, 100.0) / 100.0) * 0.72;
  float mask = smoothstep(max(0.02, mid - f * 0.6), mid + f * 0.75, dist);
  float a = amount / 100.0;
  return a < 0.0 ? 1.0 + a * 0.85 * mask : 1.0 + a * 0.55 * mask;
}

vec3 evalPointDevelop(vec3 c) {
  vec3 col = clamp(c, 0.0, 1.0);

  // Step 1: Linear Exposure + CIE Bradford WB + C1 Highlight Soft-Shoulder
  if (abs(uExposure) > 0.001 || uHasWb == 1) {
    vec3 lin = srgbToLinear(col);
    if (uHasWb == 1) {
      lin = uWbMat * lin;
    }
    if (abs(uExposure) > 0.001) {
      lin *= pow(2.0, uExposure);
    }
    lin = applyHighlightShoulderLinear(lin);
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

  // C5: Luminance-Weighted Perceptual S-Curve Contrast (prevents RGB hue/saturation bloat)
  if (abs(uContrast) > 0.1) {
    float cv = uContrast / 100.0;
    float gain = cv >= 0.0 ? 1.0 + cv * 0.85 : 1.0 + cv * 0.62;
    vec3 shifted = (col - 0.46) * gain + 0.46;
    vec3 s = col * col * (3.0 - 2.0 * col);
    vec3 rgbC = clamp(shifted + (s - col) * cv * 0.22, 0.0, 1.0);

    float y = clamp(dot(col, LUMA_W), 0.0, 1.0);
    float sy = y * y * (3.0 - 2.0 * y);
    float yOut = clamp((y - 0.46) * gain + 0.46 + (sy - y) * cv * 0.22, 0.0, 1.0);
    vec3 lumC = y > 1e-4 ? clamp(col * (yOut / y), 0.0, 1.0) : rgbC;
    float lumBlend = smoothstep(0.015, 0.08, y) * 0.75;
    col = mix(rgbC, lumC, lumBlend);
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

  // C4: Perceptual OKLab/OKLCh Vibrance, Saturation & 6-Color HSL (in linear space!)
  float vib = uVibrance / 100.0;
  float sat = uSaturation / 100.0;
  bool hasVibSat = abs(vib) > 0.001 || abs(sat) > 0.001;
  if (hasVibSat || uHasHsl == 1) {
    vec3 lin = srgbToLinear(col);
    if (hasVibSat) {
      vec3 lab = linearSrgbToOklab(lin);
      float C = length(lab.yz);
      if (C > 1e-6) {
        float normC = min(1.0, C / 0.26);
        float skinGuard = 1.0;
        if (vib > 0.0) {
          float hDeg = degrees(atan(lab.z, lab.y));
          if (hDeg < 0.0) hDeg += 360.0;
          float distSkin = abs(hDeg - 48.0) / 26.0;
          if (distSkin < 1.0) {
            float isSkin = 1.0 - distSkin * distSkin;
            skinGuard = 1.0 - isSkin * 0.62;
          }
        }
        float vibWeight = vib >= 0.0 ? (1.0 - normC * 0.78) * skinGuard : 1.0 - normC * 0.25;
        float chromaMul = max(0.0, 1.0 + sat + vib * 0.85 * vibWeight);
        lin = oklabToLinearSrgb(vec3(lab.x, lab.yz * chromaMul));
      }
    }
    if (uHasHsl == 1) {
      lin = applyOklchSixColorHsl(lin);
    }
    col = linearToSrgb(lin);
  }

  if (uHasCg == 1) {
    col = applyColorGrading(col);
  }

  if (uHasLook == 1 && uLookIntensity > 0.001) {
    vec3 lutCoord = (clamp(col, 0.0, 1.0) * (uLookSize - 1.0) + 0.5) / uLookSize;
    vec3 lutCol = texture(uLookTex, lutCoord).rgb;
    col = mix(col, lutCol, uLookIntensity);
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

// Stage F: Post-develop 2-ring Film Halation scatter (reacts dynamically to Exposure/Highlights/Look!)
float samplePostDevelopHalation(vec2 suv, float thr, float invSpan, float spread) {
  vec2 r1 = uTexelSize * (spread * 0.48);
  vec2 r2 = uTexelSize * (spread * 1.08);
  const vec2 DIRS[8] = vec2[8](
    vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
    vec2(0.7071, 0.7071), vec2(-0.7071, 0.7071), vec2(0.7071, -0.7071), vec2(-0.7071, -0.7071)
  );
  float acc = 0.0;
  float wSum = 0.0;
  // Center + inner ring (higher weight) + outer ring (wider warm bleed)
  for (int i = 0; i < 8; i++) {
    vec3 c1 = evalPointDevelop(decodeInputToSrgb(texture(uPhotoTex, clamp(suv + DIRS[i] * r1, vec2(0.0), vec2(1.0))).rgb));
    float p1 = max(c1.r, max(c1.g, c1.b));
    if (p1 > thr) {
      float ex = (p1 - thr) * invSpan;
      acc += ex * ex * 1.4;
    }
    wSum += 1.4;
    vec3 c2 = evalPointDevelop(decodeInputToSrgb(texture(uPhotoTex, clamp(suv + DIRS[i] * r2, vec2(0.0), vec2(1.0))).rgb));
    float p2 = max(c2.r, max(c2.g, c2.b));
    if (p2 > thr) {
      float ex = (p2 - thr) * invSpan;
      acc += ex * ex * 0.65;
    }
    wSum += 0.65;
  }
  return acc / max(1.0, wSum);
}

vec3 developAtUv(vec2 uv) {
  vec2 suv = mapOutputUvToSource(uv);
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    return vec3(0.04, 0.04, 0.045);
  }
  vec3 src = decodeInputToSrgb(texture(uPhotoTex, suv).rgb);

  // Stage E Step 0.5: Lens Corrections (Radial CA Red-Cyan/Blue-Yellow, Purple/Green Defringe & Lens Vignette)
  if (abs(uOpticsLens.x) > 0.25 || abs(uOpticsLens.y) > 0.25) {
    vec2 dc = suv - 0.5;
    float kR = (uOpticsLens.x / 100.0) * 0.012;
    float kB = (uOpticsLens.y / 100.0) * 0.012;
    vec3 rSmp = decodeInputToSrgb(texture(uPhotoTex, clamp(vec2(0.5) + dc * (1.0 + kR), vec2(0.0), vec2(1.0))).rgb);
    vec3 bSmp = decodeInputToSrgb(texture(uPhotoTex, clamp(vec2(0.5) + dc * (1.0 + kB), vec2(0.0), vec2(1.0))).rgb);
    src = vec3(rSmp.r, src.g, bSmp.b);
  }
  if (uOpticsLens.z > 0.25) {
    float lC = dot(src, LUMA_W);
    float lL = dot(decodeInputToSrgb(texture(uPhotoTex, suv - vec2(uTexelSize.x, 0.0)).rgb), LUMA_W);
    float lR = dot(decodeInputToSrgb(texture(uPhotoTex, suv + vec2(uTexelSize.x, 0.0)).rgb), LUMA_W);
    float lU = dot(decodeInputToSrgb(texture(uPhotoTex, suv - vec2(0.0, uTexelSize.y)).rgb), LUMA_W);
    float lD = dot(decodeInputToSrgb(texture(uPhotoTex, suv + vec2(0.0, uTexelSize.y)).rgb), LUMA_W);
    float lumN = max(max(abs(lC - lL), abs(lC - lR)), max(abs(lC - lU), abs(lC - lD)));
    float edgeW = smoothstep(0.04, 0.22, lumN);
    float pEx = min(src.r, src.b) - src.g;
    float gEx = src.g - max(src.r, src.b);
    float fringe = max(smoothstep(0.04, 0.28, pEx), smoothstep(0.06, 0.30, gEx) * 0.75);
    float kill = fringe * edgeW * clamp(uOpticsLens.z / 100.0, 0.0, 1.0);
    src = mix(src, vec3(lC), kill);
  }
  if (abs(uOpticsLens.w) > 0.25) {
    vec2 dv = (suv - 0.5) * 2.0;
    float r2 = min(2.0, dot(dv, dv));
    float gain = max(0.25, 1.0 + (uOpticsLens.w / 100.0) * 0.55 * (r2 * 0.55 + r2 * r2 * 0.22));
    src = clamp(src * gain, 0.0, 1.0);
  }

  vec3 blurFine = decodeInputToSrgb(uUseSeparableBlur == 1 ? texture(uBlurFineTex, suv).rgb : sampleRing9(suv, 2.0));
  vec3 blurWide = decodeInputToSrgb(uUseSeparableBlur == 1 ? texture(uBlurWideTex, suv).rgb : sampleRing9(suv, 10.0));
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

  // Step 2: C7 Edge-Aware Atmospheric Dehaze (bilateral edge guard prevents skyline halos!)
  if (abs(uDehaze) > 0.5) {
    float d = uDehaze / 100.0;
    float localMin = min(col.r, min(col.g, col.b));
    float wideMin = min(blurWide.r, min(blurWide.g, blurWide.b));
    float edgeW = exp(-((wideMin - localMin) * (wideMin - localMin)) / (2.0 * 0.14 * 0.14));
    float airEst = mix(localMin, wideMin, edgeW);
    if (d > 0.0) {
      float t = max(0.28, 1.0 - d * 0.72 * airEst);
      vec3 res = clamp((col - 0.94 * (1.0 - t)) / t, 0.0, 1.0);
      float y = dot(res, LUMA_W);
      col = clamp(vec3(y) + (res - vec3(y)) * (1.0 + d * 0.14), 0.0, 1.0);
    } else {
      float h = -d * 0.38;
      col = mix(col, vec3(0.86, 0.88, 0.91), h);
    }
  }

  // Step 3: Point Tone + Bradford WB + OKLCh Color + Curves + OKLCh HSL + 3-Way Color Grading + Look LUT
  col = evalPointDevelop(col);

  // Step 3.7: Stage E Local Masks (Point adjustments)
  if (uMaskCount > 0) {
    col = applyLocalMasksPoint(col, suv);
  }

  // Step 4: C7 Presence (Texture + Edge-Aware Clarity + Local Mask Clarity) & Edge-Masked Sharpening
  float yDelta = 0.0;
  float ySrc = dot(src, LUMA_W);
  if (abs(uTexture) > 0.5) {
    float yFine = dot(blurFine, LUMA_W);
    float hiFreq = ySrc - yFine;
    float clamped = hiFreq / (1.0 + abs(hiFreq) * 4.0);
    yDelta += clamped * (uTexture / 100.0) * 0.55;
  }
  float localClaritySum = 0.0;
  if (uMaskCount > 0) {
    float yMaskCur = clamp(dot(col, LUMA_W), 0.0, 1.0);
    for (int i = 0; i < 4; i++) {
      if (i >= uMaskCount) break;
      if (abs(uMaskAdjB[i].w) > 0.5) {
        localClaritySum += (uMaskAdjB[i].w / 100.0) * evalMaskWeight(i, suv, yMaskCur);
      }
    }
  }
  if (abs(uClarity) > 0.5 || abs(localClaritySum) > 0.005) {
    float yMid = dot(blurWide, LUMA_W);
    float yCur = dot(col, LUMA_W);
    float midMask = 4.0 * yCur * (1.0 - yCur);
    float detail = ySrc - yMid;
    // Edge-aware halo suppression matching CPU Guided Filter!
    float haloGuard = exp(-(detail * detail) / (2.0 * 0.16 * 0.16));
    yDelta += detail * haloGuard * ((uClarity / 100.0) + localClaritySum) * 0.72 * midMask;
  }
  if (uSharpenAmount > 0.5) {
    float yShp = uUseSeparableBlur == 1 && abs(uSharpenRadius - 1.2) < 0.6
      ? dot(blurFine, LUMA_W)
      : dot(decodeInputToSrgb(sampleRing9(suv, max(0.8, uSharpenRadius))), LUMA_W);
    float diff = ySrc - yShp;
    float thr = (uSharpenMasking / 100.0) * 0.06;
    float mask = thr <= 1e-4 ? 1.0 : smoothstep(thr * 0.4, thr * 1.6, abs(diff));
    yDelta += diff * (uSharpenAmount / 100.0) * 1.15 * mask;
  }

  col = clamp(col + vec3(yDelta), 0.0, 1.0);

  // Step 4.5: Stage F Post-Develop Film Halation, Post-Crop Vignette & Organic Film Grain
  if (uOpticsHalation.x > 0.25) {
    float thr = clamp(uOpticsHalation.y, 0.5, 0.98);
    float invSpan = 1.0 / max(0.02, 1.0 - thr);
    float spread = uOpticsHalation.z * 6.5 * max(0.6, uOpticsGrain.w);
    float glow = samplePostDevelopHalation(suv, thr, invSpan, spread);
    float gVal = glow * (uOpticsHalation.x / 100.0) * 0.65;
    if (gVal > 0.00005) {
      vec3 lin = srgbToLinear(col) + vec3(gVal * 1.0, gVal * 0.24, gVal * 0.05);
      col = linearToSrgb(lin);
    }
  }

  if (abs(uOpticsVignette.x) > 0.25) {
    col = clamp(col * evalVignetteGain(suv), 0.0, 1.0);
  }

  if (uOpticsGrain.x > 0.25) {
    float yLum = dot(col, LUMA_W);
    float dg = evalFilmGrain(suv * uPhotoDims, yLum);
    col = clamp(col + vec3(dg), 0.0, 1.0);
  }

  // Optional Rubylith Mask Overlay when hovering/inspecting a local mask in UI
  if (uMaskOverlayIdx >= 0 && uMaskOverlayIdx < uMaskCount) {
    float ovW = evalMaskWeight(uMaskOverlayIdx, suv, clamp(dot(col, LUMA_W), 0.0, 1.0));
    col = mix(col, vec3(0.95, 0.16, 0.22), ovW * 0.42);
  }

  // Stage F: Highlight / Shadow Clipping Warning Overlay (key J)
  if (uShowClipping == 1) {
    float hiPeak = max(col.r, max(col.g, col.b));
    float loMin = min(col.r, min(col.g, col.b));
    if (hiPeak >= 0.992) {
      col = vec3(1.0, 0.16, 0.16);
    } else if (loMin <= 0.008) {
      col = vec3(0.14, 0.48, 1.0);
    }
  }

  return col;
}

void main() {
  vec2 origUv = mapOutputUvToSource(vUv);
  if (uCompareMode == 3) {
    fragColor = vec4(decodeInputToSrgb(texture(uPhotoTex, clamp(origUv, vec2(0.0), vec2(1.0))).rgb), 1.0);
    return;
  }
  if (uCompareMode == 2) {
    if (vUv.x < 0.5) {
      vec2 subUv = mapOutputUvToSource(vec2(vUv.x * 2.0, vUv.y));
      fragColor = vec4(decodeInputToSrgb(texture(uPhotoTex, clamp(subUv, vec2(0.0), vec2(1.0))).rgb), 1.0);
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
      fragColor = vec4(decodeInputToSrgb(texture(uPhotoTex, clamp(origUv, vec2(0.0), vec2(1.0))).rgb), 1.0);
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
  private lookTex: WebGLTexture | null = null;
  private uploadedLookSig: string | null = null;
  private uploadedLookSize = 2;
  private lookTexA: WebGLTexture | null = null;
  private uploadedLookSigA: string | null = null;
  private uploadedLookSizeA = 2;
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

  // Pre-allocated uniform scratch buffers (zero per-frame GC churn at 60 FPS!)
  private readonly scratchMat3 = new Float32Array(9);
  private readonly scratchHsl = new Float32Array(24);
  private readonly scratchMaskMeta = new Float32Array(16);
  private readonly scratchMaskGeom = new Float32Array(16);
  private readonly scratchMaskAdjA = new Float32Array(16);
  private readonly scratchMaskAdjB = new Float32Array(16);
  private readonly scratchMaskWb = new Float32Array(36);
  private readonly scratchMaskHasWb = new Int32Array(4);
  private readonly scratchCurveFloat = new Float32Array(1024 * 4);
  private readonly scratchCurveByte = new Uint8Array(256 * 4);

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
      'uPhotoTex', 'uCurveTex', 'uBlurFineTex', 'uBlurWideTex', 'uLookTex', 'uHasLook', 'uLookIntensity', 'uLookSize', 'uUseSeparableBlur', 'uTexelSize',
      'uCompareMode', 'uSplitPos',
      'uCropRect', 'uStraightenRad', 'uAutoZoomInv', 'uRotate90', 'uRotAspect', 'uApplyCrop',
      'uInputMat', 'uInputTransfer', 'uWbMat', 'uHasWb',
      'uExposure', 'uContrast', 'uHighlights', 'uShadows', 'uWhites', 'uBlacks',
      'uTemp', 'uTint', 'uVibrance', 'uSaturation',
      'uTexture', 'uClarity', 'uDehaze',
      'uSharpenAmount', 'uSharpenRadius', 'uSharpenMasking', 'uDenoiseLuma', 'uDenoiseChroma',
      'uHsl', 'uHasHsl', 'uHasCurves',
      'uHasCg', 'uCgSh', 'uCgMid', 'uCgHi', 'uCgParams',
      'uMaskCount', 'uMaskOverlayIdx', 'uShowClipping', 'uMaskMeta', 'uMaskGeom', 'uMaskAdjA', 'uMaskAdjB', 'uMaskWbMat', 'uMaskHasWb',
      'uOpticsGrain', 'uOpticsHalation', 'uOpticsVignette', 'uOpticsLens', 'uPhotoDims',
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
    this.lookTex = this.createLookTex3D(gl);
    this.lookTexA = this.createLookTex3D(gl);
  }

  private createLookTex3D(gl: WebGL2RenderingContext): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    // 2×2×2 identity seed so sampler3D is always complete even when uHasLook == 0
    const id = new Uint8Array([
      0, 0, 0, 255,   255, 0, 0, 255,
      0, 255, 0, 255, 255, 255, 0, 255,
      0, 0, 255, 255, 255, 0, 255, 255,
      0, 255, 255, 255, 255, 255, 255, 255,
    ]);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 2, 2, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, id);
    return tex;
  }

  private uploadLookIfNeeded(gl: WebGL2RenderingContext, key: string, lut: CompiledLut3D, slot: 'main' | 'a' = 'main') {
    const tex = slot === 'a' ? this.lookTexA : this.lookTex;
    const prevSig = slot === 'a' ? this.uploadedLookSigA : this.uploadedLookSig;
    if (!tex || prevSig === key) return;
    const s = lut.size;
    const total = s * s * s;
    const rgba = new Uint8Array(total * 4);
    const src = lut.data;
    for (let i = 0; i < total; i++) {
      const p3 = i * 3;
      const p4 = i * 4;
      const r = src[p3];
      const g = src[p3 + 1];
      const b = src[p3 + 2];
      rgba[p4] = Math.round((r < 0 ? 0 : r > 1 ? 1 : r) * 255);
      rgba[p4 + 1] = Math.round((g < 0 ? 0 : g > 1 ? 1 : g) * 255);
      rgba[p4 + 2] = Math.round((b < 0 ? 0 : b > 1 ? 1 : b) * 255);
      rgba[p4 + 3] = 255;
    }
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, s, s, s, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    if (slot === 'a') {
      this.uploadedLookSigA = key;
      this.uploadedLookSizeA = s;
    } else {
      this.uploadedLookSig = key;
      this.uploadedLookSize = s;
    }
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
    const sig = buildCurvesSignature(curves);
    if (this.uploadedCurveSig === sig) return;
    const evalY = buildToneCurveEvaluator(curves.y);
    const evalR = buildToneCurveEvaluator(curves.r);
    const evalG = buildToneCurveEvaluator(curves.g);
    const evalB = buildToneCurveEvaluator(curves.b);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    if (this.hasFloatLinear) {
      // Stage F: 1024-step RGBA32F float tone curves eliminate 8-bit quantization on 16-bit RAW gradients
      const steps = 1024;
      const fLut = this.scratchCurveFloat;
      const inv = 1 / (steps - 1);
      for (let i = 0; i < steps; i++) {
        const x = i * inv;
        fLut[i * 4] = evalR(x);
        fLut[i * 4 + 1] = evalG(x);
        fLut[i * 4 + 2] = evalB(x);
        fLut[i * 4 + 3] = evalY(x);
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, steps, 1, 0, gl.RGBA, gl.FLOAT, fLut);
    } else {
      const lut = this.scratchCurveByte;
      for (let i = 0; i < 256; i++) {
        const x = i / 255;
        lut[i * 4] = Math.round(evalR(x) * 255);
        lut[i * 4 + 1] = Math.round(evalG(x) * 255);
        lut[i * 4 + 2] = Math.round(evalB(x) * 255);
        lut[i * 4 + 3] = Math.round(evalY(x) * 255);
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    }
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

  private bindDevelopUniforms(
    gl: WebGL2RenderingContext,
    st: PhotoDevelopState,
    inputColorSpace: PhotoInputColorSpace,
    inputLinear: boolean,
    externalLookLut?: CompiledLut3D | null,
    lookSlot: 'main' | 'a' = 'main',
    maskOverlayIdx = -1,
    showClipping = false
  ) {
    this.uploadCurvesIfNeeded(st);
    const activeTex = lookSlot === 'a' ? this.lookTexA : this.lookTex;
    const resolvedLook = resolvePhotoLookLut(st.look, externalLookLut);
    if (resolvedLook && activeTex) {
      this.uploadLookIfNeeded(gl, resolvedLook.key, resolvedLook.lut, lookSlot);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_3D, activeTex);
      gl.uniform1i(this.uniforms.uLookTex, 4);
      gl.uniform1i(this.uniforms.uHasLook, 1);
      gl.uniform1f(this.uniforms.uLookIntensity, resolvedLook.intensity);
      gl.uniform1f(this.uniforms.uLookSize, lookSlot === 'a' ? this.uploadedLookSizeA : this.uploadedLookSize);
    } else {
      if (activeTex) {
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_3D, activeTex);
        gl.uniform1i(this.uniforms.uLookTex, 4);
      }
      gl.uniform1i(this.uniforms.uHasLook, 0);
      gl.uniform1f(this.uniforms.uLookIntensity, 0);
      gl.uniform1f(this.uniforms.uLookSize, lookSlot === 'a' ? this.uploadedLookSizeA : this.uploadedLookSize);
    }
    const inMat = getInputToLinearSrgbMatrix(inputColorSpace);
    const inTransfer = inputLinear ? 1 : inputColorSpace === 'adobe_rgb' ? 2 : 0;
    gl.uniformMatrix3fv(this.uniforms.uInputMat, false, toGlMat3(inMat, this.scratchMat3));
    gl.uniform1i(this.uniforms.uInputTransfer, inTransfer);

    const hasWb = Math.abs(st.temp) > 0.1 || Math.abs(st.tint) > 0.1;
    gl.uniform1i(this.uniforms.uHasWb, hasWb ? 1 : 0);
    gl.uniformMatrix3fv(
      this.uniforms.uWbMat,
      false,
      toGlMat3(hasWb ? buildBradfordWbMatrix(st.temp, st.tint) : IDENTITY_GL_MAT3, this.scratchMat3)
    );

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

    const hslFlat = this.scratchHsl;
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

    // Stage E: 3-Way Color Grading uniforms
    const cg = prepareColorGrading(st.colorGrading);
    if (cg) {
      gl.uniform1i(this.uniforms.uHasCg, 1);
      gl.uniform4f(this.uniforms.uCgSh, cg.shR, cg.shG, cg.shB, cg.shLum);
      gl.uniform4f(this.uniforms.uCgMid, cg.midR, cg.midG, cg.midB, cg.midLum);
      gl.uniform4f(this.uniforms.uCgHi, cg.hiR, cg.hiG, cg.hiB, cg.hiLum);
      gl.uniform2f(this.uniforms.uCgParams, cg.pivot, cg.blendWidth);
    } else {
      gl.uniform1i(this.uniforms.uHasCg, 0);
    }

    // Stage E: Local Masks uniforms (up to 4) — pre-allocated scratch buffers (zero GC per frame)
    const masksSrc: PhotoLocalMask[] = st.masks ?? [];
    const maskCount = Math.min(MAX_PHOTO_MASKS, masksSrc.length);
    const metaFlat = this.scratchMaskMeta;
    const geomFlat = this.scratchMaskGeom;
    const adjAFlat = this.scratchMaskAdjA;
    const adjBFlat = this.scratchMaskAdjB;
    const maskWbFlat = this.scratchMaskWb;
    const maskHasWb = this.scratchMaskHasWb;
    metaFlat.fill(0);
    geomFlat.fill(0);
    adjAFlat.fill(0);
    adjBFlat.fill(0);
    maskWbFlat.fill(0);
    maskHasWb.fill(0);
    for (let i = 0; i < 4; i++) {
      // Default identity matrix per slot
      maskWbFlat[i * 9] = 1;
      maskWbFlat[i * 9 + 4] = 1;
      maskWbFlat[i * 9 + 8] = 1;
    }
    for (let i = 0; i < maskCount; i++) {
      const m = masksSrc[i];
      const o4 = i * 4;
      const kindCode = m.kind === 'radial' ? 1 : m.kind === 'luma' ? 2 : 0;
      metaFlat[o4] = kindCode;
      metaFlat[o4 + 1] = m.invert ? 1 : 0;
      metaFlat[o4 + 2] = m.enabled ? m.opacity / 100 : 0;
      metaFlat[o4 + 3] = m.kind === 'luma' ? m.lumaFeather : m.feather / 100;
      if (m.kind === 'linear') {
        geomFlat[o4] = m.x1; geomFlat[o4 + 1] = m.y1; geomFlat[o4 + 2] = m.x2; geomFlat[o4 + 3] = m.y2;
      } else if (m.kind === 'radial') {
        geomFlat[o4] = m.cx; geomFlat[o4 + 1] = m.cy; geomFlat[o4 + 2] = m.rx; geomFlat[o4 + 3] = m.ry;
      } else {
        geomFlat[o4] = m.lumaMin; geomFlat[o4 + 1] = m.lumaMax; geomFlat[o4 + 2] = 0; geomFlat[o4 + 3] = 0;
      }
      adjAFlat[o4] = Math.abs(m.exposure) > 0.002 ? Math.pow(2, m.exposure) : 1;
      adjAFlat[o4 + 1] = m.contrast;
      adjAFlat[o4 + 2] = m.highlights;
      adjAFlat[o4 + 3] = m.shadows;
      adjBFlat[o4] = m.temp;
      adjBFlat[o4 + 1] = m.tint;
      adjBFlat[o4 + 2] = m.saturation;
      adjBFlat[o4 + 3] = m.clarity;
      if (Math.abs(m.temp) > 0.2 || Math.abs(m.tint) > 0.2) {
        maskHasWb[i] = 1;
        toGlMat3(buildBradfordWbMatrix(m.temp, m.tint), maskWbFlat, i * 9);
      }
    }
    gl.uniform1i(this.uniforms.uMaskCount, maskCount);
    gl.uniform1i(this.uniforms.uMaskOverlayIdx, maskOverlayIdx);
    gl.uniform1i(this.uniforms.uShowClipping, showClipping ? 1 : 0);
    gl.uniform4fv(this.uniforms.uMaskMeta, metaFlat);
    gl.uniform4fv(this.uniforms.uMaskGeom, geomFlat);
    gl.uniform4fv(this.uniforms.uMaskAdjA, adjAFlat);
    gl.uniform4fv(this.uniforms.uMaskAdjB, adjBFlat);
    gl.uniformMatrix3fv(this.uniforms.uMaskWbMat, false, maskWbFlat);
    gl.uniform1iv(this.uniforms.uMaskHasWb, maskHasWb);

    // Stage E: Optics, Grain, Halation, Vignette & Lens Corrections
    const opt = st.optics ?? DEFAULT_PHOTO_OPTICS;
    const resScale = Math.max(0.6, Math.min(3.0, Math.max(this.photoW, this.photoH) / 1400));
    gl.uniform4f(this.uniforms.uOpticsGrain, opt.grainAmount, opt.grainSize, opt.grainRoughness, resScale);
    gl.uniform4f(this.uniforms.uOpticsHalation, opt.halationAmount, opt.halationThreshold, opt.halationSpread, 0);
    gl.uniform4f(this.uniforms.uOpticsVignette, opt.vignetteAmount, opt.vignetteMidpoint, opt.vignetteFeather, opt.vignetteRoundness);
    gl.uniform4f(this.uniforms.uOpticsLens, opt.caRedCyan, opt.caBlueYellow, opt.defringeAmount, opt.lensVignette);
    gl.uniform2f(this.uniforms.uPhotoDims, Math.max(1, this.photoW), Math.max(1, this.photoH));
  }

  render(params: {
    still: LoadedStill;
    raw16Override?: {
      rgb16: Uint16Array;
      width: number;
      height: number;
      key: string;
      inputColorSpace?: PhotoInputColorSpace;
      inputLinear?: boolean;
    } | null;
    develop: PhotoDevelopState;
    compareDevelopA?: PhotoDevelopState | null;
    lookLut?: CompiledLut3D | null;
    /** Optional independent `.cube` LUT for Snapshot A during split-view A/B comparison */
    lookLutA?: CompiledLut3D | null;
    /** Optional active mask index (0..3) to draw rubylith mask overlay on canvas */
    maskOverlayIdx?: number;
    /** Stage F: Highlight/Shadow clipping warning overlay (key J) */
    showClipping?: boolean;
    /** Stage F: When editing crop interactively on-canvas, show full rotated frame under Crop Box overlay */
    suppressCropPreview?: boolean;
    compareMode: PhotoCompareMode;
    splitPos: number;
    bypassOriginal?: boolean;
  }) {
    const gl = this.gl;
    if (!gl || !this.program || !this.photoTex || !this.curveTex) return;
    this.uploadPhoto(params.still, params.raw16Override);
    const inputColorSpace: PhotoInputColorSpace = params.raw16Override?.inputColorSpace ?? 'srgb';
    const inputLinear = Boolean(params.raw16Override?.inputLinear);

    const checkSpatial = (d?: PhotoDevelopState | null) =>
      Boolean(
        d &&
          (Math.abs(d.texture) > 0.5 ||
            Math.abs(d.clarity) > 0.5 ||
            Math.abs(d.dehaze) > 0.5 ||
            d.sharpenAmount > 0.5 ||
            d.denoiseLuma > 0.5 ||
            d.denoiseChroma > 0.5 ||
            hasActiveMaskClarity(d.masks) ||
            (d.optics?.halationAmount ?? 0) > 0.25)
      );
    const needSpatial = checkSpatial(params.develop) || checkSpatial(params.compareDevelopA);
    if (needSpatial) {
      this.ensureBlurPyramids(gl);
    }

    const rawCrop = params.develop.crop ?? DEFAULT_PHOTO_CROP;
    const effectiveCrop = params.suppressCropPreview
      ? { ...DEFAULT_PHOTO_CROP, rotate90: rawCrop.rotate90, straightenDeg: rawCrop.straightenDeg }
      : rawCrop;
    const swap = effectiveCrop.rotate90 === 90 || effectiveCrop.rotate90 === 270;
    const baseW = Math.max(16, Math.round((swap ? this.photoH : this.photoW) * effectiveCrop.w));
    const baseH = Math.max(16, Math.round((swap ? this.photoW : this.photoH) * effectiveCrop.h));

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
    this.bindGeometryUniforms(gl, effectiveCrop);

    if (params.compareMode === 'ab-wipe' && params.compareDevelopA && !params.bypassOriginal) {
      const splitPx = Math.max(1, Math.min(targetW - 1, Math.round(params.splitPos * targetW)));
      gl.enable(gl.SCISSOR_TEST);

      gl.scissor(0, 0, splitPx, targetH);
      gl.uniform1i(this.uniforms.uCompareMode, 0);
      this.bindDevelopUniforms(
        gl,
        params.compareDevelopA,
        inputColorSpace,
        inputLinear,
        params.lookLutA ?? params.lookLut,
        'a',
        -1,
        Boolean(params.showClipping)
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.scissor(splitPx, 0, targetW - splitPx, targetH);
      gl.uniform1i(this.uniforms.uCompareMode, 0);
      this.bindDevelopUniforms(
        gl,
        params.develop,
        inputColorSpace,
        inputLinear,
        params.lookLut,
        'main',
        params.maskOverlayIdx ?? -1,
        Boolean(params.showClipping)
      );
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
    this.bindDevelopUniforms(
      gl,
      params.develop,
      inputColorSpace,
      inputLinear,
      params.lookLut,
      'main',
      params.maskOverlayIdx ?? -1,
      Boolean(params.showClipping)
    );
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    if (!this.gl) return;
    this.disposeBlurTargets(this.gl);
    if (this.photoTex) this.gl.deleteTexture(this.photoTex);
    if (this.curveTex) this.gl.deleteTexture(this.curveTex);
    if (this.lookTex) this.gl.deleteTexture(this.lookTex);
    if (this.lookTexA) this.gl.deleteTexture(this.lookTexA);
    if (this.program) this.gl.deleteProgram(this.program);
    if (this.blurProgram) this.gl.deleteProgram(this.blurProgram);
    this.gl = null;
    this.program = null;
    this.blurProgram = null;
  }
}
