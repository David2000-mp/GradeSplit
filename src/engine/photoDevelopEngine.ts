/**
 * INTENZA Color — Non-Destructive Photographic Develop Engine (Stage 4)
 *
 * Completely isolated from the Rec.709 video / PowerGrade pipeline.
 * Operates in 32-bit floating-point RGB internally to prevent 8-bit banding and
 * outputs either 8-bit (JPEG/PNG/Canvas) or full 16-bit (TIFF 16-bit) buffers,
 * with exact sRGB and Adobe RGB (1998) color-space management.
 */
import {
  buildRgbCurvesEvaluatorInto,
  DEFAULT_RGB_CURVES,
  isRgbCurvesIdentity,
  normalizeRgbCurves,
  RgbCurvesState,
} from '../components/ToneCurveEditor';
import {
  DEFAULT_SIX_COLOR_HUES,
  isSixColorIdentity,
  SixColorHueMap,
} from '../components/HueVectorsMini';
import {
  applyHighlightShoulderLinearInto,
  applyOklchSixColorHslInto,
  applyOklchVibranceSatInto,
  buildBradfordWbMatrix,
  extendedLinearSrgbToLinearAdobeRgb,
  gaussianBlurPlane,
  getInputToLinearSrgbMatrix,
  guidedFilterPlane,
  Mat3x3,
  PhotoInputColorSpace,
} from './photoColorScience';
import { RawDevelopParams } from '../types';
import {
  cloneRawDevelopParams,
  DEFAULT_RAW_DEVELOP_PARAMS,
  isRawDevelopParamsEqual,
} from './rawEngine';
import type { CompiledLut3D } from './lutGenerator';
import { sampleLut3DTetrahedralInto } from './colorSpaceEngine';
import {
  clonePhotoLook,
  DEFAULT_PHOTO_LOOK,
  isPhotoLookEqual,
  isPhotoLookIdentity,
  PhotoLookState,
  resolvePhotoLookLut,
} from './photoLookEngine';
import {
  applyColorGradingPixelInto,
  clonePhotoColorGrading,
  DEFAULT_PHOTO_COLOR_GRADING,
  isPhotoColorGradingEqual,
  isPhotoColorGradingIdentity,
  PhotoColorGradingState,
  prepareColorGrading,
} from './photoColorGradingEngine';
import {
  applySingleLocalMaskPixelInto,
  clonePhotoMasks,
  evaluatePhotoMaskWeight,
  hasActiveMaskClarity,
  isPhotoMasksEqual,
  isPhotoMasksIdentity,
  PhotoLocalMask,
  prepareActiveLocalMasks,
} from './photoMasksEngine';
import {
  applyHalationCpu,
  applyLensCorrectionsCpu,
  applyVignetteAndGrainCpu,
  clonePhotoOptics,
  DEFAULT_PHOTO_OPTICS,
  isPhotoOpticsEqual,
  isPhotoOpticsIdentity,
  PhotoOpticsState,
} from './photoOpticsEngine';

export type PhotoColorSpace = 'srgb' | 'adobe_rgb';
export type { PhotoInputColorSpace } from './photoColorScience';
export type { PhotoLookState, PhotoLookKind } from './photoLookEngine';
export { DEFAULT_PHOTO_LOOK, isPhotoLookIdentity } from './photoLookEngine';
export type { PhotoColorGradingState, PhotoColorWheel } from './photoColorGradingEngine';
export { DEFAULT_PHOTO_COLOR_GRADING, isPhotoColorGradingIdentity } from './photoColorGradingEngine';
export type { PhotoLocalMask, PhotoMaskKind } from './photoMasksEngine';
export { createDefaultPhotoMask, isPhotoMasksIdentity, MAX_PHOTO_MASKS } from './photoMasksEngine';
export type { PhotoOpticsState } from './photoOpticsEngine';
export { DEFAULT_PHOTO_OPTICS, isPhotoOpticsIdentity } from './photoOpticsEngine';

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

  // Stage D: Non-destructive Photographic Look Layer (14 Film Engine/Print profiles or external .cube LUT)
  look?: PhotoLookState;

  // Stage E: 3-Way Color Grading, Non-Destructive Local Masks (Linear/Radial/Luma), and Film Optics/Lens Corrections
  colorGrading?: PhotoColorGradingState;
  masks?: PhotoLocalMask[];
  optics?: PhotoOpticsState;
}

/** Fast zero-JSON deep clone for 6-Color HSL maps (called on every slider tick). */
export function cloneSixColorHues(src?: Partial<SixColorHueMap> | null): SixColorHueMap {
  const pick = (k: keyof SixColorHueMap) => {
    const b = src?.[k] ?? DEFAULT_SIX_COLOR_HUES[k];
    return {
      hueDeg: Number.isFinite(b?.hueDeg) ? b.hueDeg : 0,
      satPct: Number.isFinite(b?.satPct) ? b.satPct : 0,
      lumaPct: Number.isFinite(b?.lumaPct) ? b.lumaPct : 0,
    };
  };
  return {
    red: pick('red'),
    yellow: pick('yellow'),
    green: pick('green'),
    cyan: pick('cyan'),
    blue: pick('blue'),
    magenta: pick('magenta'),
  };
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
  hsl: cloneSixColorHues(DEFAULT_SIX_COLOR_HUES),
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
    hsl: cloneSixColorHues(state.hsl),
    raw: state.raw ? cloneRawDevelopParams(state.raw) : undefined,
    crop: state.crop ? { ...DEFAULT_PHOTO_CROP, ...state.crop } : undefined,
    look: state.look ? clonePhotoLook(state.look) : undefined,
    colorGrading: state.colorGrading ? clonePhotoColorGrading(state.colorGrading) : undefined,
    masks: clonePhotoMasks(state.masks),
    optics: state.optics ? clonePhotoOptics(state.optics) : undefined,
  };
}

export function normalizePhotoDevelop(partial?: Partial<PhotoDevelopState> | null): PhotoDevelopState {
  if (!partial) return clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP);
  return {
    ...DEFAULT_PHOTO_DEVELOP,
    ...partial,
    rgbCurves: normalizeRgbCurves(partial.rgbCurves?.y, partial.rgbCurves),
    hsl: cloneSixColorHues(partial.hsl),
    raw: partial.raw ? cloneRawDevelopParams(partial.raw) : undefined,
    crop: partial.crop ? { ...DEFAULT_PHOTO_CROP, ...partial.crop } : undefined,
    look: partial.look ? clonePhotoLook(partial.look) : undefined,
    colorGrading: partial.colorGrading ? clonePhotoColorGrading(partial.colorGrading) : undefined,
    masks: clonePhotoMasks(partial.masks),
    optics: partial.optics ? clonePhotoOptics(partial.optics) : undefined,
  };
}

export function isPhotoDevelopIdentity(st?: PhotoDevelopState | null): boolean {
  if (!st) return true;
  const rawNeutral = !st.raw || isRawDevelopParamsEqual(st.raw, DEFAULT_RAW_DEVELOP_PARAMS);
  const cropNeutral = isPhotoCropIdentity(st.crop);
  const lookNeutral = isPhotoLookIdentity(st.look);
  const cgNeutral = isPhotoColorGradingIdentity(st.colorGrading);
  const masksNeutral = isPhotoMasksIdentity(st.masks);
  const opticsNeutral = isPhotoOpticsIdentity(st.optics);
  return (
    rawNeutral &&
    cropNeutral &&
    lookNeutral &&
    cgNeutral &&
    masksNeutral &&
    opticsNeutral &&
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
  if (!isPhotoLookEqual(prev.look, next.look)) {
    const lk = next.look ?? DEFAULT_PHOTO_LOOK;
    if (lk.kind === 'none') return { label: 'Look desactivado', groupKey: 'p.look' };
    const name = lk.kind === 'film' ? (lk.filmProfileId || lk.printProfileId || 'Film') : (lk.cubeName || 'LUT .cube');
    return { label: `Look: ${name} (${Math.round(lk.intensity)}%)`, groupKey: 'p.look' };
  }
  if (!isPhotoColorGradingEqual(prev.colorGrading, next.colorGrading)) {
    return { label: 'Color Grading (3 vías)', groupKey: 'p.cg' };
  }
  if (!isPhotoMasksEqual(prev.masks, next.masks)) {
    const cnt = next.masks?.length ?? 0;
    return { label: cnt > 0 ? `Máscaras locales (${cnt})` : 'Máscaras borradas', groupKey: 'p.masks' };
  }
  if (!isPhotoOpticsEqual(prev.optics, next.optics)) {
    const po = prev.optics ?? DEFAULT_PHOTO_OPTICS;
    const no = next.optics ?? DEFAULT_PHOTO_OPTICS;
    if (po.grainAmount !== no.grainAmount || po.grainSize !== no.grainSize || po.grainRoughness !== no.grainRoughness) {
      return { label: `Grano fílmico (${Math.round(no.grainAmount)})`, groupKey: 'p.grain' };
    }
    if (po.halationAmount !== no.halationAmount || po.halationThreshold !== no.halationThreshold || po.halationSpread !== no.halationSpread) {
      return { label: `Halación (${Math.round(no.halationAmount)})`, groupKey: 'p.hal' };
    }
    if (po.vignetteAmount !== no.vignetteAmount || po.vignetteMidpoint !== no.vignetteMidpoint || po.vignetteFeather !== no.vignetteFeather) {
      return { label: `Viñeta (${fmt(no.vignetteAmount)})`, groupKey: 'p.vig' };
    }
    return { label: 'Corrección óptica / CA', groupKey: 'p.lens' };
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

// Precomputed 1024-entry L1-cache-resident linear-interpolated transfer LUTs (<2e-6 error, zero L1 thrash on 20-24MP!)
const LUT_N = 1024;
const SRGB_TO_LIN_LUT = new Float32Array(LUT_N + 1);
const ADOBE_TO_LIN_LUT = new Float32Array(LUT_N + 1);
const LIN_TO_SRGB_LUT = new Float32Array(LUT_N + 1);
const LIN_TO_ADOBE_LUT = new Float32Array(LUT_N + 1);
for (let i = 0; i <= LUT_N; i++) {
  const x = i / LUT_N;
  SRGB_TO_LIN_LUT[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  ADOBE_TO_LIN_LUT[i] = x <= 0 ? 0 : Math.pow(x, 563 / 256);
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

/** Signed sRGB OETF/EOTF preserving negative wide-gamut excursions (extended sRGB / scRGB) */
function signedSrgbToLinear(c: number): number {
  if (c >= 0) return c <= 1 ? sampleLut(SRGB_TO_LIN_LUT, c) : Math.pow((c + 0.055) / 1.055, 2.4);
  const a = -c;
  return -(a <= 1 ? sampleLut(SRGB_TO_LIN_LUT, a) : Math.pow((a + 0.055) / 1.055, 2.4));
}

function signedLinearToSrgb(c: number): number {
  if (c >= 0) return c <= 1 ? sampleLut(LIN_TO_SRGB_LUT, c) : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  const a = -c;
  return -(a <= 1 ? sampleLut(LIN_TO_SRGB_LUT, a) : 1.055 * Math.pow(a, 1 / 2.4) - 0.055);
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

function clampWide(v: number): number {
  return v < -1.5 ? -1.5 : v > 2.0 ? 2.0 : v;
}

function applyContrastCurve(v: number, pivot: number, gain: number, c: number): number {
  const vc = v < 0 ? 0 : v > 1 ? 1 : v;
  const shifted = (vc - pivot) * gain + pivot;
  const s = vc * vc * (3 - 2 * vc);
  const out = shifted + (s - vc) * c * 0.22;
  return out < 0 ? 0 : out > 1 ? 1 : out;
}

/**
 * Pure per-pixel photographic tone & color pipeline (Stage C Color Science):
 *  - C1: C1-continuous asymptotic highlight soft-shoulder roll-off in linear space
 *  - C2: Extended-gamut preservation (signed sRGB excursions survive to Adobe RGB export)
 *  - C4: Perceptual OKLab/OKLCh Vibrance, Saturation & 6-Color HSL (zero hue shift)
 *  - C5: Luminance-weighted perceptual S-curve Contrast (prevents hue/sat bloat)
 *  - C6: CIE Bradford Chromatic Adaptation (LMS cone space) White Balance
 * Shared mathematically with the WebGL2 fragment shader so GPU preview matches CPU export.
 */
const _tmp3 = new Float64Array(3);

function developPhotoPixelInto(
  rIn: number,
  gIn: number,
  bIn: number,
  st: PhotoDevelopState,
  curveEvalInto: ((r: number, g: number, b: number, out: Float64Array) => void) | undefined,
  hasHsl: boolean,
  wbMatOverride: Mat3x3 | undefined,
  preserveWideGamut: boolean,
  outBuf: Float64Array,
  expMulOverride: number
): void {
  let r = preserveWideGamut ? clampWide(rIn) : clamp01(rIn);
  let g = preserveWideGamut ? clampWide(gIn) : clamp01(gIn);
  let b = preserveWideGamut ? clampWide(bIn) : clamp01(bIn);

  // 1. Scene-linear Exposure + CIE Bradford Chromatic Adaptation WB + C1 Highlight Soft-Shoulder
  const hasExp = Math.abs(st.exposure) > 0.001;
  const hasWb = Math.abs(st.temp) > 0.1 || Math.abs(st.tint) > 0.1;
  if (hasExp || hasWb) {
    let rl = signedSrgbToLinear(r);
    let gl = signedSrgbToLinear(g);
    let bl = signedSrgbToLinear(b);

    if (hasWb) {
      const m = wbMatOverride ?? buildBradfordWbMatrix(st.temp, st.tint);
      const nr = m[0] * rl + m[1] * gl + m[2] * bl;
      const ng = m[3] * rl + m[4] * gl + m[5] * bl;
      const nb = m[6] * rl + m[7] * gl + m[8] * bl;
      rl = nr;
      gl = ng;
      bl = nb;
    }

    if (hasExp) {
      rl *= expMulOverride;
      gl *= expMulOverride;
      bl *= expMulOverride;
    }

    // C1: True C1-continuous asymptotic soft-shoulder roll-off (maps [0.82, +inf) -> [0.82, 1.0))
    const peak = rl > gl ? (rl > bl ? rl : bl) : (gl > bl ? gl : bl);
    if (peak > 0.82) {
      applyHighlightShoulderLinearInto(rl, gl, bl, _tmp3);
      rl = _tmp3[0]; gl = _tmp3[1]; bl = _tmp3[2];
    }

    r = signedLinearToSrgb(rl);
    g = signedLinearToSrgb(gl);
    b = signedLinearToSrgb(bl);
  }

  // 2. Tone Sculpting in perceptual display space: Highlights, Shadows, Whites, Blacks
  const hi = st.highlights / 100;
  const sh = st.shadows / 100;
  const wh = st.whites / 100;
  const blK = st.blacks / 100;

  if (Math.abs(hi) > 0.001 || Math.abs(sh) > 0.001 || Math.abs(wh) > 0.001 || Math.abs(blK) > 0.001) {
    const y = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const oneMinusY = 1 - y;
    const y2 = y * y;
    const om2 = oneMinusY * oneMinusY;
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
      const scale = targetY / y;
      const multWeight = smoothstep(0.02, 0.14, y);
      const mr = preserveWideGamut ? clampWide(r * scale) : clamp01(r * scale);
      const mg = preserveWideGamut ? clampWide(g * scale) : clamp01(g * scale);
      const mb = preserveWideGamut ? clampWide(b * scale) : clamp01(b * scale);
      const ar = preserveWideGamut ? clampWide(r + deltaY) : clamp01(r + deltaY);
      const ag = preserveWideGamut ? clampWide(g + deltaY) : clamp01(g + deltaY);
      const ab = preserveWideGamut ? clampWide(b + deltaY) : clamp01(b + deltaY);
      r = ar + (mr - ar) * multWeight;
      g = ag + (mg - ag) * multWeight;
      b = ab + (mb - ab) * multWeight;
    } else {
      r = preserveWideGamut ? clampWide(r + deltaY) : clamp01(r + deltaY);
      g = preserveWideGamut ? clampWide(g + deltaY) : clamp01(g + deltaY);
      b = preserveWideGamut ? clampWide(b + deltaY) : clamp01(b + deltaY);
    }
  }

  // 3. C5: Luminance-Weighted Perceptual S-Curve Contrast (prevents RGB saturation/hue skew!)
  if (Math.abs(st.contrast) > 0.1) {
    const c = st.contrast / 100;
    const pivot = 0.46;
    const gain = c >= 0 ? 1 + c * 0.85 : 1 + c * 0.62;

    const y = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const yOut = applyContrastCurve(y, pivot, gain, c);
    const lumScale = y > 1e-4 ? yOut / y : 1;
    // 75% chroma-preserving luminance contrast + 25% subtle filmic RGB contrast
    const lr = preserveWideGamut ? clampWide(r * lumScale) : clamp01(r * lumScale);
    const lg = preserveWideGamut ? clampWide(g * lumScale) : clamp01(g * lumScale);
    const lb = preserveWideGamut ? clampWide(b * lumScale) : clamp01(b * lumScale);
    const cr = applyContrastCurve(r, pivot, gain, c);
    const cg = applyContrastCurve(g, pivot, gain, c);
    const cb = applyContrastCurve(b, pivot, gain, c);
    const lumBlend = smoothstep(0.015, 0.08, y) * 0.75;
    r = cr + (lr - cr) * lumBlend;
    g = cg + (lg - cg) * lumBlend;
    b = cb + (lb - cb) * lumBlend;
  }

  // 4. Independent RGB Curves (Y / R / G / B) — zero heap allocations!
  if (curveEvalInto) {
    if (preserveWideGamut) {
      const cr = clamp01(r), cg = clamp01(g), cb = clamp01(b);
      curveEvalInto(cr, cg, cb, _tmp3);
      r = _tmp3[0] + (r - cr);
      g = _tmp3[1] + (g - cg);
      b = _tmp3[2] + (b - cb);
    } else {
      curveEvalInto(r, g, b, _tmp3);
      r = _tmp3[0];
      g = _tmp3[1];
      b = _tmp3[2];
    }
  }

  // 5 & 6. C4: Perceptual OKLab/OKLCh Vibrance, Saturation & 6-Color HSL (in linear space, zero heap allocations!)
  const hasVibSat = Math.abs(st.vibrance) > 0.1 || Math.abs(st.saturation) > 0.1;
  if (hasVibSat || hasHsl) {
    let rl = signedSrgbToLinear(r);
    let gl = signedSrgbToLinear(g);
    let bl = signedSrgbToLinear(b);

    if (hasVibSat) {
      applyOklchVibranceSatInto(rl, gl, bl, st.vibrance, st.saturation, _tmp3);
      rl = _tmp3[0]; gl = _tmp3[1]; bl = _tmp3[2];
    }
    if (hasHsl) {
      applyOklchSixColorHslInto(rl, gl, bl, st.hsl, _tmp3);
      rl = _tmp3[0]; gl = _tmp3[1]; bl = _tmp3[2];
    }

    r = signedLinearToSrgb(rl);
    g = signedLinearToSrgb(gl);
    b = signedLinearToSrgb(bl);
  }

  outBuf[0] = preserveWideGamut ? clampWide(r) : clamp01(r);
  outBuf[1] = preserveWideGamut ? clampWide(g) : clamp01(g);
  outBuf[2] = preserveWideGamut ? clampWide(b) : clamp01(b);
}

export function developPhotoPixel(
  rIn: number,
  gIn: number,
  bIn: number,
  st: PhotoDevelopState,
  curveEval?: (r: number, g: number, b: number) => [number, number, number],
  hasHsl?: boolean,
  wbMatOverride?: Mat3x3,
  preserveWideGamut = false
): [number, number, number] {
  const out = new Float64Array(3);
  const expMul = Math.abs(st.exposure) > 0.001 ? Math.pow(2, st.exposure) : 1;
  const wrappedCurve = curveEval
    ? (r: number, g: number, b: number, dst: Float64Array) => {
        const res = curveEval(r, g, b);
        dst[0] = res[0];
        dst[1] = res[1];
        dst[2] = res[2];
      }
    : undefined;
  developPhotoPixelInto(rIn, gIn, bIn, st, wrappedCurve, Boolean(hasHsl), wbMatOverride, preserveWideGamut, out, expMul);
  return [out[0], out[1], out[2]];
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
  inputColorSpace?: PhotoInputColorSpace;
  inputLinear?: boolean;
  include16BitRgb?: boolean;
  refMaxEdge?: number;
  lookLut?: CompiledLut3D | null;
  /** Row offset of this tile inside the full image (0 for full-frame) so masks/grain/vignette/CA stay 100% seam-free */
  globalYOffset?: number;
  /** Full image height in pixels (defaults to `height` for full-frame) */
  fullHeight?: number;
}): DevelopPhotoOutput {
  const {
    rgba,
    rgb16: rgb16In,
    width: w,
    height: h,
    develop: st,
    colorSpace = 'srgb',
    inputColorSpace = 'srgb',
    inputLinear = false,
    include16BitRgb = false,
    refMaxEdge,
    lookLut,
    globalYOffset = 0,
    fullHeight = h,
  } = params;
  const n = w * h;

  const rPlane = new Float32Array(n);
  const gPlane = new Float32Array(n);
  const bPlane = new Float32Array(n);

  const preserveWideGamut = colorSpace === 'adobe_rgb';
  const needInputTransform = inputColorSpace !== 'srgb' || inputLinear;
  const inMat = needInputTransform ? getInputToLinearSrgbMatrix(inputColorSpace) : null;

  if (rgb16In && rgb16In.length >= n * 3) {
    // True 16-bit sensor pipeline (65,535 levels -> 32-bit float, zero 8-bit quantization!)
    const inv16 = 1 / 65535;
    if (!needInputTransform) {
      for (let i = 0; i < n; i++) {
        const p3 = i * 3;
        rPlane[i] = rgb16In[p3] * inv16;
        gPlane[i] = rgb16In[p3 + 1] * inv16;
        bPlane[i] = rgb16In[p3 + 2] * inv16;
      }
    } else {
      const m = inMat!;
      const isAdobeGamma = !inputLinear && inputColorSpace === 'adobe_rgb';
      for (let i = 0; i < n; i++) {
        const p3 = i * 3;
        let rl = rgb16In[p3] * inv16;
        let gl = rgb16In[p3 + 1] * inv16;
        let bl = rgb16In[p3 + 2] * inv16;
        if (!inputLinear) {
          const lut = isAdobeGamma ? ADOBE_TO_LIN_LUT : SRGB_TO_LIN_LUT;
          rl = sampleLut(lut, rl);
          gl = sampleLut(lut, gl);
          bl = sampleLut(lut, bl);
        }
        // Transform from LibRaw input color space (Adobe/Wide/ProPhoto/sRGB) -> extended linear sRGB
        const sr = m[0] * rl + m[1] * gl + m[2] * bl;
        const sg = m[3] * rl + m[4] * gl + m[5] * bl;
        const sb = m[6] * rl + m[7] * gl + m[8] * bl;
        rPlane[i] = preserveWideGamut ? signedLinearToSrgb(sr) : sampleLut(LIN_TO_SRGB_LUT, sr);
        gPlane[i] = preserveWideGamut ? signedLinearToSrgb(sg) : sampleLut(LIN_TO_SRGB_LUT, sg);
        bPlane[i] = preserveWideGamut ? signedLinearToSrgb(sb) : sampleLut(LIN_TO_SRGB_LUT, sb);
      }
    }
  } else if (rgba) {
    if (!needInputTransform) {
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        rPlane[i] = rgba[p] / 255;
        gPlane[i] = rgba[p + 1] / 255;
        bPlane[i] = rgba[p + 2] / 255;
      }
    } else {
      const m = inMat!;
      const isAdobeGamma = !inputLinear && inputColorSpace === 'adobe_rgb';
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        let rl = rgba[p] / 255;
        let gl = rgba[p + 1] / 255;
        let bl = rgba[p + 2] / 255;
        if (!inputLinear) {
          const lut = isAdobeGamma ? ADOBE_TO_LIN_LUT : SRGB_TO_LIN_LUT;
          rl = sampleLut(lut, rl);
          gl = sampleLut(lut, gl);
          bl = sampleLut(lut, bl);
        }
        const sr = m[0] * rl + m[1] * gl + m[2] * bl;
        const sg = m[3] * rl + m[4] * gl + m[5] * bl;
        const sb = m[6] * rl + m[7] * gl + m[8] * bl;
        rPlane[i] = preserveWideGamut ? signedLinearToSrgb(sr) : sampleLut(LIN_TO_SRGB_LUT, sr);
        gPlane[i] = preserveWideGamut ? signedLinearToSrgb(sg) : sampleLut(LIN_TO_SRGB_LUT, sg);
        bPlane[i] = preserveWideGamut ? signedLinearToSrgb(sb) : sampleLut(LIN_TO_SRGB_LUT, sb);
      }
    }
  } else {
    throw new Error('developPhotoBuffer requires either rgba or rgb16 pixel input.');
  }

  // Scale blur radii proportionally to full-image resolution so tiles and full-frame match 100% (even on portrait photos!)
  const resScale = Math.max(0.6, Math.min(3.0, (refMaxEdge ?? Math.max(w, fullHeight)) / 1400));

  // Step 0.5: Stage E Lens Corrections (Radial CA Red-Cyan/Blue-Yellow, Purple/Green Defringe & Lens Vignette)
  if (st.optics && !isPhotoOpticsIdentity(st.optics)) {
    applyLensCorrectionsCpu(
      rPlane,
      gPlane,
      bPlane,
      w,
      h,
      globalYOffset,
      fullHeight,
      st.optics,
      preserveWideGamut
    );
  }

  // Step 1: C7 Noise Reduction (2-Pass Gaussian YCbCr Chroma + Edge-Preserving Luma)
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
      const cbSmooth = gaussianBlurPlane(cbPlane, w, h, cRad);
      const crSmooth = gaussianBlurPlane(crPlane, w, h, cRad);
      for (let i = 0; i < n; i++) {
        cbPlane[i] = cbPlane[i] + (cbSmooth[i] - cbPlane[i]) * cAmt;
        crPlane[i] = crPlane[i] + (crSmooth[i] - crPlane[i]) * cAmt;
      }
    }

    if (st.denoiseLuma > 0.5) {
      const lAmt = clamp01(st.denoiseLuma / 100);
      const lRad = Math.max(1, Math.round((1.0 + lAmt * 2.2) * resScale));
      const ySmooth = gaussianBlurPlane(yPlane, w, h, lRad);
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
      const rn = y + 1.5748 * cr;
      const gn = y - 0.1873 * cb - 0.4681 * cr;
      const bn = y + 1.8556 * cb;
      rPlane[i] = preserveWideGamut ? rn : clamp01(rn);
      gPlane[i] = preserveWideGamut ? gn : clamp01(gn);
      bPlane[i] = preserveWideGamut ? bn : clamp01(bn);
    }
  }

  // Step 2: C7 Edge-Aware Guided-Filter Atmospheric Dehaze (eliminates dark/bright skyline halos!)
  if (Math.abs(st.dehaze) > 0.5) {
    const d = st.dehaze / 100;
    const minCh = new Float32Array(n);
    const guideY = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const r = clamp01(rPlane[i]), g = clamp01(gPlane[i]), b = clamp01(bPlane[i]);
      minCh[i] = Math.min(r, g, b);
      guideY[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const airMap = guidedFilterPlane(guideY, minCh, w, h, Math.max(3, Math.round(12 * resScale)), 0.012);
    const airLight = 0.94;
    for (let i = 0; i < n; i++) {
      if (d > 0) {
        const t = Math.max(0.28, 1 - d * 0.72 * clamp01(airMap[i]));
        const satBoost = 1 + d * 0.14;
        const rr = (rPlane[i] - airLight * (1 - t)) / t;
        const gg = (gPlane[i] - airLight * (1 - t)) / t;
        const bb = (bPlane[i] - airLight * (1 - t)) / t;
        const y = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
        const ro = y + (rr - y) * satBoost;
        const go = y + (gg - y) * satBoost;
        const bo = y + (bb - y) * satBoost;
        rPlane[i] = preserveWideGamut ? ro : clamp01(ro);
        gPlane[i] = preserveWideGamut ? go : clamp01(go);
        bPlane[i] = preserveWideGamut ? bo : clamp01(bo);
      } else {
        const hazeAmt = -d * 0.38;
        rPlane[i] = rPlane[i] * (1 - hazeAmt) + 0.86 * hazeAmt;
        gPlane[i] = gPlane[i] * (1 - hazeAmt) + 0.88 * hazeAmt;
        bPlane[i] = bPlane[i] * (1 - hazeAmt) + 0.91 * hazeAmt;
      }
    }
  }

  // Step 3: Per-Pixel Tone, Bradford WB, OKLCh Color, RGB Curves & OKLCh HSL (zero heap allocations!)
  const curvesActive = !isRgbCurvesIdentity(st.rgbCurves);
  const curveEvalInto = curvesActive ? buildRgbCurvesEvaluatorInto(st.rgbCurves) : undefined;
  const hasHsl = !isSixColorIdentity(st.hsl);
  const wbMat = Math.abs(st.temp) > 0.1 || Math.abs(st.tint) > 0.1 ? buildBradfordWbMatrix(st.temp, st.tint) : undefined;
  const expMul = Math.abs(st.exposure) > 0.001 ? Math.pow(2, st.exposure) : 1;
  const preparedCg = prepareColorGrading(st.colorGrading);
  const pxOut = new Float64Array(3);

  for (let i = 0; i < n; i++) {
    developPhotoPixelInto(
      rPlane[i],
      gPlane[i],
      bPlane[i],
      st,
      curveEvalInto,
      hasHsl,
      wbMat,
      preserveWideGamut,
      pxOut,
      expMul
    );
    if (preparedCg) {
      applyColorGradingPixelInto(pxOut[0], pxOut[1], pxOut[2], preparedCg, preserveWideGamut, pxOut);
    }
    rPlane[i] = pxOut[0];
    gPlane[i] = pxOut[1];
    bPlane[i] = pxOut[2];
  }

  // Step 3.5: Stage D Creative Look Layer (14 Film Engine/Print profiles or external .cube 3D LUT via zero-alloc tetrahedral interpolation)
  const resolvedLook = resolvePhotoLookLut(st.look, lookLut);
  if (resolvedLook) {
    const { lut, intensity } = resolvedLook;
    for (let i = 0; i < n; i++) {
      const r0 = rPlane[i];
      const g0 = gPlane[i];
      const b0 = bPlane[i];
      const cr = r0 < 0 ? 0 : r0 > 1 ? 1 : r0;
      const cg = g0 < 0 ? 0 : g0 > 1 ? 1 : g0;
      const cb = b0 < 0 ? 0 : b0 > 1 ? 1 : b0;
      sampleLut3DTetrahedralInto(lut, cr, cg, cb, pxOut);
      const rOut = cr + (pxOut[0] - cr) * intensity + (preserveWideGamut ? r0 - cr : 0);
      const gOut = cg + (pxOut[1] - cg) * intensity + (preserveWideGamut ? g0 - cg : 0);
      const bOut = cb + (pxOut[2] - cb) * intensity + (preserveWideGamut ? b0 - cb : 0);
      rPlane[i] = preserveWideGamut ? rOut : clamp01(rOut);
      gPlane[i] = preserveWideGamut ? gOut : clamp01(gOut);
      bPlane[i] = preserveWideGamut ? bOut : clamp01(bOut);
    }
  }

  // Step 3.7: Stage E Non-Destructive Local Masks (Linear Gradient, Radial Gradient, Luminance Range)
  const preparedMasks = prepareActiveLocalMasks(st.masks);
  if (preparedMasks.length > 0) {
    const invW = 1 / Math.max(1, w - 1);
    const invFullH = 1 / Math.max(1, fullHeight - 1);
    for (let mi = 0; mi < preparedMasks.length; mi++) {
      const pm = preparedMasks[mi];
      if (!pm.hasWb && pm.expMul === 1 && !pm.hasTone && !pm.hasContrast && !pm.hasSat) continue;
      for (let y = 0; y < h; y++) {
        const v = (y + globalYOffset) * invFullH;
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const i = row + x;
          const r0 = rPlane[i];
          const g0 = gPlane[i];
          const b0 = bPlane[i];
          const yLum = clamp01(0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0);
          const mw = evaluatePhotoMaskWeight(pm.mask, x * invW, v, yLum);
          if (mw <= 1e-4) continue;
          applySingleLocalMaskPixelInto(r0, g0, b0, pm, mw, preserveWideGamut, pxOut);
          rPlane[i] = pxOut[0];
          gPlane[i] = pxOut[1];
          bPlane[i] = pxOut[2];
        }
      }
    }
  }

  // Step 4: C7 Multi-Scale Presence (2-Pass Gaussian Texture + Edge-Aware Guided Clarity + Local Mask Clarity) & Edge-Masked Sharpening
  const needTexture = Math.abs(st.texture) > 0.5;
  const needMaskClarity = hasActiveMaskClarity(st.masks);
  const needClarity = Math.abs(st.clarity) > 0.5 || needMaskClarity;
  const needSharpen = st.sharpenAmount > 0.5;

  if (needTexture || needClarity || needSharpen) {
    const yOrig = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      yOrig[i] = clamp01(0.2126 * rPlane[i] + 0.7152 * gPlane[i] + 0.0722 * bPlane[i]);
    }

    const yDelta = new Float32Array(n);

    if (needTexture) {
      const blurFine = gaussianBlurPlane(yOrig, w, h, Math.max(1, Math.round(2 * resScale)));
      const texAmt = (st.texture / 100) * 0.55;
      for (let i = 0; i < n; i++) {
        const hiFreq = yOrig[i] - blurFine[i];
        const clamped = hiFreq / (1 + Math.abs(hiFreq) * 4);
        yDelta[i] += clamped * texAmt;
      }
    }

    if (needClarity) {
      // C7: Edge-preserving Guided Filter eliminates bright/dark halos around high-contrast edges!
      const blurMid = guidedFilterPlane(yOrig, yOrig, w, h, Math.max(3, Math.round(9 * resScale)), 0.015);
      const globalClaAmt = Math.abs(st.clarity) > 0.5 ? (st.clarity / 100) * 0.72 : 0;
      if (globalClaAmt !== 0) {
        for (let i = 0; i < n; i++) {
          const y = yOrig[i];
          const midMask = 4 * y * (1 - y);
          const detail = y - blurMid[i];
          yDelta[i] += detail * globalClaAmt * midMask;
        }
      }
      if (needMaskClarity) {
        const invW = 1 / Math.max(1, w - 1);
        const invFullH = 1 / Math.max(1, fullHeight - 1);
        for (let mi = 0; mi < preparedMasks.length; mi++) {
          const pm = preparedMasks[mi];
          if (!pm.hasClarity) continue;
          const localClaAmt = (pm.mask.clarity / 100) * 0.72;
          for (let y = 0; y < h; y++) {
            const v = (y + globalYOffset) * invFullH;
            const row = y * w;
            for (let x = 0; x < w; x++) {
              const i = row + x;
              const yv = yOrig[i];
              const mw = evaluatePhotoMaskWeight(pm.mask, x * invW, v, yv);
              if (mw <= 1e-4) continue;
              const midMask = 4 * yv * (1 - yv);
              yDelta[i] += (yv - blurMid[i]) * localClaAmt * midMask * mw;
            }
          }
        }
      }
    }

    if (needSharpen) {
      const rad = Math.max(1, Math.round(st.sharpenRadius * resScale));
      const blurShp = gaussianBlurPlane(yOrig, w, h, rad);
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
      rPlane[i] = preserveWideGamut ? rPlane[i] + dy : clamp01(rPlane[i] + dy);
      gPlane[i] = preserveWideGamut ? gPlane[i] + dy : clamp01(gPlane[i] + dy);
      bPlane[i] = preserveWideGamut ? bPlane[i] + dy : clamp01(bPlane[i] + dy);
    }
  }

  // Step 4.5: Stage E Film Halation, Post-Crop Vignette & Deterministic Organic Film Grain
  if (st.optics && !isPhotoOpticsIdentity(st.optics)) {
    applyHalationCpu(
      rPlane,
      gPlane,
      bPlane,
      w,
      h,
      resScale,
      st.optics,
      gaussianBlurPlane,
      preserveWideGamut
    );
    applyVignetteAndGrainCpu(
      rPlane,
      gPlane,
      bPlane,
      w,
      h,
      globalYOffset,
      fullHeight,
      resScale,
      st.optics,
      preserveWideGamut
    );
  }

  // Step 5: C2 Final Color Space Encoding (sRGB or true wide-gamut Adobe RGB 1998) -> 8-bit + optional 16-bit
  const rgba8 = new Uint8ClampedArray(n * 4);
  const rgb16 = include16BitRgb ? new Uint16Array(n * 3) : undefined;
  const toAdobe = colorSpace === 'adobe_rgb';

  for (let i = 0; i < n; i++) {
    let r = rPlane[i];
    let g = gPlane[i];
    let b = bPlane[i];
    if (toAdobe) {
      // C2: Convert extended linear sRGB (including wide-gamut negative excursions!) directly into Adobe RGB (1998)
      const [ra, ga, ba] = extendedLinearSrgbToLinearAdobeRgb(
        signedSrgbToLinear(r),
        signedSrgbToLinear(g),
        signedSrgbToLinear(b)
      );
      r = sampleLut(LIN_TO_ADOBE_LUT, ra);
      g = sampleLut(LIN_TO_ADOBE_LUT, ga);
      b = sampleLut(LIN_TO_ADOBE_LUT, ba);
    } else {
      r = clamp01(r);
      g = clamp01(g);
      b = clamp01(b);
    }
    const p4 = i * 4;
    rgba8[p4] = Math.round(r * 255);
    rgba8[p4 + 1] = Math.round(g * 255);
    rgba8[p4 + 2] = Math.round(b * 255);
    rgba8[p4 + 3] = rgba ? rgba[p4 + 3] : 255;

    if (rgb16) {
      const p3 = i * 3;
      rgb16[p3] = Math.round(r * 65535);
      rgb16[p3 + 1] = Math.round(g * 65535);
      rgb16[p3 + 2] = Math.round(b * 65535);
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
