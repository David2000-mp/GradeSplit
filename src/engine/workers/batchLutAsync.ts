/**
 * INTENZA Color — Off-Main-Thread Dedicated Web Worker Batch/Timeline LUT Compiler
 *
 * Keeps the renderer UI at 60 FPS (with instant Cancel button response) during heavy
 * 65³ (274,625-node) LUT builds and 20–120 clip DaVinci Timeline apply runs:
 *   1. Extracts compact SemanticSceneProfile structs on the main thread (microseconds).
 *   2. Dispatches 3D lattice compilation + Print Film + `.cube` serialization to a
 *      Dedicated ES Module Web Worker (`matchLut.worker.ts`).
 *   3. Falls back transparently to chunked main-thread execution in Node/test environments
 *      or if Web Worker instantiation is unavailable.
 */
import type { LoadedStill, NormalizedROI } from '../../types';
import {
  extractSemanticProfileFromStills,
  generateMatchCubeLut,
  type LutMatchSettings,
} from '../lutGenerator';
import type { MatchLutWorkerRequest, MatchLutWorkerResponse } from './matchLut.worker';

export function yieldToUiFrame(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

let sharedWorker: Worker | null = null;
let workerUnavailable = false;
let nextReqId = 1;
const pendingJobs = new Map<
  number,
  { resolve: (cubeText: string) => void; reject: (err: Error) => void }
>();

function getOrCreateMatchLutWorker(): Worker | null {
  if (workerUnavailable || typeof Worker === 'undefined') return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = new Worker(new URL('./matchLut.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<MatchLutWorkerResponse>) => {
      const msg = event.data;
      const pending = pendingJobs.get(msg.id);
      if (!pending) return;
      pendingJobs.delete(msg.id);
      if (msg.ok && typeof msg.cubeText === 'string') {
        pending.resolve(msg.cubeText);
      } else {
        pending.reject(new Error(msg.error || 'Match LUT worker returned empty result.'));
      }
    };
    worker.onerror = () => {
      // Mark worker unavailable and fail any in-flight jobs so caller falls back cleanly
      workerUnavailable = true;
      sharedWorker = null;
      for (const [id, job] of pendingJobs.entries()) {
        pendingJobs.delete(id);
        job.reject(new Error('Match LUT Web Worker crashed; falling back to main thread.'));
      }
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

export function terminateMatchLutWorker(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  for (const [id, job] of pendingJobs.entries()) {
    pendingJobs.delete(id);
    job.reject(new Error('Match LUT worker terminated.'));
  }
}

export async function generateMatchCubeLutAsync(
  sourceStill: LoadedStill,
  targetRefStills: LoadedStill[],
  title: string,
  settings: LutMatchSettings,
  roi?: NormalizedROI | null
): Promise<string> {
  const worker = getOrCreateMatchLutWorker();
  if (worker) {
    try {
      const srcProfile = extractSemanticProfileFromStills([sourceStill], roi);
      const tgtProfile = extractSemanticProfileFromStills(targetRefStills, roi);
      const id = nextReqId++;
      const cubeText = await new Promise<string>((resolve, reject) => {
        pendingJobs.set(id, { resolve, reject });
        const req: MatchLutWorkerRequest = { id, srcProfile, tgtProfile, title, settings };
        worker.postMessage(req);
      });
      return cubeText;
    } catch {
      // Transparent fallback to main-thread compilation below
    }
  }

  await yieldToUiFrame();
  const cubeText = generateMatchCubeLut(sourceStill, targetRefStills, title, settings, roi);
  await yieldToUiFrame();
  return cubeText;
}
