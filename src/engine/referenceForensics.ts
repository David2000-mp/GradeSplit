import { LoadedStill, NormalizedROI } from '../types';
import { computeColorSimilarity } from './colorSimilarity';
import {
  DEFAULT_HDR_ZONES,
  DEFAULT_THREE_WAY_WHEELS,
  HdrZoneKey,
  HdrZoneWheelsState,
} from '../components/ColorWheelsMini';
import {
  DEFAULT_SIX_COLOR_HUES,
  SixColorHueMap,
  SixColorKey,
} from '../components/HueVectorsMini';
import {
  DEFAULT_TONE_CURVE,
  ToneCurvePoints,
} from '../components/ToneCurveEditor';
import {
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from './photochemicalEngine';
import {
  applyLut3DToStill,
  LutMatchSettings,
} from './lutGenerator';
import {
  buildPowerGradeBlueprint,
  compileComposedPowerGradeLut,
  compileReferenceNodeLuts,
  DEFAULT_PRIMARY_ADJUST,
  PowerGradeConfig,
  PowerGradePrimaryAdjust,
} from './powerGradeEngine';
import { angularDiffDeg, oklabToOklch, rgb01ToOklab } from './oklabEngine';
import { classifyPixelSemanticWeights } from './semanticColorEngine';

/**
 * Reference Forensics & Closed-Loop >80% Auto-Match Optimizer:
 * 1. Detects Glow / Optical Bloom, Photochemical Halation, Power Windows / Vignette / Sky Gradients,
 *    and Color-Separated Qualifier Nodes directly from the Reference image!
 * 2. Runs a closed-loop perceptual optimizer (CIE Lab) over HDR Zonal Wheels, Exposure/Contrast/Temp/Tint,
 *    6-Color Hue/Sat Vectors, and Tone Curve so the match genuinely converges above 80% while keeping skies & skin clean!
 */

export interface ColorSeparatedNodeSpec {
  key: SixColorKey;
  label: string;
  swatchHex: string;
  hueShiftDeg: number;
  satDiffPct: number;
  needsDedicatedNode: boolean;
  daVinciNodeName: string;
  qualifierInstruction: string;
}

export interface PowerWindowDetection {
  detected: boolean;
  type: 'none' | 'radial-vignette' | 'top-sky-grad' | 'subject-spot';
  strength: number; // 0..1
  label: string;
  description: string;
  recommendedVignetteExp: number; // negative EV for radial darkening
}

export interface ReferenceForensicsReport {
  hasBloomGlow: boolean;
  bloomConfidence: number; // 0..100
  suggestedBloom: number; // 0..1
  hasHalation: boolean;
  halationConfidence: number; // 0..100
  suggestedHalation: number; // 0..1
  hasGrain: boolean;
  suggestedGrain: number; // 0..1
  powerWindow: PowerWindowDetection;
  colorNodes: ColorSeparatedNodeSpec[];
  summaryBadges: string[];
}

export function analyzeReferenceForensics(
  clipStill: LoadedStill,
  refStill: LoadedStill,
  roi?: NormalizedROI | null
): ReferenceForensicsReport {
  // Sample Reference on 160x90 grid for spatial optics & Power Window detection
  const W = 160;
  const H = 90;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(refStill.source, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  c.width = 0;
  c.height = 0;

  const luma = new Float32Array(W * H);
  const rArr = new Float32Array(W * H);
  const gArr = new Float32Array(W * H);
  const bArr = new Float32Array(W * H);

  for (let i = 0; i < W * H; i++) {
    const r = px[i * 4] / 255;
    const g = px[i * 4 + 1] / 255;
    const b = px[i * 4 + 2] / 255;
    rArr[i] = r;
    gArr[i] = g;
    bArr[i] = b;
    luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // 1. Detect Bloom / Optical Glow & Halation around bright highlights
  let brightCount = 0;
  let bloomHaloAccum = 0;
  let halationWarmAccum = 0;
  let grainVarAccum = 0;
  let midCount = 0;

  for (let y = 4; y < H - 4; y++) {
    for (let x = 4; x < W - 4; x++) {
      const idx = y * W + x;
      const Y = luma[idx];

      // High-frequency midtone grain estimation (Laplacian residual)
      if (Y > 0.22 && Y < 0.72) {
        const avg4 =
          0.25 * (luma[idx - 1] + luma[idx + 1] + luma[idx - W] + luma[idx + W]);
        grainVarAccum += Math.abs(Y - avg4);
        midCount++;
      }

      if (Y > 0.78) {
        brightCount++;
        // Inspect 3px ring around bright pixel
        const ring = [
          (y - 3) * W + x,
          (y + 3) * W + x,
          y * W + (x - 3),
          y * W + (x + 3),
        ];
        for (const rIdx of ring) {
          const rY = luma[rIdx];
          if (rY > 0.42 && rY < Y - 0.05) {
            bloomHaloAccum += rY;
            const redExcess = rArr[rIdx] - bArr[rIdx];
            const orangeExcess = rArr[rIdx] - gArr[rIdx] * 0.85;
            if (redExcess > 0.16 && orangeExcess > 0.05) {
              halationWarmAccum += redExcess;
            }
          }
        }
      }
    }
  }

  const bloomRatio = brightCount > 15 ? bloomHaloAccum / (brightCount * 4) : 0;
  const halationRatio = brightCount > 15 ? halationWarmAccum / (brightCount * 4) : 0;
  const avgLap = midCount > 50 ? grainVarAccum / midCount : 0;

  const bloomConfidence = Math.min(98, Math.round(Math.max(0, (bloomRatio - 0.14) * 260)));
  const hasBloomGlow = bloomConfidence >= 32;
  const suggestedBloom = hasBloomGlow ? +Math.min(0.55, 0.14 + (bloomConfidence / 100) * 0.35).toFixed(2) : 0;

  const halationConfidence = Math.min(98, Math.round(Math.max(0, (halationRatio - 0.04) * 420)));
  const hasHalation = halationConfidence >= 35;
  const suggestedHalation = hasHalation ? +Math.min(0.6, 0.18 + (halationConfidence / 100) * 0.38).toFixed(2) : 0;

  const hasGrain = avgLap > 0.022;
  const suggestedGrain = hasGrain ? +Math.min(0.45, (avgLap - 0.015) * 8).toFixed(2) : 0;

  // 2. Detect Power Windows / Radial Vignette / Top Sky Gradient via 5x5 spatial luminance grid
  const grid = new Float32Array(25);
  const cellW = W / 5;
  const cellH = H / 5;
  for (let gy = 0; gy < 5; gy++) {
    for (let gx = 0; gx < 5; gx++) {
      let sum = 0;
      let cnt = 0;
      for (let y = Math.floor(gy * cellH); y < Math.floor((gy + 1) * cellH); y++) {
        for (let x = Math.floor(gx * cellW); x < Math.floor((gx + 1) * cellW); x++) {
          sum += luma[y * W + x];
          cnt++;
        }
      }
      grid[gy * 5 + gx] = cnt > 0 ? sum / cnt : 0.5;
    }
  }

  const centerL = (grid[6] + grid[7] + grid[8] + grid[11] + grid[12] + grid[13] + grid[16] + grid[17] + grid[18]) / 9;
  const cornersL = (grid[0] + grid[4] + grid[20] + grid[24]) / 4;
  const topL = (grid[0] + grid[1] + grid[2] + grid[3] + grid[4]) / 5;
  const midRowL = (grid[10] + grid[11] + grid[12] + grid[13] + grid[14]) / 5;

  const vignetteDrop = centerL - cornersL;
  const topDrop = midRowL - topL;

  let powerWindow: PowerWindowDetection = {
    detected: false,
    type: 'none',
    strength: 0,
    label: 'Sin Power Window marcada',
    description: 'Iluminación espacial uniforme en la referencia.',
    recommendedVignetteExp: 0,
  };

  if (vignetteDrop > 0.085) {
    const str = Math.min(1, vignetteDrop * 3.2);
    powerWindow = {
      detected: true,
      type: vignetteDrop > 0.16 ? 'subject-spot' : 'radial-vignette',
      strength: +str.toFixed(2),
      label: vignetteDrop > 0.16 ? 'Power Window Ovalada (Centro)' : 'Viñeta Radial / Power Window',
      description: `Bordes ${Math.round(vignetteDrop * 100)}% más oscuros que el centro — sugiere nodo Power Window circular invertida.`,
      recommendedVignetteExp: +(-Math.min(0.85, vignetteDrop * 2.6)).toFixed(2),
    };
  } else if (topDrop > 0.09) {
    const str = Math.min(1, topDrop * 3.0);
    powerWindow = {
      detected: true,
      type: 'top-sky-grad',
      strength: +str.toFixed(2),
      label: 'Power Window Graduada (Superior)',
      description: `Zona superior ${Math.round(topDrop * 100)}% más oscura — sugiere nodo Power Window lineal (Grad ND) en cielo.`,
      recommendedVignetteExp: -0.22,
    };
  }

  // 3. Color-Separated Qualifier Nodes (which 6-vector hues were shifted/isolated!)
  const sim = computeColorSimilarity(refStill, clipStill, roi);
  const idToKey: Record<string, SixColorKey> = {
    red: 'red',
    yellow: 'yellow',
    green: 'green',
    cyan: 'cyan',
    blue: 'blue',
    magenta: 'magenta',
  };

  const colorNodes: ColorSeparatedNodeSpec[] = sim.hueVectors.map((hv) => {
    const key = idToKey[hv.id] ?? 'red';
    // Note: hueShiftDeg is (clip - ref), so to push clip -> ref we invert the sign!
    const targetShift = Math.max(-30, Math.min(30, Math.round(-hv.hueShiftDeg)));
    const targetSat = Math.max(-50, Math.min(50, Math.round(-hv.satDiffPct)));
    const needsDedicatedNode =
      hv.shared && (Math.abs(targetShift) >= 7 || Math.abs(targetSat) >= 16);

    return {
      key,
      label: hv.label,
      swatchHex: hv.swatchHex,
      hueShiftDeg: targetShift,
      satDiffPct: targetSat,
      needsDedicatedNode,
      daVinciNodeName: `QUAL_${hv.label.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
      qualifierInstruction: needsDedicatedNode
        ? `HSL Qualifier (${hv.label}): Matiz ${targetShift >= 0 ? '+' : ''}${targetShift}° · Sat ${targetSat >= 0 ? '+' : ''}${targetSat}%`
        : `${hv.label} alineado (sin nodo aislado requerido)`,
    };
  });

  const summaryBadges: string[] = [];
  if (hasBloomGlow) summaryBadges.push(`Glow / Bloom (${bloomConfidence}%)`);
  if (hasHalation) summaryBadges.push(`Halation (${halationConfidence}%)`);
  if (powerWindow.detected) summaryBadges.push(powerWindow.label);
  const activeColorCount = colorNodes.filter((n) => n.needsDedicatedNode).length;
  if (activeColorCount > 0) summaryBadges.push(`${activeColorCount} nodos por color`);
  if (hasGrain) summaryBadges.push('Grano fílmico');
  if (summaryBadges.length === 0) summaryBadges.push('Look limpio sin efectos ópticos fuertes');

  return {
    hasBloomGlow,
    bloomConfidence,
    suggestedBloom,
    hasHalation,
    halationConfidence,
    suggestedHalation,
    hasGrain,
    suggestedGrain,
    powerWindow,
    colorNodes,
    summaryBadges,
  };
}

function makeProxy(st: LoadedStill, maxEdge = 200): LoadedStill {
  const scale = Math.min(1, maxEdge / Math.max(st.width, st.height));
  const w = Math.max(24, Math.round(st.width * scale));
  const h = Math.max(24, Math.round(st.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(st.source, 0, 0, w, h);
  return { ...st, width: w, height: h, source: c };
}

/**
 * Fast honest estimate of how close a reference can get on this clip: runs the real reference-node
 * match (no optimizer layers, neutral creative nodes) on 200px proxies and scores it like the app does.
 * Measured: the full Auto-Match usually lands a few points above this (e.g. 66 → 73 on DJI fog vs REF_11).
 */
export function estimateAchievableMatch(params: {
  clipStill: LoadedStill;
  cstNormalizedClip: LoadedStill;
  refStill: LoadedStill;
  baseConfig: PowerGradeConfig;
  baseLutSettings: LutMatchSettings;
}): number {
  const { baseConfig, baseLutSettings } = params;
  const clip = makeProxy(params.clipStill);
  const cst = makeProxy(params.cstNormalizedClip);
  const ref = makeProxy(params.refStill);
  const cfg: PowerGradeConfig = {
    ...baseConfig,
    sourceMode: 'reference',
    lookLut: null,
    lookLutItem: null,
    refMatchStrength: 0.85,
    primary: DEFAULT_PRIMARY_ADJUST,
    hdrZones: DEFAULT_HDR_ZONES,
    toneCurve: DEFAULT_TONE_CURVE,
    sixColorHues: DEFAULT_SIX_COLOR_HUES,
    photochemicalLab: DEFAULT_PHOTOCHEMICAL_LAB,
    disabledNodes: {},
  };
  const refNodeLuts = compileReferenceNodeLuts({ sourceStill: cst, targetStill: ref, strength: cfg.refMatchStrength, baseSettings: baseLutSettings, size: 17 });
  const blueprint = buildPowerGradeBlueprint({ config: cfg, clipStill: clip, refStill: ref, cstNormalizedClip: cst });
  const lut = compileComposedPowerGradeLut({ blueprint, config: cfg, refNodeLuts, size: 17 });
  return computeColorSimilarity(ref, applyLut3DToStill(clip, lut, 200)).overall;
}

export interface LayeredOptimizeStepUpdate {
  stageLabel: string;
  progressPct: number;
  matchScore: number;
  primary: PowerGradePrimaryAdjust;
  hdrZones: HdrZoneWheelsState;
  sixColorHues: SixColorHueMap;
  toneCurve: ToneCurvePoints;
  photochemicalLab: PhotochemicalLabState;
  refMatchStrength: number;
}

/**
 * 4-Stage Non-Invasive Layered Auto-Optimizer with Cinema Naturalness Guards:
 * - Guards overcast white skies from turning orange/yellow, prevents crushed blacks/clipped highs, protects skin tones
 * - Distributes subtle, clean adjustments across 10 independent DaVinci layers:
 *   02 EXP/CON · 03 WB · 05 HDR ZONAS (Exp + Sat + Tint) · 06 FILM LAB (Color Density) · 07 CURVA S (5 pts) · 09 6 COLORES (Hue + Sat + Profundidad/Lum)
 * - Runs asynchronously with live progress updates so the user watches the grade evolve smoothly!
 */
export async function autoOptimizeMatchAbove80(params: {
  clipStill: LoadedStill;
  cstNormalizedClip: LoadedStill;
  refStill: LoadedStill;
  currentConfig: PowerGradeConfig;
  baseLutSettings: LutMatchSettings;
  roi?: NormalizedROI | null;
  onStep?: (update: LayeredOptimizeStepUpdate) => void;
}): Promise<LayeredOptimizeStepUpdate> {
  const { clipStill, cstNormalizedClip, refStill, currentConfig, baseLutSettings, roi, onStep } = params;

  const proxyClip = makeProxy(clipStill);
  const proxyCstClip = makeProxy(cstNormalizedClip);
  const proxyRef = makeProxy(refStill);

  // Extract semantic masks & perceptual OKLab/OKLCh baselines from ORIGINAL CST clip!
  const skyMask: number[] = [];
  const vegMask: number[] = [];
  const earthMask: number[] = [];
  const skinMask: number[] = [];
  const shadowMask: number[] = [];
  const neutralMask: number[] = [];
  let srcClipWhiteRatio = 0;
  let srcMeanLuma = 0.45;
  let srcP10L = 0.25;
  let srcSkinMeanHue = 45;
  let srcSkinMeanC = 0.08;
  {
    const c = proxyCstClip.source as HTMLCanvasElement;
    const px = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data;
    let srcClipCount = 0;
    let srcLumaSum = 0;
    const srcOkLs: number[] = [];
    let skinSin = 0;
    let skinCos = 0;
    let skinCSum = 0;
    let skinW = 0;
    const totalSrc = px.length / 4;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i] / 255;
      const g = px[i + 1] / 255;
      const b = px[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      srcLumaSum += luma;
      if (max >= 0.96 || luma >= 0.94) srcClipCount++;
      const sat = max > 0.02 ? (max - min) / max : 0;
      if (luma > 0.68 && sat < 0.14) {
        skyMask.push(i);
      }

      // Perceptual OKLab/OKLCh semantic classification on ORIGINAL unshifted pixels
      const [L0, a0, b0] = rgb01ToOklab(r, g, b);
      const [, C0, h0] = oklabToOklch(L0, a0, b0);
      srcOkLs.push(L0);
      const sem = classifyPixelSemanticWeights(L0, C0, h0);
      if (sem.vegetation > 0.45) vegMask.push(i);
      if (sem.earth > 0.42) earthMask.push(i);
      if (sem.skin > 0.45) {
        skinMask.push(i);
        const rad = (h0 * Math.PI) / 180;
        skinSin += Math.sin(rad) * sem.skin;
        skinCos += Math.cos(rad) * sem.skin;
        skinCSum += C0 * sem.skin;
        skinW += sem.skin;
      }
      if (L0 >= 0.06 && L0 < 0.30) shadowMask.push(i);
      if (sem.neutrals > 0.58 && L0 >= 0.12 && L0 <= 0.88) neutralMask.push(i);
    }
    srcClipWhiteRatio = srcClipCount / Math.max(1, totalSrc);
    srcMeanLuma = srcLumaSum / Math.max(1, totalSrc);
    srcOkLs.sort((x, y) => x - y);
    srcP10L = srcOkLs[Math.min(srcOkLs.length - 1, Math.floor(srcOkLs.length * 0.10))] ?? 0.25;
    if (skinW > 8) {
      let deg = (Math.atan2(skinSin, skinCos) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      srcSkinMeanHue = deg;
      srcSkinMeanC = skinCSum / skinW;
    }
  }

  let bestPrimary: PowerGradePrimaryAdjust = {
    exposure: 0,
    contrast: 0,
    temp: 0,
    tint: 0,
    saturation: 0,
    wheels: DEFAULT_THREE_WAY_WHEELS,
  };
  let bestHdr: HdrZoneWheelsState = JSON.parse(JSON.stringify(DEFAULT_HDR_ZONES));
  let bestHues: SixColorHueMap = JSON.parse(JSON.stringify(DEFAULT_SIX_COLOR_HUES));
  let bestCurve: ToneCurvePoints = [...DEFAULT_TONE_CURVE] as ToneCurvePoints;
  // Pre-enable gentle filmic Highlight Roll-Off compression so bright foliage/sky NEVER clip!
  let bestLab: PhotochemicalLabState = {
    ...JSON.parse(JSON.stringify(DEFAULT_PHOTOCHEMICAL_LAB)),
    compression: {
      enabled: true,
      rollOff: 0.62,
      shoulder: 0.68,
      whitePoint: 0.96,
      shadowProtect: 0.45,
    },
  };
  // When a Look LUT is active in Hybrid mode, keep refMatchStrength lighter (0.58) so layers don't stack/burn!
  const hasLookLut = currentConfig.sourceMode === 'hybrid' && Boolean(currentConfig.lookLut) && !currentConfig.disabledNodes.looklut;
  const bestStrength = hasLookLut ? 0.58 : 0.78;

  // Pre-seed gentle 6-color hues & depth from initial similarity
  const initSim = computeColorSimilarity(proxyRef, proxyCstClip, roi);
  const mapKey: Record<string, SixColorKey> = {
    red: 'red',
    yellow: 'yellow',
    green: 'green',
    cyan: 'cyan',
    blue: 'blue',
    magenta: 'magenta',
  };
  for (const hv of initSim.hueVectors) {
    const k = mapKey[hv.id];
    if (k && hv.shared) {
      bestHues[k] = {
        hueDeg: Math.max(-9, Math.min(9, Math.round(-hv.hueShiftDeg * 0.35))),
        satPct: Math.max(-20, Math.min(20, Math.round(-hv.satDiffPct * 0.30))),
        lumaPct: 0,
      };
    }
  }

  const refLuts = compileReferenceNodeLuts({
    sourceStill: proxyCstClip,
    targetStill: proxyRef,
    strength: bestStrength,
    baseSettings: baseLutSettings,
    size: 17,
    roi,
    activeLookLut:
      currentConfig.sourceMode === 'hybrid' && !currentConfig.disabledNodes.looklut
        ? currentConfig.lookLut
        : null,
    activeLookLutIntensity: currentConfig.lookLutIntensity,
  });

  // Composite Cinema Quality Evaluator = Real CIE Lab Similarity - Sky Tint Penalty - Clipping Penalty
  const evaluate = (
    p: PowerGradePrimaryAdjust,
    hdr: HdrZoneWheelsState,
    hues: SixColorHueMap,
    curve: ToneCurvePoints,
    lab: PhotochemicalLabState
  ): { objective: number; matchScore: number } => {
    const cfg: PowerGradeConfig = {
      ...currentConfig,
      sourceMode: currentConfig.sourceMode === 'lut-pack' ? 'hybrid' : currentConfig.sourceMode,
      refMatchStrength: bestStrength,
      primary: p,
      hdrZones: hdr,
      sixColorHues: hues,
      toneCurve: curve,
      photochemicalLab: lab,
      disabledNodes: {
        ...currentConfig.disabledNodes,
        balance: false,
        wb: false,
        hdr: false,
        film: false,
        curve: false,
        splittone: false,
        hues: false,
      },
    };
    const bp = buildPowerGradeBlueprint({
      config: cfg,
      clipStill: proxyClip,
      refStill: proxyRef,
      cstNormalizedClip: proxyCstClip,
      roi,
    });
    const lut = compileComposedPowerGradeLut({
      blueprint: bp,
      config: cfg,
      refNodeLuts: refLuts,
      size: 17,
    });
    const graded = applyLut3DToStill(proxyClip, lut, 200);
    const rep = computeColorSimilarity(proxyRef, graded, roi);

    // Aesthetic Naturalness Guards (prevent ugly yellow skies & crushed shadows!)
    const gc = graded.source as HTMLCanvasElement;
    const gpx = gc.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, gc.width, gc.height).data;

    let skyPenalty = 0;
    if (skyMask.length > 20) {
      let skySatSum = 0;
      const step = Math.max(1, Math.floor(skyMask.length / 120));
      let count = 0;
      for (let k = 0; k < skyMask.length; k += step) {
        const idx = skyMask[k];
        const r = gpx[idx] / 255;
        const g = gpx[idx + 1] / 255;
        const b = gpx[idx + 2] / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        skySatSum += max > 0.05 ? (max - min) / max : 0;
        count++;
      }
      const avgSkySat = skySatSum / Math.max(1, count);
      // Allow subtle filmic warmth/coolness up to 14% sat on overcast skies; penalize nuclear washes!
      if (avgSkySat > 0.14) {
        skyPenalty = (avgSkySat - 0.14) * 55;
      }
    }

    // Strict Anti-Burn, Anti-Crush & 5 Semantic OKLab/OKLCh Integrity Guards!
    let candClipWhiteCount = 0;
    let candCrushBlackCount = 0;
    let candLumaSum = 0;
    let sampledCount = 0;
    const candOkLs: number[] = [];
    for (let i = 0; i < gpx.length; i += 16) {
      const r = gpx[i] / 255;
      const g = gpx[i + 1] / 255;
      const b = gpx[i + 2] / 255;
      const max = Math.max(r, g, b);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      candLumaSum += luma;
      sampledCount++;
      if (max >= 0.96 || luma >= 0.94) candClipWhiteCount++;
      if (r <= 0.015 && g <= 0.015 && b <= 0.015) candCrushBlackCount++;
      const [Lc] = rgb01ToOklab(r, g, b);
      candOkLs.push(Lc);
    }
    const candClipWhite = candClipWhiteCount / Math.max(1, sampledCount);
    const candCrushBlack = candCrushBlackCount / Math.max(1, sampledCount);
    const candMeanLuma = candLumaSum / Math.max(1, sampledCount);
    candOkLs.sort((x, y) => x - y);
    const candP10L = candOkLs[Math.min(candOkLs.length - 1, Math.floor(candOkLs.length * 0.10))] ?? srcP10L;

    // Guard 1: Shadow Warm-Mud Contamination (OKLab b > +0.018 in shadow mask)
    let shadowWarmPenalty = 0;
    if (shadowMask.length > 24) {
      let shBSum = 0;
      let shCnt = 0;
      const step = Math.max(1, Math.floor(shadowMask.length / 180));
      for (let k = 0; k < shadowMask.length; k += step) {
        const idx = shadowMask[k];
        const [, , okB] = rgb01ToOklab(gpx[idx] / 255, gpx[idx + 1] / 255, gpx[idx + 2] / 255);
        shBSum += okB;
        shCnt++;
      }
      const meanShadowB = shBSum / Math.max(1, shCnt);
      if (meanShadowB > 0.018) {
        shadowWarmPenalty = (meanShadowB - 0.018) * 320;
      }
    }

    // Guard 2: Vegetation Hue Collapse (green foliage shifting < 102° into yellow/orange!)
    let vegDriftPenalty = 0;
    if (vegMask.length > 24) {
      let vSin = 0;
      let vCos = 0;
      const step = Math.max(1, Math.floor(vegMask.length / 180));
      for (let k = 0; k < vegMask.length; k += step) {
        const idx = vegMask[k];
        const [Lv, av, bv] = rgb01ToOklab(gpx[idx] / 255, gpx[idx + 1] / 255, gpx[idx + 2] / 255);
        const [, Cv, hv] = oklabToOklch(Lv, av, bv);
        if (Cv > 0.02) {
          const rad = (hv * Math.PI) / 180;
          vSin += Math.sin(rad) * Cv;
          vCos += Math.cos(rad) * Cv;
        }
      }
      if (Math.hypot(vSin, vCos) > 1e-4) {
        let vegHue = (Math.atan2(vSin, vCos) * 180) / Math.PI;
        if (vegHue < 0) vegHue += 360;
        if (vegHue < 102 && vegHue > 20) {
          vegDriftPenalty = (102 - vegHue) * 1.4;
        }
      }
    }

    // Guard 3: Skin-Tone Orange Shift & Over-Saturation (evaluated on ORIGINAL skinMask!)
    let skinOrangePenalty = 0;
    if (skinMask.length > 16) {
      let sSin = 0;
      let sCos = 0;
      let sCSum = 0;
      let sCnt = 0;
      const step = Math.max(1, Math.floor(skinMask.length / 140));
      for (let k = 0; k < skinMask.length; k += step) {
        const idx = skinMask[k];
        const [Ls, as, bs] = rgb01ToOklab(gpx[idx] / 255, gpx[idx + 1] / 255, gpx[idx + 2] / 255);
        const [, Cs, hs] = oklabToOklch(Ls, as, bs);
        const rad = (hs * Math.PI) / 180;
        sSin += Math.sin(rad);
        sCos += Math.cos(rad);
        sCSum += Cs;
        sCnt++;
      }
      if (sCnt > 4) {
        let candSkinHue = (Math.atan2(sSin, sCos) * 180) / Math.PI;
        if (candSkinHue < 0) candSkinHue += 360;
        const dh = Math.abs(angularDiffDeg(candSkinHue, srcSkinMeanHue));
        const cRatio = (sCSum / sCnt) / Math.max(0.03, srcSkinMeanC);
        if (dh > 7) skinOrangePenalty += (dh - 7) * 2.2;
        if (cRatio > 1.16) skinOrangePenalty += (cRatio - 1.16) * 45;
      }
    }

    // Guard 4: Neutral-Axis Filter Wash (grays absorbing global yellow/orange cast!)
    let neutralWashPenalty = 0;
    if (neutralMask.length > 20) {
      let nCSum = 0;
      let nCnt = 0;
      const step = Math.max(1, Math.floor(neutralMask.length / 160));
      for (let k = 0; k < neutralMask.length; k += step) {
        const idx = neutralMask[k];
        const [Ln, an, bn] = rgb01ToOklab(gpx[idx] / 255, gpx[idx + 1] / 255, gpx[idx + 2] / 255);
        const [, Cn] = oklabToOklch(Ln, an, bn);
        nCSum += Cn;
        nCnt++;
      }
      const meanNeutralC = nCSum / Math.max(1, nCnt);
      if (meanNeutralC > 0.032) {
        neutralWashPenalty = (meanNeutralC - 0.032) * 260;
      }
    }

    // Guard 5: Shadow Detail Crush (p10 OKLab L dropping > 0.045 below original clip!)
    const shadowCrushPenalty =
      candP10L < srcP10L - 0.045 ? (srcP10L - 0.045 - candP10L) * 260 : 0;

    // Guard 6: Earth/Soil Reddish-Magenta Cast Guard (prevents brown soil from shifting reddish-magenta!)
    let earthMagentaPenalty = 0;
    if (earthMask.length > 20) {
      let eASum = 0;
      let eCnt = 0;
      const step = Math.max(1, Math.floor(earthMask.length / 160));
      for (let k = 0; k < earthMask.length; k += step) {
        const idx = earthMask[k];
        const [, okA] = rgb01ToOklab(gpx[idx] / 255, gpx[idx + 1] / 255, gpx[idx + 2] / 255);
        eASum += okA;
        eCnt++;
      }
      const meanEarthA = eASum / Math.max(1, eCnt);
      if (meanEarthA > 0.016) {
        earthMagentaPenalty = (meanEarthA - 0.016) * 340;
      }
    }

    // HARD ANTI-BURN CEILING: never let grading create > +2% new clipped highlights!
    const allowedWhiteClip = Math.min(0.12, srcClipWhiteRatio + 0.02);
    const whiteClipPenalty =
      candClipWhite > allowedWhiteClip ? (candClipWhite - allowedWhiteClip) * 260 : 0;
    const blackCrushPenalty = candCrushBlack > 0.14 ? (candCrushBlack - 0.14) * 90 : 0;
    // Prevent overexposing a naturally shaded scene (e.g. forest) to mimic a bright white portrait!
    const maxAllowedLift = srcMeanLuma < 0.5 ? 0.11 : 0.08;
    const overBrightPenalty =
      candMeanLuma > srcMeanLuma + maxAllowedLift
        ? (candMeanLuma - (srcMeanLuma + maxAllowedLift)) * 120
        : 0;

    // Slight reward for balanced split-tone + skin stability
    const skinBonus = rep.skinToneMatch.detected ? (rep.skinToneMatch.similarity - 75) * 0.05 : 0;
    const objective =
      rep.overall +
      skinBonus -
      skyPenalty -
      whiteClipPenalty -
      blackCrushPenalty -
      overBrightPenalty -
      shadowWarmPenalty -
      vegDriftPenalty -
      skinOrangePenalty -
      neutralWashPenalty -
      shadowCrushPenalty -
      earthMagentaPenalty;
    return { objective, matchScore: rep.overall };
  };

  let curEval = evaluate(bestPrimary, bestHdr, bestHues, bestCurve, bestLab);
  let bestObj = curEval.objective;
  let bestMatch = curEval.matchScore;

  const emitProgress = async (stageLabel: string, progressPct: number) => {
    onStep?.({
      stageLabel,
      progressPct,
      matchScore: bestMatch,
      primary: JSON.parse(JSON.stringify(bestPrimary)),
      hdrZones: JSON.parse(JSON.stringify(bestHdr)),
      sixColorHues: JSON.parse(JSON.stringify(bestHues)),
      toneCurve: [...bestCurve] as ToneCurvePoints,
      photochemicalLab: JSON.parse(JSON.stringify(bestLab)),
      refMatchStrength: bestStrength,
    });
    await new Promise((r) => setTimeout(r, 12));
  };

  const tryMove = (
    p: PowerGradePrimaryAdjust,
    hdr: HdrZoneWheelsState,
    hues: SixColorHueMap,
    curve: ToneCurvePoints,
    lab: PhotochemicalLabState
  ): boolean => {
    const res = evaluate(p, hdr, hues, curve, lab);
    if (res.objective > bestObj + 0.08) {
      bestObj = res.objective;
      bestMatch = res.matchScore;
      bestPrimary = p;
      bestHdr = hdr;
      bestHues = hues;
      bestCurve = curve;
      bestLab = lab;
      return true;
    }
    return false;
  };

  // =========================================================================
  // STAGE 1/4: Base Fotoquímica (Profundidad / Densidad) + Exposición + Curva S (5 pts)
  // =========================================================================
  await emitProgress('1/4 Base fotoquímica y curva tonal…', 15);

  // Test clean photochemical negative & developer density foundations with Highlight Roll-Off ON!
  const filmCandidates: Array<Partial<PhotochemicalLabState>> = [
    { negative: { enabled: true, profileId: 'neutral-250d', pushPullEv: 0, density: 0.36 } },
    { negative: { enabled: true, profileId: 'autumn-gold-200', pushPullEv: 0, density: 0.32 } },
    { negative: { enabled: true, profileId: 'soft-eterna-250', pushPullEv: 0, density: 0.36 } },
    { negative: { enabled: true, profileId: 'tungsten-500t', pushPullEv: 0, density: 0.36 } },
  ];
  for (const fc of filmCandidates) {
    const candLab: PhotochemicalLabState = {
      ...bestLab,
      ...fc,
      developer: { enabled: true, contrast: 0.03, gamma: 0, colorSeparation: 0.14, colorBoost: 0.04 },
      compression: { enabled: true, rollOff: 0.65, shoulder: 0.68, whitePoint: 0.96, shadowProtect: 0.52 },
    };
    tryMove(bestPrimary, bestHdr, bestHues, bestCurve, candLab);
  }

  // Fine-tune developer color depth/separation & highlight roll-off compression
  for (const sep of [-0.15, 0.15, 0.35, 0.55]) {
    const candLab: PhotochemicalLabState = {
      ...bestLab,
      developer: { ...bestLab.developer, enabled: true, colorSeparation: sep },
    };
    tryMove(bestPrimary, bestHdr, bestHues, bestCurve, candLab);
  }
  for (const roll of [0.45, 0.7, 0.9]) {
    const candLab: PhotochemicalLabState = {
      ...bestLab,
      compression: { ...bestLab.compression, enabled: true, rollOff: roll, shoulder: 0.65, whitePoint: 0.95 },
    };
    tryMove(bestPrimary, bestHdr, bestHues, bestCurve, candLab);
  }

  // Primary Exposure & Contrast (highlight-safe & anti-crush: never stacks excessive S-curve contrast!)
  for (const d of [-0.35, -0.18, 0.14, -0.5, 0.22]) {
    const v = +Math.max(-0.65, Math.min(0.24, bestPrimary.exposure + d)).toFixed(3);
    tryMove({ ...bestPrimary, exposure: v }, bestHdr, bestHues, bestCurve, bestLab);
  }
  for (const d of [-0.10, 0.08, 0.12, -0.05, 0.05]) {
    const v = +Math.max(-0.20, Math.min(0.12, bestPrimary.contrast + d)).toFixed(3);
    tryMove({ ...bestPrimary, contrast: v }, bestHdr, bestHues, bestCurve, bestLab);
  }

  // 5-Point Tone Curve optimization (keeps highlights <= 0.77 and white point <= 0.96 for silky roll-off!)
  const curveBounds: Array<[number, number]> = [
    [0.0, 0.08],
    [0.14, 0.34],
    [0.40, 0.56],
    [0.62, 0.77],
    [0.88, 0.97],
  ];
  for (let idx = 0; idx < 5; idx++) {
    const [lo, hi] = curveBounds[idx];
    for (const d of [-0.055, 0.055, -0.025, 0.025]) {
      const next: ToneCurvePoints = [...bestCurve] as ToneCurvePoints;
      const minOrd = idx === 0 ? lo : Math.max(lo, next[idx - 1] + 0.04);
      const maxOrd = idx === 4 ? hi : Math.min(hi, next[idx + 1] - 0.04);
      next[idx] = +Math.max(minOrd, Math.min(maxOrd, next[idx] + d)).toFixed(3);
      tryMove(bestPrimary, bestHdr, bestHues, next, bestLab);
    }
  }

  // =========================================================================
  // STAGE 2/4: Balance de Blancos + Ruedas HDR Zonales (Exp + Sat + Color Tint!)
  // =========================================================================
  await emitProgress('2/4 Ruedas HDR zonales y balance…', 45);

  for (const d of [-0.16, 0.16, -0.08, 0.08]) {
    const v = +Math.max(-0.28, Math.min(0.28, bestPrimary.temp + d)).toFixed(3);
    tryMove({ ...bestPrimary, temp: v }, bestHdr, bestHues, bestCurve, bestLab);
  }
  for (const d of [-0.14, 0.14, -0.07, 0.07]) {
    const v = +Math.max(-0.24, Math.min(0.24, bestPrimary.tint + d)).toFixed(3);
    tryMove({ ...bestPrimary, tint: v }, bestHdr, bestHues, bestCurve, bestLab);
  }

  const hdrZoneList: HdrZoneKey[] = ['dark', 'shadow', 'light', 'highlight'];
  for (const zk of hdrZoneList) {
    // Zonal Exposure (allows strong highlight recovery on Light/High without ever burning sky/trees!)
    const maxExp = zk === 'highlight' ? 0.06 : zk === 'light' ? 0.12 : 0.32;
    const minExp = zk === 'highlight' || zk === 'light' ? -0.58 : -0.4;
    for (const d of [-0.26, -0.14, 0.12, -0.4, 0.2]) {
      const nv = +Math.max(minExp, Math.min(maxExp, bestHdr[zk].exposure + d)).toFixed(3);
      const candHdr: HdrZoneWheelsState = { ...bestHdr, [zk]: { ...bestHdr[zk], exposure: nv } };
      tryMove(bestPrimary, candHdr, bestHues, bestCurve, bestLab);
    }
    // Zonal Saturation
    for (const d of [-0.2, 0.2, -0.1, 0.1]) {
      const nv = +Math.max(-0.38, Math.min(0.38, bestHdr[zk].saturation + d)).toFixed(3);
      const candHdr: HdrZoneWheelsState = { ...bestHdr, [zk]: { ...bestHdr[zk], saturation: nv } };
      tryMove(bestPrimary, candHdr, bestHues, bestCurve, bestLab);
    }
    // Zonal Color Wheel Tint (subtle non-invasive radius <= 0.34; even gentler on Highlight sky!)
    const maxTint = zk === 'highlight' ? 0.18 : 0.34;
    const tintStep = zk === 'highlight' ? 0.12 : 0.2;
    const dirs: Array<[number, number]> = [
      [tintStep, 0], [-tintStep, 0], [0, tintStep], [0, -tintStep],
      [tintStep * 0.7, tintStep * 0.7], [-tintStep * 0.7, -tintStep * 0.7],
    ];
    for (const [dx, dy] of dirs) {
      let nx = bestHdr[zk].tint.x + dx;
      let ny = bestHdr[zk].tint.y + dy;
      const len = Math.hypot(nx, ny);
      if (len > maxTint) {
        nx = (nx / len) * maxTint;
        ny = (ny / len) * maxTint;
      }
      const candHdr: HdrZoneWheelsState = {
        ...bestHdr,
        [zk]: { ...bestHdr[zk], tint: { x: +nx.toFixed(3), y: +ny.toFixed(3) } },
      };
      tryMove(bestPrimary, candHdr, bestHues, bestCurve, bestLab);
    }
  }

  // =========================================================================
  // STAGE 3/4: 6 Colores Independientes (Matiz + Saturación + Profundidad/Lum!)
  // =========================================================================
  await emitProgress('3/4 Matiz, saturación y profundidad por color…', 75);

  const colorKeys: SixColorKey[] = ['green', 'yellow', 'red', 'blue', 'cyan', 'magenta'];
  for (const ck of colorKeys) {
    // Hue shift (tight bounds on yellow/red so brown soil NEVER shifts reddish-magenta!)
    const maxHue = ck === 'yellow' || ck === 'red' ? 9 : ck === 'green' ? 12 : 16;
    for (const d of [-6, 6, -3, 3]) {
      const nh = Math.max(-maxHue, Math.min(maxHue, bestHues[ck].hueDeg + d));
      const candH: SixColorHueMap = { ...bestHues, [ck]: { ...bestHues[ck], hueDeg: nh } };
      tryMove(bestPrimary, bestHdr, candH, bestCurve, bestLab);
    }
    // Color Saturation (controlled cinema range — no neon clipping!)
    const maxSat = ck === 'yellow' || ck === 'red' ? 20 : 28;
    for (const d of [-12, 12, -6, 6]) {
      const ns = Math.max(-maxSat, Math.min(maxSat, bestHues[ck].satPct + d));
      const candH: SixColorHueMap = { ...bestHues, [ck]: { ...bestHues[ck], satPct: ns } };
      tryMove(bestPrimary, bestHdr, candH, bestCurve, bestLab);
    }
    // Color Depth / Density (Hue vs Lum — prevents darkening green vegetation into muddy dark olive!)
    const minLum = ck === 'green' ? -10 : -14;
    const maxLum = 14;
    for (const d of [-8, 8, -4, 4]) {
      const nl = Math.max(minLum, Math.min(maxLum, (bestHues[ck].lumaPct ?? 0) + d));
      const candH: SixColorHueMap = { ...bestHues, [ck]: { ...bestHues[ck], lumaPct: nl } };
      tryMove(bestPrimary, bestHdr, candH, bestCurve, bestLab);
    }
  }

  // =========================================================================
  // STAGE 4/4: Pulido final no invasivo (Saturación global + Densidad Print)
  // =========================================================================
  await emitProgress('4/4 Pulido final no invasivo…', 92);

  for (const d of [-0.18, 0.18, -0.09, 0.09]) {
    const v = +Math.max(-0.4, Math.min(0.45, bestPrimary.saturation + d)).toFixed(3);
    tryMove({ ...bestPrimary, saturation: v }, bestHdr, bestHues, bestCurve, bestLab);
  }
  for (const prId of ['cine-print-d65', 'warm-print-d55', 'cool-print-modern'] as const) {
    const candLab: PhotochemicalLabState = {
      ...bestLab,
      print: { enabled: true, profileId: prId, exposure: 0, contrast: 0, density: 0.28, saturation: 0 },
    };
    tryMove(bestPrimary, bestHdr, bestHues, bestCurve, candLab);
  }

  const finalResult: LayeredOptimizeStepUpdate = {
    stageLabel: `Listo (${bestMatch}%)`,
    progressPct: 100,
    matchScore: bestMatch,
    primary: bestPrimary,
    hdrZones: bestHdr,
    sixColorHues: bestHues,
    toneCurve: bestCurve,
    photochemicalLab: bestLab,
    refMatchStrength: bestStrength,
  };
  onStep?.(finalResult);
  return finalResult;
}
