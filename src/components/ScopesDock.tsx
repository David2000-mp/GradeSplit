import React, { useEffect, useRef, useState } from 'react';
import { Activity, X } from 'lucide-react';
import { LoadedStill } from '../types';
import { renderScopeCanvas, ScopeTarget, ScopeType } from '../engine/scopesEngine';

interface ScopesDockProps {
  refStill: LoadedStill | null;
  finalStill: LoadedStill | null;
  onClose: () => void;
}

const SCOPE_TABS: Array<{ type: ScopeType; label: string }> = [
  { type: 'parade', label: 'RGB Parade' },
  { type: 'waveform', label: 'Waveform' },
  { type: 'vectorscope', label: 'Vectorscopio (Skin)' },
  { type: 'histogram', label: 'Histograma RGB' },
];

export const ScopesDock: React.FC<ScopesDockProps> = ({
  refStill,
  finalStill,
  onClose,
}) => {
  const [scopeType, setScopeType] = useState<ScopeType>('parade');
  const [target, setTarget] = useState<ScopeTarget>('split');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 720, h: 170 });

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setDims({
          w: Math.max(300, Math.floor(entry.contentRect.width)),
          h: Math.max(120, Math.floor(entry.contentRect.height)),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = dims.w;
    canvas.height = dims.h;
    renderScopeCanvas(canvas, scopeType, target, refStill, finalStill);
  }, [scopeType, target, refStill, finalStill, dims]);

  return (
    <div className="scopes-dock">
      <div className="scopes-dock-header">
        <div className="scopes-dock-left">
          <span className="scopes-title">
            <Activity size={13} style={{ color: 'var(--accent)' }} />
            Scopes DaVinci
          </span>
          <div className="seg-group">
            {SCOPE_TABS.map((t) => (
              <button
                key={t.type}
                className={`seg-btn ${scopeType === t.type ? 'active' : ''}`}
                style={{ padding: '3px 8px', fontSize: 11 }}
                onClick={() => setScopeType(t.type)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="scopes-dock-right">
          <div className="seg-group">
            <button
              className={`seg-btn ${target === 'split' ? 'active' : ''}`}
              style={{ padding: '3px 7px', fontSize: 11 }}
              onClick={() => setTarget('split')}
            >
              Ref | Final
            </button>
            <button
              className={`seg-btn ${target === 'ref' ? 'active' : ''}`}
              style={{ padding: '3px 7px', fontSize: 11 }}
              onClick={() => setTarget('ref')}
            >
              Solo Ref
            </button>
            <button
              className={`seg-btn ${target === 'final' ? 'active' : ''}`}
              style={{ padding: '3px 7px', fontSize: 11 }}
              onClick={() => setTarget('final')}
            >
              Solo Final
            </button>
          </div>
          <button
            className="btn btn-ghost btn-icon"
            onClick={onClose}
            title="Ocultar Scopes (S)"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="scopes-dock-body" ref={bodyRef}>
        <canvas ref={canvasRef} className="scopes-canvas" />
      </div>
    </div>
  );
};
