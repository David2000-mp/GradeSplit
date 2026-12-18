import { LoadedStill } from '../types';
import type { BatchClosedLoopReport } from './batchClosedLoop';
import {
  ColorSimilarityReport,
  ImageStats,
  computeColorSimilarityFromStats,
  getImageStats,
} from './colorSimilarity';
import { SceneProfiles, computeReferenceAffinityFromProfiles, extractStillSceneProfiles } from './referenceMatcher';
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
/** Everything the pairing maths needs from one still, with no DOM handles (structured-cloneable). */
export interface BatchStillStats {
  id: string;
  name: string;
  stats: ImageStats;
  profiles: SceneProfiles;
}

export interface BatchMatchCore {
  bestRefId: string;
  bestReport: ColorSimilarityReport;
  avgAllRefs: number;
  allRefScores: Array<{ refId: string; refName: string; score: number }>;
  affinityPct: number;
}

/** Main-thread step: read pixels once (cached per still). */
export function toBatchStillStats(still: LoadedStill): BatchStillStats {
  return { id: still.id, name: still.name, stats: getImageStats(still), profiles: extractStillSceneProfiles(still) };
}

/**
 * Pure pairing core, shared by the main-thread path and `batchMatch.worker.ts` (single source of truth).
 * Pairs by light and scene (same criterion as the Visor selector), not by whichever look the clip already
 * resembles: a flat or wrongly graded clip must still get the reference shot in the same conditions.
 */
export function matchBatchClipFromStats(refs: BatchStillStats[], clip: BatchStillStats): BatchMatchCore {
  let top: { ref: BatchStillStats; affinityPct: number } | undefined;
  for (const ref of refs) {
    if (ref.id === clip.id) continue;
    const affinityPct = computeReferenceAffinityFromProfiles(clip.profiles, ref.profiles).affinityPct;
    if (!top || affinityPct > top.affinityPct) top = { ref, affinityPct }; // strict > keeps stable-sort tie order
  }
  const bestRef = top?.ref ?? refs[0];
  let bestReport: ColorSimilarityReport | null = null;
  const allRefScores: Array<{ refId: string; refName: string; score: number }> = [];
  for (const ref of refs) {
    const rep = computeColorSimilarityFromStats(ref.stats, clip.stats);
    allRefScores.push({ refId: ref.id, refName: ref.name, score: rep.overall });
    if (ref.id === bestRef.id) bestReport = rep;
  }
  const avgAllRefs = Math.round(allRefScores.reduce((acc, x) => acc + x.score, 0) / allRefScores.length);
  return {
    bestRefId: bestRef.id,
    bestReport: bestReport ?? computeColorSimilarityFromStats(bestRef.stats, clip.stats),
    avgAllRefs,
    allRefScores,
    affinityPct: top?.affinityPct ?? 0,
  };
}

/** Pairs one clip with its closest client reference (one unit of work, so callers can chunk). */
export function matchBatchClip(clientRefs: LoadedStill[], clip: LoadedStill): BatchClipMatch {
  return attachBatchMatch(clientRefs, clip, matchBatchClipFromStats(clientRefs.map(toBatchStillStats), toBatchStillStats(clip)));
}

/** Re-attaches the DOM-bound stills to a (possibly worker-produced) core result. */
export function attachBatchMatch(clientRefs: LoadedStill[], clip: LoadedStill, core: BatchMatchCore): BatchClipMatch {
  const bestRef = clientRefs.find((r) => r.id === core.bestRefId) ?? clientRefs[0];
  return { clip, bestRef, bestReport: core.bestReport, avgAllRefs: core.avgAllRefs, allRefScores: core.allRefScores, affinityPct: core.affinityPct };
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
  projectTitle = '',
  verify: BatchClosedLoopReport | null = null
): string {
  const now = new Date().toLocaleString('es-ES');
  const lines: string[] = [
    '========================================================================',
    '  INTENZA COLOR — REPORTE AUTOMÁTICO DE LOTE (CLIPS vs REFERENCIAS)',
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
  if (verify && verify.measured > 0) {
    lines.splice(
      lines.length - 1,
      0,
      `  CLOSED-LOOP RESOLVE:  ΔE₂₀₀₀ medio ${verify.avgBeforeDeltaE2000} → ${verify.avgAfterDeltaE2000}  |  mejoran ${verify.improved} · empeoran ${verify.regressed} · sin cambio ${verify.unchanged} · sin medir ${verify.unmeasured}`
    );
  }

  const sorted = [...summary.items].sort(
    (a, b) => a.bestReport.overall - b.bestReport.overall
  );

  for (const item of sorted) {
    const r = item.bestReport;
    lines.push(
      `[ ${String(r.overall).padStart(3)}% ] ${item.clip.name}`,
      `         Mejor Referencia: ${item.bestRef.name} (${r.verdict} · ADN ${r.gradingDnaScore}% · ΔE ${r.meanDeltaE})`,
      `         Desglose: Split ${r.splitToneScore}% | Curva ${r.toneCurveScore}% | Balance ${r.colorBalanceScore}% | Sat ${r.saturationScore}%`,
      `         Ajuste clave DaVinci: ${r.suggestions[0] || 'Muy bien igualado.'}`
    );
    const v = verify?.rows.find((x) => x.clipId === item.clip.id);
    if (v) {
      lines.push(
        v.afterDeltaE2000 === null
          ? '         Closed-Loop Resolve: sin medir (el cuadro del clip no volvió de Resolve)'
          : `         Closed-Loop Resolve: ΔE₂₀₀₀ ${v.beforeDeltaE2000.toFixed(2)} → ${v.afterDeltaE2000.toFixed(2)} (${v.status === 'improved' ? 'mejora' : v.status === 'regressed' ? 'EMPEORA' : 'sin cambio'})`
      );
    }
    lines.push('');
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
