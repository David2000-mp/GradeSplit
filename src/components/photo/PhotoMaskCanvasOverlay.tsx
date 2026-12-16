import React, { useRef } from 'react';
import type { PhotoLocalMask } from '../../engine/photoMasksEngine';

interface PhotoMaskCanvasOverlayProps {
  mask: PhotoLocalMask;
  canvasRef: React.RefObject<HTMLCanvasElement>;
  onUpdateMask: (patch: Partial<PhotoLocalMask>) => void;
}

type DragHandle = 'p1' | 'p2' | 'center' | 'edgeX' | 'edgeY';

export const PhotoMaskCanvasOverlay: React.FC<PhotoMaskCanvasOverlayProps> = ({
  mask,
  canvasRef,
  onUpdateMask,
}) => {
  const dragRef = useRef<DragHandle | null>(null);

  if (mask.kind === 'luma') return null;

  const clientToNorm = (clientX: number, clientY: number): [number, number] | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const u = Math.max(-0.2, Math.min(1.2, (clientX - rect.left) / rect.width));
    const v = Math.max(-0.2, Math.min(1.2, (clientY - rect.top) / rect.height));
    return [u, v];
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    if (!pt) return;
    const [u, v] = pt;
    if (dragRef.current === 'p1') {
      onUpdateMask({ x1: u, y1: v });
    } else if (dragRef.current === 'p2') {
      onUpdateMask({ x2: u, y2: v });
    } else if (dragRef.current === 'center') {
      onUpdateMask({ cx: u, cy: v });
    } else if (dragRef.current === 'edgeX') {
      onUpdateMask({ rx: Math.max(0.04, Math.min(1.2, Math.abs(u - mask.cx))) });
    } else if (dragRef.current === 'edgeY') {
      onUpdateMask({ ry: Math.max(0.04, Math.min(1.2, Math.abs(v - mask.cy))) });
    }
  };

  const startDrag = (handle: DragHandle) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = handle;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const stopDrag = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    e.stopPropagation();
    dragRef.current = null;
  };

  return (
    <svg
      className="ps-mask-canvas-svg"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      onPointerMove={handlePointerMove}
      onPointerUp={stopDrag}
      onPointerCancel={stopDrag}
    >
      {mask.kind === 'linear' && (
        <>
          <line
            x1={mask.x1 * 100}
            y1={mask.y1 * 100}
            x2={mask.x2 * 100}
            y2={mask.y2 * 100}
            stroke="rgba(255,214,68,0.9)"
            strokeWidth={0.5}
            strokeDasharray="1.5 1.2"
          />
          <circle
            cx={mask.x1 * 100}
            cy={mask.y1 * 100}
            r={1.7}
            fill="#f7c948"
            stroke="#0e1015"
            strokeWidth={0.45}
            style={{ cursor: 'grab', pointerEvents: 'all' }}
            onPointerDown={startDrag('p1')}
          />
          <circle
            cx={mask.x2 * 100}
            cy={mask.y2 * 100}
            r={1.7}
            fill="#ffffff"
            stroke="#0e1015"
            strokeWidth={0.45}
            style={{ cursor: 'grab', pointerEvents: 'all' }}
            onPointerDown={startDrag('p2')}
          />
        </>
      )}

      {mask.kind === 'radial' && (
        <>
          <ellipse
            cx={mask.cx * 100}
            cy={mask.cy * 100}
            rx={mask.rx * 100}
            ry={mask.ry * 100}
            fill="none"
            stroke="rgba(255,214,68,0.9)"
            strokeWidth={0.45}
            strokeDasharray="1.6 1.2"
          />
          <circle
            cx={mask.cx * 100}
            cy={mask.cy * 100}
            r={1.6}
            fill="#f7c948"
            stroke="#0e1015"
            strokeWidth={0.45}
            style={{ cursor: 'move', pointerEvents: 'all' }}
            onPointerDown={startDrag('center')}
          />
          <circle
            cx={(mask.cx + mask.rx) * 100}
            cy={mask.cy * 100}
            r={1.3}
            fill="#ffffff"
            stroke="#0e1015"
            strokeWidth={0.4}
            style={{ cursor: 'ew-resize', pointerEvents: 'all' }}
            onPointerDown={startDrag('edgeX')}
          />
          <circle
            cx={mask.cx * 100}
            cy={(mask.cy + mask.ry) * 100}
            r={1.3}
            fill="#ffffff"
            stroke="#0e1015"
            strokeWidth={0.4}
            style={{ cursor: 'ns-resize', pointerEvents: 'all' }}
            onPointerDown={startDrag('edgeY')}
          />
        </>
      )}
    </svg>
  );
};
