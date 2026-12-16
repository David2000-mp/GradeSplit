import React, { useRef } from 'react';
import { Check, RotateCcw } from 'lucide-react';
import {
  DEFAULT_PHOTO_CROP,
  PhotoAspectPreset,
  PhotoCropState,
} from '../../engine/photoDevelopEngine';

interface PhotoCropCanvasOverlayProps {
  crop: PhotoCropState;
  imageWidth: number;
  imageHeight: number;
  canvasRef: React.RefObject<HTMLCanvasElement>;
  onChangeCrop: (next: PhotoCropState) => void;
  onDone: () => void;
}

type CropHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se';

function getLockedNormalizedRatio(
  preset: PhotoAspectPreset,
  rotW: number,
  rotH: number
): number | null {
  if (preset === 'free') return null;
  const imgAspect = rotW / Math.max(1, rotH);
  let targetAspect = imgAspect;
  if (preset === '16:9') targetAspect = 16 / 9;
  else if (preset === '3:2') targetAspect = 3 / 2;
  else if (preset === '4:5') targetAspect = 4 / 5;
  else if (preset === '1:1') targetAspect = 1;
  else if (preset === '9:16') targetAspect = 9 / 16;
  // In normalized [0..1]x[0..1] coords, (w * rotW) / (h * rotH) = targetAspect => w / h = targetAspect / imgAspect
  return targetAspect / Math.max(1e-4, imgAspect);
}

export const PhotoCropCanvasOverlay: React.FC<PhotoCropCanvasOverlayProps> = ({
  crop,
  imageWidth,
  imageHeight,
  canvasRef,
  onChangeCrop,
  onDone,
}) => {
  const dragRef = useRef<{
    handle: CropHandle;
    startU: number;
    startV: number;
    orig: PhotoCropState;
  } | null>(null);

  const swap = crop.rotate90 === 90 || crop.rotate90 === 270;
  const rotW = swap ? imageHeight : imageWidth;
  const rotH = swap ? imageWidth : imageHeight;
  const lockedRatio = getLockedNormalizedRatio(crop.aspectPreset, rotW, rotH);

  const clientToNorm = (clientX: number, clientY: number): [number, number] | null => {
    const c = canvasRef.current;
    if (!c) return null;
    const rect = c.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    return [
      Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    ];
  };

  const begin = (handle: CropHandle) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;
    dragRef.current = { handle, startU: pt[0], startV: pt[1], orig: { ...crop } };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const st = dragRef.current;
    if (!st) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;
    const [u, v] = pt;
    const o = st.orig;
    const minSize = 0.08;

    if (st.handle === 'move') {
      const dx = u - st.startU;
      const dy = v - st.startV;
      const nx = Math.max(0, Math.min(1 - o.w, o.x + dx));
      const ny = Math.max(0, Math.min(1 - o.h, o.y + dy));
      onChangeCrop({ ...o, x: nx, y: ny });
      return;
    }

    // Anchor opposite corner
    const ax = st.handle === 'nw' || st.handle === 'sw' ? o.x + o.w : o.x;
    const ay = st.handle === 'nw' || st.handle === 'ne' ? o.y + o.h : o.y;
    const dirX = st.handle === 'nw' || st.handle === 'sw' ? -1 : 1;
    const dirY = st.handle === 'nw' || st.handle === 'ne' ? -1 : 1;

    const maxW = dirX > 0 ? 1 - ax : ax;
    const maxH = dirY > 0 ? 1 - ay : ay;

    let w = Math.max(minSize, Math.min(maxW, (u - ax) * dirX));
    let h = Math.max(minSize, Math.min(maxH, (v - ay) * dirY));

    if (lockedRatio) {
      // Fit within maxW & maxH while keeping exact w / h = lockedRatio
      h = w / lockedRatio;
      if (h > maxH) {
        h = maxH;
        w = h * lockedRatio;
      }
      if (w > maxW) {
        w = maxW;
        h = w / lockedRatio;
      }
      if (w < minSize) {
        w = minSize;
        h = Math.min(maxH, w / lockedRatio);
      }
    }

    const nx = dirX > 0 ? ax : ax - w;
    const ny = dirY > 0 ? ay : ay - h;
    onChangeCrop({
      ...o,
      x: Math.max(0, Math.min(1 - w, nx)),
      y: Math.max(0, Math.min(1 - h, ny)),
      w,
      h,
    });
  };

  const stop = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    e.stopPropagation();
    dragRef.current = null;
  };

  const xPct = crop.x * 100;
  const yPct = crop.y * 100;
  const wPct = crop.w * 100;
  const hPct = crop.h * 100;

  return (
    <div
      className="ps-crop-overlay-root"
      onPointerMove={onMove}
      onPointerUp={stop}
      onPointerCancel={stop}
    >
      {/* Darkened exterior masks */}
      <div className="ps-crop-veil" style={{ left: 0, top: 0, right: 0, height: `${yPct}%` }} />
      <div className="ps-crop-veil" style={{ left: 0, top: `${yPct + hPct}%`, right: 0, bottom: 0 }} />
      <div className="ps-crop-veil" style={{ left: 0, top: `${yPct}%`, width: `${xPct}%`, height: `${hPct}%` }} />
      <div className="ps-crop-veil" style={{ left: `${xPct + wPct}%`, top: `${yPct}%`, right: 0, height: `${hPct}%` }} />

      {/* Interactive Crop Frame + Rule of Thirds Grid */}
      <div
        className="ps-crop-box"
        style={{ left: `${xPct}%`, top: `${yPct}%`, width: `${wPct}%`, height: `${hPct}%` }}
        onPointerDown={begin('move')}
      >
        <div className="ps-crop-grid-h" style={{ top: '33.33%' }} />
        <div className="ps-crop-grid-h" style={{ top: '66.66%' }} />
        <div className="ps-crop-grid-v" style={{ left: '33.33%' }} />
        <div className="ps-crop-grid-v" style={{ left: '66.66%' }} />

        <div className="ps-crop-handle nw" onPointerDown={begin('nw')} />
        <div className="ps-crop-handle ne" onPointerDown={begin('ne')} />
        <div className="ps-crop-handle sw" onPointerDown={begin('sw')} />
        <div className="ps-crop-handle se" onPointerDown={begin('se')} />
      </div>

      {/* Floating Confirm / Reset pill */}
      <div className="ps-crop-floating-bar" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          style={{ fontSize: 10.5 }}
          onClick={onDone}
        >
          <Check size={11} /> Aplicar recorte (Enter)
        </button>
        <button
          type="button"
          className="btn btn-sm"
          style={{ fontSize: 10.5 }}
          onClick={() => onChangeCrop({ ...DEFAULT_PHOTO_CROP, rotate90: crop.rotate90, straightenDeg: crop.straightenDeg })}
        >
          <RotateCcw size={11} /> Restablecer
        </button>
      </div>
    </div>
  );
};
