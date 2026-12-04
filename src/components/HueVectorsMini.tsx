import React, { useState } from 'react';

export type SixColorKey = 'red' | 'yellow' | 'green' | 'cyan' | 'blue' | 'magenta';

export interface SixColorVectorAdjust {
  hueDeg: number; // -30..+30 deg (Hue vs Hue)
  satPct: number; // -50..+50 % (Hue vs Sat)
  lumaPct?: number; // -40..+40 % (Hue vs Lum / Profundidad de Color: negativo = más profundo/denso!)
}

export type SixColorHueMap = Record<SixColorKey, SixColorVectorAdjust>;

export const DEFAULT_SIX_COLOR_HUES: SixColorHueMap = {
  red: { hueDeg: 0, satPct: 0, lumaPct: 0 },
  yellow: { hueDeg: 0, satPct: 0, lumaPct: 0 },
  green: { hueDeg: 0, satPct: 0, lumaPct: 0 },
  cyan: { hueDeg: 0, satPct: 0, lumaPct: 0 },
  blue: { hueDeg: 0, satPct: 0, lumaPct: 0 },
  magenta: { hueDeg: 0, satPct: 0, lumaPct: 0 },
};

const COLOR_META: Array<{ key: SixColorKey; label: string; swatch: string; centerHue: number }> = [
  { key: 'red', label: 'Rojo / Piel', swatch: '#df5952', centerHue: 0 },
  { key: 'yellow', label: 'Amarillo', swatch: '#e2bd4a', centerHue: 60 },
  { key: 'green', label: 'Verde', swatch: '#58b86d', centerHue: 120 },
  { key: 'cyan', label: 'Cian', swatch: '#4db8cf', centerHue: 180 },
  { key: 'blue', label: 'Azul', swatch: '#5982e0', centerHue: 240 },
  { key: 'magenta', label: 'Magenta', swatch: '#c962cc', centerHue: 300 },
];

export function isSixColorIdentity(map: SixColorHueMap): boolean {
  return COLOR_META.every(
    (c) =>
      Math.abs(map[c.key].hueDeg) < 0.2 &&
      Math.abs(map[c.key].satPct) < 0.2 &&
      Math.abs(map[c.key].lumaPct ?? 0) < 0.2
  );
}

/**
 * Applies 6-vector Hue-vs-Hue, Hue-vs-Sat & Hue-vs-Lum (Color Depth / Density) smoothly in HSV space.
 * Pure neutrals (s < 0.12) taper smoothly to zero so skies and grays stay 100% untouched!
 */
export function applySixColorHuesRgb(
  r: number,
  g: number,
  b: number,
  map: SixColorHueMap
): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 1e-4 || max < 1e-4) return [r, g, b];

  let h = 0;
  if (max === r) h = ((g - b) / delta) % 6;
  else if (max === g) h = (b - r) / delta + 2;
  else h = (r - g) / delta + 4;
  h *= 60;
  if (h < 0) h += 360;

  const s = delta / max;
  const v = max;

  let hueShift = 0;
  let satShift = 0;
  let lumShift = 0;
  for (const c of COLOR_META) {
    const adj = map[c.key];
    const lp = adj.lumaPct ?? 0;
    if (Math.abs(adj.hueDeg) < 0.1 && Math.abs(adj.satPct) < 0.1 && Math.abs(lp) < 0.1) continue;
    let dist = Math.abs(h - c.centerHue);
    if (dist > 180) dist = 360 - dist;
    if (dist < 60) {
      const w = 0.5 * (1 + Math.cos((dist / 60) * Math.PI));
      hueShift += adj.hueDeg * w;
      satShift += (adj.satPct / 100) * w;
      lumShift += (lp / 100) * w;
    }
  }

  if (Math.abs(hueShift) < 0.05 && Math.abs(satShift) < 0.002 && Math.abs(lumShift) < 0.002) {
    return [r, g, b];
  }

  const chromaMask = Math.min(1, s / 0.14);
  let hOut = (h + hueShift * chromaMask) % 360;
  if (hOut < 0) hOut += 360;
  const sOut = Math.max(0, Math.min(1, s * (1 + satShift * chromaMask)));
  // Hue-vs-Lum (Color Depth): negative deepens rich dye density, positive lifts brightness
  const vOut = Math.max(0, Math.min(1, v * Math.pow(2, lumShift * chromaMask * 0.85)));

  const cVal = vOut * sOut;
  const xVal = cVal * (1 - Math.abs(((hOut / 60) % 2) - 1));
  const mVal = vOut - cVal;

  let rr = 0, gg = 0, bb = 0;
  if (hOut < 60) { rr = cVal; gg = xVal; bb = 0; }
  else if (hOut < 120) { rr = xVal; gg = cVal; bb = 0; }
  else if (hOut < 180) { rr = 0; gg = cVal; bb = xVal; }
  else if (hOut < 240) { rr = 0; gg = xVal; bb = cVal; }
  else if (hOut < 300) { rr = xVal; gg = 0; bb = cVal; }
  else { rr = cVal; gg = 0; bb = xVal; }

  return [
    Math.max(0, Math.min(1, rr + mVal)),
    Math.max(0, Math.min(1, gg + mVal)),
    Math.max(0, Math.min(1, bb + mVal)),
  ];
}

export const HueVectorsMini: React.FC<{
  value: SixColorHueMap;
  onChange: (next: SixColorHueMap) => void;
}> = ({ value, onChange }) => {
  const [selected, setSelected] = useState<SixColorKey>('red');
  const cur = value[selected];
  const lumaVal = cur.lumaPct ?? 0;
  const meta = COLOR_META.find((c) => c.key === selected)!;

  return (
    <div className="hv-wrap">
      <div className="hv-dots">
        {COLOR_META.map((c) => {
          const modified =
            Math.abs(value[c.key].hueDeg) >= 1 ||
            Math.abs(value[c.key].satPct) >= 1 ||
            Math.abs(value[c.key].lumaPct ?? 0) >= 1;
          return (
            <button
              key={c.key}
              className={`hv-dot-btn ${selected === c.key ? 'active' : ''} ${modified ? 'modified' : ''}`}
              onClick={() => setSelected(c.key)}
              title={c.label}
            >
              <span className="hv-swatch" style={{ backgroundColor: c.swatch }} />
            </button>
          );
        })}
      </div>

      <div className="slider-row">
        <div className="slider-head">
          <span>{meta.label} · Matiz (Hue)</span>
          <span className="slider-val">
            {cur.hueDeg >= 0 ? '+' : ''}
            {cur.hueDeg}°
          </span>
        </div>
        <input
          type="range"
          className="range-input"
          min={-30}
          max={30}
          value={cur.hueDeg}
          onChange={(e) =>
            onChange({
              ...value,
              [selected]: { ...cur, hueDeg: Number(e.target.value) },
            })
          }
        />
      </div>

      <div className="slider-row">
        <div className="slider-head">
          <span>{meta.label} · Saturación</span>
          <span className="slider-val">
            {cur.satPct >= 0 ? '+' : ''}
            {cur.satPct}%
          </span>
        </div>
        <input
          type="range"
          className="range-input"
          min={-50}
          max={50}
          value={cur.satPct}
          onChange={(e) =>
            onChange({
              ...value,
              [selected]: { ...cur, satPct: Number(e.target.value) },
            })
          }
        />
      </div>

      <div className="slider-row">
        <div className="slider-head">
          <span>{meta.label} · Profundidad (Lum)</span>
          <span className="slider-val">
            {lumaVal >= 0 ? '+' : ''}
            {lumaVal}%
          </span>
        </div>
        <input
          type="range"
          className="range-input"
          min={-40}
          max={40}
          value={lumaVal}
          onChange={(e) =>
            onChange({
              ...value,
              [selected]: { ...cur, lumaPct: Number(e.target.value) },
            })
          }
        />
      </div>
    </div>
  );
};
