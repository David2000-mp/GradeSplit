/**
 * Perceptual OKLab / OKLCh Color Engine + CIE ΔE2000 + Adaptive Gamut Mapping
 *
 * Designed for high-fidelity cinematic color grading without CIE Lab (1976) hue skew:
 * - Blues never twist toward purple when desaturated
 * - Skin tones stay perceptually linear across exposure & chroma changes
 * - Gamut mapping preserves exact OKLCh hue & lightness via smooth chroma bisection
 * - Adaptive luminance-aware chroma limiting prevents cartoon neon clipping
 */

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function srgb01ToLinear(c: number): number {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function linearToSrgb01(c: number): number {
  const v = clamp01(c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

export function angularDiffDeg(aDeg: number, bDeg: number): number {
  let d = ((aDeg - bDeg + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

/** Linear sRGB [0..1] -> OKLab (L in [0..1], a/b roughly [-0.35..+0.35]) */
export function linearRgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, s));

  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}

/** OKLab -> unclamped Linear sRGB */
export function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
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

/** sRGB [0..1] -> OKLab */
export function rgb01ToOklab(r: number, g: number, b: number): [number, number, number] {
  return linearRgbToOklab(srgb01ToLinear(r), srgb01ToLinear(g), srgb01ToLinear(b));
}

/** OKLab -> OKLCh (L in [0..1], C >= 0, hDeg in [0..360)) */
export function oklabToOklch(L: number, a: number, b: number): [number, number, number] {
  const C = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return [L, C, h];
}

/** OKLCh -> OKLab */
export function oklchToOklab(L: number, C: number, hDeg: number): [number, number, number] {
  const rad = (hDeg * Math.PI) / 180;
  return [L, C * Math.cos(rad), C * Math.sin(rad)];
}

/** sRGB [0..1] -> OKLCh */
export function rgb01ToOklch(r: number, g: number, b: number): [number, number, number] {
  const [L, a, bVal] = rgb01ToOklab(r, g, b);
  return oklabToOklch(L, a, bVal);
}

/**
 * Hue- and Lightness-Preserving OKLab -> sRGB [0..1] Gamut Mapping.
 * If (L, a, b) falls outside the sRGB cube, smoothly compresses chroma C toward neutral
 * at constant hue and lightness (10-step bisection -> exact to < 0.001, zero hue twist!).
 */
export function oklabToGamutMappedRgb01(L: number, a: number, b: number): [number, number, number] {
  const Lc = clamp01(L);
  if (Lc <= 1e-5) return [0, 0, 0];
  if (Lc >= 0.99999) return [1, 1, 1];

  const [rl, gl, bl] = oklabToLinearRgb(Lc, a, b);
  if (rl >= -0.0005 && rl <= 1.0005 && gl >= -0.0005 && gl <= 1.0005 && bl >= -0.0005 && bl <= 1.0005) {
    return [linearToSrgb01(rl), linearToSrgb01(gl), linearToSrgb01(bl)];
  }

  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 10; iter++) {
    const mid = 0.5 * (lo + hi);
    const [tr, tg, tb] = oklabToLinearRgb(Lc, a * mid, b * mid);
    if (tr >= 0 && tr <= 1 && tg >= 0 && tg <= 1 && tb >= 0 && tb <= 1) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  // Filmic soft gamut cushion (0.94) so chroma smoothly compresses inside Rec.709 without hard-clipping at 0 or 1!
  const t = lo * 0.94;
  const [fr, fg, fb] = oklabToLinearRgb(Lc, a * t, b * t);
  return [linearToSrgb01(fr), linearToSrgb01(fg), linearToSrgb01(fb)];
}

/**
 * Luminance-Aware Adaptive Chroma Limiter in OKLCh:
 * Real photochemical film naturally tapers chroma in deep shadows and bright highlights
 * and rolls off excessive chroma softly instead of clipping to harsh digital neon.
 */
export function applyAdaptiveChromaLimit(L: number, C: number, maxCBase = 0.19): number {
  if (C <= 0) return 0;
  // Film-like luminance envelope: peaks in midtones (L ~ 0.52), tapers smoothly in shadows & highlights
  const shadowEnv = Math.min(1, Math.pow(Math.max(0, L) / 0.24, 0.75));
  const hiEnv = Math.min(1, Math.pow(Math.max(0, 1 - L) / 0.26, 0.85));
  const lumaCap = Math.max(0.035, maxCBase * (0.28 + 0.72 * shadowEnv * hiEnv));
  if (C <= lumaCap * 0.72) return C;
  const knee = lumaCap * 0.72;
  const headroom = lumaCap - knee;
  const excess = C - knee;
  // Hyperbolic soft shoulder: C approaches lumaCap asymptotically without hard clipping
  return knee + (headroom * excess) / (headroom + excess);
}

/**
 * True Subtractive Color Density in OKLab/OKLCh:
 * Increasing chroma gently deepens perceptual lightness (like real CMY print dyes)
 * while protecting deep shadows from crushing.
 */
export function applySubtractiveDensityOklch(
  L: number,
  C: number,
  densityStrength: number
): number {
  if (Math.abs(densityStrength) < 1e-4 || C < 0.025) return L;
  // Peaks in midtones (L ~ 0.45..0.75), vanishes smoothly in deep shadows (L < 0.18)
  const shadowGuard = clamp01((L - 0.14) / 0.26);
  const hiGuard = clamp01((0.96 - L) / 0.22);
  const chromaFactor = Math.min(1, (C - 0.025) / 0.14);
  const deltaL = -densityStrength * chromaFactor * shadowGuard * hiGuard * 0.085;
  return clamp01(L + deltaL);
}

/** Exact CIE ΔE2000 color difference between two CIE Lab (L* 0..100, a*, b*) colors */
export function deltaE2000(
  L1: number,
  a1: number,
  b1: number,
  L2: number,
  a2: number,
  b2: number
): number {
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = 0.5 * (C1 + C2);
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 6103515625))); // 25^7
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const h1p = C1p < 1e-6 ? 0 : (Math.atan2(b1, a1p) * deg + 360) % 360;
  const h2p = C2p < 1e-6 ? 0 : (Math.atan2(b2, a2p) * deg + 360) % 360;

  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p > 1e-6) {
    const dh = h2p - h1p;
    if (Math.abs(dh) <= 180) dhp = dh;
    else if (dh > 180) dhp = dh - 360;
    else dhp = dh + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(0.5 * dhp * rad);

  const Lbarp = 0.5 * (L1 + L2);
  const Cbarp = 0.5 * (C1p + C2p);
  let hbarp = h1p + h2p;
  if (C1p * C2p > 1e-6) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = 0.5 * (h1p + h2p);
    else if (h1p + h2p < 360) hbarp = 0.5 * (h1p + h2p + 360);
    else hbarp = 0.5 * (h1p + h2p - 360);
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * rad) +
    0.24 * Math.cos(2 * hbarp * rad) +
    0.32 * Math.cos((3 * hbarp + 6) * rad) -
    0.20 * Math.cos((4 * hbarp - 63) * rad);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + 6103515625));
  const Lbar50sq = Math.pow(Lbarp - 50, 2);
  const SL = 1 + (0.015 * Lbar50sq) / Math.sqrt(20 + Lbar50sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * rad) * RC;

  const tL = dLp / SL;
  const tC = dCp / SC;
  const tH = dHp / SH;
  return Math.sqrt(Math.max(0, tL * tL + tC * tC + tH * tH + RT * tC * tH));
}

/** Converts sRGB [0..1] to CIE L*a*b* D65 (L* 0..100, a*, b*) for exact ΔE2000 metrics */
export function rgb01ToCieLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgb01ToLinear(r);
  const gl = srgb01ToLinear(g);
  const bl = srgb01ToLinear(b);
  let x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  let y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  let z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const eps = 216 / 24389;
  const k = 903.3;
  x = x > eps ? Math.cbrt(x) : (k * x + 16) / 116;
  y = y > eps ? Math.cbrt(y) : (k * y + 16) / 116;
  z = z > eps ? Math.cbrt(z) : (k * z + 16) / 116;
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** Exact CIE ΔE2000 color difference directly between two sRGB [0..1] colors */
export function deltaE2000Rgb01(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const [L1, a1, bb1] = rgb01ToCieLab(r1, g1, b1);
  const [L2, a2, bb2] = rgb01ToCieLab(r2, g2, b2);
  return deltaE2000(L1, a1, bb1, L2, a2, bb2);
}
