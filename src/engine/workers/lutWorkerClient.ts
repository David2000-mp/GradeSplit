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

/** Rejection reason for a job replaced by a newer request of the same kind (callers should ignore it). */
export class LutJobSuperseded extends Error {
  constructor() {
    super('LUT job superseded by a newer request');
    this.name = 'LutJobSuperseded';
  }
}

interface PendingJob {
  req: LutWorkerPayload;
  resolve: (lut: CompiledLut3D) => void;
  reject: (err: Error) => void;
}

export class LutWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();

  protected createWorker(): Worker {
    return new Worker(new URL('./lutWorker.ts', import.meta.url), {
      type: 'module',
    });
  }

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined' || typeof window === 'undefined') {
      return null;
    }
    if (!this.worker) {
      try {
        this.worker = this.createWorker();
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

  private compileSync(req: LutWorkerPayload): Promise<CompiledLut3D> {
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

  private dispatch(req: LutWorkerPayload): Promise<CompiledLut3D> {
    let worker = this.ensureWorker();
    if (!worker) return this.compileSync(req);

    // Latest request of a kind wins (slider drags queue many): reject the stale ones and restart the worker so it
    // abandons the compile in flight (a busy worker cannot see later messages). Other kinds are replayed.
    const stale = [...this.pending].filter(([, j]) => j.req.kind === req.kind);
    if (stale.length > 0) {
      for (const [staleId, job] of stale) {
        this.pending.delete(staleId);
        job.reject(new LutJobSuperseded());
      }
      worker.terminate();
      this.worker = null;
      worker = this.ensureWorker();
      if (!worker) {
        for (const [, job] of this.pending) job.reject(new Error('LUT Worker unavailable'));
        this.pending.clear();
        return this.compileSync(req);
      }
      for (const [keptId, job] of this.pending) worker.postMessage({ ...job.req, id: keptId });
    }

    const id = this.nextId++;
    const w = worker;
    return new Promise<CompiledLut3D>((resolve, reject) => {
      this.pending.set(id, { req, resolve, reject });
      w.postMessage({ ...req, id });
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
