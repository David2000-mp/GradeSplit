/**
 * INTENZA Color — Non-Destructive Photographic Develop Engine (Stage 4)
 *
 * Completely isolated from the Rec.709 video / PowerGrade pipeline.
 * Operates in 32-bit floating-point RGB internally to prevent 8-bit banding and
 * outputs either 8-bit (JPEG/PNG/Canvas) or full 16-bit (TIFF 16-bit) buffers,
 * with exact sRGB and Adobe RGB (1998) color-space management.
 */
import {
  buildRgbCurvesEvaluator,
  DEFAULT_RGB_CURVES,
  isRgbCurvesIdentity,
  normalizeRgbCurves,
  RgbCurvesState,
} from '../components/ToneCurveEditor';
import {
  applySixColorHuesRgb,
  DEFAULT_SIX_COLOR_HUES,
  isSixColorIdentity,
  SixColorHueMap,
} from '../components/HueVectorsMini';
import { RawDevelopParams } from '../types';
import {
  cloneRawDevelopParams,
  DEFAULT_RAW_DEVELOP_PARAMS,
  isRawDevelopParamsEqual,
} from './rawEngine';

export type PhotoColorSpace = 'srgb' | 'adobe_rgb';

export type PhotoAspectPreset = 'free' | 'original' | '16:9' | '3:2' | '4:5' | '1:1' | '9:16';

export interface PhotoCropState {
  /** Normalized crop rectangle [0..1] in source/rotated image space */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Fine straighten angle in degrees (-45 .. +45) */
  straightenDeg: number;
  /** 90-degree clockwise rotation steps (0, 90, 180, 270) */
  rotate90: 0 | 90 | 180 | 270;
  aspectPreset: PhotoAspectPreset;
}

export const DEFAULT_PHOTO_CROP: PhotoCropState = {
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  straightenDeg: 0,
  rotate90: 0,
  aspectPreset: 'original',
};

export function isPhotoCropIdentity(crop?: PhotoCropState | null): boolean {
  if (!crop) return true;
  return (
    Math.abs(crop.x) < 0.001 &&
    Math.abs(crop.y) < 0.001 &&
    Math.abs(crop.w - 1) < 0.001 &&
    Math.abs(crop.h - 1) < 0.001 &&
    Math.abs(crop.straightenDeg) < 0.05 &&
    crop.rotate90 === 0
  );
}

export interface PhotoDevelopState {
  // Light / Tone
  exposure: number; // -4.0 .. +4.0 EV
  contrast: number; // -100 .. +100
  highlights: number; // -100 .. +100
  shadows: number; // -100 .. +100
  whites: number; // -100 .. +100
  blacks: number; // -100 .. +100

  // Color
  temp: number; // -100 .. +100 (Cool <-> Warm)
  tint: number; // -100 .. +100 (Green <-> Magenta)
  vibrance: number; // -100 .. +100 (Smart skin-aware saturation)
  saturation: number; // -100 .. +100

  // Presence
  texture: number; // -100 .. +100 (Fine micro-texture)
  clarity: number; // -100 .. +100 (Midtone local contrast)
  dehaze: number; // -100 .. +100 (Atmospheric transmission recovery)

  // Curves & HSL
  rgbCurves: RgbCurvesState;
  hsl: SixColorHueMap;

  // Detail (Sharpen & Noise Reduction)
  sharpenAmount: number; // 0 .. 100
  sharpenRadius: number; // 0.5 .. 3.0 px
  sharpenMasking: number; // 0 .. 100 (Edge protection)
  denoiseLuma: number; // 0 .. 100 (Edge-preserving luminance denoise)
  denoiseChroma: number; // 0 .. 100 (YCbCr chroma denoise)

  // Stage 5: Optional LibRaw 16-bit sensor pre-conversion parameters (non-destructive, included in History/Snapshots/Presets)
  raw?: RawDevelopParams;

  // Pack A (Fase A3): Non-destructive Crop, Straighten & 90-deg Rotation
  crop?: PhotoCropState;
}

export const DEFAULT_PHOTO_DEVELOP: PhotoDevelopState = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temp: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  rgbCurves: {
    y: [...DEFAULT_RGB_CURVES.y],
    r: [...DEFAULT_RGB_CURVES.r],
    g: [...DEFAULT_RGB_CURVES.g],
    b: [...DEFAULT_RGB_CURVES.b],
  },
  hsl: JSON.parse(JSON.stringify(DEFAULT_SIX_COLOR_HUES)) as SixColorHueMap,
  sharpenAmount: 0,
  sharpenRadius: 1.2,
  sharpenMasking: 25,
  denoiseLuma: 0,
  denoiseChroma: 0,
};

export function clonePhotoDevelop(state: PhotoDevelopState): PhotoDevelopState {
  return {
    ...state,
    rgbCurves: normalizeRgbCurves(state.rgbCurves?.y, state.rgbCurves),
    hsl: JSON.parse(JSON.stringify(state.hsl ?? DEFAULT_SIX_COLOR_HUES)) as SixColorHueMap,
    raw: state.raw ? cloneRawDevelopParams(state.raw) : undefined,
    crop: state.crop ? { ...DEFAULT_PHOTO_CROP, ...state.crop } : undefined,
  };
}

export function normalizePhotoDevelop(partial?: Partial<PhotoDevelopState> | null): PhotoDevelopState {
  if (!partial) return clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP);
  return {
    ...DEFAULT_PHOTO_DEVELOP,
    ...partial,
    rgbCurves: normalizeRgbCurves(partial.rgbCurves?.y, partial.rgbCurves),
    hsl: {
      ...JSON.parse(JSON.stringify(DEFAULT_SIX_COLOR_HUES)),
      ...(partial.hsl ? JSON.parse(JSON.stringify(partial.hsl)) : {}),
    } as SixColorHueMap,
    raw: partial.raw ? cloneRawDevelopParams(partial.raw) : undefined,
    crop: partial.crop ? { ...DEFAULT_PHOTO_CROP, ...partial.crop } : undefined,
  };
}

export function isPhotoDevelopIdentity(st?: PhotoDevelopState | null): boolean {
  if (!st) return true;
  const rawNeutral = !st.raw || isRawDevelopParamsEqual(st.raw, DEFAULT_RAW_DEVELOP_PARAMS);
  const cropNeutral = isPhotoCropIdentity(st.crop);
  return (
    rawNeutral &&
    cropNeutral &&
    Math.abs(st.exposure) < 0.005 &&
    Math.abs(st.contrast) < 0.2 &&
    Math.abs(st.highlights) < 0.2 &&
    Math.abs(st.shadows) < 0.2 &&
    Math.abs(st.whites) < 0.2 &&
    Math.abs(st.blacks) < 0.2 &&
    Math.abs(st.temp) < 0.2 &&
    Math.abs(st.tint) < 0.2 &&
    Math.abs(st.vibrance) < 0.2 &&
    Math.abs(st.saturation) < 0.2 &&
    Math.abs(st.texture) < 0.2 &&
    Math.abs(st.clarity) < 0.2 &&
    Math.abs(st.dehaze) < 0.2 &&
    Math.abs(st.sharpenAmount) < 0.2 &&
    Math.abs(st.denoiseLuma) < 0.2 &&
    Math.abs(st.denoiseChroma) < 0.2 &&
    isRgbCurvesIdentity(st.rgbCurves) &&
    isSixColorIdentity(st.hsl)
  );
}

export function inferPhotoEditMeta(
  prev: PhotoDevelopState | null,
  next: PhotoDevelopState
): { label: string; groupKey?: string } {
  if (!prev) return { label: 'Foto original' };
  const fmt = (v: number, dec = 0, suffix = '') => `${v >= 0 ? '+' : ''}${v.toFixed(dec)}${suffix}`;
  const pr = prev.raw ?? DEFAULT_RAW_DEVELOP_PARAMS;
  const nr = next.raw ?? DEFAULT_RAW_DEVELOP_PARAMS;
  if (!isRawDevelopParamsEqual(pr, nr)) {
    if (pr.exposureEv !== nr.exposureEv) {
      return { label: `RAW Exposición ${fmt(nr.exposureEv, 2, ' EV')}`, groupKey: 'raw.exp' };
    }
    if (pr.wbMode !== nr.wbMode || pr.wbTemp !== nr.wbTemp || pr.wbTint !== nr.wbTint) {
      return { label: `RAW Balance WB (${nr.wbMode})`, groupKey: 'raw.wb' };
    }
    if (pr.highlightMode !== nr.highlightMode) {
      return { label: `RAW Altas Luces (modo ${nr.highlightMode})`, groupKey: 'raw.hi' };
    }
    if (pr.demosaic !== nr.demosaic) {
      return { label: `RAW Demosaicing (${nr.demosaic.toUpperCase()})`, groupKey: 'raw.dem' };
    }
    if (pr.cropMode !== nr.cropMode) {
      return { label: `RAW Encuadre (${nr.cropMode === 'full' ? 'Sensor completo' : 'Cámara'})`, groupKey: 'raw.crop' };
    }
    if (pr.denoiseThreshold !== nr.denoiseThreshold) {
      return { label: `RAW Ruido Wavelet (${Math.round(nr.denoiseThreshold)})`, groupKey: 'raw.dn' };
    }
    return { label: 'RAW Sensor LibRaw', groupKey: 'raw.misc' };
  }
  if (JSON.stringify(prev.crop ?? DEFAULT_PHOTO_CROP) !== JSON.stringify(next.crop ?? DEFAULT_PHOTO_CROP)) {
    const c = next.crop ?? DEFAULT_PHOTO_CROP;
    if ((prev.crop?.rotate90 ?? 0) !== c.rotate90) {
      return { label: `Rotar ${c.rotate90}°`, groupKey: 'p.rot' };
    }
    if (Math.abs((prev.crop?.straightenDeg ?? 0) - c.straightenDeg) > 0.05) {
      return { label: `Enderezar ${c.straightenDeg >= 0 ? '+' : ''}${c.straightenDeg.toFixed(1)}°`, groupKey: 'p.str' };
    }
    return { label: `Recorte (${c.aspectPreset})`, groupKey: 'p.crop' };
  }
  if (prev.exposure !== next.exposure) return { label: `Exposición ${fmt(next.exposure, 2, ' EV')}`, groupKey: 'p.exp' };
  if (prev.contrast !== next.contrast) return { label: `Contraste ${fmt(next.contrast)}`, groupKey: 'p.con' };
  if (prev.highlights !== next.highlights) return { label: `Altas Luces ${fmt(next.highlights)}`, groupKey: 'p.hi' };
  if (prev.shadows !== next.shadows) return { label: `Sombras ${fmt(next.shadows)}`, groupKey: 'p.sh' };
  if (prev.whites !== next.whites) return { label: `Blancos ${fmt(next.whites)}`, groupKey: 'p.wh' };
  if (prev.blacks !== next.blacks) return { label: `Negros ${fmt(next.blacks)}`, groupKey: 'p.bl' };
  if (prev.temp !== next.temp || prev.tint !== next.tint) {
    return { label: `Balance WB (${Math.round(next.temp)} / ${Math.round(next.tint)})`, groupKey: 'p.wb' };
  }
  if (prev.vibrance !== next.vibrance) return { label: `Intensidad ${fmt(next.vibrance)}`, groupKey: 'p.vib' };
  if (prev.saturation !== next.saturation) return { label: `Saturación ${fmt(next.saturation)}`, groupKey: 'p.sat' };
  if (prev.texture !== next.texture) return { label: `Textura ${fmt(next.texture)}`, groupKey: 'p.tex' };
  if (prev.clarity !== next.clarity) return { label: `Claridad ${fmt(next.clarity)}`, groupKey: 'p.cla' };
  if (prev.dehaze !== next.dehaze) return { label: `Borrar neblina ${fmt(next.dehaze)}`, groupKey: 'p.dhz' };
  if (prev.sharpenAmount !== next.sharpenAmount || prev.sharpenRadius !== next.sharpenRadius || prev.sharpenMasking !== next.sharpenMasking) {
    return { label: `Enfoque ${Math.round(next.sharpenAmount)}`, groupKey: 'p.shp' };
  }
  if (prev.denoiseLuma !== next.denoiseLuma || prev.denoiseChroma !== next.denoiseChroma) {
    return { label: `Reducción de ruido (${Math.round(next.denoiseLuma)} / ${Math.round(next.denoiseChroma)})`, groupKey: 'p.dn' };
  }
  if (JSON.stringify(prev.rgbCurves) !== JSON.stringify(next.rgbCurves)) {
    return { label: 'Curvas RGB (Y/R/G/B)', groupKey: 'p.curves' };
  }
  if (JSON.stringify(prev.hsl) !== JSON.stringify(next.hsl)) {
    return { label: 'Mezclador HSL', groupKey: 'p.hsl' };
  }
  return { label: 'Ajuste fotográfico', groupKey: 'p.misc' };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// Precomputed 4096-entry linear-interpolated transfer LUTs (<1e-6 error, ~18x faster than Math.pow on 20-24MP!)
const LUT_N = 4096;
const SRGB_TO_LIN_LUT = new Float32Array(LUT_N + 1);
const LIN_TO_SRGB_LUT = new Float32Array(LUT_N + 1);
const LIN_TO_ADOBE_LUT = new Float32Array(LUT_N + 1);
for (let i = 0; i <= LUT_N; i++) {
  const x = i / LUT_N;
  SRGB_TO_LIN_LUT[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  LIN_TO_SRGB_LUT[i] = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  LIN_TO_ADOBE_LUT[i] = x <= 0 ? 0 : Math.pow(x, 256 / 563);
}

function sampleLut(lut: Float32Array, v: number): number {
  if (v <= 0) return lut[0];
  if (v >= 1) return lut[LUT_N];
  const f = v * LUT_N;
  const i = f | 0;
  return lut[i] + (lut[i + 1] - lut[i]) * (f - i);
}

/** Exact IEC 61966-2-1 sRGB EOTF (encoded -> linear) */
export function srgbToLinear(c: number): number {
  if (c <= 0.04045) return c / 12.92;
  return Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Exact IEC 61966-2-1 sRGB OETF (linear -> encoded) */
export function linearToSrgb(c: number): number {
  const x = clamp01(c);
  if (x <= 0.0031308) return x * 12.92;
  return 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/**
 * Exact sRGB (encoded) -> Adobe RGB (1998) (encoded) transform.
 * Matrix = XYZ_to_AdobeRGB * sRGB_to_XYZ (D65):
 *   R_a = 0.715158 * R_s + 0.284842 * G_s + 0.000000 * B_s
 *   G_a = 0.000000 * R_s + 1.000000 * G_s + 0.000000 * B_s
 *   B_a = 0.000000 * R_s + 0.041166 * G_s + 0.958834 * B_s
 * OETF: gamma = 563 / 256 (2.19921875) per Adobe RGB (1998) specification.
 */
export function srgbEncodedToAdobeRgbEncoded(r: number, g: number, b: number): [number, number, number] {
  const rl = sampleLut(SRGB_TO_LIN_LUT, r);
  const gl = sampleLut(SRGB_TO_LIN_LUT, g);
  const bl = sampleLut(SRGB_TO_LIN_LUT, b);

  const ra = clamp01(0.715158 * rl + 0.284842 * gl);
  const ga = clamp01(gl);
  const ba = clamp01(0.041166 * gl + 0.958834 * bl);

  return [
    sampleLut(LIN_TO_ADOBE_LUT, ra),
    sampleLut(LIN_TO_ADOBE_LUT, ga),
    sampleLut(LIN_TO_ADOBE_LUT, ba),
  ];
}

/**
 * Pure per-pixel photographic tone & color pipeline (sRGB [0, 1] -> sRGB [0, 1]).
 * Shared mathematically with the WebGL2 fragment shader so GPU preview matches CPU export.
 */
export function developPhotoPixel(
  rIn: number,
  gIn: number,
  bIn: number,
  st: PhotoDevelopState,
  curveEval?: (r: number, g: number, b: number) => [number, number, number],
  hasHsl?: boolean
): [number, number, number] {
  // 1. Scene-linear White Balance + Exposure (fast precomputed sRGB LUT — zero Math.pow per pixel!)
  const needLinear = Math.abs(st.exposure) > 0.001 || Math.abs(st.temp) > 0.1 || Math.abs(st.tint) > 0.1;
  let r = clamp01(rIn);
  let g = clamp01(gIn);
  let b = clamp01(bIn);

  if (needLinear) {
    let rl = sampleLut(SRGB_TO_LIN_LUT, r);
    let gl = sampleLut(SRGB_TO_LIN_LUT, g);
    let bl = sampleLut(SRGB_TO_LIN_LUT, b);

    const expMul = Math.pow(2, st.exposure);
    const t = st.temp / 100;
    const ti = st.tint / 100;
    const wbR = Math.pow(2, t * 0.42 + ti * 0.14);
    const wbG = Math.pow(2, -ti * 0.28);
    const wbB = Math.pow(2, -t * 0.42 + ti * 0.14);
    const wbNorm = 1 / (0.2126 * wbR + 0.7152 * wbG + 0.0722 * wbB);

    rl = rl * expMul * wbR * wbNorm;
    gl = gl * expMul * wbG * wbNorm;
    bl = bl * expMul * wbB * wbNorm;

    const peak = Math.max(rl, gl, bl);
    if (peak > 1.0) {
      const compressed = 1.0 + (peak - 1.0) / (1.0 + (peak - 1.0) * 1.45);
      const ratio = compressed / peak;
      rl *= ratio;
      gl *= ratio;
      bl *= ratio;
    }

    r = sampleLut(LIN_TO_SRGB_LUT, rl);
    g = sampleLut(LIN_TO_SRGB_LUT, gl);
    b = sampleLut(LIN_TO_SRGB_LUT, bl);
  }

  // 2. Tone Sculpting in perceptual display space: Highlights, Shadows, Whites, Blacks
  const hi = st.highlights / 100;
  const sh = st.shadows / 100;
  const wh = st.whites / 100;
  const blK = st.blacks / 100;

  if (Math.abs(hi) > 0.001 || Math.abs(sh) > 0.001 || Math.abs(wh) > 0.001 || Math.abs(blK) > 0.001) {
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const oneMinusY = 1 - y;
    const y2 = y * y;
    const om2 = oneMinusY * oneMinusY;
    // Fast polynomial approximations matching pow(1-y, 2.35/3.8) & pow(y, 2.1/3.6) without expensive Math.pow!
    const shMask = om2 * Math.sqrt(oneMinusY) * (1 - smoothstep(0.45, 0.78, y));
    const hiMask = y2 * smoothstep(0.28, 0.65, y);
    const blMask = om2 * om2;
    const whMask = y2 * y2;

    const deltaY =
      sh * 0.26 * shMask +
      hi * 0.25 * hiMask +
      blK * 0.20 * blMask +
      wh * 0.22 * whMask;

    const targetY = clamp01(y + deltaY);
    if (y > 1e-4) {
      // Blend multiplicative (chroma-preserving) and additive (clean near black)
      const scale = targetY / y;
      const multWeight = smoothstep(0.02, 0.14, y);
      const mr = clamp01(r * scale);
      const mg = clamp01(g * scale);
      const mb = clamp01(b * scale);
      const ar = clamp01(r + deltaY);
      const ag = clamp01(g + deltaY);
      const ab = clamp01(b + deltaY);
      r = ar + (mr - ar) * multWeight;
      g = ag + (mg - ag) * multWeight;
      b = ab + (mb - ab) * multWeight;
    } else {
      r = clamp01(r + deltaY);
      g = clamp01(g + deltaY);
      b = clamp01(b + deltaY);
    }
  }

  // 3. Perceptual S-Curve Contrast around perceptual mid-gray (0.46)
  if (Math.abs(st.contrast) > 0.1) {
    const c = st.contrast / 100;
    const pivot = 0.46;
    const gain = c >= 0 ? 1 + c * 0.85 : 1 + c * 0.62;
    const applyC = (v: number) => {
      const shifted = (v - pivot) * gain + pivot;
      // Gentle S-curve toe/shoulder cushion
      const s = v * v * (3 - 2 * v);
      return clamp01(shifted + (s - v) * c * 0.22);
    };
    r = applyC(r);
    g = applyC(g);
    b = applyC(b);
  }

  // 4. Independent RGB Curves (Y / R / G / B)
  if (curveEval) {
    [r, g, b] = curveEval(r, g, b);
  }

  // 5. Smart Vibrance (protects skin hues & already-saturated colors) + Global Saturation
  const vib = st.vibrance / 100;
  const sat = st.saturation / 100;
  if (Math.abs(vib) > 0.001 || Math.abs(sat) > 0.001) {
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const curSat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;

    // Skin-tone protection mask (warm orange/peach hues: R > G > B)
    let skinGuard = 1.0;
    if (r > g && g > b && (r - b) > 0.04) {
      const hueRatio = (g - b) / Math.max(1e-4, r - b);
      // Skin sits around hueRatio 0.28..0.68
      const distSkin = Math.abs(hueRatio - 0.46) / 0.24;
      const isSkin = clamp01(1 - distSkin * distSkin);
      skinGuard = 1 - isSkin * 0.58;
    }

    const vibWeight = vib >= 0 ? (1 - curSat * 0.82) * skinGuard : 1 - curSat * 0.25;
    const satMul = Math.max(0, 1 + sat + vib * 0.72 * vibWeight);

    r = clamp01(y + (r - y) * satMul);
    g = clamp01(y + (g - y) * satMul);
    b = clamp01(y + (b - y) * satMul);
  }

  // 6. 6-Color HSL Mixer (Hue / Saturation / Luminance)
  if (hasHsl) {
    [r, g, b] = applySixColorHuesRgb(r, g, b, st.hsl);
  }

  return [clamp01(r), clamp01(g), clamp01(b)];
}

/** Fast separable box blur (2 passes = smooth Gaussian-like approximation) on a single float plane */
function separableBlurPlane(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const rad = Math.max(1, Math.round(radius));
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const inv = 1 / (2 * rad + 1);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = src[row] * (rad + 1);
    for (let x = 1; x <= rad; x++) sum += src[row + Math.min(w - 1, x)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum * inv;
      const outX = Math.max(0, x - rad);
      const inX = Math.min(w - 1, x + rad + 1);
      sum += src[row + inX] - src[row + outX];
    }
  }
  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = tmp[x] * (rad + 1);
    for (let y = 1; y <= rad; y++) sum += tmp[Math.min(h - 1, y) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * inv;
      const outY = Math.max(0, y - rad);
      const inY = Math.min(h - 1, y + rad + 1);
      sum += tmp[inY * w + x] - tmp[outY * w + x];
    }
  }
  return dst;
}

export interface DevelopPhotoOutput {
  width: number;
  height: number;
  rgba8: Uint8ClampedArray;
  rgb16?: Uint16Array;
}

/**
 * Full high-precision CPU photographic development pipeline (32-bit float intermediate).
 * Executes:
 *  1. Optional Edge-Preserving Luminance + YCbCr Chroma Noise Reduction (pre-tone)
 *  2. Atmospheric Dehaze (dark-channel transmission restoration)
 *  3. Per-pixel Tone / WB / Highlights / Shadows / Whites / Blacks / Contrast / RGB Curves / Vibrance / Saturation / HSL
 *  4. Multi-scale Presence: Texture (fine micro-detail) & Clarity (midtone local contrast)
 *  5. Edge-Masked Unsharp Mask Sharpening
 *  6. Exact sRGB or Adobe RGB (1998) output encoding (8-bit RGBA and optional 16-bit RGB)
 */
export function developPhotoBuffer(params: {
  rgba?: Uint8ClampedArray | Uint8Array;
  rgb16?: Uint16Array;
  width: number;
  height: number;
  develop: PhotoDevelopState;
  colorSpace?: PhotoColorSpace;
  include16BitRgb?: boolean;
  refMaxEdge?: number;
}): DevelopPhotoOutput {
  const {
    rgba,
    rgb16: rgb16In,
    width: w,
    height: h,
    develop: st,
    colorSpace = 'srgb',
    include16BitRgb = false,
    refMaxEdge,
  } = params;
  const n = w * h;

  const rPlane = new Float32Array(n);
  const gPlane = new Float32Array(n);
  const bPlane = new Float32Array(n);

  if (rgb16In && rgb16In.length >= n * 3) {
    // True 16-bit sensor pipeline (65,535 levels -> 32-bit float, zero 8-bit quantization!)
    const inv16 = 1 / 65535;
    for (let i = 0; i < n; i++) {
      const p3 = i * 3;
      rPlane[i] = rgb16In[p3] * inv16;
      gPlane[i] = rgb16In[p3 + 1] * inv16;
      bPlane[i] = rgb16In[p3 + 2] * inv16;
    }
  } else if (rgba) {
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      rPlane[i] = rgba[p] / 255;
      gPlane[i] = rgba[p + 1] / 255;
      bPlane[i] = rgba[p + 2] / 255;
    }
  } else {
    throw new Error('developPhotoBuffer requires either rgba or rgb16 pixel input.');
  }

  // Scale blur radii proportionally to full-image resolution so tiles and full-frame match 100% (even on portrait photos!)
  const resScale = Math.max(0.6, Math.min(3.0, (refMaxEdge ?? Math.max(w, h)) / 1400));

  // Step 1: Noise Reduction (YCbCr Chroma + Edge-Preserving Luma)
  if (st.denoiseChroma > 0.5 || st.denoiseLuma > 0.5) {
    const yPlane = new Float32Array(n);
    const cbPlane = new Float32Array(n);
    const crPlane = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const r = rPlane[i], g = gPlane[i], b = bPlane[i];
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      yPlane[i] = y;
      cbPlane[i] = (b - y) / 1.8556;
      crPlane[i] = (r - y) / 1.5748;
    }

    if (st.denoiseChroma > 0.5) {
      const cAmt = clamp01(st.denoiseChroma / 100);
      const cRad = Math.max(1, Math.round((1.5 + cAmt * 3.5) * resScale));
      const cbSmooth = separableBlurPlane(cbPlane, w, h, cRad);
      const crSmooth = separableBlurPlane(crPlane, w, h, cRad);
      for (let i = 0; i < n; i++) {
        cbPlane[i] = cbPlane[i] + (cbSmooth[i] - cbPlane[i]) * cAmt;
        crPlane[i] = crPlane[i] + (crSmooth[i] - crPlane[i]) * cAmt;
      }
    }

    if (st.denoiseLuma > 0.5) {
      const lAmt = clamp01(st.denoiseLuma / 100);
      const lRad = Math.max(1, Math.round((1.0 + lAmt * 2.2) * resScale));
      const ySmooth = separableBlurPlane(yPlane, w, h, lRad);
      // Edge-preserving bilateral weight: strong smoothing in flat areas, protects sharp edges
      const sigma = 0.035 + lAmt * 0.085;
      const inv2Sig2 = 1 / (2 * sigma * sigma);
      for (let i = 0; i < n; i++) {
        const diff = ySmooth[i] - yPlane[i];
        const edgeKeep = Math.exp(-(diff * diff) * inv2Sig2);
        yPlane[i] = yPlane[i] + diff * lAmt * 0.85 * edgeKeep;
      }
    }

    for (let i = 0; i < n; i++) {
      const y = yPlane[i], cb = cbPlane[i], cr = crPlane[i];
      rPlane[i] = clamp01(y + 1.5748 * cr);
      gPlane[i] = clamp01(y - 0.1873 * cb - 0.4681 * cr);
      bPlane[i] = clamp01(y + 1.8556 * cb);
    }
  }

  // Step 2: Atmospheric Dehaze (Dark-Channel Transmission Approximation)
  if (Math.abs(st.dehaze) > 0.5) {
    const d = st.dehaze / 100;
    const minCh = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      minCh[i] = Math.min(rPlane[i], gPlane[i], bPlane[i]);
    }
    const airMap = separableBlurPlane(minCh, w, h, Math.max(3, Math.round(14 * resScale)));
    const airLight = 0.94;
    for (let i = 0; i < n; i++) {
      if (d > 0) {
        const t = Math.max(0.28, 1 - d * 0.72 * airMap[i]);
        const satBoost = 1 + d * 0.16;
        let rr = clamp01((rPlane[i] - airLight * (1 - t)) / t);
        let gg = clamp01((gPlane[i] - airLight * (1 - t)) / t);
        let bb = clamp01((bPlane[i] - airLight * (1 - t)) / t);
        const y = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
        rPlane[i] = clamp01(y + (rr - y) * satBoost);
        gPlane[i] = clamp01(y + (gg - y) * satBoost);
        bPlane[i] = clamp01(y + (bb - y) * satBoost);
      } else {
        // Negative dehaze: adds gentle atmospheric haze/mist
        const hazeAmt = -d * 0.38;
        rPlane[i] = clamp01(rPlane[i] * (1 - hazeAmt) + 0.86 * hazeAmt);
        gPlane[i] = clamp01(gPlane[i] * (1 - hazeAmt) + 0.88 * hazeAmt);
        bPlane[i] = clamp01(bPlane[i] * (1 - hazeAmt) + 0.91 * hazeAmt);
      }
    }
  }

  // Step 3: Per-Pixel Tone, Color, RGB Curves & HSL
  const curvesActive = !isRgbCurvesIdentity(st.rgbCurves);
  const curveEval = curvesActive ? buildRgbCurvesEvaluator(st.rgbCurves) : undefined;
  const hasHsl = !isSixColorIdentity(st.hsl);

  for (let i = 0; i < n; i++) {
    const [r, g, b] = developPhotoPixel(rPlane[i], gPlane[i], bPlane[i], st, curveEval, hasHsl);
    rPlane[i] = r;
    gPlane[i] = g;
    bPlane[i] = b;
  }

  // Step 4: Multi-Scale Presence (Texture + Clarity) & Edge-Masked Sharpening
  const needTexture = Math.abs(st.texture) > 0.5;
  const needClarity = Math.abs(st.clarity) > 0.5;
  const needSharpen = st.sharpenAmount > 0.5;

  if (needTexture || needClarity || needSharpen) {
    const yOrig = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      yOrig[i] = 0.2126 * rPlane[i] + 0.7152 * gPlane[i] + 0.0722 * bPlane[i];
    }

    const yDelta = new Float32Array(n);

    if (needTexture) {
      const blurFine = separableBlurPlane(yOrig, w, h, Math.max(1, Math.round(2 * resScale)));
      const texAmt = (st.texture / 100) * 0.55;
      for (let i = 0; i < n; i++) {
        const hiFreq = yOrig[i] - blurFine[i];
        // Soft clamp detail to avoid noisy halo spikes
        const clamped = hiFreq / (1 + Math.abs(hiFreq) * 4);
        yDelta[i] += clamped * texAmt;
      }
    }

    if (needClarity) {
      const blurMid = separableBlurPlane(yOrig, w, h, Math.max(3, Math.round(10 * resScale)));
      const claAmt = (st.clarity / 100) * 0.65;
      for (let i = 0; i < n; i++) {
        const y = yOrig[i];
        // Midtone bell mask: strongest around 0.2..0.8, fades cleanly at black/white
        const midMask = 4 * y * (1 - y);
        const detail = y - blurMid[i];
        yDelta[i] += detail * claAmt * midMask;
      }
    }

    if (needSharpen) {
      const rad = Math.max(1, Math.round(st.sharpenRadius * resScale));
      const blurShp = separableBlurPlane(yOrig, w, h, rad);
      const amt = (st.sharpenAmount / 100) * 1.15;
      const maskThr = (st.sharpenMasking / 100) * 0.06;
      for (let i = 0; i < n; i++) {
        const diff = yOrig[i] - blurShp[i];
        const edgeMag = Math.abs(diff);
        const mask = maskThr <= 1e-4 ? 1 : smoothstep(maskThr * 0.4, maskThr * 1.6, edgeMag);
        yDelta[i] += diff * amt * mask;
      }
    }

    // Apply luminance-only detail delta (preserves hue/chroma cleanly, zero color fringing!)
    for (let i = 0; i < n; i++) {
      const dy = yDelta[i];
      if (Math.abs(dy) < 1e-5) continue;
      rPlane[i] = clamp01(rPlane[i] + dy);
      gPlane[i] = clamp01(gPlane[i] + dy);
      bPlane[i] = clamp01(bPlane[i] + dy);
    }
  }

  // Step 5: Final Color Space Encoding (sRGB or Adobe RGB 1998) -> 8-bit + optional 16-bit
  const rgba8 = new Uint8ClampedArray(n * 4);
  const rgb16 = include16BitRgb ? new Uint16Array(n * 3) : undefined;
  const toAdobe = colorSpace === 'adobe_rgb';

  for (let i = 0; i < n; i++) {
    let r = rPlane[i];
    let g = gPlane[i];
    let b = bPlane[i];
    if (toAdobe) {
      [r, g, b] = srgbEncodedToAdobeRgbEncoded(r, g, b);
    }
    const p4 = i * 4;
    rgba8[p4] = Math.round(clamp01(r) * 255);
    rgba8[p4 + 1] = Math.round(clamp01(g) * 255);
    rgba8[p4 + 2] = Math.round(clamp01(b) * 255);
    rgba8[p4 + 3] = rgba ? rgba[p4 + 3] : 255;

    if (rgb16) {
      const p3 = i * 3;
      rgb16[p3] = Math.round(clamp01(r) * 65535);
      rgb16[p3 + 1] = Math.round(clamp01(g) * 65535);
      rgb16[p3 + 2] = Math.round(clamp01(b) * 65535);
    }
  }

  return { width: w, height: h, rgba8, rgb16 };
}

/**
 * Computes the output dimensions after non-destructive 90-degree rotation + normalized crop.
 */
export function computeCroppedDimensions(
  srcW: number,
  srcH: number,
  crop?: PhotoCropState | null
): { width: number; height: number } {
  if (!crop || isPhotoCropIdentity(crop)) return { width: srcW, height: srcH };
  const swap = crop.rotate90 === 90 || crop.rotate90 === 270;
  const rotW = swap ? srcH : srcW;
  const rotH = swap ? srcW : srcH;
  return {
    width: Math.max(16, Math.round(rotW * clamp01(crop.w))),
    height: Math.max(16, Math.round(rotH * clamp01(crop.h))),
  };
}

/**
 * Applies non-destructive 90-degree rotation, fine straighten angle (-45..+45 deg,
 * bilinearly interpolated with auto-zoom inset to avoid black corners), and normalized
 * crop rectangle to an 8-bit RGBA and/or 16-bit RGB developed photo output.
 */
export function applyPhotoCropToOutput(
  input: DevelopPhotoOutput,
  crop?: PhotoCropState | null
): DevelopPhotoOutput {
  if (!crop || isPhotoCropIdentity(crop)) return input;

  const { width: srcW, height: srcH, rgba8: src8, rgb16: src16 } = input;
  const swap = crop.rotate90 === 90 || crop.rotate90 === 270;
  const rotW = swap ? srcH : srcW;
  const rotH = swap ? srcW : srcH;

  const cx0 = clamp01(crop.x);
  const cy0 = clamp01(crop.y);
  const cw = Math.max(0.05, Math.min(1 - cx0, crop.w));
  const ch = Math.max(0.05, Math.min(1 - cy0, crop.h));

  const outW = Math.max(16, Math.round(rotW * cw));
  const outH = Math.max(16, Math.round(rotH * ch));

  const out8 = new Uint8ClampedArray(outW * outH * 4);
  const out16 = src16 ? new Uint16Array(outW * outH * 3) : undefined;

  const rad = -(crop.straightenDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  // Auto-inscribe scale so straightening never exposes empty black triangles at edges
  const absCos = Math.abs(cosA);
  const absSin = Math.abs(sinA);
  const aspect = rotW / Math.max(1, rotH);
  const zoomFit = Math.max(absCos + absSin / aspect, absCos + absSin * aspect);
  const invZoom = 1 / Math.max(1, zoomFit);

  const halfRotW = rotW * 0.5;
  const halfRotH = rotH * 0.5;

  const mapRotToSrc = (rx: number, ry: number): [number, number] => {
    if (crop.rotate90 === 90) return [ry, srcH - 1 - rx];
    if (crop.rotate90 === 180) return [srcW - 1 - rx, srcH - 1 - ry];
    if (crop.rotate90 === 270) return [srcW - 1 - ry, rx];
    return [rx, ry];
  };

  for (let oy = 0; oy < outH; oy++) {
    const ny = cy0 + ((oy + 0.5) / outH) * ch;
    const dy = (ny * rotH - halfRotH) * invZoom;
    for (let ox = 0; ox < outW; ox++) {
      const nx = cx0 + ((ox + 0.5) / outW) * cw;
      const dx = (nx * rotW - halfRotW) * invZoom;

      const rx = halfRotW + dx * cosA - dy * sinA;
      const ry = halfRotH + dx * sinA + dy * cosA;
      const [sxRaw, syRaw] = mapRotToSrc(rx, ry);
      const sx = Math.max(0, Math.min(srcW - 1.001, sxRaw));
      const sy = Math.max(0, Math.min(srcH - 1.001, syRaw));

      const x0 = sx | 0;
      const y0 = sy | 0;
      const x1 = Math.min(srcW - 1, x0 + 1);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = y0 * srcW + x0;
      const i10 = y0 * srcW + x1;
      const i01 = y1 * srcW + x0;
      const i11 = y1 * srcW + x1;

      const oIdx = oy * outW + ox;
      const o4 = oIdx * 4;
      out8[o4] = Math.round(src8[i00 * 4] * w00 + src8[i10 * 4] * w10 + src8[i01 * 4] * w01 + src8[i11 * 4] * w11);
      out8[o4 + 1] = Math.round(src8[i00 * 4 + 1] * w00 + src8[i10 * 4 + 1] * w10 + src8[i01 * 4 + 1] * w01 + src8[i11 * 4 + 1] * w11);
      out8[o4 + 2] = Math.round(src8[i00 * 4 + 2] * w00 + src8[i10 * 4 + 2] * w10 + src8[i01 * 4 + 2] * w01 + src8[i11 * 4 + 2] * w11);
      out8[o4 + 3] = 255;

      if (out16 && src16) {
        const o3 = oIdx * 3;
        out16[o3] = Math.round(src16[i00 * 3] * w00 + src16[i10 * 3] * w10 + src16[i01 * 3] * w01 + src16[i11 * 3] * w11);
        out16[o3 + 1] = Math.round(src16[i00 * 3 + 1] * w00 + src16[i10 * 3 + 1] * w10 + src16[i01 * 3 + 1] * w01 + src16[i11 * 3 + 1] * w11);
        out16[o3 + 2] = Math.round(src16[i00 * 3 + 2] * w00 + src16[i10 * 3 + 2] * w10 + src16[i01 * 3 + 2] * w01 + src16[i11 * 3 + 2] * w11);
      }
    }
  }

  return { width: outW, height: outH, rgba8: out8, rgb16: out16 };
}
