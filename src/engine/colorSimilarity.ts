import { LoadedStill, NormalizedROI } from '../types';
import {
  ScientificColorMetrics,
  computeScientificMetricsFromBuffers,
  deltaE2000,
  srgb8ToCieLab,
} from './colorMetrics';

export interface ZoneColorMatch {
  label: string;
  similarity: number; // 0-100
  refHex: string;
  finalHex: string;
  deltaE: number;
  lumaDiff: number; // final - ref in L*
  tintNote: string; // neutral-axis cast difference
}

export interface HueVectorMatch {
  id: string;
  label: string;
  swatchHex: string;
  shared: boolean; // whether both shots contain enough pixels in this hue
  similarity: number; // 0-100
  hueShiftDeg: number; // final - ref hue shift in degrees
  satDiffPct: number; // final - ref chroma %
}

export interface LookProfile {
  blackPoint: number; // P2 L* (0-100)
  whitePoint: number; // P98 L* (0-100)
  splitToneLabel: string;
  contrastStyle: string;
  saturationStyle: string;
}

export interface ColorSimilarityReport {
  overall: number; // 0-100 (smart weighted grading match)
  gradingDnaScore: number; // 0-100 (content-invariant look/LUT match)
  verdict: string;

  // Automatic scene relation detection
  comparisonContext: 'same-shot' | 'different-shots';
  structuralSimilarity: number; // 0-100

  // Sub-scores
  exposureScore: number;
  contrastScore: number;
  colorBalanceScore: number;
  saturationScore: number;
  histogramScore: number;
  toneCurveScore: number; // black point / mid / white point roll-off match
  splitToneScore: number; // neutral-axis shadow/highlight tint match
  skinToneMatch: {
    detected: boolean;
    similarity: number;
    note: string;
    refHex: string;
    finalHex: string;
  };

  // Actionable deltas (Final - Reference)
  exposureDeltaL: number;
  contrastDelta: number;
  blackPointDelta: number;
  whitePointDelta: number;
  saturationDeltaPct: number;
  tempDeltaB: number;
  tintDeltaA: number;
  meanDeltaE: number;

  // Look DNA fingerprints
  refLook: LookProfile;
  finalLook: LookProfile;

  // 3-way Lift / Gamma / Gain zones (neutral-weighted for smart cast detection)
  zones: {
    shadows: ZoneColorMatch;
    midtones: ZoneColorMatch;
    highlights: ZoneColorMatch;
  };

  // 6-vector Hue match (only weighting hues shared by both shots!)
  hueVectors: HueVectorMatch[];

  // Normalized 48-bin luma histograms for overlay graph
  refLumaHist: number[];
  finalLumaHist: number[];

  // Smart colorist recipe (DaVinci Resolve terminology)
  suggestions: string[];

  // Objective ISO/CIE CIEDE2000 metrics strictly separated into Chromatic, Tonal, and Visual
  scientificMetrics?: ScientificColorMetrics;
}

interface ZoneStats {
  L: number;
  a: number;
  b: number;
  r: number;
  g: number;
  bl: number;
  // Low-chroma neutral-axis tint reveals the true color grade cast without wardrobe/sky bias
  neutralA: number;
  neutralB: number;
  neutralCount: number;
}

interface HueBucketStats {
  count: number;
  sumSin: number;
  sumCos: number;
  sumC: number;
  sumL: number;
}

export interface ImageStats {
  meanL: number;
  stdL: number;
  p2L: number;
  p5L: number;
  p50L: number;
  p95L: number;
  p98L: number;
  meanA: number;
  meanB: number;
  neutralA: number;
  neutralB: number;
  meanC: number;
  p90C: number;
  clippedWhitePct: number;
  crushedBlackPct: number;
  lumaGrid: Float32Array; // 32x32 structural luma grid
  alignedRgba: Uint8ClampedArray; // 72x45 aligned RGBA buffer for exact CIEDE2000 & 3x3 regional grid
  lumaHist: number[]; // 48 bins
  aHist: number[]; // 32 bins
  bHist: number[]; // 32 bins
  zones: {
    shadows: ZoneStats;
    midtones: ZoneStats;
    highlights: ZoneStats;
  };
  hueBuckets: HueBucketStats[]; // 6 vectors
  skin: {
    count: number;
    L: number;
    a: number;
    b: number;
    r: number;
    g: number;
    bl: number;
  };
  pixelCount: number;
}

const HUE_DEFINITIONS = [
  { id: 'red', label: 'Rojos / Piel', centerDeg: 28, halfWidth: 32, swatchHex: '#d95b4b' },
  { id: 'yellow', label: 'Ámbar / Amarillo', centerDeg: 82, halfWidth: 28, swatchHex: '#dfb14b' },
  { id: 'green', label: 'Verdes', centerDeg: 142, halfWidth: 34, swatchHex: '#5ca965' },
  { id: 'cyan', label: 'Cian / Teal', centerDeg: 205, halfWidth: 30, swatchHex: '#42a5b5' },
  { id: 'blue', label: 'Azules', centerDeg: 266, halfWidth: 32, swatchHex: '#4e77d6' },
  { id: 'magenta', label: 'Magentas', centerDeg: 328, halfWidth: 32, swatchHex: '#b85ca8' },
];

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  return srgb8ToCieLab(r, g, b);
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function angularDiffDeg(aDeg: number, bDeg: number): number {
  let d = ((aDeg - bDeg + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

const imageStatsCache = new WeakMap<LoadedStill, ImageStats>();

function extractImageStats(still: LoadedStill, roi?: NormalizedROI | null): ImageStats {
  if (!roi) {
    const cached = imageStatsCache.get(still);
    if (cached) return cached;
  }

  const sx = roi ? Math.max(0, Math.floor(roi.x * still.width)) : 0;
  const sy = roi ? Math.max(0, Math.floor(roi.y * still.height)) : 0;
  const sw = roi ? Math.max(8, Math.min(still.width - sx, Math.ceil(roi.w * still.width))) : still.width;
  const sh = roi ? Math.max(8, Math.min(still.height - sy, Math.ceil(roi.h * still.height))) : still.height;

  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(1, sw, sh));
  const w = Math.max(16, Math.round(sw * scale));
  const h = Math.max(16, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(still.source, sx, sy, sw, sh, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 0;
  canvas.height = 0;

  // 32x32 structural grid for same-shot vs different-shot detection + 72x45 aligned grid for CIEDE2000
  const gCanvas = document.createElement('canvas');
  gCanvas.width = 32;
  gCanvas.height = 32;
  const gCtx = gCanvas.getContext('2d', { willReadFrequently: true })!;
  gCtx.drawImage(still.source, sx, sy, sw, sh, 0, 0, 32, 32);
  const gData = gCtx.getImageData(0, 0, 32, 32).data;
  const lumaGrid = new Float32Array(32 * 32);
  for (let i = 0; i < 1024; i++) {
    const idx = i * 4;
    lumaGrid[i] = 0.2126 * gData[idx] + 0.7152 * gData[idx + 1] + 0.0722 * gData[idx + 2];
  }

  gCanvas.width = 72;
  gCanvas.height = 45;
  gCtx.imageSmoothingEnabled = true;
  gCtx.drawImage(still.source, sx, sy, sw, sh, 0, 0, 72, 45);
  const alignedRgba = new Uint8ClampedArray(gCtx.getImageData(0, 0, 72, 45).data);
  gCanvas.width = 0;
  gCanvas.height = 0;

  const pixelCount = w * h;
  const lVals = new Float32Array(pixelCount);
  const cVals = new Float32Array(pixelCount);

  const lumaBins = 48;
  const abBins = 32;
  const lumaHist = new Array<number>(lumaBins).fill(0);
  const aHist = new Array<number>(abBins).fill(0);
  const bHist = new Array<number>(abBins).fill(0);

  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  let sumC = 0;
  let sumNeutralA = 0;
  let sumNeutralB = 0;
  let neutralCount = 0;
  let clippedWhiteCount = 0;
  let crushedBlackCount = 0;

  const makeAcc = () => ({
    L: 0,
    a: 0,
    b: 0,
    r: 0,
    g: 0,
    bl: 0,
    n: 0,
    nA: 0,
    nB: 0,
    nCount: 0,
  });

  const zoneAcc = {
    shadows: makeAcc(),
    midtones: makeAcc(),
    highlights: makeAcc(),
  };

  const hueBuckets: HueBucketStats[] = HUE_DEFINITIONS.map(() => ({
    count: 0,
    sumSin: 0,
    sumCos: 0,
    sumC: 0,
    sumL: 0,
  }));

  const skinAcc = { count: 0, L: 0, a: 0, b: 0, r: 0, g: 0, bl: 0 };

  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const bl = data[idx + 2];

    const [L, a, bVal] = rgbToLab(r, g, bl);
    const C = Math.hypot(a, bVal);

    if ((r >= 246 && g >= 246 && bl >= 246) || L >= 96.2) clippedWhiteCount++;
    if (r <= 4 && g <= 4 && bl <= 4) crushedBlackCount++;

    lVals[i] = L;
    cVals[i] = C;
    sumL += L;
    sumA += a;
    sumB += bVal;
    sumC += C;

    // Neutral-axis pixels (low saturation) reveal the true grading tint/cast
    const isNeutral = C < 22 && L > 4 && L < 97;
    if (isNeutral) {
      sumNeutralA += a;
      sumNeutralB += bVal;
      neutralCount++;
    }

    const lBin = Math.max(0, Math.min(lumaBins - 1, Math.floor((L / 100) * lumaBins)));
    lumaHist[lBin]++;

    const aBin = Math.max(0, Math.min(abBins - 1, Math.floor(((a + 80) / 160) * abBins)));
    const bBin = Math.max(0, Math.min(abBins - 1, Math.floor(((bVal + 80) / 160) * abBins)));
    aHist[aBin]++;
    bHist[bBin]++;

    const z =
      L < 33.3
        ? zoneAcc.shadows
        : L < 66.6
          ? zoneAcc.midtones
          : zoneAcc.highlights;
    z.L += L;
    z.a += a;
    z.b += bVal;
    z.r += r;
    z.g += g;
    z.bl += bl;
    z.n++;
    if (isNeutral) {
      z.nA += a;
      z.nB += bVal;
      z.nCount++;
    }

    // Hue vectors (only meaningful chromatic pixels C >= 10)
    if (C >= 10 && L >= 8 && L <= 95) {
      let hueDeg = (Math.atan2(bVal, a) * 180) / Math.PI;
      if (hueDeg < 0) hueDeg += 360;

      for (let hIdx = 0; hIdx < HUE_DEFINITIONS.length; hIdx++) {
        const def = HUE_DEFINITIONS[hIdx];
        if (Math.abs(angularDiffDeg(hueDeg, def.centerDeg)) <= def.halfWidth) {
          const rad = (hueDeg * Math.PI) / 180;
          const hb = hueBuckets[hIdx];
          hb.count++;
          hb.sumSin += Math.sin(rad);
          hb.sumCos += Math.cos(rad);
          hb.sumC += C;
          hb.sumL += L;
          break;
        }
      }

      // Skin-tone region in CIE Lab (covers wide range of human skin tones & grades)
      if (L >= 24 && L <= 82 && a >= 5 && a <= 30 && bVal >= 7 && bVal <= 36 && C >= 11 && C <= 44) {
        skinAcc.count++;
        skinAcc.L += L;
        skinAcc.a += a;
        skinAcc.b += bVal;
        skinAcc.r += r;
        skinAcc.g += g;
        skinAcc.bl += bl;
      }
    }
  }

  const meanL = sumL / pixelCount;
  const meanA = sumA / pixelCount;
  const meanB = sumB / pixelCount;
  const meanC = sumC / pixelCount;
  const neutralA = neutralCount > 25 ? sumNeutralA / neutralCount : meanA;
  const neutralB = neutralCount > 25 ? sumNeutralB / neutralCount : meanB;

  let varL = 0;
  for (let i = 0; i < pixelCount; i++) {
    const d = lVals[i] - meanL;
    varL += d * d;
  }
  const stdL = Math.sqrt(varL / pixelCount);

  const sortedL = Array.from(lVals).sort((a, b) => a - b);
  const sortedC = Array.from(cVals).sort((a, b) => a - b);
  const p2L = sortedL[Math.floor(pixelCount * 0.02)] ?? 0;
  const p5L = sortedL[Math.floor(pixelCount * 0.05)] ?? 0;
  const p50L = sortedL[Math.floor(pixelCount * 0.5)] ?? 50;
  const p95L = sortedL[Math.floor(pixelCount * 0.95)] ?? 100;
  const p98L = sortedL[Math.floor(pixelCount * 0.98)] ?? 100;
  const p90C = sortedC[Math.floor(pixelCount * 0.9)] ?? 0;

  for (let i = 0; i < lumaBins; i++) lumaHist[i] /= pixelCount;
  for (let i = 0; i < abBins; i++) {
    aHist[i] /= pixelCount;
    bHist[i] /= pixelCount;
  }

  const finalizeZone = (z: ReturnType<typeof makeAcc>, fallbackL: number): ZoneStats => {
    if (z.n === 0) {
      const gray = Math.round((fallbackL / 100) * 255);
      return {
        L: fallbackL,
        a: meanA,
        b: meanB,
        r: gray,
        g: gray,
        bl: gray,
        neutralA,
        neutralB,
        neutralCount: 0,
      };
    }
    const aAvg = z.a / z.n;
    const bAvg = z.b / z.n;
    return {
      L: z.L / z.n,
      a: aAvg,
      b: bAvg,
      r: z.r / z.n,
      g: z.g / z.n,
      bl: z.bl / z.n,
      neutralA: z.nCount >= 12 ? z.nA / z.nCount : aAvg,
      neutralB: z.nCount >= 12 ? z.nB / z.nCount : bAvg,
      neutralCount: z.nCount,
    };
  };

  const result: ImageStats = {
    meanL,
    stdL,
    p2L,
    p5L,
    p50L,
    p95L,
    p98L,
    meanA,
    meanB,
    neutralA,
    neutralB,
    meanC,
    p90C,
    clippedWhitePct: clippedWhiteCount / Math.max(1, pixelCount),
    crushedBlackPct: crushedBlackCount / Math.max(1, pixelCount),
    lumaGrid,
    alignedRgba,
    lumaHist,
    aHist,
    bHist,
    zones: {
      shadows: finalizeZone(zoneAcc.shadows, 16),
      midtones: finalizeZone(zoneAcc.midtones, 50),
      highlights: finalizeZone(zoneAcc.highlights, 84),
    },
    hueBuckets,
    skin:
      skinAcc.count > 0
        ? {
            count: skinAcc.count,
            L: skinAcc.L / skinAcc.count,
            a: skinAcc.a / skinAcc.count,
            b: skinAcc.b / skinAcc.count,
            r: skinAcc.r / skinAcc.count,
            g: skinAcc.g / skinAcc.count,
            bl: skinAcc.bl / skinAcc.count,
          }
        : { count: 0, L: 55, a: 14, b: 16, r: 170, g: 130, bl: 110 },
    pixelCount,
  };
  if (!roi) {
    imageStatsCache.set(still, result);
  }
  return result;
}

function computeGridCorrelation(g1: Float32Array, g2: Float32Array): number {
  const n = g1.length;
  let m1 = 0;
  let m2 = 0;
  for (let i = 0; i < n; i++) {
    m1 += g1[i];
    m2 += g2[i];
  }
  m1 /= n;
  m2 /= n;

  let cov = 0;
  let v1 = 0;
  let v2 = 0;
  for (let i = 0; i < n; i++) {
    const d1 = g1[i] - m1;
    const d2 = g2[i] - m2;
    cov += d1 * d2;
    v1 += d1 * d1;
    v2 += d2 * d2;
  }
  if (v1 < 1e-4 || v2 < 1e-4) return 0;
  return Math.max(0, Math.min(1, cov / Math.sqrt(v1 * v2)));
}

function wassersteinDistance1D(h1: number[], h2: number[]): number {
  let cdf1 = 0;
  let cdf2 = 0;
  let dist = 0;
  for (let i = 0; i < h1.length; i++) {
    cdf1 += h1[i];
    cdf2 += h2[i];
    dist += Math.abs(cdf1 - cdf2);
  }
  return dist / h1.length;
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

function describeTint(a: number, b: number): string {
  const mag = Math.hypot(a, b);
  if (mag < 2.2) return 'Neutro';
  if (Math.abs(b) >= Math.abs(a)) {
    return b > 0 ? 'Cálido' : 'Frío / Teal';
  }
  return a > 0 ? 'Magenta' : 'Verde';
}

function describeLookProfile(stats: ImageStats): LookProfile {
  const shTint = describeTint(stats.zones.shadows.neutralA, stats.zones.shadows.neutralB);
  const hiTint = describeTint(stats.zones.highlights.neutralA, stats.zones.highlights.neutralB);

  let splitToneLabel = 'Balance neutro';
  if (shTint !== 'Neutro' && hiTint !== 'Neutro' && shTint !== hiTint) {
    splitToneLabel = `Split: ${shTint} en sombras / ${hiTint} en altas`;
  } else if (shTint !== 'Neutro') {
    splitToneLabel = `Dominante ${shTint.toLowerCase()} en sombras`;
  } else if (hiTint !== 'Neutro') {
    splitToneLabel = `Dominante ${hiTint.toLowerCase()} en altas`;
  }

  const range = stats.p95L - stats.p5L;
  let contrastStyle = 'Contraste medio';
  if (stats.p2L >= 12 && range < 58) contrastStyle = 'Log / Plano (negros levantados)';
  else if (stats.p2L >= 10) contrastStyle = 'Fílmico matte (negros suaves)';
  else if (range >= 78) contrastStyle = 'Alto contraste (punchy)';
  else if (range < 52) contrastStyle = 'Bajo contraste / suave';

  let saturationStyle = 'Saturación natural';
  if (stats.meanC < 10) saturationStyle = 'Desaturado / Log';
  else if (stats.meanC < 16) saturationStyle = 'Saturación contenida';
  else if (stats.meanC > 30) saturationStyle = 'Saturación alta / vívida';

  return {
    blackPoint: +stats.p2L.toFixed(1),
    whitePoint: +stats.p98L.toFixed(1),
    splitToneLabel,
    contrastStyle,
    saturationStyle,
  };
}

function buildZoneMatch(
  label: string,
  refZ: ZoneStats,
  finZ: ZoneStats,
  useNeutralAxis: boolean
): ZoneColorMatch {
  const ra = useNeutralAxis ? refZ.neutralA : refZ.a;
  const rb = useNeutralAxis ? refZ.neutralB : refZ.b;
  const fa = useNeutralAxis ? finZ.neutralA : finZ.a;
  const fb = useNeutralAxis ? finZ.neutralB : finZ.b;

  const deltaE = deltaE2000([refZ.L, ra, rb], [finZ.L, fa, fb]);
  const similarity = clampPct(100 * Math.exp(-deltaE / 24));

  const dB = fb - rb;
  const dA = fa - ra;
  let tintNote = 'Tinte igualado';
  if (Math.abs(dB) >= 3 && Math.abs(dB) >= Math.abs(dA)) {
    tintNote = dB > 0 ? 'Más cálido' : 'Más frío';
  } else if (Math.abs(dA) >= 3) {
    tintNote = dA > 0 ? 'Más magenta' : 'Más verde';
  }

  return {
    label,
    similarity,
    refHex: rgbToHex(refZ.r, refZ.g, refZ.bl),
    finalHex: rgbToHex(finZ.r, finZ.g, finZ.bl),
    deltaE: +deltaE.toFixed(1),
    lumaDiff: +(finZ.L - refZ.L).toFixed(1),
    tintNote,
  };
}

/** Pre-computes (and caches) a still's colour stats so heavy batch work can be sliced across ticks. */
export function warmImageStats(still: LoadedStill): void {
  extractImageStats(still);
}

/** Cached colour stats of a whole still (DOM canvas readback: main thread only). */
export function getImageStats(still: LoadedStill): ImageStats {
  return extractImageStats(still);
}

export function computeColorSimilarity(
  refStill: LoadedStill,
  finalStill: LoadedStill,
  roi?: NormalizedROI | null
): ColorSimilarityReport {
  return computeColorSimilarityFromStats(extractImageStats(refStill, roi), extractImageStats(finalStill, roi));
}

/** Pure maths over pre-extracted stats (no DOM): safe to run inside a Web Worker. */
export function computeColorSimilarityFromStats(refStats: ImageStats, finStats: ImageStats): ColorSimilarityReport {

  // 0. Automatic scene-context detection: Same Shot vs Different Shots
  const corr = computeGridCorrelation(refStats.lumaGrid, finStats.lumaGrid);
  const structuralSimilarity = clampPct(corr * 100);
  const comparisonContext: 'same-shot' | 'different-shots' =
    corr >= 0.68 ? 'same-shot' : 'different-shots';
  const isDifferentShots = comparisonContext === 'different-shots';

  // 1. Exposure similarity (on different shots, don't force a shaded forest to overexpose like a bright portrait!)
  const exposureDeltaL = +(finStats.meanL - refStats.meanL).toFixed(1);
  const exposureScore = clampPct(
    100 * Math.exp(-Math.abs(exposureDeltaL) / (isDifferentShots ? 48 : 24))
  );

  // 2. Contrast & Tone Curve (Black point P2, Mid P50, White point P98, Dynamic Range)
  const refRange = refStats.p95L - refStats.p5L;
  const finRange = finStats.p95L - finStats.p5L;
  const contrastDelta = +(finRange - refRange).toFixed(1);
  const blackPointDelta = +(finStats.p2L - refStats.p2L).toFixed(1);
  // Cap target white point at 94 L* on different shots so a blown-out reference sky never rewards highlight clipping!
  const targetWhiteL = isDifferentShots ? Math.min(94, refStats.p98L) : refStats.p98L;
  const whitePointDelta = +(finStats.p98L - targetWhiteL).toFixed(1);
  const stdDiff = Math.abs(finStats.stdL - refStats.stdL);

  const contrastScore = clampPct(
    100 * Math.exp(-(Math.abs(contrastDelta) * 0.65 + stdDiff * 1.35) / 28)
  );
  const toneCurveDist =
    Math.abs(blackPointDelta) * 1.35 +
    Math.abs(whitePointDelta) * (isDifferentShots ? 0.55 : 0.95) +
    Math.abs(finStats.p50L - refStats.p50L) * (isDifferentShots ? 0.16 : 0.45);
  const toneCurveScore = clampPct(100 * Math.exp(-toneCurveDist / 26));

  // 3. Smart Neutral-Axis Balance & Split-Toning (ignores scene wardrobe/sky when shots differ!)
  const refBalA = isDifferentShots ? refStats.neutralA : refStats.meanA;
  const refBalB = isDifferentShots ? refStats.neutralB : refStats.meanB;
  const finBalA = isDifferentShots ? finStats.neutralA : finStats.meanA;
  const finBalB = isDifferentShots ? finStats.neutralB : finStats.meanB;

  const tintDeltaA = +(finBalA - refBalA).toFixed(1);
  const tempDeltaB = +(finBalB - refBalB).toFixed(1);
  const centroidDeltaE2000 = +deltaE2000(
    [refStats.meanL, refBalA, refBalB],
    [finStats.meanL, finBalA, finBalB]
  ).toFixed(2);

  const abDist = Math.hypot(tintDeltaA, tempDeltaB);
  const abHistEmd =
    (wassersteinDistance1D(refStats.aHist, finStats.aHist) +
      wassersteinDistance1D(refStats.bHist, finStats.bHist)) *
    0.5;
  const colorBalanceScore = clampPct(
    100 *
      Math.exp(
        -(abDist / (isDifferentShots ? 18 : 20) + abHistEmd * (isDifferentShots ? 2.6 : 4.2))
      )
  );

  // Split-toning match (Shadow neutral cast vs Highlight neutral cast)
  const shCastDiff = Math.hypot(
    finStats.zones.shadows.neutralA - refStats.zones.shadows.neutralA,
    finStats.zones.shadows.neutralB - refStats.zones.shadows.neutralB
  );
  const hiCastDiff = Math.hypot(
    finStats.zones.highlights.neutralA - refStats.zones.highlights.neutralA,
    finStats.zones.highlights.neutralB - refStats.zones.highlights.neutralB
  );
  const splitToneScore = clampPct(100 * Math.exp(-((shCastDiff + hiCastDiff) * 0.5) / 17));

  // 4. Saturation similarity
  const cDiff = Math.abs(finStats.meanC - refStats.meanC);
  const p90CDiff = Math.abs(finStats.p90C - refStats.p90C);
  const saturationScore = clampPct(100 * Math.exp(-(cDiff * 0.65 + p90CDiff * 0.35) / 22));
  const saturationDeltaPct = Math.round(
    ((finStats.meanC - refStats.meanC) / Math.max(8, refStats.meanC)) * 100
  );

  // 5. Histogram distribution
  const lumaEmd = wassersteinDistance1D(refStats.lumaHist, finStats.lumaHist);
  const histogramScore = clampPct(100 * Math.exp(-(lumaEmd * 5.0 + abHistEmd * 3.5)));

  // 6. 3-Way Lift / Gamma / Gain zones
  const shadows = buildZoneMatch(
    'Sombras (Lift)',
    refStats.zones.shadows,
    finStats.zones.shadows,
    isDifferentShots
  );
  const midtones = buildZoneMatch(
    'Medios (Gamma)',
    refStats.zones.midtones,
    finStats.zones.midtones,
    isDifferentShots
  );
  const highlights = buildZoneMatch(
    'Altas luces (Gain)',
    refStats.zones.highlights,
    finStats.zones.highlights,
    isDifferentShots
  );
  const zonesAvg = (shadows.similarity + midtones.similarity + highlights.similarity) / 3;

  // 7. 6-Vector Shared Hue Matching (ignores hues absent in one of the shots!)
  const minHueRatio = 0.006; // at least 0.6% of pixels in both shots
  const hueVectors: HueVectorMatch[] = HUE_DEFINITIONS.map((def, i) => {
    const rb = refStats.hueBuckets[i];
    const fb = finStats.hueBuckets[i];
    const shared =
      rb.count >= refStats.pixelCount * minHueRatio &&
      fb.count >= finStats.pixelCount * minHueRatio;

    if (!shared) {
      return {
        id: def.id,
        label: def.label,
        swatchHex: def.swatchHex,
        shared: false,
        similarity: 0,
        hueShiftDeg: 0,
        satDiffPct: 0,
      };
    }

    const refAngle = (Math.atan2(rb.sumSin / rb.count, rb.sumCos / rb.count) * 180) / Math.PI;
    const finAngle = (Math.atan2(fb.sumSin / fb.count, fb.sumCos / fb.count) * 180) / Math.PI;
    const hueShiftDeg = Math.round(angularDiffDeg(finAngle, refAngle));

    const refC = rb.sumC / rb.count;
    const finC = fb.sumC / fb.count;
    const satDiffPct = Math.round(((finC - refC) / Math.max(8, refC)) * 100);

    const huePenalty = Math.abs(hueShiftDeg) / 24;
    const satPenalty = Math.abs(finC - refC) / 22;
    const similarity = clampPct(100 * Math.exp(-(huePenalty * 0.65 + satPenalty * 0.45)));

    return {
      id: def.id,
      label: def.label,
      swatchHex: def.swatchHex,
      shared: true,
      similarity,
      hueShiftDeg,
      satDiffPct,
    };
  });

  const sharedHues = hueVectors.filter((h) => h.shared);
  const sharedHueAvg =
    sharedHues.length > 0
      ? sharedHues.reduce((acc, h) => acc + h.similarity, 0) / sharedHues.length
      : colorBalanceScore;

  // 8. Skin-Tone Match Detector
  const minSkinPixels = 0.008;
  const skinDetected =
    refStats.skin.count >= refStats.pixelCount * minSkinPixels &&
    finStats.skin.count >= finStats.pixelCount * minSkinPixels;

  let skinSimilarity = 0;
  let skinNote = 'No se detectaron suficientes tonos de piel en ambas tomas.';
  if (skinDetected) {
    const skinDE = Math.hypot(
      (finStats.skin.L - refStats.skin.L) * 0.5,
      finStats.skin.a - refStats.skin.a,
      finStats.skin.b - refStats.skin.b
    );
    skinSimilarity = clampPct(100 * Math.exp(-skinDE / 18));
    const da = finStats.skin.a - refStats.skin.a;
    const db = finStats.skin.b - refStats.skin.b;
    if (skinDE < 3.5) skinNote = 'Tonos de piel muy bien igualados.';
    else if (da > 3) skinNote = 'Piel más rojiza/magenta en Final.';
    else if (da < -3) skinNote = 'Piel más verdosa/apagada en Final.';
    else if (db > 3) skinNote = 'Piel más amarillenta/cálida en Final.';
    else if (db < -3) skinNote = 'Piel más pálida/fría en Final.';
    else skinNote = 'Diferencia ligera en luminancia de piel.';
  }

  // 9. Content-Invariant Grading DNA score & Overall Smart Score
  const gradingDnaScore = clampPct(
    splitToneScore * 0.30 +
      toneCurveScore * 0.25 +
      sharedHueAvg * 0.25 +
      saturationScore * 0.20
  );

  // Smart adaptive weighting:
  // - For DIFFERENT SHOTS: emphasize Grading DNA (split-toning, black/white points, shared hue vectors, neutral balance)
  // - For SAME SHOT: balance exact luminance, contrast, histogram, 3-way, and color shifts
  // - Highlight Clipping Integrity Guard: a blown-out / burned image NEVER gets an inflated 88% score!
  const allowedClipWhite = isDifferentShots
    ? 0.065
    : Math.max(0.065, refStats.clippedWhitePct + 0.045);
  const excessClipWhite = Math.max(0, finStats.clippedWhitePct - allowedClipWhite);
  const clipIntegrityPenalty = Math.min(28, Math.round(excessClipWhite * 155));

  const rawOverall = isDifferentShots
    ? clampPct(
        gradingDnaScore * 0.46 +
          colorBalanceScore * 0.22 +
          zonesAvg * 0.14 +
          contrastScore * 0.12 +
          exposureScore * 0.06
      )
    : clampPct(
        colorBalanceScore * 0.24 +
          zonesAvg * 0.18 +
          toneCurveScore * 0.16 +
          contrastScore * 0.14 +
          exposureScore * 0.14 +
          saturationScore * 0.14
      );
  const overall = clampPct(rawOverall - clipIntegrityPenalty);

  let verdict = 'Look muy diferente';
  if (overall >= 90) verdict = 'Match excelente';
  else if (overall >= 80) verdict = 'Grading muy parecido';
  else if (overall >= 66) verdict = 'Parecido moderado';
  else if (overall >= 48) verdict = 'Diferencia notable';
  if (excessClipWhite >= 0.05) {
    verdict = 'Altas luces quemadas';
  }

  const refLook = describeLookProfile(refStats);
  const finalLook = describeLookProfile(finStats);

  // 10. Smart Colorist Recipe (DaVinci Resolve actionable guidance)
  const suggestions: string[] = [];

  if (excessClipWhite >= 0.03) {
    suggestions.push(
      `Altas luces quemadas (${Math.round(finStats.clippedWhitePct * 100)}%): baja Exposición / Rueda High HDR o activa Highlight Roll-Off.`
    );
  }

  if (Math.abs(blackPointDelta) >= 4.5) {
    suggestions.push(
      blackPointDelta > 0
        ? `Lift (Punto negro): baja las sombras (~${Math.abs(blackPointDelta)} L*) porque Final tiene negros más levantados que la referencia.`
        : `Lift (Punto negro): levanta ligeramente el punto negro (+${Math.abs(blackPointDelta)} L*) para igualar el acabado matte de la referencia.`
    );
  }

  if (Math.abs(exposureDeltaL) >= 5) {
    suggestions.push(
      exposureDeltaL > 0
        ? `Gamma / Offset: la toma Final está más brillante (+${exposureDeltaL} L*); baja exposición general.`
        : `Gamma / Offset: la toma Final está más oscura (${exposureDeltaL} L*); sube exposición general.`
    );
  }

  if (shCastDiff >= 4.5) {
    const dB = finStats.zones.shadows.neutralB - refStats.zones.shadows.neutralB;
    const dA = finStats.zones.shadows.neutralA - refStats.zones.shadows.neutralA;
    if (Math.abs(dB) >= Math.abs(dA)) {
      suggestions.push(
        dB > 0
          ? `Rueda Lift: enfría las sombras hacia azul/teal para igualar el split-toning de la referencia.`
          : `Rueda Lift: calienta ligeramente las sombras para quitar el exceso frío/teal.`
      );
    } else {
      suggestions.push(
        dA > 0
          ? `Rueda Lift: compensa las sombras hacia verde (exceso magenta en negros).`
          : `Rueda Lift: compensa las sombras hacia magenta (exceso verde en negros).`
      );
    }
  }

  if (hiCastDiff >= 4.5) {
    const dB = finStats.zones.highlights.neutralB - refStats.zones.highlights.neutralB;
    if (Math.abs(dB) >= 3) {
      suggestions.push(
        dB > 0
          ? `Rueda Gain: enfría ligeramente las altas luces para igualar la temperatura de la referencia.`
          : `Rueda Gain: añade calidez en altas luces para igualar el tono de la referencia.`
      );
    }
  }

  if (Math.abs(saturationDeltaPct) >= 16) {
    suggestions.push(
      saturationDeltaPct > 0
        ? `Saturación: reduce ~${Math.min(60, saturationDeltaPct)}% la intensidad cromática en Final.`
        : `Saturación: incrementa ~${Math.min(60, Math.abs(saturationDeltaPct))}% la saturación o Color Boost.`
    );
  }

  if (skinDetected && skinSimilarity < 76) {
    suggestions.push(`Tonos de piel (${skinSimilarity}%): ${skinNote}`);
  }

  if (suggestions.length === 0) {
    suggestions.push(
      'El ADN del color grading (punto negro/blanco, split-toning, balance y saturación) está muy bien igualado entre ambas tomas.'
    );
  }

  const tonalCompositeScore = clampPct(
    toneCurveScore * 0.45 + contrastScore * 0.35 + exposureScore * 0.20
  );
  const scientificMetrics = computeScientificMetricsFromBuffers({
    refRgba: refStats.alignedRgba,
    finRgba: finStats.alignedRgba,
    width: 72,
    height: 45,
    isSameShot: !isDifferentShots,
    structuralCorrelation: corr,
    visualSimilarityScore: overall,
    tonalSummary: {
      score: tonalCompositeScore,
      meanDeltaL: exposureDeltaL,
      contrastDeltaL: contrastDelta,
      blackPointDeltaL: blackPointDelta,
      whitePointDeltaL: whitePointDelta,
    },
  });
  const meanDeltaE = isDifferentShots
    ? centroidDeltaE2000
    : scientificMetrics.chromaticDifference.meanDeltaE2000;

  return {
    overall,
    gradingDnaScore,
    verdict,
    comparisonContext,
    structuralSimilarity,
    exposureScore,
    contrastScore,
    colorBalanceScore,
    saturationScore,
    histogramScore,
    toneCurveScore,
    splitToneScore,
    skinToneMatch: {
      detected: skinDetected,
      similarity: skinSimilarity,
      note: skinNote,
      refHex: rgbToHex(refStats.skin.r, refStats.skin.g, refStats.skin.bl),
      finalHex: rgbToHex(finStats.skin.r, finStats.skin.g, finStats.skin.bl),
    },
    exposureDeltaL,
    contrastDelta,
    blackPointDelta,
    whitePointDelta,
    saturationDeltaPct,
    tempDeltaB,
    tintDeltaA,
    meanDeltaE,
    refLook,
    finalLook,
    zones: { shadows, midtones, highlights },
    hueVectors,
    refLumaHist: refStats.lumaHist,
    finalLumaHist: finStats.lumaHist,
    suggestions: suggestions.slice(0, 5),
    scientificMetrics,
  };
}
