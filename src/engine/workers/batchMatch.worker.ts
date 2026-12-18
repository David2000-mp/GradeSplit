/**
 * INTENZA Color — Dedicated Off-Main-Thread Batch Auto-Match Web Worker
 *
 * Runs the per-clip pairing maths (scene affinity ranking + CIEDE2000-based similarity against every
 * client reference) off the UI thread, so 50–150 clip timelines analyse without micro-stutter.
 * Pixel readback (canvas) stays on the main thread; this worker only receives compact, DOM-free stats.
 */
import { matchBatchClipFromStats, type BatchMatchCore, type BatchStillStats } from '../batchMatcher';

export interface BatchMatchWorkerRequest {
  id: number;
  refs: BatchStillStats[];
  clips: BatchStillStats[];
}

export type BatchMatchWorkerResponse =
  | { id: number; type: 'progress'; done: number; total: number }
  | { id: number; type: 'done'; results: BatchMatchCore[] }
  | { id: number; type: 'error'; error: string };

self.onmessage = (event: MessageEvent<BatchMatchWorkerRequest>) => {
  const { id, refs, clips } = event.data;
  try {
    const results: BatchMatchCore[] = [];
    for (let i = 0; i < clips.length; i++) {
      results.push(matchBatchClipFromStats(refs, clips[i]));
      const reply: BatchMatchWorkerResponse = { id, type: 'progress', done: i + 1, total: clips.length };
      self.postMessage(reply);
    }
    const done: BatchMatchWorkerResponse = { id, type: 'done', results };
    self.postMessage(done);
  } catch (err) {
    const reply: BatchMatchWorkerResponse = { id, type: 'error', error: err instanceof Error ? err.message : String(err) };
    self.postMessage(reply);
  }
};
