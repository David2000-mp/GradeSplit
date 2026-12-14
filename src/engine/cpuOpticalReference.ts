/**
 * GradeSplitFilm — Deterministic Float32 CPU Optical Reference Engine (Apache-2.0)
 *
 * Implements bit-exact PCG32 integer PRNG and the exact linear-light equations of the
 * Stage 2 WebGL2 RGBA16F Optical Engine (Halation, 4-Level Karis Bloom, PCG32 Silver-Halide
 * Grain, Lens Optics CA / cos^4 Vignette / Diffusion / Damage).
 *
 * Serves two critical purposes:
 *   1. Deterministic golden reference for automated math & visual parity testing (GPU <-> CPU).
 *   2. Direct blueprint for Stage 3 C++17 / CUDA / OpenCL OpenFX kernels.
 */

import type { FilmGrainFormat, FilmTextureSettings } from './webglLutRenderer';

export interface FloatRgbImage {
  width: number;
  height: number;
  /** Packed RGB float32 linear data (length = width * height * 3) */
  data: Float32Array;
}

export interface Rgba8Image {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

// ============================================================================
// EXACT 32-BIT PCG32 PRNG (BIT-IDENTICAL TO GLSL uint & C++17 uint32_t)
// ============================================================================

export function pcg32Step(state: number): { nextState: number; value: number } {
  const s = (Math.imul(state >>> 0, 747796405) + 2891336453) >>> 0;
  const shift = ((s >>> 28) + 4) >>> 0;
  const xored = ((s >>> shift) ^ s) >>> 0;
  const word = Math.imul(xored, 277803737) >>> 0;
  const value = ((word >>> 22) ^ word) >>> 0;
  return { nextState: s, value };
}

export function pcg32Seed4(x: number, y: number, frameIdx: number, userSeed: number): number {
  let h = (Math.imul(x >>> 0, 374761393) ^ Math.imul(y >>> 0, 668265263)) >>> 0;
  h = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0;
  h = (h ^ Math.imul(frameIdx >>> 0, 2246822519)) >>> 0;
  h = Math.imul((h ^ (h >>> 16)) >>> 0, 2654435761) >>> 0;
  h = (h ^ Math.imul(userSeed >>> 0, 3266489917)) >>> 0;
  h = Math.imul((h ^ (h >>> 15)) >>> 0, 2246822507) >>> 0;
  const s = (h ^ (h >>> 16)) >>> 0;
  return pcg32Step(s).nextState;
}

export function pcg32Float01(stateObj: { s: number }): number {
  const r = pcg32Step(stateObj.s);
  stateObj.s = r.nextState;
  return (r.value >>> 8) / 16777216.0;
}

export function pcg32Gauss(stateObj: { s: number }): number {
  const u1 = pcg32Float01(stateObj);
  const u2 = pcg32Float01(stateObj);
  const u3 = pcg32Float01(stateObj);
  return (u1 + u2 + u3 - 1.5) * 2.0;
}

// ============================================================================
// HELPERS
// ============================================================================

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0));
  return t * t * (3 - 2 * t);
}

function luma709(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function grainPitchForStock(stock: FilmGrainFormat, sizeMul: number): number {
  const base = stock === '8mm' ? 2.2 : stock === '16mm' ? 1.55 : stock === '65mm' ? 0.68 : 1.0;
  return Math.max(0.5, base * sizeMul);
}

function sampleBilinear(img: FloatRgbImage, u: number, v: number): [number, number, number] {
  const fx = clamp(u, 0, 1) * (img.width - 1);
  const fy = clamp(v, 0, 1) * (img.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = (y0 * img.width + x0) * 3;
  const i10 = (y0 * img.width + x1) * 3;
  const i01 = (y1 * img.width + x0) * 3;
  const i11 = (y1 * img.width + x1) * 3;
  const d = img.data;

  const r =
    (d[i00] * (1 - tx) + d[i10] * tx) * (1 - ty) +
    (d[i01] * (1 - tx) + d[i11] * tx) * ty;
  const g =
    (d[i00 + 1] * (1 - tx) + d[i10 + 1] * tx) * (1 - ty) +
    (d[i01 + 1] * (1 - tx) + d[i11 + 1] * tx) * ty;
  const b =
    (d[i00 + 2] * (1 - tx) + d[i10 + 2] * tx) * (1 - ty) +
    (d[i01 + 2] * (1 - tx) + d[i11 + 2] * tx) * ty;
  return [r, g, b];
}

export function rgba8ToLinearFloat(img: Rgba8Image): FloatRgbImage {
  const data = new Float32Array(img.width * img.height * 3);
  for (let p = 0; p < img.width * img.height; p++) {
    const s = p * 4;
    const d = p * 3;
    data[d] = Math.pow(img.data[s] / 255, 2.4);
    data[d + 1] = Math.pow(img.data[s + 1] / 255, 2.4);
    data[d + 2] = Math.pow(img.data[s + 2] / 255, 2.4);
  }
  return { width: img.width, height: img.height, data };
}

export function linearFloatToRgba8(img: FloatRgbImage): Rgba8Image {
  const data = new Uint8ClampedArray(img.width * img.height * 4);
  const invG = 1 / 2.4;
  for (let p = 0; p < img.width * img.height; p++) {
    const s = p * 3;
    const d = p * 4;
    data[d] = Math.round(Math.pow(clamp01(img.data[s]), invG) * 255);
    data[d + 1] = Math.round(Math.pow(clamp01(img.data[s + 1]), invG) * 255);
    data[d + 2] = Math.round(Math.pow(clamp01(img.data[s + 2]), invG) * 255);
    data[d + 3] = 255;
  }
  return { width: img.width, height: img.height, data };
}

// ============================================================================
// 1. HALATION PASS (Linear Soft-Knee + Dual-Scale Separable Exponential PSF)
// ============================================================================

/** Halation PSF radius in half-res px; linear in width so 1080p/4K/6K look alike. Mirror of halationRadiusPx in gradesplit_optics.hpp. */
export function halationRadiusPx(w2: number, radiusNorm: number): number {
  return clamp(radiusNorm, 0.1, 2.0) * Math.max(3, w2 * 0.025);
}

export function computeCpuHalationMap(
  src: FloatRgbImage,
  threshold: number,
  radiusNorm: number
): FloatRgbImage {
  const w2 = Math.max(1, Math.floor(src.width / 2));
  const h2 = Math.max(1, Math.floor(src.height / 2));
  const extracted = new Float32Array(w2 * h2 * 3);
  const tLin = Math.pow(clamp(threshold, 0.05, 0.99), 2.4);
  const k = 0.08;

  for (let y = 0; y < h2; y++) {
    const v = (y + 0.5) / h2;
    for (let x = 0; x < w2; x++) {
      const u = (x + 0.5) / w2;
      const [r, g, b] = sampleBilinear(src, u, v);
      const Y = luma709(r, g, b);
      const gate = smoothstep(tLin - k, tLin + k, Y);
      const excess = Math.max(0, Y - tLin * 0.85);
      const scale = (gate * excess) / Math.max(Y, 1e-5);
      const o = (y * w2 + x) * 3;
      extracted[o] = r * scale;
      extracted[o + 1] = g * scale;
      extracted[o + 2] = b * scale;
    }
  }

  const radiusPx = halationRadiusPx(w2, radiusNorm);
  const sigma1 = Math.max(0.8, radiusPx * 0.35);
  const sigma2 = Math.max(1.8, radiusPx * 1.0);
  const stride = Math.max(1.0, radiusPx / 14.0);

  const blur1D = (inp: FloatRgbImage, axisX: number, axisY: number): FloatRgbImage => {
    const out = new Float32Array(inp.data.length);
    for (let y = 0; y < inp.height; y++) {
      for (let x = 0; x < inp.width; x++) {
        const u = (x + 0.5) / inp.width;
        const v = (y + 0.5) / inp.height;
        let [ar, ag, ab] = sampleBilinear(inp, u, v);
        let wSum = 1.0;
        for (let i = 1; i <= 20; i++) {
          const d = i * stride;
          const w = 0.55 * Math.exp(-d / sigma1) + 0.45 * Math.exp(-d / sigma2);
          const du = (axisX * d) / inp.width;
          const dv = (axisY * d) / inp.height;
          const [pr, pg, pb] = sampleBilinear(inp, u + du, v + dv);
          const [mr, mg, mb] = sampleBilinear(inp, u - du, v - dv);
          ar += (pr + mr) * w;
          ag += (pg + mg) * w;
          ab += (pb + mb) * w;
          wSum += 2 * w;
        }
        const o = (y * inp.width + x) * 3;
        out[o] = ar / wSum;
        out[o + 1] = ag / wSum;
        out[o + 2] = ab / wSum;
      }
    }
    return { width: inp.width, height: inp.height, data: out };
  };

  const horiz = blur1D({ width: w2, height: h2, data: extracted }, 1, 0);
  return blur1D(horiz, 0, 1);
}

// ============================================================================
// 2. BLOOM PYRAMID (Karis Anti-Flicker 4-Level Downsample + Tent Upsample)
// ============================================================================

export function computeCpuBloomMap(
  src: FloatRgbImage,
  threshold: number,
  radiusNorm: number
): { bloomMap: FloatRgbImage; mip0: FloatRgbImage } {
  const tLin = Math.pow(clamp(threshold, 0.1, 0.99), 2.4);
  const extractSoftKnee = (r: number, g: number, b: number): [number, number, number] => {
    const Y = luma709(r, g, b);
    const knee = 0.12;
    let soft = clamp(Y - tLin + knee, 0, 2 * knee);
    soft = (soft * soft) / (4 * knee + 1e-5);
    const contrib = Math.max(Math.max(0, Y - tLin), soft);
    const sc = contrib / Math.max(Y, 1e-5);
    return [r * sc, g * sc, b * sc];
  };

  // Level 0: Karis-weighted 2x2 downsample (W/2 x H/2)
  const w2 = Math.max(1, Math.floor(src.width / 2));
  const h2 = Math.max(1, Math.floor(src.height / 2));
  const mip0Data = new Float32Array(w2 * h2 * 3);
  const hx = 0.5 / src.width;
  const hy = 0.5 / src.height;
  for (let y = 0; y < h2; y++) {
    const v = (y + 0.5) / h2;
    for (let x = 0; x < w2; x++) {
      const u = (x + 0.5) / w2;
      const samples = [
        sampleBilinear(src, u - hx, v - hy),
        sampleBilinear(src, u + hx, v - hy),
        sampleBilinear(src, u - hx, v + hy),
        sampleBilinear(src, u + hx, v + hy),
      ].map(([r, g, b]) => extractSoftKnee(r, g, b));
      let sr = 0, sg = 0, sb = 0, ws = 0;
      for (const [r, g, b] of samples) {
        const w = 1 / (1 + luma709(r, g, b));
        sr += r * w;
        sg += g * w;
        sb += b * w;
        ws += w;
      }
      const o = (y * w2 + x) * 3;
      mip0Data[o] = sr / ws;
      mip0Data[o + 1] = sg / ws;
      mip0Data[o + 2] = sb / ws;
    }
  }
  const mip0: FloatRgbImage = { width: w2, height: h2, data: mip0Data };

  const downsample = (inp: FloatRgbImage): FloatRgbImage => {
    const nw = Math.max(1, Math.floor(inp.width / 2));
    const nh = Math.max(1, Math.floor(inp.height / 2));
    const out = new Float32Array(nw * nh * 3);
    const dx = 1 / inp.width;
    const dy = 1 / inp.height;
    const taps: Array<[number, number, number]> = [
      [0, 0, 0.25],
      [-dx, 0, 0.125], [dx, 0, 0.125], [0, -dy, 0.125], [0, dy, 0.125],
      [-dx, -dy, 0.0625], [dx, -dy, 0.0625], [-dx, dy, 0.0625], [dx, dy, 0.0625],
    ];
    for (let y = 0; y < nh; y++) {
      const v = (y + 0.5) / nh;
      for (let x = 0; x < nw; x++) {
        const u = (x + 0.5) / nw;
        let r = 0, g = 0, b = 0;
        for (const [ox, oy, w] of taps) {
          const [sr, sg, sb] = sampleBilinear(inp, u + ox, v + oy);
          r += sr * w;
          g += sg * w;
          b += sb * w;
        }
        const o = (y * nw + x) * 3;
        out[o] = r;
        out[o + 1] = g;
        out[o + 2] = b;
      }
    }
    return { width: nw, height: nh, data: out };
  };

  const mip1 = downsample(mip0);
  const mip2 = downsample(mip1);
  const mip3 = downsample(mip2);

  const radiusWeight = clamp(radiusNorm / 2.0, 0.15, 1.0);
  const upsample = (low: FloatRgbImage, high: FloatRgbImage): FloatRgbImage => {
    const out = new Float32Array(high.data.length);
    const spread = 0.75 + 0.65 * radiusWeight;
    const dx = spread / low.width;
    const dy = spread / low.height;
    const taps: Array<[number, number, number]> = [
      [0, 0, 4 / 16],
      [-dx, 0, 2 / 16], [dx, 0, 2 / 16], [0, -dy, 2 / 16], [0, dy, 2 / 16],
      [-dx, -dy, 1 / 16], [dx, -dy, 1 / 16], [-dx, dy, 1 / 16], [dx, dy, 1 / 16],
    ];
    for (let y = 0; y < high.height; y++) {
      const v = (y + 0.5) / high.height;
      for (let x = 0; x < high.width; x++) {
        const u = (x + 0.5) / high.width;
        let ur = 0, ug = 0, ub = 0;
        for (const [ox, oy, w] of taps) {
          const [sr, sg, sb] = sampleBilinear(low, u + ox, v + oy);
          ur += sr * w;
          ug += sg * w;
          ub += sb * w;
        }
        const o = (y * high.width + x) * 3;
        const hr = high.data[o];
        const hg = high.data[o + 1];
        const hb = high.data[o + 2];
        out[o] = (hr + ur * radiusWeight) * 0.65;
        out[o + 1] = (hg + ug * radiusWeight) * 0.65;
        out[o + 2] = (hb + ub * radiusWeight) * 0.65;
      }
    }
    return { width: high.width, height: high.height, data: out };
  };

  const up2 = upsample(mip3, mip2);
  const up1 = upsample(up2, mip1);
  const bloomMap = upsample(up1, mip0);
  return { bloomMap, mip0 };
}

// ============================================================================
// 3. FILM GRAIN PASS (Exact PCG32 Multi-Scale Clumping in Optical Density Space)
// ============================================================================

function sampleClusterLatticeCpu(
  cx: number,
  cy: number,
  frameIdx: number,
  seedSalt: number
): number {
  const x0 = Math.max(0, Math.floor(cx));
  const y0 = Math.max(0, Math.floor(cy));
  const fx = cx - Math.floor(cx);
  const fy = cy - Math.floor(cy);
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);

  const s00 = { s: pcg32Seed4(x0, y0, frameIdx, seedSalt) };
  const s10 = { s: pcg32Seed4(x0 + 1, y0, frameIdx, seedSalt) };
  const s01 = { s: pcg32Seed4(x0, y0 + 1, frameIdx, seedSalt) };
  const s11 = { s: pcg32Seed4(x0 + 1, y0 + 1, frameIdx, seedSalt) };

  const g00 = pcg32Gauss(s00);
  const g10 = pcg32Gauss(s10);
  const g01 = pcg32Gauss(s01);
  const g11 = pcg32Gauss(s11);

  const top = g00 + (g10 - g00) * ux;
  const bot = g01 + (g11 - g01) * ux;
  return top + (bot - top) * uy;
}

export function applyCpuGrainPass(src: FloatRgbImage, ft: FilmTextureSettings): FloatRgbImage {
  if (!ft.grainEnabled || ft.grain <= 0.001) {
    return { width: src.width, height: src.height, data: new Float32Array(src.data) };
  }
  const out = new Float32Array(src.data.length);
  const resScale = Math.max(0.5, src.height / 1080.0);
  const pitch = Math.max(0.5, grainPitchForStock(ft.grainStock, ft.grainSize) * resScale);
  const roughness = clamp(ft.grainRoughness ?? 0.5, 0, 1);
  const isoScale = Math.sqrt(clamp(ft.grainIso ?? 250, 50, 3200) / 250);
  const frameIdx = (ft.frameIndex >>> 0) || 1;
  const userSeed = (ft.grainSeed ?? 1337) >>> 0;
  const wCoarse = 0.28 + (0.58 - 0.28) * roughness;

  for (let y = 0; y < src.height; y++) {
    const py = y + 0.5;
    for (let x = 0; x < src.width; x++) {
      const px = x + 0.5;
      const o = (y * src.width + x) * 3;
      const rLin = Math.max(0, src.data[o]);
      const gLin = Math.max(0, src.data[o + 1]);
      const bLin = Math.max(0, src.data[o + 2]);

      const gFine = sampleClusterLatticeCpu(px / pitch, py / pitch, frameIdx, (userSeed ^ 0x9e3779b9) >>> 0);
      const gCoarse = sampleClusterLatticeCpu(px / (pitch * 2.15), py / (pitch * 2.15), frameIdx, (userSeed ^ 0x85ebca6b) >>> 0);
      const gMono = (gFine * (1 - wCoarse) + gCoarse * wCoarse) * 1.18;

      let gr = gMono;
      let gg = gMono;
      let gb = gMono;
      if (ft.grainChroma > 0.001) {
        const dp = pitch * 1.35;
        const cR = sampleClusterLatticeCpu(px / dp, py / dp, frameIdx, (userSeed ^ 0xc2b2ae35) >>> 0);
        const cG = sampleClusterLatticeCpu(px / dp, py / dp, frameIdx, (userSeed ^ 0x27d4eb2f) >>> 0);
        const cB = sampleClusterLatticeCpu(px / dp, py / dp, frameIdx, (userSeed ^ 0x165667b1) >>> 0);
        const mean = (cR + cG + cB) / 3;
        const k = ft.grainChroma * 0.72;
        gr += (cR - mean) * k;
        gg += (cG - mean) * k;
        gb += (cB - mean) * k;
      }

      const yDisp = Math.pow(clamp01(luma709(rLin, gLin, bLin)), 1 / 2.4);
      const wSh = (1 - yDisp) * (1 - yDisp) * Math.sqrt(yDisp) * 2.2 * ft.grainShadows;
      const wMid = 4 * yDisp * (1 - yDisp) * ft.grainMidtones;
      const wHi = yDisp * yDisp * Math.sqrt(1 - yDisp) * 2.0 * ft.grainHighlights;
      const zoneMod = clamp(wSh + wMid + wHi, 0, 1.35);

      const sigma = ft.grain * isoScale * zoneMod * 0.14;
      out[o] = rLin * Math.exp(clamp(gr * sigma, -0.65, 0.65));
      out[o + 1] = gLin * Math.exp(clamp(gg * sigma, -0.65, 0.65));
      out[o + 2] = bLin * Math.exp(clamp(gb * sigma, -0.65, 0.65));
    }
  }
  return { width: src.width, height: src.height, data: out };
}

// ============================================================================
// 4. LENS OPTICS PASS (Lateral CA + cos^4 Vignette + Diffusion + PCG32 Damage)
// ============================================================================

export function applyCpuOpticsPass(
  src: FloatRgbImage,
  diffuseHalf: FloatRgbImage | null,
  ft: FilmTextureSettings
): FloatRgbImage {
  const ca = ft.chromaticAberration ?? 0;
  const softFocus = ft.softFocus ?? 0;
  const hasVig = ft.vignetteEnabled && Math.abs(ft.vignetteExposure) > 0.002;
  const hasDmg = ft.damageEnabled;
  if (ca <= 0.001 && softFocus <= 0.001 && !hasVig && !hasDmg) {
    return { width: src.width, height: src.height, data: new Float32Array(src.data) };
  }

  const out = new Float32Array(src.data.length);
  const frameIdx = (ft.frameIndex >>> 0) || 1;
  const userSeed = (ft.grainSeed ?? 1337) >>> 0;
  const aspect = src.width / Math.max(1, src.height);

  let wx = 0;
  let wy = 0;
  if (hasDmg && ft.damageGateWeave > 0.001) {
    const st = { s: pcg32Seed4(17, 31, frameIdx, (userSeed ^ 0x517cc1b7) >>> 0) };
    wx = (pcg32Float01(st) - 0.5) * 0.0042 * ft.damageGateWeave;
    wy = (pcg32Float01(st) - 0.5) * 0.0032 * ft.damageGateWeave;
  }

  let flickGain = 1.0;
  if (hasDmg && ft.damageFlicker > 0.001) {
    const st = { s: pcg32Seed4(99, 13, frameIdx, (userSeed ^ 0x1b873593) >>> 0) };
    flickGain = Math.pow(2, (pcg32Float01(st) - 0.5) * 0.09 * ft.damageFlicker);
  }

  for (let y = 0; y < src.height; y++) {
    const baseV = (y + 0.5) / src.height;
    for (let x = 0; x < src.width; x++) {
      const baseU = (x + 0.5) / src.width;
      const u = clamp(baseU + wx, 0.001, 0.999);
      const v = clamp(baseV + wy, 0.001, 0.999);

      let r: number, g: number, b: number;
      if (ca > 0.001) {
        const dx = u - 0.5;
        const dy = v - 0.5;
        const r2 = dx * dx + dy * dy;
        const k = ca * 0.018;
        r = sampleBilinear(src, clamp01(u - dx * k * r2), clamp01(v - dy * k * r2))[0];
        g = sampleBilinear(src, u, v)[1];
        b = sampleBilinear(src, clamp01(u + dx * k * r2), clamp01(v + dy * k * r2))[2];
      } else {
        [r, g, b] = sampleBilinear(src, u, v);
      }
      r = Math.max(0, r);
      g = Math.max(0, g);
      b = Math.max(0, b);

      if (softFocus > 0.001 && diffuseHalf) {
        const [dr, dg, db] = sampleBilinear(diffuseHalf, u, v);
        const k = clamp01(softFocus) * 0.34;
        const hiBoost = 1 + clamp01(luma709(Math.max(0, dr), Math.max(0, dg), Math.max(0, db)) * 1.4) * 0.35;
        const blend = k * 0.55;
        r = Math.max(0, r * (1 - blend) + Math.max(0, dr) * (blend * hiBoost));
        g = Math.max(0, g * (1 - blend) + Math.max(0, dg) * (blend * hiBoost));
        b = Math.max(0, b * (1 - blend) + Math.max(0, db) * (blend * hiBoost));
      }

      if (hasVig) {
        const ddx = (u - ft.vignetteCenterX) * aspect;
        const ddy = v - ft.vignetteCenterY;
        const dist = Math.hypot(ddx, ddy) / Math.max(0.5, 0.5 * aspect);
        const feather = Math.max(0.08, ft.vignetteFeather);
        const t = clamp01((dist - ft.vignetteRadius * 0.65) / feather);
        const cosT = Math.cos(t * 1.04719755);
        const falloff = 1 - cosT * cosT * cosT * cosT;
        const gain = 1 + (Math.pow(2, ft.vignetteExposure) - 1) * clamp01(falloff * 1.0666);
        r *= gain;
        g *= gain;
        b *= gain;
      }

      if (hasDmg) {
        r *= flickGain;
        g *= flickGain;
        b *= flickGain;
        if (ft.damageAging > 0.001) {
          const a = ft.damageAging;
          r = r * (1 + 0.05 * a) + 0.004 * a;
          g = g * (1 + 0.01 * a) + 0.004 * a;
          b = b * (1 - 0.06 * a) + 0.004 * a;
        }
      }

      const o = (y * src.width + x) * 3;
      out[o] = Math.max(0, r);
      out[o + 1] = Math.max(0, g);
      out[o + 2] = Math.max(0, b);
    }
  }
  return { width: src.width, height: src.height, data: out };
}

// ============================================================================
// FULL END-TO-END DETERMINISTIC CPU OPTICAL PIPELINE
// ============================================================================

export function runCpuOpticalPipeline(
  displayRgba: Rgba8Image,
  ft: FilmTextureSettings
): Rgba8Image {
  let lin = rgba8ToLinearFloat(displayRgba);

  const halMap =
    ft.halationEnabled && ft.halation > 0.001
      ? computeCpuHalationMap(lin, ft.halationThreshold, ft.halationRadius)
      : null;

  const needBloom = (ft.bloomEnabled && ft.bloom > 0.001) || (ft.softFocus ?? 0) > 0.001;
  const bloomRes = needBloom
    ? computeCpuBloomMap(lin, ft.bloomThreshold, ft.bloomRadius)
    : null;

  // Combine Halation + Bloom in linear space with smooth shoulder above 0.90
  if (halMap || (ft.bloomEnabled && ft.bloom > 0.001 && bloomRes)) {
    const combined = new Float32Array(lin.data.length);
    const sG = clamp(0.26 + ft.halationHue * 0.35, 0.06, 0.62);
    const sB = clamp(0.04 + ft.halationHue * 0.08, 0.0, 0.16);
    const halGain = ft.halation * ft.halationAmplification * 0.85;

    let tR = 1 + 0.18 * ft.bloomWarmth;
    let tG = 1 + 0.04 * ft.bloomWarmth;
    let tB = 1 - 0.18 * ft.bloomWarmth;
    const normL = Math.max(0.2, 0.2126 * tR + 0.7152 * tG + 0.0722 * tB);
    tR /= normL;
    tG /= normL;
    tB /= normL;
    const blmGain = ft.bloom * 0.68;

    const softShoulder = (v: number): number =>
      v <= 0.9 ? v : 0.9 + (0.1 * (v - 0.9)) / (v - 0.9 + 0.1);

    for (let y = 0; y < lin.height; y++) {
      const v = (y + 0.5) / lin.height;
      for (let x = 0; x < lin.width; x++) {
        const u = (x + 0.5) / lin.width;
        const o = (y * lin.width + x) * 3;
        let r = lin.data[o];
        let g = lin.data[o + 1];
        let b = lin.data[o + 2];

        if (halMap) {
          const [hr, hg, hb] = sampleBilinear(halMap, u, v);
          const hE = 0.45 * hr + 0.40 * hg + 0.15 * hb;
          r += (hE * 0.65 + hr * 0.35) * 1.0 * halGain;
          g += (hE * 0.65 + hg * 0.35) * sG * halGain;
          b += (hE * 0.65 + hb * 0.35) * sB * halGain;
        }
        if (ft.bloomEnabled && ft.bloom > 0.001 && bloomRes) {
          const [br, bg, bb] = sampleBilinear(bloomRes.bloomMap, u, v);
          r += br * tR * blmGain;
          g += bg * tG * blmGain;
          b += bb * tB * blmGain;
        }
        combined[o] = softShoulder(Math.max(0, r));
        combined[o + 1] = softShoulder(Math.max(0, g));
        combined[o + 2] = softShoulder(Math.max(0, b));
      }
    }
    lin = { width: lin.width, height: lin.height, data: combined };
  }

  // Pass 3: Lens Optics
  lin = applyCpuOpticsPass(lin, bloomRes?.mip0 ?? null, ft);

  // Pass 4: PCG32 Silver-Halide Film Grain
  lin = applyCpuGrainPass(lin, ft);

  return linearFloatToRgba8(lin);
}
