/**
 * GradeSplitFilm — Physical Film Response Engine (Apache-2.0)
 *
 * Implements mathematically grounded photochemical sensitometry:
 *   1. Hurter-Driffield (H&D) characteristic D-log10(E) curves per RGB channel (C1 two-branch tanh)
 *   2. Subtractive CMY optical density & Beer-Lambert spectral transmittance (T = 10^-D)
 *   3. Interlayer Dye Inhibitor Releasing (DIR) coupling matrix in optical density space
 *   4. Physical double-inversion Film Print emulation (negative transmittance -> RGB printer lights -> positive print emulsion -> projector transmittance)
 *
 * Strictly neutral-axis safe: neutral grays (R=G=B) remain neutral unless explicitly tinted by stock/printer lights/CMY.
 * Strictly monotonic & asymptotic: zero hard highlight clipping even at +5 EV to +8 EV scene exposure.
 */

export type FilmProfileCategory = 'negative-color' | 'negative-bw' | 'slide' | 'print';
export type FilmGaugeFormat = '8mm' | '16mm' | '35mm' | '65mm';

export interface HDChannelCurve {
  /** Minimum optical density (base + fog) */
  dMin: number;
  /** Maximum optical density (saturation shoulder) */
  dMax: number;
  /** Straight-line sensitometric slope (dD / d log10 E) */
  gamma: number;
  /** Log10 exposure offset relative to 18% middle gray (0.0 = nominal) */
  logEOffset: number;
  /** Toe softness [0..1] (higher = softer shadow roll-off) */
  toeSoftness: number;
  /** Shoulder softness [0..1] (higher = longer highlight roll-off) */
  shoulderSoftness: number;
}

export interface GsFilmGrainMeta {
  defaultFormat: FilmGaugeFormat;
  recommendedIso: number;
  amount: number;
  size: number;
  roughness: number;
  chroma: number;
}

export interface GsFilmProfileV2 {
  schemaVersion: '2.0.0';
  id: string;
  name: string;
  shortName: string;
  description: string;
  category: 'negative-color' | 'negative-bw' | 'slide';
  iso: number;
  balancedKelvin: number;
  format: FilmGaugeFormat;
  version: string;
  author: string;
  license: 'Apache-2.0';
  calibrationSource: string;
  /** Legacy profileId alias for backward compatibility with v2.7 presets */
  legacyAlias?: string;
  /** Per-channel H&D sensitometric curves (Red -> Cyan dye, Green -> Magenta dye, Blue -> Yellow dye) */
  hdCurves: {
    r: HDChannelCurve;
    g: HDChannelCurve;
    b: HDChannelCurve;
  };
  /** 3x3 DIR interlayer coupling matrix in optical density space (row-major, each row sums to 1.0) */
  dirMatrix: [number, number, number, number, number, number, number, number, number];
  /** Subtractive CMY optical dye density darkening factor [0..0.6] */
  subtractiveDensity: number;
  /** Base chromatic saturation multiplier [0..1.4] */
  saturation: number;
  /** Subtle sensitometric dye cast per tonal zone (tapered to 0 at pure black & white) */
  zoneTint: {
    shadows: [number, number, number];
    midtones: [number, number, number];
    highlights: [number, number, number];
  };
  /** For B&W emulsions: spectral channel sensitivity weights summing to 1.0 */
  spectralSensitivity?: [number, number, number];
  /** Recommended grain metadata (consumed by Stage 2/3 spatial grain) */
  grain: GsFilmGrainMeta;
}

export interface GsPrintProfileV2 {
  schemaVersion: '2.0.0';
  id: string;
  name: string;
  shortName: string;
  description: string;
  category: 'print';
  whitePointKelvin: number;
  version: string;
  author: string;
  license: 'Apache-2.0';
  calibrationSource: string;
  legacyAlias?: string;
  /** Positive print emulsion H&D parameters */
  hdCurves: {
    r: HDChannelCurve;
    g: HDChannelCurve;
    b: HDChannelCurve;
  };
  /** Print dye coupling matrix (each row sums to 1.0) */
  dirMatrix: [number, number, number, number, number, number, number, number, number];
  /** Projection floor & white clip bounds [0..1] */
  blackFloor: number;
  whiteClip: number;
  saturation: number;
  subtractiveDensity: number;
  shadowSplitRgb: [number, number, number];
  highlightSplitRgb: [number, number, number];
  /** Optional Resolve built-in Film Look LUT path (for legacy Resolve 2383 compatibility) */
  resolveFilmLut?: string;
}

export interface FilmNegativeEvalOptions {
  pushPullEv: number; // -2 .. +2 EV
  density: number; // 0 .. 1 (0.5 = nominal)
  dirCouplerStrength: number; // 0 .. 2 (1.0 = nominal)
  developerContrast?: number; // -0.5 .. +0.6
  developerGamma?: number; // -0.4 .. +0.4
  cmyCyan?: number; // -1 .. +1
  cmyMagenta?: number; // -1 .. +1
  cmyYellow?: number; // -1 .. +1
  cmyDensityComp?: boolean;
}

export interface FilmPrintEvalOptions {
  exposureEv: number; // -1.5 .. +1.5 EV
  printerLightR: number; // -12 .. +12 printer points (12 pts = 0.5 EV)
  printerLightG: number; // -12 .. +12
  printerLightB: number; // -12 .. +12
  contrast: number; // -0.4 .. +0.5
  density: number; // 0 .. 1 (0.5 = nominal)
  saturation: number; // -0.5 .. +0.5
  mix?: number; // 0 .. 1
}

export interface NegativeEmulsionResult {
  /** Total optical density (base+fog + net dye density) for [C, M, Y] */
  totalDensity: [number, number, number];
  /** Net dye density above base+fog (after DIR and CMY head) for [C, M, Y] */
  netDensity: [number, number, number];
  /** Beer-Lambert negative transmittance T = 10^-netDensity */
  transmittance: [number, number, number];
  /** Scanned linear light (middle gray anchored near 0.18, unclamped smooth shoulder) */
  scannedLinearRgb: [number, number, number];
}

export const MID_GRAY_LINEAR = 0.18;
export const LOG10_MID_GRAY = Math.log10(MID_GRAY_LINEAR); // -0.7447274948966939
export const NOMINAL_NEG_GAMMA = 0.65;
const LOG10_2 = Math.LOG10E * Math.LN2; // 0.3010299956639812

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Computes the inflection density D_mid for an H&D channel curve based on toe/shoulder softness.
 * Guarantees D_min < D_mid < D_max strictly.
 */
export function computeHDMidDensity(curve: HDChannelCurve): number {
  const span = Math.max(0.1, curve.dMax - curve.dMin);
  const asym = clamp(0.48 + 0.14 * (curve.shoulderSoftness - curve.toeSoftness), 0.28, 0.72);
  return curve.dMin + span * asym;
}

/**
 * Evaluates a C1-continuous, strictly monotonic Hurter-Driffield (H&D) characteristic curve
 * mapping relative log10 exposure (H = log10(E / 0.18)) to optical density D in (dMin, dMax).
 *
 * Properties:
 *   - D(u = 0) = D_mid
 *   - dD/dH at u = 0 is EXACTLY effectiveGamma from both left and right (C1 smooth!)
 *   - Strictly increasing everywhere: dD/dH > 0 for all H in (-inf, +inf)
 *   - Bounded asymptotically inside (dMin, dMax): zero hard clipping at +5 EV or +8 EV!
 */
export function evalHurterDriffieldDensity(
  log10RelE: number,
  curve: HDChannelCurve,
  pushPullEv = 0,
  contrastDelta = 0
): number {
  const span = Math.max(0.1, curve.dMax - curve.dMin);
  const effGamma = Math.max(
    0.15,
    curve.gamma * (1 + pushPullEv * 0.085) * (1 + contrastDelta * 0.65)
  );
  const effToe = clamp(curve.toeSoftness - pushPullEv * 0.03, 0.04, 0.95);
  const effShoulder = clamp(curve.shoulderSoftness + pushPullEv * 0.03, 0.04, 0.95);
  const asym = clamp(0.48 + 0.14 * (effShoulder - effToe), 0.28, 0.72);

  const dMid = curve.dMin + span * asym;
  const upperSpan = Math.max(0.05, curve.dMax - dMid);
  const lowerSpan = Math.max(0.05, dMid - curve.dMin);

  // Push/Pull shifts exposure index gently in log10(E)
  const u = log10RelE + curve.logEOffset + pushPullEv * LOG10_2 * 0.32;

  if (u >= 0) {
    return dMid + upperSpan * Math.tanh((effGamma / upperSpan) * u);
  }
  return dMid + lowerSpan * Math.tanh((effGamma / lowerSpan) * u);
}

/**
 * Analytical sensitometric slope dD / d(log10 E) of the H&D curve at a given log10RelE.
 */
export function evalHurterDriffieldSlope(
  log10RelE: number,
  curve: HDChannelCurve,
  pushPullEv = 0,
  contrastDelta = 0
): number {
  const span = Math.max(0.1, curve.dMax - curve.dMin);
  const effGamma = Math.max(
    0.15,
    curve.gamma * (1 + pushPullEv * 0.085) * (1 + contrastDelta * 0.65)
  );
  const effToe = clamp(curve.toeSoftness - pushPullEv * 0.03, 0.04, 0.95);
  const effShoulder = clamp(curve.shoulderSoftness + pushPullEv * 0.03, 0.04, 0.95);
  const asym = clamp(0.48 + 0.14 * (effShoulder - effToe), 0.28, 0.72);

  const dMid = curve.dMin + span * asym;
  const upperSpan = Math.max(0.05, curve.dMax - dMid);
  const lowerSpan = Math.max(0.05, dMid - curve.dMin);
  const u = log10RelE + curve.logEOffset + pushPullEv * LOG10_2 * 0.32;
  const denom = u >= 0 ? upperSpan : lowerSpan;
  const th = Math.tanh((effGamma / denom) * u);
  return effGamma * (1 - th * th);
}

/**
 * Applies a 3x3 DIR (Dye Inhibitor Releasing) interlayer coupling matrix in optical density space.
 * Enforces exact row-sum = 1.0 normalization so neutral density vectors (d, d, d) are 100% invariant.
 */
export function applyDirCouplerMatrix(
  dC: number,
  dM: number,
  dY: number,
  dirMatrix: readonly number[],
  strength = 1.0
): [number, number, number] {
  const alpha = clamp(strength, 0, 2.0);
  if (alpha <= 1e-5) return [dC, dM, dY];

  const rowNorm = (i0: number, i1: number, i2: number): [number, number, number] => {
    const m0 = dirMatrix[i0];
    const m1 = dirMatrix[i1];
    const m2 = dirMatrix[i2];
    const sum = m0 + m1 + m2;
    if (Math.abs(sum) < 1e-6) return [1, 0, 0];
    return [m0 / sum, m1 / sum, m2 / sum];
  };

  const [r0, r1, r2] = rowNorm(0, 1, 2);
  const [g0, g1, g2] = rowNorm(3, 4, 5);
  const [b0, b1, b2] = rowNorm(6, 7, 8);

  const rawC = r0 * dC + r1 * dM + r2 * dY;
  const rawM = g0 * dC + g1 * dM + g2 * dY;
  const rawY = b0 * dC + b1 * dM + b2 * dY;

  return [
    dC + (rawC - dC) * alpha,
    dM + (rawM - dM) * alpha,
    dY + (rawY - dY) * alpha,
  ];
}

/**
 * Applies subtractive CMY optical density filtration (Beer-Lambert enlarger color head).
 * Positive Cyan increases Cyan dye density (reduces Red transmittance), etc.
 * When densityComp is enabled, subtracts Rec.709-weighted mean density so neutral luminance stays constant.
 */
export function applyCmyOpticalDensity(
  dC: number,
  dM: number,
  dY: number,
  cyan: number,
  magenta: number,
  yellow: number,
  densityComp = true
): [number, number, number] {
  if (Math.abs(cyan) <= 1e-5 && Math.abs(magenta) <= 1e-5 && Math.abs(yellow) <= 1e-5) {
    return [dC, dM, dY];
  }
  let ddC = cyan * 0.16;
  let ddM = magenta * 0.16;
  let ddY = yellow * 0.16;

  if (densityComp) {
    const meanD = 0.2126 * ddC + 0.7152 * ddM + 0.0722 * ddY;
    ddC -= meanD;
    ddM -= meanD;
    ddY -= meanD;
  }

  // Note: higher Cyan density = LESS red light = lower scanned negative density offset
  return [dC - ddC, dM - ddM, dY - ddY];
}

/**
 * Beer-Lambert transmittance from optical density: T = 10^(-D).
 */
export function densityToTransmittance(d: number): number {
  return Math.pow(10, -d);
}

/**
 * Optical density from Beer-Lambert transmittance: D = -log10(max(T, 1e-6)).
 */
export function transmittanceToDensity(t: number): number {
  return -Math.log10(Math.max(1e-6, t));
}

/**
 * Hue- and gamut-safe soft saturation in display Rec.709 space.
 */
function applySoftSatDisplay(r: number, g: number, b: number, sat: number): [number, number, number] {
  if (Math.abs(sat - 1) <= 0.001) return [clamp01(r), clamp01(g), clamp01(b)];
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const dr = (r - Y) * sat;
  const dg = (g - Y) * sat;
  const db = (b - Y) * sat;
  let scale = 1.0;
  for (const d of [dr, dg, db]) {
    if (Y + d < 0.004 && d < -1e-6) {
      scale = Math.min(scale, Math.max(0, (Y - 0.004) / -d));
    } else if (Y + d > 0.996 && d > 1e-6) {
      scale = Math.min(scale, Math.max(0, (0.996 - Y) / d));
    }
  }
  return [clamp01(Y + dr * scale), clamp01(Y + dg * scale), clamp01(Y + db * scale)];
}

/**
 * Subtractive optical dye density deepening in linear light:
 * Deepens luminance proportionally to chroma purity (matching real CMY dye overlap).
 */
export function applySubtractiveDyeDensityLinear(
  r: number,
  g: number,
  b: number,
  amount: number
): [number, number, number] {
  if (amount <= 1e-4) return [r, g, b];
  const maxC = Math.max(r, g, b, 1e-6);
  const minC = Math.max(0, Math.min(r, g, b));
  const purity = clamp01((maxC - minC) / maxC);
  // Beer-Lambert exponential attenuation with purity^2
  const atten = Math.pow(10, -purity * purity * amount * 0.28);
  return [r * atten, g * atten, b * atten];
}

/**
 * Evaluates a physical Film Negative / Slide / B&W emulsion in unclamped Scene-Linear RGB.
 *
 * Middle gray E = 0.18 maps cleanly to scannedLinearRgb ~ 0.18 (at pushPullEv = 0).
 * Extreme highlights (+5 EV = 5.76 linear, +8 EV = 46.08 linear) compress smoothly along the
 * H&D shoulder asymptote with ZERO hard clipping.
 */
export function evaluateNegativeEmulsionSceneLinear(
  rLin: number,
  gLin: number,
  bLin: number,
  profile: GsFilmProfileV2,
  options: FilmNegativeEvalOptions
): NegativeEmulsionResult {
  const push = clamp(options.pushPullEv, -2.0, 2.0);
  const devContrast = clamp(options.developerContrast ?? 0, -0.5, 0.6);
  const devGamma = clamp(options.developerGamma ?? 0, -0.4, 0.4);
  const dirStrength = clamp(options.dirCouplerStrength, 0, 2.0);
  const densityScale = clamp(0.4 + options.density * 1.2, 0.2, 1.8);

  // B&W spectral sensitivity integration happens BEFORE silver-halide H&D exposure
  let eR = Math.max(1e-6, rLin);
  let eG = Math.max(1e-6, gLin);
  let eB = Math.max(1e-6, bLin);
  if (profile.category === 'negative-bw') {
    const [wR, wG, wB] = profile.spectralSensitivity ?? [0.28, 0.59, 0.13];
    const wSum = Math.max(1e-6, wR + wG + wB);
    const monoE = Math.max(1e-6, (wR * eR + wG * eG + wB * eB) / wSum);
    eR = monoE;
    eG = monoE;
    eB = monoE;
  }

  // Convert linear scene exposure to relative log10(E / 0.18)
  const logER = Math.log10(eR) - LOG10_MID_GRAY;
  const logEG = Math.log10(eG) - LOG10_MID_GRAY;
  const logEB = Math.log10(eB) - LOG10_MID_GRAY;

  // Evaluate per-channel Hurter-Driffield characteristic density
  const dC_raw = evalHurterDriffieldDensity(logER, profile.hdCurves.r, push, devContrast);
  const dM_raw = evalHurterDriffieldDensity(logEG, profile.hdCurves.g, push, devContrast);
  const dY_raw = evalHurterDriffieldDensity(logEB, profile.hdCurves.b, push, devContrast);

  // Net image density above base+fog
  let netC = Math.max(0, dC_raw - profile.hdCurves.r.dMin);
  let netM = Math.max(0, dM_raw - profile.hdCurves.g.dMin);
  let netY = Math.max(0, dY_raw - profile.hdCurves.b.dMin);

  // Reference inflection net density for each channel (keeps middle gray anchored cleanly)
  const midNetC = computeHDMidDensity(profile.hdCurves.r) - profile.hdCurves.r.dMin;
  const midNetM = computeHDMidDensity(profile.hdCurves.g) - profile.hdCurves.g.dMin;
  const midNetY = computeHDMidDensity(profile.hdCurves.b) - profile.hdCurves.b.dMin;

  // Center around mid-gray net density so DIR & CMY operate on differential density cleanly
  let relC = netC - midNetC;
  let relM = netM - midNetM;
  let relY = netY - midNetY;

  if (profile.category !== 'negative-bw') {
    // Interlayer DIR coupling in optical density space (neutral-axis invariant!)
    [relC, relM, relY] = applyDirCouplerMatrix(relC, relM, relY, profile.dirMatrix, dirStrength);

    // Optional subtractive CMY optical color head in density space
    [relC, relM, relY] = applyCmyOpticalDensity(
      relC,
      relM,
      relY,
      options.cmyCyan ?? 0,
      options.cmyMagenta ?? 0,
      options.cmyYellow ?? 0,
      options.cmyDensityComp ?? true
    );
  }

  // Reconstruct final net & total densities
  netC = Math.max(0, midNetC + relC);
  netM = Math.max(0, midNetM + relM);
  netY = Math.max(0, midNetY + relY);

  const totalDensity: [number, number, number] = [
    profile.hdCurves.r.dMin + netC,
    profile.hdCurves.g.dMin + netM,
    profile.hdCurves.b.dMin + netY,
  ];
  const transmittance: [number, number, number] = [
    densityToTransmittance(netC),
    densityToTransmittance(netM),
    densityToTransmittance(netY),
  ];

  // Reconstruct scanned scene-shaped linear light (anchored at MID_GRAY_LINEAR for relD = 0)
  // Developer gamma gently biases midtone density exponent
  const gammaBias = Math.pow(2, devGamma * 0.45);
  const invRefGamma = gammaBias / NOMINAL_NEG_GAMMA;
  let sR = MID_GRAY_LINEAR * Math.pow(10, relC * invRefGamma);
  let sG = MID_GRAY_LINEAR * Math.pow(10, relM * invRefGamma);
  let sB = MID_GRAY_LINEAR * Math.pow(10, relY * invRefGamma);

  if (profile.category !== 'negative-bw') {
    // Subtractive CMY optical dye density deepening (organic film color richness)
    const effDensity = profile.subtractiveDensity * densityScale;
    [sR, sG, sB] = applySubtractiveDyeDensityLinear(sR, sG, sB, effDensity);

    // Subtle zone sensitometric dye response (tapered at black & specular highlights)
    const Ylin = Math.max(0, 0.2126 * sR + 0.7152 * sG + 0.0722 * sB);
    const yNorm = Ylin / (Ylin + 0.35); // smooth [0..1] tonal position
    const wSh = Math.pow(1 - yNorm, 2.2) * Math.min(1, yNorm * 8);
    const wMid = 4 * yNorm * (1 - yNorm);
    const wHi = Math.pow(yNorm, 2.0) * Math.min(1, (1 - yNorm) * 6);
    const tR =
      profile.zoneTint.shadows[0] * wSh +
      profile.zoneTint.midtones[0] * wMid +
      profile.zoneTint.highlights[0] * wHi;
    const tG =
      profile.zoneTint.shadows[1] * wSh +
      profile.zoneTint.midtones[1] * wMid +
      profile.zoneTint.highlights[1] * wHi;
    const tB =
      profile.zoneTint.shadows[2] * wSh +
      profile.zoneTint.midtones[2] * wMid +
      profile.zoneTint.highlights[2] * wHi;

    // Multiplicative tint in linear light (scales cleanly with intensity without clipping blacks!)
    sR = Math.max(0, sR * Math.pow(2, tR * 3.0));
    sG = Math.max(0, sG * Math.pow(2, tG * 3.0));
    sB = Math.max(0, sB * Math.pow(2, tB * 3.0));

    // Base stock saturation around linear luminance (chroma-preserving, zero hard clip)
    const sat = profile.saturation * (1 + push * 0.04);
    if (Math.abs(sat - 1.0) > 1e-3) {
      const Ys = Math.max(1e-6, 0.2126 * sR + 0.7152 * sG + 0.0722 * sB);
      let dr = (sR - Ys) * sat;
      let dg = (sG - Ys) * sat;
      let db = (sB - Ys) * sat;
      // Only guard negative lobe (preserve HDR highlights > 1.0!)
      let scale = 1.0;
      for (const d of [dr, dg, db]) {
        if (Ys + d < 0 && d < -1e-6) {
          scale = Math.min(scale, Math.max(0, (Ys * 0.98) / -d));
        }
      }
      sR = Math.max(0, Ys + dr * scale);
      sG = Math.max(0, Ys + dg * scale);
      sB = Math.max(0, Ys + db * scale);
    }
  }

  return {
    totalDensity,
    netDensity: [netC, netM, netY],
    transmittance,
    scannedLinearRgb: [sR, sG, sB],
  };
}

/**
 * Evaluates physical double-inversion Film Print emulation in linear light,
 * returning projected Display-Linear Rec.709 RGB in [0..1] (asymptotic, zero hard clipping!).
 *
 * Physics:
 *   1. Negative optical density relative to middle gray: d_neg = NOMINAL_NEG_GAMMA * log10(E_in / 0.18)
 *   2. Negative transmittance: T_neg = 10^(-d_neg)
 *   3. Optical printer exposure onto positive print stock:
 *        E_print = T_neg * 2^(-(exposureEv + printerLight / 24))
 *      (Follows Resolve Printer Lights convention: +printerLightR increases projected Red!)
 *   4. Positive print emulsion H&D curve -> print density D_print in (dMin, dMax)
 *   5. Print DIR matrix in density space + Beer-Lambert projector transmittance T_proj = 10^(-D_print)
 */
export function evaluateFilmPrintSceneLinear(
  rLin: number,
  gLin: number,
  bLin: number,
  printProfile: GsPrintProfileV2,
  options: FilmPrintEvalOptions
): [number, number, number] {
  const expEv = clamp(options.exposureEv, -1.5, 1.5);
  // 12 printer points = 0.5 EV (24 pts = 1.0 EV)
  const evR = expEv + clamp(options.printerLightR, -12, 12) / 24;
  const evG = expEv + clamp(options.printerLightG, -12, 12) / 24;
  const evB = expEv + clamp(options.printerLightB, -12, 12) / 24;
  const contrastDelta = clamp(options.contrast, -0.4, 0.5);
  const densityScale = clamp(0.4 + options.density * 1.2, 0.2, 1.8);

  // Step 1-3: Double-inversion log10 exposure onto the positive print emulsion
  // Higher scene light -> higher negative density -> LOWER log10(E_print) -> LOWER print density -> BRIGHTER projection!
  const logEPrintR = -NOMINAL_NEG_GAMMA * (Math.log10(Math.max(1e-6, rLin)) - LOG10_MID_GRAY) - evR * LOG10_2 * NOMINAL_NEG_GAMMA;
  const logEPrintG = -NOMINAL_NEG_GAMMA * (Math.log10(Math.max(1e-6, gLin)) - LOG10_MID_GRAY) - evG * LOG10_2 * NOMINAL_NEG_GAMMA;
  const logEPrintB = -NOMINAL_NEG_GAMMA * (Math.log10(Math.max(1e-6, bLin)) - LOG10_MID_GRAY) - evB * LOG10_2 * NOMINAL_NEG_GAMMA;

  // Step 4: Positive print emulsion H&D density per channel
  // We anchor D_mid of the print curve to dMin + 0.745 so middle gray (logEPrint=0) projects to ~0.18 display linear!
  const evalPrintCh = (logEP: number, curve: HDChannelCurve): number => {
    const dMin = curve.dMin;
    const dMax = curve.dMax;
    const dAnchor = clamp(dMin + 0.7447, dMin + 0.25, dMax - 0.35);
    const upperSpan = dMax - dAnchor;
    const lowerSpan = dAnchor - dMin;
    const effGamma = Math.max(0.3, curve.gamma * (1 + contrastDelta * 0.7));
    const u = logEP + curve.logEOffset;
    if (u >= 0) {
      return dAnchor + upperSpan * Math.tanh((effGamma / upperSpan) * u);
    }
    return dAnchor + lowerSpan * Math.tanh((effGamma / lowerSpan) * u);
  };

  let dPrintC = evalPrintCh(logEPrintR, printProfile.hdCurves.r);
  let dPrintM = evalPrintCh(logEPrintG, printProfile.hdCurves.g);
  let dPrintY = evalPrintCh(logEPrintB, printProfile.hdCurves.b);

  // Step 5: Print dye DIR coupling in net print density space
  const netC = dPrintC - printProfile.hdCurves.r.dMin;
  const netM = dPrintM - printProfile.hdCurves.g.dMin;
  const netY = dPrintY - printProfile.hdCurves.b.dMin;
  const [cDir, mDir, yDir] = applyDirCouplerMatrix(netC, netM, netY, printProfile.dirMatrix, 1.0);
  dPrintC = printProfile.hdCurves.r.dMin + Math.max(0, cDir);
  dPrintM = printProfile.hdCurves.g.dMin + Math.max(0, mDir);
  dPrintY = printProfile.hdCurves.b.dMin + Math.max(0, yDir);

  // Step 6: Beer-Lambert projector transmittance normalized to paper/screen white (10^-dMin)
  const projNorm = (d: number, curve: HDChannelCurve): number => {
    const t = densityToTransmittance(d);
    const tWhite = densityToTransmittance(curve.dMin);
    const tBlack = densityToTransmittance(curve.dMax);
    const norm = (t - tBlack) / Math.max(1e-6, tWhite - tBlack);
    return clamp01(printProfile.blackFloor + norm * (printProfile.whiteClip - printProfile.blackFloor));
  };

  let pr = projNorm(dPrintC, printProfile.hdCurves.r);
  let pg = projNorm(dPrintM, printProfile.hdCurves.g);
  let pb = projNorm(dPrintY, printProfile.hdCurves.b);

  // Subtractive print dye density
  [pr, pg, pb] = applySubtractiveDyeDensityLinear(
    pr,
    pg,
    pb,
    printProfile.subtractiveDensity * densityScale
  );

  // Print split-tone (shadow / highlight dye bias) in linear light
  const Ylin = Math.max(0, 0.2126 * pr + 0.7152 * pg + 0.0722 * pb);
  const yDispApprox = Math.pow(clamp01(Ylin), 1 / 2.4);
  const wSh = Math.pow(1 - yDispApprox, 2.2) * Math.min(1, yDispApprox * 8);
  const wHi = Math.pow(yDispApprox, 2.2) * Math.min(1, (1 - yDispApprox) * 5);

  // Encode to Display Rec.709 2.4 for split-tone and soft gamut-safe saturation
  let dr = Math.pow(clamp01(pr), 1 / 2.4);
  let dg = Math.pow(clamp01(pg), 1 / 2.4);
  let db = Math.pow(clamp01(pb), 1 / 2.4);

  dr = clamp01(dr + printProfile.shadowSplitRgb[0] * wSh + printProfile.highlightSplitRgb[0] * wHi);
  dg = clamp01(dg + printProfile.shadowSplitRgb[1] * wSh + printProfile.highlightSplitRgb[1] * wHi);
  db = clamp01(db + printProfile.shadowSplitRgb[2] * wSh + printProfile.highlightSplitRgb[2] * wHi);

  const sat = printProfile.saturation * (1 + clamp(options.saturation, -0.5, 0.5) * 0.6);
  [dr, dg, db] = applySoftSatDisplay(dr, dg, db, sat);

  // Return display linear [0..1]
  return [Math.pow(dr, 2.4), Math.pow(dg, 2.4), Math.pow(db, 2.4)];
}

/**
 * Converts Display Rec.709 Gamma 2.4 [0..1] to extended Scene-Linear light so physical H&D
 * curves preserve highlight headroom (~+3.5 EV) even when called inside a Display Rec.709 3D LUT slot.
 */
export function displayRec709ToExtendedLinear(v: number): number {
  const c = clamp01(v);
  const baseLin = Math.pow(c, 2.4);
  // Smooth inverse roll-off above 0.72 linear (~87% display IRE) expanding toward +3.5 EV headroom
  if (baseLin <= 0.72) return baseLin;
  const excess = (baseLin - 0.72) / 0.28; // [0..1]
  const expanded = 0.72 + 0.28 * excess / (1 - 0.88 * excess);
  return expanded;
}

/**
 * Converts Scene-Linear light [0..inf) back to Display Rec.709 Gamma 2.4 [0..1]
 * with exact inverse shoulder matching displayRec709ToExtendedLinear (round-trip identity!).
 */
export function extendedLinearToDisplayRec709(lin: number): number {
  const x = Math.max(0, lin);
  let dispLin: number;
  if (x <= 0.72) {
    dispLin = x;
  } else {
    const d = x - 0.72;
    // Exact algebraic inverse of: expanded = 0.72 + 0.28*e / (1 - 0.88*e)
    const e = d / (0.28 + 0.88 * d);
    dispLin = 0.72 + 0.28 * e;
  }
  return Math.pow(clamp01(dispLin), 1 / 2.4);
}

/**
 * Display-referred Rec.709 [0..1] wrapper for the physical Film Negative engine.
 * Used when evaluating inside the 13-node PowerGrade Display Rec.709 slot.
 */
export function evaluateNegativeDisplay709(
  r: number,
  g: number,
  b: number,
  profile: GsFilmProfileV2,
  options: FilmNegativeEvalOptions
): [number, number, number] {
  const rLin = displayRec709ToExtendedLinear(r);
  const gLin = displayRec709ToExtendedLinear(g);
  const bLin = displayRec709ToExtendedLinear(b);
  const res = evaluateNegativeEmulsionSceneLinear(rLin, gLin, bLin, profile, options);
  return [
    extendedLinearToDisplayRec709(res.scannedLinearRgb[0]),
    extendedLinearToDisplayRec709(res.scannedLinearRgb[1]),
    extendedLinearToDisplayRec709(res.scannedLinearRgb[2]),
  ];
}

/**
 * Display-referred Rec.709 [0..1] wrapper for the physical Film Print engine.
 */
export function evaluatePrintDisplay709(
  r: number,
  g: number,
  b: number,
  printProfile: GsPrintProfileV2,
  options: FilmPrintEvalOptions
): [number, number, number] {
  const rLin = displayRec709ToExtendedLinear(r);
  const gLin = displayRec709ToExtendedLinear(g);
  const bLin = displayRec709ToExtendedLinear(b);
  const [pr, pg, pb] = evaluateFilmPrintSceneLinear(rLin, gLin, bLin, printProfile, options);
  const outR = Math.pow(clamp01(pr), 1 / 2.4);
  const outG = Math.pow(clamp01(pg), 1 / 2.4);
  const outB = Math.pow(clamp01(pb), 1 / 2.4);
  const mix = clamp01(options.mix ?? 1);
  return [
    clamp01(r + (outR - r) * mix),
    clamp01(g + (outG - g) * mix),
    clamp01(b + (outB - b) * mix),
  ];
}
