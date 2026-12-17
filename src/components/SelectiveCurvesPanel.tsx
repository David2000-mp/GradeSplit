import React, { useMemo, useRef, useState } from 'react';
import { RotateCcw, Sparkles } from 'lucide-react';
import {
  buildSpline5Evaluator,
  cloneSelectiveCurves,
  Curve5,
  Curve6,
  DEFAULT_SELECTIVE_CURVES,
  isSelectiveCurvesIdentity,
  SELECTIVE_CURVE_PRESETS,
  SELECTIVE_HUE_COLORS,
  SELECTIVE_HUE_LABELS,
  SelectiveCurvesState,
} from '../engine/selectiveCurvesEngine';

type SelectiveCurveTab = 'lumVsSat' | 'satVsSat' | 'hueVsSat' | 'hueVsHue' | 'hueVsLum';

const TABS: Array<{ id: SelectiveCurveTab; label: string }> = [
  { id: 'lumVsSat', label: 'Lum vs Sat' },
  { id: 'satVsSat', label: 'Sat vs Sat' },
  { id: 'hueVsSat', label: 'Hue vs Sat' },
  { id: 'hueVsHue', label: 'Hue vs Hue' },
  { id: 'hueVsLum', label: 'Hue vs Lum' },
];

const LUM_LABELS = ['Negros', 'Sombras', 'Medios', 'Altas', 'Blancos'];
const SAT_LABELS = ['Neutro', 'Suave', 'Medio', 'Vivo', 'Puro'];

interface SelectiveCurvesPanelProps {
  value: SelectiveCurvesState;
  onChange: (next: SelectiveCurvesState) => void;
}

export const SelectiveCurvesPanel: React.FC<SelectiveCurvesPanelProps> = ({ value, onChange }) => {
  const [tab, setTab] = useState<SelectiveCurveTab>('lumVsSat');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const st = useMemo(() => cloneSelectiveCurves(value), [value]);
  const edited = !isSelectiveCurvesIdentity(st);

  const is5 = tab === 'lumVsSat' || tab === 'satVsSat';
  const count = is5 ? 5 : 6;
  const W = 232;
  const H = 104;
  const padX = 14;
  const padY = 10;
  const innerW = W - padX * 2;
  const innerH = H - padY * 2;

  const getRange = (t: SelectiveCurveTab): { min: number; max: number; def: number } => {
    if (t === 'hueVsHue') return { min: -45, max: 45, def: 0 };
    if (t === 'hueVsLum') return { min: -0.5, max: 0.5, def: 0 };
    return { min: 0, max: 2, def: 1 };
  };
  const range = getRange(tab);

  const currentValues: number[] = st[tab];

  const valToY = (v: number) => {
    const norm = (v - range.min) / (range.max - range.min);
    return padY + (1 - Math.max(0, Math.min(1, norm))) * innerH;
  };
  const idxToX = (i: number) => padX + (i / (count - 1)) * innerW;

  const updatePointFromClientY = (idx: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const yNorm = 1 - Math.max(0, Math.min(1, (clientY - rect.top - padY) / Math.max(1, rect.height - padY * 2)));
    const rawVal = range.min + yNorm * (range.max - range.min);
    const next = cloneSelectiveCurves(st);
    if (is5) {
      const arr = [...next[tab]] as Curve5;
      arr[idx] = Number(rawVal.toFixed(2));
      next[tab] = arr;
    } else {
      const arr = [...next[tab]] as Curve6;
      arr[idx] = tab === 'hueVsHue' ? Math.round(rawVal) : Number(rawVal.toFixed(2));
      next[tab] = arr;
    }
    onChange(next);
  };

  const resetPoint = (idx: number) => {
    const next = cloneSelectiveCurves(st);
    if (is5) {
      const arr = [...next[tab]] as Curve5;
      arr[idx] = range.def;
      next[tab] = arr;
    } else {
      const arr = [...next[tab]] as Curve6;
      arr[idx] = range.def;
      next[tab] = arr;
    }
    onChange(next);
  };

  const polyline = useMemo(() => {
    const pts: string[] = [];
    if (is5) {
      const evalFn = buildSpline5Evaluator(currentValues as Curve5, range.min, range.max);
      for (let i = 0; i <= 40; i++) {
        const u = i / 40;
        pts.push(`${(padX + u * innerW).toFixed(1)},${valToY(evalFn(u)).toFixed(1)}`);
      }
    } else {
      for (let i = 0; i < count; i++) {
        pts.push(`${idxToX(i).toFixed(1)},${valToY(currentValues[i]).toFixed(1)}`);
      }
    }
    return pts.join(' ');
  }, [currentValues, is5, range.min, range.max]);

  const labels = tab === 'lumVsSat' ? LUM_LABELS : tab === 'satVsSat' ? SAT_LABELS : SELECTIVE_HUE_LABELS;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Sparkles size={11} style={{ color: 'var(--intenza-yellow)' }} />
          Curvas Selectivas OKLCh {edited && <em className="pg-dot-ind">●</em>}
        </span>
        {edited && (
          <button
            type="button"
            className="text-link"
            style={{ fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 3 }}
            onClick={() => onChange(cloneSelectiveCurves(DEFAULT_SELECTIVE_CURVES))}
          >
            <RotateCcw size={10} /> Reset
          </button>
        )}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`seg-btn ${tab === t.id ? 'active' : ''}`}
            style={{ padding: '3px 6px', fontSize: 10, borderRadius: 5 }}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        style={{
          width: '100%',
          height: H,
          background: '#111216',
          borderRadius: 7,
          border: '1px solid rgba(255,255,255,0.08)',
          touchAction: 'none',
          userSelect: 'none',
        }}
        onPointerMove={(e) => {
          if (dragIdx !== null) updatePointFromClientY(dragIdx, e.clientY);
        }}
        onPointerUp={() => setDragIdx(null)}
        onPointerLeave={() => setDragIdx(null)}
      >
        {/* Neutral center reference line */}
        <line
          x1={padX}
          y1={valToY(range.def)}
          x2={W - padX}
          y2={valToY(range.def)}
          stroke="rgba(255,255,255,0.2)"
          strokeDasharray="3 3"
          strokeWidth={1}
        />
        {/* Vertical grid guides */}
        {currentValues.map((_, i) => (
          <line
            key={i}
            x1={idxToX(i)}
            y1={padY}
            x2={idxToX(i)}
            y2={H - padY}
            stroke="rgba(255,255,255,0.06)"
            strokeWidth={1}
          />
        ))}
        {/* Curve path */}
        <polyline
          fill="none"
          stroke="#f6c400"
          strokeWidth={1.8}
          points={polyline}
        />
        {/* Interactive control knots */}
        {currentValues.map((v, i) => {
          const cx = idxToX(i);
          const cy = valToY(v);
          const fill = is5 ? '#f6c400' : SELECTIVE_HUE_COLORS[i];
          return (
            <circle
              key={i}
              cx={cx}
              cy={cy}
              r={dragIdx === i ? 6 : 4.6}
              fill={fill}
              stroke="#111216"
              strokeWidth={1.5}
              style={{ cursor: 'ns-resize' }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragIdx(i);
              }}
              onDoubleClick={() => resetPoint(i)}
            >
              <title>{`${labels[i]}: ${tab === 'hueVsHue' ? `${v}°` : tab === 'hueVsLum' ? v.toFixed(2) : `${Math.round(v * 100)}%`} (doble clic para reiniciar)`}</title>
            </circle>
          );
        })}
      </svg>

      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: 'var(--text-muted)', padding: '0 4px' }}>
        {labels.map((lbl, i) => (
          <span key={lbl} style={!is5 ? { color: SELECTIVE_HUE_COLORS[i] } : undefined}>
            {lbl}
          </span>
        ))}
      </div>

      {/* 1-Click Cinema Selective Curve Presets */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {SELECTIVE_CURVE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 10, padding: '2px 7px' }}
            title={p.hint}
            onClick={() => onChange(cloneSelectiveCurves(p.curves))}
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
};
