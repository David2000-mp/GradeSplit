/**
 * INTENZA Color — Closed-Loop Resolve Verification Engine (ΔE2000 Real)
 *
 * Measures actual post-apply color accuracy directly on DaVinci Resolve's live rendered output:
 *   1. Captures initial (Before) CIEDE2000, Tonal & Visual metrics against the client Reference
 *   2. Re-captures Resolve's rendered frame (`exportDaVinciCurrentFrame`) after applying grade/LUT
 *   3. Computes exact ISO/CIE 11664-6 CIEDE2000 on Resolve's real rendered pixels (After)
 *   4. Produces a structured Before vs. After verification table ready for UI & Client Report HTML/PDF
 */
import type { LoadedStill, NormalizedROI } from '../types';
import { ColorSimilarityReport, computeColorSimilarity } from './colorSimilarity';

export interface ResolveClosedLoopReport {
  verifiedAt: string;
  clipName: string;
  refName: string;
  resolveVersion: string | null;
  timecode: string | null;
  beforeDeltaE2000: number;
  afterDeltaE2000: number;
  deltaEImprovement: number;
  beforeMedianDeltaE2000: number;
  afterMedianDeltaE2000: number;
  beforeP95DeltaE2000: number;
  afterP95DeltaE2000: number;
  beforeVisualScore: number;
  afterVisualScore: number;
  beforeTonalScore: number;
  afterTonalScore: number;
  pctBelowJnd2Before: number | null;
  pctBelowJnd2After: number | null;
  improved: boolean;
  verdict: string;
  afterThumbUrl?: string | null;
  /** Signed residual Lab shift on Resolve's rendered output (After − Reference) */
  residualLab?: {
    deltaL: number;
    deltaA: number;
    deltaB: number;
    contrastDeltaL: number;
  };
}

export interface ClosedLoopRefinementDelta {
  needsRefinement: boolean;
  exposureDelta: number;
  contrastDelta: number;
  tempDelta: number;
  tintDelta: number;
  summary: string;
}

function clampVal(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Computes a damped, strictly bounded primary correction delta from the measured
 * residual error on DaVinci Resolve's live rendered output so the colorist can
 * refine ΔE2000 in 1 click and re-send as a new non-destructive version.
 */
export function computeClosedLoopRefinementDelta(
  report: ResolveClosedLoopReport
): ClosedLoopRefinementDelta {
  const res = report.residualLab;
  if (!res || report.afterDeltaE2000 <= 2.0) {
    return {
      needsRefinement: false,
      exposureDelta: 0,
      contrastDelta: 0,
      tempDelta: 0,
      tintDelta: 0,
      summary: 'Precisión broadcast alcanzada (ΔE₂₀₀₀ ≤ 2.0): no requiere refinamiento.',
    };
  }

  // After − Reference > 0 means Resolve output is brighter / warmer / more magenta than target -> subtract damped delta
  const damp = 0.55;
  const exposureDelta = +clampVal((-res.deltaL / 28) * damp, -0.35, 0.35).toFixed(3);
  const contrastDelta = +clampVal((-res.contrastDeltaL / 55) * damp, -0.12, 0.12).toFixed(3);
  const tempDelta = +clampVal((-res.deltaB / 24) * damp, -0.22, 0.22).toFixed(3);
  const tintDelta = +clampVal((-res.deltaA / 22) * damp, -0.18, 0.18).toFixed(3);

  const meaningful =
    Math.abs(exposureDelta) >= 0.015 ||
    Math.abs(contrastDelta) >= 0.01 ||
    Math.abs(tempDelta) >= 0.015 ||
    Math.abs(tintDelta) >= 0.015;

  if (!meaningful) {
    return {
      needsRefinement: false,
      exposureDelta: 0,
      contrastDelta: 0,
      tempDelta: 0,
      tintDelta: 0,
      summary: 'Error residual global mínimo; usa curvas selectivas o zona local para afinar.',
    };
  }

  const parts: string[] = [];
  if (Math.abs(exposureDelta) >= 0.015) parts.push(`Exp ${exposureDelta > 0 ? '+' : ''}${exposureDelta.toFixed(2)}`);
  if (Math.abs(tempDelta) >= 0.015) parts.push(`Temp ${tempDelta > 0 ? '+' : ''}${tempDelta.toFixed(2)}`);
  if (Math.abs(tintDelta) >= 0.015) parts.push(`Tint ${tintDelta > 0 ? '+' : ''}${tintDelta.toFixed(2)}`);
  if (Math.abs(contrastDelta) >= 0.01) parts.push(`Con ${contrastDelta > 0 ? '+' : ''}${contrastDelta.toFixed(2)}`);

  return {
    needsRefinement: true,
    exposureDelta,
    contrastDelta,
    tempDelta,
    tintDelta,
    summary: `Ajuste residual sugerido: ${parts.join(' · ')}`,
  };
}

export function buildClosedLoopVerifyReport(params: {
  refStill: LoadedStill;
  beforeReport: ColorSimilarityReport;
  afterResolveStill: LoadedStill;
  roi?: NormalizedROI | null;
  resolveVersion?: string | null;
  clipName?: string | null;
  timecode?: string | null;
}): ResolveClosedLoopReport {
  const {
    refStill,
    beforeReport,
    afterResolveStill,
    roi = null,
    resolveVersion = null,
    clipName = null,
    timecode = null,
  } = params;

  const afterReport = computeColorSimilarity(refStill, afterResolveStill, roi);

  const bSci = beforeReport.scientificMetrics;
  const aSci = afterReport.scientificMetrics;

  const beforeDe = bSci ? bSci.chromaticDifference.meanDeltaE2000 : beforeReport.meanDeltaE;
  const afterDe = aSci ? aSci.chromaticDifference.meanDeltaE2000 : afterReport.meanDeltaE;
  const beforeMed = bSci ? bSci.chromaticDifference.medianDeltaE2000 : beforeReport.meanDeltaE;
  const afterMed = aSci ? aSci.chromaticDifference.medianDeltaE2000 : afterReport.meanDeltaE;
  const beforeP95 = bSci ? bSci.chromaticDifference.p95DeltaE2000 : beforeReport.meanDeltaE;
  const afterP95 = aSci ? aSci.chromaticDifference.p95DeltaE2000 : afterReport.meanDeltaE;

  const beforeTonal = bSci
    ? bSci.tonalSimilarity.score
    : Math.round((beforeReport.toneCurveScore + beforeReport.contrastScore) / 2);
  const afterTonal = aSci
    ? aSci.tonalSimilarity.score
    : Math.round((afterReport.toneCurveScore + afterReport.contrastScore) / 2);

  const beforeVisual = bSci ? bSci.visualSimilarity.score : beforeReport.overall;
  const afterVisual = aSci ? aSci.visualSimilarity.score : afterReport.overall;

  const deltaEImprovement = +(beforeDe - afterDe).toFixed(2);
  const improved = afterDe < beforeDe || afterVisual > beforeVisual;

  let verdict: string;
  if (afterDe <= 2.0) {
    verdict = 'Verificado en Resolve: precisión broadcast (ΔE₂₀₀₀ ≤ 2.0 JND)';
  } else if (afterDe <= 4.0 && deltaEImprovement > 0) {
    verdict = `Verificado en Resolve: mejora sólida (−${deltaEImprovement.toFixed(2)} ΔE₂₀₀₀)`;
  } else if (deltaEImprovement > 0.25) {
    verdict = `Verificado en Resolve: convergencia positiva (−${deltaEImprovement.toFixed(2)} ΔE₂₀₀₀)`;
  } else if (Math.abs(deltaEImprovement) <= 0.25) {
    verdict = 'Verificado en Resolve: sin cambio significativo respecto a la entrada';
  } else {
    verdict = `Alerta Resolve: ΔE₂₀₀₀ aumentó (+${Math.abs(deltaEImprovement).toFixed(2)}) — revisa CST / color management`;
  }

  return {
    verifiedAt: new Date().toISOString(),
    clipName: clipName || afterResolveStill.name,
    refName: refStill.name,
    resolveVersion,
    timecode,
    beforeDeltaE2000: +beforeDe.toFixed(2),
    afterDeltaE2000: +afterDe.toFixed(2),
    deltaEImprovement,
    beforeMedianDeltaE2000: +beforeMed.toFixed(2),
    afterMedianDeltaE2000: +afterMed.toFixed(2),
    beforeP95DeltaE2000: +beforeP95.toFixed(2),
    afterP95DeltaE2000: +afterP95.toFixed(2),
    beforeVisualScore: beforeVisual,
    afterVisualScore: afterVisual,
    beforeTonalScore: beforeTonal,
    afterTonalScore: afterTonal,
    pctBelowJnd2Before: bSci ? bSci.chromaticDifference.pctBelowJnd2 : null,
    pctBelowJnd2After: aSci ? aSci.chromaticDifference.pctBelowJnd2 : null,
    improved,
    verdict,
    afterThumbUrl: afterResolveStill.thumbUrl || null,
    residualLab: {
      deltaL: aSci?.chromaticDifference.meanDeltaL ?? afterReport.exposureDeltaL,
      deltaA: aSci?.chromaticDifference.meanDeltaA ?? 0,
      deltaB: aSci?.chromaticDifference.meanDeltaB ?? 0,
      contrastDeltaL: aSci?.tonalSimilarity.contrastDeltaL ?? afterReport.contrastDelta,
    },
  };
}
