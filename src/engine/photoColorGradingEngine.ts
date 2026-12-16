/**
 * INTENZA Color — 3-Way Photographic Color Grading Engine (Stage E)
 *
 * Implements Lightroom/Capture One style 3-way tonal color wheels:
 *  - Shadows (hue 0..360, sat 0..100, lum -50..+50)
 *  - Midtones (hue 0..360, sat 0..100, lum -50..+50)
 *  - Highlights (hue 0..360, sat 0..100, lum -50..+50)
 *  - Blending (0..100): smoothness of tonal overlap between wheels
 *  - Balance (-100..+100): shifts pivot between shadows and highlights
 *
 * Zero per-pixel heap allocations in CPU 16-bit and exact 1:1 math parity in WebGL2 GLSL.
 */

export interface PhotoColorWheel {
  /** Hue angle in degrees [0..360) */
  hue: number;
  /** Saturation strength [0..100] */
  sat: number;
  /** Luminance offset [-50..+50] */
  lum: number;
}

export interface PhotoColorGradingState {
  shadows: PhotoColorWheel;
  midtones: PhotoColorWheel;
  highlights: PhotoColorWheel;
  /** Overlap smoothness between tonal zones [0..100] */
  blending: number;
  /** Shifts shadow/highlight split pivot [-100..+100] */
  balance: number;
}

export const DEFAULT_PHOTO_COLOR_WHEEL: PhotoColorWheel = { hue: 0, sat: 0, lum: 0 };

export const DEFAULT_PHOTO_COLOR_GRADING: PhotoColorGradingState = {
  shadows: { ...DEFAULT_PHOTO_COLOR_WHEEL },
  midtones: { ...DEFAULT_PHOTO_COLOR_WHEEL },
  highlights: { ...DEFAULT_PHOTO_COLOR_WHEEL },
  blending: 50,
  balance: 0,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normWheel(w?: Partial<PhotoColorWheel> | null): PhotoColorWheel {
  if (!w) return { ...DEFAULT_PHOTO_COLOR_WHEEL };
  const rawHue = typeof w.hue === 'number' && Number.isFinite(w.hue) ? w.hue : 0;
  const hue = ((rawHue % 360) + 360) % 360;
  const sat = typeof w.sat === 'number' && Number.isFinite(w.sat) ? clamp(w.sat, 0, 100) : 0;
  const lum = typeof w.lum === 'number' && Number.isFinite(w.lum) ? clamp(w.lum, -50, 50) : 0;
  return { hue, sat, lum };
}

export function clonePhotoColorGrading(
  cg?: Partial<PhotoColorGradingState> | null
): PhotoColorGradingState {
  if (!cg) {
    return {
      shadows: { ...DEFAULT_PHOTO_COLOR_WHEEL },
      midtones: { ...DEFAULT_PHOTO_COLOR_WHEEL },
      highlights: { ...DEFAULT_PHOTO_COLOR_WHEEL },
      blending: DEFAULT_PHOTO_COLOR_GRADING.blending,
      balance: DEFAULT_PHOTO_COLOR_GRADING.balance,
    };
  }
  return {
    shadows: normWheel(cg.shadows),
    midtones: normWheel(cg.midtones),
    highlights: normWheel(cg.highlights),
    blending:
      typeof cg.blending === 'number' && Number.isFinite(cg.blending)
        ? clamp(cg.blending, 0, 100)
        : DEFAULT_PHOTO_COLOR_GRADING.blending,
    balance:
      typeof cg.balance === 'number' && Number.isFinite(cg.balance)
        ? clamp(cg.balance, -100, 100)
        : DEFAULT_PHOTO_COLOR_GRADING.balance,
  };
}

export function isPhotoColorWheelIdentity(w?: PhotoColorWheel | null): boolean {
  if (!w) return true;
  return w.sat < 0.25 && Math.abs(w.lum) < 0.25;
}

export function isPhotoColorGradingIdentity(cg?: PhotoColorGradingState | null): boolean {
  if (!cg) return true;
  return (
    isPhotoColorWheelIdentity(cg.shadows) &&
    isPhotoColorWheelIdentity(cg.midtones) &&
    isPhotoColorWheelIdentity(cg.highlights)
  );
}

export function isPhotoColorGradingEqual(
  a?: PhotoColorGradingState | null,
  b?: PhotoColorGradingState | null
): boolean {
  const ca = clonePhotoColorGrading(a);
  const cb = clonePhotoColorGrading(b);
  const wEq = (x: PhotoColorWheel, y: PhotoColorWheel) =>
    Math.abs(x.sat - y.sat) < 0.1 &&
    Math.abs(x.lum - y.lum) < 0.1 &&
    (x.sat < 0.1 && y.sat < 0.1 ? true : Math.abs(x.hue - y.hue) < 0.2);
  return (
    wEq(ca.shadows, cb.shadows) &&
    wEq(ca.midtones, cb.midtones) &&
    wEq(ca.highlights, cb.highlights) &&
    Math.abs(ca.blending - cb.blending) < 0.2 &&
    Math.abs(ca.balance - cb.balance) < 0.2
  );
}

/**
 * Converts a Hue/Sat wheel into a zero-luminance RGB tint vector (Rec.709 neutral sum = 0)
 * so tinting never accidentally shifts image exposure unless the user moves the Luminance slider.
 */
export function wheelToChromaOffset(wheel: PhotoColorWheel, strength = 0.24): [number, number, number] {
  const s = clamp(wheel.sat, 0, 100) / 100;
  if (s < 1e-4) return [0, 0, 0];
  const h = (((wheel.hue % 360) + 360) % 360) / 60;
  const i = Math.floor(h);
  const f = h - i;
  let r = 0, g = 0, b = 0;
  switch (i % 6) {
    case 0: r = 1; g = f; b = 0; break;
    case 1: r = 1 - f; g = 1; b = 0; break;
    case 2: r = 0; g = 1; b = f; break;
    case 3: r = 0; g = 1 - f; b = 1; break;
    case 4: r = f; g = 0; b = 1; break;
    default: r = 1; g = 0; b = 1 - f; break;
  }
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const k = s * strength;
  return [(r - lum) * k, (g - lum) * k, (b - lum) * k];
}

export interface PreparedColorGrading {
  shR: number; shG: number; shB: number; shLum: number;
  midR: number; midG: number; midB: number; midLum: number;
  hiR: number; hiG: number; hiB: number; hiLum: number;
  pivot: number;
  blendWidth: number;
}

export function prepareColorGrading(cg?: PhotoColorGradingState | null): PreparedColorGrading | null {
  if (!cg || isPhotoColorGradingIdentity(cg)) return null;
  const norm = clonePhotoColorGrading(cg);
  const [shR, shG, shB] = wheelToChromaOffset(norm.shadows, 0.24);
  const [midR, midG, midB] = wheelToChromaOffset(norm.midtones, 0.22);
  const [hiR, hiG, hiB] = wheelToChromaOffset(norm.highlights, 0.24);
  const pivot = clamp(0.5 + (norm.balance / 100) * 0.26, 0.2, 0.8);
  const blendWidth = 0.14 + (norm.blending / 100) * 0.40;
  return {
    shR, shG, shB, shLum: (norm.shadows.lum / 50) * 0.14,
    midR, midG, midB, midLum: (norm.midtones.lum / 50) * 0.14,
    hiR, hiG, hiB, hiLum: (norm.highlights.lum / 50) * 0.14,
    pivot,
    blendWidth,
  };
}

function smoothstep(e0: number, e1: number, x: number): number {
  const d = e1 - e0;
  if (Math.abs(d) < 1e-6) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / d, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Zero-allocation 3-way color grading evaluation in display sRGB / extended sRGB space.
 * Matches the GLSL `applyColorGrading()` function in `photoWebglRenderer.ts` 1:1.
 */
export function applyColorGradingPixelInto(
  r: number,
  g: number,
  b: number,
  cg: PreparedColorGrading,
  preserveWideGamut: boolean,
  out: Float64Array | Float32Array | number[]
): void {
  const y = clamp(0.2126 * r + 0.7152 * g + 0.0722 * b, 0, 1);
  const p = cg.pivot;
  const bw = cg.blendWidth;

  // Smooth tonal weights with anchor protection at pure black (0) and pure white (1)
  const wShRaw = 1 - smoothstep(Math.max(0.02, p - bw), Math.min(0.98, p + bw * 0.55), y);
  const wHiRaw = smoothstep(Math.max(0.02, p - bw * 0.55), Math.min(0.98, p + bw), y);
  const wSh = wShRaw * smoothstep(0.0, 0.04, y);
  const wHi = wHiRaw * (1 - smoothstep(0.96, 1.0, y));
  const wMid = Math.max(0, 1 - wShRaw - wHiRaw) * smoothstep(0.02, 0.14, y) * (1 - smoothstep(0.86, 0.98, y))
    + 4 * y * (1 - y) * 0.45 * (0.4 + 0.6 * (bw / 0.54));

  const dr = cg.shR * wSh + cg.midR * wMid + cg.hiR * wHi;
  const dg = cg.shG * wSh + cg.midG * wMid + cg.hiG * wHi;
  const db = cg.shB * wSh + cg.midB * wMid + cg.hiB * wHi;
  const dl = cg.shLum * wSh + cg.midLum * wMid + cg.hiLum * wHi;

  const ro = r + dr + dl;
  const go = g + dg + dl;
  const bo = b + db + dl;
  out[0] = preserveWideGamut ? ro : clamp(ro, 0, 1);
  out[1] = preserveWideGamut ? go : clamp(go, 0, 1);
  out[2] = preserveWideGamut ? bo : clamp(bo, 0, 1);
}
