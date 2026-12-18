import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, X } from 'lucide-react';
import { LoadedStill } from '../types';
import { computeColorSimilarity } from '../engine/colorSimilarity';
import {
  renderLiveScopeFromCanvas,
  renderScopeCanvas,
  ScopeTarget,
  ScopeType,
  VideoSignalStats,
} from '../engine/scopesEngine';

interface ScopesDockProps {
  refStill: LoadedStill | null;
  finalStill: LoadedStill | null;
  /** Optional live graded WebGL2 canvas (PowerGradeStudio real-time video/photo scopes @ 15 Hz) */
  liveCanvasRef?: React.RefObject<HTMLCanvasElement | null>;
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
  liveCanvasRef,
  onClose,
}) => {
  const isLiveMode = Boolean(liveCanvasRef);
  const [scopeType, setScopeType] = useState<ScopeType>('parade');
  const [target, setTarget] = useState<ScopeTarget>(isLiveMode ? 'final' : 'split');
  const [liveStats, setLiveStats] = useState<VideoSignalStats | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ w: 720, h: 170 });

  // Paired Skin ΔE2000 (same metric as the Similarity panel) shown next to the skin cloud of the vectorscope
  const skinDe = useMemo(() => {
    if (scopeType !== 'vectorscope' || !refStill || !finalStill || refStill.id === finalStill.id) return null;
    const sm = computeColorSimilarity(refStill, finalStill).scientificMetrics?.skinMetrics;
    return sm?.detected && sm.meanDeltaE2000 !== null ? sm : null;
  }, [scopeType, refStill, finalStill]);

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

  // Static mode (Visor)
  useEffect(() => {
    if (isLiveMode) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = dims.w;
    canvas.height = dims.h;
    renderScopeCanvas(canvas, scopeType, target, refStill, finalStill);
  }, [isLiveMode, scopeType, target, refStill, finalStill, dims]);

  // Live GPU mode (PowerGradeStudio photo/video @ ~15 Hz without blocking 60 FPS playback)
  useEffect(() => {
    if (!isLiveMode || !liveCanvasRef) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = dims.w;
    canvas.height = dims.h;

    let rafId = 0;
    let lastTick = 0;
    let lastStatsTick = 0;
    const tick = (now: number) => {
      if (now - lastTick >= 66) {
        lastTick = now;
        const stats = renderLiveScopeFromCanvas(
          canvas,
          scopeType,
          target,
          liveCanvasRef.current,
          refStill
        );
        if (stats && now - lastStatsTick >= 200) {
          lastStatsTick = now;
          setLiveStats(stats);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isLiveMode, liveCanvasRef, scopeType, target, refStill, dims]);

  return (
    <div className="scopes-dock">
      <div className="scopes-dock-header">
        <div className="scopes-dock-left">
          <span className="scopes-title">
            <Activity size={13} style={{ color: 'var(--accent)' }} />
            {isLiveMode ? 'Scopes Rec.709 (En vivo)' : 'Scopes DaVinci'}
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
          {skinDe && skinDe.meanDeltaE2000 !== null && (
            <span
              className="scopes-live-stats"
              title={`Piel detectada en ${skinDe.coveragePct}% del cuadro · Δa* ${skinDe.deltaA} · Δb* ${skinDe.deltaB}`}
              style={{ color: skinDe.castWarning ? '#F04424' : skinDe.meanDeltaE2000 <= 2.5 ? '#6ee67c' : '#FFC400' }}
            >
              Piel ΔE₂₀₀₀ {skinDe.meanDeltaE2000.toFixed(2)}
            </span>
          )}
          {isLiveMode && liveStats && (
            <span className="scopes-live-stats" title="Señal BT.709 en vivo (IRE 0–100)">
              IRE {liveStats.minIre.toFixed(0)}–{liveStats.maxIre.toFixed(0)} (avg {liveStats.avgIre.toFixed(0)})
              {liveStats.clipHighPct > 0.5 && (
                <em className="scopes-clip-warn"> · Clip {liveStats.clipHighPct.toFixed(1)}%</em>
              )}
            </span>
          )}
        </div>

        <div className="scopes-dock-right">
          <div className="seg-group">
            {(!isLiveMode || refStill) && (
              <button
                className={`seg-btn ${target === 'split' ? 'active' : ''}`}
                style={{ padding: '3px 7px', fontSize: 11 }}
                onClick={() => setTarget('split')}
              >
                {isLiveMode ? 'Ref | Gradado' : 'Ref | Final'}
              </button>
            )}
            {(!isLiveMode || refStill) && (
              <button
                className={`seg-btn ${target === 'ref' ? 'active' : ''}`}
                style={{ padding: '3px 7px', fontSize: 11 }}
                onClick={() => setTarget('ref')}
              >
                Solo Ref
              </button>
            )}
            <button
              className={`seg-btn ${target === 'final' ? 'active' : ''}`}
              style={{ padding: '3px 7px', fontSize: 11 }}
              onClick={() => setTarget('final')}
            >
              {isLiveMode ? 'Gradado' : 'Solo Final'}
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
