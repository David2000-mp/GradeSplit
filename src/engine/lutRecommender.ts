import { LoadedStill, LocalLutItem } from '../types';
import { CompiledLut3D } from './lutGenerator';
import {
  renderLutPreviewThumbDataUrl,
  sampleLut3DTetrahedral,
} from './colorSpaceEngine';
import { validateLutForSlot } from './lutInspector';

export interface RecommendedLutResult {
  item: LocalLutItem;
  lut: CompiledLut3D;
  score: number; // 0..99 match %
  recommendedIntensity: number; // 0.65 | 0.85 | 1.0
  thumbUrl: string;
}

interface LabStats {
  meanL: number;
  meanA: number;
  meanB: number;
  stdL: number;
  stdA: number;
  stdB: number;
  meanC: number;
  shA: number;
  shB: number;
  hiA: number;
  hiB: number;
}

function srgbToLin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgb01ToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLin(r);
  const gl = srgbToLin(g);
  const bl = srgbToLin(b);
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

/** Extracts a compact grid of ~320 normalized RGB samples from a LoadedStill */
function extractSampleRgb(still: LoadedStill, cols = 20, rows = 16): Float32Array {
  const c = document.createElement('canvas');
  c.width = cols;
  c.height = rows;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(still.source, 0, 0, cols, rows);
  const px = ctx.getImageData(0, 0, cols, rows).data;
  const out = new Float32Array(cols * rows * 3);
  let j = 0;
  for (let i = 0; i < px.length; i += 4) {
    out[j++] = px[i] / 255;
    out[j++] = px[i + 1] / 255;
    out[j++] = px[i + 2] / 255;
  }
  c.width = 0;
  c.height = 0;
  return out;
}

function computeStatsFromRgb(rgb: Float32Array): LabStats {
  const n = rgb.length / 3;
  let sumL = 0, sumA = 0, sumB = 0, sumC = 0;
  let shA = 0, shB = 0, shN = 0;
  let hiA = 0, hiB = 0, hiN = 0;
  const Ls = new Float32Array(n);
  const As = new Float32Array(n);
  const Bs = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const [L, a, b] = rgb01ToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
    Ls[i] = L;
    As[i] = a;
    Bs[i] = b;
    sumL += L;
    sumA += a;
    sumB += b;
    sumC += Math.hypot(a, b);
    if (L < 34) {
      shA += a;
      shB += b;
      shN++;
    } else if (L > 66) {
      hiA += a;
      hiB += b;
      hiN++;
    }
  }

  const meanL = sumL / n;
  const meanA = sumA / n;
  const meanB = sumB / n;
  let varL = 0, varA = 0, varB = 0;
  for (let i = 0; i < n; i++) {
    varL += (Ls[i] - meanL) ** 2;
    varA += (As[i] - meanA) ** 2;
    varB += (Bs[i] - meanB) ** 2;
  }

  return {
    meanL,
    meanA,
    meanB,
    stdL: Math.sqrt(varL / n),
    stdA: Math.sqrt(varA / n),
    stdB: Math.sqrt(varB / n),
    meanC: sumC / n,
    shA: shN > 0 ? shA / shN : meanA,
    shB: shN > 0 ? shB / shN : meanB,
    hiA: hiN > 0 ? hiA / hiN : meanA,
    hiB: hiN > 0 ? hiB / hiN : meanB,
  };
}

function statsDistanceToScore(a: LabStats, b: LabStats): number {
  // Weighted perceptual Look DNA distance (prioritizes color tint, split-tone & contrast!)
  const dMeanAB = Math.hypot(a.meanA - b.meanA, a.meanB - b.meanB);
  const dShAB = Math.hypot(a.shA - b.shA, a.shB - b.shB);
  const dHiAB = Math.hypot(a.hiA - b.hiA, a.hiB - b.hiB);
  const dL = Math.abs(a.meanL - b.meanL) * 0.45;
  const dContrast = Math.abs(a.stdL - b.stdL) * 0.75;
  const dSat = Math.abs(a.meanC - b.meanC) * 0.55;
  const dSpread = (Math.abs(a.stdA - b.stdA) + Math.abs(a.stdB - b.stdB)) * 0.4;

  const dist =
    dMeanAB * 1.15 +
    dShAB * 0.85 +
    dHiAB * 0.85 +
    dL +
    dContrast +
    dSat +
    dSpread;

  // Map perceptual distance smoothly into 20..99%
  const score = Math.round(100 * Math.exp(-dist / 58));
  return Math.max(15, Math.min(99, score));
}

/**
 * Evaluates candidate local PC LUTs against a target Reference still using fast
 * tetrahedral Lab look-signature matching, returning the Top 5 best-matching LUTs!
 */
export async function findTopMatchingLocalLuts(params: {
  clipStill: LoadedStill;
  refStill: LoadedStill;
  smallBaseCanvas: HTMLCanvasElement;
  candidates: LocalLutItem[];
  loadLut: (item: LocalLutItem) => Promise<CompiledLut3D | null>;
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
  maxToScan?: number;
}): Promise<RecommendedLutResult[]> {
  const {
    clipStill,
    refStill,
    smallBaseCanvas,
    candidates,
    loadLut,
    onProgress,
    isCancelled,
    maxToScan = 180,
  } = params;

  const clipSamples = extractSampleRgb(clipStill);
  const refSamples = extractSampleRgb(refStill);
  const refStats = computeStatsFromRgb(refSamples);
  const refIsMonochrome = refStats.meanC < 4.5;

  // CRITICAL FILTER:
  // 1. Skip technical Log->Rec.709 conversion & camera LUTs
  // 2. Skip Log-input LUTs (DWG, SLOG, CLOG, DLOG, VLOG, LOGC, REDLOG) since Node 10 operates in Rec.709!
  // 3. Skip Black & White / Monochrome LUTs (e.g. FILMYBW, BW, Noir, Mono) whenever the Reference is in COLOR!
  const isLogInputLut = (c: LocalLutItem) =>
    c.spaceTag === 'Log' ||
    /\b(dwg|slog2|slog3|s-log|clog|clog2|clog3|c-log|dlog|d-log|vlog|v-log|logc|redlog|bmdfilm|cineon)\b/i.test(
      `${c.name} ${c.pack}`
    );
  const isBwLut = (c: LocalLutItem) =>
    /(filmybw|\bbw\b|b&w|b_w|black.?white|monochrome|\bmono\b|\bnoir\b|tri-x|hp5)/i.test(
      `${c.name} ${c.pack}`
    );

  const creativePool = candidates.filter((c) => {
    if (c.category === 'conversion' || c.category === 'camera' || c.category === 'igualar') return false;
    if (/(automatch|igualar|01_input_cst|10_look_adjust|11_look_adjust|11_secondary|12_secondary|13_output_cst)/i.test(`${c.name} ${c.pack} ${c.relPath}`)) {
      return false;
    }
    if (isLogInputLut(c)) return false;
    if (!refIsMonochrome && isBwLut(c)) return false;
    return true;
  });
  const pool = (creativePool.length > 0 ? creativePool : candidates).slice(0, maxToScan);
  if (pool.length === 0) return [];

  const n = clipSamples.length / 3;
  const workRgb = new Float32Array(clipSamples.length);

  const scored: Array<{
    item: LocalLutItem;
    lut: CompiledLut3D;
    score: number;
    intensity: number;
  }> = [];

  for (let idx = 0; idx < pool.length; idx++) {
    if (isCancelled?.()) return [];
    const item = pool[idx];
    const lut = await loadLut(item);
    if (lut) {
      // STRICT COLOR-SPACE & QUALITY GATE (Section 3):
      // Block any LUT incompatible with Display Rec.709 (Log->709, DWG stage, self-exported AUTOMATCH, corrupt)
      const compat = validateLutForSlot(lut, 'rec709_look', {
        name: item.name,
        relPath: item.relPath,
        pack: item.pack,
        spaceTag: item.spaceTag,
      });
      if (!compat.compatible) continue;
      // Reject extreme fluorescent green-yellow or heavy neutral-axis filter wash LUTs from Auto-Match!
      const neutralCastPenalty =
        (compat.report.hasStrongGreenYellowCast ? 28 : 0) +
        (compat.report.neutralRampMeanChroma > 0.055 ? Math.round((compat.report.neutralRampMeanChroma - 0.055) * 320) : 0);

      let bestScore = 0;
      let bestIntensity = 0.55;

      for (const intensity of [0.35, 0.55, 0.72]) {
        const invMix = 1 - intensity;
        let clipped = 0;
        for (let i = 0; i < n; i++) {
          const r0 = clipSamples[i * 3];
          const g0 = clipSamples[i * 3 + 1];
          const b0 = clipSamples[i * 3 + 2];
          const [lr, lg, lb] = sampleLut3DTetrahedral(lut, r0, g0, b0);
          const ro = r0 * invMix + lr * intensity;
          const go = g0 * invMix + lg * intensity;
          const bo = b0 * invMix + lb * intensity;
          workRgb[i * 3] = ro;
          workRgb[i * 3 + 1] = go;
          workRgb[i * 3 + 2] = bo;
          if ((ro > 0.985 && go > 0.985 && bo > 0.985) || (ro < 0.015 && go < 0.015 && bo < 0.015)) {
            clipped++;
          }
        }
        const st = computeStatsFromRgb(workRgb);
        // Reject hidden B&W LUTs or heavy clipping LUTs when matching a color reference!
        if (!refIsMonochrome && st.meanC < Math.max(4, refStats.meanC * 0.35)) continue;
        const clipPenalty = clipped / n > 0.14 ? Math.round(((clipped / n) - 0.14) * 60) : 0;
        const s = Math.max(10, statsDistanceToScore(st, refStats) - clipPenalty - neutralCastPenalty);
        if (s > bestScore) {
          bestScore = s;
          bestIntensity = intensity;
        }
      }

      if (bestScore > 0) {
        scored.push({ item, lut, score: bestScore, intensity: bestIntensity });
      }
    }

    if (idx % 6 === 0 || idx === pool.length - 1) {
      onProgress?.(idx + 1, pool.length);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top5 = scored.slice(0, 5);

  return top5.map((entry) => ({
    item: entry.item,
    lut: entry.lut,
    score: entry.score,
    recommendedIntensity: entry.intensity,
    thumbUrl: renderLutPreviewThumbDataUrl(smallBaseCanvas, entry.lut, entry.intensity),
  }));
}
