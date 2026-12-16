/**
 * INTENZA Color — Multi-Core Overlapped Tile Web Worker (Pack A · Fase A1)
 *
 * Processes horizontal strip tiles of 20-24+ MP photographs in parallel
 * across CPU cores without blocking the Electron/React UI thread.
 */
import {
  developPhotoBuffer,
  PhotoColorSpace,
  PhotoDevelopState,
  PhotoInputColorSpace,
} from './photoDevelopEngine';

export interface PhotoTileWorkerRequest {
  tileId: number;
  width: number;
  tileHeight: number;
  cropTop: number;
  validRows: number;
  rgba?: ArrayBuffer;
  rgb16?: ArrayBuffer;
  develop: PhotoDevelopState;
  colorSpace: PhotoColorSpace;
  inputColorSpace?: PhotoInputColorSpace;
  inputLinear?: boolean;
  include16BitRgb: boolean;
  refMaxEdge: number;
  globalYOffset: number;
  fullHeight: number;
  lookLutKey?: string;
  lookLutSize?: number;
  lookLutData?: ArrayBuffer;
}

export interface PhotoTileWorkerResponse {
  tileId: number;
  validRows: number;
  rgba8: ArrayBuffer;
  rgb16?: ArrayBuffer;
}

// Stage F: Persistent per-worker .cube LUT cache avoids re-transferring 33³ LUT buffers across batch exports!
let cachedCubeKey: string | null = null;
let cachedCubeLut: { size: number; data: Float32Array } | null = null;

self.onmessage = (ev: MessageEvent<PhotoTileWorkerRequest>) => {
  const req = ev.data;
  const rgbaIn = req.rgba ? new Uint8ClampedArray(req.rgba) : undefined;
  const rgb16In = req.rgb16 ? new Uint16Array(req.rgb16) : undefined;

  if (req.lookLutSize && req.lookLutData) {
    cachedCubeKey = req.lookLutKey ?? '__inline__';
    cachedCubeLut = { size: req.lookLutSize, data: new Float32Array(req.lookLutData) };
  }
  const lookLut =
    req.lookLutKey && cachedCubeKey === req.lookLutKey && cachedCubeLut
      ? cachedCubeLut
      : null;

  const fullTile = developPhotoBuffer({
    rgba: rgbaIn,
    rgb16: rgb16In,
    width: req.width,
    height: req.tileHeight,
    develop: req.develop,
    colorSpace: req.colorSpace,
    inputColorSpace: req.inputColorSpace,
    inputLinear: req.inputLinear,
    include16BitRgb: req.include16BitRgb,
    refMaxEdge: req.refMaxEdge,
    globalYOffset: req.globalYOffset,
    fullHeight: req.fullHeight,
    lookLut,
  });

  // Extract only the exact seam-free interior rows (discarding overlap halo)
  const startPx = req.cropTop * req.width;
  const validPx = req.validRows * req.width;

  const trimmed8 = new Uint8ClampedArray(validPx * 4);
  trimmed8.set(fullTile.rgba8.subarray(startPx * 4, (startPx + validPx) * 4));

  const transfers: Transferable[] = [trimmed8.buffer];
  let trimmed16Buf: ArrayBuffer | undefined;

  if (req.include16BitRgb && fullTile.rgb16) {
    const trimmed16 = new Uint16Array(validPx * 3);
    trimmed16.set(fullTile.rgb16.subarray(startPx * 3, (startPx + validPx) * 3));
    trimmed16Buf = trimmed16.buffer;
    transfers.push(trimmed16Buf);
  }

  const resp: PhotoTileWorkerResponse = {
    tileId: req.tileId,
    validRows: req.validRows,
    rgba8: trimmed8.buffer,
    rgb16: trimmed16Buf,
  };
  (self as unknown as Worker).postMessage(resp, transfers);
};
