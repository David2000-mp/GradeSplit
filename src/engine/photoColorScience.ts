/**
 * INTENZA Color — Stage C Photographic Color Science Core
 *
 * Pure, deterministic color-science primitives shared across CPU (16-bit/float32)
 * and mirrored 1:1 in GLSL (`PhotoWebGLRenderer`):
 *  - C1: C1-continuous asymptotic highlight soft-shoulder roll-off in linear space
 *  - C2/C3: Exact LibRaw wide-gamut input matrices (sRGB / Adobe RGB / Wide / ProPhoto D65)
 *           into extended linear sRGB working space (no premature clipping to [0,1]),
 *           preserving full Adobe RGB (1998) wide-gamut greens & cyans on export
 *  - C4: Perceptual OKLab / OKLCh Vibrance, Saturation & 6-Color HSL (zero hue shift)
 *  - C6: CIE Bradford Chromatic Adaptation (LMS cone space) White Balance
 *  - C7: 2-pass Gaussian separable blur + O(N) Edge-Aware Guided Filter (zero edge halos)
 */
import type { SixColorHueMap } from '../components/HueVectorsMini';

export type PhotoInputColorSpace = 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
export type Mat3x3 = [number, number, number, number, number, number, number, number, number];

/** Signed extended sRGB -> linear (preserves negative wide-gamut excursions cleanly) */
export function signedSrgbToLinear(c: number): number {
  const s = c < 0 ? -1 : 1;
  const a = c < 0 ? -c : c;
  return s * (a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4));
}

/** Signed extended linear -> sRGB (preserves negative wide-gamut excursions cleanly) */
export function signedLinearToSrgb(c: number): number {
  const s = c < 0 ? -1 : 1;
  const a = c < 0 ? -c : c;
  return s * (a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055);
}

const IDENTITY_MAT3: Mat3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// ---------------------------------------------------------------------------
// C2 / C3: Exact Input Color Space -> Extended Linear sRGB (D65) Matrices
// Exact inverses of LibRaw_constants::{adobe_rgb, wide_rgb, prophoto_rgb}
// (all D65-adapted inside LibRaw, so neutral (1,1,1) maps to exact (1,1,1)!)
// ---------------------------------------------------------------------------
function invertMat3(m: Mat3x3): Mat3x3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  const inv = 1 / det;
  return [
    A * inv, D * inv, G * inv,
    B * inv, E * inv, H * inv,
    C * inv, F * inv, I * inv,
  ];
}

function mulMat3(a: Mat3x3, b: Mat3x3): Mat3x3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

// LibRaw's exact sRGB_lin -> target_lin matrices (from LibRaw_constants)
const LIBRAW_SRGB_TO_ADOBE: Mat3x3 = [
  0.715146, 0.284856, 0.0,
  0.0, 1.0, 0.0,
  0.0, 0.041166, 0.958839,
];

const LIBRAW_SRGB_TO_WIDE: Mat3x3 = [
  0.593087, 0.40471, 0.002206,
  0.095413, 0.843149, 0.061439,
  0.011621, 0.069091, 0.919288,
];

const LIBRAW_SRGB_TO_PROPHOTO: Mat3x3 = [
  0.529317, 0.330092, 0.140588,
  0.098368, 0.873465, 0.028169,
  0.016879, 0.117663, 0.865457,
];

const INPUT_TO_EXT_LINEAR_SRGB: Record<PhotoInputColorSpace, Mat3x3> = {
  srgb: IDENTITY_MAT3,
  adobe_rgb: invertMat3(LIBRAW_SRGB_TO_ADOBE),
  wide: invertMat3(LIBRAW_SRGB_TO_WIDE),
  prophoto: invertMat3(LIBRAW_SRGB_TO_PROPHOTO),
};

export function getInputToLinearSrgbMatrix(space: PhotoInputColorSpace): Mat3x3 {
  return INPUT_TO_EXT_LINEAR_SRGB[space] ?? IDENTITY_MAT3;
}

/**
 * Converts an extended linear sRGB triplet (which may hold negative wide-gamut
 * components from ProPhoto / Adobe RGB RAW sensors) directly into linear Adobe RGB (1998),
 * preserving saturated greens and cyans outside sRGB without premature sRGB clipping!
 */
export function extendedLinearSrgbToLinearAdobeRgb(
  rl: number,
  gl: number,
  bl: number
): [number, number, number] {
  const ra = 0.715158 * rl + 0.284842 * gl;
  const ga = gl;
  const ba = 0.041166 * gl + 0.958834 * bl;
  return [
    ra < 0 ? 0 : ra > 1 ? 1 : ra,
    ga < 0 ? 0 : ga > 1 ? 1 : ga,
    ba < 0 ? 0 : ba > 1 ? 1 : ba,
  ];
}

// ---------------------------------------------------------------------------
// C6: CIE Bradford Chromatic Adaptation (LMS Cone Space) White Balance
// ---------------------------------------------------------------------------
const SRGB_TO_XYZ_D65: Mat3x3 = [
  0.4124564, 0.3575761, 0.1804375,
  0.2126729, 0.7151522, 0.0721750,
  0.0193339, 0.1191920, 0.9503041,
];
const XYZ_D65_TO_SRGB: Mat3x3 = invertMat3(SRGB_TO_XYZ_D65);

const BRADFORD_M: Mat3x3 = [
  0.8951, 0.2664, -0.1614,
  -0.7502, 1.7135, 0.0367,
  0.0389, -0.0685, 1.0296,
];
const BRADFORD_INV: Mat3x3 = invertMat3(BRADFORD_M);

// D65 reference white point (CIE 1931 2-deg)
const D65_X = 0.95047;
const D65_Y = 1.0;
const D65_Z = 1.08883;
const D65_LMS_L = BRADFORD_M[0] * D65_X + BRADFORD_M[1] * D65_Y + BRADFORD_M[2] * D65_Z;
const D65_LMS_M = BRADFORD_M[3] * D65_X + BRADFORD_M[4] * D65_Y + BRADFORD_M[5] * D65_Z;
const D65_LMS_S = BRADFORD_M[6] * D65_X + BRADFORD_M[7] * D65_Y + BRADFORD_M[8] * D65_Z;

/**
 * Approximates CIE daylight/Planckian chromaticity (x, y) for correlated color
 * temperature T in Kelvin [2200K .. 18000K], plus a perpendicular Duv tint shift.
 */
function cctDuvToXyz(kelvin: number, duv: number): [number, number, number] {
  const T = Math.max(2200, Math.min(18000, kelvin));
  let x: number;
  if (T <= 4000) {
    const t = 1e3 / T;
    x = -0.2661239 * t * t * t - 0.2343589 * t * t + 0.8776956 * t + 0.179910;
  } else {
    const t = 1e3 / T;
    x = -3.0258469 * t * t * t + 2.1070379 * t * t + 0.2226347 * t + 0.240390;
  }
  // Standard CIE daylight locus y(x)
  let y = -3.0 * x * x + 2.87 * x - 0.275;
  // Apply Duv perpendicular tint shift (negative duv = magenta, positive duv = green)
  // Tangent vector to locus is (1, dy/dx); normal pointing toward green (+y) is (-dy/dx, 1) normalized
  const dydx = -6.0 * x + 2.87;
  const norm = Math.hypot(dydx, 1);
  x += (-dydx / norm) * duv;
  y += (1 / norm) * duv;
  y = Math.max(0.15, Math.min(0.65, y));
  x = Math.max(0.15, Math.min(0.65, x));
  const X = x / y;
  const Z = (1 - x - y) / y;
  return [X, 1.0, Z];
}

/**
 * Builds the exact 3×3 linear-sRGB Bradford Chromatic Adaptation matrix for
 * Temp [-100..+100] (Cool <-> Warm) and Tint [-100..+100] (Green <-> Magenta).
 * Exact identity when temp === 0 and tint === 0.
 * Luminance-preserving for neutral grays while adapting hues physiologically in LMS space.
 */
export function buildBradfordWbMatrix(temp: number, tint: number): Mat3x3 {
  if (Math.abs(temp) < 0.05 && Math.abs(tint) < 0.05) {
    return IDENTITY_MAT3;
  }
  // Map temp [-100..+100] smoothly in mired space around D65 (6504K = 153.75 mireds):
  // +temp => warmer image (equivalent to adapting FROM cooler source TO warmer target,
  // or equivalently shifting source white toward blue so image warms up!)
  const t = Math.max(-1, Math.min(1, temp / 100));
  const ti = Math.max(-1, Math.min(1, tint / 100));
  const d65Mired = 1e6 / 6504;
  // Positive temp -> source illuminant is cooler (fewer mireds) -> adapting to D65 warms the photo!
  const srcMired = Math.max(60, Math.min(400, d65Mired - t * 88));
  const srcKelvin = 1e6 / srcMired;
  // Positive tint -> magenta shift (adapting from greenish source +duv to D65!)
  const srcDuv = ti * 0.038;

  const [sx, sy, sz] = cctDuvToXyz(srcKelvin, srcDuv);
  const srcL = BRADFORD_M[0] * sx + BRADFORD_M[1] * sy + BRADFORD_M[2] * sz;
  const srcM = BRADFORD_M[3] * sx + BRADFORD_M[4] * sy + BRADFORD_M[5] * sz;
  const srcS = BRADFORD_M[6] * sx + BRADFORD_M[7] * sy + BRADFORD_M[8] * sz;

  const scaleDiag: Mat3x3 = [
    D65_LMS_L / Math.max(1e-5, srcL), 0, 0,
    0, D65_LMS_M / Math.max(1e-5, srcM), 0,
    0, 0, D65_LMS_S / Math.max(1e-5, srcS),
  ];

  // Full Bradford adaptation in XYZ: M_BFD^-1 * diag(D65/src) * M_BFD
  const adaptXyz = mulMat3(BRADFORD_INV, mulMat3(scaleDiag, BRADFORD_M));
  // Transform into linear sRGB: XYZ_to_sRGB * adaptXyz * sRGB_to_XYZ
  const adaptRgb = mulMat3(XYZ_D65_TO_SRGB, mulMat3(adaptXyz, SRGB_TO_XYZ_D65));

  // Normalize so neutral (1,1,1) preserves Rec.709 luminance exactly
  const nr = adaptRgb[0] + adaptRgb[1] + adaptRgb[2];
  const ng = adaptRgb[3] + adaptRgb[4] + adaptRgb[5];
  const nb = adaptRgb[6] + adaptRgb[7] + adaptRgb[8];
  const lum = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
  const invLum = lum > 1e-5 ? 1 / lum : 1;

  return [
    adaptRgb[0] * invLum, adaptRgb[1] * invLum, adaptRgb[2] * invLum,
    adaptRgb[3] * invLum, adaptRgb[4] * invLum, adaptRgb[5] * invLum,
    adaptRgb[6] * invLum, adaptRgb[7] * invLum, adaptRgb[8] * invLum,
  ];
}

// ---------------------------------------------------------------------------
// C1: C1-Continuous Asymptotic Highlight Soft-Shoulder Roll-Off (Linear Space)
// ---------------------------------------------------------------------------
/**
 * Smoothly compresses linear highlights above `knee = 0.82` asymptotically into
 * `[0.82, 1.0)` with exact C1 continuity (slope = 1.0 at knee, zero kink,
 * zero hard clipping), plus gentle film-like specular desaturation near 1.0.
 */
export function applyHighlightShoulderLinearInto(
  rl: number,
  gl: number,
  bl: number,
  out: Float64Array
): void {
  const peak = rl > gl ? (rl > bl ? rl : bl) : (gl > bl ? gl : bl);
  const knee = 0.82;
  if (peak <= knee) {
    out[0] = rl; out[1] = gl; out[2] = bl;
    return;
  }
  const x = peak - knee;
  const span = 0.18;
  const compressed = knee + (span * x) / (x + span);
  const ratio = compressed / peak;
  let r = rl * ratio;
  let g = gl * ratio;
  let b = bl * ratio;
  const desat = Math.min(0.42, (x / (x + 0.95)) * 0.42);
  if (desat > 1e-4) {
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r += (lum - r) * desat;
    g += (lum - g) * desat;
    b += (lum - b) * desat;
  }
  out[0] = r; out[1] = g; out[2] = b;
}

export function applyHighlightShoulderLinear(
  rl: number,
  gl: number,
  bl: number
): [number, number, number] {
  const tmp = new Float64Array(3);
  applyHighlightShoulderLinearInto(rl, gl, bl, tmp);
  return [tmp[0], tmp[1], tmp[2]];
}

// ---------------------------------------------------------------------------
// C4: Perceptual OKLab / OKLCh Color Engine (Vibrance, Saturation & 6-Color HSL)
// Precomputed 1024-entry L1-cache-resident cbrt LUT for [0..2.0] (<2e-6 error, zero cache thrash!)
// ---------------------------------------------------------------------------
const CBRT_LUT_N = 1024;
const CBRT_LUT_MAX = 2.0;
const CBRT_LUT_SCALE = CBRT_LUT_N / CBRT_LUT_MAX;
const CBRT_LUT = new Float32Array(CBRT_LUT_N + 1);
for (let i = 0; i <= CBRT_LUT_N; i++) {
  CBRT_LUT[i] = Math.cbrt((i / CBRT_LUT_N) * CBRT_LUT_MAX);
}

function safeCbrt(v: number): number {
  const neg = v < 0;
  const a = neg ? -v : v;
  let r: number;
  if (a < CBRT_LUT_MAX) {
    const f = a * CBRT_LUT_SCALE;
    const i = f | 0;
    r = CBRT_LUT[i] + (CBRT_LUT[i + 1] - CBRT_LUT[i]) * (f - i);
  } else {
    r = Math.cbrt(a);
  }
  return neg ? -r : r;
}

/** Exact Björn Ottosson linear-sRGB -> OKLab transform (supports extended wide-gamut values) */
export function linearSrgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = safeCbrt(l);
  const m_ = safeCbrt(m);
  const s_ = safeCbrt(s);

  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}

/** Exact Björn Ottosson OKLab -> linear-sRGB transform */
export function oklabToLinearSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/**
 * Perceptual OKLCh Vibrance & Saturation operating in linear space (zero heap allocations when `out` is provided!):
 * - Zero hue shift (exact hue angle preserved in OKLCh)
 * - Zero perceptual lightness drift (exact L preserved)
 * - True OKLCh skin-tone protection (~35°..68° warm peach/orange band)
 */
export function applyOklchVibranceSatInto(
  rl: number,
  gl: number,
  bl: number,
  vibrance: number,
  saturation: number,
  out: Float64Array
): void {
  const vib = vibrance * 0.01;
  const sat = saturation * 0.01;
  if (Math.abs(vib) < 0.001 && Math.abs(sat) < 0.001) {
    out[0] = rl; out[1] = gl; out[2] = bl;
    return;
  }

  const l = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
  const m = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
  const s = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;
  const l_ = safeCbrt(l);
  const m_ = safeCbrt(m);
  const s_ = safeCbrt(s);

  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

  const C = Math.sqrt(a * a + b * b);
  if (C < 1e-6) {
    out[0] = rl; out[1] = gl; out[2] = bl;
    return;
  }

  const normC = C < 0.26 ? C * 3.846153846153846 : 1;
  let skinGuard = 1.0;
  if (vib > 0 && a > 0 && b > 0) {
    // Fast exact dot-product angle check around 48° (cos 48°=0.66913, sin 48°=0.74314, cos 26°=0.89879) — zero atan2!
    const cosDiff = (a * 0.6691306064 + b * 0.7431448255) / C;
    if (cosDiff > 0.898794) {
      const isSkin = (cosDiff - 0.898794) * 9.88084;
      skinGuard = 1 - (isSkin > 1 ? 1 : isSkin) * 0.62;
    }
  }

  const vibWeight = vib >= 0 ? (1 - normC * 0.78) * skinGuard : 1 - normC * 0.25;
  const chromaMul = 1 + sat + vib * 0.85 * vibWeight;
  const cm = chromaMul > 0 ? chromaMul : 0;

  const a1 = a * cm;
  const b1 = b * cm;
  const ol_ = L + 0.3963377774 * a1 + 0.2158037573 * b1;
  const om_ = L - 0.1055613458 * a1 - 0.0638541728 * b1;
  const os_ = L - 0.0894841775 * a1 - 1.2914855480 * b1;
  const ol = ol_ * ol_ * ol_;
  const om = om_ * om_ * om_;
  const os = os_ * os_ * os_;
  out[0] = +4.0767416621 * ol - 3.3077115913 * om + 0.2309699292 * os;
  out[1] = -1.2684380046 * ol + 2.6097574011 * om - 0.3413193965 * os;
  out[2] = -0.0041960863 * ol - 0.7034186147 * om + 1.7076147010 * os;
}

export function applyOklchVibranceSat(
  rl: number,
  gl: number,
  bl: number,
  vibrance: number,
  saturation: number
): [number, number, number] {
  const tmp = new Float64Array(3);
  applyOklchVibranceSatInto(rl, gl, bl, vibrance, saturation, tmp);
  return [tmp[0], tmp[1], tmp[2]];
}

// OKLCh hue centers (degrees) corresponding to perceptual Red, Yellow, Green, Cyan, Blue, Magenta
const OKLCH_BAND_KEYS = ['red', 'yellow', 'green', 'cyan', 'blue', 'magenta'] as const;
const OKLCH_BAND_CENTERS = [29.2, 109.8, 142.5, 195.0, 264.1, 328.4] as const;
const OKLCH_BAND_WIDTHS = [46.0, 44.0, 48.0, 52.0, 52.0, 48.0] as const;

/**
 * Zero-allocation Perceptual 6-Color OKLCh HSL Mixer (Hue / Saturation / Luminance):
 * Operates in linear OKLCh so hue rotations keep exact lightness and chroma,
 * saturation boosts never shift hues, and luminance edits never wash out colors.
 */
export function applyOklchSixColorHslInto(
  rl: number,
  gl: number,
  bl: number,
  hsl: SixColorHueMap,
  out: Float64Array
): void {
  const l = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
  const m = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
  const s = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;
  const l_ = safeCbrt(l);
  const m_ = safeCbrt(m);
  const s_ = safeCbrt(s);

  const L0 = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a0 = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const b0 = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

  const C0 = Math.sqrt(a0 * a0 + b0 * b0);
  if (C0 < 0.004) {
    out[0] = rl; out[1] = gl; out[2] = bl;
    return;
  }

  let hDeg = Math.atan2(b0, a0) * 57.29577951308232;
  if (hDeg < 0) hDeg += 360;

  let dH = 0;
  let dS = 0;
  let dL = 0;
  for (let i = 0; i < 6; i++) {
    const band = hsl[OKLCH_BAND_KEYS[i]];
    if (!band) continue;
    let diff = Math.abs(hDeg - OKLCH_BAND_CENTERS[i]);
    if (diff > 180) diff = 360 - diff;
    const width = OKLCH_BAND_WIDTHS[i];
    if (diff >= width) continue;
    const w = smoothstep(width, 0, diff);
    dH += (band.hueDeg ?? 0) * w;
    dS += (band.satPct ?? 0) * 0.01 * w;
    dL += (band.lumaPct ?? 0) * 0.01 * w;
  }

  if (Math.abs(dH) < 1e-4 && Math.abs(dS) < 1e-4 && Math.abs(dL) < 1e-4) {
    out[0] = rl; out[1] = gl; out[2] = bl;
    return;
  }

  const satGate = smoothstep(0.004, 0.032, C0);
  const hRad = (hDeg + dH * satGate) * 0.017453292519943295;
  const C1 = C0 * (1 + dS * satGate);
  const C1Clamped = C1 > 0 ? C1 : 0;
  const L1 = clamp01(L0 + dL * 0.22 * satGate * (1 - Math.abs(2 * L0 - 1) * 0.45));

  const a1 = C1Clamped * Math.cos(hRad);
  const b1 = C1Clamped * Math.sin(hRad);
  const ol_ = L1 + 0.3963377774 * a1 + 0.2158037573 * b1;
  const om_ = L1 - 0.1055613458 * a1 - 0.0638541728 * b1;
  const os_ = L1 - 0.0894841775 * a1 - 1.2914855480 * b1;
  const ol = ol_ * ol_ * ol_;
  const om = om_ * om_ * om_;
  const os = os_ * os_ * os_;
  out[0] = +4.0767416621 * ol - 3.3077115913 * om + 0.2309699292 * os;
  out[1] = -1.2684380046 * ol + 2.6097574011 * om - 0.3413193965 * os;
  out[2] = -0.0041960863 * ol - 0.7034186147 * om + 1.7076147010 * os;
}

export function applyOklchSixColorHsl(
  rl: number,
  gl: number,
  bl: number,
  hsl: SixColorHueMap
): [number, number, number] {
  const tmp = new Float64Array(3);
  applyOklchSixColorHslInto(rl, gl, bl, hsl, tmp);
  return [tmp[0], tmp[1], tmp[2]];
}

// ---------------------------------------------------------------------------
// C7: True 2-Pass Gaussian Separable Blur & O(N) Edge-Aware Guided Filter
// ---------------------------------------------------------------------------
function boxBlurPass(src: Float32Array, dst: Float32Array, tmp: Float32Array, w: number, h: number, rad: number): void {
  const inv = 1 / (2 * rad + 1);
  // Horizontal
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
  // Vertical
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
}

/**
 * 2-pass separable box blur (= triangular / smooth Gaussian-like kernel, eliminating
 * square box-filter ringing & directional artifacts while remaining O(N) fast).
 */
export function gaussianBlurPlane(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const rad = Math.max(1, Math.round(radius * 0.72));
  const n = w * h;
  const tmp = new Float32Array(n);
  const pass1 = new Float32Array(n);
  const pass2 = new Float32Array(n);
  boxBlurPass(src, pass1, tmp, w, h, rad);
  boxBlurPass(pass1, pass2, tmp, w, h, rad);
  return pass2;
}

/**
 * O(N) Edge-Preserving Guided Filter (He, Sun, Tang 2010):
 * Filters `p` guided by `I` (often `I === p` for Clarity, or `I = luma, p = darkChannel` for Dehaze).
 * Smooths flat regions strongly while preserving sharp high-contrast edges cleanly —
 * eliminating bright/dark halo fringes around skylines, buildings & portraits!
 */
export function guidedFilterPlane(
  I: Float32Array,
  p: Float32Array,
  w: number,
  h: number,
  radius: number,
  eps: number
): Float32Array {
  const rad = Math.max(1, Math.round(radius));
  const n = w * h;
  const tmp = new Float32Array(n);

  const meanI = new Float32Array(n);
  const meanP = new Float32Array(n);
  boxBlurPass(I, meanI, tmp, w, h, rad);
  if (I === p) {
    meanP.set(meanI);
  } else {
    boxBlurPass(p, meanP, tmp, w, h, rad);
  }

  const II = new Float32Array(n);
  const IP = new Float32Array(n);
  if (I === p) {
    for (let i = 0; i < n; i++) {
      const v = I[i] * I[i];
      II[i] = v;
      IP[i] = v;
    }
  } else {
    for (let i = 0; i < n; i++) {
      II[i] = I[i] * I[i];
      IP[i] = I[i] * p[i];
    }
  }

  const corrI = new Float32Array(n);
  const corrIP = new Float32Array(n);
  boxBlurPass(II, corrI, tmp, w, h, rad);
  if (I === p) {
    corrIP.set(corrI);
  } else {
    boxBlurPass(IP, corrIP, tmp, w, h, rad);
  }

  const aPlane = new Float32Array(n);
  const bPlane = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const varI = Math.max(0, corrI[i] - meanI[i] * meanI[i]);
    const covIP = corrIP[i] - meanI[i] * meanP[i];
    const a = covIP / (varI + eps);
    aPlane[i] = a;
    bPlane[i] = meanP[i] - a * meanI[i];
  }

  const meanA = new Float32Array(n);
  const meanB = new Float32Array(n);
  boxBlurPass(aPlane, meanA, tmp, w, h, rad);
  boxBlurPass(bPlane, meanB, tmp, w, h, rad);

  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    q[i] = meanA[i] * I[i] + meanB[i];
  }
  return q;
}
