/**
 * INTENZA Color — Non-Destructive Local Masks Engine (Stage E)
 *
 * Supports up to 4 simultaneous local masks with exact 1:1 CPU 16-bit & WebGL2 GPU parity:
 *  - Linear Gradient (`linear`): full effect at (x1, y1), smooth roll-off to (x2, y2)
 *  - Radial Gradient (`radial`): ellipse centered at (cx, cy) with radii (rx, ry) + feather
 *  - Luminance Range (`luma`): targets [lumaMin..lumaMax] with smooth lumaFeather
 *
 * Every mask supports: enabled, invert, opacity (0..100), and local adjustments:
 *  exposure (-3..+3 EV), contrast (-100..+100), highlights, shadows, temp, tint, saturation, clarity.
 */
import {
  applyHighlightShoulderLinearInto,
  buildBradfordWbMatrix,
  signedLinearToSrgb,
  signedSrgbToLinear,
} from './photoColorScience';

export type PhotoMaskKind = 'linear' | 'radial' | 'luma';

export const MAX_PHOTO_MASKS = 4;

export interface PhotoLocalMask {
  id: string;
  name: string;
  kind: PhotoMaskKind;
  enabled: boolean;
  invert: boolean;
  /** Master mask opacity [0..100] */
  opacity: number;

  // Linear gradient endpoints in normalized [0..1] full-image coordinates
  x1: number;
  y1: number;
  x2: number;
  y2: number;

  // Radial ellipse in normalized [0..1] full-image coordinates
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** Radial feather [0..100] */
  feather: number;

  // Luminance range [0..1]
  lumaMin: number;
  lumaMax: number;
  lumaFeather: number;

  // Local adjustments
  exposure: number; // -3.0 .. +3.0 EV
  contrast: number; // -100 .. +100
  highlights: number; // -100 .. +100
  shadows: number; // -100 .. +100
  temp: number; // -100 .. +100
  tint: number; // -100 .. +100
  saturation: number; // -100 .. +100
  clarity: number; // -100 .. +100
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const d = e1 - e0;
  if (Math.abs(d) < 1e-6) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / d, 0, 1);
  return t * t * (3 - 2 * t);
}

export function createDefaultPhotoMask(kind: PhotoMaskKind, index = 1): PhotoLocalMask {
  const label =
    kind === 'linear'
      ? `Gradiente Lineal ${index}`
      : kind === 'radial'
        ? `Gradiente Radial ${index}`
        : `Rango Luminancia ${index}`;
  return {
    id: `mask-${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: label,
    kind,
    enabled: true,
    invert: false,
    opacity: 100,
    x1: 0.5,
    y1: 0.08,
    x2: 0.5,
    y2: 0.58,
    cx: 0.5,
    cy: 0.5,
    rx: 0.28,
    ry: 0.28,
    feather: 55,
    lumaMin: 0.55,
    lumaMax: 1.0,
    lumaFeather: 0.14,
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    temp: 0,
    tint: 0,
    saturation: 0,
    clarity: 0,
  };
}

export function clonePhotoMask(m: Partial<PhotoLocalMask>, fallbackIdx = 1): PhotoLocalMask {
  const kind: PhotoMaskKind = m.kind === 'radial' || m.kind === 'luma' ? m.kind : 'linear';
  const def = createDefaultPhotoMask(kind, fallbackIdx);
  const num = (v: unknown, fb: number, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fb;
  return {
    id: typeof m.id === 'string' && m.id.trim() ? m.id : def.id,
    name: typeof m.name === 'string' && m.name.trim() ? m.name : def.name,
    kind,
    enabled: typeof m.enabled === 'boolean' ? m.enabled : true,
    invert: typeof m.invert === 'boolean' ? m.invert : false,
    opacity: num(m.opacity, 100, 0, 100),
    x1: num(m.x1, def.x1, -0.5, 1.5),
    y1: num(m.y1, def.y1, -0.5, 1.5),
    x2: num(m.x2, def.x2, -0.5, 1.5),
    y2: num(m.y2, def.y2, -0.5, 1.5),
    cx: num(m.cx, def.cx, -0.25, 1.25),
    cy: num(m.cy, def.cy, -0.25, 1.25),
    rx: num(m.rx, def.rx, 0.02, 1.5),
    ry: num(m.ry, def.ry, 0.02, 1.5),
    feather: num(m.feather, def.feather, 0, 100),
    lumaMin: num(m.lumaMin, def.lumaMin, 0, 1),
    lumaMax: num(m.lumaMax, def.lumaMax, 0, 1),
    lumaFeather: num(m.lumaFeather, def.lumaFeather, 0.01, 0.45),
    exposure: num(m.exposure, 0, -3, 3),
    contrast: num(m.contrast, 0, -100, 100),
    highlights: num(m.highlights, 0, -100, 100),
    shadows: num(m.shadows, 0, -100, 100),
    temp: num(m.temp, 0, -100, 100),
    tint: num(m.tint, 0, -100, 100),
    saturation: num(m.saturation, 0, -100, 100),
    clarity: num(m.clarity, 0, -100, 100),
  };
}

export function clonePhotoMasks(masks?: PhotoLocalMask[] | null): PhotoLocalMask[] | undefined {
  if (!masks || masks.length === 0) return undefined;
  return masks.slice(0, MAX_PHOTO_MASKS).map((m, idx) => clonePhotoMask(m, idx + 1));
}

export function isPhotoMaskAdjustmentIdentity(m: PhotoLocalMask): boolean {
  return (
    Math.abs(m.exposure) < 0.005 &&
    Math.abs(m.contrast) < 0.2 &&
    Math.abs(m.highlights) < 0.2 &&
    Math.abs(m.shadows) < 0.2 &&
    Math.abs(m.temp) < 0.2 &&
    Math.abs(m.tint) < 0.2 &&
    Math.abs(m.saturation) < 0.2 &&
    Math.abs(m.clarity) < 0.2
  );
}

export function isPhotoMasksIdentity(masks?: PhotoLocalMask[] | null): boolean {
  if (!masks || masks.length === 0) return true;
  for (let i = 0; i < masks.length; i++) {
    const m = masks[i];
    if (m.enabled && m.opacity > 0.2 && !isPhotoMaskAdjustmentIdentity(m)) {
      return false;
    }
  }
  return true;
}

export function hasActiveMaskClarity(masks?: PhotoLocalMask[] | null): boolean {
  if (!masks || masks.length === 0) return false;
  for (let i = 0; i < masks.length; i++) {
    const m = masks[i];
    if (m.enabled && m.opacity > 0.2 && Math.abs(m.clarity) > 0.5) return true;
  }
  return false;
}

export function isPhotoMasksEqual(
  a?: PhotoLocalMask[] | null,
  b?: PhotoLocalMask[] | null
): boolean {
  const la = a ?? [];
  const lb = b ?? [];
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i++) {
    const x = la[i];
    const y = lb[i];
    if (
      x.id !== y.id ||
      x.name !== y.name ||
      x.kind !== y.kind ||
      x.enabled !== y.enabled ||
      x.invert !== y.invert ||
      Math.abs(x.opacity - y.opacity) > 0.1 ||
      Math.abs(x.x1 - y.x1) > 1e-4 ||
      Math.abs(x.y1 - y.y1) > 1e-4 ||
      Math.abs(x.x2 - y.x2) > 1e-4 ||
      Math.abs(x.y2 - y.y2) > 1e-4 ||
      Math.abs(x.cx - y.cx) > 1e-4 ||
      Math.abs(x.cy - y.cy) > 1e-4 ||
      Math.abs(x.rx - y.rx) > 1e-4 ||
      Math.abs(x.ry - y.ry) > 1e-4 ||
      Math.abs(x.feather - y.feather) > 0.1 ||
      Math.abs(x.lumaMin - y.lumaMin) > 1e-4 ||
      Math.abs(x.lumaMax - y.lumaMax) > 1e-4 ||
      Math.abs(x.lumaFeather - y.lumaFeather) > 1e-4 ||
      Math.abs(x.exposure - y.exposure) > 1e-3 ||
      Math.abs(x.contrast - y.contrast) > 0.1 ||
      Math.abs(x.highlights - y.highlights) > 0.1 ||
      Math.abs(x.shadows - y.shadows) > 0.1 ||
      Math.abs(x.temp - y.temp) > 0.1 ||
      Math.abs(x.tint - y.tint) > 0.1 ||
      Math.abs(x.saturation - y.saturation) > 0.1 ||
      Math.abs(x.clarity - y.clarity) > 0.1
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates normalized mask weight [0..1] at full-image UV (u, v) and luminance `y`.
 * Identical mathematical formulation to GLSL `evalMaskWeight()` in `photoWebglRenderer.ts`.
 */
export function evaluatePhotoMaskWeight(
  m: PhotoLocalMask,
  u: number,
  v: number,
  y: number
): number {
  if (!m.enabled || m.opacity <= 0.2) return 0;
  let w = 0;

  if (m.kind === 'linear') {
    const dx = m.x2 - m.x1;
    const dy = m.y2 - m.y1;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) {
      w = 1;
    } else {
      const proj = ((u - m.x1) * dx + (v - m.y1) * dy) / len2;
      // Full weight (1) at/behind (x1,y1), smooth S-curve fade to 0 at/past (x2,y2)
      w = 1 - smoothstep(0, 1, proj);
    }
  } else if (m.kind === 'radial') {
    const rx = Math.max(0.02, m.rx);
    const ry = Math.max(0.02, m.ry);
    const nx = (u - m.cx) / rx;
    const ny = (v - m.cy) / ry;
    const dist = Math.sqrt(nx * nx + ny * ny);
    const f = clamp(m.feather / 100, 0.01, 1);
    const inner = Math.max(0, 1 - f);
    w = 1 - smoothstep(inner, 1.0, dist);
  } else {
    // Luminance range mask
    const lo = Math.min(m.lumaMin, m.lumaMax);
    const hi = Math.max(m.lumaMin, m.lumaMax);
    const f = Math.max(0.01, m.lumaFeather);
    const loEdge = lo <= 0.001 ? 1 : smoothstep(lo - f, lo + f * 0.25, y);
    const hiEdge = hi >= 0.999 ? 1 : 1 - smoothstep(hi - f * 0.25, hi + f, y);
    w = loEdge * hiEdge;
  }

  if (m.invert) w = 1 - w;
  return clamp(w * (m.opacity / 100), 0, 1);
}

export interface PreparedLocalMask {
  mask: PhotoLocalMask;
  hasWb: boolean;
  wbMat: readonly number[] | null;
  expMul: number;
  hasTone: boolean;
  hasContrast: boolean;
  hasSat: boolean;
  hasClarity: boolean;
}

export function prepareActiveLocalMasks(masks?: PhotoLocalMask[] | null): PreparedLocalMask[] {
  if (!masks || masks.length === 0) return [];
  const out: PreparedLocalMask[] = [];
  const lim = Math.min(MAX_PHOTO_MASKS, masks.length);
  for (let i = 0; i < lim; i++) {
    const m = masks[i];
    if (!m.enabled || m.opacity <= 0.2 || isPhotoMaskAdjustmentIdentity(m)) continue;
    const hasWb = Math.abs(m.temp) > 0.2 || Math.abs(m.tint) > 0.2;
    out.push({
      mask: m,
      hasWb,
      wbMat: hasWb ? buildBradfordWbMatrix(m.temp, m.tint) : null,
      expMul: Math.abs(m.exposure) > 0.002 ? Math.pow(2, m.exposure) : 1,
      hasTone: Math.abs(m.highlights) > 0.2 || Math.abs(m.shadows) > 0.2,
      hasContrast: Math.abs(m.contrast) > 0.2,
      hasSat: Math.abs(m.saturation) > 0.2,
      hasClarity: Math.abs(m.clarity) > 0.5,
    });
  }
  return out;
}

const _maskTmp = new Float64Array(3);

/**
 * Applies a single active local mask's non-destructive adjustments (excluding spatial clarity,
 * which is applied in Step 4 using the Guided Filter detail plane) blended by mask weight `w`.
 */
export function applySingleLocalMaskPixelInto(
  r: number,
  g: number,
  b: number,
  pm: PreparedLocalMask,
  w: number,
  preserveWideGamut: boolean,
  out: Float64Array | Float32Array | number[]
): void {
  if (w <= 1e-4) {
    out[0] = r;
    out[1] = g;
    out[2] = b;
    return;
  }

  let rr = r;
  let gg = g;
  let bb = b;
  const m = pm.mask;

  // 1. Linear Bradford WB + Exposure + Highlight soft-shoulder
  if (pm.hasWb || pm.expMul !== 1) {
    let rl = signedSrgbToLinear(rr);
    let gl = signedSrgbToLinear(gg);
    let bl = signedSrgbToLinear(bb);
    if (pm.wbMat) {
      const wm = pm.wbMat;
      const nr = wm[0] * rl + wm[1] * gl + wm[2] * bl;
      const ng = wm[3] * rl + wm[4] * gl + wm[5] * bl;
      const nb = wm[6] * rl + wm[7] * gl + wm[8] * bl;
      rl = nr; gl = ng; bl = nb;
    }
    if (pm.expMul !== 1) {
      rl *= pm.expMul;
      gl *= pm.expMul;
      bl *= pm.expMul;
    }
    applyHighlightShoulderLinearInto(rl, gl, bl, _maskTmp);
    rr = signedLinearToSrgb(_maskTmp[0]);
    gg = signedLinearToSrgb(_maskTmp[1]);
    bb = signedLinearToSrgb(_maskTmp[2]);
  }

  // 2. Local Shadows / Highlights
  if (pm.hasTone) {
    const hi = m.highlights / 100;
    const sh = m.shadows / 100;
    const y = clamp(0.2126 * rr + 0.7152 * gg + 0.0722 * bb, 0, 1);
    const om = 1 - y;
    const shMask = om * om * Math.sqrt(Math.max(0, om)) * (1 - smoothstep(0.45, 0.78, y));
    const hiMask = y * y * smoothstep(0.28, 0.65, y);
    const deltaY = sh * 0.26 * shMask + hi * 0.25 * hiMask;
    const targetY = clamp(y + deltaY, 0, 1);
    if (y > 1e-4) {
      const ratio = targetY / y;
      const blend = smoothstep(0.02, 0.14, y);
      rr = (rr + deltaY) * (1 - blend) + rr * ratio * blend;
      gg = (gg + deltaY) * (1 - blend) + gg * ratio * blend;
      bb = (bb + deltaY) * (1 - blend) + bb * ratio * blend;
    } else {
      rr += deltaY;
      gg += deltaY;
      bb += deltaY;
    }
  }

  // 3. Local Luminance-Weighted Contrast
  if (pm.hasContrast) {
    const cv = m.contrast / 100;
    const gain = cv >= 0 ? 1 + cv * 0.85 : 1 + cv * 0.62;
    const y = clamp(0.2126 * rr + 0.7152 * gg + 0.0722 * bb, 0, 1);
    const sy = y * y * (3 - 2 * y);
    const yOut = clamp((y - 0.46) * gain + 0.46 + (sy - y) * cv * 0.22, 0, 1);
    const rc = (rr - 0.46) * gain + 0.46;
    const gc = (gg - 0.46) * gain + 0.46;
    const bc = (bb - 0.46) * gain + 0.46;
    if (y > 1e-4) {
      const ratio = yOut / y;
      const lumBlend = smoothstep(0.015, 0.08, y) * 0.75;
      rr = rc * (1 - lumBlend) + rr * ratio * lumBlend;
      gg = gc * (1 - lumBlend) + gg * ratio * lumBlend;
      bb = bc * (1 - lumBlend) + bb * ratio * lumBlend;
    } else {
      rr = rc; gg = gc; bb = bc;
    }
  }

  // 4. Local Saturation
  if (pm.hasSat) {
    const satMul = Math.max(0, 1 + m.saturation / 100);
    const y = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
    rr = y + (rr - y) * satMul;
    gg = y + (gg - y) * satMul;
    bb = y + (bb - y) * satMul;
  }

  const ro = r + (rr - r) * w;
  const go = g + (gg - g) * w;
  const bo = b + (bb - b) * w;
  out[0] = preserveWideGamut ? ro : clamp(ro, 0, 1);
  out[1] = preserveWideGamut ? go : clamp(go, 0, 1);
  out[2] = preserveWideGamut ? bo : clamp(bo, 0, 1);
}
