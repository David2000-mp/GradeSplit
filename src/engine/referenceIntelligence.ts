/**
 * INTENZA Color — Reference Intelligence Engine (Commercial Pillar A)
 *
 * Performs deterministic, reproducible forensic analysis of any reference still:
 *  - RGB channel stats & clipping telemetry
 *  - 64-bin RGB & CIE L* Luminance histograms
 *  - Dynamic range, contrast ratio, tonal key (Low-Key / Mid-Key / High-Key)
 *  - Estimated Correlated Color Temperature (Kelvin via McCamy CIE xy) & Green/Magenta tint (a*)
 *  - Shadow / Midtone / Highlight neutral-axis chromatic casts
 *  - Saturation distribution
 *  - Deterministic perceptual 6-color Palette Extraction (CIE Lab k-means++ with fixed seed)
 *  - Reference-to-Reference comparison & reproducible JSON export
 */
import { LoadedStill, NormalizedROI } from '../types';
import { CieLab, deltaE2000, srgb8ToCieLab, srgbByteToLinear } from './colorMetrics';

export interface PaletteSwatch {
  hex: string;
  rgb: [number, number, number];
  lab: CieLab;
  coveragePct: number;
  role: 'Sombra' | 'Medio' | 'Luz' | 'Acento';
}

export interface ChannelStats {
  mean: number;
  std: number;
  p2: number;
  p98: number;
  clippedHighPct: number;
  clippedLowPct: number;
}

export interface ZoneCastSummary {
  meanL: number;
  meanA: number;
  meanB: number;
  hex: string;
  castLabel: string;
}

export interface ReferenceIntelligenceProfile {
  schema: 'intenza-reference-intelligence-v1';
  analyzedAt: string;
  name: string;
  dimensions: { width: number; height: number };
  format: string;
  iccProfileLabel: string;
  iccGamutWarning?: string | null;
  rgb: { r: ChannelStats; g: ChannelStats; b: ChannelStats };
  histograms: {
    luma64: number[];
    r64: number[];
    g64: number[];
    b64: number[];
  };
  tonal: {
    meanL: number;
    stdL: number;
    p2L: number;
    p50L: number;
    p98L: number;
    dynamicRangeL: number;
    contrastLabel: 'Bajo contraste' | 'Contraste equilibrado' | 'Alto contraste';
    keyLabel: 'Clave baja (Oscuro)' | 'Clave media' | 'Clave alta (Luminoso)';
  };
  temperature: {
    estimatedKelvin: number;
    tintShiftA: number;
    warmthLabel: string;
  };
  saturation: {
    meanChroma: number;
    p90Chroma: number;
    neutralPct: number;
    vividPct: number;
    styleLabel: 'Monocromo / Muy contenido' | 'Natural / Fílmico' | 'Saturado / Vibrante';
  };
  zones: {
    shadows: ZoneCastSummary;
    midtones: ZoneCastSummary;
    highlights: ZoneCastSummary;
  };
  palette: PaletteSwatch[];
}

export interface ReferenceComparisonSummary {
  refAName: string;
  refBName: string;
  kelvinDelta: number;
  contrastDeltaL: number;
  exposureDeltaL: number;
  saturationDeltaPct: number;
  paletteMeanDeltaE2000: number;
  compatibilityScore: number; // 0..100
  notes: string[];
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function describeCast(a: number, b: number): string {
  if (Math.hypot(a, b) < 2.2) return 'Neutro';
  const parts: string[] = [];
  if (b > 2.2) parts.push('Cálido / Ámbar');
  else if (b < -2.2) parts.push('Frío / Azul-Cian');
  if (a > 2.5) parts.push('Magenta');
  else if (a < -2.5) parts.push('Verde / Teal');
  return parts.join(' · ') || 'Neutro';
}

/** McCamy's approximation for CCT from CIE 1931 (x, y) chromaticity coordinates */
function estimateKelvinFromLinearRgb(rLin: number, gLin: number, bLin: number): number {
  const X = rLin * 0.4124564 + gLin * 0.3575761 + bLin * 0.1804375;
  const Y = rLin * 0.2126729 + gLin * 0.7151522 + bLin * 0.0721750;
  const Z = rLin * 0.0193339 + gLin * 0.1191920 + bLin * 0.9503041;
  const sum = X + Y + Z;
  if (sum < 1e-6) return 6500;
  const x = X / sum;
  const y = Y / sum;
  const n = (x - 0.3320) / (0.1858 - y);
  const cct = 449 * n * n * n + 3525 * n * n + 6823.3 * n + 5520.33;
  return Math.round(Math.max(2200, Math.min(12000, Number.isFinite(cct) ? cct : 6500)));
}

function computeChannelStats(vals: Uint8Array): ChannelStats {
  const n = vals.length;
  if (n === 0) return { mean: 0, std: 0, p2: 0, p98: 0, clippedHighPct: 0, clippedLowPct: 0 };
  const hist = new Int32Array(256);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = vals[i];
    hist[v]++;
    sum += v;
  }
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = vals[i] - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / n);
  const findPct = (p: number) => {
    const target = p * n;
    let acc = 0;
    for (let b = 0; b < 256; b++) {
      acc += hist[b];
      if (acc >= target) return b;
    }
    return 255;
  };
  return {
    mean: +mean.toFixed(1),
    std: +std.toFixed(1),
    p2: findPct(0.02),
    p98: findPct(0.98),
    clippedHighPct: +(((hist[254] + hist[255]) / n) * 100).toFixed(2),
    clippedLowPct: +(((hist[0] + hist[1]) / n) * 100).toFixed(2),
  };
}

/** Deterministic 6-color CIE Lab k-means++ palette extraction (reproducible across runs!) */
export function extractPerceptualPalette(
  rgba: Uint8ClampedArray | Uint8Array,
  k = 6
): PaletteSwatch[] {
  const totalPx = Math.floor(rgba.length / 4);
  if (totalPx === 0) return [];
  const step = Math.max(1, Math.floor(totalPx / 1600));
  const samples: Array<{ rgb: [number, number, number]; lab: CieLab }> = [];
  for (let i = 0; i < totalPx; i += step) {
    const o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    samples.push({ rgb: [r, g, b], lab: srgb8ToCieLab(r, g, b) });
  }
  const n = samples.length;
  const K = Math.min(k, n);
  if (K <= 0) return [];

  // Deterministic k-means++ seeding: start with median-L sample, then pick farthest Lab point iteratively
  const centers: CieLab[] = [];
  centers.push([...samples[Math.floor(n / 2)].lab] as CieLab);
  while (centers.length < K) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < n; i++) {
      const s = samples[i].lab;
      let minD = Infinity;
      for (let c = 0; c < centers.length; c++) {
        const dL = s[0] - centers[c][0];
        const da = s[1] - centers[c][1];
        const db = s[2] - centers[c][2];
        const d2 = dL * dL + da * da + db * db;
        if (d2 < minD) minD = d2;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestIdx = i;
      }
    }
    centers.push([...samples[bestIdx].lab] as CieLab);
  }

  const assign = new Int32Array(n);
  for (let iter = 0; iter < 8; iter++) {
    const sumL = new Float64Array(K);
    const sumA = new Float64Array(K);
    const sumB = new Float64Array(K);
    const cnt = new Int32Array(K);
    for (let i = 0; i < n; i++) {
      const s = samples[i].lab;
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < K; c++) {
        const dL = s[0] - centers[c][0];
        const da = s[1] - centers[c][1];
        const db = s[2] - centers[c][2];
        const d2 = dL * dL + da * da + db * db;
        if (d2 < bestD) {
          bestD = d2;
          bestC = c;
        }
      }
      assign[i] = bestC;
      sumL[bestC] += s[0];
      sumA[bestC] += s[1];
      sumB[bestC] += s[2];
      cnt[bestC]++;
    }
    for (let c = 0; c < K; c++) {
      if (cnt[c] > 0) {
        centers[c] = [sumL[c] / cnt[c], sumA[c] / cnt[c], sumB[c] / cnt[c]];
      }
    }
  }

  const sumR = new Float64Array(K);
  const sumG = new Float64Array(K);
  const sumBl = new Float64Array(K);
  const counts = new Int32Array(K);
  for (let i = 0; i < n; i++) {
    const c = assign[i];
    sumR[c] += samples[i].rgb[0];
    sumG[c] += samples[i].rgb[1];
    sumBl[c] += samples[i].rgb[2];
    counts[c]++;
  }

  const swatches: PaletteSwatch[] = [];
  for (let c = 0; c < K; c++) {
    if (counts[c] === 0) continue;
    const r = Math.round(sumR[c] / counts[c]);
    const g = Math.round(sumG[c] / counts[c]);
    const b = Math.round(sumBl[c] / counts[c]);
    const lab = srgb8ToCieLab(r, g, b);
    const chroma = Math.hypot(lab[1], lab[2]);
    const role: PaletteSwatch['role'] =
      chroma >= 38 && counts[c] / n < 0.25
        ? 'Acento'
        : lab[0] < 32
          ? 'Sombra'
          : lab[0] > 70
            ? 'Luz'
            : 'Medio';
    swatches.push({
      hex: rgbToHex(r, g, b),
      rgb: [r, g, b],
      lab: [+lab[0].toFixed(1), +lab[1].toFixed(1), +lab[2].toFixed(1)],
      coveragePct: +((counts[c] / n) * 100).toFixed(1),
      role,
    });
  }

  return swatches.sort((a, b) => b.coveragePct - a.coveragePct);
}

/** Pure buffer analyzer — works identically in Electron browser and Node.js test runner */
export function analyzeReferenceBuffer(params: {
  rgba: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  name: string;
  format?: string;
  iccProfileLabel?: string;
  iccGamutWarning?: string | null;
}): ReferenceIntelligenceProfile {
  const {
    rgba,
    width,
    height,
    name,
    format = 'IMG',
    iccProfileLabel = 'sRGB IEC61966-2.1 (Rec.709 D65)',
    iccGamutWarning = null,
  } = params;
  const n = Math.min(width * height, Math.floor(rgba.length / 4));
  const rArr = new Uint8Array(n);
  const gArr = new Uint8Array(n);
  const bArr = new Uint8Array(n);
  const lVals = new Float32Array(n);
  const cVals = new Float32Array(n);

  const luma64 = new Array<number>(64).fill(0);
  const r64 = new Array<number>(64).fill(0);
  const g64 = new Array<number>(64).fill(0);
  const b64 = new Array<number>(64).fill(0);

  let sumL = 0;
  let sumC = 0;
  let neutralCnt = 0;
  let vividCnt = 0;
  let sumLinR = 0, sumLinG = 0, sumLinB = 0;
  let sumTintA = 0;

  const mkZ = () => ({ L: 0, a: 0, b: 0, r: 0, g: 0, bl: 0, n: 0 });
  const zSh = mkZ(), zMid = mkZ(), zHi = mkZ();

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    rArr[i] = r; gArr[i] = g; bArr[i] = b;
    r64[r >> 2]++; g64[g >> 2]++; b64[b >> 2]++;

    const [L, a, lb] = srgb8ToCieLab(r, g, b);
    lVals[i] = L;
    const C = Math.hypot(a, lb);
    cVals[i] = C;
    sumL += L;
    sumC += C;
    if (C < 12) neutralCnt++;
    if (C > 42) vividCnt++;
    luma64[Math.max(0, Math.min(63, Math.floor((L / 100) * 63.99)))]++;

    // Weight near-neutral pixels stronger for white-balance CCT estimation
    const wbW = C < 18 ? 3.0 : 0.4;
    sumLinR += srgbByteToLinear(r) * wbW;
    sumLinG += srgbByteToLinear(g) * wbW;
    sumLinB += srgbByteToLinear(b) * wbW;
    sumTintA += a * (C < 18 ? 1 : 0.15);

    const z = L < 33 ? zSh : L > 67 ? zHi : zMid;
    z.L += L; z.a += a; z.b += lb; z.r += r; z.g += g; z.bl += b; z.n++;
  }

  const invN = n > 0 ? 1 / n : 1;
  const meanL = sumL * invN;
  let sqL = 0;
  for (let i = 0; i < n; i++) {
    const d = lVals[i] - meanL;
    sqL += d * d;
  }
  const stdL = Math.sqrt(sqL * invN);

  const lSorted = Float32Array.from(lVals).sort();
  const cSorted = Float32Array.from(cVals).sort();
  const pct = (arr: Float32Array, p: number) => arr[Math.max(0, Math.min(arr.length - 1, Math.floor(p * (arr.length - 1))))] ?? 0;
  const p2L = pct(lSorted, 0.02);
  const p50L = pct(lSorted, 0.5);
  const p98L = pct(lSorted, 0.98);
  const dynRange = p98L - p2L;

  const meanC = sumC * invN;
  const p90C = pct(cSorted, 0.9);
  const estKelvin = estimateKelvinFromLinearRgb(sumLinR, sumLinG, sumLinB);
  const tintShiftA = +(sumTintA * invN).toFixed(1);

  const finZone = (z: ReturnType<typeof mkZ>): ZoneCastSummary => {
    const cnt = Math.max(1, z.n);
    const ma = z.a / cnt;
    const mb = z.b / cnt;
    return {
      meanL: +(z.L / cnt).toFixed(1),
      meanA: +ma.toFixed(1),
      meanB: +mb.toFixed(1),
      hex: rgbToHex(z.r / cnt, z.g / cnt, z.bl / cnt),
      castLabel: describeCast(ma, mb),
    };
  };

  const normHist = (arr: number[]) => {
    const maxV = Math.max(1, ...arr);
    return arr.map((v) => +(v / maxV).toFixed(4));
  };

  return {
    schema: 'intenza-reference-intelligence-v1',
    analyzedAt: new Date().toISOString(),
    name,
    dimensions: { width, height },
    format,
    iccProfileLabel,
    iccGamutWarning,
    rgb: {
      r: computeChannelStats(rArr),
      g: computeChannelStats(gArr),
      b: computeChannelStats(bArr),
    },
    histograms: {
      luma64: normHist(luma64),
      r64: normHist(r64),
      g64: normHist(g64),
      b64: normHist(b64),
    },
    tonal: {
      meanL: +meanL.toFixed(1),
      stdL: +stdL.toFixed(1),
      p2L: +p2L.toFixed(1),
      p50L: +p50L.toFixed(1),
      p98L: +p98L.toFixed(1),
      dynamicRangeL: +dynRange.toFixed(1),
      contrastLabel: dynRange > 78 && stdL > 23 ? 'Alto contraste' : dynRange < 54 ? 'Bajo contraste' : 'Contraste equilibrado',
      keyLabel: meanL < 36 ? 'Clave baja (Oscuro)' : meanL > 64 ? 'Clave alta (Luminoso)' : 'Clave media',
    },
    temperature: {
      estimatedKelvin: estKelvin,
      tintShiftA,
      warmthLabel: estKelvin < 5400 ? 'Cálido / Tungsteno-Ámbar' : estKelvin > 7200 ? 'Frío / Sombra-Azul' : 'Equilibrado (Luz día)',
    },
    saturation: {
      meanChroma: +meanC.toFixed(1),
      p90Chroma: +p90C.toFixed(1),
      neutralPct: +((neutralCnt * invN) * 100).toFixed(1),
      vividPct: +((vividCnt * invN) * 100).toFixed(1),
      styleLabel: meanC < 14 ? 'Monocromo / Muy contenido' : meanC > 30 ? 'Saturado / Vibrante' : 'Natural / Fílmico',
    },
    zones: {
      shadows: finZone(zSh),
      midtones: finZone(zMid),
      highlights: finZone(zHi),
    },
    palette: extractPerceptualPalette(rgba, 6),
  };
}

/** Browser helper: extracts downscaled RGBA from a LoadedStill and builds a full ReferenceIntelligenceProfile */
export function analyzeReferenceStill(
  still: LoadedStill,
  roi?: NormalizedROI | null
): ReferenceIntelligenceProfile {
  const sx = roi ? Math.max(0, Math.floor(roi.x * still.width)) : 0;
  const sy = roi ? Math.max(0, Math.floor(roi.y * still.height)) : 0;
  const sw = roi ? Math.max(8, Math.min(still.width - sx, Math.ceil(roi.w * still.width))) : still.width;
  const sh = roi ? Math.max(8, Math.min(still.height - sy, Math.ceil(roi.h * still.height))) : still.height;

  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(1, sw, sh));
  const w = Math.max(16, Math.round(sw * scale));
  const h = Math.max(16, Math.round(sh * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(still.source, sx, sy, sw, sh, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  c.width = 0;
  c.height = 0;

  return analyzeReferenceBuffer({
    rgba,
    width: w,
    height: h,
    name: still.name,
    format: still.format,
    iccProfileLabel: still.isRaw
      ? `${still.rawMeta?.cameraMake || 'RAW'} ${still.rawMeta?.cameraModel || '16-bit'} → sRGB/Rec.709 D65`
      : still.iccProfileLabel || 'Sin perfil embebido (asumido sRGB / Rec.709 D65)',
    iccGamutWarning: still.iccGamutWarning ?? null,
  });
}

/** Compares two Reference Intelligence profiles objectively */
export function compareReferenceProfiles(
  a: ReferenceIntelligenceProfile,
  b: ReferenceIntelligenceProfile
): ReferenceComparisonSummary {
  const kelvinDelta = b.temperature.estimatedKelvin - a.temperature.estimatedKelvin;
  const contrastDeltaL = +(b.tonal.dynamicRangeL - a.tonal.dynamicRangeL).toFixed(1);
  const exposureDeltaL = +(b.tonal.meanL - a.tonal.meanL).toFixed(1);
  const saturationDeltaPct = +(
    ((b.saturation.meanChroma - a.saturation.meanChroma) / Math.max(1, a.saturation.meanChroma)) *
    100
  ).toFixed(1);

  // Best-match palette ΔE2000 distance (Earth-mover approximation across dominant swatches)
  let sumDe = 0;
  let wSum = 0;
  for (const swA of a.palette) {
    let minDe = 999;
    for (const swB of b.palette) {
      const d = deltaE2000(swA.lab, swB.lab);
      if (d < minDe) minDe = d;
    }
    sumDe += minDe * swA.coveragePct;
    wSum += swA.coveragePct;
  }
  const paletteMeanDeltaE2000 = +(wSum > 0 ? sumDe / wSum : 0).toFixed(2);
  const compatibilityScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        100 *
          Math.exp(
            -(Math.abs(contrastDeltaL) / 55 + Math.abs(exposureDeltaL) / 65 + paletteMeanDeltaE2000 / 28)
          )
      )
    )
  );

  const notes: string[] = [];
  if (Math.abs(kelvinDelta) > 500) {
    notes.push(`Diferencia de temperatura estimada: ${kelvinDelta > 0 ? '+' : ''}${kelvinDelta} K.`);
  }
  if (Math.abs(contrastDeltaL) > 10) {
    notes.push(`Rango tonal ${contrastDeltaL > 0 ? 'más contrastado' : 'más suave'} (${contrastDeltaL > 0 ? '+' : ''}${contrastDeltaL} L*).`);
  }
  notes.push(`Distancia cromática promedio entre paletas dominantes: ΔE2000 = ${paletteMeanDeltaE2000}.`);

  return {
    refAName: a.name,
    refBName: b.name,
    kelvinDelta,
    contrastDeltaL,
    exposureDeltaL,
    saturationDeltaPct,
    paletteMeanDeltaE2000,
    compatibilityScore,
    notes,
  };
}
