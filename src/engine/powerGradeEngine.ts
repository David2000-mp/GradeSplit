import {
  DaVinciBridgeNodePayload,
  DaVinciBridgeSendRequest,
  DaVinciSendMode,
  LoadedStill,
  LocalLutItem,
  NormalizedROI,
} from '../types';
import {
  applyHdrZoneWheelsRgb,
  DEFAULT_HDR_ZONES,
  DEFAULT_THREE_WAY_WHEELS,
  HdrZoneWheelsState,
  isHdrZonesIdentity,
  ThreeWayWheels,
  wheelPointToRgbShift,
} from '../components/ColorWheelsMini';
import {
  buildRgbCurvesEvaluator,
  buildToneCurveEvaluator,
  DEFAULT_RGB_CURVES,
  DEFAULT_TONE_CURVE,
  isRgbCurvesIdentity,
  isToneCurveIdentity,
  normalizeRgbCurves,
  RgbCurvesState,
  ToneCurvePoints,
} from '../components/ToneCurveEditor';
import {
  applySixColorHuesRgb,
  DEFAULT_SIX_COLOR_HUES,
  isSixColorIdentity,
  SixColorHueMap,
} from '../components/HueVectorsMini';
import {
  applySelectiveCurvesInto,
  compileSelectiveCurves,
  isSelectiveCurvesIdentity,
  SelectiveCurvesState,
} from './selectiveCurvesEngine';
import {
  applyPhotochemicalStagesRgb,
  DEFAULT_PHOTOCHEMICAL_LAB,
  isPhotochemicalLabActive,
  PhotochemicalLabState,
} from './photochemicalEngine';
import { FilmTextureSettings } from './webglLutRenderer';
import { computeColorSimilarity } from './colorSimilarity';
import {
  applyDwgToRec709Rgb,
  applyInputCstRgb,
  applyInputCstToDwgRgb,
  compileDwgToRec709Lut3D,
  compileInputCstLut3D,
  getColorSpaceSpec,
  InputColorSpaceId,
  sampleLut3DTetrahedral,
  WorkingColorSpaceId,
} from './colorSpaceEngine';
import {
  applyLut3DToStill,
  CompiledLut3D,
  compileMatchLut3D,
  DEFAULT_LUT_SETTINGS,
  LutMatchSettings,
  serializeLut3DToCube,
} from './lutGenerator';

export type PowerGradeSourceMode = 'reference' | 'lut-pack' | 'hybrid';
export type PowerGradeDirection = 'match-final-to-ref' | 'clone-ref-to-final';
export type PowerGradeNodeId =
  | 'cst'
  | 'balance'
  | 'wb'
  | 'cst_out'
  | 'hdr'
  | 'film'
  | 'curve'
  | 'splittone'
  | 'hues'
  | 'looklut';

export interface PowerGradePrimaryAdjust {
  exposure: number; // -1.5 .. +1.5 stops
  contrast: number; // -0.4 .. +0.6
  temp: number; // -1 .. +1 (warm/cool)
  tint: number; // -1 .. +1 (green/magenta)
  saturation: number; // -0.6 .. +0.8
  highlights?: number; // -1 .. +1 Rec.709 highlight recovery / boost
  shadows?: number; // -1 .. +1 Rec.709 shadow recovery / depth
  wheels?: ThreeWayWheels;
}

export const DEFAULT_PRIMARY_ADJUST: PowerGradePrimaryAdjust = {
  exposure: 0,
  contrast: 0,
  temp: 0,
  tint: 0,
  saturation: 0,
  highlights: 0,
  shadows: 0,
  wheels: DEFAULT_THREE_WAY_WHEELS,
};

export interface PowerGradeNodeSpec {
  id: PowerGradeNodeId;
  index: number;
  code: string;
  label: string;
  subtitle: string;
  enabled: boolean;
  accent: string;
  params: Array<{ name: string; value: string }>;
  cubeFileName?: string;
}

export interface AscCdlValues {
  slope: [number, number, number];
  offset: [number, number, number];
  power: [number, number, number];
  saturation: number;
}

export interface PowerGradeConfig {
  name: string;
  sourceMode: PowerGradeSourceMode;
  direction: PowerGradeDirection;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  exportCubeSize: 33 | 65;
  customCstLutItem: LocalLutItem | null;
  customCstLut: CompiledLut3D | null;
  lookLutItem: LocalLutItem | null;
  lookLut: CompiledLut3D | null;
  lookLutIntensity: number; // 0 .. 1
  refMatchStrength: number; // 0 .. 1
  primary: PowerGradePrimaryAdjust;
  hdrZones?: HdrZoneWheelsState;
  toneCurve?: ToneCurvePoints;
  rgbCurves?: RgbCurvesState;
  sixColorHues?: SixColorHueMap;
  selectiveCurves?: SelectiveCurvesState;
  photochemicalLab?: PhotochemicalLabState;
  filmTexture?: FilmTextureSettings;
  disabledNodes: Partial<Record<PowerGradeNodeId, boolean>>;
}

export interface PowerGradeBlueprint {
  name: string;
  sourceMode: PowerGradeSourceMode;
  direction: PowerGradeDirection;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  exportCubeSize: 33 | 65;
  sourceStill: LoadedStill;
  targetStill: LoadedStill | null;
  lookLutItem: LocalLutItem | null;
  lookLutIntensity: number;
  cdl: AscCdlValues;
  nodes: PowerGradeNodeSpec[];
  summaryText: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function fmtSigned(v: number, digits = 2, suffix = ''): string {
  const s = v >= 0 ? `+${v.toFixed(digits)}` : v.toFixed(digits);
  return `${s}${suffix}`;
}

/** Applies ASC CDL (Slope / Offset / Power / Saturation) to normalized RGB [0..1] */
export function applyAscCdlRgb(
  r: number,
  g: number,
  b: number,
  cdl: AscCdlValues
): [number, number, number] {
  const applyCh = (v: number, s: number, o: number, p: number) => {
    const lin = Math.max(0, v * s + o);
    return clamp01(Math.pow(lin, p));
  };
  let ro = applyCh(r, cdl.slope[0], cdl.offset[0], cdl.power[0]);
  let go = applyCh(g, cdl.slope[1], cdl.offset[1], cdl.power[1]);
  let bo = applyCh(b, cdl.slope[2], cdl.offset[2], cdl.power[2]);

  if (Math.abs(cdl.saturation - 1) > 0.001) {
    const luma = 0.2126 * ro + 0.7152 * go + 0.0722 * bo;
    ro = clamp01(luma + (ro - luma) * cdl.saturation);
    go = clamp01(luma + (go - luma) * cdl.saturation);
    bo = clamp01(luma + (bo - luma) * cdl.saturation);
  }
  return [ro, go, bo];
}

/**
 * Combines automatic reference CDL (if any) with the user's live primary sliders.
 * In DaVinci Wide Gamut (DWG Intermediate), exposure uses photographic log-stop offset
 * (1 stop = 0.07329248 in DaVinci Intermediate!) for genuine cinema HDR response!
 */
/**
 * Smooth Rec.709 Highlight & Shadow Recovery (chroma-preserving luminance weights).
 * Operates directly in display Rec.709 without unnecessary Rec.709 <-> DWG round-trips!
 * - shadows (+1 opens dark detail smoothly; -1 deepens cinema blacks)
 * - highlights (-1 recovers bright specular detail smoothly; +1 boosts airy highlights)
 */
export function applyRec709ToneRecoveryRgb(
  r: number,
  g: number,
  b: number,
  shadows = 0,
  highlights = 0
): [number, number, number] {
  if (Math.abs(shadows) < 0.002 && Math.abs(highlights) < 0.002) {
    return [r, g, b];
  }
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (Y < 1e-5) return [r, g, b];

  // Smooth C1 luminance masks anchored to Rec.709 shadows (0..0.45) and highlights (0.55..1.0)
  const shMask = Math.pow(Math.max(0, 1 - Y / 0.52), 2.1) * Math.min(1, Y * 9.0);
  const hiMask = Math.pow(Math.max(0, (Y - 0.46) / 0.54), 1.85);

  const deltaY = shadows * 0.26 * shMask + highlights * 0.24 * hiMask;
  const targetY = clamp01(Y + deltaY);
  const ratio = targetY / Math.max(Y, 1e-5);

  // Scale RGB uniformly to preserve Rec.709 hue, with gentle highlight shoulder protection
  let ro = r * ratio;
  let go = g * ratio;
  let bo = b * ratio;
  const peak = Math.max(ro, go, bo);
  if (peak > 1) {
    const sc = 1 / peak;
    ro *= sc;
    go *= sc;
    bo *= sc;
  }
  return [clamp01(ro), clamp01(go), clamp01(bo)];
}

export function combineCdlWithUserPrimary(
  base: AscCdlValues,
  user: PowerGradePrimaryAdjust,
  workingSpace: WorkingColorSpaceId
): AscCdlValues {
  const wheels = user.wheels ?? DEFAULT_THREE_WAY_WHEELS;
  const [liftR, liftG, liftB] = wheelPointToRgbShift(wheels.lift);
  const [gamR, gamG, gamB] = wheelPointToRgbShift(wheels.gamma);
  const [gainR, gainG, gainB] = wheelPointToRgbShift(wheels.gain);
  const [offR, offG, offB] = wheelPointToRgbShift(wheels.offset ?? { x: 0, y: 0 });
  const liftLuma = wheels.liftLuma ?? 0;
  const gammaLuma = wheels.gammaLuma ?? 0;
  const gainLuma = wheels.gainLuma ?? 0;
  const offsetLuma = wheels.offsetLuma ?? 0;

  if (workingSpace === 'dwg') {
    // Photographic stop shift in DaVinci Intermediate (exact 0.07329248 per stop)
    const expOff = user.exposure * 0.07329248;
    const tempOff = user.temp * 0.028;
    const tintOff = user.tint * 0.022;
    // Contrast around DaVinci Intermediate 18% middle gray pivot (0.336)
    const cMul = 1 + user.contrast * 0.7;
    const cOff = (1 - cMul) * 0.336;
    const gainLumaMul = Math.pow(2, gainLuma * 0.75);
    const liftOffMaster = liftLuma * 0.14;
    const masterOffLuma = offsetLuma * 0.16;
    const gammaLumaMul = Math.pow(2, -gammaLuma * 0.7);

    const slope: [number, number, number] = [
      +clamp(base.slope[0] * cMul * gainLumaMul * (1 + gainR * 0.22), 0.35, 2.5).toFixed(4),
      +clamp(base.slope[1] * cMul * gainLumaMul * (1 + gainG * 0.22), 0.35, 2.5).toFixed(4),
      +clamp(base.slope[2] * cMul * gainLumaMul * (1 + gainB * 0.22), 0.35, 2.5).toFixed(4),
    ];
    const offset: [number, number, number] = [
      +clamp(base.offset[0] + expOff + cOff + tempOff + tintOff * 0.35 + liftR * 0.065 + offR * 0.09 + liftOffMaster + masterOffLuma, -0.4, 0.4).toFixed(4),
      +clamp(base.offset[1] + expOff + cOff - tintOff * 0.7 + liftG * 0.065 + offG * 0.09 + liftOffMaster + masterOffLuma, -0.4, 0.4).toFixed(4),
      +clamp(base.offset[2] + expOff + cOff - tempOff + tintOff * 0.35 + liftB * 0.065 + offB * 0.09 + liftOffMaster + masterOffLuma, -0.4, 0.4).toFixed(4),
    ];
    const power: [number, number, number] = [
      +clamp(base.power[0] * gammaLumaMul * (1 - gamR * 0.24), 0.5, 1.8).toFixed(4),
      +clamp(base.power[1] * gammaLumaMul * (1 - gamG * 0.24), 0.5, 1.8).toFixed(4),
      +clamp(base.power[2] * gammaLumaMul * (1 - gamB * 0.24), 0.5, 1.8).toFixed(4),
    ];
    const saturation = +clamp(base.saturation * (1 + user.saturation), 0, 2.0).toFixed(3);
    return { slope, offset, power, saturation };
  }

  // Standard Rec.709 display-space CDL (with 4-Way Lift/Gamma/Gain/Offset + Master Luma rings)
  const expMul = Math.pow(2, user.exposure * 0.65);
  const tempR = 1 + user.temp * 0.14;
  const tempB = 1 - user.temp * 0.14;
  const tintG = 1 - user.tint * 0.12;
  const tintRB = 1 + user.tint * 0.05;

  const cMul = 1 + user.contrast * 0.65;
  const cOff = (1 - cMul) * 0.42;
  const gainLumaMul = Math.pow(2, gainLuma * 0.8);
  const liftOffMaster = liftLuma * 0.16;
  const masterOffLuma = offsetLuma * 0.18;
  const gammaLumaMul = Math.pow(2, -gammaLuma * 0.8);

  const slope: [number, number, number] = [
    +clamp(base.slope[0] * expMul * tempR * tintRB * cMul * gainLumaMul * (1 + gainR * 0.26), 0.3, 2.6).toFixed(4),
    +clamp(base.slope[1] * expMul * tintG * cMul * gainLumaMul * (1 + gainG * 0.26), 0.3, 2.6).toFixed(4),
    +clamp(base.slope[2] * expMul * tempB * tintRB * cMul * gainLumaMul * (1 + gainB * 0.26), 0.3, 2.6).toFixed(4),
  ];
  const offset: [number, number, number] = [
    +clamp(base.offset[0] + cOff * 0.45 + liftR * 0.08 + offR * 0.11 + liftOffMaster + masterOffLuma, -0.35, 0.35).toFixed(4),
    +clamp(base.offset[1] + cOff * 0.45 + liftG * 0.08 + offG * 0.11 + liftOffMaster + masterOffLuma, -0.35, 0.35).toFixed(4),
    +clamp(base.offset[2] + cOff * 0.45 + liftB * 0.08 + offB * 0.11 + liftOffMaster + masterOffLuma, -0.35, 0.35).toFixed(4),
  ];
  const powerScale = clamp(1 + user.contrast * 0.22, 0.72, 1.38) * gammaLumaMul;
  const power: [number, number, number] = [
    +clamp(base.power[0] * powerScale * (1 - gamR * 0.28), 0.48, 1.9).toFixed(4),
    +clamp(base.power[1] * powerScale * (1 - gamG * 0.28), 0.48, 1.9).toFixed(4),
    +clamp(base.power[2] * powerScale * (1 - gamB * 0.28), 0.48, 1.9).toFixed(4),
  ];
  const saturation = +clamp(base.saturation * (1 + user.saturation), 0, 2.0).toFixed(3);

  return { slope, offset, power, saturation };
}

/**
 * Computes the complete DaVinci Resolve PowerGrade blueprint:
 * - Standard Rec.709 mode (6 nodes): 01 CST -> 02 BALANCE -> 03 CURVA -> 04 SPLIT -> 05 MATICES -> 06 LOOK LUT
 * - Pro DaVinci Wide Gamut (DWG) mode (7 nodes):
 *   01 CST_IN (-> DWG) -> 02 BALANCE (en DWG) -> 03 CST_OUT (DWG -> Rec.709 DRT) -> 04 CURVA -> 05 SPLIT -> 06 MATICES -> 07 LOOK LUT
 */
export function buildPowerGradeBlueprint(params: {
  config: PowerGradeConfig;
  clipStill: LoadedStill;
  refStill: LoadedStill | null;
  cstNormalizedClip?: LoadedStill | null;
  roi?: NormalizedROI | null;
}): PowerGradeBlueprint {
  const { config, clipStill, refStill, cstNormalizedClip, roi } = params;
  const spaceSpec = getColorSpaceSpec(config.inputSpace);
  const isDwg = config.workingSpace === 'dwg';
  const hasRefMatch =
    (config.sourceMode === 'reference' || config.sourceMode === 'hybrid') && Boolean(refStill);

  const analysisSource =
    hasRefMatch && refStill
      ? config.direction === 'clone-ref-to-final'
        ? refStill
        : cstNormalizedClip ?? clipStill
      : cstNormalizedClip ?? clipStill;
  const analysisTarget =
    hasRefMatch && refStill
      ? config.direction === 'clone-ref-to-final'
        ? cstNormalizedClip ?? clipStill
        : refStill
      : null;

  let baseCdl: AscCdlValues = {
    slope: [1, 1, 1],
    offset: [0, 0, 0],
    power: [1, 1, 1],
    saturation: 1,
  };

  let resolveTemp = Math.round(config.primary.temp * 450);
  let resolveTint = +(config.primary.tint * 18).toFixed(1);
  let resolveContrast = +(1 + config.primary.contrast * 0.5).toFixed(2);
  let resolvePivot = isDwg ? 0.336 : 0.435;
  let curveParams: Array<{ name: string; value: string }> = [
    { name: 'Tipo', value: 'Curva Y suave cinematográfica' },
    { name: 'Contraste', value: resolveContrast.toFixed(2) },
  ];
  let splitParams: Array<{ name: string; value: string }> = [
    { name: 'Sombras / Altas', value: 'Neutro (editable en DaVinci)' },
  ];
  let hueParams: Array<{ name: string; value: string }> = [
    { name: 'Protección de Piel', value: 'Activa (Cono 40° Lab)' },
  ];

  if (hasRefMatch && analysisTarget) {
    const rep = computeColorSimilarity(analysisSource, analysisTarget, roi);
    const scale = clamp(config.refMatchStrength, 0.1, 1);

    const dA = rep.tintDeltaA * scale * 0.45;
    const dB = rep.tempDeltaB * scale * 0.45;

    resolveContrast = +clamp(
      1 + (rep.contrastDelta / 95) * scale + config.primary.contrast * 0.5,
      0.72,
      1.45
    ).toFixed(2);
    resolvePivot = isDwg
      ? 0.336
      : +clamp(0.435 + (rep.finalLook.blackPoint - rep.refLook.blackPoint) * 0.004, 0.3, 0.6).toFixed(3);
    resolveTemp = Math.round(clamp(dB * 48 + config.primary.temp * 450, -950, 950));
    resolveTint = +clamp(dA * 1.4 + config.primary.tint * 18, -35, 35).toFixed(1);

    // Keep Node 02 BALANCE_CDL strictly user-controlled (neutral baseCdl) so it NEVER
    // double-stacks color shifts with the sequential Reference Match nodes (04 Curva / 05 Split / 06 Matices)!
    curveParams = [
      { name: 'Punto Negro', value: `${fmtSigned(rep.blackPointDelta, 1, ' L*')} (Obj ${rep.finalLook.blackPoint})` },
      { name: 'Medios (Gamma)', value: fmtSigned(rep.exposureDeltaL, 1, ' L*') },
      { name: 'Altas Luces', value: `${fmtSigned(rep.whitePointDelta, 1, ' L*')} (Obj ${rep.finalLook.whitePoint})` },
      { name: 'Estilo', value: rep.finalLook.contrastStyle },
    ];

    splitParams = [
      { name: 'Sombras (Lift)', value: `${rep.zones.shadows.tintNote} (${fmtSigned(rep.zones.shadows.lumaDiff, 1, ' L*')})` },
      { name: 'Medios (Gamma)', value: `${rep.zones.midtones.tintNote} (ΔE ${rep.zones.midtones.deltaE})` },
      { name: 'Altas (Gain)', value: `${rep.zones.highlights.tintNote} (ΔE ${rep.zones.highlights.deltaE})` },
      { name: 'ADN Split-Tone', value: rep.finalLook.splitToneLabel },
    ];

    const sharedHues = rep.hueVectors
      .filter((h) => h.shared)
      .slice(0, 4)
      .map((h) => ({
        name: h.label,
        value: `Matiz ${h.hueShiftDeg >= 0 ? '+' : ''}${h.hueShiftDeg}° · Sat ${h.satDiffPct >= 0 ? '+' : ''}${h.satDiffPct}%`,
      }));
    hueParams =
      sharedHues.length > 0
        ? sharedHues
        : [{ name: 'Armonía Cromática', value: 'Matriz 2×2 Optimal Transport + Piel' }];
  }

  const finalCdl = combineCdlWithUserPrimary(baseCdl, config.primary, config.workingSpace);
  // Split primary Exposure/Contrast/Sat CDL vs pure White Balance (Temp/Tint) CDL for clean layered control!
  const expContrastCdl = combineCdlWithUserPrimary(
    baseCdl,
    { ...config.primary, temp: 0, tint: 0 },
    config.workingSpace
  );
  const wbOnlyCdl = combineCdlWithUserPrimary(
    { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1 },
    {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temp: config.primary.temp,
      tint: config.primary.tint,
      wheels: DEFAULT_THREE_WAY_WHEELS,
    },
    config.workingSpace
  );

  const cstActive = (isDwg || config.inputSpace !== 'rec709') && !config.disabledNodes.cst;
  const cstOutActive = isDwg && !config.disabledNodes.cst_out;
  const wbEdited = Math.abs(config.primary.temp) > 0.005 || Math.abs(config.primary.tint) > 0.005;
  const hdrEdited = !isHdrZonesIdentity(config.hdrZones);
  const filmActive = isPhotochemicalLabActive(config.photochemicalLab);
  const refNodesActive = hasRefMatch;
  const customCurveEdited = !isRgbCurvesIdentity(normalizeRgbCurves(config.toneCurve, config.rgbCurves));
  const customHuesEdited =
    Boolean(config.sixColorHues && !isSixColorIdentity(config.sixColorHues)) ||
    Boolean(config.selectiveCurves && !isSelectiveCurvesIdentity(config.selectiveCurves));
  const lookLutActive = Boolean(config.lookLut && config.lookLutItem) && !config.disabledNodes.looklut;

  const rawNodes: Array<Omit<PowerGradeNodeSpec, 'index' | 'code'>> = [
    {
      id: 'cst',
      label: 'CST_IN',
      subtitle: isDwg
        ? `${spaceSpec.shortLabel} → DWG`
        : config.inputSpace === 'rec709'
          ? 'Rec.709 (Bypass)'
          : config.inputSpace === 'custom_cst_lut' && config.customCstLutItem
            ? `LUT: ${config.customCstLutItem.name}`
            : `${spaceSpec.shortLabel} → 709`,
      enabled: cstActive,
      accent: '#7aa9d6',
      cubeFileName: isDwg
        ? `01_CST_${config.inputSpace}_a_DWG.cube`
        : config.inputSpace !== 'rec709'
          ? `01_CST_${config.inputSpace}_Rec709.cube`
          : undefined,
      params: [
        { name: 'Espacio Entrada', value: spaceSpec.resolveInputSpace },
        { name: 'Gamma Entrada', value: spaceSpec.resolveInputGamma },
        {
          name: 'Espacio Destino',
          value: isDwg ? 'DaVinci Wide Gamut / Intermediate' : 'Rec.709 / Gamma 2.4',
        },
        { name: 'Colorimetría', value: 'Matriz CIE XYZ D65 exacta' },
      ],
    },
    {
      id: 'balance',
      label: 'EXP_CON',
      subtitle: 'Capa 1: Exposición, Contraste y L/G/G',
      enabled: !config.disabledNodes.balance,
      accent: '#e2e2e2',
      params: [
        { name: 'Exposición', value: fmtSigned(config.primary.exposure, 2, ' EV') },
        { name: 'Contraste', value: `${resolveContrast.toFixed(2)} (Pivot ${resolvePivot})` },
        { name: 'Saturación', value: `${Math.round(expContrastCdl.saturation * 100)}%` },
        { name: 'CDL Slope', value: expContrastCdl.slope.map((n) => n.toFixed(2)).join('/') },
      ],
    },
    {
      id: 'wb',
      label: 'WB_TINT',
      subtitle: wbEdited ? `Temp ${resolveTemp >= 0 ? '+' : ''}${resolveTemp} · Tint ${fmtSigned(resolveTint, 1)}` : 'Capa 2: Balance de Blancos aislado',
      enabled: wbEdited && !config.disabledNodes.wb,
      accent: '#91c9d6',
      cubeFileName: '03_WB_Balance.cube',
      params: [
        { name: 'Temperatura', value: `${resolveTemp >= 0 ? '+' : ''}${resolveTemp}` },
        { name: 'Tinte', value: fmtSigned(resolveTint, 1) },
        { name: 'CDL WB', value: wbOnlyCdl.offset.map((n) => n.toFixed(3)).join('/') },
      ],
    },
  ];

  if (isDwg) {
    rawNodes.push({
      id: 'cst_out',
      label: 'CST_OUT',
      subtitle: 'DWG → Rec.709 (DRT)',
      enabled: cstOutActive,
      accent: '#6dc4c4',
      cubeFileName: '04_CST_DWG_a_Rec709.cube',
      params: [
        { name: 'Entrada', value: 'DaVinci Wide Gamut / Intermediate' },
        { name: 'Salida', value: 'Rec.709 / Gamma 2.4 (BT.1886)' },
        { name: 'Tone Mapping', value: 'Luminance Mapping (DaVinci DRT)' },
      ],
    });
  }

  rawNodes.push(
    {
      id: 'hdr',
      label: 'HDR_ZONAS',
      subtitle: hdrEdited ? 'Capa 3: Dark · Shadow · Light · High' : 'Ruedas HDR zonales (inactivas)',
      enabled: hdrEdited && !config.disabledNodes.hdr,
      accent: '#e8b674',
      cubeFileName: '05_HDR_Zonas.cube',
      params: [
        { name: 'Dark / Shadow', value: `${fmtSigned(config.hdrZones?.dark.exposure ?? 0, 2)} / ${fmtSigned(config.hdrZones?.shadow.exposure ?? 0, 2)} EV` },
        { name: 'Light / High', value: `${fmtSigned(config.hdrZones?.light.exposure ?? 0, 2)} / ${fmtSigned(config.hdrZones?.highlight.exposure ?? 0, 2)} EV` },
        { name: 'Aislamiento', value: 'Máscaras gaussianas suaves por zona' },
      ],
    },
    {
      id: 'film',
      label: 'FILM_LAB',
      subtitle: filmActive ? 'Capa 4: Emulación Fotoquímica (Neg/Print)' : 'Fotoquímica (inactiva)',
      enabled: filmActive && !config.disabledNodes.film,
      accent: '#d6997a',
      cubeFileName: '06_Film_Fotoquimica.cube',
      params: [
        { name: 'Negativo', value: config.photochemicalLab?.negative.enabled ? config.photochemicalLab.negative.profileId : 'Off' },
        { name: 'Print Film', value: config.photochemicalLab?.print.enabled ? config.photochemicalLab.print.profileId : 'Off' },
        { name: 'CMY / Comp', value: `${config.photochemicalLab?.cmyHead.enabled ? 'CMY' : '—'} · ${config.photochemicalLab?.compression.enabled ? 'Roll-Off' : '—'}` },
      ],
    },
    {
      id: 'curve',
      label: 'CURVA_S',
      subtitle: customCurveEdited
        ? 'Capa 5: Curvas RGB (Y/R/G/B)'
        : refNodesActive
          ? 'Capa 5: Curva Y (Solo Luma)'
          : 'Curvas RGB editables',
      enabled: (refNodesActive || customCurveEdited) && !config.disabledNodes.curve,
      accent: '#9fb4c7',
      cubeFileName: '07_Curva_Tonal.cube',
      params: curveParams,
    },
    {
      id: 'splittone',
      label: 'SPLIT_TONE',
      subtitle: refNodesActive ? 'Capa 6: 3-Way Sombras / Medios / Altas' : 'Split-Toning (solo Ref)',
      enabled: refNodesActive && !config.disabledNodes.splittone,
      accent: '#e0a458',
      cubeFileName: '08_Split_Toning.cube',
      params: splitParams,
    },
    {
      id: 'hues',
      label: 'QUAL_COLOR',
      subtitle: customHuesEdited
        ? 'Capa 7: 6 Colores (Hue/Sat) + Piel'
        : refNodesActive
          ? 'Capa 7: Vectores de Color + Piel'
          : '6 Colores editables',
      enabled: (refNodesActive || customHuesEdited) && !config.disabledNodes.hues,
      accent: '#7ec48f',
      cubeFileName: '09_Matices_6Colores.cube',
      params: hueParams,
    },
    {
      id: 'looklut',
      label: 'LOOK_LUT',
      subtitle: config.lookLutItem
        ? `${config.lookLutItem.name} (${Math.round(config.lookLutIntensity * 100)}%)`
        : 'Capa 8: LUT local PC',
      enabled: lookLutActive,
      accent: '#d69ae6',
      cubeFileName: config.lookLutItem ? '10_Look_LUT.cube' : undefined,
      params: config.lookLutItem
        ? [
            { name: 'LUT Local PC', value: config.lookLutItem.name },
            { name: 'Paquete', value: config.lookLutItem.pack },
            { name: 'Intensidad', value: `${Math.round(config.lookLutIntensity * 100)}%` },
            { name: 'Interpolación', value: `Tetraédrica (${config.exportCubeSize}³)` },
          ]
        : [{ name: 'Estado', value: 'Elige un LUT en el panel izquierdo' }],
    }
  );

  const nodes: PowerGradeNodeSpec[] = rawNodes.map((n, i) => ({
    ...n,
    index: i + 1,
    code: String(i + 1).padStart(2, '0'),
  }));

  const modeDesc =
    config.sourceMode === 'reference'
      ? `Ref (${refStill?.name ?? '—'})`
      : config.sourceMode === 'lut-pack'
        ? `LUT PC (${config.lookLutItem?.name ?? '—'})`
        : `Híbrido (${refStill?.name ?? '—'} + ${config.lookLutItem?.name ?? '—'})`;

  const pipeTag = isDwg
    ? `${spaceSpec.shortLabel} → DWG → Rec.709`
    : `${spaceSpec.shortLabel} → Rec.709`;

  return {
    name: config.name.trim() || 'PowerGrade_GradeSplit',
    sourceMode: config.sourceMode,
    direction: config.direction,
    inputSpace: config.inputSpace,
    workingSpace: config.workingSpace,
    exportCubeSize: config.exportCubeSize,
    sourceStill: clipStill,
    targetStill: analysisTarget,
    lookLutItem: config.lookLutItem,
    lookLutIntensity: config.lookLutIntensity,
    cdl: finalCdl,
    nodes,
    summaryText: `${pipeTag} · ${config.exportCubeSize}³ Tetraédrico · ${modeDesc}`,
  };
}

export interface CachedReferenceNodeLuts {
  curveLut: CompiledLut3D | null;
  splitLut: CompiledLut3D | null;
  huesLut: CompiledLut3D | null;
}

export function compileReferenceNodeLuts(params: {
  sourceStill: LoadedStill;
  targetStill: LoadedStill | null;
  strength: number;
  baseSettings: LutMatchSettings;
  size: 17 | 33 | 65;
  roi?: NormalizedROI | null;
  activeLookLut?: CompiledLut3D | null;
  activeLookLutIntensity?: number;
}): CachedReferenceNodeLuts {
  const {
    sourceStill,
    targetStill,
    strength,
    baseSettings,
    size,
    roi,
    activeLookLut,
    activeLookLutIntensity = 0,
  } = params;
  if (!targetStill) {
    return { curveLut: null, splitLut: null, huesLut: null };
  }
  const st = clamp(strength, 0.05, 1);
  const common: LutMatchSettings = {
    ...DEFAULT_LUT_SETTINGS,
    ...baseSettings,
    printFilm: null, // PowerGrade has its own print node (09); never bake the Visor print into the ref nodes
    cubeSize: size === 65 ? 65 : 33,
    smoothPasses: size === 17 ? 0 : Math.max(1, baseSettings.smoothPasses),
  };

  // Closed-loop Hybrid compensation:
  // If a Local PC Look LUT is ALSO active in Hybrid mode, measure the clip WITH that Look LUT
  // already baked onto a fast 260px proxy so the Reference Match nodes correct ONLY the remaining
  // residual delta instead of double-stacking warmth/contrast on top of the Look LUT!
  let stage0: LoadedStill = sourceStill;
  if (activeLookLut && activeLookLutIntensity > 0.04) {
    const blendedLook = bakeIntensityLut(activeLookLut, activeLookLutIntensity, 17);
    stage0 = applyLut3DToStill(sourceStill, blendedLook, 260);
  }

  // TRUE SEQUENTIAL RESIDUAL COMPILATION (Zero 3x double-stacking across serial nodes!):
  // Step 1: Pure Luma Curve (stage0 -> target)
  const curveLut = compileMatchLut3D(
    stage0,
    [targetStill],
    {
      ...common,
      strength: st,
      lumaWeight: 0.82,
      colorMatrixWeight: 0,
      splitToneWeight: 0,
      hueTrimWeight: 0,
    },
    size,
    roi
  );
  const stage1 = applyLut3DToStill(stage0, curveLut, 260);

  // Step 2: Pure Neutral Split-Toning on residual (stage1 -> target)
  const splitLut = compileMatchLut3D(
    stage1,
    [targetStill],
    {
      ...common,
      strength: st,
      lumaWeight: 0,
      colorMatrixWeight: 0,
      splitToneWeight: 0.85,
      hueTrimWeight: 0,
    },
    size,
    roi
  );
  const stage2 = applyLut3DToStill(stage1, splitLut, 260);

  // Step 3: Remaining Chroma Matrix + 6-Vector Hues + Skin Protection (stage2 -> target)
  const huesLut = compileMatchLut3D(
    stage2,
    [targetStill],
    {
      ...common,
      strength: st,
      lumaWeight: 0,
      colorMatrixWeight: 0.72,
      splitToneWeight: 0,
      hueTrimWeight: 0.85,
      skinProtection: Math.max(0.72, common.skinProtection),
    },
    size,
    roi
  );

  return { curveLut, splitLut, huesLut };
}

/**
 * Composes ALL active PowerGrade nodes in exact DaVinci serial order using
 * exact CIE XYZ matrices + DaVinci Wide Gamut (when selected) + Tetrahedral LUT sampling!
 * Supports `17³` (live preview), `33³` (Resolve standard), and `65³` (Mastering ultra-precision).
 */
export function compileComposedPowerGradeLut(params: {
  blueprint: PowerGradeBlueprint;
  config: PowerGradeConfig;
  refNodeLuts: CachedReferenceNodeLuts;
  size: 17 | 33 | 65;
}): CompiledLut3D {
  const { blueprint, config, refNodeLuts, size } = params;
  const enabled = new Set(blueprint.nodes.filter((n) => n.enabled).map((n) => n.id));
  const data = new Float32Array(new ArrayBuffer(size * size * size * 3 * 4));
  const inv = 1 / (size - 1);
  const lookMix = clamp01(config.lookLutIntensity);
  const isDwg = config.workingSpace === 'dwg';
  const inputWasRec709 = config.inputSpace === 'rec709' || config.inputSpace === 'custom_cst_lut';
  const normalizedCurves = normalizeRgbCurves(config.toneCurve, config.rgbCurves);
  const hasCustomCurve = !isRgbCurvesIdentity(normalizedCurves);
  const evalRgbCurves = hasCustomCurve ? buildRgbCurvesEvaluator(normalizedCurves) : null;
  const recShadows = config.primary.shadows ?? 0;
  const recHighlights = config.primary.highlights ?? 0;
  const hasToneRecovery = Math.abs(recShadows) > 0.002 || Math.abs(recHighlights) > 0.002;
  const hasCustomHues = Boolean(config.sixColorHues && !isSixColorIdentity(config.sixColorHues));
  const sixHues = config.sixColorHues ?? DEFAULT_SIX_COLOR_HUES;
  const compiledSelective = compileSelectiveCurves(config.selectiveCurves);
  const selTmp = new Float64Array(3);
  const hdrZones = config.hdrZones ?? DEFAULT_HDR_ZONES;
  const photochem = config.photochemicalLab ?? DEFAULT_PHOTOCHEMICAL_LAB;
  const photochemActive = isPhotochemicalLabActive(photochem);

  // Split into 3 independent native CDL layers matching DaVinci Nodes 02, 03, 04:
  // 02_EXPOSURE (pure exposure EV) | 03_WHITE_BALANCE (isolated Temp/Tint) | 04_PRIMARY_CORRECTION (Contrast/Sat/LGG)
  const neutralCdl: AscCdlValues = { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1 };
  const expCdl = combineCdlWithUserPrimary(
    neutralCdl,
    { exposure: config.primary.exposure, contrast: 0, saturation: 0, temp: 0, tint: 0, wheels: DEFAULT_THREE_WAY_WHEELS },
    config.workingSpace
  );
  const wbCdl = combineCdlWithUserPrimary(
    neutralCdl,
    { exposure: 0, contrast: 0, saturation: 0, temp: config.primary.temp, tint: config.primary.tint, wheels: DEFAULT_THREE_WAY_WHEELS },
    config.workingSpace
  );
  const primaryCdl = combineCdlWithUserPrimary(
    neutralCdl,
    { ...config.primary, exposure: 0, temp: 0, tint: 0 },
    config.workingSpace
  );

  // Clean Color-Managed Pipeline Order (ZERO fake DI^0.72 pivots, ZERO non-linear 3x3 matrices!):
  // 01 Input CST (-> DWG or Rec.709) -> 02..04 Scene CDL -> 05 Output CST (DWG -> Display Rec.709 DRT, ONCE!)
  // -> 06..10 Rec.709 Photochemical -> 11 Rec.709 Look Adjustments -> 12 Rec.709 Secondary Hues -> 13 Optical OFX
  let ptr = 0;
  for (let bIdx = 0; bIdx < size; bIdx++) {
    const b0 = bIdx * inv;
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const g0 = gIdx * inv;
      for (let rIdx = 0; rIdx < size; rIdx++) {
        let r = rIdx * inv;
        let g = g0;
        let b = b0;

        // NODE 01: INPUT CST (-> DaVinci Wide Gamut OR directly -> Rec.709)
        if (enabled.has('cst')) {
          [r, g, b] = isDwg
            ? applyInputCstToDwgRgb(r, g, b, config.inputSpace, config.customCstLut)
            : applyInputCstRgb(r, g, b, config.inputSpace, config.customCstLut);
        }

        // NODE 02: EXPOSURE (Native ASC CDL in DWG Intermediate or Rec.709)
        if (enabled.has('balance')) {
          [r, g, b] = applyAscCdlRgb(r, g, b, expCdl);
        }

        // NODE 03: WHITE BALANCE (Native ASC CDL — isolated Temp / Tint)
        if (enabled.has('wb')) {
          [r, g, b] = applyAscCdlRgb(r, g, b, wbCdl);
        }

        // NODE 04: PRIMARY CORRECTION (Native ASC CDL — Contrast / Saturation / Lift-Gamma-Gain)
        if (enabled.has('balance')) {
          [r, g, b] = applyAscCdlRgb(r, g, b, primaryCdl);
        }

        // NODE 05: OUTPUT CST (DaVinci Wide Gamut / Intermediate -> Display Rec.709 Gamma 2.4 DRT)
        if (isDwg && enabled.has('cst_out')) {
          [r, g, b] = applyDwgToRec709Rgb(r, g, b, inputWasRec709);
        }

        // Rec.709 Highlight & Shadow Recovery (chroma-preserving, skips unnecessary Rec.709<->DWG round-trip)
        if (enabled.has('balance') && hasToneRecovery) {
          [r, g, b] = applyRec709ToneRecoveryRgb(r, g, b, recShadows, recHighlights);
        }

        // NODES 06..10: Decoupled Photochemical Stages in Display Rec.709
        // (Negative -> Developer -> Compression/Expand -> Print -> CMY Color Head)
        if (enabled.has('film') && photochemActive) {
          if (photochem.negative.enabled) {
            [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, {
              ...DEFAULT_PHOTOCHEMICAL_LAB,
              negative: photochem.negative,
            });
          }
          if (photochem.developer.enabled) {
            [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, {
              ...DEFAULT_PHOTOCHEMICAL_LAB,
              developer: photochem.developer,
            });
          }
          if (photochem.compression.enabled || photochem.expand.enabled) {
            [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, {
              ...DEFAULT_PHOTOCHEMICAL_LAB,
              compression: photochem.compression,
              expand: photochem.expand,
            });
          }
          if (photochem.print.enabled) {
            [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, {
              ...DEFAULT_PHOTOCHEMICAL_LAB,
              print: photochem.print,
            });
          }
          if (photochem.cmyHead.enabled) {
            [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, {
              ...DEFAULT_PHOTOCHEMICAL_LAB,
              cmyHead: photochem.cmyHead,
            });
          }
        }

        // NODE 11: LOOK ADJUSTMENTS in Display Rec.709
        // (HDR Zonal Wheels + 5-pt Curve + Reference Split-Tone + Validated Rec.709 Look LUT)
        if (
          enabled.has('hdr') ||
          enabled.has('curve') ||
          enabled.has('splittone') ||
          (enabled.has('looklut') && config.lookLut && lookMix > 0.001)
        ) {
          if (enabled.has('hdr')) [r, g, b] = applyHdrZoneWheelsRgb(r, g, b, hdrZones);
          if (enabled.has('curve')) {
            if (refNodeLuts.curveLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.curveLut, r, g, b);
            if (evalRgbCurves) {
              [r, g, b] = evalRgbCurves(r, g, b);
            }
          }
          if (enabled.has('splittone') && refNodeLuts.splitLut) {
            [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.splitLut, r, g, b);
          }
          if (enabled.has('looklut') && config.lookLut && lookMix > 0.001) {
            const [lr, lg, lb] = sampleLut3DTetrahedral(config.lookLut, r, g, b);
            r = r + (lr - r) * lookMix;
            g = g + (lg - g) * lookMix;
            b = b + (lb - b) * lookMix;
          }
        }

        // NODE 12: SECONDARY CORRECTIONS in Display Rec.709
        // (Semantic OKLCh Reference Hues + 6-Color Qualifiers + Selective Curves Lum/Sat/Hue)
        if (enabled.has('hues') && (refNodeLuts.huesLut || hasCustomHues || compiledSelective.active)) {
          if (refNodeLuts.huesLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.huesLut, r, g, b);
          if (hasCustomHues) [r, g, b] = applySixColorHuesRgb(r, g, b, sixHues);
          if (compiledSelective.active) {
            applySelectiveCurvesInto(r, g, b, compiledSelective, selTmp);
            r = selTmp[0];
            g = selTmp[1];
            b = selTmp[2];
          }
        }

        // NODE 13: OPTICAL EFFECTS (Spatial Grain / Halation / Bloom / Vignette — NEVER baked into 3D LUT!)

        data[ptr++] = clamp01(r);
        data[ptr++] = clamp01(g);
        data[ptr++] = clamp01(b);
      }
    }
  }

  return { size, data };
}

/** Bakes a CompiledLut3D blended with Identity using Tetrahedral interpolation at 17³, 33³ or 65³ */
function bakeIntensityLut(lut: CompiledLut3D, intensity: number, targetSize: 17 | 33 | 65 = 33): CompiledLut3D {
  const mix = clamp01(intensity);
  const data = new Float32Array(new ArrayBuffer(targetSize * targetSize * targetSize * 3 * 4));
  const inv = 1 / (targetSize - 1);
  let ptr = 0;
  for (let bIdx = 0; bIdx < targetSize; bIdx++) {
    const b = bIdx * inv;
    for (let gIdx = 0; gIdx < targetSize; gIdx++) {
      const g = gIdx * inv;
      for (let rIdx = 0; rIdx < targetSize; rIdx++) {
        const r = rIdx * inv;
        const [lr, lg, lb] = sampleLut3DTetrahedral(lut, r, g, b);
        data[ptr++] = clamp01(r + (lr - r) * mix);
        data[ptr++] = clamp01(g + (lg - g) * mix);
        data[ptr++] = clamp01(b + (lb - b) * mix);
      }
    }
  }
  return { size: targetSize, data };
}

/** Serializes ASC CDL (`.cdl`) XML file — natively supported by DaVinci Resolve. */
export function buildAscCdlXml(name: string, cdl: AscCdlValues, isDwg: boolean): string {
  const safeId = name.replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'GradeSplit_Balance';
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ColorDecisionList xmlns="urn:ASC:CDL:v1.01">',
    `  <Description>Generated by GradeSplit PowerGrade Studio (${isDwg ? 'DaVinci Wide Gamut' : 'Rec.709'}) — ${safeId}</Description>`,
    '  <ColorDecision>',
    `    <ColorCorrection id="${safeId}">`,
    '      <SOPNode>',
    `        <Description>Node 02 Primary Balance (${isDwg ? 'DaVinci Intermediate' : 'Rec.709'})</Description>`,
    `        <Slope>${cdl.slope.map((v) => v.toFixed(6)).join(' ')}</Slope>`,
    `        <Offset>${cdl.offset.map((v) => v.toFixed(6)).join(' ')}</Offset>`,
    `        <Power>${cdl.power.map((v) => v.toFixed(6)).join(' ')}</Power>`,
    '      </SOPNode>',
    '      <SatNode>',
    `        <Saturation>${cdl.saturation.toFixed(6)}</Saturation>`,
    '      </SatNode>',
    '    </ColorCorrection>',
    '  </ColorDecision>',
    '</ColorDecisionList>',
    '',
  ].join('\r\n');
}

/** Generates DaVinci Resolve Python 3 Script (`Aplicar_*_DaVinci.py`) */
export function buildDaVinciPythonScript(params: {
  blueprint: PowerGradeBlueprint;
  lutSubfolderName: string;
  enabledNodes: PowerGradeNodeSpec[];
  masterCubeName: string;
  lutParentFolder?: string;
  powerGradeAlbumName?: string;
}): string {
  const {
    blueprint,
    lutSubfolderName,
    enabledNodes,
    masterCubeName,
    lutParentFolder = 'AUTOMATCH',
    powerGradeAlbumName = 'AUTOMATCH',
  } = params;
  const safeName = blueprint.name.replace(/"/g, '');
  const safeAlbum = (powerGradeAlbumName || 'AUTOMATCH').replace(/"/g, '').trim() || 'AUTOMATCH';
  const safeParent = (lutParentFolder || 'AUTOMATCH').replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'AUTOMATCH';
  const spaceSpec = getColorSpaceSpec(blueprint.inputSpace);
  const isDwg = blueprint.workingSpace === 'dwg';

  const lines: string[] = [
    '#!/usr/bin/env python3',
    '# -*- coding: utf-8 -*-',
    '"""',
    `GradeSplit -> DaVinci Resolve PowerGrade Studio: "${safeName}"`,
    `Album PowerGrades destino: ${safeAlbum}`,
    `Flujo: ${spaceSpec.label} -> ${isDwg ? 'DaVinci Wide Gamut / Intermediate -> ' : ''}Rec.709 (Gamma 2.4)`,
    `Precision LUT: ${blueprint.exportCubeSize}x${blueprint.exportCubeSize}x${blueprint.exportCubeSize} (Interpolacion Tetraedrica)`,
    blueprint.lookLutItem
      ? `LUT Local PC: ${blueprint.lookLutItem.relPath} (${Math.round(blueprint.lookLutIntensity * 100)}%)`
      : 'LUT Local PC: Ninguno',
    `LUT Maestro 1-Nodo: ${safeParent}/${lutSubfolderName}/${masterCubeName}`,
    '',
    'COMO USAR EN DAVINCI RESOLVE:',
    `1. Crea o abre en Gallery -> PowerGrades la carpeta/album "${safeAlbum}".`,
    `2. Selecciona tu clip en la pagina Color y crea ${enabledNodes.length} nodos seriales (Alt+S).`,
    `3. Ve a Workspace -> Scripts -> Utility -> GradeSplit_${lutSubfolderName}.`,
    `   El script aplica cada nodo, guarda el PowerGrade nativo en "${safeAlbum}" y exporta un .drx real de DaVinci.`,
    '"""',
    '',
    'import os',
    '',
    'def apply_gradesplit_powergrade():',
    '    try:',
    '        resolve_app = resolve',
    '    except NameError:',
    '        import DaVinciResolveScript as dvr',
    '        resolve_app = dvr.scriptapp("Resolve")',
    '',
    '    if not resolve_app:',
    '        print("[GradeSplit] No se pudo conectar con DaVinci Resolve.")',
    '        return',
    '',
    '    pm = resolve_app.GetProjectManager()',
    '    project = pm.GetCurrentProject()',
    '    timeline = project.GetCurrentTimeline() if project else None',
    '    item = timeline.GetCurrentVideoItem() if timeline else None',
    '    if not item:',
    '        print("[GradeSplit] Selecciona primero un clip en el Timeline (pagina Color).")',
    '        return',
    '',
    '    project.RefreshLUTList()',
    '    node_idx = 1',
  ];

  for (const node of enabledNodes) {
    if (node.id === 'balance') {
      lines.push(
        '',
        `    # Nodo ${node.code}: BALANCE_CDL (${isDwg ? 'DaVinci Wide Gamut / Intermediate' : 'Rec.709'})`,
        '    cdl = {',
        '        "NodeIndex": str(node_idx),',
        `        "Slope": "${blueprint.cdl.slope.map((v) => v.toFixed(4)).join(' ')}",`,
        `        "Offset": "${blueprint.cdl.offset.map((v) => v.toFixed(4)).join(' ')}",`,
        `        "Power": "${blueprint.cdl.power.map((v) => v.toFixed(4)).join(' ')}",`,
        `        "Saturation": "${blueprint.cdl.saturation.toFixed(4)}",`,
        '    }',
        '    ok = item.SetCDL(cdl)',
        '    print(f"[GradeSplit] Nodo {node_idx} (BALANCE_CDL) aplicado: {ok}")',
        '    node_idx += 1'
      );
    } else if (node.cubeFileName) {
      const relPath = `${safeParent}/${lutSubfolderName}/${node.cubeFileName}`;
      lines.push(
        '',
        `    # Nodo ${node.code}: ${node.label} — ${node.subtitle}`,
        `    lut_rel = "${relPath}"`,
        '    ok = item.SetLUT(node_idx, lut_rel)',
        `    print(f"[GradeSplit] Nodo {node_idx} (${node.label}) -> {lut_rel}: {ok}")`,
        '    node_idx += 1'
      );
    }
  }

  lines.push(
    '',
    `    # Guardar automaticamente en el album PowerGrades "${safeAlbum}" y exportar .drx nativo`,
    '    gallery = project.GetGallery()',
    '    if gallery:',
    '        albums = gallery.GetGalleryPowerGradeAlbums() or []',
    '        target_album = None',
    '        for alb in albums:',
    '            try:',
    '                alb_name = gallery.GetAlbumName(alb) or ""',
    `                if alb_name.strip().lower() == "${safeAlbum.toLowerCase()}":`,
    '                    target_album = alb',
    '                    break',
    '            except Exception:',
    '                pass',
    '        if not target_album and albums:',
    '            target_album = albums[0]',
    `            print("[GradeSplit] Aviso: crea el album de PowerGrades '${safeAlbum}' en DaVinci; guardado en el primer album disponible.")`,
    '        if target_album:',
    '            gallery.SetCurrentStillAlbum(target_album)',
    '            still = timeline.GrabStill()',
    '            if still:',
    `                target_album.SetLabel(still, "${safeName}")`,
    '                try:',
    `                    lut_root = os.path.join(os.environ.get("PROGRAMDATA", r"C:\\ProgramData"), "Blackmagic Design", "DaVinci Resolve", "Support", "LUT", "${safeParent}", "${lutSubfolderName}")`,
    '                    os.makedirs(lut_root, exist_ok=True)',
    `                    target_album.ExportStills([still], lut_root, "${lutSubfolderName}", "drx")`,
    `                    print(f"[GradeSplit] .drx nativo exportado en: {lut_root}")`,
    '                except Exception as ex:',
    '                    print(f"[GradeSplit] Nota ExportStills (.drx): {ex}")',
    `            print("[GradeSplit] PowerGrade '${safeName}' guardado en PowerGrades -> ${safeAlbum}")`,
    '        else:',
    '            timeline.GrabStill()',
    `            print("[GradeSplit] Still guardado en Galeria actual (${safeName}).")`,
    '',
    'apply_gradesplit_powergrade()',
    ''
  );

  return lines.join('\r\n');
}

/** Renders a crisp 1920x1080 Visual Node Tree Blueprint PNG with real Before -> After preview */
export async function renderPowerGradeBlueprintPng(
  blueprint: PowerGradeBlueprint,
  enabledNodes: PowerGradeNodeSpec[],
  gradedPreviewStill: LoadedStill
): Promise<Uint8Array> {
  const W = 1920;
  const H = 1080;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const spaceSpec = getColorSpaceSpec(blueprint.inputSpace);
  const isDwg = blueprint.workingSpace === 'dwg';

  const drawRR = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  ctx.fillStyle = '#0e0e0e';
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  for (let gx = 40; gx < W; gx += 32) {
    for (let gy = 110; gy < H - 40; gy += 32) {
      ctx.fillRect(gx, gy, 2, 2);
    }
  }

  ctx.fillStyle = '#151515';
  ctx.fillRect(0, 0, W, 94);
  ctx.fillStyle = '#252525';
  ctx.fillRect(0, 94, W, 1);

  ctx.fillStyle = '#e0a458';
  drawRR(44, 27, 8, 40, 4);
  ctx.fill();

  ctx.fillStyle = '#f2f2f2';
  ctx.font = '700 25px "Inter", "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(`POWERGRADE DAVINCI RESOLVE · ${blueprint.name.toUpperCase()}`, 68, 39);

  ctx.fillStyle = '#9a9a9a';
  ctx.font = '500 14px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(blueprint.summaryText.slice(0, 120), 68, 68);

  const drawThumb = (still: LoadedStill, x: number, y: number, w: number, h: number, tag: string, col: string) => {
    ctx.save();
    drawRR(x, y, w, h, 8);
    ctx.clip();
    ctx.fillStyle = '#080808';
    ctx.fillRect(x, y, w, h);
    const ratio = still.width / Math.max(1, still.height);
    const br = w / h;
    const dw = ratio > br ? h * ratio : w;
    const dh = ratio > br ? h : w / ratio;
    ctx.drawImage(still.source, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    ctx.restore();
    drawRR(x, y, w, h, 8);
    ctx.strokeStyle = '#2a2a2a';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = 'rgba(10,10,10,0.82)';
    drawRR(x + 12, y + 12, 225, 26, 13);
    ctx.fill();
    ctx.fillStyle = col;
    ctx.font = '700 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(tag, x + 24, y + 25);
  };

  drawThumb(
    blueprint.sourceStill,
    44,
    126,
    460,
    258,
    `ANTES (${spaceSpec.shortLabel.toUpperCase()})`,
    '#d4d4d4'
  );
  drawThumb(
    gradedPreviewStill,
    584,
    126,
    460,
    258,
    `DESPUÉS (${isDwg ? 'DWG' : 'REC.709'} · ${blueprint.exportCubeSize}³)`,
    '#e0a458'
  );

  ctx.strokeStyle = '#e0a458';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(520, 255);
  ctx.lineTo(566, 255);
  ctx.lineTo(554, 245);
  ctx.moveTo(566, 255);
  ctx.lineTo(554, 265);
  ctx.stroke();

  drawRR(1088, 126, 788, 258, 10);
  ctx.fillStyle = '#161616';
  ctx.fill();
  ctx.strokeStyle = '#282828';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#e0a458';
  ctx.font = '700 14px "Inter", sans-serif';
  ctx.fillText('GESTIÓN DE COLOR CIE XYZ D65 · DAVINCI RESOLVE', 1116, 158);

  const steps = [
    `• Entrada: ${spaceSpec.resolveInputSpace} / ${spaceSpec.resolveInputGamma}`,
    `• Espacio de trabajo: ${isDwg ? 'DaVinci Wide Gamut / Intermediate (Color Managed)' : 'Rec.709 / Gamma 2.4'}`,
    `• Precisión LUT: ${blueprint.exportCubeSize}×${blueprint.exportCubeSize}×${blueprint.exportCubeSize} (Interpolación Tetraédrica)`,
    blueprint.lookLutItem
      ? `• LUT PC integrado: ${blueprint.lookLutItem.name} (${Math.round(blueprint.lookLutIntensity * 100)}%)`
      : '• LUT Maestro 1-Nodo incluido (00_*_LUT_Completo.cube)',
    '• En DaVinci: Project Settings → Color Management → Update Lists.',
    '• Ejecuta Aplicar_*_DaVinci.py en Workspace → Console → Py3.',
  ];
  ctx.fillStyle = '#cccccc';
  ctx.font = '400 14px "Inter", sans-serif';
  steps.forEach((line, i) => {
    ctx.fillText(line.slice(0, 78), 1116, 194 + i * 28);
  });

  ctx.fillStyle = '#8e8e8e';
  ctx.font = '700 13px "Inter", sans-serif';
  ctx.fillText(`ÁRBOL DE NODOS SERIALES (${enabledNodes.length} ACTIVOS)`, 44, 434);

  const count = Math.max(1, enabledNodes.length);
  const gap = 20;
  const totalW = W - 88;
  const nodeW = Math.min(280, (totalW - gap * (count - 1)) / count);
  const startX = (W - (nodeW * count + gap * (count - 1))) * 0.5;
  const nodeY = 468;
  const nodeH = 550;

  enabledNodes.forEach((node, idx) => {
    const nx = startX + idx * (nodeW + gap);
    if (idx < count - 1) {
      ctx.strokeStyle = '#5a5a5a';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(nx + nodeW, nodeY + 70);
      ctx.lineTo(nx + nodeW + gap, nodeY + 70);
      ctx.stroke();

      ctx.fillStyle = '#5cb874';
      ctx.beginPath();
      ctx.arc(nx + nodeW, nodeY + 70, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(nx + nodeW + gap, nodeY + 70, 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    drawRR(nx, nodeY, nodeW, nodeH, 10);
    ctx.fillStyle = '#161616';
    ctx.fill();
    ctx.strokeStyle = '#2a2a2a';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    drawRR(nx + 10, nodeY + 10, nodeW - 20, 112, 7);
    ctx.fillStyle = '#101010';
    ctx.fill();
    ctx.strokeStyle = node.accent;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    drawRR(nx + 18, nodeY + 22, 28, 22, 4);
    ctx.fillStyle = node.accent;
    ctx.fill();
    ctx.fillStyle = '#111111';
    ctx.font = '700 12px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(node.code, nx + 32, nodeY + 33);
    ctx.textAlign = 'left';

    ctx.fillStyle = '#f2f2f2';
    ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(node.label, nx + 54, nodeY + 33);

    ctx.fillStyle = '#949494';
    ctx.font = '400 11px "Inter", sans-serif';
    ctx.fillText(node.subtitle.slice(0, 30), nx + 18, nodeY + 68);

    ctx.fillStyle = node.accent;
    ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(
      (node.cubeFileName ? node.cubeFileName : '02_Balance.cdl').slice(0, 29),
      nx + 18,
      nodeY + 98
    );

    let py = nodeY + 146;
    for (const p of node.params.slice(0, 4)) {
      drawRR(nx + 10, py, nodeW - 20, 68, 6);
      ctx.fillStyle = '#111111';
      ctx.fill();
      ctx.strokeStyle = '#222222';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#848484';
      ctx.font = '600 9.5px "Inter", sans-serif';
      ctx.fillText(p.name.toUpperCase().slice(0, 25), nx + 18, py + 20);

      ctx.fillStyle = '#e8e8e8';
      ctx.font = '600 11.5px "JetBrains Mono", Consolas, monospace';
      ctx.fillText(p.value.slice(0, 25), nx + 18, py + 46);
      py += 80;
    }
  });

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo renderizar el diagrama PowerGrade.'))),
      'image/png'
    );
  });
  const ab = await blob.arrayBuffer();
  canvas.width = 0;
  canvas.height = 0;
  return new Uint8Array(ab);
}

/**
 * Generates the complete PowerGrade export package at 33³ (Standard) or 65³ (Mastering)
 * with exact CIE XYZ CST matrices, DaVinci Wide Gamut support, and Tetrahedral interpolation!
 */
export async function generatePowerGradePackageFiles(params: {
  blueprint: PowerGradeBlueprint;
  config: PowerGradeConfig;
  baseLutSettings: LutMatchSettings;
  roi?: NormalizedROI | null;
  powerGradeAlbumName?: string;
  lutParentFolder?: string;
}): Promise<{
  safeFolder: string;
  pythonScriptFileName: string;
  pythonScript: string;
  lutFiles: Array<{ fileName: string; text: string }>;
  companionFiles: Array<{ fileName: string; bytes?: Uint8Array; text?: string }>;
}> {
  const {
    blueprint,
    config,
    baseLutSettings,
    roi,
    powerGradeAlbumName = 'AUTOMATCH',
    lutParentFolder = 'AUTOMATCH',
  } = params;
  const safeParent = (lutParentFolder || 'AUTOMATCH').replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'AUTOMATCH';
  const safeAlbum = (powerGradeAlbumName || 'AUTOMATCH').trim() || 'AUTOMATCH';
  const safeFolder =
    blueprint.name.replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '') || 'PowerGrade';
  const enabledNodes = blueprint.nodes.filter((n) => n.enabled);
  const cubeSize: 33 | 65 = config.exportCubeSize;
  const isDwg = config.workingSpace === 'dwg';
  const inputWasRec709 = config.inputSpace === 'rec709' || config.inputSpace === 'custom_cst_lut';

  const commonSettings: LutMatchSettings = {
    ...DEFAULT_LUT_SETTINGS,
    ...baseLutSettings,
    cubeSize,
    smoothPasses: Math.max(1, baseLutSettings.smoothPasses),
  };

  // Input CST LUT (to DWG in Pro mode, or directly to Rec.709)
  const cstInLut =
    isDwg || config.inputSpace !== 'rec709'
      ? compileInputCstLut3D(config.inputSpace, cubeSize, config.customCstLut, config.workingSpace)
      : null;

  // Output CST LUT (DWG -> Rec.709 DRT)
  const cstOutLut = isDwg ? compileDwgToRec709Lut3D(cubeSize, inputWasRec709) : null;

  // Display Rec.709 preview of clip after Input CST (for accurate Reference Match calculation)
  const cstDisplayLut33 =
    config.inputSpace !== 'rec709'
      ? compileInputCstLut3D(config.inputSpace, 33, config.customCstLut, 'rec709')
      : null;
  const cstNormalizedClip =
    cstDisplayLut33 && enabledNodes.some((n) => n.id === 'cst')
      ? applyLut3DToStill(blueprint.sourceStill, cstDisplayLut33, 960)
      : blueprint.sourceStill;

  const refSource =
    config.direction === 'clone-ref-to-final' && blueprint.targetStill
      ? blueprint.targetStill
      : cstNormalizedClip;
  const refTarget =
    config.direction === 'clone-ref-to-final' ? cstNormalizedClip : blueprint.targetStill;

  const refNodeLuts = compileReferenceNodeLuts({
    sourceStill: refSource,
    targetStill: refTarget,
    strength: config.refMatchStrength,
    baseSettings: commonSettings,
    size: cubeSize,
    roi,
    activeLookLut:
      config.sourceMode === 'hybrid' && enabledNodes.some((n) => n.id === 'looklut')
        ? config.lookLut
        : null,
    activeLookLutIntensity: config.lookLutIntensity,
  });

  const lutFiles: Array<{ fileName: string; text: string }> = [];
  const companionFiles: Array<{ fileName: string; bytes?: Uint8Array; text?: string }> = [];

  // 00. Master combined LUT (33³ or 65³ Mastering!)
  const masterCubeName = `00_${safeFolder}_LUT_${cubeSize}cube.cube`;
  const masterLut = compileComposedPowerGradeLut({
    blueprint,
    config,
    refNodeLuts,
    size: cubeSize,
  });
  lutFiles.push({
    fileName: masterCubeName,
    text: serializeLut3DToCube(masterLut, `${safeFolder}_Maestro_${cubeSize}`, commonSettings),
  });

  // Modular per-node exports
  for (const node of enabledNodes) {
    if (node.id === 'cst' && cstInLut && node.cubeFileName) {
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube(cstInLut, `${safeFolder}_01_CST_IN`, commonSettings),
      });
    } else if (node.id === 'balance') {
      const expOnlyCdl = combineCdlWithUserPrimary(
        { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1 },
        { ...config.primary, temp: 0, tint: 0 },
        config.workingSpace
      );
      companionFiles.push({
        fileName: '02_Balance.cdl',
        text: buildAscCdlXml(blueprint.name, expOnlyCdl, isDwg),
      });
    } else if (node.id === 'wb' && node.cubeFileName) {
      const wbOnlyCdl = combineCdlWithUserPrimary(
        { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1 },
        { exposure: 0, contrast: 0, saturation: 0, temp: config.primary.temp, tint: config.primary.tint, wheels: DEFAULT_THREE_WAY_WHEELS },
        config.workingSpace
      );
      const wbData = new Float32Array(new ArrayBuffer(cubeSize * cubeSize * cubeSize * 3 * 4));
      const inv = 1 / (cubeSize - 1);
      let p = 0;
      for (let bi = 0; bi < cubeSize; bi++) {
        for (let gi = 0; gi < cubeSize; gi++) {
          for (let ri = 0; ri < cubeSize; ri++) {
            const [r, g, b] = applyAscCdlRgb(ri * inv, gi * inv, bi * inv, wbOnlyCdl);
            wbData[p++] = r; wbData[p++] = g; wbData[p++] = b;
          }
        }
      }
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube({ size: cubeSize, data: wbData }, `${safeFolder}_03_WB`, commonSettings),
      });
    } else if (node.id === 'cst_out' && cstOutLut && node.cubeFileName) {
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube(cstOutLut, `${safeFolder}_04_CST_OUT_DWG_Rec709`, commonSettings),
      });
    } else if (node.id === 'hdr' && node.cubeFileName && config.hdrZones) {
      const hdrData = new Float32Array(new ArrayBuffer(cubeSize * cubeSize * cubeSize * 3 * 4));
      const inv = 1 / (cubeSize - 1);
      let p = 0;
      for (let bi = 0; bi < cubeSize; bi++) {
        for (let gi = 0; gi < cubeSize; gi++) {
          for (let ri = 0; ri < cubeSize; ri++) {
            const [r, g, b] = applyHdrZoneWheelsRgb(ri * inv, gi * inv, bi * inv, config.hdrZones);
            hdrData[p++] = r; hdrData[p++] = g; hdrData[p++] = b;
          }
        }
      }
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube({ size: cubeSize, data: hdrData }, `${safeFolder}_05_HDR_Zonas`, commonSettings),
      });
    } else if (node.id === 'film' && node.cubeFileName && config.photochemicalLab) {
      const fData = new Float32Array(new ArrayBuffer(cubeSize * cubeSize * cubeSize * 3 * 4));
      const inv = 1 / (cubeSize - 1);
      let p = 0;
      for (let bi = 0; bi < cubeSize; bi++) {
        for (let gi = 0; gi < cubeSize; gi++) {
          for (let ri = 0; ri < cubeSize; ri++) {
            const [r, g, b] = applyPhotochemicalStagesRgb(ri * inv, gi * inv, bi * inv, config.photochemicalLab);
            fData[p++] = r; fData[p++] = g; fData[p++] = b;
          }
        }
      }
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube({ size: cubeSize, data: fData }, `${safeFolder}_06_Film_Lab`, commonSettings),
      });
    } else if (node.id === 'curve' && node.cubeFileName) {
      const normCurves = normalizeRgbCurves(config.toneCurve, config.rgbCurves);
      const hasCustomCurve = !isRgbCurvesIdentity(normCurves);
      if (refNodeLuts.curveLut || hasCustomCurve) {
        const evalRgb = hasCustomCurve ? buildRgbCurvesEvaluator(normCurves) : null;
        const cData = new Float32Array(new ArrayBuffer(cubeSize * cubeSize * cubeSize * 3 * 4));
        const inv = 1 / (cubeSize - 1);
        let p = 0;
        for (let bi = 0; bi < cubeSize; bi++) {
          for (let gi = 0; gi < cubeSize; gi++) {
            for (let ri = 0; ri < cubeSize; ri++) {
              let r = ri * inv, g = gi * inv, b = bi * inv;
              if (refNodeLuts.curveLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.curveLut, r, g, b);
              if (evalRgb) [r, g, b] = evalRgb(r, g, b);
              cData[p++] = clamp01(r); cData[p++] = clamp01(g); cData[p++] = clamp01(b);
            }
          }
        }
        lutFiles.push({
          fileName: node.cubeFileName,
          text: serializeLut3DToCube({ size: cubeSize, data: cData }, `${safeFolder}_Curva`, commonSettings),
        });
      }
    } else if (node.id === 'splittone' && refNodeLuts.splitLut && node.cubeFileName) {
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube(refNodeLuts.splitLut, `${safeFolder}_SplitTone`, commonSettings),
      });
    } else if (node.id === 'hues' && node.cubeFileName) {
      const hasCustomHues = Boolean(config.sixColorHues && !isSixColorIdentity(config.sixColorHues));
      if (refNodeLuts.huesLut || hasCustomHues) {
        const hData = new Float32Array(new ArrayBuffer(cubeSize * cubeSize * cubeSize * 3 * 4));
        const inv = 1 / (cubeSize - 1);
        let p = 0;
        for (let bi = 0; bi < cubeSize; bi++) {
          for (let gi = 0; gi < cubeSize; gi++) {
            for (let ri = 0; ri < cubeSize; ri++) {
              let r = ri * inv, g = gi * inv, b = bi * inv;
              if (refNodeLuts.huesLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.huesLut, r, g, b);
              if (hasCustomHues) [r, g, b] = applySixColorHuesRgb(r, g, b, config.sixColorHues!);
              hData[p++] = clamp01(r); hData[p++] = clamp01(g); hData[p++] = clamp01(b);
            }
          }
        }
        lutFiles.push({
          fileName: node.cubeFileName,
          text: serializeLut3DToCube({ size: cubeSize, data: hData }, `${safeFolder}_Matices`, commonSettings),
        });
      }
    } else if (node.id === 'looklut' && config.lookLut && node.cubeFileName) {
      const bakedLook = bakeIntensityLut(config.lookLut, config.lookLutIntensity, cubeSize);
      lutFiles.push({
        fileName: node.cubeFileName,
        text: serializeLut3DToCube(
          bakedLook,
          `${safeFolder}_${config.lookLutItem?.name ?? 'LookLUT'}`,
          commonSettings
        ),
      });
    }
  }

  const lutFolder = `${safeFolder}_${lutContentTag(lutFiles.map((f) => f.text))}`;

  // DaVinci Resolve Python Script (both saved in folder AND ready for 1-click menu install!)
  const pythonScriptFileName = `GradeSplit_${safeFolder}.py`;
  const pythonScript = buildDaVinciPythonScript({
    blueprint,
    lutSubfolderName: lutFolder,
    enabledNodes,
    masterCubeName,
    lutParentFolder: safeParent,
    powerGradeAlbumName: safeAlbum,
  });
  companionFiles.push({
    fileName: pythonScriptFileName,
    text: pythonScript,
  });

  // Companion Graded Still PNG + .drx descriptor
  const gradedPreview = applyLut3DToStill(blueprint.sourceStill, masterLut, 960);
  const stillCanvas = gradedPreview.source as HTMLCanvasElement;
  const stillBlob = await new Promise<Blob>((resolve, reject) => {
    stillCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Still PNG error'))), 'image/png');
  });
  const stillBytes = new Uint8Array(await stillBlob.arrayBuffer());
  companionFiles.push({
    fileName: `${safeFolder}.png`,
    bytes: stillBytes,
  });

  const drxXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- GradeSplit PowerGrade Descriptor (.drx) — Album DaVinci: ${safeAlbum} -->`,
    `<SM_GalleryStill name="${blueprint.name.replace(/"/g, '')}" album="${safeAlbum}" still="${safeFolder}.png" workingSpace="${isDwg ? 'DaVinci Wide Gamut' : 'Rec.709'}" cubeSize="${cubeSize}">`,
    `  <MasterLUT>${safeParent}/${lutFolder}/${masterCubeName}</MasterLUT>`,
    `  <CDL slope="${blueprint.cdl.slope.join(' ')}" offset="${blueprint.cdl.offset.join(' ')}" power="${blueprint.cdl.power.join(' ')}" saturation="${blueprint.cdl.saturation}" />`,
    '  <Nodes>',
    ...enabledNodes.map(
      (n) =>
        `    <Node index="${n.index}" id="${n.id}" label="${n.label}" lut="${n.cubeFileName ? `${safeParent}/${lutFolder}/${n.cubeFileName}` : ''}" />`
    ),
    '  </Nodes>',
    '</SM_GalleryStill>',
    '',
  ].join('\r\n');
  companionFiles.push({
    fileName: `${safeFolder}.drx`,
    text: drxXml,
  });

  // Visual Node Tree Blueprint PNG
  const pngBytes = await renderPowerGradeBlueprintPng(blueprint, enabledNodes, gradedPreview);
  companionFiles.push({
    fileName: `Mapa_Nodos_${safeFolder}.png`,
    bytes: pngBytes,
  });

  // Detailed Technical Recipe
  const spaceSpec = getColorSpaceSpec(config.inputSpace);
  const txtLines = [
    `GRADESPLIT — POWERGRADE STUDIO (CIE XYZ D65 + TETRAÉDRICO ${cubeSize}³): ${blueprint.name}`,
    blueprint.summaryText,
    '====================================================================',
    `Espacio de Entrada: ${spaceSpec.label}`,
    `Espacio de Trabajo: ${isDwg ? 'DaVinci Wide Gamut / DaVinci Intermediate (Color Managed)' : 'Rec.709 / Gamma 2.4'}`,
    `  OFX CST Entrada -> Input: ${spaceSpec.resolveInputSpace} / ${spaceSpec.resolveInputGamma}`,
    `  OFX CST Entrada -> Output: ${isDwg ? 'DaVinci Wide Gamut / DaVinci Intermediate' : 'Rec.709 / Gamma 2.4'}`,
    ...(isDwg
      ? [
          '  OFX CST Salida  -> Input: DaVinci Wide Gamut / DaVinci Intermediate',
          '  OFX CST Salida  -> Output: Rec.709 / Gamma 2.4 (Tone Mapping: DaVinci, Saturation Mapping)',
        ]
      : []),
    `LUT Maestro 1-Nodo (${cubeSize}³): ${safeParent}/${lutFolder}/${masterCubeName}`,
    `Script automático DaVinci: Workspace -> Scripts -> Utility -> ${pythonScriptFileName.replace(/\.py$/i, '')}`,
    ...(config.filmTexture &&
    ((config.filmTexture.halationEnabled && config.filmTexture.halation > 0.01) ||
      (config.filmTexture.bloomEnabled && config.filmTexture.bloom > 0.01) ||
      (config.filmTexture.grainEnabled && config.filmTexture.grain > 0.01) ||
      config.filmTexture.vignetteEnabled)
      ? [
          '',
          '[MÓDULOS ÓPTICOS Y POWER WINDOW OFX SUGERIDOS EN DAVINCI RESOLVE]',
          ...(config.filmTexture.halationEnabled
            ? [`  - Halation OFX: ${Math.round(config.filmTexture.halation * 100)}% (Umbral ${Math.round(config.filmTexture.halationThreshold * 100)}% · Radio ${config.filmTexture.halationRadius.toFixed(1)})`]
            : []),
          ...(config.filmTexture.bloomEnabled
            ? [`  - Glow / Bloom OFX: ${Math.round(config.filmTexture.bloom * 100)}% (Umbral ${Math.round(config.filmTexture.bloomThreshold * 100)}% · Calidez ${Math.round(config.filmTexture.bloomWarmth * 100)}%)`]
            : []),
          ...(config.filmTexture.grainEnabled
            ? [`  - Film Grain OFX: ${Math.round(config.filmTexture.grain * 100)}% (Formato: ${config.filmTexture.grainStock} · Tamaño ${config.filmTexture.grainSize.toFixed(1)})`]
            : []),
          ...(config.filmTexture.vignetteEnabled
            ? [`  - Power Window / Viñeta Radial: ${config.filmTexture.vignetteExposure.toFixed(2)} EV (Radio ${Math.round(config.filmTexture.vignetteRadius * 100)}% · Suavizado ${Math.round(config.filmTexture.vignetteFeather * 100)}%)`]
            : []),
        ]
      : []),
    '',
  ];
  for (const n of enabledNodes) {
    txtLines.push(`[NODO ${n.code}] ${n.label} — ${n.subtitle}`);
    if (n.cubeFileName) txtLines.push(`  Archivo LUT: ${safeParent}/${lutFolder}/${n.cubeFileName}`);
    if (n.id === 'balance') txtLines.push('  Archivo CDL: 02_Balance.cdl');
    for (const p of n.params) txtLines.push(`  - ${p.name}: ${p.value}`);
    txtLines.push('');
  }
  companionFiles.push({
    fileName: `Receta_${safeFolder}.txt`,
    text: txtLines.join('\r\n'),
  });

  return { safeFolder: lutFolder, pythonScriptFileName, pythonScript, lutFiles, companionFiles };
}

/**
 * Short FNV-1a fingerprint of the generated LUT texts. Each distinct grade gets its own LUT folder
 * (<name>_<tag>): re-sending a grade with the same name used to overwrite the LUTs that older Resolve
 * versions still point to, silently changing them. Identical content maps to the same folder.
 */
export function lutContentTag(texts: string[]): string {
  let hash = 2166136261;
  for (const t of texts) {
    for (let i = 0; i < t.length; i++) {
      hash ^= t.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

/** Deterministic lightweight fingerprint of the current GradeSplit grade for Sync / Change detection */
export function computePowerGradeHash(config: PowerGradeConfig): string {
  const sig = JSON.stringify({
    s: config.sourceMode,
    i: config.inputSpace,
    w: config.workingSpace,
    c: config.exportCubeSize,
    cs: config.customCstLutItem?.id ?? null,
    l: config.lookLutItem?.id ?? null,
    li: +config.lookLutIntensity.toFixed(3),
    rs: +config.refMatchStrength.toFixed(3),
    p: config.primary,
    h: config.hdrZones,
    tc: config.toneCurve,
    sh: config.sixColorHues,
    lab: config.photochemicalLab,
    dis: config.disabledNodes,
  });
  let hash = 2166136261;
  for (let i = 0; i < sig.length; i++) {
    hash ^= sig.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function compileStageLut3D(
  cubeSize: 33 | 65,
  fn: (r: number, g: number, b: number) => [number, number, number]
): CompiledLut3D {
  const data = new Float32Array(new ArrayBuffer(cubeSize * cubeSize * cubeSize * 3 * 4));
  const inv = 1 / (cubeSize - 1);
  let ptr = 0;
  for (let bi = 0; bi < cubeSize; bi++) {
    const b = bi * inv;
    for (let gi = 0; gi < cubeSize; gi++) {
      const g = gi * inv;
      for (let ri = 0; ri < cubeSize; ri++) {
        const [or, og, ob] = fn(ri * inv, g, b);
        data[ptr++] = clamp01(or);
        data[ptr++] = clamp01(og);
        data[ptr++] = clamp01(ob);
      }
    }
  }
  return { size: cubeSize, data };
}

/**
 * Compiles the current GradeSplit state into a 10-node DaVinci Resolve Live Bridge payload:
 * - Strictly separates CDL (Exposure / Primary), modular per-node 33³/65³ LUTs
 *   (Input CST, Film Negative, Developer, Compression, Print Film, CMY Color Head, Look Adjust, Output CST),
 *   1-node Master LUT, and OFX spatial/temporal notes (Grain, Halation, Bloom, Damage, Vignette NEVER baked into LUTs!).
 * - Guarantees 100% mathematical parity with GradeSplit's live GPU preview in both DWG Pro and Rec.709 modes.
 */
export function buildDaVinciLiveBridgeRequest(params: {
  blueprint: PowerGradeBlueprint;
  config: PowerGradeConfig;
  baseLutSettings: LutMatchSettings;
  roi?: NormalizedROI | null;
  mode: DaVinciSendMode;
  gradeName: string;
  versionName?: string;
  albumName?: string;
  savePowerGrade?: boolean;
}): DaVinciBridgeSendRequest {
  const {
    blueprint,
    config,
    baseLutSettings,
    roi,
    mode,
    gradeName,
    versionName,
    albumName = 'AUTOMATCH',
    savePowerGrade = false,
  } = params;

  const cubeSize: 33 | 65 = config.exportCubeSize;
  const safeAlbum = (albumName || 'AUTOMATCH').replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'AUTOMATCH';
  const safeFolder =
    gradeName.replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '') || 'GradeSplit_Look';
  const relPrefix = `${safeAlbum}/${safeFolder}`;
  const isDwg = config.workingSpace === 'dwg';
  const inputWasRec709 = config.inputSpace === 'rec709' || config.inputSpace === 'custom_cst_lut';
  const disabled = config.disabledNodes ?? {};
  const lab = config.photochemicalLab ?? DEFAULT_PHOTOCHEMICAL_LAB;

  const commonSettings: LutMatchSettings = {
    ...DEFAULT_LUT_SETTINGS,
    ...baseLutSettings,
    cubeSize,
    smoothPasses: Math.max(1, baseLutSettings.smoothPasses),
  };

  // 1. Input & Output CST LUTs — ALWAYS compiled at 65³ precision!
  // DaVinci Intermediate is exponential in shadows (0..0.52 holds the full Rec.709 range),
  // so 65³ eliminates 33³ shadow quantization drift between Master LUT and 13-Node Modular!
  const cstCubeSize: 65 = 65;
  const cstInLut =
    isDwg || config.inputSpace !== 'rec709'
      ? compileInputCstLut3D(config.inputSpace, cstCubeSize, config.customCstLut, config.workingSpace)
      : null;
  const cstOutLut = isDwg ? compileDwgToRec709Lut3D(cstCubeSize, inputWasRec709) : null;

  // 2. Reference Match node LUTs (compiled against CST-normalized clip)
  const cstDisplayLut33 =
    config.inputSpace !== 'rec709'
      ? compileInputCstLut3D(config.inputSpace, 33, config.customCstLut, 'rec709')
      : null;
  const cstNormalizedClip =
    cstDisplayLut33 && !disabled.cst
      ? applyLut3DToStill(blueprint.sourceStill, cstDisplayLut33, 720)
      : blueprint.sourceStill;

  const refSource =
    config.direction === 'clone-ref-to-final' && blueprint.targetStill
      ? blueprint.targetStill
      : cstNormalizedClip;
  const refTarget =
    config.direction === 'clone-ref-to-final' ? cstNormalizedClip : blueprint.targetStill;

  const refNodeLuts = compileReferenceNodeLuts({
    sourceStill: refSource,
    targetStill: refTarget,
    strength: config.refMatchStrength,
    baseSettings: commonSettings,
    size: cubeSize,
    roi,
    activeLookLut:
      config.sourceMode === 'hybrid' && !disabled.looklut ? config.lookLut : null,
    activeLookLutIntensity: config.lookLutIntensity,
  });

  // 3. Master 1-node LUT (exact 1:1 with live GPU preview)
  const masterFileName = `00_${safeFolder}_Master_${cubeSize}cube.cube`;
  const masterLut = compileComposedPowerGradeLut({
    blueprint,
    config,
    refNodeLuts,
    size: cubeSize,
  });

  const filesToWrite: Array<{ fileName: string; text: string }> = [
    {
      fileName: masterFileName,
      text: serializeLut3DToCube(masterLut, `${safeFolder}_Master_${cubeSize}`, commonSettings),
    },
  ];

  // 4. Native CDL splits matching exact 13-node architecture:
  //    NODE 02: 02_EXPOSURE | NODE 03: 03_WHITE_BALANCE | NODE 04: 04_PRIMARY_CORRECTION
  const neutralBaseCdl: AscCdlValues = {
    slope: [1, 1, 1],
    offset: [0, 0, 0],
    power: [1, 1, 1],
    saturation: 1,
  };
  const expOnlyCdl = combineCdlWithUserPrimary(
    neutralBaseCdl,
    {
      exposure: config.primary.exposure,
      contrast: 0,
      saturation: 0,
      temp: 0,
      tint: 0,
      wheels: DEFAULT_THREE_WAY_WHEELS,
    },
    config.workingSpace
  );
  const wbOnlyCdl = combineCdlWithUserPrimary(
    neutralBaseCdl,
    {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temp: config.primary.temp,
      tint: config.primary.tint,
      wheels: DEFAULT_THREE_WAY_WHEELS,
    },
    config.workingSpace
  );
  const primaryOnlyCdl = combineCdlWithUserPrimary(
    neutralBaseCdl,
    {
      ...config.primary,
      exposure: 0,
      temp: 0,
      tint: 0,
    },
    config.workingSpace
  );

  filesToWrite.push({
    fileName: '02_EXPOSURE.cdl',
    text: buildAscCdlXml(`${safeFolder}_02_EXPOSURE`, expOnlyCdl, isDwg),
  });
  filesToWrite.push({
    fileName: '03_WHITE_BALANCE.cdl',
    text: buildAscCdlXml(`${safeFolder}_03_WHITE_BALANCE`, wbOnlyCdl, isDwg),
  });
  filesToWrite.push({
    fileName: '04_PRIMARY_CORRECTION.cdl',
    text: buildAscCdlXml(`${safeFolder}_04_PRIMARY_CORRECTION`, primaryOnlyCdl, isDwg),
  });

  const fmtCdl = (c: AscCdlValues) => ({
    slope: c.slope.map((v) => v.toFixed(4)).join(' '),
    offset: c.offset.map((v) => v.toFixed(4)).join(' '),
    power: c.power.map((v) => v.toFixed(4)).join(' '),
    saturation: c.saturation.toFixed(4),
  });

  // Display-domain Rec.709 stage LUT compiler (Nodes 06..12 run AFTER Node 05 DWG -> Rec.709 DRT!)
  // Eliminates all fake DI^0.72 pivots and non-linear DWG/Rec.709 matrix distortions!
  const compileDisplayStageLut = (
    fn: (wr: number, wg: number, wb: number) => [number, number, number]
  ): CompiledLut3D => compileStageLut3D(cubeSize, fn);

  // Helper to write a stage LUT only if active, else mark passthrough cleanly
  const writeStageLut = (
    fileName: string,
    title: string,
    lut: CompiledLut3D | null
  ): { kind: 'lut' | 'passthrough'; lutRel?: string } => {
    if (!lut) return { kind: 'passthrough' };
    filesToWrite.push({
      fileName,
      text: serializeLut3DToCube(lut, title, commonSettings),
    });
    return { kind: 'lut', lutRel: `${relPrefix}/${fileName}` };
  };

  // 5. Decoupled Photochemical Stage LUTs in Display Rec.709 (Nodes 06..10, each strictly isolated!)
  const filmMasterEnabled = !disabled.film;
  const negLut =
    filmMasterEnabled && lab.negative.enabled
      ? compileDisplayStageLut((r, g, b) =>
          applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, negative: lab.negative })
        )
      : null;
  const devLut =
    filmMasterEnabled && lab.developer.enabled
      ? compileDisplayStageLut((r, g, b) =>
          applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, developer: lab.developer })
        )
      : null;
  const compLut =
    filmMasterEnabled && (lab.compression.enabled || lab.expand.enabled)
      ? compileDisplayStageLut((r, g, b) =>
          applyPhotochemicalStagesRgb(r, g, b, {
            ...DEFAULT_PHOTOCHEMICAL_LAB,
            compression: lab.compression,
            expand: lab.expand,
          })
        )
      : null;
  const printLut =
    filmMasterEnabled && lab.print.enabled
      ? compileDisplayStageLut((r, g, b) =>
          applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, print: lab.print })
        )
      : null;
  const cmyLut =
    filmMasterEnabled && lab.cmyHead.enabled
      ? compileDisplayStageLut((r, g, b) =>
          applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, cmyHead: lab.cmyHead })
        )
      : null;

  // NODE 11: LOOK ADJUSTMENTS in Display Rec.709 (Rec.709 Tone Recovery + HDR Zones + YRGB Curves + Split-Toning + Look LUT)
  const hdrZones = config.hdrZones ?? DEFAULT_HDR_ZONES;
  const hasHdr = !disabled.hdr && !isHdrZonesIdentity(hdrZones);
  const normCurves = normalizeRgbCurves(config.toneCurve, config.rgbCurves);
  const hasCustomCurve = !disabled.curve && !isRgbCurvesIdentity(normCurves);
  const evalRgb = hasCustomCurve ? buildRgbCurvesEvaluator(normCurves) : null;
  const recShadows = config.primary.shadows ?? 0;
  const recHighlights = config.primary.highlights ?? 0;
  const hasToneRecovery = !disabled.balance && (Math.abs(recShadows) > 0.002 || Math.abs(recHighlights) > 0.002);
  const hasLookLut = !disabled.looklut && Boolean(config.lookLut && config.lookLutIntensity > 0.001);
  const hasLookNode =
    hasToneRecovery ||
    hasHdr ||
    hasCustomCurve ||
    (!disabled.curve && Boolean(refNodeLuts.curveLut)) ||
    (!disabled.splittone && Boolean(refNodeLuts.splitLut)) ||
    hasLookLut;

  const lookLutCompiled = hasLookNode
    ? compileDisplayStageLut((r0, g0, b0) => {
        let r = r0,
          g = g0,
          b = b0;
        if (hasToneRecovery) [r, g, b] = applyRec709ToneRecoveryRgb(r, g, b, recShadows, recHighlights);
        if (hasHdr) [r, g, b] = applyHdrZoneWheelsRgb(r, g, b, hdrZones);
        if (!disabled.curve && refNodeLuts.curveLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.curveLut, r, g, b);
        if (evalRgb) {
          [r, g, b] = evalRgb(r, g, b);
        }
        if (!disabled.splittone && refNodeLuts.splitLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.splitLut, r, g, b);
        if (hasLookLut && config.lookLut) {
          const mix = clamp01(config.lookLutIntensity);
          const [lr, lg, lb] = sampleLut3DTetrahedral(config.lookLut, r, g, b);
          r = r + (lr - r) * mix;
          g = g + (lg - g) * mix;
          b = b + (lb - b) * mix;
        }
        return [r, g, b];
      })
    : null;

  // NODE 12: SECONDARY CORRECTIONS in Display Rec.709 (Semantic OKLCh Reference Hues + 6-Color Qualifiers)
  const sixHues = config.sixColorHues ?? DEFAULT_SIX_COLOR_HUES;
  const hasCustomHues = !disabled.hues && !isSixColorIdentity(sixHues);
  const hasSecondaryNode = (!disabled.hues && Boolean(refNodeLuts.huesLut)) || hasCustomHues;
  const secondaryLutCompiled = hasSecondaryNode
    ? compileDisplayStageLut((r0, g0, b0) => {
        let r = r0,
          g = g0,
          b = b0;
        if (!disabled.hues && refNodeLuts.huesLut) [r, g, b] = sampleLut3DTetrahedral(refNodeLuts.huesLut, r, g, b);
        if (hasCustomHues) [r, g, b] = applySixColorHuesRgb(r, g, b, sixHues);
        return [r, g, b];
      })
    : null;

  // 6. Assemble EXACT 13-Node Color-Managed DaVinci Resolve Architecture (100% parity with preview & Master LUT!)
  //    01 Input CST -> 02..04 Scene CDL -> 05 Output CST (DWG->Rec.709 DRT) -> 06..10 Photochemical -> 11 Look -> 12 Secondary -> 13 OFX
  const n01 = writeStageLut('01_INPUT_CST.cube', `${safeFolder}_01_INPUT_CST`, !disabled.cst ? cstInLut : null);
  const n05 = writeStageLut('05_OUTPUT_CST.cube', `${safeFolder}_05_OUTPUT_CST`, isDwg && !disabled.cst_out ? cstOutLut : null);
  const n06 = writeStageLut('06_FILM_NEGATIVE.cube', `${safeFolder}_06_FILM_NEGATIVE`, negLut);
  const n07 = writeStageLut('07_FILM_DEVELOPER.cube', `${safeFolder}_07_FILM_DEVELOPER`, devLut);
  const n08 = writeStageLut('08_FILM_COMPRESSION.cube', `${safeFolder}_08_FILM_COMPRESSION`, compLut);
  const n09 = writeStageLut('09_PRINT_FILM.cube', `${safeFolder}_09_PRINT_FILM`, printLut);
  const n10 = writeStageLut('10_CMY_COLOR_HEAD.cube', `${safeFolder}_10_CMY_COLOR_HEAD`, cmyLut);
  const n11 = writeStageLut('11_LOOK_ADJUSTMENTS.cube', `${safeFolder}_11_LOOK_ADJUSTMENTS`, lookLutCompiled);
  const n12 = writeStageLut('12_SECONDARY_CORRECTIONS.cube', `${safeFolder}_12_SECONDARY_CORRECTIONS`, secondaryLutCompiled);

  const hasAnyOfx = Boolean(
    config.filmTexture &&
      ((config.filmTexture.grainEnabled && config.filmTexture.grain > 0.01) ||
        (config.filmTexture.halationEnabled && config.filmTexture.halation > 0.01) ||
        (config.filmTexture.bloomEnabled && config.filmTexture.bloom > 0.01) ||
        (config.filmTexture.vignetteEnabled && Math.abs(config.filmTexture.vignetteExposure) > 0.02))
  );

  const nodes: DaVinciBridgeNodePayload[] = [
    { index: 1, id: 'input_cst', label: '01_INPUT_CST', color: 'Blue', enabled: !disabled.cst && n01.kind === 'lut', ...n01 },
    { index: 2, id: 'exposure', label: '02_EXPOSURE', color: 'Yellow', kind: 'cdl', enabled: !disabled.balance, cdl: fmtCdl(expOnlyCdl) },
    { index: 3, id: 'white_balance', label: '03_WHITE_BALANCE', color: 'Yellow', kind: 'cdl', enabled: !disabled.wb, cdl: fmtCdl(wbOnlyCdl) },
    { index: 4, id: 'primary_correction', label: '04_PRIMARY_CORRECTION', color: 'Yellow', kind: 'cdl', enabled: !disabled.balance, cdl: fmtCdl(primaryOnlyCdl) },
    { index: 5, id: 'output_cst', label: '05_OUTPUT_CST', color: 'Navy', enabled: isDwg && !disabled.cst_out && n05.kind === 'lut', ...n05 },
    { index: 6, id: 'film_negative', label: '06_FILM_NEGATIVE', color: 'Orange', enabled: n06.kind === 'lut', ...n06 },
    { index: 7, id: 'film_developer', label: '07_FILM_DEVELOPER', color: 'Orange', enabled: n07.kind === 'lut', ...n07 },
    { index: 8, id: 'film_compression', label: '08_FILM_COMPRESSION', color: 'Apricot', enabled: n08.kind === 'lut', ...n08 },
    { index: 9, id: 'print_film', label: '09_PRINT_FILM', color: 'Pink', enabled: n09.kind === 'lut', ...n09 },
    { index: 10, id: 'cmy_color_head', label: '10_CMY_COLOR_HEAD', color: 'Violet', enabled: n10.kind === 'lut', ...n10 },
    { index: 11, id: 'look_adjustments', label: '11_LOOK_ADJUSTMENTS', color: 'Teal', enabled: n11.kind === 'lut', ...n11 },
    { index: 12, id: 'secondary_corrections', label: '12_SECONDARY_CORRECTIONS', color: 'Lime', enabled: n12.kind === 'lut', ...n12 },
    { index: 13, id: 'optical_effects', label: '13_OPTICAL_EFFECTS', color: 'Purple', kind: 'ofx_placeholder', enabled: hasAnyOfx },
  ];

  // 7. Strictly separate spatial/temporal OFX effects (NEVER baked into LUTs!)
  const ofxEffectsNote: string[] = [];
  const ft = config.filmTexture;
  if (ft) {
    if (ft.grainEnabled && ft.grain > 0.01) {
      ofxEffectsNote.push(`Film Grain OFX (${ft.grainStock}): ${Math.round(ft.grain * 100)}% · Tamaño ${ft.grainSize.toFixed(1)}`);
    }
    if (ft.halationEnabled && ft.halation > 0.01) {
      ofxEffectsNote.push(`Halation OFX: ${Math.round(ft.halation * 100)}% · Umbral ${Math.round(ft.halationThreshold * 100)}%`);
    }
    if (ft.bloomEnabled && ft.bloom > 0.01) {
      ofxEffectsNote.push(`Glow / Bloom OFX: ${Math.round(ft.bloom * 100)}% · Umbral ${Math.round(ft.bloomThreshold * 100)}%`);
    }
    if (ft.vignetteEnabled && Math.abs(ft.vignetteExposure) > 0.02) {
      ofxEffectsNote.push(`Power Window Viñeta: ${ft.vignetteExposure.toFixed(2)} EV · Radio ${Math.round(ft.vignetteRadius * 100)}%`);
    }
  }

  const finalPrefix = `${safeAlbum}/${safeFolder}_${lutContentTag(filesToWrite.map((f) => f.text))}`;
  const relocate = (rel: string) => finalPrefix + rel.slice(relPrefix.length);

  return {
    mode,
    gradeName,
    versionName: versionName || `GS_${safeFolder}`,
    albumName,
    masterLutRel: relocate(`${relPrefix}/${masterFileName}`),
    nodes: nodes.map((n) => (n.lutRel ? { ...n, lutRel: relocate(n.lutRel) } : n)),
    filesToWrite,
    savePowerGrade: savePowerGrade || mode === 'apply_powergrade',
    ofxEffectsNote,
    gradeHash: computePowerGradeHash(config),
  };
}
