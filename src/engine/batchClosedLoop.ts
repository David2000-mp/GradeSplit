/**
 * INTENZA Color — Batch Closed-Loop Verification (ΔE₂₀₀₀ Antes → Después, per clip)
 *
 * Pure maths, no Resolve/DOM access: given the batch pairing (clip ↔ best client reference, measured BEFORE the grade)
 * and the frames Resolve renders AFTER the grade, measure the real CIEDE2000 against the same reference.
 * A clip whose "after" frame is missing is reported as unmeasured, never guessed.
 */
import type { LoadedStill } from '../types';
import type { BatchClipMatch } from './batchMatcher';
import { computeColorSimilarity } from './colorSimilarity';

/** |Δ| below this is reported as "unchanged" (measurement noise between two Resolve frame exports). */
export const CLOSED_LOOP_UNCHANGED_EPS = 0.05;

export type BatchClosedLoopStatus = 'improved' | 'regressed' | 'unchanged' | 'unmeasured';

export interface BatchClosedLoopRow {
  clipId: string;
  clipName: string;
  refName: string;
  beforeDeltaE2000: number;
  afterDeltaE2000: number | null;
  /** before − after (> 0 = closer to the reference) */
  improvement: number | null;
  status: BatchClosedLoopStatus;
}

export interface BatchClosedLoopReport {
  verifiedAt: string;
  rows: BatchClosedLoopRow[];
  measured: number;
  improved: number;
  regressed: number;
  unchanged: number;
  unmeasured: number;
  /** means over the clips that have BOTH numbers (so the two averages are comparable) */
  avgBeforeDeltaE2000: number | null;
  avgAfterDeltaE2000: number | null;
  /** share of measured clips at ΔE₂₀₀₀ < 2.0 after the grade (JND-level) */
  pctBelowJnd2After: number | null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function buildBatchClosedLoopReport(params: {
  items: BatchClipMatch[];
  /** frame Resolve rendered after the grade, keyed by the batch clip id */
  afterByClipId: Map<string, LoadedStill>;
  excludedClipIds?: Record<string, boolean>;
}): BatchClosedLoopReport {
  const { items, afterByClipId, excludedClipIds = {} } = params;
  const rows: BatchClosedLoopRow[] = items.map((it) => {
    const sci = it.bestReport.scientificMetrics;
    const before = round2(sci ? sci.chromaticDifference.meanDeltaE2000 : it.bestReport.meanDeltaE);
    const base = { clipId: it.clip.id, clipName: it.clip.name, refName: it.bestRef.name, beforeDeltaE2000: before };
    const afterStill = excludedClipIds[it.clip.id] ? undefined : afterByClipId.get(it.clip.id);
    if (!afterStill) return { ...base, afterDeltaE2000: null, improvement: null, status: 'unmeasured' };
    const aSci = computeColorSimilarity(it.bestRef, afterStill).scientificMetrics;
    if (!aSci) return { ...base, afterDeltaE2000: null, improvement: null, status: 'unmeasured' };
    const after = round2(aSci.chromaticDifference.meanDeltaE2000);
    const improvement = round2(before - after);
    const status: BatchClosedLoopStatus =
      Math.abs(improvement) < CLOSED_LOOP_UNCHANGED_EPS ? 'unchanged' : improvement > 0 ? 'improved' : 'regressed';
    return { ...base, afterDeltaE2000: after, improvement, status };
  });

  const done = rows.filter((r) => r.afterDeltaE2000 !== null);
  const mean = (f: (r: BatchClosedLoopRow) => number) =>
    done.length ? round2(done.reduce((a, r) => a + f(r), 0) / done.length) : null;
  const count = (s: BatchClosedLoopStatus) => rows.filter((r) => r.status === s).length;
  return {
    verifiedAt: new Date().toISOString(),
    rows,
    measured: done.length,
    improved: count('improved'),
    regressed: count('regressed'),
    unchanged: count('unchanged'),
    unmeasured: count('unmeasured'),
    avgBeforeDeltaE2000: mean((r) => r.beforeDeltaE2000),
    avgAfterDeltaE2000: mean((r) => r.afterDeltaE2000 as number),
    pctBelowJnd2After: done.length
      ? Math.round((done.filter((r) => (r.afterDeltaE2000 as number) < 2).length / done.length) * 100)
      : null,
  };
}
