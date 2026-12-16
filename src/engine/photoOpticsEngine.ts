/**
 * INTENZA Color — Photographic Optics, Film Grain, Halation, Vignette & Lens Corrections (Stage E)
 *
 * Implements 1:1 CPU 16-bit & WebGL2 GPU optical & photochemical photography modules:
 *  - Deterministic PCG32 coordinate-hashed Film Grain (midtone bell-weighted, zero tile seams!)
 *  - Warm Red-Orange Film Halation (highlight excess Gaussian scatter in linear space)
 *  - Post-Crop / Artistic Vignette (amount, midpoint, feather, roundness)
 *  - Lens Corrections: Radial Chromatic Aberration (Red-Cyan / Blue-Yellow), Purple/Green Defringe & Lens Vignette
 */
import { signedLinearToSrgb, signedSrgbToLinear } from './photoColorScience';

export interface PhotoOpticsState {
  // Film Grain
  grainAmount: number; // 0 .. 100
  grainSize: number; // 0.5 .. 3.0
  grainRoughness: number; // 0 .. 100

  // Film Halation
  halationAmount: number; // 0 .. 100
  halationThreshold: number; // 0.50 .. 0.98
  halationSpread: number; // 0.5 .. 3.0

  // Post-Crop Vignette
  vignetteAmount: number; // -100 .. +100
  vignetteMidpoint: number; // 0 .. 100
  vignetteFeather: number; // 0 .. 100
  vignetteRoundness: number; // -100 .. +100

  // Lens Corrections (RAW & Photo)
  caRedCyan: number; // -100 .. +100
  caBlueYellow: number; // -100 .. +100
  defringeAmount: number; // 0 .. 100
  lensVignette: number; // -100 .. +100
}

export const DEFAULT_PHOTO_OPTICS: PhotoOpticsState = {
  grainAmount: 0,
  grainSize: 1.2,
  grainRoughness: 50,
  halationAmount: 0,
  halationThreshold: 0.80,
  halationSpread: 1.4,
  vignetteAmount: 0,
  vignetteMidpoint: 50,
  vignetteFeather: 60,
  vignetteRoundness: 0,
  caRedCyan: 0,
  caBlueYellow: 0,
  defringeAmount: 0,
  lensVignette: 0,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const d = e1 - e0;
  if (Math.abs(d) < 1e-6) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / d, 0, 1);
  return t * t * (3 - 2 * t);
}

export function clonePhotoOptics(o?: Partial<PhotoOpticsState> | null): PhotoOpticsState {
  if (!o) return { ...DEFAULT_PHOTO_OPTICS };
  const num = (v: unknown, fb: number, lo: number, hi: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : fb;
  return {
    grainAmount: num(o.grainAmount, 0, 0, 100),
    grainSize: num(o.grainSize, 1.2, 0.5, 3.0),
    grainRoughness: num(o.grainRoughness, 50, 0, 100),
    halationAmount: num(o.halationAmount, 0, 0, 100),
    halationThreshold: num(o.halationThreshold, 0.80, 0.5, 0.98),
    halationSpread: num(o.halationSpread, 1.4, 0.5, 3.0),
    vignetteAmount: num(o.vignetteAmount, 0, -100, 100),
    vignetteMidpoint: num(o.vignetteMidpoint, 50, 0, 100),
    vignetteFeather: num(o.vignetteFeather, 60, 0, 100),
    vignetteRoundness: num(o.vignetteRoundness, 0, -100, 100),
    caRedCyan: num(o.caRedCyan, 0, -100, 100),
    caBlueYellow: num(o.caBlueYellow, 0, -100, 100),
    defringeAmount: num(o.defringeAmount, 0, 0, 100),
    lensVignette: num(o.lensVignette, 0, -100, 100),
  };
}

export function isPhotoOpticsIdentity(o?: PhotoOpticsState | null): boolean {
  if (!o) return true;
  return (
    o.grainAmount < 0.25 &&
    o.halationAmount < 0.25 &&
    Math.abs(o.vignetteAmount) < 0.25 &&
    Math.abs(o.caRedCyan) < 0.25 &&
    Math.abs(o.caBlueYellow) < 0.25 &&
    o.defringeAmount < 0.25 &&
    Math.abs(o.lensVignette) < 0.25
  );
}

export function isPhotoOpticsEqual(
  a?: PhotoOpticsState | null,
  b?: PhotoOpticsState | null
): boolean {
  const ca = clonePhotoOptics(a);
  const cb = clonePhotoOptics(b);
  return (
    Math.abs(ca.grainAmount - cb.grainAmount) < 0.1 &&
    Math.abs(ca.grainSize - cb.grainSize) < 0.02 &&
    Math.abs(ca.grainRoughness - cb.grainRoughness) < 0.2 &&
    Math.abs(ca.halationAmount - cb.halationAmount) < 0.1 &&
    Math.abs(ca.halationThreshold - cb.halationThreshold) < 0.005 &&
    Math.abs(ca.halationSpread - cb.halationSpread) < 0.02 &&
    Math.abs(ca.vignetteAmount - cb.vignetteAmount) < 0.1 &&
    Math.abs(ca.vignetteMidpoint - cb.vignetteMidpoint) < 0.2 &&
    Math.abs(ca.vignetteFeather - cb.vignetteFeather) < 0.2 &&
    Math.abs(ca.vignetteRoundness - cb.vignetteRoundness) < 0.2 &&
    Math.abs(ca.caRedCyan - cb.caRedCyan) < 0.1 &&
    Math.abs(ca.caBlueYellow - cb.caBlueYellow) < 0.1 &&
    Math.abs(ca.defringeAmount - cb.defringeAmount) < 0.1 &&
    Math.abs(ca.lensVignette - cb.lensVignette) < 0.1
  );
}

/**
 * Deterministic 32-bit PCG-style hash returning [-1..+1] from integer grid coordinates.
 * Pure coordinate hash -> 100% tile-boundary invariant (zero seams across Worker strips!).
 */
function pcgHash2D(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  // Convert unsigned 32-bit -> [-1, +1]
  return ((h >>> 0) / 2147483648) - 1;
}

function valueNoise2D(fx: number, fy: number, seed: number): number {
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const n00 = pcgHash2D(ix, iy, seed);
  const n10 = pcgHash2D(ix + 1, iy, seed);
  const n01 = pcgHash2D(ix, iy + 1, seed);
  const n11 = pcgHash2D(ix + 1, iy + 1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Organic two-octave film grain matching real silver halide grain clumping + midtone bell envelope.
 * Exact mathematical counterpart of GLSL `evalFilmGrain()` in `photoWebglRenderer.ts`.
 */
export function evalFilmGrainDelta(
  gx: number,
  gy: number,
  luma: number,
  amount: number,
  size: number,
  roughness: number
): number {
  if (amount <= 0.25) return 0;
  const invSize = 1 / Math.max(0.5, size);
  const fine = valueNoise2D(gx * invSize, gy * invSize, 17);
  const coarse = valueNoise2D(gx * invSize * 0.47, gy * invSize * 0.47, 53);
  const rough = clamp(roughness / 100, 0, 1);
  // Blend fine grain + clumpy silver clusters
  const n = fine * (1 - rough * 0.45) + coarse * (rough * 0.65);
  // Real silver halide bell curve: strongest in midtones, gently falls off in deep blacks & specular whites
  const y = clamp(luma, 0, 1);
  const bell = 0.22 + 0.78 * (4 * y * (1 - y));
  return n * (amount / 100) * 0.14 * bell;
}

/**
 * Evaluates post-crop artistic vignette multiplier at normalized [0..1] UV coordinates.
 */
export function evalVignetteGain(
  u: number,
  v: number,
  aspect: number,
  amount: number,
  midpoint: number,
  feather: number,
  roundness: number
): number {
  if (Math.abs(amount) < 0.25) return 1;
  const dx = (u - 0.5) * 2;
  const dy = (v - 0.5) * 2;
  const rRound = clamp(roundness / 100, -1, 1);
  // Roundness >= 0 moves toward circular (aspect-compensated); < 0 makes it more rectangular
  const ax = aspect >= 1 ? 1 + Math.max(0, rRound) * (aspect - 1) : 1;
  const ay = aspect < 1 ? 1 + Math.max(0, rRound) * (1 / aspect - 1) : 1;
  const sx = Math.abs(dx) * ax;
  const sy = Math.abs(dy) * ay;
  const exp = rRound < 0 ? 2 - rRound * 2.5 : 2;
  const dist = Math.pow(Math.pow(sx, exp) + Math.pow(sy, exp), 1 / exp) / Math.SQRT2;

  const mid = 0.22 + (clamp(midpoint, 0, 100) / 100) * 0.78;
  const f = 0.08 + (clamp(feather, 0, 100) / 100) * 0.72;
  const mask = smoothstep(Math.max(0.02, mid - f * 0.6), mid + f * 0.75, dist);
  const a = amount / 100;
  if (a < 0) {
    // Darken corners smoothly (up to -85% at -100)
    return 1 + a * 0.85 * mask;
  }
  // Brighten corners gently (up to +55% at +100)
  return 1 + a * 0.55 * mask;
}

/**
 * Optical lens falloff compensation (cos⁴ radial profile).
 */
export function evalLensVignetteGain(u: number, v: number, lensVignette: number): number {
  if (Math.abs(lensVignette) < 0.25) return 1;
  const dx = (u - 0.5) * 2;
  const dy = (v - 0.5) * 2;
  const r2 = Math.min(2.0, dx * dx + dy * dy);
  const k = (lensVignette / 100) * 0.55;
  return Math.max(0.25, 1 + k * (r2 * 0.55 + r2 * r2 * 0.22));
}

function sampleBilinearPlane(
  plane: Float32Array,
  w: number,
  h: number,
  fx: number,
  fy: number
): number {
  const cx = clamp(fx, 0, w - 1);
  const cy = clamp(fy, 0, h - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;
  const r0 = y0 * w;
  const r1 = y1 * w;
  const v00 = plane[r0 + x0];
  const v10 = plane[r0 + x1];
  const v01 = plane[r1 + x0];
  const v11 = plane[r1 + x1];
  return (v00 + (v10 - v00) * tx) * (1 - ty) + (v01 + (v11 - v01) * tx) * ty;
}

/**
 * Lens Corrections:
 *  1) Radial Chromatic Aberration (scales R and B planes radially around optical center (0.5, 0.5))
 *  2) Purple / Green Fringe Suppression (edge-aware chromatic aberration defringe)
 *  3) Optical Lens Vignette Compensation
 */
export function applyLensCorrectionsCpu(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  w: number,
  h: number,
  globalYOffset: number,
  fullHeight: number,
  optics: PhotoOpticsState,
  preserveWideGamut: boolean
): void {
  const hasCa = Math.abs(optics.caRedCyan) > 0.25 || Math.abs(optics.caBlueYellow) > 0.25;
  const hasDefringe = optics.defringeAmount > 0.25;
  const hasLensVig = Math.abs(optics.lensVignette) > 0.25;
  if (!hasCa && !hasDefringe && !hasLensVig) return;

  const fullH = Math.max(1, fullHeight);
  const invW = 1 / Math.max(1, w - 1);
  const invFullH = 1 / Math.max(1, fullH - 1);

  // 1. Radial Chromatic Aberration (max ±1.2% radial shift at corners)
  if (hasCa) {
    const kR = (optics.caRedCyan / 100) * 0.012;
    const kB = (optics.caBlueYellow / 100) * 0.012;
    const rCopy = Math.abs(kR) > 1e-6 ? new Float32Array(rPlane) : null;
    const bCopy = Math.abs(kB) > 1e-6 ? new Float32Array(bPlane) : null;
    const cx = (w - 1) * 0.5;
    const cyFull = (fullH - 1) * 0.5;

    for (let y = 0; y < h; y++) {
      const gy = y + globalYOffset;
      const dyFull = gy - cyFull;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        if (rCopy) {
          const sx = cx + dx * (1 + kR);
          const syLocal = cyFull + dyFull * (1 + kR) - globalYOffset;
          rPlane[row + x] = sampleBilinearPlane(rCopy, w, h, sx, syLocal);
        }
        if (bCopy) {
          const sx = cx + dx * (1 + kB);
          const syLocal = cyFull + dyFull * (1 + kB) - globalYOffset;
          bPlane[row + x] = sampleBilinearPlane(bCopy, w, h, sx, syLocal);
        }
      }
    }
  }

  // 2. Purple / Green Edge Defringe (luminance-preserving desaturation on high-contrast CA fringes)
  if (hasDefringe) {
    const amt = clamp(optics.defringeAmount / 100, 0, 1);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const yUp = Math.max(0, y - 1) * w;
      const yDn = Math.min(h - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const r = rPlane[i], g = gPlane[i], b = bPlane[i];
        const xL = Math.max(0, x - 1);
        const xR = Math.min(w - 1, x + 1);
        // Local luminance gradient detector (only suppress fringes on real high-contrast edges)
        const lumC = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const lumN =
          Math.max(
            Math.abs(lumC - (0.2126 * rPlane[row + xL] + 0.7152 * gPlane[row + xL] + 0.0722 * bPlane[row + xL])),
            Math.abs(lumC - (0.2126 * rPlane[row + xR] + 0.7152 * gPlane[row + xR] + 0.0722 * bPlane[row + xR])),
            Math.abs(lumC - (0.2126 * rPlane[yUp + x] + 0.7152 * gPlane[yUp + x] + 0.0722 * bPlane[yUp + x])),
            Math.abs(lumC - (0.2126 * rPlane[yDn + x] + 0.7152 * gPlane[yDn + x] + 0.0722 * bPlane[yDn + x]))
          );
        const edgeW = smoothstep(0.04, 0.22, lumN);
        if (edgeW < 1e-3) continue;

        // Purple fringe: R & B both significantly above G; Green fringe: G significantly above max(R,B)
        const purpleExcess = Math.min(r, b) - g;
        const greenExcess = g - Math.max(r, b);
        const fringe = Math.max(
          smoothstep(0.04, 0.28, purpleExcess),
          smoothstep(0.06, 0.30, greenExcess) * 0.75
        );
        const kill = fringe * edgeW * amt;
        if (kill > 1e-3) {
          rPlane[i] = r + (lumC - r) * kill;
          gPlane[i] = g + (lumC - g) * kill;
          bPlane[i] = b + (lumC - b) * kill;
        }
      }
    }
  }

  // 3. Lens Vignette Compensation
  if (hasLensVig) {
    for (let y = 0; y < h; y++) {
      const v = (y + globalYOffset) * invFullH;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const gain = evalLensVignetteGain(x * invW, v, optics.lensVignette);
        const i = row + x;
        const r = rPlane[i] * gain;
        const g = gPlane[i] * gain;
        const b = bPlane[i] * gain;
        rPlane[i] = preserveWideGamut ? r : clamp(r, 0, 1);
        gPlane[i] = preserveWideGamut ? g : clamp(g, 0, 1);
        bPlane[i] = preserveWideGamut ? b : clamp(b, 0, 1);
      }
    }
  }
}

/**
 * Film Halation (warm deep red-orange scatter around specular highlights in linear space).
 */
export function applyHalationCpu(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  w: number,
  h: number,
  resScale: number,
  optics: PhotoOpticsState,
  gaussianBlurPlane: (src: Float32Array, w: number, h: number, radius: number) => Float32Array,
  preserveWideGamut: boolean
): void {
  if (optics.halationAmount <= 0.25) return;
  const n = w * h;
  const thr = clamp(optics.halationThreshold, 0.5, 0.98);
  const invSpan = 1 / Math.max(0.02, 1 - thr);
  const bright = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const peak = Math.max(rPlane[i], gPlane[i], bPlane[i]);
    if (peak > thr) {
      const ex = (peak - thr) * invSpan;
      bright[i] = ex * ex;
    }
  }

  const rad = Math.max(2, Math.round(optics.halationSpread * 6.5 * resScale));
  const glow = gaussianBlurPlane(bright, w, h, rad);
  const amt = (optics.halationAmount / 100) * 0.65;

  for (let i = 0; i < n; i++) {
    const gVal = glow[i] * amt;
    if (gVal <= 1e-5) continue;
    // Physically inspired warm red-orange emulsion scatter in linear space
    const rl = signedSrgbToLinear(rPlane[i]) + gVal * 1.0;
    const gl = signedSrgbToLinear(gPlane[i]) + gVal * 0.24;
    const bl = signedSrgbToLinear(bPlane[i]) + gVal * 0.05;
    const ro = signedLinearToSrgb(rl);
    const go = signedLinearToSrgb(gl);
    const bo = signedLinearToSrgb(bl);
    rPlane[i] = preserveWideGamut ? ro : clamp(ro, 0, 1);
    gPlane[i] = preserveWideGamut ? go : clamp(go, 0, 1);
    bPlane[i] = preserveWideGamut ? bo : clamp(bo, 0, 1);
  }
}

/**
 * Post-Crop Vignette + Deterministic Organic Film Grain (zero tile seams using globalYOffset & fullHeight).
 */
export function applyVignetteAndGrainCpu(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  w: number,
  h: number,
  globalYOffset: number,
  fullHeight: number,
  resScale: number,
  optics: PhotoOpticsState,
  preserveWideGamut: boolean
): void {
  const hasVig = Math.abs(optics.vignetteAmount) > 0.25;
  const hasGrain = optics.grainAmount > 0.25;
  if (!hasVig && !hasGrain) return;

  const fullH = Math.max(1, fullHeight);
  const invW = 1 / Math.max(1, w - 1);
  const invFullH = 1 / Math.max(1, fullH - 1);
  const aspect = w / fullH;
  const effSize = optics.grainSize * Math.max(0.85, resScale);

  for (let y = 0; y < h; y++) {
    const gy = y + globalYOffset;
    const v = gy * invFullH;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      let r = rPlane[i];
      let g = gPlane[i];
      let b = bPlane[i];

      if (hasVig) {
        const gain = evalVignetteGain(
          x * invW,
          v,
          aspect,
          optics.vignetteAmount,
          optics.vignetteMidpoint,
          optics.vignetteFeather,
          optics.vignetteRoundness
        );
        r *= gain;
        g *= gain;
        b *= gain;
      }

      if (hasGrain) {
        const yLum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const delta = evalFilmGrainDelta(
          x,
          gy,
          yLum,
          optics.grainAmount,
          effSize,
          optics.grainRoughness
        );
        r += delta;
        g += delta;
        b += delta;
      }

      rPlane[i] = preserveWideGamut ? r : clamp(r, 0, 1);
      gPlane[i] = preserveWideGamut ? g : clamp(g, 0, 1);
      bPlane[i] = preserveWideGamut ? b : clamp(b, 0, 1);
    }
  }
}
