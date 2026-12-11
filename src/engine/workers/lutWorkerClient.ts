/**
 * GradeSplitFilm — Typed Async Client for lutWorker.ts (Apache-2.0)
 *
 * Uses a real Web Worker in browser/Electron renderer environments so 65³ LUT compilation
 * never blocks 60 FPS WebGL2 preview, with automatic synchronous fallback in Node/tests.
 */

import type { CompiledLut3D } from '../lutGenerator';
import type { PhotochemicalLabState } from '../photochemicalEngine';
import {
  compileDwgToRec709Lut3D,
  compileInputCstLut3D,
  InputColorSpaceId,
  WorkingColorSpaceId,
} from '../colorSpaceEngine';
import {
  compilePhotochemicalLut3DSync,
  LutWorkerPayload,
  LutWorkerResponse,
} from './lutWorker';

interface PendingJob {
  resolve: (lut: CompiledLut3D) => void;
  reject: (err: Error) => void;
}

class LutWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined' || typeof window === 'undefined') {
      return null;
    }
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('./lutWorker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (ev: MessageEvent<LutWorkerResponse>) => {
          const msg = ev.data;
          const job = this.pending.get(msg.id);
          if (!job) return;
          this.pending.delete(msg.id);
          if (msg.error || !msg.data) {
            job.reject(new Error(msg.error ?? 'Empty LUT worker response'));
          } else {
            job.resolve({ size: msg.size, data: msg.data });
          }
        };
        this.worker.onerror = (err) => {
          for (const [, job] of this.pending) {
            job.reject(new Error(err.message || 'LUT Worker crashed'));
          }
          this.pending.clear();
          this.worker?.terminate();
          this.worker = null;
        };
      } catch {
        this.worker = null;
      }
    }
    return this.worker;
  }

  private dispatch(req: LutWorkerPayload): Promise<CompiledLut3D> {
    const worker = this.ensureWorker();
    if (!worker) {
      // Clean synchronous fallback (Node test suites / SSR)
      if (req.kind === 'photochemical') {
        return Promise.resolve({
          size: req.size,
          data: compilePhotochemicalLut3DSync(req.size, req.lab),
        });
      }
      if (req.kind === 'input_cst') {
        return Promise.resolve(
          compileInputCstLut3D(req.space, req.size, null, req.workingSpace)
        );
      }
      return Promise.resolve(compileDwgToRec709Lut3D(req.size, req.inputWasRec709));
    }

    const id = this.nextId++;
    return new Promise<CompiledLut3D>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ ...req, id });
    });
  }

  compilePhotochemicalLut3D(
    size: 17 | 33 | 65,
    lab: PhotochemicalLabState
  ): Promise<CompiledLut3D> {
    return this.dispatch({ kind: 'photochemical', size, lab });
  }

  compileInputCstLut3D(
    space: InputColorSpaceId,
    size: 17 | 33 | 65,
    workingSpace: WorkingColorSpaceId
  ): Promise<CompiledLut3D> {
    return this.dispatch({ kind: 'input_cst', size, space, workingSpace });
  }

  compileOutputCstLut3D(
    size: 17 | 33 | 65,
    inputWasRec709: boolean
  ): Promise<CompiledLut3D> {
    return this.dispatch({ kind: 'output_cst', size, inputWasRec709 });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

export const lutWorkerClient = new LutWorkerClient();
