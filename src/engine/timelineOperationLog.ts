/**
 * INTENZA Color — Timeline Intelligence Operation Log & Crash Recovery (Commercial Pillar C)
 *
 * Guarantees safe, auditable, non-destructive multi-clip operations in DaVinci Resolve:
 *  - Tracks every clip operation (`pending` | `applied` | `excluded` | `failed`)
 *  - Always records the previous version and newly created version (never overwrites originals)
 *  - Persists checkpoints to localStorage via safeJsonParse so interrupted runs can be resumed
 */
import { safeJsonParse } from './safeJson';

export type TimelineClipOpStatus = 'pending' | 'applied' | 'excluded' | 'failed';

export interface TimelineClipOpEntry {
  clipId: string;
  resolveItemId: string | null;
  clipName: string;
  refName: string;
  status: TimelineClipOpStatus;
  previousVersion?: string | null;
  createdVersion?: string | null;
  error?: string | null;
  updatedAt: string;
}

export interface TimelineOperationRun {
  runId: string;
  timelineName: string;
  startedAt: string;
  finishedAt: string | null;
  cancelled: boolean;
  entries: TimelineClipOpEntry[];
}

export const TIMELINE_OP_LOG_KEY = 'intenza_timeline_op_run_v1';

export function createTimelineOperationRun(params: {
  timelineName: string;
  clips: Array<{
    clipId: string;
    resolveItemId: string | null;
    clipName: string;
    refName: string;
    excluded: boolean;
  }>;
}): TimelineOperationRun {
  const now = new Date().toISOString();
  return {
    runId: `tl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    timelineName: params.timelineName || 'Timeline activa',
    startedAt: now,
    finishedAt: null,
    cancelled: false,
    entries: params.clips.map((c) => ({
      clipId: c.clipId,
      resolveItemId: c.resolveItemId,
      clipName: c.clipName,
      refName: c.refName,
      status: c.excluded ? 'excluded' : 'pending',
      updatedAt: now,
    })),
  };
}

export function updateTimelineEntry(
  run: TimelineOperationRun,
  clipId: string,
  patch: Partial<Omit<TimelineClipOpEntry, 'clipId'>>
): TimelineOperationRun {
  const now = new Date().toISOString();
  return {
    ...run,
    entries: run.entries.map((entry) =>
      entry.clipId === clipId ? { ...entry, ...patch, updatedAt: now } : entry
    ),
  };
}

export function finalizeTimelineRun(
  run: TimelineOperationRun,
  cancelled: boolean
): TimelineOperationRun {
  return {
    ...run,
    cancelled,
    finishedAt: new Date().toISOString(),
  };
}

export function getPendingEntries(run: TimelineOperationRun | null): TimelineClipOpEntry[] {
  if (!run) return [];
  return run.entries.filter((e) => e.status === 'pending' || e.status === 'failed');
}

export function summarizeTimelineRun(run: TimelineOperationRun): {
  total: number;
  applied: number;
  excluded: number;
  failed: number;
  pending: number;
  canResume: boolean;
} {
  let applied = 0;
  let excluded = 0;
  let failed = 0;
  let pending = 0;
  for (const e of run.entries) {
    if (e.status === 'applied') applied++;
    else if (e.status === 'excluded') excluded++;
    else if (e.status === 'failed') failed++;
    else pending++;
  }
  return {
    total: run.entries.length,
    applied,
    excluded,
    failed,
    pending,
    canResume: pending > 0 || failed > 0,
  };
}

export function saveTimelineOperationRun(run: TimelineOperationRun): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TIMELINE_OP_LOG_KEY, JSON.stringify(run));
    }
  } catch {
    // Ignore quota/storage unavailability in headless environments
  }
}

export function loadTimelineOperationRun(): TimelineOperationRun | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(TIMELINE_OP_LOG_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse<TimelineOperationRun>(raw);
    if (!parsed || typeof parsed.runId !== 'string' || !Array.isArray(parsed.entries)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearTimelineOperationRun(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(TIMELINE_OP_LOG_KEY);
    }
  } catch {
    // ignore
  }
}
