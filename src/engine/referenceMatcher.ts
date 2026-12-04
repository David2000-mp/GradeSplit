import { LoadedStill } from '../types';
import { RgbaBuffer } from './lutGenerator';
import { angularDiffDeg, rgb01ToOklab } from './oklabEngine';
import {
  detectActiveCinemaFrameBounds,
  extractSemanticProfileFromRgba,
  SEMANTIC_REGION_KEYS,
  SemanticRegionKey,
  SemanticSceneProfile,
} from './semanticColorEngine';

export type SceneCategoryKey =
  | 'forest'
  | 'portrait'
  | 'night'
  | 'sky_water'
  | 'interior'
  | 'cinema';

export interface SceneClassification {
  category: SceneCategoryKey;
  sceneTag: string;
  moodTag: string;
  dominantRegions: SemanticRegionKey[];
}

export interface ReferenceAffinityBreakdown {
  affinityPct: number; // 0..99
  semanticScore: number; // 0..100
  tonalScore: number; // 0..100
  chromaScore: number; // 0..100
  lightScore: number; // 0..100
  lightLabel: string; // e.g. "Sol duro", "Luz difusa cálida"
  limits: string[]; // what the match honestly can't reach
  sharedRegions: SemanticRegionKey[];
  matchReason: string;
  refScene: SceneClassification;
  clipScene: SceneClassification;
}

export interface RankedReferenceMatch {
  still: LoadedStill;
  affinityPct: number;
  semanticScore: number;
  tonalScore: number;
  chromaScore: number;
  lightScore: number;
  lightLabel: string;
  limits: string[];
  sceneTag: string;
  moodTag: string;
  category: SceneCategoryKey;
  sharedRegions: SemanticRegionKey[];
  matchReason: string;
}

const REGION_LABEL_ES: Record<SemanticRegionKey, string> = {
  skin: 'piel',
  vegetation: 'vegetación',
  earth: 'tierra/madera',
  sky: 'cielo',
  water: 'agua',
  shadows: 'sombras',
  highlights: 'altas luces',
  neutrals: 'neutros',
};

/** How the scene is lit — measured, so references can be ranked by light, not only by content. */
export interface LightProfile {
  localContrast: number; // mean |L - 3x3 mean| in OKLab L (hard light → crisp cast shadows)
  span: number; // OKLab L q95 - q5
  hardness: number; // 0 (flat/overcast) .. 1 (hard direct sun)
  key: number; // mean OKLab L
  lightA: number; // OKLab a/b of the brightest 20% (colour of the key light)
  lightB: number;
  fillB: number; // OKLab b of the darkest 20% (colour of the fill/shadows)
  clearSky: boolean;
}

export function extractLightProfile(
  data: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  profile: SemanticSceneProfile
): LightProfile {
  // Same crop as the semantic profile, so palette strips / white borders don't read as "hard light"
  const bd = detectActiveCinemaFrameBounds(data, w, h);
  const x0 = bd.x0, y0 = bd.y0;
  const stride = w;
  w = bd.x1 - bd.x0 + 1;
  h = bd.y1 - bd.y0 + 1;
  const n = w * h;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((y + y0) * stride + x + x0) * 4;
      const [l, a, b] = rgb01ToOklab(data[s] / 255, data[s + 1] / 255, data[s + 2] / 255);
      L[y * w + x] = l;
      A[y * w + x] = a;
      B[y * w + x] = b;
    }
  }
  let lc = 0;
  let lcN = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += L[(y + dy) * w + x + dx];
      lc += Math.abs(L[y * w + x] - m / 9);
      lcN++;
    }
  }
  const q = profile.lQuantiles;
  const hiT = q[7] ?? 0.7; // q80
  const loT = q[3] ?? 0.3; // q20
  let ha = 0, hb = 0, hn = 0, lb = 0, ln = 0;
  for (let i = 0; i < n; i++) {
    if (L[i] >= hiT) { ha += A[i]; hb += B[i]; hn++; }
    if (L[i] <= loT) { lb += B[i]; ln++; }
  }
  const localContrast = lc / Math.max(1, lcN);
  const span = (q[9] ?? 0.9) - (q[1] ?? 0.1);
  // Calibrated on the 42 references + real clips (see scripts/testReferenceMatcher42.ts)
  const hardness = clamp(
    0.65 * clamp((localContrast - LC_SOFT) / (LC_HARD - LC_SOFT), 0, 1) +
      0.35 * clamp((span - SPAN_SOFT) / (SPAN_HARD - SPAN_SOFT), 0, 1),
    0,
    1
  );
  const sky = profile.regions.sky;
  return {
    localContrast,
    span,
    hardness,
    key: profile.meanL,
    lightA: hn ? ha / hn : 0,
    lightB: hn ? hb / hn : 0,
    fillB: ln ? lb / ln : 0,
    clearSky: sky.present && sky.coverage > 0.03 && sky.meanC > 0.05,
  };
}
const LC_SOFT = 0.02;
const LC_HARD = 0.06;
const SPAN_SOFT = 0.4;
const SPAN_HARD = 0.75;

export function describeLight(lp: LightProfile): string {
  const kind =
    lp.key < 0.32 ? 'Clave baja' : lp.hardness >= 0.62 ? (lp.clearSky ? 'Sol duro' : 'Luz dura') : lp.hardness <= 0.32 ? 'Luz difusa' : 'Luz media';
  const tone = lp.lightB > 0.03 ? ' cálida' : lp.lightB < -0.005 ? ' fría' : '';
  return kind + tone;
}

// Lightweight cache so scoring 42+ references is instant after the first pass
export interface SceneProfiles {
  sem: SemanticSceneProfile;
  light: LightProfile;
}
const stillProfileCache = new Map<string, SceneProfiles>();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function extractSceneProfilesFromRgba(data: Uint8Array | Uint8ClampedArray, w: number, h: number): SceneProfiles {
  const sem = extractSemanticProfileFromRgba(data, w, h);
  return { sem, light: extractLightProfile(data, w, h, sem) };
}

const profileKey = (still: LoadedStill) => `${still.id}::${still.width}x${still.height}`;

export function hasSceneProfiles(still: LoadedStill): boolean {
  return stillProfileCache.has(profileKey(still));
}

/**
 * Computes missing profiles in small time slices (~12 ms per tick) so ranking dozens of references never
 * freezes the UI; the synchronous ranking afterwards only hits the cache. Returns a cancel function.
 */
export function warmSceneProfiles(stills: LoadedStill[], onDone: () => void): () => void {
  let i = 0;
  let cancelled = false;
  let t = 0;
  const step = () => {
    if (cancelled) return;
    const t0 = performance.now();
    while (i < stills.length && performance.now() - t0 < 12) extractStillSceneProfiles(stills[i++]);
    if (i < stills.length) t = window.setTimeout(step, 0);
    else onDone();
  };
  t = window.setTimeout(step, 0);
  return () => {
    cancelled = true;
    clearTimeout(t);
  };
}

/** Extracts (and caches) 112x64 semantic + light profiles from any LoadedStill */
export function extractStillSceneProfiles(still: LoadedStill): SceneProfiles {
  const key = profileKey(still);
  const cached = stillProfileCache.get(key);
  if (cached) return cached;

  const W = 112;
  const H = 64;
  // Exact area average to 112x64 (draw at 4x, then 4x4 box mean), so the light measure does not
  // depend on the input resolution: a direct drawImage aliased foliage into fake "hard light".
  const K = 4;
  const canvas = document.createElement('canvas');
  canvas.width = W * K;
  canvas.height = H * K;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(still.source, 0, 0, W * K, H * K);
  const big = ctx.getImageData(0, 0, W * K, H * K).data;
  canvas.width = 0;
  canvas.height = 0;
  const small = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < K; dy++) {
        for (let dx = 0; dx < K; dx++) {
          const s = ((y * K + dy) * W * K + x * K + dx) * 4;
          r += big[s];
          g += big[s + 1];
          b += big[s + 2];
        }
      }
      const o = (y * W + x) * 4;
      small[o] = r / (K * K);
      small[o + 1] = g / (K * K);
      small[o + 2] = b / (K * K);
      small[o + 3] = 255;
    }
  }

  const profile = extractSceneProfilesFromRgba(small, W, H);
  // Keep cache bounded
  if (stillProfileCache.size > 300) {
    const firstKey = stillProfileCache.keys().next().value;
    if (firstKey) stillProfileCache.delete(firstKey);
  }
  stillProfileCache.set(key, profile);
  return profile;
}

/** Classifies a semantic OKLab/OKLCh scene profile into human-readable Spanish scene & mood tags */
export function classifySceneType(profile: SemanticSceneProfile): SceneClassification {
  const r = profile.regions;
  const covSkin = r.skin.coverage;
  const covVeg = r.vegetation.coverage;
  const covEarth = r.earth.coverage;
  const covSky = r.sky.coverage;
  const covWater = r.water.coverage;
  const covSh = r.shadows.coverage;
  const covHi = r.highlights.coverage;
  const covNeu = r.neutrals.coverage;

  const q10 = profile.lQuantiles[2] ?? 0.2;
  const q90 = profile.lQuantiles[8] ?? 0.8;
  const contrastSpan = q90 - q10;

  // Mood tag based on neutral axis split-tone + contrast
  let moodTag = 'Neutro limpio';
  if (profile.shadowNeutralB < -0.010 && profile.hiNeutralB > 0.006) {
    moodTag = 'Sombras frías · Altas cálidas';
  } else if (profile.shadowNeutralB < -0.010) {
    moodTag = 'Sombras frías';
  } else if (profile.midNeutralB > 0.012 && profile.hiNeutralB > 0.010) {
    moodTag = 'Cálido fílmico';
  } else if (contrastSpan > 0.56) {
    moodTag = 'Alto contraste';
  } else if (contrastSpan < 0.34) {
    moodTag = 'Suave / Editorial';
  } else if (profile.meanC < 0.042) {
    moodTag = 'Desaturado cine';
  }

  // Dominant scene category detection
  let category: SceneCategoryKey = 'cinema';
  let sceneTag = 'Cine / Editorial';

  if (profile.meanL < 0.34 && covSh > 0.36) {
    category = 'night';
    sceneTag = covSkin > 0.035 ? 'Nocturno · Retrato' : 'Nocturno';
  } else if (covVeg >= 0.095 && covVeg + covEarth >= 0.16) {
    category = 'forest';
    sceneTag = covSkin >= 0.03 ? 'Bosque · Retrato' : 'Bosque / Naturaleza';
  } else if (covSkin >= 0.075 && covSkin >= covVeg * 0.7 && covSkin >= covSky * 0.7) {
    category = 'portrait';
    sceneTag = covNeu > 0.28 ? 'Retrato / Estudio' : 'Retrato / Piel';
  } else if (covSky + covWater >= 0.11) {
    category = 'sky_water';
    sceneTag = covWater > covSky ? 'Agua / Costa' : 'Cielo / Exterior';
  } else if (covEarth >= 0.08 && covVeg < 0.05 && covSky < 0.04) {
    category = 'interior';
    sceneTag = covSkin >= 0.035 ? 'Interior · Retrato' : 'Interior / Madera';
  } else if (covVeg >= 0.05) {
    category = 'forest';
    sceneTag = 'Exterior / Verde';
  } else if (covSkin >= 0.04) {
    category = 'portrait';
    sceneTag = 'Retrato / Piel';
  } else if (covHi > 0.32 && covNeu > 0.30) {
    category = 'interior';
    sceneTag = 'Luminoso / Editorial';
  }

  const dominantRegions = SEMANTIC_REGION_KEYS
    .filter((k) => r[k].present)
    .sort((a, b) => r[b].coverage - r[a].coverage)
    .slice(0, 3);

  return { category, sceneTag, moodTag, dominantRegions };
}

/**
 * Computes semantic, tonal, and chromatic affinity [0..99%] between an active clip
 * and a candidate cinema reference using their 8-region OKLab/OKLCh profiles.
 */
/** Light compatibility 0..100 + plain-language limits of what the match can reach. */
export function compareLight(
  clip: LightProfile,
  ref: LightProfile,
  clipC: number,
  refC: number
): { lightScore: number; limits: string[] } {
  const penalty =
    Math.abs(clip.hardness - ref.hardness) * 70 +
    Math.abs(clip.key - ref.key) * 120 +
    Math.abs(clip.lightB - ref.lightB) * 400 +
    Math.abs(clip.fillB - ref.fillB) * 300;
  const limits: string[] = [];
  const dh = ref.hardness - clip.hardness;
  if (dh > 0.3) limits.push('La ref. tiene luz dura y tu clip es difuso: el contraste no llegará del todo');
  else if (dh < -0.3) limits.push('Tu clip tiene luz más dura que la ref.: el look suave costará');
  const dk = ref.key - clip.key;
  if (Math.abs(dk) > 0.12) limits.push(dk < 0 ? 'La ref. es de clave más baja (más oscura)' : 'La ref. es de clave más alta (más luminosa)');
  const db = ref.lightB - clip.lightB;
  if (Math.abs(db) > 0.04) limits.push(db > 0 ? 'La luz de la ref. es más cálida (sol bajo / tungsteno)' : 'La luz de la ref. es más fría');
  if (clipC < 0.03 && refC > clipC * 1.8) limits.push('Tu clip tiene poco color (niebla / nublado): la saturación no alcanzará');
  return { lightScore: clamp(100 - penalty, 10, 100), limits };
}

export function computeReferenceAffinityFromProfiles(
  clipProfiles: SceneProfiles,
  refProfiles: SceneProfiles
): ReferenceAffinityBreakdown {
  const clip = clipProfiles.sem;
  const ref = refProfiles.sem;
  const light = compareLight(clipProfiles.light, refProfiles.light, clip.meanC, ref.meanC);
  const clipScene = classifySceneType(clip);
  const refScene = classifySceneType(ref);

  // 1. Semantic region overlap (weighted cosine + presence Jaccard across 8 regions)
  const regionImportance: Record<SemanticRegionKey, number> = {
    vegetation: 2.2,
    skin: 2.4,
    earth: 1.7,
    sky: 1.8,
    water: 1.7,
    shadows: 1.2,
    highlights: 1.0,
    neutrals: 0.9,
  };

  let dot = 0;
  let normA = 0;
  let normB = 0;
  let sharedWeighted = 0;
  let unionWeighted = 0;
  const sharedRegions: SemanticRegionKey[] = [];

  for (const k of SEMANTIC_REGION_KEYS) {
    const imp = regionImportance[k];
    const ca = Math.sqrt(Math.max(0, clip.regions[k].coverage)) * imp;
    const cb = Math.sqrt(Math.max(0, ref.regions[k].coverage)) * imp;
    dot += ca * cb;
    normA += ca * ca;
    normB += cb * cb;

    const minC = Math.min(ca, cb);
    const maxC = Math.max(ca, cb);
    sharedWeighted += minC;
    unionWeighted += maxC;

    if (clip.regions[k].present && ref.regions[k].present && k !== 'neutrals' && k !== 'highlights') {
      sharedRegions.push(k);
    }
  }

  const cosSim = normA > 1e-6 && normB > 1e-6 ? dot / Math.sqrt(normA * normB) : 0.5;
  const jacSim = unionWeighted > 1e-6 ? sharedWeighted / unionWeighted : 0.5;
  let semanticScore = (cosSim * 0.62 + jacSim * 0.38) * 100;

  // Same high-level scene category bonus (e.g., forest ↔ forest, portrait ↔ portrait, night ↔ night)
  if (clipScene.category === refScene.category) {
    semanticScore = Math.min(100, semanticScore + 11);
  } else if (
    (clipScene.category === 'night' && ref.meanL > 0.58) ||
    (clip.meanL > 0.58 && refScene.category === 'night')
  ) {
    // Penalize severe day ↔ night mismatch
    semanticScore = Math.max(10, semanticScore - 16);
  }

  // 2. Tonal & Dynamic Range compatibility (mean L, shadow floor q10, contrast span q90 - q10)
  const clipQ10 = clip.lQuantiles[2] ?? 0.2;
  const clipQ50 = clip.lQuantiles[5] ?? 0.5;
  const clipQ90 = clip.lQuantiles[8] ?? 0.8;
  const refQ10 = ref.lQuantiles[2] ?? 0.2;
  const refQ50 = ref.lQuantiles[5] ?? 0.5;
  const refQ90 = ref.lQuantiles[8] ?? 0.8;

  const meanLDiff = Math.abs(clip.meanL - ref.meanL);
  const midDiff = Math.abs(clipQ50 - refQ50);
  const shadowDiff = Math.abs(clipQ10 - refQ10);
  const spanDiff = Math.abs((clipQ90 - clipQ10) - (refQ90 - refQ10));

  const tonalPenalty =
    meanLDiff * 115 +
    midDiff * 55 +
    shadowDiff * 50 +
    spanDiff * 45;
  const tonalScore = clamp(100 - tonalPenalty, 15, 100);

  // 3. Chromatic & Hue family compatibility on shared semantic regions
  const chromaticKeys: Array<'skin' | 'vegetation' | 'earth' | 'sky' | 'water'> = [
    'skin',
    'vegetation',
    'earth',
    'sky',
    'water',
  ];
  let hueCompatSum = 0;
  let hueCompatW = 0;
  for (const ck of chromaticKeys) {
    const sr = clip.regions[ck];
    const tr = ref.regions[ck];
    if (sr.present && tr.present) {
      const dh = Math.abs(angularDiffDeg(tr.meanHueDeg, sr.meanHueDeg));
      // Allow intentional cinema shifts up to ~28° without heavy penalty; penalize extreme clashes > 55°
      const compat = clamp(100 - Math.max(0, dh - 14) * 1.45, 25, 100);
      const w = Math.sqrt(sr.coverage * tr.coverage) + 0.05;
      hueCompatSum += compat * w;
      hueCompatW += w;
    }
  }
  const hueScore = hueCompatW > 0 ? hueCompatSum / hueCompatW : 72;
  const chromaDiff = Math.abs(clip.meanC - ref.meanC);
  const chromaDensityScore = clamp(100 - chromaDiff * 380, 35, 100);
  const chromaScore = hueScore * 0.62 + chromaDensityScore * 0.38;

  // Light conditions weigh most: content alone (grass, skin) can't tell sun from fog
  const rawAffinity =
    semanticScore * 0.3 +
    light.lightScore * 0.4 +
    tonalScore * 0.12 +
    chromaScore * 0.18;
  const affinityPct = Math.round(clamp(rawAffinity, 12, 99));

  // Build concise, informative Spanish reason
  const topShared = sharedRegions
    .sort((a, b) => (clip.regions[b].coverage + ref.regions[b].coverage) - (clip.regions[a].coverage + ref.regions[a].coverage))
    .slice(0, 2)
    .map((k) => REGION_LABEL_ES[k]);

  let matchReason = '';
  if (topShared.length >= 2) {
    matchReason = `Comparte ${topShared[0]} y ${topShared[1]}`;
  } else if (topShared.length === 1) {
    matchReason = `Comparte ${topShared[0]} · ${tonalScore >= 75 ? 'luz afín' : refScene.moodTag}`;
  } else if (tonalScore >= 78) {
    matchReason = `Rango tonal compatible · ${refScene.moodTag}`;
  } else {
    matchReason = `Estilo ${refScene.moodTag.toLowerCase()}`;
  }

  return {
    affinityPct,
    semanticScore: Math.round(semanticScore),
    tonalScore: Math.round(tonalScore),
    chromaScore: Math.round(chromaScore),
    lightScore: Math.round(light.lightScore),
    lightLabel: describeLight(refProfiles.light),
    limits: light.limits,
    sharedRegions,
    matchReason,
    refScene,
    clipScene,
  };
}

/**
 * Ranks all candidate references (the 42 preloaded refs + any uploaded/folder refs)
 * by semantic & tonal affinity to the active clip.
 */
export function rankReferencesForClip(
  clipStill: LoadedStill,
  candidates: LoadedStill[],
  maxResults?: number
): { clipScene: SceneClassification; matches: RankedReferenceMatch[] } {
  const clipProfile = extractStillSceneProfiles(clipStill);
  const clipScene = classifySceneType(clipProfile.sem);

  const ranked: RankedReferenceMatch[] = [];
  for (const cand of candidates) {
    if (cand.id === clipStill.id) continue;
    const refProfile = extractStillSceneProfiles(cand);
    const aff = computeReferenceAffinityFromProfiles(clipProfile, refProfile);
    ranked.push({
      still: cand,
      affinityPct: aff.affinityPct,
      semanticScore: aff.semanticScore,
      tonalScore: aff.tonalScore,
      chromaScore: aff.chromaScore,
      lightScore: aff.lightScore,
      lightLabel: aff.lightLabel,
      limits: aff.limits,
      sceneTag: aff.refScene.sceneTag,
      moodTag: aff.refScene.moodTag,
      category: aff.refScene.category,
      sharedRegions: aff.sharedRegions,
      matchReason: aff.matchReason,
    });
  }

  ranked.sort((a, b) => b.affinityPct - a.affinityPct);
  return {
    clipScene,
    matches: maxResults ? ranked.slice(0, maxResults) : ranked,
  };
}

/**
 * Node-compatible version for headless validation across RGBA buffers (no DOM required).
 */
export function rankReferenceBuffersForClip(
  clipRgba: RgbaBuffer,
  candidates: Array<{ id: string; name: string; rgba: RgbaBuffer }>,
  maxResults?: number
): {
  clipScene: SceneClassification;
  matches: Array<{
    id: string;
    name: string;
    affinityPct: number;
    semanticScore: number;
    tonalScore: number;
    chromaScore: number;
    lightScore: number;
    lightLabel: string;
    limits: string[];
    sceneTag: string;
    moodTag: string;
    category: SceneCategoryKey;
    sharedRegions: SemanticRegionKey[];
    matchReason: string;
  }>;
} {
  const clipProfile = extractSceneProfilesFromRgba(clipRgba.data, clipRgba.width, clipRgba.height);
  const clipScene = classifySceneType(clipProfile.sem);

  const ranked = candidates.map((c) => {
    const refProfile = extractSceneProfilesFromRgba(c.rgba.data, c.rgba.width, c.rgba.height);
    const aff = computeReferenceAffinityFromProfiles(clipProfile, refProfile);
    return {
      id: c.id,
      name: c.name,
      affinityPct: aff.affinityPct,
      semanticScore: aff.semanticScore,
      tonalScore: aff.tonalScore,
      chromaScore: aff.chromaScore,
      lightScore: aff.lightScore,
      lightLabel: aff.lightLabel,
      limits: aff.limits,
      sceneTag: aff.refScene.sceneTag,
      moodTag: aff.refScene.moodTag,
      category: aff.refScene.category,
      sharedRegions: aff.sharedRegions,
      matchReason: aff.matchReason,
    };
  });

  ranked.sort((a, b) => b.affinityPct - a.affinityPct);
  return {
    clipScene,
    matches: maxResults ? ranked.slice(0, maxResults) : ranked,
  };
}
