import React, { useCallback, useRef, useState } from 'react';

/** 5-point editable tone curve Y values at X = [0.0, 0.25, 0.50, 0.75, 1.0] */
export type ToneCurvePoints = [number, number, number, number, number];

export const DEFAULT_TONE_CURVE: ToneCurvePoints = [0, 0.25, 0.5, 0.75, 1];
const CURVE_XS = [0, 0.25, 0.5, 0.75, 1];

export function isToneCurveIdentity(pts: ToneCurvePoints): boolean {
  for (let i = 0; i < 5; i++) {
    if (Math.abs(pts[i] - CURVE_XS[i]) > 0.004) return false;
  }
  return true;
}

/** Monotone cubic Hermite (Fritsch-Carlson) evaluation of 5-point tone curve — zero ringing/overshoot! */
export function buildToneCurveEvaluator(pts: ToneCurvePoints): (x: number) => number {
  const ys = pts;
  const d: number[] = [];
  for (let i = 0; i < 4; i++) {
    d.push((ys[i + 1] - ys[i]) / 0.25);
  }
  const m: number[] = [d[0], 0, 0, 0, d[3]];
  for (let i = 1; i < 4; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (d[i - 1] + d[i]) * 0.5;
    }
  }
  // Fritsch-Carlson monotonicity clamp
  for (let i = 0; i < 4; i++) {
    if (Math.abs(d[i]) < 1e-6) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i] / d[i];
      const b = m[i + 1] / d[i];
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        m[i] = tau * a * d[i];
        m[i + 1] = tau * b * d[i];
      }
    }
  }

  return (xRaw: number) => {
    const x = xRaw < 0 ? 0 : xRaw > 1 ? 1 : xRaw;
    const idx = Math.min(3, Math.floor(x * 4));
    const t = (x - idx * 0.25) * 4;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const val =
      h00 * ys[idx] + h10 * 0.25 * m[idx] + h01 * ys[idx + 1] + h11 * 0.25 * m[idx + 1];
    return val < 0 ? 0 : val > 1 ? 1 : val;
  };
}

export const ToneCurveEditor: React.FC<{
  value: ToneCurvePoints;
  onChange: (next: ToneCurvePoints) => void;
}> = ({ value, onChange }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const evalCurve = buildToneCurveEvaluator(value);
  const pathPoints: string[] = [];
  for (let i = 0; i <= 40; i++) {
    const x = i / 40;
    const y = evalCurve(x);
    pathPoints.push(`${(x * 100).toFixed(2)},${((1 - y) * 100).toFixed(2)}`);
  }

  const updatePoint = useCallback(
    (idx: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const y = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
      const next: ToneCurvePoints = [...value] as ToneCurvePoints;
      // Enforce gentle ordering so curve never folds over itself
      const lo = idx === 0 ? 0 : Math.max(0, next[idx - 1] + 0.01);
      const hi = idx === 4 ? 1 : Math.min(1, next[idx + 1] - 0.01);
      next[idx] = +Math.max(lo, Math.min(hi, y)).toFixed(3);
      onChange(next);
    },
    [value, onChange]
  );

  return (
    <div className="tc-wrap">
      <svg
        ref={svgRef}
        className="tc-svg"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        onDoubleClick={() => onChange(DEFAULT_TONE_CURVE)}
        onPointerMove={(e) => {
          if (activeIdx === null) return;
          updatePoint(activeIdx, e.clientY);
        }}
        onPointerUp={() => setActiveIdx(null)}
        onPointerLeave={() => setActiveIdx(null)}
      >
        {/* Subtle 4x4 grid */}
        {[25, 50, 75].map((g) => (
          <React.Fragment key={g}>
            <line x1={g} y1={0} x2={g} y2={100} stroke="rgba(255,255,255,0.07)" strokeWidth={0.6} />
            <line x1={0} y1={g} x2={100} y2={g} stroke="rgba(255,255,255,0.07)" strokeWidth={0.6} />
          </React.Fragment>
        ))}
        {/* Diagonal reference */}
        <line x1={0} y1={100} x2={100} y2={0} stroke="rgba(255,255,255,0.14)" strokeWidth={0.7} strokeDasharray="2 2" />
        {/* Smooth spline curve */}
        <polyline
          fill="none"
          stroke="#d8a35d"
          strokeWidth={1.8}
          points={pathPoints.join(' ')}
        />
        {/* 5 interactive draggable control knots */}
        {value.map((y, idx) => {
          const cx = CURVE_XS[idx] * 100;
          const cy = (1 - y) * 100;
          return (
            <circle
              key={idx}
              cx={cx}
              cy={cy}
              r={activeIdx === idx ? 4.4 : 3.2}
              fill={activeIdx === idx ? '#ffffff' : '#d8a35d'}
              stroke="#111111"
              strokeWidth={1}
              style={{ cursor: 'ns-resize' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                (e.currentTarget as SVGCircleElement).setPointerCapture(e.pointerId);
                setActiveIdx(idx);
              }}
            />
          );
        })}
      </svg>
      <div className="tc-labels">
        <span>Negros</span>
        <span>Sombras</span>
        <span>Medios</span>
        <span>Altas</span>
        <span>Roll-off</span>
      </div>
    </div>
  );
};
