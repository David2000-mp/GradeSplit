/**
 * GradeSplitFilm — Off-Thread Web Worker for 3D LUT Compilation (Apache-2.0)
 *
 * Compiles 33³ and 65³ Photochemical Film / CST 3D LUTs off the main UI thread
 * and transfers the Float32Array buffer back with zero-copy Transferable semantics.
 */

import {
  applyPhotochemicalStagesRgb,
  PhotochemicalLabState,
} from '../photochemicalEngine';
import {
  compileDwgToRec709Lut3D,
  compileInputCstLut3D,
  InputColorSpaceId,
  WorkingColorSpaceId,
} from '../colorSpaceEngine';

export type LutWorkerPayload =
  | {
      kind: 'photochemical';
      size: 17 | 33 | 65;
      lab: PhotochemicalLabState;
    }
  | {
      kind: 'input_cst';
      size: 17 | 33 | 65;
      space: InputColorSpaceId;
      workingSpace: WorkingColorSpaceId;
    }
  | {
      kind: 'output_cst';
      size: 17 | 33 | 65;
      inputWasRec709: boolean;
    };

export type LutWorkerRequest = LutWorkerPayload & { id: number };

export interface LutWorkerResponse {
  id: number;
  size: 17 | 33 | 65;
  data?: Float32Array;
  elapsedMs: number;
  error?: string;
}

export function compilePhotochemicalLut3DSync(
  size: 17 | 33 | 65,
  lab: PhotochemicalLabState
): Float32Array {
  const data = new Float32Array(size * size * size * 3);
  const inv = 1 / (size - 1);
  let ptr = 0;
  for (let bIdx = 0; bIdx < size; bIdx++) {
    const b = bIdx * inv;
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const g = gIdx * inv;
      for (let rIdx = 0; rIdx < size; rIdx++) {
        const r = rIdx * inv;
        const [ro, go, bo] = applyPhotochemicalStagesRgb(r, g, b, lab);
        data[ptr++] = ro;
        data[ptr++] = go;
        data[ptr++] = bo;
      }
    }
  }
  return data;
}

// Register worker message handler when running inside a DedicatedWorkerGlobalScope
const workerScope = typeof self !== 'undefined' ? (self as unknown as {
  onmessage?: (ev: MessageEvent<LutWorkerRequest>) => void;
  postMessage?: (msg: LutWorkerResponse, transfer?: Transferable[]) => void;
}) : null;

if (workerScope && typeof window === 'undefined' && typeof workerScope.postMessage === 'function') {
  workerScope.onmessage = (ev: MessageEvent<LutWorkerRequest>) => {
    const req = ev.data;
    const t0 = performance.now();
    try {
      let data: Float32Array;
      if (req.kind === 'photochemical') {
        data = compilePhotochemicalLut3DSync(req.size, req.lab);
      } else if (req.kind === 'input_cst') {
        data = compileInputCstLut3D(req.space, req.size, null, req.workingSpace).data;
      } else {
        data = compileDwgToRec709Lut3D(req.size, req.inputWasRec709).data;
      }
      workerScope.postMessage!(
        {
          id: req.id,
          size: req.size,
          data,
          elapsedMs: +(performance.now() - t0).toFixed(2),
        },
        [data.buffer]
      );
    } catch (err) {
      workerScope.postMessage!({
        id: req.id,
        size: req.size,
        elapsedMs: +(performance.now() - t0).toFixed(2),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };
}
