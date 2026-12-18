/**
 * INTENZA Color — Scientific Color Metrics Engine (CIE L*a*b* D65 + ISO/CIE CIEDE2000)
 *
 * Implements exact Sharma, Wu & Dalal (2005) CIEDE2000 (ΔE00) and strictly separates:
 *   1. Chromatic Difference (objective ΔE00: mean, p50, p95, max, % < 2.0 JND, % > 5.0)
 *   2. Tonal Similarity (pure CIE L* luminance & contrast alignment, 0-100)
 *   3. Visual Similarity (composite perceptual grading likeness, 0-100)
 *   4. Regional 3x3 Spatial Error Grid & ΔE00 Error Distribution
 *
 * Explicitly reports `measurementBasis` ('pixel-paired' vs 'distribution-zones') so
 * unrelated shots are never misrepresented as pixel-aligned ΔE00 measurements.
 */

export type CieLab = [number, number, number];

export interface RegionalErrorCell {
  row: number; // 0..2
  col: number; // 0..2
  label: string;
  meanDeltaE2000: number;
  deltaL: number;
}

export interface DeltaEHistogramBucket {
  label: string;
  min: number;
  max: number;
  pct: number;
}

export interface SkinToneMetrics {
  detected: boolean;
  sampleCount: number;
  coveragePct: number;
  meanDeltaE2000: number | null;
  deltaL: number;
  /** Negative = green shift on skin, positive = magenta/red shift on skin */
  deltaA: number;
  /** Negative = cool/blue shift on skin, positive = warm/yellow shift on skin */
  deltaB: number;
  castDirection: 'neutral' | 'green' | 'magenta' | 'yellow' | 'cool';
  castWarning: string | null;
}

export interface ScientificColorMetrics {
  standard: 'CIEDE2000 (CIE 142-2001 / ISO 11664-6)';
  workingSpace: 'sRGB / Rec.709 D65';
  measurementBasis: 'pixel-paired' | 'distribution-zones';
  sampleCount: number;

  /** 1. Objective Chromatic Difference (ΔE00) — never inflated or manipulated */
  chromaticDifference: {
    meanDeltaE2000: number;
    medianDeltaE2000: number;
    p95DeltaE2000: number;
    maxDeltaE2000: number;
    /** % of measured samples below broadcast JND threshold (ΔE00 < 2.0) */
    pctBelowJnd2: number;
    /** % of measured samples with clearly visible deviation (ΔE00 > 5.0) */
    pctAboveNoticeable5: number;
    /** Pure chromaticity component (a*, b* only at equal L*) */
    meanChromaDeltaE2000: number;
    /** Signed global CIE Lab mean shift (Final − Reference) for closed-loop refinement */
    meanDeltaL?: number;
    meanDeltaA?: number;
    meanDeltaB?: number;
  };

  /** Dedicated Human Skin-Tone Line CIEDE2000 & Green/Magenta drift check */
  skinMetrics?: SkinToneMetrics;

  /** 2. Pure Tonal Similarity (L* luminance, black/white anchor, contrast range — 0..100) */
  tonalSimilarity: {
    score: number;
    meanDeltaL: number;
    contrastDeltaL: number;
    blackPointDeltaL: number;
    whitePointDeltaL: number;
  };

  /** 3. Composite Visual Similarity (grading look likeness — 0..100, distinct from ΔE00) */
  visualSimilarity: {
    score: number;
    structuralCorrelation: number;
    note: string;
  };

  /** 3x3 spatial region breakdown */
  regionalGrid3x3: RegionalErrorCell[];

  /** Objective ΔE00 distribution histogram */
  errorHistogram: DeltaEHistogramBucket[];
}

const CIE_EPS = 216 / 24389; // 0.008856451679035631
const CIE_KAPPA = 24389 / 27; // 903.2962962962963
const D65_XN = 0.95047;
const D65_YN = 1.0;
const D65_ZN = 1.08883;

export function srgbByteToLinear(c8: number): number {
  const v = Math.max(0, Math.min(255, c8)) / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function srgbUnitToLinear(v: number): number {
  const c = v < 0 ? 0 : v > 1 ? 1 : v;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Exact IEC 61966-2-1 sRGB [0..255] -> CIE L*a*b* (D65 2° standard observer) */
export function srgb8ToCieLab(r8: number, g8: number, b8: number): CieLab {
  const rl = srgbByteToLinear(r8);
  const gl = srgbByteToLinear(g8);
  const bl = srgbByteToLinear(b8);

  const xr = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / D65_XN;
  const yr = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / D65_YN;
  const zr = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / D65_ZN;

  const fx = xr > CIE_EPS ? Math.cbrt(xr) : (CIE_KAPPA * xr + 16) / 116;
  const fy = yr > CIE_EPS ? Math.cbrt(yr) : (CIE_KAPPA * yr + 16) / 116;
  const fz = zr > CIE_EPS ? Math.cbrt(zr) : (CIE_KAPPA * zr + 16) / 116;

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * Exact CIEDE2000 (ΔE00) color-difference formula following Sharma, Wu & Dalal (2005),
 * "The CIEDE2000 Color-Difference Formula: Implementation Notes, Supplementary Test Data,
 * and Mathematical Observations", Color Research & Application 30(1):21-30.
 */
export function deltaE2000(
  lab1: CieLab,
  lab2: CieLab,
  kL = 1,
  kC = 1,
  kH = 1
): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;

  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const Cbar = 0.5 * (C1 + C2);
  const Cbar7 = Math.pow(Cbar, 7);
  const pow25_7 = 6103515625; // 25^7
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + pow25_7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.sqrt(a1p * a1p + b1 * b1);
  const C2p = Math.sqrt(a2p * a2p + b2 * b2);

  const RAD2DEG = 180 / Math.PI;
  const DEG2RAD = Math.PI / 180;

  const h1p =
    b1 === 0 && a1p === 0
      ? 0
      : (Math.atan2(b1, a1p) * RAD2DEG + 360) % 360;
  const h2p =
    b2 === 0 && a2p === 0
      ? 0
      : (Math.atan2(b2, a2p) * RAD2DEG + 360) % 360;

  const dLp = L2 - L1;
  const dCp = C2p - C1p;

  let dhp = 0;
  if (C1p * C2p !== 0) {
    const diff = h2p - h1p;
    if (Math.abs(diff) <= 180) dhp = diff;
    else if (diff > 180) dhp = diff - 360;
    else dhp = diff + 360;
  }

  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * 0.5) * DEG2RAD);

  const Lbarp = 0.5 * (L1 + L2);
  const Cbarp = 0.5 * (C1p + C2p);

  let hbarp = 0;
  if (C1p * C2p === 0) {
    hbarp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    hbarp = 0.5 * (h1p + h2p);
  } else if (h1p + h2p < 360) {
    hbarp = 0.5 * (h1p + h2p + 360);
  } else {
    hbarp = 0.5 * (h1p + h2p - 360);
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * DEG2RAD) +
    0.24 * Math.cos((2 * hbarp) * DEG2RAD) +
    0.32 * Math.cos((3 * hbarp + 6) * DEG2RAD) -
    0.20 * Math.cos((4 * hbarp - 63) * DEG2RAD);

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + pow25_7));

  const LbarpMinus50Sq = (Lbarp - 50) * (Lbarp - 50);
  const SL = 1 + (0.015 * LbarpMinus50Sq) / Math.sqrt(20 + LbarpMinus50Sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * DEG2RAD) * RC;

  const termL = dLp / (kL * SL);
  const termC = dCp / (kC * SC);
  const termH = dHp / (kH * SH);

  return Math.sqrt(termL * termL + termC * termC + termH * termH + RT * termC * termH);
}

const REGION_LABELS = [
  'Sup. Izq', 'Sup. Centro', 'Sup. Der',
  'Med. Izq', 'Centro', 'Med. Der',
  'Inf. Izq', 'Inf. Centro', 'Inf. Der',
];

function percentileSorted(sorted: Float32Array, p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

export function isHumanSkinLab(lab: CieLab): boolean {
  const [L, a, b] = lab;
  if (L < 22 || L > 85) return false;
  if (a < 4.0 || a > 30.0) return false;
  if (b < 6.0 || b > 36.0) return false;
  const chroma = Math.hypot(a, b);
  if (chroma < 8.0 || chroma > 42.0) return false;
  const hueDeg = Math.atan2(b, a) * (180 / Math.PI);
  return hueDeg >= 22 && hueDeg <= 74;
}

/**
 * Computes objective CIEDE2000 metrics on two aligned RGBA buffers (same dimensions).
 * Works cleanly both in browser (ImageData) and Node.js test environments.
 */
export function computeScientificMetricsFromBuffers(params: {
  refRgba: Uint8ClampedArray | Uint8Array;
  finRgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  isSameShot: boolean;
  structuralCorrelation: number;
  visualSimilarityScore: number;
  tonalSummary: {
    score: number;
    meanDeltaL: number;
    contrastDeltaL: number;
    blackPointDeltaL: number;
    whitePointDeltaL: number;
  };
}): ScientificColorMetrics {
  const { refRgba, finRgba, width, height, isSameShot, structuralCorrelation, visualSimilarityScore, tonalSummary } = params;
  const n = Math.min(Math.floor(refRgba.length / 4), Math.floor(finRgba.length / 4), width * height);
  const des = new Float32Array(n);
  let sumDe = 0;
  let sumChromaDe = 0;
  let sumDl = 0;
  let sumDa = 0;
  let sumDb = 0;
  let below2 = 0;
  let above5 = 0;

  // Dedicated skin-tone accumulators
  let skinCount = 0;
  let skinDeSum = 0;
  let skinDlSum = 0;
  let skinDaSum = 0;
  let skinDbSum = 0;

  // 3x3 regional accumulators
  const regDeSum = new Float64Array(9);
  const regDlSum = new Float64Array(9);
  const regCount = new Int32Array(9);

  // 6 objective ΔE00 buckets
  const bCounts = [0, 0, 0, 0, 0, 0];

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const labR = srgb8ToCieLab(refRgba[o], refRgba[o + 1], refRgba[o + 2]);
    const labF = srgb8ToCieLab(finRgba[o], finRgba[o + 1], finRgba[o + 2]);
    const de = deltaE2000(labR, labF);
    const chromaDe = deltaE2000([50, labR[1], labR[2]], [50, labF[1], labF[2]]);
    const dL = labF[0] - labR[0];
    const dA = labF[1] - labR[1];
    const dB = labF[2] - labR[2];
    des[i] = de;
    sumDe += de;
    sumChromaDe += chromaDe;
    sumDl += dL;
    sumDa += dA;
    sumDb += dB;
    if (de < 2.0) below2++;
    if (de > 5.0) above5++;

    if (isHumanSkinLab(labR)) {
      skinCount++;
      skinDeSum += de;
      skinDlSum += dL;
      skinDaSum += dA;
      skinDbSum += dB;
    }

    if (de < 1.0) bCounts[0]++;
    else if (de < 2.0) bCounts[1]++;
    else if (de < 3.5) bCounts[2]++;
    else if (de < 5.0) bCounts[3]++;
    else if (de < 10.0) bCounts[4]++;
    else bCounts[5]++;

    const x = i % width;
    const y = (i - x) / width;
    const col = Math.min(2, Math.floor((x * 3) / Math.max(1, width)));
    const row = Math.min(2, Math.floor((y * 3) / Math.max(1, height)));
    const cell = row * 3 + col;
    regDeSum[cell] += de;
    regDlSum[cell] += dL;
    regCount[cell]++;
  }

  const sorted = Float32Array.from(des).sort();
  const invN = n > 0 ? 1 / n : 0;

  const skinDetected = skinCount >= Math.max(8, Math.floor(n * 0.005));
  const skinMetrics: SkinToneMetrics = (() => {
    if (!skinDetected) {
      return {
        detected: false,
        sampleCount: skinCount,
        coveragePct: +(skinCount * invN * 100).toFixed(1),
        meanDeltaE2000: null,
        deltaL: 0,
        deltaA: 0,
        deltaB: 0,
        castDirection: 'neutral',
        castWarning: null,
      };
    }
    const meanDe = +(skinDeSum / skinCount).toFixed(2);
    const dL = +(skinDlSum / skinCount).toFixed(2);
    const dA = +(skinDaSum / skinCount).toFixed(2);
    const dB = +(skinDbSum / skinCount).toFixed(2);

    let castDirection: SkinToneMetrics['castDirection'] = 'neutral';
    let castWarning: string | null = null;
    if (dA <= -2.2) {
      castDirection = 'green';
      castWarning = `Sesgo verde en piel (Δa* ${dA.toFixed(1)}): añade tinte magenta o sube Protección de Piel.`;
    } else if (dA >= 2.2) {
      castDirection = 'magenta';
      castWarning = `Sesgo magenta/rojo en piel (Δa* +${dA.toFixed(1)}): compensa tinte hacia verde suave.`;
    } else if (dB >= 3.2) {
      castDirection = 'yellow';
      castWarning = `Piel demasiado amarilla/cálida (Δb* +${dB.toFixed(1)}): enfría ligeramente medios.`;
    } else if (dB <= -3.2) {
      castDirection = 'cool';
      castWarning = `Piel fría/cian (Δb* ${dB.toFixed(1)}): calienta ligeramente temperatura en piel.`;
    } else if (meanDe >= 4.0) {
      castWarning = `Desviación de piel perceptible (Skin ΔE₂₀₀₀ = ${meanDe.toFixed(2)}).`;
    }

    return {
      detected: true,
      sampleCount: skinCount,
      coveragePct: +(skinCount * invN * 100).toFixed(1),
      meanDeltaE2000: meanDe,
      deltaL: dL,
      deltaA: dA,
      deltaB: dB,
      castDirection,
      castWarning,
    };
  })();

  const regionalGrid3x3: RegionalErrorCell[] = [];
  for (let idx = 0; idx < 9; idx++) {
    const cnt = Math.max(1, regCount[idx]);
    regionalGrid3x3.push({
      row: Math.floor(idx / 3),
      col: idx % 3,
      label: REGION_LABELS[idx],
      meanDeltaE2000: +(regDeSum[idx] / cnt).toFixed(2),
      deltaL: +(regDlSum[idx] / cnt).toFixed(2),
    });
  }

  const bucketDefs: Array<[string, number, number]> = [
    ['< 1.0 (Imperceptible)', 0, 1],
    ['1.0 – 2.0 (Broadcast JND)', 1, 2],
    ['2.0 – 3.5 (Sutil)', 2, 3.5],
    ['3.5 – 5.0 (Moderado)', 3.5, 5],
    ['5.0 – 10.0 (Visible)', 5, 10],
    ['> 10.0 (Alto)', 10, 100],
  ];

  const errorHistogram: DeltaEHistogramBucket[] = bucketDefs.map(([label, min, max], idx) => ({
    label,
    min,
    max,
    pct: +(bCounts[idx] * invN * 100).toFixed(1),
  }));

  return {
    standard: 'CIEDE2000 (CIE 142-2001 / ISO 11664-6)',
    workingSpace: 'sRGB / Rec.709 D65',
    measurementBasis: isSameShot ? 'pixel-paired' : 'distribution-zones',
    sampleCount: n,
    chromaticDifference: {
      meanDeltaE2000: +(sumDe * invN).toFixed(2),
      medianDeltaE2000: +percentileSorted(sorted, 0.5).toFixed(2),
      p95DeltaE2000: +percentileSorted(sorted, 0.95).toFixed(2),
      maxDeltaE2000: +(sorted.length > 0 ? sorted[sorted.length - 1] : 0).toFixed(2),
      pctBelowJnd2: +(below2 * invN * 100).toFixed(1),
      pctAboveNoticeable5: +(above5 * invN * 100).toFixed(1),
      meanChromaDeltaE2000: +(sumChromaDe * invN).toFixed(2),
      meanDeltaL: +(sumDl * invN).toFixed(2),
      meanDeltaA: +(sumDa * invN).toFixed(2),
      meanDeltaB: +(sumDb * invN).toFixed(2),
    },
    skinMetrics,
    tonalSimilarity: tonalSummary,
    visualSimilarity: {
      score: visualSimilarityScore,
      structuralCorrelation: Math.round(structuralCorrelation * 100),
      note: isSameShot
        ? 'Escena alineada: ΔE2000 medido píxel a píxel sobre el mismo encuadre.'
        : 'Escenas distintas: ΔE2000 refleja diferencia espacial directa; usa Similitud Tonal y ADN del Look para evaluar transferencia entre planos.',
    },
    regionalGrid3x3,
    errorHistogram,
  };
}

/** Same skin-tone classifier as the Skin ΔE2000 metric, for 8-bit sRGB pixels. */
export function isHumanSkinRgb8(r8: number, g8: number, b8: number): boolean {
  return isHumanSkinLab(srgb8ToCieLab(r8, g8, b8));
}
