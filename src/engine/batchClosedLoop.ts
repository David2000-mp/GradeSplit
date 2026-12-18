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

/** The "Antes" frozen at the moment the grade was applied: the reference used and the ΔE2000 measured then. */
export interface BatchBeforeSnapshotEntry {
  refId: string;
  refName: string;
  /** same key the app uses to dedupe references (name + size): re-adding the same file gives it a new id */
  refKey: string;
  beforeDeltaE2000: number;
}
export type BatchBeforeSnapshot = Record<string, BatchBeforeSnapshotEntry>;

const refKeyOf = (s: LoadedStill) => `${s.name}:${s.width}x${s.height}`;

/** Freeze today's pairing + ΔE2000 for every clip (call right before applying the grade). */
export function snapshotBatchBefore(items: BatchClipMatch[]): BatchBeforeSnapshot {
  const out: BatchBeforeSnapshot = {};
  for (const it of items) {
    const sci = it.bestReport.scientificMetrics;
    out[it.clip.id] = {
      refId: it.bestRef.id,
      refName: it.bestRef.name,
      refKey: refKeyOf(it.bestRef),
      beforeDeltaE2000: round2(sci ? sci.chromaticDifference.meanDeltaE2000 : it.bestReport.meanDeltaE),
    };
  }
  return out;
}

export interface BatchClosedLoopRow {
  clipId: string;
  clipName: string;
  refName: string;
  beforeDeltaE2000: number;
  afterDeltaE2000: number | null;
  /** before − after (> 0 = closer to the reference) */
  improvement: number | null;
  status: BatchClosedLoopStatus;
  /** true = "Antes" and the reference come from the snapshot taken when the grade was applied */
  frozen: boolean;
}

export interface BatchClosedLoopReport {
  verifiedAt: string;
  rows: BatchClosedLoopRow[];
  measured: number;
  improved: number;
  regressed: number;
  unchanged: number;
  unmeasured: number;
  /** how many rows used the snapshot taken at apply time */
  frozenCount: number;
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
  /** "Antes" frozen at apply time; without it the live pairing is used (and rows are flagged frozen:false) */
  beforeSnapshot?: BatchBeforeSnapshot | null;
  /** current client references: the frozen reference is looked up here by id */
  refs?: LoadedStill[];
}): BatchClosedLoopReport {
  const { items, afterByClipId, excludedClipIds = {}, beforeSnapshot = null, refs = [] } = params;
  const rows: BatchClosedLoopRow[] = items.map((it) => {
    const snap = beforeSnapshot?.[it.clip.id];
    const sci = it.bestReport.scientificMetrics;
    const before = snap ? snap.beforeDeltaE2000 : round2(sci ? sci.chromaticDifference.meanDeltaE2000 : it.bestReport.meanDeltaE);
    // frozen: measure against the SAME reference as the "Antes"; if it was removed since, the clip is unmeasured, never re-paired
    const ref = snap ? (refs.find((r) => r.id === snap.refId) ?? refs.find((r) => refKeyOf(r) === snap.refKey)) : it.bestRef;
    const base = { clipId: it.clip.id, clipName: it.clip.name, refName: snap ? snap.refName : it.bestRef.name, beforeDeltaE2000: before, frozen: Boolean(snap) };
    const afterStill = excludedClipIds[it.clip.id] ? undefined : afterByClipId.get(it.clip.id);
    if (!afterStill || !ref) return { ...base, afterDeltaE2000: null, improvement: null, status: 'unmeasured' };
    const aSci = computeColorSimilarity(ref, afterStill).scientificMetrics;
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
    frozenCount: rows.filter((r) => r.frozen).length,
    avgBeforeDeltaE2000: mean((r) => r.beforeDeltaE2000),
    avgAfterDeltaE2000: mean((r) => r.afterDeltaE2000 as number),
    pctBelowJnd2After: done.length
      ? Math.round((done.filter((r) => (r.afterDeltaE2000 as number) < 2).length / done.length) * 100)
      : null,
  };
}
