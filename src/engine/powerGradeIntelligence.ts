/**
 * INTENZA Color — PowerGrade Intelligence Engine (Commercial Pillar F)
 *
 * Analyzes saved PowerGrade presets (and Resolve gallery items), computes structured
 * chromatic/tonal fingerprints, compares two PowerGrades objectively, and recommends
 * the best starting PowerGrades for a target ReferenceIntelligenceProfile.
 */
import { ReferenceIntelligenceProfile } from './referenceIntelligence';
import type { PowerGradePrimaryAdjust } from './powerGradeEngine';
import type { ToneCurvePoints } from '../components/ToneCurveEditor';
import type { PhotochemicalLabState } from './photochemicalEngine';

export interface AnalyzablePowerGrade {
  id: string;
  name: string;
  savedAt?: string;
  tags?: string[];
  primary: PowerGradePrimaryAdjust;
  toneCurve?: ToneCurvePoints;
  photochemicalLab?: PhotochemicalLabState;
  lookLutFilePath?: string;
  lookLutIntensity?: number;
}

export interface PowerGradeFingerprint {
  id: string;
  name: string;
  /** Estimated color temperature bias (-100 cool .. +100 warm) */
  warmthBias: number;
  /** Green (-100) .. Magenta (+100) bias */
  tintBias: number;
  /** Contrast intensity (-100 soft/matte .. +100 punchy) */
  contrastBias: number;
  /** Exposure lift/pull in stops (-3 .. +3) */
  exposureBias: number;
  /** Saturation bias (-100 monochrome .. +100 vivid) */
  saturationBias: number;
  /** Split-tone index: negative = cool shadows / warm highlights (Teal & Orange), positive = inverted */
  splitToneVector: number;
  /** Human-readable look classification tags */
  traits: string[];
  hasLookLut: boolean;
  filmPrintId: string | null;
}

export interface PowerGradeComparison {
  gradeA: string;
  gradeB: string;
  similarityScore: number; // 0..100
  warmthDelta: number;
  contrastDelta: number;
  saturationDelta: number;
  exposureDelta: number;
  differences: string[];
}

export interface PowerGradeRecommendation {
  presetId: string;
  presetName: string;
  compatibilityScore: number; // 0..100
  fingerprint: PowerGradeFingerprint;
  reasons: string[];
  chromaticDiffSummary: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function analyzePowerGrade(pg: AnalyzablePowerGrade): PowerGradeFingerprint {
  const p = pg.primary;
  // Primary temp/tint are in [-1..+1] -> scale to [-100..+100]
  const warmthBias = clamp(Math.round((p.temp ?? 0) * 100), -100, 100);
  const tintBias = clamp(Math.round((p.tint ?? 0) * 100), -100, 100);

  // Primary contrast is in [-0.4..+0.6]; toneCurve is [y0, y25, y50, y75, y100]
  let contrastBias = (p.contrast ?? 0) * 110;
  if (pg.photochemicalLab?.developer.enabled) {
    contrastBias += (pg.photochemicalLab.developer.contrast ?? 0) * 65;
  }
  if (pg.toneCurve && pg.toneCurve.length === 5) {
    const blackLift = pg.toneCurve[0] ?? 0;
    const whiteCap = pg.toneCurve[4] ?? 1;
    contrastBias -= blackLift * 140; // lifted matte blacks lower perceived contrast
    contrastBias -= (1 - whiteCap) * 80;
  }
  contrastBias = clamp(Math.round(contrastBias), -100, 100);

  const exposureBias = +(p.exposure ?? 0).toFixed(2);
  let satRaw = (p.saturation ?? 0) * 100;
  if (pg.photochemicalLab?.developer.enabled) {
    satRaw += (pg.photochemicalLab.developer.colorBoost ?? 0) * 45;
  }
  if (pg.photochemicalLab?.print.enabled) {
    satRaw += (pg.photochemicalLab.print.saturation ?? 0) * 55;
  }
  const saturationBias = clamp(Math.round(satRaw), -100, 100);

  // Split-toning from 3-way wheels (lift vs gain x-axis warmth) + photochemical print trims
  const liftWarm = ((p.wheels?.lift?.x ?? 0) + (pg.photochemicalLab?.print.shadowWarm ?? 0)) * 100;
  const gainWarm = ((p.wheels?.gain?.x ?? 0) + (pg.photochemicalLab?.print.highlightWarm ?? 0)) * 100;
  const splitToneVector = clamp(Math.round(liftWarm - gainWarm), -100, 100);

  const traits: string[] = [];
  if (warmthBias >= 15) traits.push('Cálido');
  else if (warmthBias <= -15) traits.push('Frío');
  else traits.push('Neutro');

  if (contrastBias >= 18) traits.push('Alto contraste');
  else if (contrastBias <= -18) traits.push('Suave / Matte');

  if (saturationBias <= -20) traits.push('Desaturado');
  else if (saturationBias >= 20) traits.push('Vívido');

  if (splitToneVector <= -10) traits.push('Split Teal/Ámbar');
  else if (splitToneVector >= 10) traits.push('Sombras cálidas');

  const filmPrintId =
    pg.photochemicalLab?.print.enabled && pg.photochemicalLab.print.profileId
      ? pg.photochemicalLab.print.profileId
      : null;
  if (filmPrintId) traits.push(`Print ${filmPrintId}`);

  return {
    id: pg.id,
    name: pg.name,
    warmthBias,
    tintBias,
    contrastBias,
    exposureBias,
    saturationBias,
    splitToneVector,
    traits,
    hasLookLut: Boolean(pg.lookLutFilePath && (pg.lookLutIntensity ?? 1) > 0.05),
    filmPrintId,
  };
}

export function comparePowerGrades(
  a: AnalyzablePowerGrade,
  b: AnalyzablePowerGrade
): PowerGradeComparison {
  const fa = analyzePowerGrade(a);
  const fb = analyzePowerGrade(b);

  const warmthDelta = fb.warmthBias - fa.warmthBias;
  const contrastDelta = fb.contrastBias - fa.contrastBias;
  const saturationDelta = fb.saturationBias - fa.saturationBias;
  const exposureDelta = +(fb.exposureBias - fa.exposureBias).toFixed(2);
  const splitDelta = Math.abs(fb.splitToneVector - fa.splitToneVector);

  const dist =
    Math.abs(warmthDelta) / 45 +
    Math.abs(contrastDelta) / 45 +
    Math.abs(saturationDelta) / 45 +
    Math.abs(exposureDelta) / 1.5 +
    splitDelta / 50;

  const similarityScore = clamp(Math.round(100 * Math.exp(-dist * 0.42)), 0, 100);
  const differences: string[] = [];

  if (Math.abs(warmthDelta) >= 12) {
    differences.push(`${fb.name} es ${warmthDelta > 0 ? 'más cálido' : 'más frío'} (${warmthDelta > 0 ? '+' : ''}${warmthDelta})`);
  }
  if (Math.abs(contrastDelta) >= 12) {
    differences.push(`${fb.name} tiene ${contrastDelta > 0 ? 'mayor' : 'menor'} contraste (${contrastDelta > 0 ? '+' : ''}${contrastDelta})`);
  }
  if (Math.abs(saturationDelta) >= 12) {
    differences.push(`Diferencia de saturación: ${saturationDelta > 0 ? '+' : ''}${saturationDelta}`);
  }
  if (Math.abs(exposureDelta) >= 0.25) {
    differences.push(`Diferencia de exposición: ${exposureDelta > 0 ? '+' : ''}${exposureDelta} EV`);
  }
  if (differences.length === 0) {
    differences.push('Ambos PowerGrades comparten un perfil tonal y cromático muy cercano.');
  }

  return {
    gradeA: fa.name,
    gradeB: fb.name,
    similarityScore,
    warmthDelta,
    contrastDelta,
    saturationDelta,
    exposureDelta,
    differences,
  };
}

/**
 * Ranks saved PowerGrades as starting points for a target ReferenceIntelligenceProfile.
 */
export function rankPowerGradesForReference(
  ref: ReferenceIntelligenceProfile,
  presets: AnalyzablePowerGrade[]
): PowerGradeRecommendation[] {
  // Derive target bias expectations from the Reference Intelligence profile
  // Neutral daylight baseline = 5800K; lower CCT = warm target (+), higher CCT = cool target (-)
  const targetWarmth = clamp((5800 - ref.temperature.estimatedKelvin) / 38, -70, 70);
  const targetTint = clamp(ref.temperature.tintShiftA * 2.5, -50, 50);
  const targetContrast = clamp((ref.tonal.dynamicRangeL - 68) * 1.4 - (ref.tonal.p2L - 6) * 2.2, -65, 65);
  const targetSat = clamp((ref.saturation.meanChroma - 21) * 2.4, -70, 70);
  const targetSplit = clamp((ref.zones.shadows.meanB - ref.zones.highlights.meanB) * 3.0, -60, 60);

  return presets
    .map((preset) => {
      const fp = analyzePowerGrade(preset);
      const dWarm = Math.abs(fp.warmthBias - targetWarmth);
      const dTint = Math.abs(fp.tintBias - targetTint);
      const dCon = Math.abs(fp.contrastBias - targetContrast);
      const dSat = Math.abs(fp.saturationBias - targetSat);
      const dSplit = Math.abs(fp.splitToneVector - targetSplit);

      const weightedErr =
        (dWarm / 45) * 0.30 +
        (dCon / 45) * 0.25 +
        (dSat / 45) * 0.20 +
        (dSplit / 50) * 0.15 +
        (dTint / 40) * 0.10;

      const compatibilityScore = clamp(Math.round(100 * Math.exp(-weightedErr * 0.85)), 0, 100);

      const reasons: string[] = [];
      if (dWarm < 18) reasons.push('Temperatura alineada con la referencia');
      if (dCon < 18) reasons.push('Curva de contraste afín');
      if (dSat < 18) reasons.push('Densidad de saturación coherente');
      if (dSplit < 18 && Math.abs(targetSplit) > 8) reasons.push('Split-toning compatible');
      if (reasons.length === 0) reasons.push('Punto de partida editable (requiere ajuste de balance/contraste)');

      const diffParts: string[] = [];
      const wSigned = Math.round(fp.warmthBias - targetWarmth);
      if (Math.abs(wSigned) >= 15) diffParts.push(wSigned > 0 ? 'más cálido que Ref' : 'más frío que Ref');
      const cSigned = Math.round(fp.contrastBias - targetContrast);
      if (Math.abs(cSigned) >= 15) diffParts.push(cSigned > 0 ? 'más contraste' : 'menos contraste');
      const sSigned = Math.round(fp.saturationBias - targetSat);
      if (Math.abs(sSigned) >= 15) diffParts.push(sSigned > 0 ? 'más saturado' : 'más contenido');

      return {
        presetId: preset.id,
        presetName: preset.name,
        compatibilityScore,
        fingerprint: fp,
        reasons,
        chromaticDiffSummary:
          diffParts.length > 0 ? diffParts.join(' · ') : 'Balance cercano a la referencia',
      };
    })
    .sort((a, b) => b.compatibilityScore - a.compatibilityScore);
}
