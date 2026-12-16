/**
 * INTENZA Color — Immutable Per-Media Edit History & Snapshots Engine (Apache-2.0)
 *
 * Design goals:
 * - Zero precision drift: deep-clones full numerical state without quantization.
 * - Memory bounded: max `maxEntries` (default 80) per media timeline, LRU cap of `maxMedia` (default 24).
 * - Smart slider coalescing: rapid drags with the same `groupKey` within `coalesceMs` update the
 *   current tip entry instead of flooding the history stack with 60 micro-entries.
 * - Independent per mediaKey (photo / video / viewer pair / batch workspace).
 * - Snapshots preserve full state independently of the undo/redo stack for instant A/B compare & restore.
 */

export interface HistoryEntry<T> {
  id: string;
  label: string;
  groupKey?: string;
  timestamp: number;
  state: T;
}

export interface SnapshotItem<T> {
  id: string;
  name: string;
  createdAt: number;
  mediaKey: string;
  state: T;
}

export interface MediaHistoryTimeline<T> {
  mediaKey: string;
  entries: HistoryEntry<T>[];
  index: number; // Current active entry index in `entries` (0 .. entries.length - 1)
  lastTouchedAt: number;
}

export interface HistoryStore<T> {
  timelines: Record<string, MediaHistoryTimeline<T>>;
  snapshots: Record<string, SnapshotItem<T>[]>;
  maxEntries: number;
  maxMedia: number;
}

let seqCounter = 1;
function nextId(prefix: string): string {
  seqCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${seqCounter.toString(36)}`;
}

export function deepCloneState<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fallback to JSON clone below if non-cloneable field exists
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export function statesEqual<T>(a: T, b: T): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export function createHistoryStore<T>(options?: {
  maxEntries?: number;
  maxMedia?: number;
}): HistoryStore<T> {
  return {
    timelines: {},
    snapshots: {},
    maxEntries: Math.max(10, options?.maxEntries ?? 80),
    maxMedia: Math.max(4, options?.maxMedia ?? 24),
  };
}

function pruneOldTimelines<T>(
  timelines: Record<string, MediaHistoryTimeline<T>>,
  maxMedia: number,
  keepKey: string
): Record<string, MediaHistoryTimeline<T>> {
  const keys = Object.keys(timelines);
  if (keys.length <= maxMedia) return timelines;
  const sorted = keys
    .filter((k) => k !== keepKey)
    .sort((a, b) => timelines[a].lastTouchedAt - timelines[b].lastTouchedAt);
  const next = { ...timelines };
  while (Object.keys(next).length > maxMedia && sorted.length > 0) {
    const victim = sorted.shift()!;
    delete next[victim];
  }
  return next;
}

export function ensureTimeline<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  initialState: T,
  initialLabel = 'Estado inicial',
  now = Date.now()
): HistoryStore<T> {
  const existing = store.timelines[mediaKey];
  if (existing) {
    return {
      ...store,
      timelines: {
        ...store.timelines,
        [mediaKey]: { ...existing, lastTouchedAt: now },
      },
    };
  }
  const timeline: MediaHistoryTimeline<T> = {
    mediaKey,
    entries: [
      {
        id: nextId('hist'),
        label: initialLabel,
        timestamp: now,
        state: deepCloneState(initialState),
      },
    ],
    index: 0,
    lastTouchedAt: now,
  };
  const nextTimelines = pruneOldTimelines(
    { ...store.timelines, [mediaKey]: timeline },
    store.maxMedia,
    mediaKey
  );
  return { ...store, timelines: nextTimelines };
}

export function pushHistoryState<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  nextState: T,
  label: string,
  options?: {
    groupKey?: string;
    coalesceMs?: number;
    now?: number;
    baselineState?: T;
  }
): HistoryStore<T> {
  const now = options?.now ?? Date.now();
  const coalesceMs = options?.coalesceMs ?? 550;
  let working = store;
  if (!working.timelines[mediaKey]) {
    working = ensureTimeline(
      working,
      mediaKey,
      options?.baselineState !== undefined ? options.baselineState : nextState,
      'Estado inicial',
      now - 1
    );
  }
  const tl = working.timelines[mediaKey];
  const currentEntry = tl.entries[tl.index];
  if (currentEntry && statesEqual(currentEntry.state, nextState)) {
    return working;
  }

  // Truncate redo tail whenever a new edit occurs
  const head = tl.entries.slice(0, tl.index + 1);
  const tip = head[head.length - 1];
  const canCoalesce =
    Boolean(options?.groupKey) &&
    head.length > 1 && // Never overwrite the root baseline entry
    tip.groupKey === options?.groupKey &&
    now - tip.timestamp <= coalesceMs;

  let updatedEntries: HistoryEntry<T>[];
  if (canCoalesce) {
    updatedEntries = [
      ...head.slice(0, -1),
      {
        ...tip,
        label,
        timestamp: now,
        state: deepCloneState(nextState),
      },
    ];
  } else {
    updatedEntries = [
      ...head,
      {
        id: nextId('hist'),
        label,
        groupKey: options?.groupKey,
        timestamp: now,
        state: deepCloneState(nextState),
      },
    ];
  }

  // Bound stack height while preserving the newest states (keep oldest root? drop index 0 cleanly)
  if (updatedEntries.length > working.maxEntries) {
    updatedEntries = updatedEntries.slice(updatedEntries.length - working.maxEntries);
  }

  const nextTl: MediaHistoryTimeline<T> = {
    mediaKey,
    entries: updatedEntries,
    index: updatedEntries.length - 1,
    lastTouchedAt: now,
  };
  return {
    ...working,
    timelines: pruneOldTimelines(
      { ...working.timelines, [mediaKey]: nextTl },
      working.maxMedia,
      mediaKey
    ),
  };
}

export function canUndo<T>(store: HistoryStore<T>, mediaKey: string): boolean {
  const tl = store.timelines[mediaKey];
  return Boolean(tl && tl.index > 0);
}

export function canRedo<T>(store: HistoryStore<T>, mediaKey: string): boolean {
  const tl = store.timelines[mediaKey];
  return Boolean(tl && tl.index < tl.entries.length - 1);
}

export function undoHistory<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  now = Date.now()
): { store: HistoryStore<T>; entry: HistoryEntry<T> | null } {
  const tl = store.timelines[mediaKey];
  if (!tl || tl.index <= 0) return { store, entry: null };
  const nextIndex = tl.index - 1;
  const entry = tl.entries[nextIndex];
  return {
    store: {
      ...store,
      timelines: {
        ...store.timelines,
        [mediaKey]: { ...tl, index: nextIndex, lastTouchedAt: now },
      },
    },
    entry: { ...entry, state: deepCloneState(entry.state) },
  };
}

export function redoHistory<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  now = Date.now()
): { store: HistoryStore<T>; entry: HistoryEntry<T> | null } {
  const tl = store.timelines[mediaKey];
  if (!tl || tl.index >= tl.entries.length - 1) return { store, entry: null };
  const nextIndex = tl.index + 1;
  const entry = tl.entries[nextIndex];
  return {
    store: {
      ...store,
      timelines: {
        ...store.timelines,
        [mediaKey]: { ...tl, index: nextIndex, lastTouchedAt: now },
      },
    },
    entry: { ...entry, state: deepCloneState(entry.state) },
  };
}

export function jumpToHistoryIndex<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  targetIndex: number,
  now = Date.now()
): { store: HistoryStore<T>; entry: HistoryEntry<T> | null } {
  const tl = store.timelines[mediaKey];
  if (!tl || targetIndex < 0 || targetIndex >= tl.entries.length) {
    return { store, entry: null };
  }
  const entry = tl.entries[targetIndex];
  return {
    store: {
      ...store,
      timelines: {
        ...store.timelines,
        [mediaKey]: { ...tl, index: targetIndex, lastTouchedAt: now },
      },
    },
    entry: { ...entry, state: deepCloneState(entry.state) },
  };
}

export function getActiveTimeline<T>(
  store: HistoryStore<T>,
  mediaKey: string
): MediaHistoryTimeline<T> | null {
  return store.timelines[mediaKey] ?? null;
}

export function createSnapshot<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  name: string,
  state: T,
  now = Date.now()
): { store: HistoryStore<T>; snapshot: SnapshotItem<T> } {
  const list = store.snapshots[mediaKey] ?? [];
  const trimmed = name.trim() || `Instantánea ${list.length + 1}`;
  const snap: SnapshotItem<T> = {
    id: nextId('snap'),
    name: trimmed,
    createdAt: now,
    mediaKey,
    state: deepCloneState(state),
  };
  return {
    store: {
      ...store,
      snapshots: {
        ...store.snapshots,
        [mediaKey]: [snap, ...list].slice(0, 32),
      },
    },
    snapshot: snap,
  };
}

export function deleteSnapshot<T>(
  store: HistoryStore<T>,
  mediaKey: string,
  snapshotId: string
): HistoryStore<T> {
  const list = store.snapshots[mediaKey] ?? [];
  return {
    ...store,
    snapshots: {
      ...store.snapshots,
      [mediaKey]: list.filter((s) => s.id !== snapshotId),
    },
  };
}

export function listSnapshots<T>(
  store: HistoryStore<T>,
  mediaKey: string
): SnapshotItem<T>[] {
  return store.snapshots[mediaKey] ?? [];
}
