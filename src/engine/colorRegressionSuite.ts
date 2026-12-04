import {
  angularDiffDeg,
  deltaE2000Rgb01,
  oklabToOklch,
  rgb01ToOklab,
} from './oklabEngine';
import {
  classifyPixelSemanticWeights,
  DEFAULT_CHROMATIC_SEPARATION,
} from './semanticColorEngine';
import {
  applyLut3DToRgba,
  compileLegacyLabMatchLutFromRgba,
  compileSemanticMatchLutFromRgba,
  DEFAULT_LUT_SETTINGS,
  LutMatchSettings,
  RgbaBuffer,
} from './lutGenerator';

export type BenchmarkSceneId =
  | 'forest'
  | 'portrait'
  | 'landscape'
  | 'sports'
  | 'night'
  | 'interior'
  | 'mixed_lighting';

export interface SceneRegionPatch {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  rgb: [number, number, number]; // 0..255 base color
  variance: number; // deterministic organic texture amplitude
}

export interface BenchmarkScene {
  id: BenchmarkSceneId;
  label: string;
  source: RgbaBuffer;
  reference: RgbaBuffer;
}

export interface EngineSceneMetrics {
  meanL: number;
  p10L: number;
  shadowCrushDeltaL: number; // positive = crushed darker than source
  shadowWarmB: number; // mean OKLab b in original shadow pixels (>0.02 = warm mud!)
  highlightClipPct: number; // % pixels with max(r,g,b) >= 0.96
  vegHueDeg: number | null; // mean OKLCh hue of original vegetation pixels
  vegHueShiftDeg: number | null;
  skinHueShiftDeg: number | null;
  skinChromaRatio: number | null;
  neutralWashC: number | null; // mean OKLCh C on original neutral pixels
  globalChromaRatio: number;
  lumaDeltaToRef: number; // |meanL_out - meanL_ref|
  meanDeltaE2000ToOrig: number;
  meanDeltaE2000ToRef: number;
}

export interface SceneComparisonResult {
  sceneId: BenchmarkSceneId;
  label: string;
  legacy: EngineSceneMetrics;
  semantic: EngineSceneMetrics;
  checks: {
    noShadowWarmMud: boolean;
    vegetationPreserved: boolean;
    skinNatural: boolean;
    noNeutralFilterWash: boolean;
    noShadowCrush: boolean;
    noHighlightBurn: boolean;
    noOverSaturation: boolean;
  };
  passed: boolean;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** Deterministic procedural RGBA scene synthesizer with organic spatial gradients */
function renderPatchScene(w: number, h: number, patches: SceneRegionPatch[], seed: number): RgbaBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const yn = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x++) {
      const xn = x / Math.max(1, w - 1);
      let base: [number, number, number] = [90, 90, 90];
      let vari = 8;
      for (const p of patches) {
        if (xn >= p.x0 && xn <= p.x1 && yn >= p.y0 && yn <= p.y1) {
          base = p.rgb;
          vari = p.variance;
        }
      }
      // Smooth deterministic spatial wave + micro-texture (zero Math.random!)
      const wave =
        Math.sin(xn * 19.3 + yn * 11.7 + seed) * 0.55 +
        Math.cos(xn * 37.1 - yn * 29.4 + seed * 1.7) * 0.45;
      const idx = (y * w + x) * 4;
      data[idx] = clampByte(base[0] + wave * vari);
      data[idx + 1] = clampByte(base[1] + wave * vari * 0.92);
      data[idx + 2] = clampByte(base[2] + wave * vari * 0.85);
      data[idx + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** Builds all 7 calibrated multi-region scenes covering real production color-grading edge cases */
export function buildSevenSceneSuite(w = 96, h = 64): BenchmarkScene[] {
  return [
    // 1. FOREST (4 subjects, lush green foliage, brown dirt/bark, deep shadows, overcast sky vs warm golden ref)
    {
      id: 'forest',
      label: 'Bosque + 4 Personas (vs Ref Cálida)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.22, rgb: [216, 222, 226], variance: 8 }, // overcast sky
          { x0: 0, y0: 0.22, x1: 1, y1: 0.76, rgb: [62, 118, 56], variance: 16 }, // green forest canopy
          { x0: 0, y0: 0.76, x1: 1, y1: 1, rgb: [112, 86, 62], variance: 12 }, // earth & bark
          { x0: 0.04, y0: 0.34, x1: 0.22, y1: 0.72, rgb: [32, 42, 34], variance: 7 }, // deep forest shadow
          { x0: 0.78, y0: 0.34, x1: 0.96, y1: 0.72, rgb: [28, 36, 30], variance: 7 }, // deep forest shadow
          { x0: 0.24, y0: 0.44, x1: 0.35, y1: 0.66, rgb: [198, 152, 124], variance: 7 }, // person 1 skin
          { x0: 0.38, y0: 0.46, x1: 0.49, y1: 0.68, rgb: [184, 136, 108], variance: 7 }, // person 2 skin
          { x0: 0.52, y0: 0.45, x1: 0.63, y1: 0.67, rgb: [206, 162, 134], variance: 7 }, // person 3 skin
          { x0: 0.65, y0: 0.47, x1: 0.75, y1: 0.67, rgb: [158, 112, 88], variance: 7 }, // person 4 skin
          { x0: 0.42, y0: 0.76, x1: 0.58, y1: 0.92, rgb: [128, 128, 128], variance: 6 }, // neutral stone/jacket
        ],
        1.1
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.22, rgb: [232, 218, 194], variance: 8 }, // warm golden sky highlight
          { x0: 0, y0: 0.22, x1: 1, y1: 0.76, rgb: [158, 124, 52], variance: 16 }, // very warm autumn ref foliage
          { x0: 0, y0: 0.76, x1: 1, y1: 1, rgb: [134, 92, 48], variance: 12 }, // warm autumn earth
          { x0: 0.04, y0: 0.34, x1: 0.26, y1: 0.72, rgb: [42, 34, 22], variance: 6 }, // warm-dark ref shadow
          { x0: 0.36, y0: 0.44, x1: 0.62, y1: 0.68, rgb: [208, 152, 112], variance: 7 }, // warm ref skin
          { x0: 0.66, y0: 0.74, x1: 0.90, y1: 0.94, rgb: [132, 124, 110], variance: 6 }, // slightly warm neutral
        ],
        1.9
      ),
    },

    // 2. PORTRAIT (Skin tones, neutral backdrop, soft hair shadows vs moody warm editorial ref)
    {
      id: 'portrait',
      label: 'Retrato Editorial (Piel + Neutros)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 1, rgb: [138, 140, 144], variance: 8 }, // neutral gray studio backdrop
          { x0: 0.05, y0: 0.08, x1: 0.28, y1: 0.92, rgb: [38, 40, 44], variance: 6 }, // shadow falloff
          { x0: 0.32, y0: 0.18, x1: 0.68, y1: 0.72, rgb: [204, 158, 132], variance: 8 }, // portrait skin
          { x0: 0.36, y0: 0.72, x1: 0.64, y1: 0.96, rgb: [224, 224, 222], variance: 6 }, // white shirt highlight
          { x0: 0.72, y0: 0.12, x1: 0.94, y1: 0.88, rgb: [72, 64, 58], variance: 7 }, // dark brown hair/wood
        ],
        2.3
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 1, rgb: [148, 134, 118], variance: 8 }, // warm editorial studio wall
          { x0: 0.05, y0: 0.08, x1: 0.28, y1: 0.92, rgb: [34, 38, 42], variance: 6 }, // clean cool-neutral shadow
          { x0: 0.32, y0: 0.18, x1: 0.68, y1: 0.72, rgb: [212, 154, 114], variance: 8 }, // tanned editorial skin
          { x0: 0.36, y0: 0.72, x1: 0.64, y1: 0.96, rgb: [236, 224, 206], variance: 6 }, // creamy highlights
        ],
        2.8
      ),
    },

    // 3. LANDSCAPE (Blue sky, turquoise water, green hills, sunlit clouds vs cinematic film ref)
    {
      id: 'landscape',
      label: 'Paisaje (Cielo + Agua + Colinas)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.38, rgb: [92, 156, 218], variance: 10 }, // blue sky
          { x0: 0.15, y0: 0.08, x1: 0.45, y1: 0.24, rgb: [236, 238, 240], variance: 6 }, // bright clouds
          { x0: 0, y0: 0.38, x1: 1, y1: 0.68, rgb: [64, 126, 62], variance: 14 }, // green hills
          { x0: 0, y0: 0.68, x1: 1, y1: 1, rgb: [42, 124, 148], variance: 10 }, // turquoise lake water
          { x0: 0.04, y0: 0.46, x1: 0.22, y1: 0.66, rgb: [30, 42, 36], variance: 6 }, // hillside shadow
        ],
        3.4
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.38, rgb: [112, 166, 204], variance: 10 }, // film teal sky
          { x0: 0.15, y0: 0.08, x1: 0.45, y1: 0.24, rgb: [242, 232, 214], variance: 6 }, // golden cloud highlights
          { x0: 0, y0: 0.38, x1: 1, y1: 0.68, rgb: [98, 122, 64], variance: 14 }, // olive film hills
          { x0: 0, y0: 0.68, x1: 1, y1: 1, rgb: [34, 108, 126], variance: 10 }, // deep cinematic water
          { x0: 0.04, y0: 0.46, x1: 0.22, y1: 0.66, rgb: [26, 36, 40], variance: 6 }, // cool shadow
        ],
        3.9
      ),
    },

    // 4. SPORTS (Green turf, vivid jerseys, skin, stadium lights vs punchy contrasty broadcast ref)
    {
      id: 'sports',
      label: 'Evento Deportivo (Césped + Piel + Luces)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.25, rgb: [46, 52, 62], variance: 8 }, // stadium shadow stands
          { x0: 0.72, y0: 0.04, x1: 0.94, y1: 0.20, rgb: [236, 238, 240], variance: 5 }, // stadium floodlight
          { x0: 0, y0: 0.25, x1: 1, y1: 1, rgb: [58, 134, 54], variance: 12 }, // vibrant sports turf
          { x0: 0.22, y0: 0.38, x1: 0.38, y1: 0.66, rgb: [192, 54, 48], variance: 8 }, // red jersey
          { x0: 0.60, y0: 0.38, x1: 0.76, y1: 0.66, rgb: [44, 96, 186], variance: 8 }, // blue jersey
          { x0: 0.42, y0: 0.34, x1: 0.56, y1: 0.54, rgb: [196, 148, 120], variance: 7 }, // athlete skin
          { x0: 0.12, y0: 0.78, x1: 0.88, y1: 0.86, rgb: [218, 220, 218], variance: 5 }, // white chalk line
        ],
        4.2
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.25, rgb: [30, 36, 48], variance: 8 }, // deep cool stands
          { x0: 0.72, y0: 0.04, x1: 0.94, y1: 0.20, rgb: [244, 240, 230], variance: 5 }, // crisp floodlight
          { x0: 0, y0: 0.25, x1: 1, y1: 1, rgb: [66, 140, 62], variance: 12 }, // punchy crisp green turf
          { x0: 0.22, y0: 0.38, x1: 0.38, y1: 0.66, rgb: [204, 46, 42], variance: 8 }, // rich red jersey
          { x0: 0.60, y0: 0.38, x1: 0.76, y1: 0.66, rgb: [36, 92, 194], variance: 8 }, // rich blue jersey
          { x0: 0.42, y0: 0.34, x1: 0.56, y1: 0.54, rgb: [202, 152, 122], variance: 7 }, // natural athlete skin
        ],
        4.7
      ),
    },

    // 5. NIGHT (Deep cool shadows, tungsten lamps, skin vs teal-orange cinema night ref)
    {
      id: 'night',
      label: 'Escena Nocturna (Sombras + Tungsteno)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 1, rgb: [24, 30, 38], variance: 6 }, // deep night shadow
          { x0: 0.08, y0: 0.12, x1: 0.26, y1: 0.34, rgb: [238, 198, 132], variance: 8 }, // warm tungsten lamp
          { x0: 0.38, y0: 0.36, x1: 0.62, y1: 0.68, rgb: [176, 132, 106], variance: 7 }, // night-lit skin
          { x0: 0.68, y0: 0.44, x1: 0.94, y1: 0.90, rgb: [68, 72, 78], variance: 7 }, // wet asphalt neutral
        ],
        5.1
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 1, rgb: [18, 30, 42], variance: 6 }, // clean teal night shadow
          { x0: 0.08, y0: 0.12, x1: 0.26, y1: 0.34, rgb: [244, 194, 118], variance: 8 }, // amber lamp
          { x0: 0.38, y0: 0.36, x1: 0.62, y1: 0.68, rgb: [188, 138, 108], variance: 7 }, // cinema night skin
          { x0: 0.68, y0: 0.44, x1: 0.94, y1: 0.90, rgb: [58, 70, 78], variance: 7 }, // cool wet street
        ],
        5.6
      ),
    },

    // 6. INTERIOR (Warm wood/earth, neutral walls, window light, skin vs architectural neutral ref)
    {
      id: 'interior',
      label: 'Interior Arquitectónico (Madera + Ventana)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.65, rgb: [174, 172, 168], variance: 7 }, // neutral plaster wall
          { x0: 0.68, y0: 0.08, x1: 0.94, y1: 0.56, rgb: [232, 236, 238], variance: 6 }, // bright window
          { x0: 0, y0: 0.65, x1: 1, y1: 1, rgb: [122, 88, 60], variance: 10 }, // warm hardwood floor
          { x0: 0.06, y0: 0.40, x1: 0.24, y1: 0.86, rgb: [42, 38, 36], variance: 6 }, // interior corner shadow
          { x0: 0.34, y0: 0.30, x1: 0.56, y1: 0.62, rgb: [198, 152, 126], variance: 7 }, // subject skin
        ],
        6.1
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 1, y1: 0.65, rgb: [182, 174, 162], variance: 7 }, // soft warm architectural wall
          { x0: 0.68, y0: 0.08, x1: 0.94, y1: 0.56, rgb: [238, 236, 228], variance: 6 }, // clean bright window
          { x0: 0, y0: 0.65, x1: 1, y1: 1, rgb: [132, 92, 58], variance: 10 }, // rich walnut wood
          { x0: 0.06, y0: 0.40, x1: 0.24, y1: 0.86, rgb: [36, 36, 38], variance: 6 }, // neutral shadow
          { x0: 0.34, y0: 0.30, x1: 0.56, y1: 0.62, rgb: [204, 156, 128], variance: 7 }, // natural skin
        ],
        6.8
      ),
    },

    // 7. MIXED LIGHTING (Cool daylight window + warm tungsten practical + skin + shadows vs balanced ref)
    {
      id: 'mixed_lighting',
      label: 'Iluminación Mixta (Día Frío + Tungsteno)',
      source: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 0.45, y1: 1, rgb: [116, 142, 172], variance: 9 }, // cool daylight spill
          { x0: 0.45, y0: 0, x1: 1, y1: 1, rgb: [184, 138, 92], variance: 9 }, // warm tungsten wall
          { x0: 0.04, y0: 0.68, x1: 0.34, y1: 0.96, rgb: [30, 36, 44], variance: 6 }, // cool dark shadow
          { x0: 0.36, y0: 0.26, x1: 0.64, y1: 0.66, rgb: [194, 148, 122], variance: 7 }, // mixed-lit skin
          { x0: 0.70, y0: 0.64, x1: 0.94, y1: 0.92, rgb: [72, 118, 66], variance: 9 }, // indoor potted plant
        ],
        7.3
      ),
      reference: renderPatchScene(
        w,
        h,
        [
          { x0: 0, y0: 0, x1: 0.45, y1: 1, rgb: [108, 132, 158], variance: 9 }, // controlled cool daylight
          { x0: 0.45, y0: 0, x1: 1, y1: 1, rgb: [196, 144, 88], variance: 9 }, // rich tungsten practical
          { x0: 0.04, y0: 0.68, x1: 0.34, y1: 0.96, rgb: [28, 34, 42], variance: 6 }, // clean deep shadow
          { x0: 0.36, y0: 0.26, x1: 0.64, y1: 0.66, rgb: [200, 150, 120], variance: 7 }, // clean balanced skin
          { x0: 0.70, y0: 0.64, x1: 0.94, y1: 0.92, rgb: [78, 116, 62], variance: 9 }, // natural green plant
        ],
        7.9
      ),
    },
  ];
}

/** Measures full perceptual + semantic metrics on a graded RGBA buffer vs original & reference */
export function measureGradedMetrics(
  src: RgbaBuffer,
  ref: RgbaBuffer,
  out: RgbaBuffer
): EngineSceneMetrics {
  const n = src.width * src.height;
  const srcLs: number[] = new Array(n);
  const outLs: number[] = new Array(n);

  let srcCSum = 0;
  let outCSum = 0;
  let outLSum = 0;
  let refLSum = 0;
  let clipWhiteCnt = 0;
  let dEOrigSum = 0;
  let dERefSum = 0;

  let shBSum = 0;
  let shCnt = 0;

  let vegSrcSin = 0, vegSrcCos = 0, vegOutSin = 0, vegOutCos = 0, vegW = 0;
  let skinSrcSin = 0, skinSrcCos = 0, skinOutSin = 0, skinOutCos = 0, skinSrcC = 0, skinOutC = 0, skinW = 0;
  let neuOutC = 0, neuCnt = 0;

  const refN = ref.width * ref.height;
  for (let i = 0; i < refN; i++) {
    const idx = i * 4;
    const [Lr] = rgb01ToOklab(ref.data[idx] / 255, ref.data[idx + 1] / 255, ref.data[idx + 2] / 255);
    refLSum += Lr;
  }
  const refMeanL = refLSum / Math.max(1, refN);

  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const sr = src.data[idx] / 255;
    const sg = src.data[idx + 1] / 255;
    const sb = src.data[idx + 2] / 255;
    const or = out.data[idx] / 255;
    const og = out.data[idx + 1] / 255;
    const ob = out.data[idx + 2] / 255;

    if (Math.max(or, og, ob) >= 0.96) clipWhiteCnt++;

    const [Ls, as, bs] = rgb01ToOklab(sr, sg, sb);
    const [, Cs, hs] = oklabToOklch(Ls, as, bs);
    const [Lo, ao, bo] = rgb01ToOklab(or, og, ob);
    const [, Co, ho] = oklabToOklch(Lo, ao, bo);

    srcLs[i] = Ls;
    outLs[i] = Lo;
    srcCSum += Cs;
    outCSum += Co;
    outLSum += Lo;

    // Sample exact CIE ΔE2000 every 4th pixel (converting sRGB -> CIE Lab D65)
    if ((i & 3) === 0) {
      dEOrigSum += deltaE2000Rgb01(sr, sg, sb, or, og, ob);
      const rIdx = (i % refN) * 4;
      dERefSum += deltaE2000Rgb01(
        ref.data[rIdx] / 255,
        ref.data[rIdx + 1] / 255,
        ref.data[rIdx + 2] / 255,
        or,
        og,
        ob
      );
    }

    const sem = classifyPixelSemanticWeights(Ls, Cs, hs);

    if (Ls >= 0.05 && Ls < 0.30) {
      shBSum += bo;
      shCnt++;
    }
    if (sem.vegetation > 0.45) {
      const w = sem.vegetation;
      const rS = (hs * Math.PI) / 180;
      const rO = (ho * Math.PI) / 180;
      vegSrcSin += Math.sin(rS) * w;
      vegSrcCos += Math.cos(rS) * w;
      vegOutSin += Math.sin(rO) * w;
      vegOutCos += Math.cos(rO) * w;
      vegW += w;
    }
    if (sem.skin > 0.45) {
      const w = sem.skin;
      const rS = (hs * Math.PI) / 180;
      const rO = (ho * Math.PI) / 180;
      skinSrcSin += Math.sin(rS) * w;
      skinSrcCos += Math.cos(rS) * w;
      skinOutSin += Math.sin(rO) * w;
      skinOutCos += Math.cos(rO) * w;
      skinSrcC += Cs * w;
      skinOutC += Co * w;
      skinW += w;
    }
    if (sem.neutrals > 0.58 && Ls >= 0.14 && Ls <= 0.88) {
      neuOutC += Co;
      neuCnt++;
    }
  }

  srcLs.sort((a, b) => a - b);
  outLs.sort((a, b) => a - b);
  const srcP10L = srcLs[Math.min(n - 1, Math.floor(n * 0.10))];
  const outP10L = outLs[Math.min(n - 1, Math.floor(n * 0.10))];

  let vegHueDeg: number | null = null;
  let vegHueShiftDeg: number | null = null;
  if (vegW > 12) {
    let hS = (Math.atan2(vegSrcSin, vegSrcCos) * 180) / Math.PI;
    if (hS < 0) hS += 360;
    let hO = (Math.atan2(vegOutSin, vegOutCos) * 180) / Math.PI;
    if (hO < 0) hO += 360;
    vegHueDeg = +hO.toFixed(1);
    vegHueShiftDeg = +angularDiffDeg(hO, hS).toFixed(1);
  }

  let skinHueShiftDeg: number | null = null;
  let skinChromaRatio: number | null = null;
  if (skinW > 12) {
    let hS = (Math.atan2(skinSrcSin, skinSrcCos) * 180) / Math.PI;
    if (hS < 0) hS += 360;
    let hO = (Math.atan2(skinOutSin, skinOutCos) * 180) / Math.PI;
    if (hO < 0) hO += 360;
    skinHueShiftDeg = +angularDiffDeg(hO, hS).toFixed(1);
    skinChromaRatio = +((skinOutC / skinW) / Math.max(0.02, skinSrcC / skinW)).toFixed(3);
  }

  const deSamples = Math.max(1, Math.ceil(n / 4));
  const meanL = outLSum / Math.max(1, n);

  return {
    meanL: +meanL.toFixed(4),
    p10L: +outP10L.toFixed(4),
    shadowCrushDeltaL: +(srcP10L - outP10L).toFixed(4),
    shadowWarmB: shCnt > 0 ? +(shBSum / shCnt).toFixed(4) : 0,
    highlightClipPct: +((clipWhiteCnt / Math.max(1, n)) * 100).toFixed(2),
    vegHueDeg,
    vegHueShiftDeg,
    skinHueShiftDeg,
    skinChromaRatio,
    neutralWashC: neuCnt > 8 ? +(neuOutC / neuCnt).toFixed(4) : null,
    globalChromaRatio: +((outCSum / Math.max(1, n)) / Math.max(0.015, srcCSum / Math.max(1, n))).toFixed(3),
    lumaDeltaToRef: +Math.abs(meanL - refMeanL).toFixed(4),
    meanDeltaE2000ToOrig: +(dEOrigSum / deSamples).toFixed(2),
    meanDeltaE2000ToRef: +(dERefSum / deSamples).toFixed(2),
  };
}

/**
 * Runs the full 7-scene comparative regression benchmark:
 * Legacy CIE Lab MKL vs Semantic Perceptual OKLab/OKLCh.
 */
export function runSevenSceneColorRegression(
  settingsOverride?: Partial<LutMatchSettings>
): { allPassed: boolean; results: SceneComparisonResult[] } {
  const settings: LutMatchSettings = {
    ...DEFAULT_LUT_SETTINGS,
    strength: 0.85,
    lumaWeight: 0.65,
    colorMatrixWeight: 0.85,
    splitToneWeight: 0.85,
    hueTrimWeight: 0.75,
    skinProtection: 0.8,
    smoothPasses: 1,
    cubeSize: 33,
    chromaticSeparation: DEFAULT_CHROMATIC_SEPARATION,
    ...(settingsOverride ?? {}),
  };

  const scenes = buildSevenSceneSuite(96, 64);
  const results: SceneComparisonResult[] = [];

  for (const sc of scenes) {
    const legacyLut = compileLegacyLabMatchLutFromRgba(sc.source, [sc.reference], settings, 33);
    const semanticLut = compileSemanticMatchLutFromRgba(sc.source, sc.reference, settings, 33);

    const legacyOut: RgbaBuffer = {
      data: applyLut3DToRgba(sc.source.data, legacyLut),
      width: sc.source.width,
      height: sc.source.height,
    };
    const semanticOut: RgbaBuffer = {
      data: applyLut3DToRgba(sc.source.data, semanticLut),
      width: sc.source.width,
      height: sc.source.height,
    };

    const legacy = measureGradedMetrics(sc.source, sc.reference, legacyOut);
    const semantic = measureGradedMetrics(sc.source, sc.reference, semanticOut);

    const checks = {
      noShadowWarmMud: semantic.shadowWarmB <= 0.022,
      vegetationPreserved: semantic.vegHueDeg === null || semantic.vegHueDeg >= 104,
      skinNatural:
        (semantic.skinHueShiftDeg === null || Math.abs(semantic.skinHueShiftDeg) <= 6.5) &&
        (semantic.skinChromaRatio === null || semantic.skinChromaRatio <= 1.15),
      noNeutralFilterWash: semantic.neutralWashC === null || semantic.neutralWashC <= 0.032,
      noShadowCrush: semantic.shadowCrushDeltaL <= 0.055,
      noHighlightBurn: semantic.highlightClipPct <= 5.0,
      noOverSaturation: semantic.globalChromaRatio <= 1.18,
    };

    const passed = Object.values(checks).every(Boolean);
    results.push({
      sceneId: sc.id,
      label: sc.label,
      legacy,
      semantic,
      checks,
      passed,
    });
  }

  return {
    allPassed: results.every((r) => r.passed),
    results,
  };
}
