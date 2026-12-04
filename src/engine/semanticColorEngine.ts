import {
  angularDiffDeg,
  applyAdaptiveChromaLimit,
  applySubtractiveDensityOklch,
  clamp01,
  oklabToOklch,
  oklchToOklab,
  rgb01ToOklab,
} from './oklabEngine';

/**
 * Fast Local 8-Region Semantic Color Engine (OKLab / OKLCh)
 *
 * Regions:
 *   1. skin        — Natural human skin tones (OKLCh hue ~28°-62°, C 0.032..0.155, L 0.30..0.86)
 *   2. vegetation  — Foliage, trees, grass, moss (OKLCh hue ~105°-168°, C >= 0.032)
 *   3. earth       — Dirt, wood, bark, rock, warm browns (OKLCh hue ~46°-92°, C 0.025..0.135, L 0.16..0.64)
 *   4. sky         — Overcast or blue/cyan skies (L >= 0.60, upper bias or sky-blue hue 195°-265°)
 *   5. water       — Lakes, rivers, ocean, teal/blue reflections (hue 175°-255°, mid L, lower bias)
 *   6. shadows     — Deep dark tones (L < 0.30)
 *   7. highlights  — Upper bright tones (L > 0.72)
 *   8. neutrals    — Low-chroma grays/whites/blacks (C < 0.036)
 *
 * Zero giant ML dependencies — deterministic, GPU/3D-LUT friendly, < 3ms per frame!
 */

export type SemanticRegionKey =
  | 'skin'
  | 'vegetation'
  | 'earth'
  | 'sky'
  | 'water'
  | 'shadows'
  | 'highlights'
  | 'neutrals';

export const SEMANTIC_REGION_KEYS: SemanticRegionKey[] = [
  'skin',
  'vegetation',
  'earth',
  'sky',
  'water',
  'shadows',
  'highlights',
  'neutrals',
];

export interface SemanticRegionWeights {
  skin: number;
  vegetation: number;
  earth: number;
  sky: number;
  water: number;
  shadows: number;
  highlights: number;
  neutrals: number;
}

export interface SemanticRegionStats {
  key: SemanticRegionKey;
  coverage: number; // fraction of image weight [0..1]
  present: boolean;
  meanL: number; // OKLab L [0..1]
  meanA: number; // OKLab a
  meanB: number; // OKLab b
  meanC: number; // OKLCh C
  meanHueDeg: number; // circular mean hue [0..360)
}

export interface SemanticSceneProfile {
  regions: Record<SemanticRegionKey, SemanticRegionStats>;
  lQuantiles: number[]; // 11 OKLab L quantiles (2%, 5%, 10%, 20%, 35%, 50%, 65%, 80%, 90%, 95%, 98%)
  neutralBands: Array<{ L: number; a: number; b: number; weight: number }>; // 5 tonal neutral bands
  meanL: number;
  meanC: number;
  shadowNeutralA: number;
  shadowNeutralB: number;
  midNeutralA: number;
  midNeutralB: number;
  hiNeutralA: number;
  hiNeutralB: number;
}

/** Configurable Chromatic Separation Targets (optional gentle creative biases, never hardcoded hacks) */
export interface ChromaticSeparationConfig {
  /** Maximum shadow neutral warm-yellow shift in OKLab b (prevents warm muddy shadows; default 0.012) */
  maxShadowWarmB: number;
  /** Maximum vegetation hue drift in degrees (prevents green foliage collapsing into yellow-orange; default 14°) */
  maxVegetationHueShiftDeg: number;
  /** Maximum earth/brown hue drift in degrees (preserves natural wood/dirt identity; default 12°) */
  maxEarthHueShiftDeg: number;
  /** Maximum skin hue drift in degrees (preserves natural skin without orange shift; default 5.5°) */
  maxSkinHueShiftDeg: number;
  /** Maximum skin chroma expansion ratio (prevents orange/red skin blowout; default 1.10) */
  maxSkinChromaGain: number;
  /** Preserve shadow luminance floor ratio (prevents black crushing; default 0.86) */
  shadowDetailPreserve: number;
  /** Subtractive density factor for rich filmic chroma without neon glow (0..1; default 0.35) */
  subtractiveDensity: number;
  /** Clean earth/wood/bark richness without reddish-magenta cast (0..1; default 0.22) */
  earthRichness?: number;
}

export const DEFAULT_CHROMATIC_SEPARATION: ChromaticSeparationConfig = {
  maxShadowWarmB: 0.012,
  maxVegetationHueShiftDeg: 14,
  maxEarthHueShiftDeg: 12,
  maxSkinHueShiftDeg: 5.5,
  maxSkinChromaGain: 1.10,
  shadowDetailPreserve: 0.86,
  subtractiveDensity: 0.35,
  earthRichness: 0.22,
};

function gauss(x: number, sigma: number): number {
  const t = x / Math.max(1e-5, sigma);
  return Math.exp(-0.5 * t * t);
}

/**
 * Evaluates smooth continuous semantic region weights [0..1] for any pixel in OKLab/OKLCh.
 * Optional normalized vertical coordinate `yNorm` (0 = top, 1 = bottom) refines Sky vs Water
 * during image analysis; during 3D LUT compilation `yNorm` is omitted (pure color-space mask).
 */
export function classifyPixelSemanticWeights(
  L: number,
  C: number,
  hDeg: number,
  yNorm?: number
): SemanticRegionWeights {
  // 1. Neutrals: peaks cleanly at C = 0, fades out by C ~ 0.045
  const neutrals = gauss(C, 0.022) * clamp01((L - 0.04) / 0.08) * clamp01((0.98 - L) / 0.06);

  // 2. Shadows & Highlights (smooth luminance masks)
  const shadows = L < 0.36 ? Math.pow(clamp01((0.36 - L) / 0.30), 1.4) : 0;
  const highlights = L > 0.66 ? Math.pow(clamp01((L - 0.66) / 0.28), 1.35) : 0;

  // 3. Skin: canonical OKLCh human skin cone (hue ~43° ± 17°, C ~ 0.032..0.155, L ~ 0.30..0.86)
  const skinHueW = gauss(angularDiffDeg(hDeg, 44), 13.5);
  const skinChromaW =
    clamp01((C - 0.024) / 0.025) * clamp01((0.175 - C) / 0.045);
  const skinLumaW =
    clamp01((L - 0.26) / 0.12) * clamp01((0.88 - L) / 0.12);
  const skin = skinHueW * skinChromaW * skinLumaW;

  // 4. Vegetation: OKLCh greens/olives (hue ~136° ± 28°, C >= 0.032, L 0.15..0.82)
  const vegHueW = gauss(angularDiffDeg(hDeg, 136), 22);
  const vegChromaW = clamp01((C - 0.025) / 0.028);
  const vegLumaW = clamp01((L - 0.12) / 0.10) * clamp01((0.88 - L) / 0.14);
  const vegetation = vegHueW * vegChromaW * vegLumaW;

  // 5. Earth / Wood / Dirt: warm low-to-mid-chroma browns (hue ~68° ± 20°, C 0.022..0.135, L 0.16..0.64)
  // Exclude high skin overlap so skin stays cleanly separated from brown dirt!
  const earthHueW = gauss(angularDiffDeg(hDeg, 68), 17);
  const earthChromaW = clamp01((C - 0.018) / 0.022) * clamp01((0.155 - C) / 0.045);
  const earthLumaW = clamp01((L - 0.14) / 0.10) * clamp01((0.68 - L) / 0.14);
  const earth = earthHueW * earthChromaW * earthLumaW * (1 - skin * 0.72);

  // 6. Sky: ONLY true chromatic blue/cyan sky (C >= 0.038)!
  // Never mix neutral overcast white skies (C < 0.035) into the chromatic sky hue bucket,
  // or warm overcast clouds in a reference will twist blue mountain mist into mint-green!
  const blueSkyHueW = gauss(angularDiffDeg(hDeg, 236), 24) * clamp01((C - 0.032) / 0.030) * clamp01((L - 0.44) / 0.22);
  const spatialTop = yNorm !== undefined ? clamp01((0.70 - yNorm) / 0.35) : 0.78;
  const sky = clamp01(blueSkyHueW * spatialTop);

  // 7. Water: chromatic teal/blue midtones (hue ~215° ± 24°, C >= 0.035, lower bias when spatial available)
  const waterHueW = gauss(angularDiffDeg(hDeg, 215), 22) * clamp01((C - 0.032) / 0.030);
  const waterLumaW = clamp01((L - 0.14) / 0.12) * clamp01((0.74 - L) / 0.16);
  const spatialBot = yNorm !== undefined ? clamp01((yNorm - 0.30) / 0.35) : 0.6;
  const water = waterHueW * waterLumaW * spatialBot * (1 - sky * 0.6);

  return { skin, vegetation, earth, sky, water, shadows, highlights, neutrals };
}

const OK_QUANTILE_PROBS = [0.02, 0.05, 0.10, 0.20, 0.35, 0.50, 0.65, 0.80, 0.90, 0.95, 0.98];
const OK_BAND_CENTERS = [0.16, 0.34, 0.52, 0.70, 0.86];

/**
 * Automatically detects and excludes letterbox bars and Pinterest/cinema color-swatch
 * palette strips (white divider lines + flat color blocks along the bottom or right edge)
 * so color analysis measures ONLY the actual movie frame!
 */
export function detectActiveCinemaFrameBounds(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): { x0: number; y0: number; x1: number; y1: number; croppedSwatchBar: boolean } {
  let x0 = 0;
  let y0 = 0;
  let x1 = width - 1;
  let y1 = height - 1;
  let croppedSwatchBar = false;

  if (width < 24 || height < 24) {
    return { x0, y0, x1, y1, croppedSwatchBar };
  }

  const rowWhiteFrac = (y: number) => {
    let white = 0;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (rgba[idx] >= 232 && rgba[idx + 1] >= 232 && rgba[idx + 2] >= 232) white++;
    }
    return white / width;
  };
  const rowBlackFrac = (y: number) => {
    let blk = 0;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (rgba[idx] <= 10 && rgba[idx + 1] <= 10 && rgba[idx + 2] <= 10) blk++;
    }
    return blk / width;
  };
  const colWhiteFrac = (x: number) => {
    let white = 0;
    for (let y = 0; y < height; y++) {
      const idx = (y * width + x) * 4;
      if (rgba[idx] >= 232 && rgba[idx + 1] >= 232 && rgba[idx + 2] >= 232) white++;
    }
    return white / height;
  };

  // 1. Detect horizontal white divider line separating bottom color-swatch bar (typically at 65%..92% height)
  const scanStartY = Math.floor(height * 0.62);
  const scanEndY = Math.floor(height * 0.94);
  for (let y = scanStartY; y <= scanEndY; y++) {
    if (rowWhiteFrac(y) >= 0.78) {
      y1 = Math.max(Math.floor(height * 0.55), y - 2);
      croppedSwatchBar = true;
      break;
    }
  }

  // 2. Detect vertical white divider line separating right-side color-swatch bar (typically at 68%..94% width)
  const scanStartX = Math.floor(width * 0.68);
  const scanEndX = Math.floor(width * 0.95);
  for (let x = scanStartX; x <= scanEndX; x++) {
    if (colWhiteFrac(x) >= 0.78) {
      x1 = Math.max(Math.floor(width * 0.60), x - 2);
      croppedSwatchBar = true;
      break;
    }
  }

  // 3. Trim pure black/white letterbox bars from top & bottom (max 16% each)
  const maxTrimY = Math.floor(height * 0.16);
  while (y0 < maxTrimY && (rowBlackFrac(y0) > 0.92 || rowWhiteFrac(y0) > 0.92)) y0++;
  while (y1 > height - 1 - maxTrimY && (rowBlackFrac(y1) > 0.92 || rowWhiteFrac(y1) > 0.92)) y1--;

  if (y1 - y0 < 12 || x1 - x0 < 12) {
    return { x0: 0, y0: 0, x1: width - 1, y1: height - 1, croppedSwatchBar: false };
  }
  return { x0, y0, x1, y1, croppedSwatchBar };
}

/**
 * Extracts a full 8-region semantic OKLab/OKLCh profile from raw RGBA pixel buffers.
 * Automatically crops out letterbox borders & color-swatch palette strips!
 * Works identically in Electron Renderer (Canvas ImageData) AND Node CLI regression tests!
 */
export function extractSemanticProfileFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): SemanticSceneProfile {
  const bounds = detectActiveCinemaFrameBounds(rgba, width, height);
  const cropW = bounds.x1 - bounds.x0 + 1;
  const cropH = bounds.y1 - bounds.y0 + 1;
  const n = Math.max(1, cropW * cropH);

  const acc: Record<
    SemanticRegionKey,
    { w: number; sumL: number; sumA: number; sumB: number; sumC: number; sinH: number; cosH: number }
  > = {
    skin: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    vegetation: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    earth: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    sky: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    water: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    shadows: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    highlights: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
    neutrals: { w: 0, sumL: 0, sumA: 0, sumB: 0, sumC: 0, sinH: 0, cosH: 0 },
  };

  const allL = new Float32Array(n);
  let totalL = 0;
  let totalC = 0;

  const bandSumA = new Float64Array(5);
  const bandSumB = new Float64Array(5);
  const bandW = new Float64Array(5);

  let sampleIdx = 0;
  for (let y = bounds.y0; y <= bounds.y1; y++) {
    const yNorm = cropH > 1 ? (y - bounds.y0) / (cropH - 1) : 0.5;
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      const idx = (y * width + x) * 4;
      const [L, a, b] = rgb01ToOklab(rgba[idx] / 255, rgba[idx + 1] / 255, rgba[idx + 2] / 255);
      const [, C, hDeg] = oklabToOklch(L, a, b);
      const hRad = (hDeg * Math.PI) / 180;

      allL[sampleIdx++] = L;
      totalL += L;
      totalC += C;

      // Strict neutral-axis tonal bands (only low-chroma pixels C < 0.055 contribute meaningfully!)
      const nW = gauss(C, 0.026);
      for (let bi = 0; bi < 5; bi++) {
        const bw = nW * gauss(L - OK_BAND_CENTERS[bi], 0.13);
        bandSumA[bi] += a * bw;
        bandSumB[bi] += b * bw;
        bandW[bi] += bw;
      }

      const wts = classifyPixelSemanticWeights(L, C, hDeg, yNorm);
      for (const k of SEMANTIC_REGION_KEYS) {
        const w = wts[k];
        if (w > 0.04) {
          const bucket = acc[k];
          bucket.w += w;
          bucket.sumL += L * w;
          bucket.sumA += a * w;
          bucket.sumB += b * w;
          bucket.sumC += C * w;
          bucket.sinH += Math.sin(hRad) * w;
          bucket.cosH += Math.cos(hRad) * w;
        }
      }
    }
  }

  const sortedL = Array.from(allL).sort((a, b) => a - b);
  const lQuantiles = OK_QUANTILE_PROBS.map((p) => sortedL[Math.min(n - 1, Math.floor(p * n))]);

  const neutralBands = OK_BAND_CENTERS.map((center, i) => ({
    L: center,
    a: bandW[i] > 2 ? bandSumA[i] / bandW[i] : 0,
    b: bandW[i] > 2 ? bandSumB[i] / bandW[i] : 0,
    weight: bandW[i] / n,
  }));

  const regions = {} as Record<SemanticRegionKey, SemanticRegionStats>;
  for (const k of SEMANTIC_REGION_KEYS) {
    const bkt = acc[k];
    const coverage = bkt.w / n;
    const minCov = k === 'skin' || k === 'water' ? 0.004 : 0.008;
    const present = coverage >= minCov;
    const inv = bkt.w > 1e-5 ? 1 / bkt.w : 0;
    let deg = (Math.atan2(bkt.sinH, bkt.cosH) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    regions[k] = {
      key: k,
      coverage,
      present,
      meanL: present ? bkt.sumL * inv : 0.5,
      meanA: present ? bkt.sumA * inv : 0,
      meanB: present ? bkt.sumB * inv : 0,
      meanC: present ? bkt.sumC * inv : 0,
      meanHueDeg: present ? deg : 0,
    };
  }

  return {
    regions,
    lQuantiles,
    neutralBands,
    meanL: totalL / n,
    meanC: totalC / n,
    shadowNeutralA: neutralBands[0].a,
    shadowNeutralB: neutralBands[0].b,
    midNeutralA: neutralBands[2].a,
    midNeutralB: neutralBands[2].b,
    hiNeutralA: neutralBands[4].a,
    hiNeutralB: neutralBands[4].b,
  };
}

export interface SemanticTransferPlan {
  lumaCurve: Float32Array; // 101-sample OKLab L [0..1] -> [0..1]
  // 5-band neutral-axis OKLab (a, b) split-toning shifts (tightly bounded — NO global yellow wash!)
  bandDeltaA: number[];
  bandDeltaB: number[];
  // Per-region OKLCh adjustments (computed strictly from matching semantic pairs!)
  regionDelta: Record<
    'skin' | 'vegetation' | 'earth' | 'sky' | 'water',
    {
      active: boolean;
      hueShiftDeg: number;
      chromaRatio: number;
      lumaShift: number;
    }
  >;
  globalChromaRatio: number;
  separation: ChromaticSeparationConfig;
}

/**
 * Builds a shadow-safe, highlight-safe smooth monotonic OKLab lightness curve (101 points [0..1]).
 * Preserves shadow detail (never crushes dark midtones/blacks) and protects highlights from clipping.
 */
function buildSemanticOklabLumaCurve(
  srcQ: number[],
  tgtQ: number[],
  sep: ChromaticSeparationConfig
): Float32Array {
  const blackDelta = Math.max(-0.045, Math.min(0.055, (tgtQ[0] - srcQ[0]) * 0.55));
  const whiteDelta = Math.max(-0.05, Math.min(0.035, (tgtQ[tgtQ.length - 1] - srcQ[srcQ.length - 1]) * 0.45));

  const clampedTgt = tgtQ.map((tq, i) => {
    const sq = srcQ[i];
    // Faithfully transfer cinema black floor, midtone density & film contrast while preventing crush or highlight burn!
    const maxDrop = sq < 0.35 ? 0.052 * (1 - sep.shadowDetailPreserve * 0.30) : 0.095;
    const maxLift = sq > 0.65 ? 0.055 : 0.090;
    const raw = (tq - sq) * 0.78;
    const d = Math.max(-maxDrop, Math.min(maxLift, raw));
    return clamp01(Math.min(0.975, sq + d));
  });

  const xs = [0, ...srcQ, 1];
  const ys = [
    clamp01(Math.min(0.09, Math.max(0, 0 + blackDelta))),
    ...clampedTgt,
    clamp01(Math.max(0.91, Math.min(1, 1 + whiteDelta))),
  ];

  // Slope limits: shadows stay gentle (detail), mids/highs may reach 2.0 so hard-light references
  // (steep mid→highlight transition) can transfer — at 1.36 the curve stayed ~identity above L 0.6 (measured).
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] <= xs[i - 1] + 0.008) xs[i] = xs[i - 1] + 0.008;
    const dx = xs[i] - xs[i - 1];
    const minSlope = xs[i] < 0.35 ? 0.80 : 0.74;
    const maxSlope = xs[i] < 0.35 ? 1.26 : xs[i] < 0.75 ? 2.0 : 1.36; // top stays 1.36: 2.0 there clipped 2-4% whites
    ys[i] = Math.max(ys[i - 1] + dx * minSlope, Math.min(ys[i - 1] + dx * maxSlope, ys[i]));
  }

  const raw = new Float32Array(101);
  for (let i = 0; i <= 100; i++) {
    const L = i / 100;
    let seg = 0;
    while (seg < xs.length - 2 && L > xs[seg + 1]) seg++;
    const t = clamp01((L - xs[seg]) / Math.max(1e-4, xs[seg + 1] - xs[seg]));
    raw[i] = ys[seg] + t * (ys[seg + 1] - ys[seg]);
  }

  const smooth = new Float32Array(101);
  for (let i = 0; i <= 100; i++) {
    let s = 0;
    let ws = 0;
    for (let k = -5; k <= 5; k++) {
      const idx = Math.max(0, Math.min(100, i + k));
      const w = Math.exp(-0.5 * (k / 2.4) ** 2);
      s += raw[idx] * w;
      ws += w;
    }
    smooth[i] = clamp01(s / ws);
  }
  return smooth;
}

/**
 * Computes a principled, non-invasive Semantic OKLab/OKLCh Transfer Plan from `src` -> `tgt`.
 * Guarantees:
 * - Zero global yellow/orange filter wash
 * - Clean shadows (no warm mud contamination)
 * - Preserved green/olive vegetation, rich brown earth, and natural human skin
 */
export function buildSemanticTransferPlan(
  src: SemanticSceneProfile,
  tgt: SemanticSceneProfile,
  separation: ChromaticSeparationConfig = DEFAULT_CHROMATIC_SEPARATION
): SemanticTransferPlan {
  const lumaCurve = buildSemanticOklabLumaCurve(src.lQuantiles, tgt.lQuantiles, separation);

  // 1. Neutral-axis 5-band split-toning in OKLab (tightly clamped so shadows & neutrals stay clean!)
  const bandDeltaA: number[] = [];
  const bandDeltaB: number[] = [];
  for (let i = 0; i < 5; i++) {
    const hasReliableNeutral = src.neutralBands[i].weight > 0.008 && tgt.neutralBands[i].weight > 0.008;
    const rawA = hasReliableNeutral ? tgt.neutralBands[i].a - src.neutralBands[i].a : 0;
    const rawB = hasReliableNeutral ? tgt.neutralBands[i].b - src.neutralBands[i].b : 0;

    // Band 0 & 1 = shadows (faithful cinema cool/emerald/teal cast up to -0.014a / -0.028b, zero warm mud!)
    // Band 2 = midtones (clean neutral film balance, tight a* ±0.010, warm/cool ±0.018)
    // Band 3 & 4 = highlights (ANTI-PINK/MAGENTA LOCK a* ±0.0045! Creamy golden +b up to +0.025 or crisp cool -0.018)
    const maxPosA = i >= 3 ? 0.0045 : i === 2 ? 0.009 : 0.0065;
    const maxNegA = i >= 3 ? -0.0045 : i === 2 ? -0.010 : -0.014;
    const maxPosB = i === 0 ? separation.maxShadowWarmB : i === 1 ? separation.maxShadowWarmB * 1.15 : i === 2 ? 0.018 : 0.026;
    const maxNegB = i <= 1 ? -0.026 : -0.018;

    bandDeltaA.push(Math.max(maxNegA, Math.min(maxPosA, rawA * 0.62)));
    bandDeltaB.push(Math.max(maxNegB, Math.min(maxPosB, rawB * 0.74)));
  }

  // 2. Per-Region Semantic OKLCh Transfer (ONLY transfers a region when BOTH shots share the SAME hue family!)
  const makeRegionDelta = (
    key: 'skin' | 'vegetation' | 'earth' | 'sky' | 'water',
    maxHueDeg: number,
    minC: number,
    maxC: number,
    maxL: number
  ) => {
    const sr = src.regions[key];
    const tr = tgt.regions[key];
    if (!sr.present || !tr.present) {
      return { active: false, hueShiftDeg: 0, chromaRatio: 1, lumaShift: 0 };
    }
    const rawHue = angularDiffDeg(tr.meanHueDeg, sr.meanHueDeg);

    // Anti-Mint / Cross-Hue Guard for Sky & Water:
    // Only transfer sky/water hue if BOTH shots have real chromatic blue/teal (C >= 0.042)
    // AND belong to the same hue family (|rawHue| <= 45°). Never twist slate-blue mist into mint-green!
    if (key === 'sky' || key === 'water') {
      if (sr.meanC < 0.042 || tr.meanC < 0.042 || Math.abs(rawHue) > 45) {
        return { active: false, hueShiftDeg: 0, chromaRatio: 1, lumaShift: 0 };
      }
    }

    let hueShiftDeg = Math.max(-maxHueDeg, Math.min(maxHueDeg, rawHue * 0.68));

    // Critical Vegetation Identity Guard: never pull healthy greens below 104° (yellow-orange zone!)
    if (key === 'vegetation') {
      const targetHue = sr.meanHueDeg + hueShiftDeg;
      if (targetHue < 104 && sr.meanHueDeg >= 104) {
        hueShiftDeg = 104 - sr.meanHueDeg;
      }
    }

    // Never pull cool blue sky/water below 210° into toxic mint-green!
    if (key === 'sky' || key === 'water') {
      const targetHue = sr.meanHueDeg + hueShiftDeg;
      if (targetHue < 210 && sr.meanHueDeg >= 210) {
        hueShiftDeg = 210 - sr.meanHueDeg;
      }
    }

    const rawRatio = tr.meanC / Math.max(0.022, sr.meanC);
    const dampedRatio = 1 + (rawRatio - 1) * 0.65;
    const chromaRatio = Math.max(minC, Math.min(maxC, dampedRatio));
    const lumaShift = Math.max(-maxL, Math.min(maxL, (tr.meanL - sr.meanL) * 0.38));
    return { active: true, hueShiftDeg, chromaRatio, lumaShift };
  };

  const regionDelta = {
    skin: makeRegionDelta('skin', separation.maxSkinHueShiftDeg, 0.84, separation.maxSkinChromaGain, 0.035),
    vegetation: makeRegionDelta('vegetation', separation.maxVegetationHueShiftDeg, 0.66, 1.25, 0.055),
    earth: makeRegionDelta('earth', separation.maxEarthHueShiftDeg, 0.74, 1.24, 0.052),
    sky: makeRegionDelta('sky', 12, 0.75, 1.08, 0.035),
    water: makeRegionDelta('water', 14, 0.75, 1.10, 0.035),
  };

  // Gentle global chroma ratio (never over-saturates, preserves low-key night scenes cleanly!)
  const rawGlobalC = tgt.meanC / Math.max(0.025, src.meanC);
  const maxGlobalC = src.meanL < 0.35 ? 1.09 : 1.14;
  const globalChromaRatio = Math.max(0.82, Math.min(maxGlobalC, 1 + (rawGlobalC - 1) * 0.42));

  return {
    lumaCurve,
    bandDeltaA,
    bandDeltaB,
    regionDelta,
    globalChromaRatio,
    separation,
  };
}

function sampleOkCurve(curve: Float32Array, L: number): number {
  const c = clamp01(L) * 100;
  const i0 = Math.floor(c);
  const i1 = Math.min(100, i0 + 1);
  const f = c - i0;
  return curve[i0] * (1 - f) + curve[i1] * f;
}

/**
 * Evaluates the Semantic Perceptual OKLab/OKLCh transfer on a single sRGB [0..1] color.
 * Computes ALL semantic masks on the ORIGINAL unshifted pixel so skin, foliage, earth,
 * and shadows can NEVER escape protection!
 */
export function evaluateSemanticTransferOklab(
  rIn: number,
  gIn: number,
  bIn: number,
  plan: SemanticTransferPlan,
  weights: {
    strength: number;
    lumaWeight: number;
    colorWeight: number;
    splitToneWeight: number;
    hueTrimWeight: number;
    skinProtection: number;
  }
): [number, number, number] {
  const [L0, a0, b0] = rgb01ToOklab(rIn, gIn, bIn);
  const [, C0, h0] = oklabToOklch(L0, a0, b0);

  // Classify on ORIGINAL unshifted OKLCh so skin/foliage/neutrals are 100% protected!
  const sem = classifyPixelSemanticWeights(L0, C0, h0);

  // 1. Luminance curve with shadow detail protection
  const LCurve = sampleOkCurve(plan.lumaCurve, L0);
  let L = L0 + (LCurve - L0) * weights.lumaWeight * weights.strength;

  // 2. Semantic Per-Region Hue, Chroma & Luminance Transfer (replaces blind global MKL rotation!)
  let hueShift = 0;
  let chromaMul = 1 + (plan.globalChromaRatio - 1) * weights.colorWeight * (1 - sem.neutrals);
  let regionLShift = 0;

  const regionKeys: Array<'skin' | 'vegetation' | 'earth' | 'sky' | 'water'> = [
    'skin',
    'vegetation',
    'earth',
    'sky',
    'water',
  ];
  let semWeightSum = 0;
  let semHueSum = 0;
  let semChromaLogSum = 0;
  let semLSum = 0;

  for (const rk of regionKeys) {
    const rd = plan.regionDelta[rk];
    const rw = sem[rk];
    if (rd.active && rw > 0.02) {
      // 3D Luminance-Modulated Semantic Transfer for Vegetation:
      // Shaded dark foliage (L < 0.38) stays deep rich forest green (35% shift),
      // while sunlit upper foliage (L > 0.45) smoothly inherits warm olive-gold light (up to 1.25x)!
      let lumaMod = 1.0;
      if (rk === 'vegetation' && rd.hueShiftDeg < 0) {
        lumaMod = 0.35 + 0.90 * clamp01((L0 - 0.30) / 0.38);
      }
      semWeightSum += rw;
      semHueSum += rd.hueShiftDeg * lumaMod * rw;
      semChromaLogSum += Math.log(rd.chromaRatio) * rw;
      semLSum += rd.lumaShift * rw;
    }
  }

  if (semWeightSum > 0.02) {
    const blend = Math.min(1, semWeightSum) * weights.hueTrimWeight;
    const invW = 1 / semWeightSum;
    hueShift = semHueSum * invW * blend;
    const semChromaMul = Math.exp(semChromaLogSum * invW * blend);
    // Replace global chroma ratio smoothly with semantic region chroma ratio
    chromaMul = chromaMul * (1 - blend) + semChromaMul * blend;
    regionLShift = semLSum * invW * blend;
  }

  // Atmospheric Cool-Haze Protection (e.g. misty distant mountains / blue fog):
  // Low-chroma cool blues (h 190°..265°, C < 0.085) never inflate into mint-cyan!
  const isCoolHaze =
    h0 >= 190 && h0 <= 265 && C0 < 0.085
      ? gauss(angularDiffDeg(h0, 225), 26) * clamp01((0.085 - C0) / 0.040)
      : 0;
  if (isCoolHaze > 0.05) {
    if (chromaMul > 1.0) {
      chromaMul = 1.0 + (chromaMul - 1.0) * (1 - isCoolHaze * 0.85);
    }
    if (hueShift < 0) {
      hueShift *= 1 - isCoolHaze * 0.90;
    }
  }

  // Optional clean Earth / Wood Richness (subtractive depth + warm brown clarity WITHOUT magenta +a!)
  const earthRich = clamp01(plan.separation.earthRichness ?? 0.22);
  if (sem.earth > 0.15 && earthRich > 0.02 && weights.colorWeight > 0) {
    const eBoost = sem.earth * earthRich * weights.colorWeight * weights.strength;
    chromaMul *= 1 + eBoost * 0.10;
    regionLShift -= eBoost * 0.018;
  }

  // Smooth fade-in of hue/chroma changes above neutral axis (grays never rotate!)
  const chromaFade = clamp01((C0 - 0.012) / 0.032);
  let hNew = (h0 + hueShift * chromaFade * weights.strength + 360) % 360;
  // Hard vegetation floor at 103° so even sunlit foliage keeps olive-green identity
  if (sem.vegetation > 0.45 && h0 >= 103 && hNew < 103 && hNew > 40) {
    hNew = 103;
  }
  const CTarget = C0 * (1 + (chromaMul - 1) * weights.strength);
  const CLimited = applyAdaptiveChromaLimit(L, CTarget, 0.195);

  // Subtle subtractive film density when chroma increases
  const chromaGain = Math.max(0, CLimited - C0);
  if (chromaGain > 0.002) {
    L = applySubtractiveDensityOklch(L, CLimited, plan.separation.subtractiveDensity * (chromaGain / 0.06));
  }
  L = clamp01(L + regionLShift * weights.strength);

  let [, aCur, bCur] = oklchToOklab(L, CLimited, hNew);

  // 3. Neutral-axis 5-band split-toning in OKLab (clean creamy highlights, anti-pink sky lock, protected skin/foliage!)
  if (weights.splitToneWeight > 0) {
    let shA = 0;
    let shB = 0;
    let wS = 0;
    for (let k = 0; k < 5; k++) {
      const w = gauss(L0 - OK_BAND_CENTERS[k], 0.16);
      shA += plan.bandDeltaA[k] * w;
      shB += plan.bandDeltaB[k] * w;
      wS += w;
    }
    // Taper smoothly at pure black (L=0) & pure white (L=1), with dark-shadow chroma taper so night scenes never over-saturate!
    const endTaper = Math.pow(Math.sin(clamp01(L0) * Math.PI), 1.32);
    const darkTaper = L0 < 0.24 ? Math.pow(clamp01(L0 / 0.24), 0.72) : 1.0;
    const skyNeutralGuardA = L0 <= 0.68 ? 1.0 : Math.max(0.08, 1.0 - Math.pow((L0 - 0.68) / 0.32, 1.2) * 0.92);
    const skyNeutralGuardB = L0 <= 0.74 ? 1.0 : Math.max(0.32, 1.0 - Math.pow((L0 - 0.74) / 0.26, 1.3) * 0.68);
    const skinSplitGuard = 1 - sem.skin * weights.skinProtection * 0.78;
    // Protect shaded green vegetation from warm yellow wash, while letting sunlit leaves gently kiss gold!
    const avgShiftA = shA / Math.max(1e-4, wS);
    const avgShiftB = shB / Math.max(1e-4, wS);
    const vegShadeFactor = 1 - clamp01((L0 - 0.34) / 0.32);
    const vegWarmGuard = avgShiftB > 0 ? 1 - sem.vegetation * (0.35 + 0.45 * vegShadeFactor) : 1.0;

    const spBase = weights.splitToneWeight * weights.strength * endTaper * darkTaper * skinSplitGuard * vegWarmGuard;
    aCur += avgShiftA * spBase * skyNeutralGuardA;
    bCur += avgShiftB * spBase * skyNeutralGuardB;
  }

  // 3b. Earth / Soil Anti-Magenta Guard (prevents brown ground/bark from shifting reddish-magenta!)
  if (sem.earth > 0.30 && aCur > a0 + 0.008) {
    const excessA = aCur - (a0 + 0.008);
    aCur -= excessA * Math.min(0.82, sem.earth * 0.85);
  }

  // 4. Final Skin-Tone Integrity Cone (evaluated on ORIGINAL skin mask sem.skin!)
  if (weights.skinProtection > 0 && sem.skin > 0.05) {
    const protect = sem.skin * weights.skinProtection * 0.72;
    const [, cNow, hNow] = oklabToOklch(L, aCur, bCur);
    const dh = angularDiffDeg(hNow, h0);
    const maxSkinDh = plan.separation.maxSkinHueShiftDeg;
    const clampedH = (h0 + Math.max(-maxSkinDh, Math.min(maxSkinDh, dh * (1 - protect * 0.65))) + 360) % 360;
    const clampedC = Math.min(C0 * plan.separation.maxSkinChromaGain, cNow);
    const blendedC = C0 + (clampedC - C0) * (1 - protect * 0.45);
    [, aCur, bCur] = oklchToOklab(L, blendedC, clampedH);
  }

  return [L, aCur, bCur];
}
