/**
 * INTENZA Color — Perceptual OKLCh Selective Curves Engine (v4.0)
 *
 * DaVinci Resolve-grade secondary curves operating in linear OKLCh:
 *  - Lum vs Sat (5-pt spline): clean filmic shadow/highlight desaturation with zero hue shift
 *  - Sat vs Sat (5-pt spline): perceptual vibrance boost & neon gamut roll-off
 *  - Hue vs Sat / Hue vs Hue / Hue vs Lum (6 periodic OKLCh hue knots: R, Y, G, C, B, M)
 *
 * Compiled directly into the 17³ GPU live LUT and 33³/65³ export LUTs so
 * GPU preview, DaVinci Resolve, Adobe Premiere Pro Lumetri & FFmpeg match 1:1.
 */
import { signedLinearToSrgb, signedSrgbToLinear } from './photoColorScience';

export type Curve5 = [number, number, number, number, number];
export type Curve6 = [number, number, number, number, number, number];

export interface SelectiveCurvesState {
  /** Chroma multiplier [0..2] at luminance [0, 0.25, 0.5, 0.75, 1.0]. Neutral = 1.0 */
  lumVsSat: Curve5;
  /** Chroma multiplier [0..2] at chroma [0, 0.25, 0.5, 0.75, 1.0]. Neutral = 1.0 */
  satVsSat: Curve5;
  /** Chroma multiplier [0..2] at [Red, Yellow, Green, Cyan, Blue, Magenta]. Neutral = 1.0 */
  hueVsSat: Curve6;
  /** Hue rotation degrees [-45..+45] at [Red, Yellow, Green, Cyan, Blue, Magenta]. Neutral = 0 */
  hueVsHue: Curve6;
  /** Lightness shift [-0.5..+0.5] at [Red, Yellow, Green, Cyan, Blue, Magenta]. Neutral = 0 */
  hueVsLum: Curve6;
}

export const DEFAULT_SELECTIVE_CURVES: SelectiveCurvesState = {
  lumVsSat: [1, 1, 1, 1, 1],
  satVsSat: [1, 1, 1, 1, 1],
  hueVsSat: [1, 1, 1, 1, 1, 1],
  hueVsHue: [0, 0, 0, 0, 0, 0],
  hueVsLum: [0, 0, 0, 0, 0, 0],
};

export const SELECTIVE_HUE_LABELS = ['Rojo', 'Amarillo', 'Verde', 'Cian', 'Azul', 'Magenta'] as const;
export const SELECTIVE_HUE_COLORS = ['#ff595e', '#ffca3a', '#4cd964', '#38bdf8', '#4f8bff', '#e879f9'] as const;
// Perceptual OKLCh hue centers (degrees)
const HUE_CENTERS_DEG = [29.2, 109.8, 142.5, 195.0, 264.1, 328.4] as const;
const HUE_WIDTHS_DEG = [48, 46, 50, 52, 52, 48] as const;

export function cloneSelectiveCurves(src?: Partial<SelectiveCurvesState> | null): SelectiveCurvesState {
  const c5 = (arr: number[] | undefined, def: number): Curve5 => [
    Number.isFinite(arr?.[0]) ? arr![0] : def,
    Number.isFinite(arr?.[1]) ? arr![1] : def,
    Number.isFinite(arr?.[2]) ? arr![2] : def,
    Number.isFinite(arr?.[3]) ? arr![3] : def,
    Number.isFinite(arr?.[4]) ? arr![4] : def,
  ];
  const c6 = (arr: number[] | undefined, def: number): Curve6 => [
    Number.isFinite(arr?.[0]) ? arr![0] : def,
    Number.isFinite(arr?.[1]) ? arr![1] : def,
    Number.isFinite(arr?.[2]) ? arr![2] : def,
    Number.isFinite(arr?.[3]) ? arr![3] : def,
    Number.isFinite(arr?.[4]) ? arr![4] : def,
    Number.isFinite(arr?.[5]) ? arr![5] : def,
  ];
  return {
    lumVsSat: c5(src?.lumVsSat, 1),
    satVsSat: c5(src?.satVsSat, 1),
    hueVsSat: c6(src?.hueVsSat, 1),
    hueVsHue: c6(src?.hueVsHue, 0),
    hueVsLum: c6(src?.hueVsLum, 0),
  };
}

export function isSelectiveCurvesIdentity(st?: SelectiveCurvesState | null): boolean {
  if (!st) return true;
  for (let i = 0; i < 5; i++) {
    if (Math.abs((st.lumVsSat?.[i] ?? 1) - 1) > 0.005) return false;
    if (Math.abs((st.satVsSat?.[i] ?? 1) - 1) > 0.005) return false;
  }
  for (let i = 0; i < 6; i++) {
    if (Math.abs((st.hueVsSat?.[i] ?? 1) - 1) > 0.005) return false;
    if (Math.abs(st.hueVsHue?.[i] ?? 0) > 0.15) return false;
    if (Math.abs(st.hueVsLum?.[i] ?? 0) > 0.004) return false;
  }
  return true;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Monotone Fritsch-Carlson cubic Hermite evaluator for 5 uniform knots on [0..1] */
export function buildSpline5Evaluator(ys: Curve5, lo = 0, hi = 2): (x: number) => number {
  const d = [
    (ys[1] - ys[0]) * 4,
    (ys[2] - ys[1]) * 4,
    (ys[3] - ys[2]) * 4,
    (ys[4] - ys[3]) * 4,
  ];
  const m = [d[0], 0, 0, 0, d[3]];
  for (let i = 1; i < 4; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) * 0.5;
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
  return (xRaw: number): number => {
    const x = clamp(xRaw, 0, 1);
    const idx = x >= 1 ? 3 : Math.floor(x * 4);
    const t = (x - idx * 0.25) * 4;
    const t2 = t * t;
    const t3 = t2 * t;
    const v =
      (2 * t3 - 3 * t2 + 1) * ys[idx] +
      (t3 - 2 * t2 + t) * 0.25 * m[idx] +
      (-2 * t3 + 3 * t2) * ys[idx + 1] +
      (t3 - t2) * 0.25 * m[idx + 1];
    return clamp(v, lo, hi);
  };
}

export interface CompiledSelectiveCurves {
  active: boolean;
  evalLumVsSat: ((l: number) => number) | null;
  evalSatVsSat: ((s: number) => number) | null;
  hasHueCurves: boolean;
  hueVsSat: Curve6;
  hueVsHue: Curve6;
  hueVsLum: Curve6;
}

export function compileSelectiveCurves(st?: SelectiveCurvesState | null): CompiledSelectiveCurves {
  if (!st || isSelectiveCurvesIdentity(st)) {
    return {
      active: false,
      evalLumVsSat: null,
      evalSatVsSat: null,
      hasHueCurves: false,
      hueVsSat: [1, 1, 1, 1, 1, 1],
      hueVsHue: [0, 0, 0, 0, 0, 0],
      hueVsLum: [0, 0, 0, 0, 0, 0],
    };
  }
  const hasLum = st.lumVsSat.some((v) => Math.abs(v - 1) > 0.005);
  const hasSat = st.satVsSat.some((v) => Math.abs(v - 1) > 0.005);
  const hasHue =
    st.hueVsSat.some((v) => Math.abs(v - 1) > 0.005) ||
    st.hueVsHue.some((v) => Math.abs(v) > 0.15) ||
    st.hueVsLum.some((v) => Math.abs(v) > 0.004);
  return {
    active: hasLum || hasSat || hasHue,
    evalLumVsSat: hasLum ? buildSpline5Evaluator(st.lumVsSat, 0, 2) : null,
    evalSatVsSat: hasSat ? buildSpline5Evaluator(st.satVsSat, 0, 2) : null,
    hasHueCurves: hasHue,
    hueVsSat: [...st.hueVsSat] as Curve6,
    hueVsHue: [...st.hueVsHue] as Curve6,
    hueVsLum: [...st.hueVsLum] as Curve6,
  };
}

function safeCbrt(v: number): number {
  return v >= 0 ? Math.cbrt(v) : -Math.cbrt(-v);
}

/** Zero-allocation OKLCh Selective Curves pixel evaluator on display Rec.709/sRGB [0..1] */
export function applySelectiveCurvesInto(
  rIn: number,
  gIn: number,
  bIn: number,
  compiled: CompiledSelectiveCurves,
  out: Float64Array
): void {
  if (!compiled.active) {
    out[0] = rIn;
    out[1] = gIn;
    out[2] = bIn;
    return;
  }

  const rl = signedSrgbToLinear(rIn);
  const gl = signedSrgbToLinear(gIn);
  const bl = signedSrgbToLinear(bIn);

  const l = 0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl;
  const m = 0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl;
  const s = 0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl;
  const l_ = safeCbrt(l);
  const m_ = safeCbrt(m);
  const s_ = safeCbrt(s);

  const L0 = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a0 = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const b0 = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

  const C0 = Math.sqrt(a0 * a0 + b0 * b0);
  if (C0 < 1e-5) {
    out[0] = rIn;
    out[1] = gIn;
    out[2] = bIn;
    return;
  }

  let chromaMul = 1;
  if (compiled.evalLumVsSat) {
    chromaMul *= compiled.evalLumVsSat(clamp(L0, 0, 1));
  }
  if (compiled.evalSatVsSat) {
    // OKLCh peak sRGB chroma is ~0.28..0.32 -> normalize cleanly to [0..1]
    chromaMul *= compiled.evalSatVsSat(clamp(C0 / 0.28, 0, 1));
  }

  let dH = 0;
  let dL = 0;
  if (compiled.hasHueCurves) {
    let hDeg = Math.atan2(b0, a0) * 57.29577951308232;
    if (hDeg < 0) hDeg += 360;
    let hueSatDelta = 0;
    for (let i = 0; i < 6; i++) {
      let diff = Math.abs(hDeg - HUE_CENTERS_DEG[i]);
      if (diff > 180) diff = 360 - diff;
      const width = HUE_WIDTHS_DEG[i];
      if (diff >= width) continue;
      const w = smoothstep(width, 0, diff);
      hueSatDelta += (compiled.hueVsSat[i] - 1) * w;
      dH += compiled.hueVsHue[i] * w;
      dL += compiled.hueVsLum[i] * w;
    }
    const satGate = smoothstep(0.004, 0.032, C0);
    chromaMul *= Math.max(0, 1 + hueSatDelta * satGate);
    dH *= satGate;
    dL *= satGate;
  }

  const C1 = Math.max(0, C0 * chromaMul);
  const L1 = clamp(L0 + dL * 0.24 * (1 - Math.abs(2 * L0 - 1) * 0.45), 0, 1);

  let a1: number;
  let b1: number;
  if (Math.abs(dH) > 1e-4) {
    const hRad = Math.atan2(b0, a0) + dH * 0.017453292519943295;
    a1 = C1 * Math.cos(hRad);
    b1 = C1 * Math.sin(hRad);
  } else {
    const scale = C1 / C0;
    a1 = a0 * scale;
    b1 = b0 * scale;
  }

  const ol_ = L1 + 0.3963377774 * a1 + 0.2158037573 * b1;
  const om_ = L1 - 0.1055613458 * a1 - 0.0638541728 * b1;
  const os_ = L1 - 0.0894841775 * a1 - 1.2914855480 * b1;
  const ol = ol_ * ol_ * ol_;
  const om = om_ * om_ * om_;
  const os = os_ * os_ * os_;
  const ro = +4.0767416621 * ol - 3.3077115913 * om + 0.2309699292 * os;
  const go = -1.2684380046 * ol + 2.6097574011 * om - 0.3413193965 * os;
  const bo = -0.0041960863 * ol - 0.7034186147 * om + 1.7076147010 * os;

  out[0] = clamp(signedLinearToSrgb(ro), 0, 1);
  out[1] = clamp(signedLinearToSrgb(go), 0, 1);
  out[2] = clamp(signedLinearToSrgb(bo), 0, 1);
}

export const SELECTIVE_CURVE_PRESETS: Array<{
  id: string;
  label: string;
  hint: string;
  curves: SelectiveCurvesState;
}> = [
  {
    id: 'film-toe-rolloff',
    label: 'Cine Roll-off',
    hint: 'Desatura negros profundos y altas luces puras (estilo película 35mm)',
    curves: {
      ...DEFAULT_SELECTIVE_CURVES,
      lumVsSat: [0.22, 0.86, 1.05, 0.96, 0.55],
    },
  },
  {
    id: 'filmic-vibrance',
    label: 'Vibrance Fílmica',
    hint: 'Impulsa tonos sutiles y controla neones sin saturar de más',
    curves: {
      ...DEFAULT_SELECTIVE_CURVES,
      satVsSat: [1.0, 1.24, 1.12, 0.95, 0.82],
    },
  },
  {
    id: 'teal-orange-clean',
    label: 'Teal & Orange',
    hint: 'Separa sombras frías cian y tonos cálidos preservando pieles',
    curves: {
      lumVsSat: [0.45, 0.94, 1.06, 0.98, 0.72],
      satVsSat: [1, 1, 1, 1, 1],
      hueVsSat: [1.14, 1.06, 0.84, 1.18, 1.12, 0.92],
      hueVsHue: [4, -5, -10, -8, -12, 4],
      hueVsLum: [0.04, 0.03, -0.08, -0.05, -0.1, 0],
    },
  },
];
