import React, { useCallback, useRef, useState } from 'react';

export interface ColorWheelPoint {
  x: number; // -1..1
  y: number; // -1..1
}

export interface ThreeWayWheels {
  lift: ColorWheelPoint;
  gamma: ColorWheelPoint;
  gain: ColorWheelPoint;
  offset?: ColorWheelPoint;
  liftLuma?: number; // -0.5 .. +0.5 master luminance ring
  gammaLuma?: number; // -0.5 .. +0.5 master luminance ring
  gainLuma?: number; // -0.5 .. +0.5 master luminance ring
  offsetLuma?: number; // -0.5 .. +0.5 master luminance ring
}

export type HdrZoneKey = 'dark' | 'shadow' | 'light' | 'highlight';

export interface HdrZoneWheel {
  tint: ColorWheelPoint;
  exposure: number; // -1.0 .. +1.0 EV in that luminance band
  saturation: number; // -0.5 .. +0.5
}

export type HdrZoneWheelsState = Record<HdrZoneKey, HdrZoneWheel>;

export const DEFAULT_THREE_WAY_WHEELS: ThreeWayWheels = {
  lift: { x: 0, y: 0 },
  gamma: { x: 0, y: 0 },
  gain: { x: 0, y: 0 },
  offset: { x: 0, y: 0 },
  liftLuma: 0,
  gammaLuma: 0,
  gainLuma: 0,
  offsetLuma: 0,
};

export function isThreeWayWheelsIdentity(w?: ThreeWayWheels | null): boolean {
  if (!w) return true;
  const pts = [w.lift, w.gamma, w.gain, w.offset ?? { x: 0, y: 0 }];
  const lumas = [w.liftLuma ?? 0, w.gammaLuma ?? 0, w.gainLuma ?? 0, w.offsetLuma ?? 0];
  return (
    pts.every((p) => Math.hypot(p.x, p.y) < 0.005) &&
    lumas.every((v) => Math.abs(v) < 0.004)
  );
}

export const DEFAULT_HDR_ZONES: HdrZoneWheelsState = {
  dark: { tint: { x: 0, y: 0 }, exposure: 0, saturation: 0 },
  shadow: { tint: { x: 0, y: 0 }, exposure: 0, saturation: 0 },
  light: { tint: { x: 0, y: 0 }, exposure: 0, saturation: 0 },
  highlight: { tint: { x: 0, y: 0 }, exposure: 0, saturation: 0 },
};

export function isHdrZonesIdentity(hdr?: HdrZoneWheelsState | null): boolean {
  if (!hdr) return true;
  return (['dark', 'shadow', 'light', 'highlight'] as const).every((k) => {
    const z = hdr[k];
    return (
      Math.hypot(z.tint.x, z.tint.y) < 0.005 &&
      Math.abs(z.exposure) < 0.005 &&
      Math.abs(z.saturation) < 0.005
    );
  });
}

/** Converts 2D wheel point (x, y in [-1..1]) into zero-sum RGB chromatic tint vector */
export function wheelPointToRgbShift(p: ColorWheelPoint): [number, number, number] {
  const angle = Math.atan2(-p.y, p.x);
  const mag = Math.min(1, Math.hypot(p.x, p.y));
  if (mag < 0.002) return [0, 0, 0];

  const r = Math.cos(angle - Math.PI * 0.65) * mag;
  const g = Math.cos(angle - Math.PI * 1.98) * mag;
  const b = Math.cos(angle - Math.PI * 1.32) * mag;
  const avg = (r + g + b) / 3;
  return [r - avg, g - avg, b - avg];
}

/**
 * Applies DaVinci-style HDR Zonal Color Wheels (Dark / Shadow / Light / Highlight)
 * with smooth overlapping Gaussian luminance falloff masks!
 */
export function applyHdrZoneWheelsRgb(
  rIn: number,
  gIn: number,
  bIn: number,
  hdr?: HdrZoneWheelsState | null
): [number, number, number] {
  if (!hdr || isHdrZonesIdentity(hdr)) return [rIn, gIn, bIn];

  let r = rIn;
  let g = gIn;
  let b = bIn;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;

  // Smooth DaVinci HDR luminance falloff zones:
  // Dark: 0.00..0.30 | Shadow: 0.12..0.52 | Light: 0.42..0.82 | Highlight: 0.66..1.00
  const zones: Array<{ key: HdrZoneKey; center: number; sigma: number }> = [
    { key: 'dark', center: 0.10, sigma: 0.14 },
    { key: 'shadow', center: 0.30, sigma: 0.16 },
    { key: 'light', center: 0.62, sigma: 0.17 },
    { key: 'highlight', center: 0.88, sigma: 0.15 },
  ];

  let totalExp = 0;
  let totalSat = 0;
  let shiftR = 0;
  let shiftG = 0;
  let shiftB = 0;

  for (const zSpec of zones) {
    const z = hdr[zSpec.key];
    const d = (Y - zSpec.center) / zSpec.sigma;
    const w = Math.exp(-0.5 * d * d);
    if (w < 0.01) continue;

    totalExp += z.exposure * w;
    totalSat += z.saturation * w;
    const [tr, tg, tb] = wheelPointToRgbShift(z.tint);
    // Gentle mid-range amplitude preserving pure black & pure white endpoints
    const amp = 0.14 * w * Math.min(1, Y * 8 + 0.12) * Math.min(1, (1 - Y) * 6 + 0.2);
    shiftR += tr * amp;
    shiftG += tg * amp;
    shiftB += tb * amp;
  }

  // Apply smooth zonal exposure
  if (Math.abs(totalExp) > 0.002) {
    const expGain = Math.pow(2, totalExp * 0.55);
    r *= expGain;
    g *= expGain;
    b *= expGain;
  }

  // Apply zonal chromatic tint
  r += shiftR;
  g += shiftG;
  b += shiftB;

  // Apply zonal saturation
  if (Math.abs(totalSat) > 0.002) {
    const Y2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sMul = Math.max(0, 1 + totalSat);
    r = Y2 + (r - Y2) * sMul;
    g = Y2 + (g - Y2) * sMul;
    b = Y2 + (b - Y2) * sMul;
  }

  return [
    r < 0 ? 0 : r > 1 ? 1 : r,
    g < 0 ? 0 : g > 1 ? 1 : g,
    b < 0 ? 0 : b > 1 ? 1 : b,
  ];
}

const SingleWheel: React.FC<{
  label: string;
  value: ColorWheelPoint;
  lumaValue?: number;
  onLumaChange?: (next: number) => void;
  size?: number;
  selected?: boolean;
  onSelect?: () => void;
  onChange: (next: ColorWheelPoint) => void;
}> = ({ label, value, lumaValue, onLumaChange, size = 70, selected, onSelect, onChange }) => {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const dragOriginRef = useRef<{ cx: number; cy: number; startX: number; startY: number } | null>(null);

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number, fineMode: boolean) => {
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const rad = rect.width / 2 - 4;
      let nx: number;
      let ny: number;
      if (fineMode && dragOriginRef.current) {
        nx = dragOriginRef.current.startX + ((clientX - dragOriginRef.current.cx) / Math.max(1, rad)) * 0.2;
        ny = dragOriginRef.current.startY + ((clientY - dragOriginRef.current.cy) / Math.max(1, rad)) * 0.2;
      } else {
        nx = (clientX - (rect.left + rect.width / 2)) / Math.max(1, rad);
        ny = (clientY - (rect.top + rect.height / 2)) / Math.max(1, rad);
      }
      const len = Math.hypot(nx, ny);
      if (len > 1) {
        nx /= len;
        ny /= len;
      }
      onChange({ x: +nx.toFixed(3), y: +ny.toFixed(3) });
    },
    [onChange]
  );

  const isNeutral = Math.hypot(value.x, value.y) < 0.01 && Math.abs(lumaValue ?? 0) < 0.005;
  const dotLeft = 50 + value.x * 42;
  const dotTop = 50 + value.y * 42;

  return (
    <div className="cw-item" onClick={onSelect}>
      <div
        ref={ref}
        className={`cw-circle ${!isNeutral || selected ? 'active' : ''}`}
        style={{ width: size, height: size }}
        title={`${label} — Arrastra para teñir · Shift = precisión fina · Doble clic = centrar`}
        onDoubleClick={() => onChange({ x: 0, y: 0 })}
        onPointerDown={(e) => {
          onSelect?.();
          dragging.current = true;
          dragOriginRef.current = { cx: e.clientX, cy: e.clientY, startX: value.x, startY: value.y };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          updateFromPointer(e.clientX, e.clientY, e.shiftKey);
        }}
        onPointerMove={(e) => {
          if (!dragging.current) return;
          updateFromPointer(e.clientX, e.clientY, e.shiftKey);
        }}
        onPointerUp={() => {
          dragging.current = false;
          dragOriginRef.current = null;
        }}
      >
        <span className="cw-crosshair-h" />
        <span className="cw-crosshair-v" />
        <span
          className="cw-dot"
          style={{ left: `${dotLeft}%`, top: `${dotTop}%` }}
        />
      </div>
      <span className={`cw-label ${selected ? 'selected' : ''}`}>{label}</span>
      {onLumaChange && (
        <div className="cw-luma-ring" title={`Luminancia maestra ${label} (doble clic = 0)`}>
          <input
            type="range"
            className="cw-luma-slider"
            min={-50}
            max={50}
            value={Math.round((lumaValue ?? 0) * 100)}
            onDoubleClick={() => onLumaChange(0)}
            onChange={(e) => onLumaChange(Number(e.target.value) / 100)}
          />
          <span className="cw-luma-val">
            {(lumaValue ?? 0) >= 0 ? '+' : ''}
            {(lumaValue ?? 0).toFixed(2)}
          </span>
        </div>
      )}
    </div>
  );
};

const HDR_META: Array<{ key: HdrZoneKey; label: string; range: string }> = [
  { key: 'dark', label: 'Dark', range: '0–28%' },
  { key: 'shadow', label: 'Shadow', range: '15–48%' },
  { key: 'light', label: 'Light', range: '44–80%' },
  { key: 'highlight', label: 'High', range: '68–100%' },
];

export const ColorWheelsMini: React.FC<{
  value: ThreeWayWheels;
  hdrZones: HdrZoneWheelsState;
  onChange: (next: ThreeWayWheels) => void;
  onChangeHdr: (next: HdrZoneWheelsState) => void;
}> = ({ value, hdrZones, onChange, onChangeHdr }) => {
  const [mode, setMode] = useState<'primary' | 'hdr'>('hdr');
  const [activeHdr, setActiveHdr] = useState<HdrZoneKey>('shadow');

  const curHdr = hdrZones[activeHdr];
  const curMeta = HDR_META.find((m) => m.key === activeHdr)!;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="seg-group" style={{ width: '100%' }}>
        <button
          className={`seg-btn ${mode === 'hdr' ? 'active' : ''}`}
          style={{ flex: 1, fontSize: 10.5 }}
          onClick={() => setMode('hdr')}
          title="Ruedas zonales estilo HDR de DaVinci Resolve (Dark · Shadow · Light · Highlight)"
        >
          HDR Zonas
        </button>
        <button
          className={`seg-btn ${mode === 'primary' ? 'active' : ''}`}
          style={{ flex: 1, fontSize: 10.5 }}
          onClick={() => setMode('primary')}
          title="Ruedas Primarias DaVinci (Lift · Gamma · Gain · Offset + Luma Maestra)"
        >
          Primarias 4-Way
        </button>
      </div>

      {mode === 'primary' ? (
        <div className="cw-grid-4way">
          <SingleWheel
            label="Lift"
            size={62}
            value={value.lift}
            lumaValue={value.liftLuma ?? 0}
            onLumaChange={(liftLuma) => onChange({ ...value, liftLuma })}
            onChange={(lift) => onChange({ ...value, lift })}
          />
          <SingleWheel
            label="Gamma"
            size={62}
            value={value.gamma}
            lumaValue={value.gammaLuma ?? 0}
            onLumaChange={(gammaLuma) => onChange({ ...value, gammaLuma })}
            onChange={(gamma) => onChange({ ...value, gamma })}
          />
          <SingleWheel
            label="Gain"
            size={62}
            value={value.gain}
            lumaValue={value.gainLuma ?? 0}
            onLumaChange={(gainLuma) => onChange({ ...value, gainLuma })}
            onChange={(gain) => onChange({ ...value, gain })}
          />
          <SingleWheel
            label="Offset"
            size={62}
            value={value.offset ?? { x: 0, y: 0 }}
            lumaValue={value.offsetLuma ?? 0}
            onLumaChange={(offsetLuma) => onChange({ ...value, offsetLuma })}
            onChange={(offset) => onChange({ ...value, offset })}
          />
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="cw-row-4">
            {HDR_META.map((m) => (
              <SingleWheel
                key={m.key}
                label={m.label}
                size={56}
                selected={activeHdr === m.key}
                onSelect={() => setActiveHdr(m.key)}
                value={hdrZones[m.key].tint}
                onChange={(tint) =>
                  onChangeHdr({
                    ...hdrZones,
                    [m.key]: { ...hdrZones[m.key], tint },
                  })
                }
              />
            ))}
          </div>

          <div className="hdr-zone-bar">
            <div className="slider-row">
              <div className="slider-head">
                <span>
                  HDR {curMeta.label} ({curMeta.range}) · Exp
                </span>
                <span className="slider-val">
                  {curHdr.exposure >= 0 ? '+' : ''}
                  {curHdr.exposure.toFixed(2)} EV
                </span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-100}
                max={100}
                value={Math.round(curHdr.exposure * 100)}
                onChange={(e) =>
                  onChangeHdr({
                    ...hdrZones,
                    [activeHdr]: { ...curHdr, exposure: Number(e.target.value) / 100 },
                  })
                }
              />
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <span>HDR {curMeta.label} · Saturación</span>
                <span className="slider-val">
                  {curHdr.saturation >= 0 ? '+' : ''}
                  {Math.round(curHdr.saturation * 100)}%
                </span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-50}
                max={50}
                value={Math.round(curHdr.saturation * 100)}
                onChange={(e) =>
                  onChangeHdr({
                    ...hdrZones,
                    [activeHdr]: { ...curHdr, saturation: Number(e.target.value) / 100 },
                  })
                }
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
