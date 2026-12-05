import { LoadedStill } from '../types';
import { ColorSimilarityReport, computeColorSimilarity } from './colorSimilarity';
import { rankReferencesForClip } from './referenceMatcher';
import { compileMatchLut3D, LutMatchSettings, serializeLut3DToCube } from './lutGenerator';

export interface BatchClipMatch {
  clip: LoadedStill;
  bestRef: LoadedStill;
  bestReport: ColorSimilarityReport;
  avgAllRefs: number;
  allRefScores: Array<{ refId: string; refName: string; score: number }>;
  /** how alike clip and reference are in light and scene (what decides the pairing) */
  affinityPct: number;
}

export interface BatchMatchSummary {
  items: BatchClipMatch[];
  avgBestMatch: number;
  avgGlobalMatch: number;
  readyCount: number; // >= 80%
  refineCount: number; // 65% - 79%
  priorityCount: number; // < 65%
}

/**
 * Automatically evaluates every clip against every client reference
 * and pairs each clip with its closest matching client reference.
 */
/** Pairs one clip with its closest client reference (one unit of work, so callers can chunk). */
export function matchBatchClip(clientRefs: LoadedStill[], clip: LoadedStill): BatchClipMatch {
  // Pair by light and scene (same criterion as the Visor selector), not by whichever look the clip already
  // resembles: a flat or wrongly graded clip must still get the reference shot in the same conditions.
  const top = rankReferencesForClip(clip, clientRefs, 1).matches[0];
  const bestRef = top?.still ?? clientRefs[0];
  let bestReport: ColorSimilarityReport | null = null;
  const allRefScores: Array<{ refId: string; refName: string; score: number }> = [];
  for (const ref of clientRefs) {
    const rep = computeColorSimilarity(ref, clip);
    allRefScores.push({ refId: ref.id, refName: ref.name, score: rep.overall });
    if (ref.id === bestRef.id) bestReport = rep;
  }
  const avgAllRefs = Math.round(allRefScores.reduce((acc, s) => acc + s.score, 0) / allRefScores.length);
  return { clip, bestRef, bestReport: bestReport ?? computeColorSimilarity(bestRef, clip), avgAllRefs, allRefScores, affinityPct: top?.affinityPct ?? 0 };
}

const CAMERA_BRANDS: Array<[string, RegExp]> = [
  ['sony', /sony|s-?log|xavc|ilce|\bfx[369]\b|\ba7s?(?:iii|iv|\b)/i],
  ['dji', /dji|d-?log/i],
  ['canon', /canon|c-?log/i],
  ['panasonic', /panasonic|lumix|v-?log/i],
  ['nikon', /nikon|n-?log/i],
  ['fujifilm', /fuji|f-?log/i],
  ['blackmagic', /blackmagic|bmpcc|braw/i],
  ['arri', /arri|log-?c/i],
  ['red', /\bred\b|redwide|log3g10/i],
  ['apple', /iphone|apple log/i],
  ['gopro', /gopro/i],
];

/** Camera brand named in a file name / PowerGrade name, or null when none is named. */
export function cameraBrandOf(text: string): string | null {
  for (const [brand, re] of CAMERA_BRANDS) if (re.test(text)) return brand;
  return null;
}

export function summarizeBatch(items: BatchClipMatch[]): BatchMatchSummary {
  if (items.length === 0) {
    return { items: [], avgBestMatch: 0, avgGlobalMatch: 0, readyCount: 0, refineCount: 0, priorityCount: 0 };
  }
  const avgBestMatch = Math.round(items.reduce((acc, it) => acc + it.bestReport.overall, 0) / items.length);
  const avgGlobalMatch = Math.round(items.reduce((acc, it) => acc + it.avgAllRefs, 0) / items.length);
  let readyCount = 0;
  let refineCount = 0;
  let priorityCount = 0;
  for (const it of items) {
    if (it.bestReport.overall >= 80) readyCount++;
    else if (it.bestReport.overall >= 65) refineCount++;
    else priorityCount++;
  }
  return { items, avgBestMatch, avgGlobalMatch, readyCount, refineCount, priorityCount };
}

/**
 * Automatically evaluates every clip against every client reference
 * and pairs each clip with its closest matching client reference.
 */
export function runBatchAutoMatch(clientRefs: LoadedStill[], clips: LoadedStill[]): BatchMatchSummary {
  if (clientRefs.length === 0 || clips.length === 0) return summarizeBatch([]);
  return summarizeBatch(clips.map((clip) => matchBatchClip(clientRefs, clip)));
}

/**
 * Generates a full-project plain-text Match & DaVinci Resolve Adjustment Report (.txt)
 */
export function buildBatchReportText(
  clientRefs: LoadedStill[],
  summary: BatchMatchSummary,
  projectTitle = ''
): string {
  const now = new Date().toLocaleString('es-ES');
  const lines: string[] = [
    '========================================================================',
    '  GRADESPLIT — REPORTE AUTOMÁTICO DE LOTE (CLIPS vs REFERENCIAS CLIENTE)',
    '========================================================================',
    `Fecha:                 ${now}`,
  ];
  if (projectTitle.trim()) lines.push(`Proyecto:              ${projectTitle.trim()}`);
  lines.push(
    `Referencias cliente:   ${clientRefs.length} (${clientRefs.map((r) => r.name).join(', ')})`,
    `Clips evaluados:       ${summary.items.length}`,
    '',
    '------------------------------------------------------------------------',
    `  MATCH PROMEDIO (MEJOR REF):  ${summary.avgBestMatch}%`,
    `  MATCH PROMEDIO GLOBAL:       ${summary.avgGlobalMatch}%`,
    `  Listos (>=80%): ${summary.readyCount}   |   Por afinar (65-79%): ${summary.refineCount}   |   Prioritarios (<65%): ${summary.priorityCount}`,
    '------------------------------------------------------------------------',
    ''
  );

  const sorted = [...summary.items].sort(
    (a, b) => a.bestReport.overall - b.bestReport.overall
  );

  for (const item of sorted) {
    const r = item.bestReport;
    lines.push(
      `[ ${String(r.overall).padStart(3)}% ] ${item.clip.name}`,
      `         Mejor Referencia: ${item.bestRef.name} (${r.verdict} · ADN ${r.gradingDnaScore}% · ΔE ${r.meanDeltaE})`,
      `         Desglose: Split ${r.splitToneScore}% | Curva ${r.toneCurveScore}% | Balance ${r.colorBalanceScore}% | Sat ${r.saturationScore}%`,
      `         Ajuste clave DaVinci: ${r.suggestions[0] || 'Muy bien igualado.'}`,
      ''
    );
  }

  return lines.join('\r\n');
}

/**
 * Generates a Master Finishing 3D LUT `.cube` fusing all clips' average color distribution
 * toward all client references (for DaVinci Resolve Timeline / Group Post-Clip node).
 */
export function generateProjectMasterCubeLut(
  clips: LoadedStill[],
  clientRefs: LoadedStill[],
  settings: LutMatchSettings,
  title = 'GradeSplit_Master_Project_LUT'
): string {
  // Build a composite mosaic canvas of up to 12 clips so extractRichStats samples the whole project cleanly
  const sampleClips = clips.slice(0, 12);
  const cellW = 160;
  const cellH = 90;
  const cols = Math.min(4, sampleClips.length);
  const rows = Math.ceil(sampleClips.length / cols);
  const mosaic = document.createElement('canvas');
  mosaic.width = cols * cellW;
  mosaic.height = rows * cellH;
  const ctx = mosaic.getContext('2d')!;
  sampleClips.forEach((cl, i) => {
    const cx = (i % cols) * cellW;
    const cy = Math.floor(i / cols) * cellH;
    ctx.drawImage(cl.source, cx, cy, cellW, cellH);
  });

  const compositeSource: LoadedStill = {
    id: 'project-mosaic',
    name: 'Project_Clips_Composite',
    width: mosaic.width,
    height: mosaic.height,
    format: 'COMPOSITE',
    source: mosaic,
    thumbUrl: '',
  };

  const compiled = compileMatchLut3D(compositeSource, clientRefs, settings, settings.cubeSize);
  return serializeLut3DToCube(compiled, title, settings);
}
