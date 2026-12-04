import {
  applyDwgToRec709Rgb,
  applyInputCstRgb,
  applyInputCstToDwgRgb,
  dwgIntermediateToWorkRgb,
  dwgWorkToRec709Work,
  InputColorSpaceId,
  rec709WorkToDwgWork,
  sampleLut3DTetrahedral,
  workRgbToDwgIntermediate,
  WorkingColorSpaceId,
} from './colorSpaceEngine';
import { CompiledLut3D, RgbaBuffer } from './lutGenerator';
import {
  applyPhotochemicalStagesRgb,
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from './photochemicalEngine';
import {
  applyAscCdlRgb,
  combineCdlWithUserPrimary,
  DEFAULT_PRIMARY_ADJUST,
  PowerGradePrimaryAdjust,
} from './powerGradeEngine';
import {
  applyHdrZoneWheelsRgb,
  DEFAULT_HDR_ZONES,
  DEFAULT_THREE_WAY_WHEELS,
  HdrZoneWheelsState,
} from '../components/ColorWheelsMini';
import {
  applySixColorHuesRgb,
  DEFAULT_SIX_COLOR_HUES,
  SixColorHueMap,
} from '../components/HueVectorsMini';
import {
  buildToneCurveEvaluator,
  DEFAULT_TONE_CURVE,
  isToneCurveIdentity,
  ToneCurvePoints,
} from '../components/ToneCurveEditor';
import { oklabToOklch, rgb01ToOklab } from './oklabEngine';

export type DiagnosticStageCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J';

export interface StageHistogramMetrics {
  stage: DiagnosticStageCode;
  label: string;
  domainLabel: string;
  meanRgb: [number, number, number];
  gbRatio: number; // G/B ratio (> 1.45 indicates yellow/green cast!)
  rbRatio: number; // R/B ratio
  meanL: number; // OKLab L [0..1]
  meanOkA: number; // OKLab a (negative = green!)
  meanOkB: number; // OKLab b (positive = yellow!)
  meanChroma: number; // OKLCh C
  p95Chroma: number;
  meanHueDeg: number;
  /** Fraction (%) of pixels in toxic fluorescent green-yellow zone (h 85..140°, C > 0.14) */
  fluorescentGreenYellowPct: number;
  blackClipPct: number; // % pixels with min(r,g,b) <= 0.01
  whiteClipPct: number; // % pixels with max(r,g,b) >= 0.98
  chromaClipPct: number; // % pixels where at least one channel hit 0 or 1 while another > 0.35
}

export interface StageDiagnosticOutput {
  stage: DiagnosticStageCode;
  label: string;
  domainLabel: string;
  /** Display-referred RGBA preview after this stage (if stage is in DWG, viewed through clean DWG->Rec.709 DRT!) */
  displayRgba: RgbaBuffer;
  metrics: StageHistogramMetrics;
}

export interface PipelineDiagnosticParams {
  sourceRgba: RgbaBuffer;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  customCstLut?: CompiledLut3D | null;
  primary?: PowerGradePrimaryAdjust;
  photochemicalLab?: PhotochemicalLabState;
  hdrZones?: HdrZoneWheelsState;
  toneCurve?: ToneCurvePoints;
  sixColorHues?: SixColorHueMap;
  curveLut?: CompiledLut3D | null;
  splitLut?: CompiledLut3D | null;
  huesLut?: CompiledLut3D | null;
  lookLut?: CompiledLut3D | null;
  lookLutIntensity?: number;
  /**
   * 'legacy_buggy_dwg_pivot' reproduces the old buggy DI^0.72 / non-linear matrix bug for A/B audit;
   * 'clean_color_managed' runs the mathematically exact pipeline (Scene DWG -> Display Rec.709 -> Look/Print).
   */
  pipelineMode: 'legacy_buggy_dwg_pivot' | 'clean_color_managed';
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function computeStageMetrics(
  rgba: RgbaBuffer,
  stage: DiagnosticStageCode,
  label: string,
  domainLabel: string
): StageHistogramMetrics {
  const n = rgba.width * rgba.height;
  let rSum = 0, gSum = 0, bSum = 0;
  let lSum = 0, aSum = 0, okBSum = 0, cSum = 0;
  let hSin = 0, hCos = 0;
  let fluoCnt = 0, blkClip = 0, whtClip = 0, chrClip = 0;
  const chromas = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const r = rgba.data[idx] / 255;
    const g = rgba.data[idx + 1] / 255;
    const b = rgba.data[idx + 2] / 255;
    rSum += r;
    gSum += g;
    bSum += b;

    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    if (maxC <= 0.015) blkClip++;
    if (maxC >= 0.98) whtClip++;
    if ((minC <= 0.004 && maxC >= 0.35) || (maxC >= 0.996 && minC <= 0.65)) chrClip++;

    const [L, a, okB] = rgb01ToOklab(r, g, b);
    const [, C, h] = oklabToOklch(L, a, okB);
    lSum += L;
    aSum += a;
    okBSum += okB;
    cSum += C;
    chromas[i] = C;

    if (C > 0.02) {
      const rad = (h * Math.PI) / 180;
      hSin += Math.sin(rad) * C;
      hCos += Math.cos(rad) * C;
    }
    if (C > 0.14 && h >= 85 && h <= 140 && okB > 0.09) {
      fluoCnt++;
    }
  }

  chromas.sort();
  const p95Chroma = chromas[Math.min(n - 1, Math.floor(n * 0.95))];
  let meanHueDeg = (Math.atan2(hSin, hCos) * 180) / Math.PI;
  if (meanHueDeg < 0) meanHueDeg += 360;

  const mr = rSum / Math.max(1, n);
  const mg = gSum / Math.max(1, n);
  const mb = bSum / Math.max(1, n);

  return {
    stage,
    label,
    domainLabel,
    meanRgb: [+mr.toFixed(4), +mg.toFixed(4), +mb.toFixed(4)],
    gbRatio: +(mg / Math.max(0.01, mb)).toFixed(3),
    rbRatio: +(mr / Math.max(0.01, mb)).toFixed(3),
    meanL: +(lSum / Math.max(1, n)).toFixed(4),
    meanOkA: +(aSum / Math.max(1, n)).toFixed(4),
    meanOkB: +(okBSum / Math.max(1, n)).toFixed(4),
    meanChroma: +(cSum / Math.max(1, n)).toFixed(4),
    p95Chroma: +p95Chroma.toFixed(4),
    meanHueDeg: +meanHueDeg.toFixed(1),
    fluorescentGreenYellowPct: +((fluoCnt / Math.max(1, n)) * 100).toFixed(2),
    blackClipPct: +((blkClip / Math.max(1, n)) * 100).toFixed(2),
    whiteClipPct: +((whtClip / Math.max(1, n)) * 100).toFixed(2),
    chromaClipPct: +((chrClip / Math.max(1, n)) * 100).toFixed(2),
  };
}

/**
 * Executes the entire GradeSplit color pipeline step-by-step and snapshots Stages A through J!
 * Every snapshot is converted cleanly to Display Rec.709 so visual & numeric inspection
 * pinpoints the EXACT stage introducing any cast, clipping, or color-space mismatch.
 */
export function runStageByStageDiagnostics(params: PipelineDiagnosticParams): StageDiagnosticOutput[] {
  const {
    sourceRgba,
    inputSpace,
    workingSpace,
    customCstLut = null,
    primary = DEFAULT_PRIMARY_ADJUST,
    photochemicalLab = DEFAULT_PHOTOCHEMICAL_LAB,
    hdrZones = DEFAULT_HDR_ZONES,
    toneCurve = DEFAULT_TONE_CURVE,
    sixColorHues = DEFAULT_SIX_COLOR_HUES,
    curveLut = null,
    splitLut = null,
    huesLut = null,
    lookLut = null,
    lookLutIntensity = 0.55,
    pipelineMode,
  } = params;

  const isDwg = workingSpace === 'dwg';
  const inputWasRec709 = inputSpace === 'rec709' || inputSpace === 'custom_cst_lut';
  const evalCurve = !isToneCurveIdentity(toneCurve) ? buildToneCurveEvaluator(toneCurve) : null;
  const lookMix = clamp01(lookLutIntensity);

  const neutralCdl = {
    slope: [1, 1, 1] as [number, number, number],
    offset: [0, 0, 0] as [number, number, number],
    power: [1, 1, 1] as [number, number, number],
    saturation: 1,
  };
  const expCdl = combineCdlWithUserPrimary(
    neutralCdl,
    { exposure: primary.exposure, contrast: 0, saturation: 0, temp: 0, tint: 0, wheels: DEFAULT_THREE_WAY_WHEELS },
    workingSpace
  );
  const wbCdl = combineCdlWithUserPrimary(
    neutralCdl,
    { exposure: 0, contrast: 0, saturation: 0, temp: primary.temp, tint: primary.tint, wheels: DEFAULT_THREE_WAY_WHEELS },
    workingSpace
  );
  const primaryCdl = combineCdlWithUserPrimary(
    neutralCdl,
    { ...primary, exposure: 0, temp: 0, tint: 0 },
    workingSpace
  );

  const n = sourceRgba.width * sourceRgba.height;
  // Working float RGB buffer updated sequentially through Stages A -> J
  const buf = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    buf[i * 3] = sourceRgba.data[i * 4] / 255;
    buf[i * 3 + 1] = sourceRgba.data[i * 4 + 1] / 255;
    buf[i * 3 + 2] = sourceRgba.data[i * 4 + 2] / 255;
  }

  const results: StageDiagnosticOutput[] = [];

  const captureSnapshot = (
    stage: DiagnosticStageCode,
    label: string,
    currentlyInDwg: boolean
  ) => {
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      let r = buf[i * 3];
      let g = buf[i * 3 + 1];
      let b = buf[i * 3 + 2];
      if (currentlyInDwg) {
        [r, g, b] = applyDwgToRec709Rgb(r, g, b, inputWasRec709);
      }
      out[i * 4] = Math.max(0, Math.min(255, Math.round(clamp01(r) * 255)));
      out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(clamp01(g) * 255)));
      out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(clamp01(b) * 255)));
      out[i * 4 + 3] = 255;
    }
    const rgba: RgbaBuffer = { data: out, width: sourceRgba.width, height: sourceRgba.height };
    const domainLabel = currentlyInDwg ? 'DWG Intermediate (visto en Rec.709)' : 'Display Rec.709';
    results.push({
      stage,
      label,
      domainLabel,
      displayRgba: rgba,
      metrics: computeStageMetrics(rgba, stage, label, domainLabel),
    });
  };

  const mapPixels = (fn: (r: number, g: number, b: number) => [number, number, number]) => {
    for (let i = 0; i < n; i++) {
      const [ro, go, bo] = fn(buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]);
      buf[i * 3] = clamp01(ro);
      buf[i * 3 + 1] = clamp01(go);
      buf[i * 3 + 2] = clamp01(bo);
    }
  };

  // Old buggy pivot helper (kept ONLY for legacy_buggy_dwg_pivot forensic reproduction)
  const runBuggyDwgPivot = (fn: (wr: number, wg: number, wb: number) => [number, number, number]) => {
    mapPixels((r, g, b) => {
      if (!isDwg) return fn(r, g, b);
      const [wr, wg, wb] = dwgIntermediateToWorkRgb(r, g, b);
      const [or, og, ob] = fn(wr, wg, wb);
      return workRgbToDwgIntermediate(or, og, ob);
    });
  };

  // --- STAGE A: INPUT CST ---
  mapPixels((r, g, b) =>
    isDwg
      ? applyInputCstToDwgRgb(r, g, b, inputSpace, customCstLut)
      : applyInputCstRgb(r, g, b, inputSpace, customCstLut)
  );
  captureSnapshot('A', 'A. Input CST', isDwg);

  // --- STAGE B: EXPOSURE / WHITE BALANCE (Scene-Referred DWG or Rec.709 CDL) ---
  mapPixels((r, g, b) => {
    const [r1, g1, b1] = applyAscCdlRgb(r, g, b, expCdl);
    return applyAscCdlRgb(r1, g1, b1, wbCdl);
  });
  captureSnapshot('B', 'B. Exposure / WB', isDwg);

  // --- STAGE C: PRIMARY BALANCE (Scene-Referred DWG or Rec.709 CDL) ---
  mapPixels((r, g, b) => applyAscCdlRgb(r, g, b, primaryCdl));
  captureSnapshot('C', 'C. Primary Balance', isDwg);

  // CRITICAL ARCHITECTURAL DIFFERENCE:
  // In 'clean_color_managed' mode, DWG -> Display Rec.709 DRT happens ONCE cleanly BEFORE
  // Rec.709 Display-Referred Photochemical & Creative Look LUT stages!
  // In 'legacy_buggy_dwg_pivot' mode, DWG stays in DI Log through D..I and runs Output CST at J!
  let currentlyInDwg = isDwg;
  if (pipelineMode === 'clean_color_managed' && isDwg) {
    mapPixels((r, g, b) => applyDwgToRec709Rgb(r, g, b, inputWasRec709));
    currentlyInDwg = false;
  }

  // --- STAGE D: FILM NEGATIVE ---
  if (photochemicalLab.negative.enabled) {
    const fn = (r: number, g: number, b: number) =>
      applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, negative: photochemicalLab.negative });
    if (pipelineMode === 'legacy_buggy_dwg_pivot') runBuggyDwgPivot(fn);
    else mapPixels(fn);
  }
  captureSnapshot('D', 'D. Film Negative', currentlyInDwg);

  // --- STAGE E: FILM DEVELOPER ---
  if (photochemicalLab.developer.enabled) {
    const fn = (r: number, g: number, b: number) =>
      applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, developer: photochemicalLab.developer });
    if (pipelineMode === 'legacy_buggy_dwg_pivot') runBuggyDwgPivot(fn);
    else mapPixels(fn);
  }
  captureSnapshot('E', 'E. Film Developer', currentlyInDwg);

  // --- STAGE F: FILM COMPRESSION ---
  if (photochemicalLab.compression.enabled || photochemicalLab.expand.enabled) {
    const fn = (r: number, g: number, b: number) =>
      applyPhotochemicalStagesRgb(r, g, b, {
        ...DEFAULT_PHOTOCHEMICAL_LAB,
        compression: photochemicalLab.compression,
        expand: photochemicalLab.expand,
      });
    if (pipelineMode === 'legacy_buggy_dwg_pivot') runBuggyDwgPivot(fn);
    else mapPixels(fn);
  }
  captureSnapshot('F', 'F. Film Compression', currentlyInDwg);

  // --- STAGE G: PRINT FILM ---
  if (photochemicalLab.print.enabled) {
    const fn = (r: number, g: number, b: number) =>
      applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, print: photochemicalLab.print });
    if (pipelineMode === 'legacy_buggy_dwg_pivot') runBuggyDwgPivot(fn);
    else mapPixels(fn);
  }
  captureSnapshot('G', 'G. Print Film', currentlyInDwg);

  // --- STAGE H: CMY COLOR HEAD ---
  if (photochemicalLab.cmyHead.enabled) {
    const fn = (r: number, g: number, b: number) =>
      applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, cmyHead: photochemicalLab.cmyHead });
    if (pipelineMode === 'legacy_buggy_dwg_pivot') runBuggyDwgPivot(fn);
    else mapPixels(fn);
  }
  captureSnapshot('H', 'H. Color Head (CMY)', currentlyInDwg);

  // --- STAGE I: LOOK ADJUSTMENT (HDR + Curve + Split-Tone + Look LUT + Secondary Hues) ---
  const applyLook = (r0: number, g0: number, b0: number): [number, number, number] => {
    let r = r0, g = g0, b = b0;
    [r, g, b] = applyHdrZoneWheelsRgb(r, g, b, hdrZones);
    if (curveLut) [r, g, b] = sampleLut3DTetrahedral(curveLut, r, g, b);
    if (evalCurve) {
      r = evalCurve(r);
      g = evalCurve(g);
      b = evalCurve(b);
    }
    if (splitLut) [r, g, b] = sampleLut3DTetrahedral(splitLut, r, g, b);
    if (lookLut && lookMix > 0.001) {
      if (pipelineMode === 'legacy_buggy_dwg_pivot' && isDwg) {
        const [r7, g7, b7] = dwgWorkToRec709Work(r, g, b);
        const [lr, lg, lb] = sampleLut3DTetrahedral(lookLut, r7, g7, b7);
        const [dr, dg, db] = rec709WorkToDwgWork(lr, lg, lb);
        r = r + (dr - r) * lookMix;
        g = g + (dg - g) * lookMix;
        b = b + (db - b) * lookMix;
      } else {
        const [lr, lg, lb] = sampleLut3DTetrahedral(lookLut, r, g, b);
        r = r + (lr - r) * lookMix;
        g = g + (lg - g) * lookMix;
        b = b + (lb - b) * lookMix;
      }
    }
    if (huesLut) [r, g, b] = sampleLut3DTetrahedral(huesLut, r, g, b);
    [r, g, b] = applySixColorHuesRgb(r, g, b, sixColorHues);
    return [r, g, b];
  };
  if (pipelineMode === 'legacy_buggy_dwg_pivot') runBuggyDwgPivot(applyLook);
  else mapPixels(applyLook);
  captureSnapshot('I', 'I. Look & Hues', currentlyInDwg);

  // --- STAGE J: OUTPUT CST / FINAL DISPLAY ---
  if (pipelineMode === 'legacy_buggy_dwg_pivot' && isDwg) {
    mapPixels((r, g, b) => applyDwgToRec709Rgb(r, g, b, inputWasRec709));
    currentlyInDwg = false;
  }
  captureSnapshot('J', 'J. Output Final', false);

  return results;
}
