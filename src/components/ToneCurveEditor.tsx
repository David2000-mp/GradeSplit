import React, { useCallback, useRef, useState } from 'react';
import { ClipboardCopy, ClipboardPaste, RotateCcw } from 'lucide-react';

/** 5-point editable tone curve Y values at X = [0.0, 0.25, 0.50, 0.75, 1.0] */
export type ToneCurvePoints = [number, number, number, number, number];
export type CurveChannelKey = 'y' | 'r' | 'g' | 'b';

export interface RgbCurvesState {
  y: ToneCurvePoints;
  r: ToneCurvePoints;
  g: ToneCurvePoints;
  b: ToneCurvePoints;
}

export const DEFAULT_TONE_CURVE: ToneCurvePoints = [0, 0.25, 0.5, 0.75, 1];
export const DEFAULT_RGB_CURVES: RgbCurvesState = {
  y: [0, 0.25, 0.5, 0.75, 1],
  r: [0, 0.25, 0.5, 0.75, 1],
  g: [0, 0.25, 0.5, 0.75, 1],
  b: [0, 0.25, 0.5, 0.75, 1],
};

const CURVE_XS = [0, 0.25, 0.5, 0.75, 1];
const CURVE_CLIPBOARD_KEY = 'intenza_curve_clipboard_v1';

const CHANNEL_META: Array<{ key: CurveChannelKey; label: string; color: string; glow: string }> = [
  { key: 'y', label: 'Y', color: '#E4E0D9', glow: 'rgba(255, 196, 0, 0.22)' },
  { key: 'r', label: 'R', color: '#FF6B5A', glow: 'rgba(255, 107, 90, 0.22)' },
  { key: 'g', label: 'G', color: '#6FE38B', glow: 'rgba(111, 227, 139, 0.22)' },
  { key: 'b', label: 'B', color: '#68A8FF', glow: 'rgba(104, 168, 255, 0.22)' },
];

export function isToneCurveIdentity(pts?: ToneCurvePoints | null): boolean {
  if (!pts) return true;
  for (let i = 0; i < 5; i++) {
    if (Math.abs(pts[i] - CURVE_XS[i]) > 0.004) return false;
  }
  return true;
}

export function isRgbCurvesIdentity(curves?: RgbCurvesState | null): boolean {
  if (!curves) return true;
  return (
    isToneCurveIdentity(curves.y) &&
    isToneCurveIdentity(curves.r) &&
    isToneCurveIdentity(curves.g) &&
    isToneCurveIdentity(curves.b)
  );
}

export function normalizeRgbCurves(
  legacyY?: ToneCurvePoints | null,
  rgbCurves?: RgbCurvesState | null
): RgbCurvesState {
  if (rgbCurves) {
    return {
      y: [...rgbCurves.y] as ToneCurvePoints,
      r: [...rgbCurves.r] as ToneCurvePoints,
      g: [...rgbCurves.g] as ToneCurvePoints,
      b: [...rgbCurves.b] as ToneCurvePoints,
    };
  }
  return {
    y: legacyY ? ([...legacyY] as ToneCurvePoints) : ([...DEFAULT_TONE_CURVE] as ToneCurvePoints),
    r: [...DEFAULT_TONE_CURVE] as ToneCurvePoints,
    g: [...DEFAULT_TONE_CURVE] as ToneCurvePoints,
    b: [...DEFAULT_TONE_CURVE] as ToneCurvePoints,
  };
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

/** Compiles 4 independent Y/R/G/B Fritsch-Carlson evaluators (Y master followed by independent R/G/B). */
export function buildRgbCurvesEvaluator(
  curves: RgbCurvesState
): (r: number, g: number, b: number) => [number, number, number] {
  const into = buildRgbCurvesEvaluatorInto(curves);
  const tmp = new Float64Array(3);
  return (rIn: number, gIn: number, bIn: number): [number, number, number] => {
    into(rIn, gIn, bIn, tmp);
    return [tmp[0], tmp[1], tmp[2]];
  };
}

/** Zero-allocation version of `buildRgbCurvesEvaluator` for high-throughput 20+ MP CPU pipelines. */
export function buildRgbCurvesEvaluatorInto(
  curves: RgbCurvesState
): (r: number, g: number, b: number, out: Float64Array) => void {
  const hasY = !isToneCurveIdentity(curves.y);
  const hasR = !isToneCurveIdentity(curves.r);
  const hasG = !isToneCurveIdentity(curves.g);
  const hasB = !isToneCurveIdentity(curves.b);
  const evalY = hasY ? buildToneCurveEvaluator(curves.y) : null;
  const evalR = hasR ? buildToneCurveEvaluator(curves.r) : null;
  const evalG = hasG ? buildToneCurveEvaluator(curves.g) : null;
  const evalB = hasB ? buildToneCurveEvaluator(curves.b) : null;

  return (rIn: number, gIn: number, bIn: number, out: Float64Array): void => {
    let r = evalY ? evalY(rIn) : rIn;
    let g = evalY ? evalY(gIn) : gIn;
    let b = evalY ? evalY(bIn) : bIn;
    if (evalR) r = evalR(r);
    if (evalG) g = evalG(g);
    if (evalB) b = evalB(b);
    out[0] = r;
    out[1] = g;
    out[2] = b;
  };
}

function buildPolylinePoints(pts: ToneCurvePoints): string {
  const fn = buildToneCurveEvaluator(pts);
  const out: string[] = [];
  for (let i = 0; i <= 44; i++) {
    const x = i / 44;
    const y = fn(x);
    out.push(`${(x * 100).toFixed(2)},${((1 - y) * 100).toFixed(2)}`);
  }
  return out.join(' ');
}

export const ToneCurveEditor: React.FC<{
  value: ToneCurvePoints;
  rgbCurves?: RgbCurvesState;
  onChange: (nextY: ToneCurvePoints) => void;
  onChangeRgb?: (nextRgb: RgbCurvesState) => void;
}> = ({ value, rgbCurves, onChange, onChangeRgb }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [channel, setChannel] = useState<CurveChannelKey>('y');
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const dragOriginRef = useRef<{ clientY: number; startVal: number } | null>(null);
  const [copiedCurve, setCopiedCurve] = useState<ToneCurvePoints | null>(() => {
    try {
      const raw = localStorage.getItem(CURVE_CLIPBOARD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === 5) return parsed as ToneCurvePoints;
      }
    } catch {
      // ignore
    }
    return null;
  });

  const curves = normalizeRgbCurves(value, rgbCurves);
  const activePts = curves[channel];
  const activeMeta = CHANNEL_META.find((m) => m.key === channel)!;

  const commitChannelPoints = useCallback(
    (ch: CurveChannelKey, pts: ToneCurvePoints) => {
      const nextRgb: RgbCurvesState = { ...curves, [ch]: pts };
      if (ch === 'y') {
        onChange(pts);
      }
      onChangeRgb?.(nextRgb);
    },
    [curves, onChange, onChangeRgb]
  );

  const updatePoint = useCallback(
    (idx: number, clientY: number, fineMode: boolean) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      let y: number;
      if (fineMode && dragOriginRef.current) {
        const dyNorm = -(clientY - dragOriginRef.current.clientY) / Math.max(1, rect.height);
        y = Math.max(0, Math.min(1, dragOriginRef.current.startVal + dyNorm * 0.22));
      } else {
        y = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
      }
      const next: ToneCurvePoints = [...activePts] as ToneCurvePoints;
      next[idx] = +y.toFixed(4);
      commitChannelPoints(channel, next);
    },
    [activePts, channel, commitChannelPoints]
  );

  const handleCopyCurve = () => {
    const snap: ToneCurvePoints = [...activePts] as ToneCurvePoints;
    setCopiedCurve(snap);
    try {
      localStorage.setItem(CURVE_CLIPBOARD_KEY, JSON.stringify(snap));
    } catch {
      // ignore
    }
  };

  const handlePasteCurve = () => {
    if (!copiedCurve) return;
    commitChannelPoints(channel, [...copiedCurve] as ToneCurvePoints);
  };

  const labels = ['Negros', 'Sombras', 'Medios', 'Altas', 'Blancos'];

  return (
    <div className="tone-curve-box">
      {/* Y / R / G / B Independent Channel Bar + Copy/Paste Curve */}
      {onChangeRgb && (
        <div className="curve-ch-bar">
          <div className="curve-ch-tabs" role="tablist" aria-label="Canal de curva RGB">
            {CHANNEL_META.map((m) => {
              const edited = !isToneCurveIdentity(curves[m.key]);
              return (
                <button
                  key={m.key}
                  type="button"
                  role="tab"
                  aria-selected={channel === m.key}
                  className={`curve-ch-btn ${channel === m.key ? 'active' : ''}`}
                  style={{ '--ch-col': m.color } as React.CSSProperties}
                  onClick={() => setChannel(m.key)}
                  title={`Curva ${m.label === 'Y' ? 'Luminancia Master (Y)' : `Canal ${m.label}`}`}
                >
                  <span className="curve-ch-dot" style={{ background: m.color }} />
                  <span>{m.label}</span>
                  {edited && <em className="curve-ch-edited">•</em>}
                </button>
              );
            })}
          </div>
          <div className="curve-ch-actions">
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-xs"
              onClick={handleCopyCurve}
              title={`Copiar curva ${activeMeta.label}`}
            >
              <ClipboardCopy size={11} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-xs"
              disabled={!copiedCurve}
              onClick={handlePasteCurve}
              title={`Pegar curva en canal ${activeMeta.label}`}
            >
              <ClipboardPaste size={11} />
            </button>
            {!isToneCurveIdentity(activePts) && (
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-xs"
                onClick={() => commitChannelPoints(channel, [...DEFAULT_TONE_CURVE] as ToneCurvePoints)}
                title={`Restablecer canal ${activeMeta.label}`}
              >
                <RotateCcw size={11} />
              </button>
            )}
          </div>
        </div>
      )}

      <svg
        ref={svgRef}
        viewBox="0 0 100 100"
        className="tone-curve-svg"
        onPointerMove={(e) => {
          if (activeIdx === null) return;
          updatePoint(activeIdx, e.clientY, e.shiftKey);
        }}
        onPointerUp={() => {
          setActiveIdx(null);
          dragOriginRef.current = null;
        }}
      >
        {[25, 50, 75].map((g) => (
          <g key={g}>
            <line x1={g} y1={0} x2={g} y2={100} stroke="rgba(255,255,255,0.06)" strokeWidth="0.6" />
            <line x1={0} y1={g} x2={100} y2={g} stroke="rgba(255,255,255,0.06)" strokeWidth="0.6" />
          </g>
        ))}

        {/* Identity Diagonal */}
        <line
          x1="0"
          y1="100"
          x2="100"
          y2="0"
          stroke="rgba(255,255,255,0.16)"
          strokeDasharray="2 2"
          strokeWidth="0.7"
        />

        {/* Ghost curves for other edited Y/R/G/B channels */}
        {CHANNEL_META.filter((m) => m.key !== channel && !isToneCurveIdentity(curves[m.key])).map((m) => (
          <polyline
            key={m.key}
            fill="none"
            stroke={m.color}
            strokeOpacity="0.34"
            strokeWidth="1.2"
            points={buildPolylinePoints(curves[m.key])}
          />
        ))}

        {/* Active Curve Path */}
        <polyline
          fill="none"
          stroke={activeMeta.color}
          strokeWidth="1.8"
          points={buildPolylinePoints(activePts)}
        />

        {/* Control Points */}
        {CURVE_XS.map((x, idx) => {
          const cx = x * 100;
          const cy = (1 - activePts[idx]) * 100;
          const delta = activePts[idx] - x;
          const isEdited = Math.abs(delta) > 0.004;
          return (
            <g key={idx}>
              <circle
                cx={cx}
                cy={cy}
                r={activeIdx === idx ? 4.4 : 3.4}
                fill={isEdited ? activeMeta.color : '#17171a'}
                stroke={activeMeta.color}
                strokeWidth="1.2"
                style={{ cursor: 'ns-resize' }}
                onDoubleClick={() => {
                  const next: ToneCurvePoints = [...activePts] as ToneCurvePoints;
                  next[idx] = CURVE_XS[idx];
                  commitChannelPoints(channel, next);
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setActiveIdx(idx);
                  dragOriginRef.current = { clientY: e.clientY, startVal: activePts[idx] };
                  svgRef.current?.setPointerCapture(e.pointerId);
                  updatePoint(idx, e.clientY, e.shiftKey);
                }}
              >
                <title>
                  {`${activeMeta.label} · ${labels[idx]}: ${Math.round(activePts[idx] * 100)}% (Shift = fino · Doble clic = reset)`}
                </title>
              </circle>
            </g>
          );
        })}
      </svg>

      <div className="tone-curve-labels">
        {labels.map((lbl, idx) => {
          const delta = Math.round((activePts[idx] - CURVE_XS[idx]) * 100);
          return (
            <span key={lbl} className="tone-curve-lbl">
              {lbl.slice(0, 3)}
              {delta !== 0 && (
                <em style={{ color: activeMeta.color, fontStyle: 'normal' }}>
                  {' '}
                  {delta > 0 ? `+${delta}` : delta}
                </em>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
};
