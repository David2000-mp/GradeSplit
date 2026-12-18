/**
 * INTENZA Color — Wide-Gamut ICC → sRGB / Rec.709 D65 Matrix Conversion Engine
 *
 * Performs exact colorimetric linear-space 3×3 matrix conversion (CIE 1931 D65 / Bradford D50→D65)
 * for wide-gamut client reference images:
 *   - Display P3 (iPhone / MacBook / iPad Pro — sRGB TRC + DCI-P3 D65 primaries)
 *   - Adobe RGB (1998) (gamma 563/256 + Adobe RGB D65 primaries, matching photoColorScience.ts)
 *   - Rec.2020 (BT.2020 OETF inverse + BT.2020 D65 primaries)
 *   - ProPhoto RGB (ROMM RGB gamma 1.8 + Bradford D50→D65 matrix from photoColorScience.ts)
 *
 * Out-of-gamut excursions are mapped into sRGB [0, 1] using luminance-preserving
 * desaturation toward the Rec.709 neutral axis so hue angles stay accurate without
 * harsh per-channel clipping.
 */
import type { LoadedStill } from '../types';
import type { DetectedIccInfo } from './iccProfileReader';
import {
  getInputToLinearSrgbMatrix,
  Mat3x3,
  signedLinearToSrgb,
  signedSrgbToLinear,
} from './photoColorScience';

export type ConvertibleWideGamut =
  | 'Display P3'
  | 'Adobe RGB (1998)'
  | 'Rec.2020'
  | 'ProPhoto RGB';

export function isConvertibleWideGamut(
  gamut?: DetectedIccInfo['gamut'] | null
): gamut is ConvertibleWideGamut {
  return (
    gamut === 'Display P3' ||
    gamut === 'Adobe RGB (1998)' ||
    gamut === 'Rec.2020' ||
    gamut === 'ProPhoto RGB'
  );
}

// Display P3 (D65) linear RGB -> sRGB / Rec.709 (D65) linear RGB
// Derived from CIE 1931 primaries: R(0.68,0.32), G(0.265,0.69), B(0.15,0.06), W=D65
// Every row sums strictly to 1.0000000 for exact D65 neutral preservation.
const DISPLAY_P3_TO_LINEAR_SRGB: Mat3x3 = [
  1.2249401, -0.2249401, 0.0,
  -0.0420569, 1.0420569, 0.0,
  -0.0196376, -0.0786361, 1.0982737,
];

// ITU-R BT.2020 (D65) linear RGB -> sRGB / Rec.709 (D65) linear RGB
// Every row sums strictly to 1.0000000.
const REC2020_TO_LINEAR_SRGB: Mat3x3 = [
  1.660491, -0.5876411, -0.0728499,
  -0.1245505, 1.1328999, -0.0083494,
  -0.0181508, -0.1005789, 1.1187297,
];

function decodeSourceTransfer(v: number, gamut: ConvertibleWideGamut): number {
  const c = v < 0 ? 0 : v > 1 ? 1 : v;
  if (gamut === 'Display P3') {
    return signedSrgbToLinear(c);
  }
  if (gamut === 'Adobe RGB (1998)') {
    // Official Adobe RGB (1998) gamma = 563 / 256 = 2.19921875
    return Math.pow(c, 563 / 256);
  }
  if (gamut === 'Rec.2020') {
    // ITU-R BT.2020 inverse OETF
    const alpha = 1.09929682680944;
    const beta = 0.018053968510807;
    return c < 4.5 * beta ? c / 4.5 : Math.pow((c + alpha - 1) / alpha, 1 / 0.45);
  }
  // ProPhoto RGB (ROMM RGB) inverse transfer function (gamma 1.8, linear segment 16*x below 1/512)
  const et = 1 / 512;
  return c < 16 * et ? c / 16 : Math.pow(c, 1.8);
}

export function getWideGamutToLinearSrgbMatrix(gamut: ConvertibleWideGamut): Mat3x3 {
  if (gamut === 'Display P3') return DISPLAY_P3_TO_LINEAR_SRGB;
  if (gamut === 'Adobe RGB (1998)') return getInputToLinearSrgbMatrix('adobe_rgb');
  if (gamut === 'ProPhoto RGB') return getInputToLinearSrgbMatrix('prophoto');
  return REC2020_TO_LINEAR_SRGB;
}

/**
 * Maps extended linear sRGB into [0, 1]^3 using luminance-preserving gamut mapping
 * toward the Rec.709 neutral axis whenever any component falls below 0 or above 1.
 */
export function gamutMapLinearSrgb(
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const minC = Math.min(r, g, b);
  const maxC = Math.max(r, g, b);
  if (minC >= 0 && maxC <= 1) return [r, g, b];

  // Rec.709 D65 luminance
  const y = Math.max(0, Math.min(1, 0.2126 * r + 0.7152 * g + 0.0722 * b));
  let t = 1;
  const checkBound = (c: number) => {
    if (c < 0 && y > c) {
      t = Math.min(t, y / (y - c));
    } else if (c > 1 && c > y) {
      t = Math.min(t, (1 - y) / (c - y));
    }
  };
  checkBound(r);
  checkBound(g);
  checkBound(b);
  t = Math.max(0, Math.min(1, t));

  const ro = y + (r - y) * t;
  const go = y + (g - y) * t;
  const bo = y + (b - y) * t;
  return [
    ro < 0 ? 0 : ro > 1 ? 1 : ro,
    go < 0 ? 0 : go > 1 ? 1 : go,
    bo < 0 ? 0 : bo > 1 ? 1 : bo,
  ];
}

/**
 * Converts a single 8-bit RGB pixel encoded in `sourceGamut` into sRGB / Rec.709 D65 (0..255).
 * Pure and deterministic for both runtime canvas conversion and Node.js scientific tests.
 */
export function convertWideGamutRgb8ToSrgb(
  r8: number,
  g8: number,
  b8: number,
  sourceGamut: ConvertibleWideGamut
): [number, number, number] {
  const rl = decodeSourceTransfer(r8 / 255, sourceGamut);
  const gl = decodeSourceTransfer(g8 / 255, sourceGamut);
  const bl = decodeSourceTransfer(b8 / 255, sourceGamut);

  const m = getWideGamutToLinearSrgbMatrix(sourceGamut);
  const sr = m[0] * rl + m[1] * gl + m[2] * bl;
  const sg = m[3] * rl + m[4] * gl + m[5] * bl;
  const sb = m[6] * rl + m[7] * gl + m[8] * bl;

  const [mr, mg, mb] = gamutMapLinearSrgb(sr, sg, sb);
  return [
    Math.round(Math.max(0, Math.min(1, signedLinearToSrgb(mr))) * 255),
    Math.round(Math.max(0, Math.min(1, signedLinearToSrgb(mg))) * 255),
    Math.round(Math.max(0, Math.min(1, signedLinearToSrgb(mb))) * 255),
  ];
}

/**
 * Converts an RGBA8 buffer in place (or into a new Uint8ClampedArray) from a wide-gamut
 * ICC space into sRGB / Rec.709 D65, returning out-of-gamut pixel statistics.
 */
export function convertWideGamutRgbaBufferToSrgb(
  rgba: Uint8ClampedArray,
  sourceGamut: ConvertibleWideGamut
): { converted: Uint8ClampedArray; outOfGamutPct: number } {
  const out = new Uint8ClampedArray(rgba.length);
  const m = getWideGamutToLinearSrgbMatrix(sourceGamut);

  // Precompute 256-entry decode LUT for instant 4K conversion (~15ms)
  const decLut = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    decLut[i] = decodeSourceTransfer(i / 255, sourceGamut);
  }

  let oogCount = 0;
  const totalPixels = Math.max(1, rgba.length / 4);

  for (let i = 0; i < rgba.length; i += 4) {
    const rl = decLut[rgba[i]];
    const gl = decLut[rgba[i + 1]];
    const bl = decLut[rgba[i + 2]];

    const sr = m[0] * rl + m[1] * gl + m[2] * bl;
    const sg = m[3] * rl + m[4] * gl + m[5] * bl;
    const sb = m[6] * rl + m[7] * gl + m[8] * bl;

    if (sr < -1e-4 || sg < -1e-4 || sb < -1e-4 || sr > 1.0001 || sg > 1.0001 || sb > 1.0001) {
      oogCount++;
    }

    const [mr, mg, mb] = gamutMapLinearSrgb(sr, sg, sb);
    out[i] = Math.round(Math.max(0, Math.min(1, signedLinearToSrgb(mr))) * 255);
    out[i + 1] = Math.round(Math.max(0, Math.min(1, signedLinearToSrgb(mg))) * 255);
    out[i + 2] = Math.round(Math.max(0, Math.min(1, signedLinearToSrgb(mb))) * 255);
    out[i + 3] = rgba[i + 3];
  }

  return {
    converted: out,
    outOfGamutPct: +((oogCount / totalPixels) * 100).toFixed(1),
  };
}

/**
 * Produces a non-destructive matrix-converted sRGB/Rec.709 copy of a wide-gamut `LoadedStill`.
 * Caps working canvas at 2048px on the long edge to keep memory and latency fast.
 */
export function convertWideGamutStillToSrgb(
  still: LoadedStill,
  sourceGamut: ConvertibleWideGamut
): { still: LoadedStill; outOfGamutPct: number } {
  const maxDim = 2048;
  const scale = Math.min(1, maxDim / Math.max(1, still.width, still.height));
  const w = Math.max(1, Math.round(still.width * scale));
  const h = Math.max(1, Math.round(still.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { still, outOfGamutPct: 0 };
  }
  ctx.drawImage(still.source, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const { converted, outOfGamutPct } = convertWideGamutRgbaBufferToSrgb(
    imgData.data,
    sourceGamut
  );
  imgData.data.set(converted);
  ctx.putImageData(imgData, 0, 0);

  // Build updated thumbnail
  const thumbCanvas = document.createElement('canvas');
  const tScale = Math.min(1, 240 / Math.max(w, h));
  thumbCanvas.width = Math.max(1, Math.round(w * tScale));
  thumbCanvas.height = Math.max(1, Math.round(h * tScale));
  const tCtx = thumbCanvas.getContext('2d');
  if (tCtx) tCtx.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.82);
  thumbCanvas.width = 0;
  thumbCanvas.height = 0;

  return {
    outOfGamutPct,
    still: {
      ...still,
      id: `${still.id}-srgb`,
      width: w,
      height: h,
      source: canvas,
      thumbUrl,
      iccGamut: 'sRGB / Rec.709',
      iccGamutConvertedFrom: sourceGamut,
      iccProfileLabel: `${sourceGamut} → sRGB / Rec.709 D65 (${outOfGamutPct}% fuera de gamut mapeado)`,
      iccGamutWarning: null,
    },
  };
}
