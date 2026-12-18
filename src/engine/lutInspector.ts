import { CompiledLut3D } from './lutGenerator';
import { sampleLut3DTetrahedral } from './colorSpaceEngine';
import { oklabToOklch, rgb01ToOklab } from './oklabEngine';

export type LutSpaceDomain = 'rec709' | 'dwg_intermediate' | 'log' | 'unknown';

export interface LutInspectionReport {
  name: string;
  size: number;
  expectedEntries: number;
  actualEntries: number;
  hasInvalidNumbers: boolean;
  minRgb: [number, number, number];
  maxRgb: [number, number, number];
  blackPointRgb: [number, number, number];
  midGrayRgb: [number, number, number];
  whitePointRgb: [number, number, number];
  /** Mean OKLCh chroma injected onto pure neutral gray ramp (0.10..0.90) */
  neutralRampMeanChroma: number;
  /** Max OKLCh chroma injected onto any neutral gray sample */
  neutralRampMaxChroma: number;
  /** True if LUT injects strong green-yellow cast on grays/blacks (h in 85..145°, C > 0.08) */
  hasStrongGreenYellowCast: boolean;
  /** Estimated midtone contrast slope on neutral ramp */
  midtoneSlope: number;
  /** True if LUT looks like a Log -> Rec.709 technical conversion LUT */
  looksLikeLogToRec709: boolean;
  /** True if LUT is a self-generated GradeSplit modular/DWG stage LUT (e.g. AUTOMATCH / 10_LOOK_ADJUSTMENTS) */
  isGradeSplitInternalStageLut: boolean;
  detectedInputSpace: LutSpaceDomain;
  detectedOutputSpace: LutSpaceDomain;
  detectedGamma: string;
  detectedGamut: string;
  extremeClipPct: number;
  warnings: string[];
}

export interface LutCompatibilityResult {
  compatible: boolean;
  reason: string;
  report: LutInspectionReport;
}

const LOG_NAME_RE =
  /\b(dwg|davinci.?wide|davinci.?int|slog\d?|s-log\d?|clog\d?|c-log\d?|dlog|d-log|vlog|v-log|logc\d?|redlog\w*|bmdfilm|cineon|arri.?log\w*|apple.?log|f-?log\d?|n-?log|s-?gamut\w*|v-?gamut|blackmagic\s+(broadcast|gen\s*[456]|pocket|ursa|cinema|production|film)|gen\s*[456]\s+(film|video|extended|davinci))\b/i;
const TO_709_RE =
  /(to.?709|to.?rec\.?(709|2020)|to.?2020|to.?hlg|to.?pq|to.?st2084|to.?extended|to.?video|to.?linear|to.?srgb|to.?p3|->\s*(709|rec|video|hlg|pq)|film\s+to\s+|log\s+to\s+|linear\s+to\s+|log2rec|\bhlg\b|\bst2084\b|\bpq\b|vfx\s*io|\baces\b|\bcst\b|conversion|technical)/i;
const INTERNAL_GS_RE =
  /(automatch|intenza_timeline|01_input_cst|05_output_cst|05_film_negative|06_film_developer|07_film_compression|08_print_film|09_cmy_color_head|10_look_adjust|11_look_adjust|11_secondary|12_secondary|13_output_cst|_master_(33|65)cube)/i;

/**
 * Fast, zero-I/O metadata compatibility gate shared by the LUT Library Sidebar,
 * LUT Recommender, and strict slot validator. Ensures LUTs incompatible with the
 * Display Rec.709 Look slot (e.g. Blackmagic Broadcast Film to Rec2020 HLG, Log->709,
 * camera vendor technical LUTs, DWG/AUTOMATCH internal stages) are filtered out BEFORE
 * the user clicks them.
 */
export function isLutMetadataCompatibleWithSlot(
  meta: { name?: string; relPath?: string; pack?: string; spaceTag?: string; category?: string },
  slotDomain: 'rec709_look' | 'log_cst'
): { compatible: boolean; reason?: string } {
  const fullId = `${meta.name ?? ''} ${meta.relPath ?? ''} ${meta.pack ?? ''}`;
  const isInternal = INTERNAL_GS_RE.test(fullId);

  if (slotDomain === 'rec709_look') {
    if (isInternal) {
      return {
        compatible: false,
        reason: 'LUT interna de etapa modular (AUTOMATCH / CST), no es un Look LUT Rec.709.',
      };
    }
    if (meta.category === 'conversion' || meta.category === 'camera') {
      return {
        compatible: false,
        reason: 'LUT técnica de cámara o conversión Log/HDR, incompatible con la ranura Look Rec.709.',
      };
    }
    if (meta.spaceTag === 'Log' || meta.spaceTag === 'Log → Rec.709') {
      return {
        compatible: false,
        reason: `Requiere entrada ${meta.spaceTag}, incompatible con la ranura Display Rec.709.`,
      };
    }
    if (LOG_NAME_RE.test(fullId) || TO_709_RE.test(fullId)) {
      return {
        compatible: false,
        reason: 'LUT de conversión técnica / entrada Log o salida HDR/Rec.2020, incompatible con Display Rec.709.',
      };
    }
    return { compatible: true };
  }

  // slotDomain === 'log_cst'
  if (isInternal && !/01_input_cst/i.test(meta.name ?? '')) {
    return { compatible: false, reason: 'No es una LUT técnica de conversión CST de entrada.' };
  }
  return { compatible: true };
}

/**
 * Performs a full mathematical & metadata audit of any 3D `.cube` LUT:
 * - Size, domain bounds, extreme values, NaN/Inf check
 * - Neutral ramp transfer curve (detects Log->709 conversion vs Rec.709 creative vs DWG stage)
 * - Neutral-axis chromaticity cast (flags heavy fluorescent green-yellow / extreme cast LUTs)
 */
export function inspectLut3D(
  lut: CompiledLut3D,
  meta?: { name?: string; relPath?: string; pack?: string; spaceTag?: string }
): LutInspectionReport {
  const { size, data } = lut;
  const expectedEntries = size * size * size * 3;
  const actualEntries = data.length;
  const name = meta?.name ?? 'LUT 3D';
  const fullId = `${meta?.name ?? ''} ${meta?.relPath ?? ''} ${meta?.pack ?? ''}`;

  let hasInvalidNumbers = false;
  let minR = 1e9, minG = 1e9, minB = 1e9;
  let maxR = -1e9, maxG = -1e9, maxB = -1e9;
  let extremeCount = 0;
  const totalTriplets = Math.floor(data.length / 3);

  for (let i = 0; i < data.length; i += 3) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      hasInvalidNumbers = true;
      continue;
    }
    if (r < minR) minR = r;
    if (g < minG) minG = g;
    if (b < minB) minB = b;
    if (r > maxR) maxR = r;
    if (g > maxG) maxG = g;
    if (b > maxB) maxB = b;
    if (r < -0.02 || g < -0.02 || b < -0.02 || r > 1.02 || g > 1.02 || b > 1.02) {
      extremeCount++;
    }
  }

  const blackPointRgb = sampleLut3DTetrahedral(lut, 0, 0, 0);
  const p20 = sampleLut3DTetrahedral(lut, 0.20, 0.20, 0.20);
  const p35 = sampleLut3DTetrahedral(lut, 0.35, 0.35, 0.35);
  const midGrayRgb = sampleLut3DTetrahedral(lut, 0.50, 0.50, 0.50);
  const p65 = sampleLut3DTetrahedral(lut, 0.65, 0.65, 0.65);
  const whitePointRgb = sampleLut3DTetrahedral(lut, 1, 1, 1);

  const luma = (rgb: [number, number, number]) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const midtoneSlope = (luma(p65) - luma(p35)) / 0.30;
  const lowCollapse = luma(p20);

  // Measure neutral ramp chroma & fluorescent green-yellow signature
  const rampPoints = [0.05, 0.12, 0.22, 0.35, 0.50, 0.65, 0.80, 0.90];
  let chromaSum = 0;
  let maxChroma = 0;
  let greenYellowHits = 0;
  for (const v of rampPoints) {
    const [ro, go, bo] = sampleLut3DTetrahedral(lut, v, v, v);
    const [L, a, b] = rgb01ToOklab(ro, go, bo);
    const [, C, h] = oklabToOklch(L, a, b);
    chromaSum += C;
    if (C > maxChroma) maxChroma = C;
    if (C > 0.085 && h >= 85 && h <= 148) {
      greenYellowHits++;
    }
  }
  const neutralRampMeanChroma = chromaSum / rampPoints.length;
  const hasStrongGreenYellowCast = greenYellowHits >= 2;

  const isGradeSplitInternalStageLut = INTERNAL_GS_RE.test(fullId);
  const nameSaysLog = LOG_NAME_RE.test(fullId) || meta?.spaceTag === 'Log' || meta?.spaceTag === 'Log → Rec.709';
  const nameSaysTo709 = TO_709_RE.test(fullId) || meta?.spaceTag === 'Log → Rec.709';
  const nameSaysDwg = /\b(dwg|davinci.?wide|davinci.?int)\b/i.test(fullId);

  // Heuristic: a Log->Rec.709 LUT has high midtone contrast (>1.65) AND crushes 0.20 log black to < 0.08 display
  const curveLooksLikeLogTo709 = midtoneSlope > 1.65 && lowCollapse < 0.085;
  const looksLikeLogToRec709 = nameSaysTo709 || (nameSaysLog && midtoneSlope > 1.35) || curveLooksLikeLogTo709;

  let detectedInputSpace: LutSpaceDomain = 'rec709';
  let detectedOutputSpace: LutSpaceDomain = 'rec709';
  let detectedGamma = 'Rec.709 / Gamma 2.4';
  let detectedGamut = 'Rec.709';

  if (nameSaysDwg || (isGradeSplitInternalStageLut && /\b(05_|06_|07_|08_|09_|10_|11_)/.test(fullId))) {
    detectedInputSpace = 'dwg_intermediate';
    detectedOutputSpace = nameSaysTo709 || /13_output_cst/i.test(fullId) ? 'rec709' : 'dwg_intermediate';
    detectedGamma = 'DaVinci Intermediate';
    detectedGamut = 'DaVinci Wide Gamut';
  } else if (looksLikeLogToRec709 || nameSaysLog) {
    detectedInputSpace = 'log';
    detectedOutputSpace = 'rec709';
    detectedGamma = 'Camera Log → Gamma 2.4';
    detectedGamut = 'Wide Camera Gamut → Rec.709';
  }

  const warnings: string[] = [];
  if (hasInvalidNumbers || actualEntries < expectedEntries) {
    warnings.push('LUT dañada o incompleta (valores NaN/Inf o tamaño inconsistente).');
  }
  if (isGradeSplitInternalStageLut) {
    warnings.push('LUT interna exportada por GradeSplit/AUTOMATCH (no es un Look LUT creativo Rec.709).');
  }
  if (detectedInputSpace === 'log') {
    warnings.push('LUT diseñada para entrada Log (Log → Rec.709); no debe aplicarse sobre imagen ya convertida a Rec.709.');
  }
  if (detectedInputSpace === 'dwg_intermediate') {
    warnings.push('LUT de espacio DWG/Intermediate; incompatible con ranuras Display Rec.709.');
  }
  if (hasStrongGreenYellowCast) {
    warnings.push(
      `Dominante verde-amarilla intensa sobre eje neutro (C_max=${maxChroma.toFixed(3)}, negro=${blackPointRgb
        .map((v) => v.toFixed(2))
        .join('/')}).`
    );
  }
  if (neutralRampMeanChroma > 0.095) {
    warnings.push(`Desplazamiento cromático extremo en grises neutros (C_mean=${neutralRampMeanChroma.toFixed(3)}).`);
  }

  return {
    name,
    size,
    expectedEntries,
    actualEntries,
    hasInvalidNumbers,
    minRgb: [+minR.toFixed(4), +minG.toFixed(4), +minB.toFixed(4)],
    maxRgb: [+maxR.toFixed(4), +maxG.toFixed(4), +maxB.toFixed(4)],
    blackPointRgb: [+blackPointRgb[0].toFixed(4), +blackPointRgb[1].toFixed(4), +blackPointRgb[2].toFixed(4)],
    midGrayRgb: [+midGrayRgb[0].toFixed(4), +midGrayRgb[1].toFixed(4), +midGrayRgb[2].toFixed(4)],
    whitePointRgb: [+whitePointRgb[0].toFixed(4), +whitePointRgb[1].toFixed(4), +whitePointRgb[2].toFixed(4)],
    neutralRampMeanChroma: +neutralRampMeanChroma.toFixed(4),
    neutralRampMaxChroma: +maxChroma.toFixed(4),
    hasStrongGreenYellowCast,
    midtoneSlope: +midtoneSlope.toFixed(3),
    looksLikeLogToRec709,
    isGradeSplitInternalStageLut,
    detectedInputSpace,
    detectedOutputSpace,
    detectedGamma,
    detectedGamut,
    extremeClipPct: +((extremeCount / Math.max(1, totalTriplets)) * 100).toFixed(2),
    warnings,
  };
}

/**
 * Strict Color-Space Compatibility Gate (Section 3):
 * Refuses to apply any LUT whose detected input space does not match the real working domain of the slot!
 */
export function validateLutForSlot(
  lut: CompiledLut3D,
  slotDomain: 'rec709_look' | 'log_cst',
  meta?: { name?: string; relPath?: string; pack?: string; spaceTag?: string }
): LutCompatibilityResult {
  const report = inspectLut3D(lut, meta);

  if (report.hasInvalidNumbers || report.actualEntries < report.expectedEntries || report.size < 2) {
    return {
      compatible: false,
      reason: `LUT inválida (${report.name}): tamaño o datos numéricos corruptos.`,
      report,
    };
  }

  if (slotDomain === 'rec709_look') {
    if (report.isGradeSplitInternalStageLut) {
      return {
        compatible: false,
        reason: `Bloqueada "${report.name}": es una LUT de etapa interna exportada por GradeSplit/AUTOMATCH, no un Look LUT Rec.709.`,
        report,
      };
    }
    if (report.detectedInputSpace !== 'rec709') {
      return {
        compatible: false,
        reason: `Bloqueada "${report.name}": requiere entrada ${report.detectedInputSpace.toUpperCase()} (${report.detectedGamma}), incompatible con la ranura Display Rec.709.`,
        report,
      };
    }
    return {
      compatible: true,
      reason: `Compatible con Display Rec.709 (${report.size}³, pendiente=${report.midtoneSlope}, C_neutro=${report.neutralRampMeanChroma}).`,
      report,
    };
  }

  // slotDomain === 'log_cst'
  if (report.isGradeSplitInternalStageLut && !/01_input_cst/i.test(meta?.name ?? '')) {
    return {
      compatible: false,
      reason: `Bloqueada "${report.name}": no es una LUT técnica de conversión CST.`,
      report,
    };
  }
  return {
    compatible: true,
    reason: `Compatible como LUT CST de entrada (${report.size}³, ${report.detectedGamma}).`,
    report,
  };
}
