/**
 * INTENZA Color — Async client for `batchMatch.worker.ts` (batch auto-match off the main thread).
 * Falls back to chunked main-thread execution when Workers are unavailable (Node/tests) or crash.
 */
import type { LoadedStill } from '../../types';
import {
  attachBatchMatch,
  matchBatchClipFromStats,
  toBatchStillStats,
  type BatchClipMatch,
  type BatchMatchCore,
  type BatchStillStats,
} from '../batchMatcher';
import type { BatchMatchWorkerRequest, BatchMatchWorkerResponse } from './batchMatch.worker';

let worker: Worker | null = null;
let workerUnavailable = false;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (r: BatchMatchCore[]) => void; reject: (e: Error) => void; onProgress?: (frac: number) => void }
>();

function getWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    const w = new Worker(new URL('./batchMatch.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<BatchMatchWorkerResponse>) => {
      const msg = event.data;
      const job = pending.get(msg.id);
      if (!job) return;
      if (msg.type === 'progress') job.onProgress?.(msg.done / msg.total);
      else {
        pending.delete(msg.id);
        if (msg.type === 'done') job.resolve(msg.results);
        else job.reject(new Error(msg.error));
      }
    };
    w.onerror = () => {
      workerUnavailable = true;
      worker = null;
      for (const [id, job] of pending) {
        pending.delete(id);
        job.reject(new Error('Batch match worker crashed; falling back to main thread.'));
      }
    };
    worker = w;
    return w;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/** Cancels any running batch analysis (worker is recycled so stale work stops immediately). */
export function terminateBatchMatchWorker(): void {
  worker?.terminate();
  worker = null;
  for (const [id, job] of pending) {
    pending.delete(id);
    job.reject(new Error('Batch match worker terminated.'));
  }
}

async function runOnMainThread(
  refs: BatchStillStats[],
  clips: BatchStillStats[],
  onProgress?: (frac: number) => void
): Promise<BatchMatchCore[]> {
  const out: BatchMatchCore[] = [];
  for (let i = 0; i < clips.length; i++) {
    out.push(matchBatchClipFromStats(refs, clips[i]));
    onProgress?.((i + 1) / clips.length);
    await new Promise<void>((r) => setTimeout(r, 0));
  }
  return out;
}

/**
 * Pairs every clip with its closest reference. Pixel stats are read here (main thread, cached per still);
 * the pairing maths run in the worker. `onProgress` receives 0..1.
 */
export async function runBatchMatchAsync(
  refs: LoadedStill[],
  clips: LoadedStill[],
  onProgress?: (frac: number) => void
): Promise<BatchClipMatch[]> {
  if (refs.length === 0 || clips.length === 0) return [];
  const refStats = refs.map(toBatchStillStats);
  const clipStats = clips.map(toBatchStillStats);
  let cores: BatchMatchCore[];
  const w = getWorker();
  if (w) {
    try {
      cores = await new Promise<BatchMatchCore[]>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject, onProgress });
        const req: BatchMatchWorkerRequest = { id, refs: refStats, clips: clipStats };
        w.postMessage(req);
      });
    } catch (err) {
      if (err instanceof Error && /terminated/.test(err.message)) throw err;
      cores = await runOnMainThread(refStats, clipStats, onProgress);
    }
  } else {
    cores = await runOnMainThread(refStats, clipStats, onProgress);
  }
  return clips.map((clip, i) => attachBatchMatch(refs, clip, cores[i]));
}
