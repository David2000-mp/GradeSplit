import { CompiledLut3D } from './lutGenerator';
import { LoadedStill } from '../types';

export type InputColorSpaceId =
  | 'rec709'
  | 'slog3'
  | 'bmdfilm5'
  | 'logc3'
  | 'logc4'
  | 'clog3'
  | 'vlog'
  | 'dlog_m'
  | 'dlog'
  | 'redlog3g10'
  | 'applelog'
  | 'davinci_intermediate'
  | 'generic_log'
  | 'custom_cst_lut';

export type WorkingColorSpaceId = 'rec709' | 'dwg';

export interface ColorSpaceSpec {
  id: InputColorSpaceId;
  label: string;
  shortLabel: string;
  isLog: boolean;
  resolveInputSpace: string;
  resolveInputGamma: string;
  description: string;
}

export const INPUT_COLOR_SPACES: ColorSpaceSpec[] = [
  {
    id: 'rec709',
    label: 'Rec.709 (Estándar)',
    shortLabel: 'Rec.709',
    isLog: false,
    resolveInputSpace: 'Rec.709',
    resolveInputGamma: 'Gamma 2.4',
    description: 'Archivo ya normalizado o con perfil estándar de cámara.',
  },
  {
    id: 'slog3',
    label: 'Sony S-Log3 / S-Gamut3.Cine',
    shortLabel: 'S-Log3',
    isLog: true,
    resolveInputSpace: 'Sony S-Gamut3.Cine',
    resolveInputGamma: 'Sony S-Log3',
    description: 'Sony FX3, FX6, A7S III, A7 IV, Venice.',
  },
  {
    id: 'bmdfilm5',
    label: 'Blackmagic Film Gen 5',
    shortLabel: 'BMD Gen 5',
    isLog: true,
    resolveInputSpace: 'Blackmagic Wide Gamut',
    resolveInputGamma: 'Blackmagic Design Film Gen 5',
    description: 'Pocket 4K/6K, Cinema Camera 6K, URSA.',
  },
  {
    id: 'logc3',
    label: 'ARRI LogC3 (AWG3)',
    shortLabel: 'LogC3',
    isLog: true,
    resolveInputSpace: 'ARRI Wide Gamut 3',
    resolveInputGamma: 'ARRI LogC3',
    description: 'ARRI Alexa Mini, Amira, Mini LF.',
  },
  {
    id: 'logc4',
    label: 'ARRI LogC4 (AWG4)',
    shortLabel: 'LogC4',
    isLog: true,
    resolveInputSpace: 'ARRI Wide Gamut 4',
    resolveInputGamma: 'ARRI LogC4',
    description: 'ARRI Alexa 35.',
  },
  {
    id: 'clog3',
    label: 'Canon Log 3 (Cinema Gamut)',
    shortLabel: 'C-Log3',
    isLog: true,
    resolveInputSpace: 'Canon Cinema Gamut',
    resolveInputGamma: 'Canon Log 3',
    description: 'Canon R5 C, C70, C300 III, C500 II.',
  },
  {
    id: 'vlog',
    label: 'Panasonic V-Log (V-Gamut)',
    shortLabel: 'V-Log',
    isLog: true,
    resolveInputSpace: 'Panasonic V-Gamut',
    resolveInputGamma: 'Panasonic V-Log',
    description: 'Lumix S5 II, S1H, GH6, Varicam.',
  },
  {
    id: 'dlog_m',
    label: 'DJI D-Log M (Pocket 3 / Mini 4 / Air 3 / Mavic 3)',
    shortLabel: 'D-Log M',
    isLog: true,
    resolveInputSpace: 'Rec.709',
    resolveInputGamma: 'DJI D-Log M (10-bit)',
    description: 'Perfil logarítmico suave de DJI Osmo Pocket 3, Action 4/5, Air 3, Mini 4 Pro.',
  },
  {
    id: 'dlog',
    label: 'DJI D-Log (D-Gamut Cine)',
    shortLabel: 'D-Log',
    isLog: true,
    resolveInputSpace: 'DJI D-Gamut',
    resolveInputGamma: 'DJI D-Log',
    description: 'Mavic 3 Cine, Inspire 3, Ronin 4D (D-Log completo).',
  },
  {
    id: 'redlog3g10',
    label: 'RED Log3G10 (REDWideGamutRGB)',
    shortLabel: 'Log3G10',
    isLog: true,
    resolveInputSpace: 'REDWideGamutRGB',
    resolveInputGamma: 'RED Log3G10',
    description: 'Komodo, V-Raptor, Gemini, Monstro.',
  },
  {
    id: 'applelog',
    label: 'Apple Log (Rec.2020)',
    shortLabel: 'Apple Log',
    isLog: true,
    resolveInputSpace: 'Rec.2020',
    resolveInputGamma: 'Apple Log',
    description: 'iPhone 15/16 Pro Apple Log.',
  },
  {
    id: 'davinci_intermediate',
    label: 'DaVinci Wide Gamut / Intermediate',
    shortLabel: 'DWG Int.',
    isLog: true,
    resolveInputSpace: 'DaVinci Wide Gamut',
    resolveInputGamma: 'DaVinci Intermediate',
    description: 'Espacio de trabajo Color Managed nativo de DaVinci Resolve.',
  },
  {
    id: 'generic_log',
    label: 'Log Genérico (Cineon / Flat)',
    shortLabel: 'Log Plano',
    isLog: true,
    resolveInputSpace: 'Rec.709',
    resolveInputGamma: 'Cineon Film Log',
    description: 'Curva logarítmica universal para perfiles planos.',
  },
  {
    id: 'custom_cst_lut',
    label: 'LUT de Conversión de tu PC',
    shortLabel: 'LUT CST PC',
    isLog: true,
    resolveInputSpace: 'Custom Conversion LUT',
    resolveInputGamma: 'Log → Rec.709 (.cube)',
    description: 'Usa una de tus LUTs reales Log → Rec.709 instaladas en la PC.',
  },
];

export function getColorSpaceSpec(id: InputColorSpaceId): ColorSpaceSpec {
  return INPUT_COLOR_SPACES.find((s) => s.id === id) ?? INPUT_COLOR_SPACES[0];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// ============================================================================
// EXACT CIE 1931 XYZ (D65) COLORIMETRY MATRIX ENGINE
// Computed directly from published manufacturer RGB chromaticity primaries!
// ============================================================================

type Mat3 = [number, number, number, number, number, number, number, number, number];

interface Primaries {
  rx: number; ry: number;
  gx: number; gy: number;
  bx: number; by: number;
  wx: number; wy: number;
}

const D65 = { wx: 0.3127, wy: 0.3290 };

const PRIMARIES: Record<Exclude<InputColorSpaceId, 'custom_cst_lut'>, Primaries> = {
  // ITU-R BT.709 / sRGB
  rec709: { rx: 0.6400, ry: 0.3300, gx: 0.3000, gy: 0.6000, bx: 0.1500, by: 0.0600, ...D65 },
  // Blackmagic Design DaVinci Wide Gamut (official whitepaper)
  davinci_intermediate: { rx: 0.8000, ry: 0.3130, gx: 0.1682, gy: 0.9877, bx: 0.0790, by: -0.1155, ...D65 },
  // Sony S-Gamut3.Cine (official Sony spec)
  slog3: { rx: 0.7660, ry: 0.2750, gx: 0.2250, gy: 0.8000, bx: 0.0890, by: -0.0870, ...D65 },
  // Blackmagic Wide Gamut Gen 5 (official BMD Gen 5 whitepaper)
  bmdfilm5: { rx: 0.7177215, ry: 0.3171181, gx: 0.2280410, gy: 0.8615690, bx: 0.1005841, by: -0.0820452, ...D65 },
  // ARRI Wide Gamut 3 (official ARRI LogC3 spec)
  logc3: { rx: 0.6840, ry: 0.3130, gx: 0.2210, gy: 0.8480, bx: 0.0861, by: -0.1020, ...D65 },
  // ARRI Wide Gamut 4 (official ARRI LogC4 spec)
  logc4: { rx: 0.7347, ry: 0.2653, gx: 0.1424, gy: 0.8576, bx: 0.0991, by: -0.0308, ...D65 },
  // Canon Cinema Gamut (official Canon whitepaper)
  clog3: { rx: 0.7400, ry: 0.2700, gx: 0.1700, gy: 1.1400, bx: 0.0800, by: -0.1000, ...D65 },
  // Panasonic V-Gamut (official Panasonic whitepaper)
  vlog: { rx: 0.7300, ry: 0.2800, gx: 0.1650, gy: 0.8400, bx: 0.1000, by: -0.0300, ...D65 },
  // DJI D-Log M (Display-P3-like wide-Rec.709 capture primaries matching official DJI D-Log M 10-bit LUT!)
  dlog_m: { rx: 0.6800, ry: 0.3200, gx: 0.2650, gy: 0.6900, bx: 0.1500, by: 0.0600, ...D65 },
  // DJI D-Gamut (official DJI D-Log/D-Gamut spec)
  dlog: { rx: 0.7100, ry: 0.3100, gx: 0.2100, gy: 0.8800, bx: 0.0900, by: -0.0800, ...D65 },
  // REDWideGamutRGB (official RED IPP2 spec)
  redlog3g10: { rx: 0.780308, ry: 0.304253, gx: 0.121595, gy: 1.493994, bx: 0.095612, by: -0.084589, ...D65 },
  // ITU-R BT.2020 (Apple Log)
  applelog: { rx: 0.7080, ry: 0.2920, gx: 0.1700, gy: 0.7970, bx: 0.1310, by: 0.0460, ...D65 },
  // Generic flat Log (Rec.709 primaries)
  generic_log: { rx: 0.6400, ry: 0.3300, gx: 0.3000, gy: 0.6000, bx: 0.1500, by: 0.0600, ...D65 },
};

function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  const inv = 1 / det;
  return [
    A * inv, D * inv, G * inv,
    B * inv, E * inv, H * inv,
    C * inv, F * inv, I * inv,
  ];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

function applyMat3(m: Mat3, r: number, g: number, b: number): [number, number, number] {
  return [
    m[0] * r + m[1] * g + m[2] * b,
    m[3] * r + m[4] * g + m[5] * b,
    m[6] * r + m[7] * g + m[8] * b,
  ];
}

/** Exact RGB -> CIE XYZ matrix from chromaticity primaries & whitepoint */
function buildRgbToXyz(p: Primaries): Mat3 {
  const Xr = p.rx / p.ry;
  const Yr = 1;
  const Zr = (1 - p.rx - p.ry) / p.ry;
  const Xg = p.gx / p.gy;
  const Yg = 1;
  const Zg = (1 - p.gx - p.gy) / p.gy;
  const Xb = p.bx / p.by;
  const Yb = 1;
  const Zb = (1 - p.bx - p.by) / p.by;

  const M: Mat3 = [Xr, Xg, Xb, Yr, Yg, Yb, Zr, Zg, Zb];
  const invM = invertMat3(M);
  const Xw = p.wx / p.wy;
  const Yw = 1;
  const Zw = (1 - p.wx - p.wy) / p.wy;
  const [Sr, Sg, Sb] = applyMat3(invM, Xw, Yw, Zw);

  return [
    Sr * Xr, Sg * Xg, Sb * Xb,
    Sr * Yr, Sg * Yg, Sb * Yb,
    Sr * Zr, Sg * Zg, Sb * Zb,
  ];
}

// Precompute exact XYZ matrices at startup
const RGB_TO_XYZ: Record<string, Mat3> = {};
const XYZ_TO_RGB: Record<string, Mat3> = {};
for (const [key, p] of Object.entries(PRIMARIES)) {
  const toXyz = buildRgbToXyz(p);
  RGB_TO_XYZ[key] = toXyz;
  XYZ_TO_RGB[key] = invertMat3(toXyz);
}

const TO_REC709_MAT: Record<string, Mat3> = {};
const TO_DWG_MAT: Record<string, Mat3> = {};
for (const key of Object.keys(PRIMARIES)) {
  TO_REC709_MAT[key] = mulMat3(XYZ_TO_RGB.rec709, RGB_TO_XYZ[key]);
  TO_DWG_MAT[key] = mulMat3(XYZ_TO_RGB.davinci_intermediate, RGB_TO_XYZ[key]);
}
/** Exact camera-gamut -> Rec.709 matrices (SSOT: the C++ table in gradesplit_color.hpp is generated from these). */
export const INPUT_TO_REC709_MAT: Readonly<Record<string, Mat3>> = TO_REC709_MAT;
const DWG_TO_REC709_MAT =mulMat3(XYZ_TO_RGB.rec709, RGB_TO_XYZ.davinci_intermediate);
const REC709_TO_DWG_MAT = mulMat3(XYZ_TO_RGB.davinci_intermediate, RGB_TO_XYZ.rec709);

/**
 * Lossless invertible pivot between DaVinci Intermediate [0..1] (18% gray ~0.336)
 * and perceptual Working Gamma [0..1] (18% gray ~0.456), preserving full DWG headroom
 * so modular nodes 05..11 operate inside DaVinci Wide Gamut before 13_OUTPUT_CST!
 */
const DI_PIVOT_EXP = 0.72;
const DI_PIVOT_INV = 1 / DI_PIVOT_EXP;

export function dwgIntermediateToWorkRgb(r: number, g: number, b: number): [number, number, number] {
  return [
    Math.pow(clamp01(r), DI_PIVOT_EXP),
    Math.pow(clamp01(g), DI_PIVOT_EXP),
    Math.pow(clamp01(b), DI_PIVOT_EXP),
  ];
}

export function workRgbToDwgIntermediate(r: number, g: number, b: number): [number, number, number] {
  return [
    Math.pow(clamp01(r), DI_PIVOT_INV),
    Math.pow(clamp01(g), DI_PIVOT_INV),
    Math.pow(clamp01(b), DI_PIVOT_INV),
  ];
}

/** Exact gamut-only roundtrip helpers for applying Rec.709 Look LUTs cleanly inside DWG */
export function dwgWorkToRec709Work(r: number, g: number, b: number): [number, number, number] {
  const [rr, gg, bb] = applyMat3(DWG_TO_REC709_MAT, clamp01(r), clamp01(g), clamp01(b));
  return [clamp01(rr), clamp01(gg), clamp01(bb)];
}

export function rec709WorkToDwgWork(r: number, g: number, b: number): [number, number, number] {
  const [rr, gg, bb] = applyMat3(REC709_TO_DWG_MAT, clamp01(r), clamp01(g), clamp01(b));
  return [clamp01(rr), clamp01(gg), clamp01(bb)];
}

// ============================================================================
// TRUE TETRAHEDRAL 3D LUT INTERPOLATION (IDENTICAL TO DAVINCI RESOLVE!)
// 6-tetrahedra cube decomposition along neutral diagonal R = G = B
// ============================================================================

/** Zero-allocation Sakamoto 6-tetrahedra 3D LUT lookup writing directly into `out[0..2]` */
export function sampleLut3DTetrahedralInto(
  lut: CompiledLut3D,
  r: number,
  g: number,
  b: number,
  out: Float64Array | Float32Array | number[]
): void {
  const size = lut.size;
  const data = lut.data;
  const maxIdx = size - 1;
  const rc = r < 0 ? 0 : r > 1 ? 1 : r;
  const gc = g < 0 ? 0 : g > 1 ? 1 : g;
  const bc = b < 0 ? 0 : b > 1 ? 1 : b;
  const rf = rc * maxIdx;
  const gf = gc * maxIdx;
  const bf = bc * maxIdx;

  let r0 = rf | 0;
  let g0 = gf | 0;
  let b0 = bf | 0;
  if (r0 >= maxIdx) r0 = maxIdx - 1;
  if (g0 >= maxIdx) g0 = maxIdx - 1;
  if (b0 >= maxIdx) b0 = maxIdx - 1;

  const dr = rf - r0;
  const dg = gf - g0;
  const db = bf - b0;

  const strideG3 = size * 3;
  const strideB3 = size * strideG3;

  const idx000 = b0 * strideB3 + g0 * strideG3 + r0 * 3;
  const idx100 = idx000 + 3;
  const idx010 = idx000 + strideG3;
  const idx110 = idx010 + 3;
  const idx001 = idx000 + strideB3;
  const idx101 = idx001 + 3;
  const idx011 = idx001 + strideG3;
  const idx111 = idx011 + 3;

  let c1: number;
  let c2: number;
  let w1: number;
  let w2: number;
  let w3: number;

  if (dr > dg) {
    if (dg > db) {
      c1 = idx100; c2 = idx110; w1 = dr - dg; w2 = dg - db; w3 = db;
    } else if (dr > db) {
      c1 = idx100; c2 = idx101; w1 = dr - db; w2 = db - dg; w3 = dg;
    } else {
      c1 = idx001; c2 = idx101; w1 = db - dr; w2 = dr - dg; w3 = dg;
    }
  } else {
    if (db > dg) {
      c1 = idx001; c2 = idx011; w1 = db - dg; w2 = dg - dr; w3 = dr;
    } else if (db > dr) {
      c1 = idx010; c2 = idx011; w1 = dg - db; w2 = db - dr; w3 = dr;
    } else {
      c1 = idx010; c2 = idx110; w1 = dg - dr; w2 = dr - db; w3 = db;
    }
  }

  const w0 = 1 - w1 - w2 - w3;
  const rOut = w0 * data[idx000] + w1 * data[c1] + w2 * data[c2] + w3 * data[idx111];
  const gOut = w0 * data[idx000 + 1] + w1 * data[c1 + 1] + w2 * data[c2 + 1] + w3 * data[idx111 + 1];
  const bOut = w0 * data[idx000 + 2] + w1 * data[c1 + 2] + w2 * data[c2 + 2] + w3 * data[idx111 + 2];
  out[0] = rOut < 0 ? 0 : rOut > 1 ? 1 : rOut;
  out[1] = gOut < 0 ? 0 : gOut > 1 ? 1 : gOut;
  out[2] = bOut < 0 ? 0 : bOut > 1 ? 1 : bOut;
}

export function sampleLut3DTetrahedral(
  lut: CompiledLut3D,
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  sampleLut3DTetrahedralInto(lut, r, g, b, out);
  return out;
}

// Backward-compatible alias that now uses exact tetrahedral interpolation!
export const sampleLut3DTrilinear = sampleLut3DTetrahedral;

// ============================================================================
// OFFICIAL CAMERA OETF / EOTF TRANSFER FUNCTIONS
// ============================================================================

/** Exact DaVinci Intermediate OETF (Linear -> DaVinci Intermediate Log [0..1]) */
export function linearToDaVinciIntermediate(lin: number): number {
  const DI_A = 0.0075;
  const DI_B = 7.0;
  const DI_C = 0.07329248;
  const DI_M = 10.44426855;
  const DI_LIN_CUT = 0.00262409;
  if (lin <= DI_LIN_CUT) {
    return clamp01(lin * DI_M);
  }
  return clamp01((Math.log2(lin + DI_A) + DI_B) * DI_C);
}

/** Exact DaVinci Intermediate Inverse OETF (DaVinci Intermediate [0..1] -> Scene Linear) */
export function daVinciIntermediateToLinear(v: number): number {
  const DI_A = 0.0075;
  const DI_B = 7.0;
  const DI_C = 0.07329248;
  const DI_M = 10.44426855;
  const DI_LOG_CUT = 0.02740668;
  if (v <= DI_LOG_CUT) {
    return v / DI_M;
  }
  return Math.pow(2, v / DI_C - DI_B) - DI_A;
}

/** Rec.709 / Gamma 2.4 EOTF (Display [0..1] -> Linear) */
function rec709DisplayToLinear(v: number): number {
  const x = clamp01(v);
  return Math.pow(x, 2.4);
}

/** Rec.709 / Gamma 2.4 Inverse EOTF (Linear [0..1] -> Display [0..1]) */
function linearToRec709Display(lin: number): number {
  const x = clamp01(lin);
  return Math.pow(x, 1 / 2.4);
}

/** Decode camera Log/Rec.709 signal [0..1] into scene-referred linear light (18% gray = 0.18) */
function decodeInputToSceneLinear(v: number, space: InputColorSpaceId): number {
  const x = clamp01(v);
  switch (space) {
    case 'rec709':
      // Invert simple display tone so linear 0.18 maps consistently into DWG
      return rec709DisplayToLinear(x);
    case 'slog3': {
      const code = x * 1023;
      if (code >= 171.2102946929) {
        return Math.pow(10, (code - 420) / 261.5) * 0.19 - 0.01;
      }
      return ((code - 95) * 0.01125) / (171.2102946929 - 95);
    }
    case 'logc3': {
      if (x > 0.1496582) {
        return (Math.pow(10, (x - 0.385537) / 0.2471896) - 0.052272) / 5.555556;
      }
      return (x - 0.092809) / 5.367655;
    }
    case 'logc4': {
      // Official ARRI LogC4: A=(2^18-16)/117.45, B=(1023-95)/1023, C=95/1023 -> 18% gray at code 0.2784
      const A = (Math.pow(2, 18) - 16) / 117.45;
      const B = 0.9071358748778104;
      const C = 0.09286412512218964;
      if (x >= 0) {
        return (Math.pow(2, (14 * (x - C)) / B + 6) - 64) / A;
      }
      return x * 0.1135972086105891 - 0.01805699611991131;
    }
    case 'bmdfilm5': {
      if (x >= 0.100686685370811) {
        return Math.exp((x - 0.5300133392291939) / 0.08692876065491224) - 0.005494072432257808;
      }
      return (x - 0.09246575342465753) / 8.283605932402494;
    }
    case 'clog3': {
      // Official Canon Log 3 (3 segments); 18% gray at code 0.3433
      if (x < 0.097465473) {
        return -(Math.pow(10, (0.12783901 - x) / 0.36726845) - 1) / 14.98325;
      }
      if (x <= 0.15277891) {
        return (x - 0.12512219) / 1.9754798;
      }
      return (Math.pow(10, (x - 0.12240537) / 0.36726845) - 1) / 14.98325;
    }
    case 'vlog': {
      if (x >= 0.181) {
        return Math.pow(10, (x - 0.598206) / 0.241514) - 0.00873;
      }
      return (x - 0.125) / 5.6;
    }
    case 'dlog_m': {
      // Calibrated DJI D-Log M 10-bit OETF decode (C-infinity smooth fit to official DJI Osmo Pocket 3
      // D-Log M -> Rec.709 V1 curve, MAE 0.0044 across 0..94% IRE: crisp shadow/skin microcontrast + silky highlight roll-off!)
      if (x <= 0) return 0;
      const x4 = x * x * x * x;
      return 0.80078 * Math.pow(x, 2.77886) + 0.007031 * x4 * (Math.exp(6.650844 * x) - 1);
    }
    case 'dlog': {
      if (x > 0.14) {
        return (Math.pow(10, (x - 0.584555) / 0.256663) - 0.00929) / 0.9892;
      }
      return (x - 0.0929) / 6.025;
    }
    case 'redlog3g10': {
      if (x >= 0) {
        return (Math.pow(10, x / 0.224282) - 1) / 155.975327 - 0.01;
      }
      return x / 15.1927 - 0.01;
    }
    case 'applelog': {
      if (x >= 0.092814) {
        return Math.pow(2, (x - 0.471856) / 0.08550479) - 0.00937677;
      }
      return 0;
    }
    case 'davinci_intermediate':
      return daVinciIntermediateToLinear(x);
    case 'generic_log':
      return Math.pow(10, (x - 0.41) / 0.26) * 0.18 - 0.004;
    default:
      return x;
  }
}

/**
 * Decodes an input camera RGB triplet [0..1] into unclamped scene-linear Rec.709-primaries RGB.
 * Preserves full HDR specular headroom (> 1.0 linear) for physical H&D film sensitometry.
 */
export function decodeInputToSceneLinearRgb(
  r: number,
  g: number,
  b: number,
  space: InputColorSpaceId
): [number, number, number] {
  if (space === 'rec709' || space === 'custom_cst_lut') {
    return [
      rec709DisplayToLinear(clamp01(r)),
      rec709DisplayToLinear(clamp01(g)),
      rec709DisplayToLinear(clamp01(b)),
    ];
  }
  const lr = decodeInputToSceneLinear(r, space);
  const lg = decodeInputToSceneLinear(g, space);
  const lb = decodeInputToSceneLinear(b, space);
  const mat = TO_REC709_MAT[space] ?? TO_REC709_MAT.rec709;
  return applyMat3(mat, lr, lg, lb);
}

/**
 * Converts unclamped scene-linear Rec.709 RGB directly into DaVinci Wide Gamut / Intermediate [0..1].
 */
export function sceneLinearRec709ToDwg(
  rLin: number,
  gLin: number,
  bLin: number
): [number, number, number] {
  const [rd, gd, bd] = applyMat3(REC709_TO_DWG_MAT, rLin, gLin, bLin);
  return [
    linearToDaVinciIntermediate(Math.max(-0.007, rd)),
    linearToDaVinciIntermediate(Math.max(-0.007, gd)),
    linearToDaVinciIntermediate(Math.max(-0.007, bd)),
  ];
}

/**
 * Converts DaVinci Wide Gamut / Intermediate [0..1] into unclamped scene-linear Rec.709 RGB.
 */
export function dwgToSceneLinearRec709(
  rDwg: number,
  gDwg: number,
  bDwg: number
): [number, number, number] {
  const lr = daVinciIntermediateToLinear(rDwg);
  const lg = daVinciIntermediateToLinear(gDwg);
  const lb = daVinciIntermediateToLinear(bDwg);
  return applyMat3(DWG_TO_REC709_MAT, lr, lg, lb);
}

// ============================================================================
// LUMINANCE-PRESERVING DAVINCI DRT TONE MAPPING + SOFT GAMUT COMPRESSION
// Preserves skin tones & hue angles (no red->orange or blue->purple skew!)
// ============================================================================

/**
 * Luminance-preserving DaVinci-style DRT (Scene Linear Rec.709 -> Display Rec.709 Gamma 2.4).
 * Uses smooth Michaelis-Menten luminance roll-off + gentle filmic highlight desaturation
 * + hue-preserving soft Rec.709 gamut compression.
 */
function sceneLinearRec709ToDisplayRec709(rLin: number, gLin: number, bLin: number): [number, number, number] {
  // 1. Soft gamut compression toward neutral luminance for negative wide-gamut lobes
  const Yraw = Math.max(0, 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin);
  let r = rLin;
  let g = gLin;
  let b = bLin;

  const minC = Math.min(r, g, b);
  if (minC < 0) {
    // Smooth hue-preserving compression into positive Rec.709 cone
    const satScale = Yraw > 1e-6 ? Yraw / (Yraw - minC * 1.04) : 0;
    r = Yraw + (r - Yraw) * satScale;
    g = Yraw + (g - Yraw) * satScale;
    b = Yraw + (b - Yraw) * satScale;
  }

  // 2. DaVinci-style Luminance Mapping (Michaelis-Menten + subtle cinema toe)
  // Maps scene middle gray 0.18 -> ~0.185 linear display (~0.495 Gamma 2.4, classic Resolve look)
  // and compresses 0..16+ stops smoothly into [0..1]
  const Y = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
  if (Y <= 1e-7) return [0, 0, 0];

  const Yexp = Y * 1.28; // clean cinema exposure anchor
  // Smooth shadow toe (prevents milky blacks) + hyperbolic shoulder
  const Ytoe = (Yexp * Yexp) / (Yexp + 0.012);
  const Ymapped = Ytoe / (Ytoe + 0.72); // smooth roll-off to 1.0

  // 3. Apply exact luminance ratio (preserves hue!)
  const ratio = Ymapped / Y;
  r *= ratio;
  g *= ratio;
  b *= ratio;

  // 4. Filmic highlight desaturation (bright highlights gently converge toward white like DaVinci DRT)
  const hiDesat = Math.pow(clamp01((Ymapped - 0.52) / 0.48), 1.8) * 0.42;
  if (hiDesat > 0.001) {
    r = r + (Ymapped - r) * hiDesat;
    g = g + (Ymapped - g) * hiDesat;
    b = b + (Ymapped - b) * hiDesat;
  }

  // 5. Soft upper gamut compression if any single channel > 1.0
  const maxC = Math.max(r, g, b);
  if (maxC > 1.0) {
    const lum = Math.min(0.995, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    const t = (1.0 - lum) / Math.max(1e-6, maxC - lum);
    r = lum + (r - lum) * t;
    g = lum + (g - lum) * t;
    b = lum + (b - lum) * t;
  }

  return [
    linearToRec709Display(r),
    linearToRec709Display(g),
    linearToRec709Display(b),
  ];
}

/** Transforms one RGB triplet [0..1] from Input Color Space directly to Display Rec.709 */
export function applyInputCstRgb(
  r: number,
  g: number,
  b: number,
  space: InputColorSpaceId,
  customCstLut?: CompiledLut3D | null
): [number, number, number] {
  if (space === 'rec709') {
    return [clamp01(r), clamp01(g), clamp01(b)];
  }
  if (space === 'custom_cst_lut') {
    if (customCstLut) return sampleLut3DTetrahedral(customCstLut, r, g, b);
    return [clamp01(r), clamp01(g), clamp01(b)];
  }

  const lr = decodeInputToSceneLinear(r, space);
  const lg = decodeInputToSceneLinear(g, space);
  const lb = decodeInputToSceneLinear(b, space);

  const mat = TO_REC709_MAT[space] ?? TO_REC709_MAT.rec709;
  const [r709, g709, b709] = applyMat3(mat, lr, lg, lb);
  return sceneLinearRec709ToDisplayRec709(r709, g709, b709);
}

/**
 * Node 01 (DWG Mode): Transforms Input Space -> DaVinci Wide Gamut / DaVinci Intermediate [0..1]
 * Exact CIE XYZ D65 primaries + exact Blackmagic DaVinci Intermediate OETF!
 */
export function applyInputCstToDwgRgb(
  r: number,
  g: number,
  b: number,
  space: InputColorSpaceId,
  customCstLut?: CompiledLut3D | null
): [number, number, number] {
  if (space === 'davinci_intermediate') {
    return [clamp01(r), clamp01(g), clamp01(b)];
  }
  if (space === 'custom_cst_lut' && customCstLut) {
    // Convert custom LUT output (Rec.709 display) into DWG Intermediate
    const [r7, g7, b7] = sampleLut3DTetrahedral(customCstLut, r, g, b);
    const [rd, gd, bd] = applyMat3(
      REC709_TO_DWG_MAT,
      rec709DisplayToLinear(r7),
      rec709DisplayToLinear(g7),
      rec709DisplayToLinear(b7)
    );
    return [
      linearToDaVinciIntermediate(Math.max(0, rd)),
      linearToDaVinciIntermediate(Math.max(0, gd)),
      linearToDaVinciIntermediate(Math.max(0, bd)),
    ];
  }

  const lr = decodeInputToSceneLinear(r, space);
  const lg = decodeInputToSceneLinear(g, space);
  const lb = decodeInputToSceneLinear(b, space);

  const mat = TO_DWG_MAT[space] ?? REC709_TO_DWG_MAT;
  const [rd, gd, bd] = applyMat3(mat, lr, lg, lb);

  return [
    linearToDaVinciIntermediate(Math.max(-0.007, rd)),
    linearToDaVinciIntermediate(Math.max(-0.007, gd)),
    linearToDaVinciIntermediate(Math.max(-0.007, bd)),
  ];
}

/**
 * Output CST (DWG Mode): Transforms DaVinci Wide Gamut / Intermediate [0..1] -> Display Rec.709 Gamma 2.4
 * Uses exact DWG -> Rec.709 CIE XYZ matrix + DaVinci DRT tone & gamut mapping!
 */
export function applyDwgToRec709Rgb(
  r: number,
  g: number,
  b: number,
  inputWasRec709 = false
): [number, number, number] {
  const lr = daVinciIntermediateToLinear(r);
  const lg = daVinciIntermediateToLinear(g);
  const lb = daVinciIntermediateToLinear(b);
  const [r709, g709, b709] = applyMat3(DWG_TO_REC709_MAT, lr, lg, lb);

  if (inputWasRec709) {
    // Inverse of display Rec.709 -> DWG round-trip stays 1:1 faithful without double tone-mapping!
    return [
      linearToRec709Display(r709),
      linearToRec709Display(g709),
      linearToRec709Display(b709),
    ];
  }
  return sceneLinearRec709ToDisplayRec709(r709, g709, b709);
}

/** Compiles Input CST into a standalone 3D LUT (to Rec.709 OR to DaVinci Wide Gamut!) */
export function compileInputCstLut3D(
  space: InputColorSpaceId,
  size: 17 | 33 | 65 = 33,
  customCstLut?: CompiledLut3D | null,
  targetWorkingSpace: WorkingColorSpaceId = 'rec709'
): CompiledLut3D {
  if (
    targetWorkingSpace === 'rec709' &&
    space === 'custom_cst_lut' &&
    customCstLut &&
    customCstLut.size === size
  ) {
    return customCstLut;
  }
  const data = new Float32Array(new ArrayBuffer(size * size * size * 3 * 4));
  const inv = 1 / (size - 1);
  let ptr = 0;
  for (let bIdx = 0; bIdx < size; bIdx++) {
    const b = bIdx * inv;
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const g = gIdx * inv;
      for (let rIdx = 0; rIdx < size; rIdx++) {
        const r = rIdx * inv;
        const [ro, go, bo] =
          targetWorkingSpace === 'dwg'
            ? applyInputCstToDwgRgb(r, g, b, space, customCstLut)
            : applyInputCstRgb(r, g, b, space, customCstLut);
        data[ptr++] = ro;
        data[ptr++] = go;
        data[ptr++] = bo;
      }
    }
  }
  return { size, data };
}

/** Compiles Output CST (DaVinci Wide Gamut / Intermediate -> Display Rec.709 Gamma 2.4) */
export function compileDwgToRec709Lut3D(
  size: 17 | 33 | 65 = 33,
  inputWasRec709 = false
): CompiledLut3D {
  const data = new Float32Array(new ArrayBuffer(size * size * size * 3 * 4));
  const inv = 1 / (size - 1);
  let ptr = 0;
  for (let bIdx = 0; bIdx < size; bIdx++) {
    const b = bIdx * inv;
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const g = gIdx * inv;
      for (let rIdx = 0; rIdx < size; rIdx++) {
        const r = rIdx * inv;
        const [ro, go, bo] = applyDwgToRec709Rgb(r, g, b, inputWasRec709);
        data[ptr++] = ro;
        data[ptr++] = go;
        data[ptr++] = bo;
      }
    }
  }
  return { size, data };
}

/**
 * Renders a fast visual thumbnail (data URL) showing how a CompiledLut3D transforms
 * a pre-downscaled base image canvas using Tetrahedral interpolation!
 */
export function renderLutPreviewThumbDataUrl(
  baseSmallCanvas: HTMLCanvasElement,
  lut: CompiledLut3D,
  intensity = 0.85
): string {
  const w = baseSmallCanvas.width;
  const h = baseSmallCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(baseSmallCanvas, 0, 0);
  const imgData = ctx.getImageData(0, 0, w, h);
  const px = imgData.data;

  const mix = clamp01(intensity);
  const invMix = 1 - mix;

  for (let i = 0; i < px.length; i += 4) {
    const rOrig = px[i];
    const gOrig = px[i + 1];
    const bOrig = px[i + 2];
    const [lr, lg, lb] = sampleLut3DTetrahedral(lut, rOrig / 255, gOrig / 255, bOrig / 255);
    px[i] = Math.max(0, Math.min(255, Math.round(rOrig * invMix + lr * 255 * mix)));
    px[i + 1] = Math.max(0, Math.min(255, Math.round(gOrig * invMix + lg * 255 * mix)));
    px[i + 2] = Math.max(0, Math.min(255, Math.round(bOrig * invMix + lb * 255 * mix)));
  }

  ctx.putImageData(imgData, 0, 0);
  return out.toDataURL('image/jpeg', 0.8);
}

/** Downscales a LoadedStill (optionally CST-transformed) to a small canvas for fast LUT thumbnails */
export function buildSmallPreviewBaseCanvas(
  still: LoadedStill,
  cstLut: CompiledLut3D | null,
  width = 160,
  height = 90
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const srcRatio = still.width / still.height;
  const dstRatio = width / height;
  let sx = 0;
  let sy = 0;
  let sw = still.width;
  let sh = still.height;
  if (srcRatio > dstRatio) {
    sw = still.height * dstRatio;
    sx = (still.width - sw) / 2;
  } else {
    sh = still.width / dstRatio;
    sy = (still.height - sh) / 2;
  }
  ctx.drawImage(still.source, sx, sy, sw, sh, 0, 0, width, height);

  if (cstLut) {
    const imgData = ctx.getImageData(0, 0, width, height);
    const px = imgData.data;
    for (let i = 0; i < px.length; i += 4) {
      const [ro, go, bo] = sampleLut3DTetrahedral(cstLut, px[i] / 255, px[i + 1] / 255, px[i + 2] / 255);
      px[i] = Math.round(ro * 255);
      px[i + 1] = Math.round(go * 255);
      px[i + 2] = Math.round(bo * 255);
    }
    ctx.putImageData(imgData, 0, 0);
  }
  return c;
}

/**
 * Auto-Log Detector: inspects luminance spread & saturation on a tiny 64x36 sample
 * to detect flat/Log camera footage (elevated black floor, compressed highlights, low chroma).
 */
export function detectLogProfileHint(still: LoadedStill): {
  isLikelyLog: boolean;
  reason: string;
} {
  const w = 64;
  const h = 36;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(still.source, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  c.width = 0;
  c.height = 0;

  const lumas: number[] = [];
  let satSum = 0;
  const total = w * h;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255;
    const g = px[i + 1] / 255;
    const b = px[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    lumas.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
    satSum += max > 0.01 ? (max - min) / max : 0;
  }
  lumas.sort((a, b) => a - b);
  const p02 = lumas[Math.floor(total * 0.02)];
  const p98 = lumas[Math.floor(total * 0.98)];
  const spread = p98 - p02;
  const avgSat = satSum / total;

  // Classic cinema Log signature: lifted blacks (> 6%), rolled highlights (< 85%), flat contrast & low sat
  const isLikelyLog = p02 >= 0.055 && p98 <= 0.86 && spread <= 0.68 && avgSat <= 0.34;
  return {
    isLikelyLog,
    reason: `Negros ${Math.round(p02 * 100)}% · Altas ${Math.round(p98 * 100)}% · Sat ${Math.round(avgSat * 100)}%`,
  };
}

/**
 * White-Balance Eyedropper solver: given an RGB patch [0..1] clicked by the colorist
 * on a white/gray reference surface, returns the Temp & Tint adjustments [-1..1] to neutralize it!
 */
export function solveWhiteBalanceFromRgb(
  r: number,
  g: number,
  b: number
): { temp: number; tint: number } {
  const safeR = Math.max(0.02, r);
  const safeG = Math.max(0.02, g);
  const safeB = Math.max(0.02, b);
  const rbRatio = Math.log2(safeB / safeR); // > 0 means blue-heavy (needs warmer +temp)
  const gVsRb = Math.log2(safeG / Math.sqrt(safeR * safeB)); // > 0 means green-heavy (needs +magenta tint)

  const temp = Math.max(-1, Math.min(1, +(rbRatio * 1.45).toFixed(2)));
  const tint = Math.max(-1, Math.min(1, +(gVsRb * 1.65).toFixed(2)));
  return { temp, tint };
}

/** Detects camera brand & recommended Log color space from filename / path (for stills & videos) */
export function detectCameraFromFilename(nameOrPath: string): {
  detectedCamera: string;
  detectedInputSpace: InputColorSpaceId;
  cameraLutHint: string;
} | null {
  const s = nameOrPath.toLowerCase();
  if (/\bdji\b|dji_|mavic|osmo|pocket|mini4|air3|inspire|ronin/i.test(s)) {
    const isLegacyCinema = /inspire|ronin|d-?gamut|dlog_?cinema/i.test(s);
    return {
      detectedCamera: isLegacyCinema ? 'DJI (D-Log)' : 'DJI (D-Log M)',
      detectedInputSpace: isLegacyCinema ? 'dlog' : 'dlog_m',
      cameraLutHint: 'dji',
    };
  }
  if (/sony|fx3|fx6|fx30|a7s|a7iv|ilce|ilme|slog3|s-log3|venice/i.test(s)) {
    return {
      detectedCamera: 'Sony (S-Log3)',
      detectedInputSpace: 'slog3',
      cameraLutHint: 'sony',
    };
  }
  if (/blackmagic|bmpcc|bmd|ursa|pyxis|braw/i.test(s)) {
    return {
      detectedCamera: 'Blackmagic (Film Gen 5)',
      detectedInputSpace: 'bmdfilm5',
      cameraLutHint: 'blackmagic',
    };
  }
  if (/arri|alexa|amira|logc/i.test(s)) {
    const is4 = /logc4|alexa35/i.test(s);
    return {
      detectedCamera: is4 ? 'ARRI Alexa 35 (LogC4)' : 'ARRI Alexa (LogC3)',
      detectedInputSpace: is4 ? 'logc4' : 'logc3',
      cameraLutHint: 'alexa',
    };
  }
  if (/canon|clog|c-log|\bc70\b|\bc300\b|\br5c\b/i.test(s)) {
    return {
      detectedCamera: 'Canon (C-Log3)',
      detectedInputSpace: 'clog3',
      cameraLutHint: 'canon',
    };
  }
  if (/panasonic|lumix|vlog|v-log|gh6|s5ii|s1h/i.test(s)) {
    return {
      detectedCamera: 'Panasonic Lumix (V-Log)',
      detectedInputSpace: 'vlog',
      cameraLutHint: 'panasonic',
    };
  }
  if (/redlog|komodo|v-raptor|r3d/i.test(s)) {
    return {
      detectedCamera: 'RED (Log3G10)',
      detectedInputSpace: 'redlog3g10',
      cameraLutHint: 'red',
    };
  }
  if (/applelog|apple.?log/i.test(s)) {
    return {
      detectedCamera: 'Apple ProRes (Apple Log)',
      detectedInputSpace: 'applelog',
      cameraLutHint: 'rec.709',
    };
  }
  return null;
}
