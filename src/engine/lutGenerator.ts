import { applyPrintFilmToLut, PrintFilmSettings } from './photochemicalEngine';
import { LoadedStill, NormalizedROI } from '../types';
import { oklabToGamutMappedRgb01 } from './oklabEngine';
import {
  buildSemanticTransferPlan,
  ChromaticSeparationConfig,
  DEFAULT_CHROMATIC_SEPARATION,
  evaluateSemanticTransferOklab,
  extractSemanticProfileFromRgba,
  SemanticSceneProfile,
} from './semanticColorEngine';

/**
 * Cinema-grade 3D LUT Match Engine for DaVinci Resolve end-of-tree finishing nodes.
 *
 * Semantic Perceptual OKLab / OKLCh Pipeline (v2.7+):
 * 1. Fast Local 8-Region Semantic Classification (skin, vegetation, earth, sky, water, shadows, highlights, neutrals)
 * 2. Smooth Monotonic OKLab Quantile Tone-Curve Matching with Shadow Detail Preservation
 * 3. Per-Region OKLCh Hue / Chroma / Luminance Transfer (only transfers shared semantic regions — no global MKL yellow wash!)
 * 4. Neutral-Axis 5-Band OKLab Split-Toning (clean cool/neutral shadows, subtle midtones, controlled highlights)
 * 5. Original-Pixel Skin-Tone Integrity Cone + Luminance-Aware Adaptive Chroma Limiter + Subtractive Film Density
 * 6. Exact OKLab Hue/Lightness-Preserving Gamut Mapping + 3D Lattice Smoothing
 *
 * Legacy CIE Lab MKL compiler (`compileLegacyLabMatchLut3D`) is preserved for A/B regression benchmarks.
 */

export interface LutMatchSettings {
  strength: number; // 0 to 1 global mix
  lumaWeight: number; // 0 to 1 (0 = pure color/trim LUT, 1 = full exposure/contrast curve match)
  colorMatrixWeight: number; // 0 to 1 (semantic chroma alignment weight)
  splitToneWeight: number; // 0 to 1 (5-band neutral Lift/Gamma/Gain cast transfer)
  hueTrimWeight: number; // 0 to 1 (semantic per-region Hue/Sat/Lum refinement)
  skinProtection: number; // 0 to 1 (protects skin-tone cone from harsh hue shifts)
  smoothPasses: number; // 0, 1, or 2 3D lattice smoothing passes
  cubeSize: 33 | 65; // 33 = Resolve standard, 65 = Mastering ultra-precision
  useAllGalleryRefs: boolean; // fuse all REF_* stills in gallery into a Master Look target
  chromaticSeparation?: Partial<ChromaticSeparationConfig>; // optional chromatic separation targets
  printFilm?: PrintFilmSettings | null; // optional real print (Resolve Film Looks) appended after the match
}

export const DEFAULT_LUT_SETTINGS: LutMatchSettings = {
  strength: 0.85,
  lumaWeight: 0.55,
  colorMatrixWeight: 0.9,
  splitToneWeight: 0.85,
  hueTrimWeight: 0.65,
  skinProtection: 0.7,
  smoothPasses: 1,
  cubeSize: 33,
  useAllGalleryRefs: false,
};

export interface CompiledLut3D {
  size: number;
  data: Float32Array; // length = size^3 * 3, order: R fastest, then G, then B
}

// --- Color Space Conversions (Rec.709 / sRGB <-> CIE Lab D65) ---

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308
    ? 12.92 * clamped
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function rgb01ToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  let x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  let y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  let z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;

  const eps = 216 / 24389;
  const k = 903.3;

  x = x > eps ? Math.cbrt(x) : (k * x + 16) / 116;
  y = y > eps ? Math.cbrt(y) : (k * y + 16) / 116;
  z = z > eps ? Math.cbrt(z) : (k * z + 16) / 116;

  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function labToLinearRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const eps = 216 / 24389;
  const k = 903.3;

  const xr = fx * fx * fx > eps ? fx * fx * fx : (116 * fx - 16) / k;
  const yr = L > k * eps ? Math.pow((L + 16) / 116, 3) : L / k;
  const zr = fz * fz * fz > eps ? fz * fz * fz : (116 * fz - 16) / k;

  const X = xr * 0.95047;
  const Y = yr;
  const Z = zr * 1.08883;

  return [
    X * 3.2404542 + Y * -1.5371385 + Z * -0.4985314,
    X * -0.969266 + Y * 1.8760108 + Z * 0.041556,
    X * 0.0556434 + Y * -0.2040259 + Z * 1.0572252,
  ];
}

/**
 * Hue-preserving soft gamut mapping:
 * If Lab -> Linear RGB falls outside [0, 1], smoothly desaturates (shrinks a*, b* toward 0)
 * at fixed L* using binary search so hues never clip into harsh neon edges in Resolve.
 */
function labToGamutMappedRgb01(L: number, a: number, b: number): [number, number, number] {
  const Lc = Math.max(0, Math.min(100, L));
  const [r0, g0, b0] = labToLinearRgb(Lc, a, b);
  if (r0 >= 0 && r0 <= 1 && g0 >= 0 && g0 <= 1 && b0 >= 0 && b0 <= 1) {
    return [linearToSrgb(r0), linearToSrgb(g0), linearToSrgb(b0)];
  }

  // Binary search maximum chroma scale t in [0, 1] that stays inside Rec.709 gamut
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 8; iter++) {
    const mid = (lo + hi) * 0.5;
    const [rm, gm, bm] = labToLinearRgb(Lc, a * mid, b * mid);
    if (rm >= -0.001 && rm <= 1.001 && gm >= -0.001 && gm <= 1.001 && bm >= -0.001 && bm <= 1.001) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  // Soft knee blend so near-boundary transition stays ultra-smooth
  const t = lo * 0.96;
  const [rf, gf, bf] = labToLinearRgb(Lc, a * t, b * t);
  return [linearToSrgb(rf), linearToSrgb(gf), linearToSrgb(bf)];
}

// --- Statistical Extraction ---

const QUANTILE_PROBS = [0.01, 0.05, 0.15, 0.30, 0.50, 0.70, 0.85, 0.95, 0.99];
const SPLIT_CENTERS = [10, 30, 50, 70, 90];
const HUE_CENTERS_DEG = [28, 82, 142, 205, 266, 328]; // Red/Skin, Amber/Yellow, Green, Cyan, Blue, Magenta

interface RichColorStats {
  lQuantiles: number[]; // 9 monotonic quantile L* anchors
  meanL: number;
  meanA: number;
  meanB: number;
  covAA: number;
  covAB: number;
  covBB: number;
  // 5-band neutral-axis tint
  bandA: number[];
  bandB: number[];
  // 6-vector hue stats
  hueAngleDeg: number[];
  hueMeanC: number[];
  huePresent: boolean[];
}

function angularDiffDeg(a: number, b: number): number {
  let d = ((a - b + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

const richStatsCache = new Map<string, RichColorStats>();
const semanticProfileCache = new Map<string, SemanticSceneProfile>();

export interface RgbaBuffer {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

function readStillToRgba(still: LoadedStill, roi?: NormalizedROI | null, maxDim = 200): RgbaBuffer {
  const sx = roi ? Math.max(0, Math.floor(roi.x * still.width)) : 0;
  const sy = roi ? Math.max(0, Math.floor(roi.y * still.height)) : 0;
  const sw = roi ? Math.max(8, Math.min(still.width - sx, Math.ceil(roi.w * still.width))) : still.width;
  const sh = roi ? Math.max(8, Math.min(still.height - sy, Math.ceil(roi.h * still.height))) : still.height;

  const scale = Math.min(1, maxDim / Math.max(1, sw, sh));
  const w = Math.max(16, Math.round(sw * scale));
  const h = Math.max(16, Math.round(sh * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(still.source, sx, sy, sw, sh, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  c.width = 0;
  c.height = 0;
  return { data, width: w, height: h };
}

export function extractSemanticProfileFromStills(
  stills: LoadedStill[],
  roi?: NormalizedROI | null
): SemanticSceneProfile {
  const roiKey = roi ? `@${roi.x.toFixed(2)},${roi.y.toFixed(2)},${roi.w.toFixed(2)},${roi.h.toFixed(2)}` : '';
  const cacheKey = stills.map((s) => s.id).sort().join('|') + roiKey;
  const cached = semanticProfileCache.get(cacheKey);
  if (cached) return cached;

  const buffers = stills.map((st) => readStillToRgba(st, roi, 200));
  let profile: SemanticSceneProfile;
  if (buffers.length === 1) {
    profile = extractSemanticProfileFromRgba(buffers[0].data, buffers[0].width, buffers[0].height);
  } else {
    // Concatenate multi-reference RGBA buffers vertically into a single composite strip
    const maxW = Math.max(...buffers.map((b) => b.width));
    const totalH = buffers.reduce((acc, b) => acc + b.height, 0);
    const merged = new Uint8ClampedArray(maxW * totalH * 4);
    let yOff = 0;
    for (const buf of buffers) {
      for (let y = 0; y < buf.height; y++) {
        const srcOff = y * buf.width * 4;
        const dstOff = (yOff + y) * maxW * 4;
        merged.set(buf.data.subarray(srcOff, srcOff + buf.width * 4), dstOff);
      }
      yOff += buf.height;
    }
    profile = extractSemanticProfileFromRgba(merged, maxW, totalH);
  }

  if (semanticProfileCache.size > 48) {
    semanticProfileCache.clear();
  }
  semanticProfileCache.set(cacheKey, profile);
  return profile;
}

function extractRichStatsFromRgbaBuffers(buffers: RgbaBuffer[]): RichColorStats {
  const allL: number[] = [];
  const allA: number[] = [];
  const allB: number[] = [];

  const bandSumA = new Float64Array(5);
  const bandSumB = new Float64Array(5);
  const bandW = new Float64Array(5);

  const hueSin = new Float64Array(6);
  const hueCos = new Float64Array(6);
  const hueC = new Float64Array(6);
  const hueCount = new Float64Array(6);

  let totalPixels = 0;

  for (const buf of buffers) {
    const data = buf.data;
    const n = buf.width * buf.height;
    totalPixels += n;

    for (let i = 0; i < n; i++) {
      const idx = i * 4;
      const [L, a, b] = rgb01ToLab(data[idx] / 255, data[idx + 1] / 255, data[idx + 2] / 255);
      allL.push(L);
      allA.push(a);
      allB.push(b);

      const chroma = Math.hypot(a, b);
      // Soft neutral-axis weighting (peaks at low chroma so split-toning isn't hijacked by bright clothes)
      const neutralWeight = Math.exp(-((chroma / 24) ** 2));
      for (let bi = 0; bi < 5; bi++) {
        const dL = (L - SPLIT_CENTERS[bi]) / 16;
        const wBand = neutralWeight * Math.exp(-0.5 * dL * dL);
        bandSumA[bi] += a * wBand;
        bandSumB[bi] += b * wBand;
        bandW[bi] += wBand;
      }

      // 6-vector hue statistics
      if (chroma >= 9 && L >= 8 && L <= 95) {
        let hDeg = (Math.atan2(b, a) * 180) / Math.PI;
        if (hDeg < 0) hDeg += 360;
        for (let hi = 0; hi < 6; hi++) {
          const dist = Math.abs(angularDiffDeg(hDeg, HUE_CENTERS_DEG[hi]));
          if (dist <= 34) {
            const wH = Math.exp(-0.5 * (dist / 18) ** 2) * (chroma / 30);
            const rad = (hDeg * Math.PI) / 180;
            hueSin[hi] += Math.sin(rad) * wH;
            hueCos[hi] += Math.cos(rad) * wH;
            hueC[hi] += chroma * wH;
            hueCount[hi] += wH;
          }
        }
      }
    }
  }

  const n = Math.max(1, allL.length);
  let meanL = 0, meanA = 0, meanB = 0;
  for (let i = 0; i < n; i++) {
    meanL += allL[i];
    meanA += allA[i];
    meanB += allB[i];
  }
  meanL /= n;
  meanA /= n;
  meanB /= n;

  let covAA = 0, covAB = 0, covBB = 0;
  for (let i = 0; i < n; i++) {
    const da = allA[i] - meanA;
    const db = allB[i] - meanB;
    covAA += da * da;
    covAB += da * db;
    covBB += db * db;
  }
  covAA /= n;
  covAB /= n;
  covBB /= n;

  const sortedL = [...allL].sort((a, b) => a - b);
  const lQuantiles = QUANTILE_PROBS.map((p) => sortedL[Math.min(n - 1, Math.floor(p * n))]);

  const bandA = Array.from({ length: 5 }, (_, i) => (bandW[i] > 5 ? bandSumA[i] / bandW[i] : meanA));
  const bandB = Array.from({ length: 5 }, (_, i) => (bandW[i] > 5 ? bandSumB[i] / bandW[i] : meanB));

  const minHueWeight = totalPixels * 0.004;
  const huePresent: boolean[] = [];
  const hueAngleDeg: number[] = [];
  const hueMeanC: number[] = [];

  for (let hi = 0; hi < 6; hi++) {
    const ok = hueCount[hi] >= minHueWeight;
    huePresent.push(ok);
    if (ok) {
      let deg = (Math.atan2(hueSin[hi], hueCos[hi]) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      hueAngleDeg.push(deg);
      hueMeanC.push(hueC[hi] / hueCount[hi]);
    } else {
      hueAngleDeg.push(HUE_CENTERS_DEG[hi]);
      hueMeanC.push(15);
    }
  }

  return {
    lQuantiles,
    meanL,
    meanA,
    meanB,
    covAA,
    covAB,
    covBB,
    bandA,
    bandB,
    hueAngleDeg,
    hueMeanC,
    huePresent,
  };
}

function extractRichStatsFromStills(
  stills: LoadedStill[],
  roi?: NormalizedROI | null
): RichColorStats {
  const roiKey = roi ? `@${roi.x.toFixed(2)},${roi.y.toFixed(2)},${roi.w.toFixed(2)},${roi.h.toFixed(2)}` : '';
  const cacheKey = stills.map((s) => s.id).sort().join('|') + roiKey;
  const cached = richStatsCache.get(cacheKey);
  if (cached) return cached;

  const buffers = stills.map((st) => readStillToRgba(st, roi, 200));
  const result = extractRichStatsFromRgbaBuffers(buffers);
  if (richStatsCache.size > 48) {
    richStatsCache.clear();
  }
  richStatsCache.set(cacheKey, result);
  return result;
}

// --- 2x2 Symmetric Matrix Helpers for Monge-Kantorovich Optimal Transport ---

type Mat2 = [number, number, number, number]; // [m00, m01, m10, m11]

function mulMat2(A: Mat2, B: Mat2): Mat2 {
  return [
    A[0] * B[0] + A[1] * B[2],
    A[0] * B[1] + A[1] * B[3],
    A[2] * B[0] + A[3] * B[2],
    A[2] * B[1] + A[3] * B[3],
  ];
}

/**
 * Computes symmetric 2x2 matrix power M^p via exact closed-form eigendecomposition.
 */
function symMat2Pow(a: number, b: number, d: number, p: number): Mat2 {
  const tr = a + d;
  const diff = a - d;
  const disc = Math.sqrt(Math.max(0, diff * diff + 4 * b * b));
  const l1 = Math.max(1e-4, 0.5 * (tr + disc));
  const l2 = Math.max(1e-4, 0.5 * (tr - disc));

  if (disc < 1e-6) {
    const v = Math.pow(l1, p);
    return [v, 0, 0, v];
  }

  // Unit eigenvector for l1
  let vx: number, vy: number;
  if (Math.abs(b) > 1e-7) {
    vx = l1 - d;
    vy = b;
  } else if (a >= d) {
    vx = 1;
    vy = 0;
  } else {
    vx = 0;
    vy = 1;
  }
  const norm = Math.hypot(vx, vy) || 1;
  vx /= norm;
  vy /= norm;
  const ux = -vy;
  const uy = vx;

  const p1 = Math.pow(l1, p);
  const p2 = Math.pow(l2, p);

  return [
    p1 * vx * vx + p2 * ux * ux,
    p1 * vx * vy + p2 * ux * uy,
    p1 * vx * vy + p2 * ux * uy,
    p1 * vy * vy + p2 * uy * uy,
  ];
}

/**
 * Closed-form regularized 2x2 Optimal Transport matrix T mapping Cov(src) -> Cov(tgt).
 * Smoothly aligns both chroma scale AND color-harmony axes without artifacts.
 */
function computeOptimalTransport2x2(src: RichColorStats, tgt: RichColorStats): Mat2 {
  const reg = 65; // Strong ridge damping guarantees clean, filmic chroma shifts on overcast/flat shots
  const sAA = src.covAA + reg;
  const sAB = src.covAB;
  const sBB = src.covBB + reg;

  const tAA = tgt.covAA + reg;
  const tAB = tgt.covAB;
  const tBB = tgt.covBB + reg;

  const S_half = symMat2Pow(sAA, sAB, sBB, 0.5);
  const S_negHalf = symMat2Pow(sAA, sAB, sBB, -0.5);
  const T_cov: Mat2 = [tAA, tAB, tAB, tBB];

  // Inner = S^(1/2) * T * S^(1/2) (symmetric)
  const inner = mulMat2(mulMat2(S_half, T_cov), S_half);
  const innerHalf = symMat2Pow(inner[0], 0.5 * (inner[1] + inner[2]), inner[3], 0.5);

  // MKL transform: M = S^(-1/2) * (S^(1/2) T S^(1/2))^(1/2) * S^(-1/2)
  const M = mulMat2(mulMat2(S_negHalf, innerHalf), S_negHalf);

  // Clamp eigenvalues of M into refined cinema range [0.72, 1.28] — prevents harsh neon/muddy color twists!
  const mSymB = 0.5 * (M[1] + M[2]);
  const tr = M[0] + M[3];
  const diff = M[0] - M[3];
  const disc = Math.sqrt(Math.max(0, diff * diff + 4 * mSymB * mSymB));
  const e1 = Math.max(0.72, Math.min(1.28, 0.5 * (tr + disc)));
  const e2 = Math.max(0.72, Math.min(1.28, 0.5 * (tr - disc)));

  if (disc < 1e-6) return [e1, 0, 0, e1];

  let vx = Math.abs(mSymB) > 1e-7 ? 0.5 * (tr + disc) - M[3] : M[0] >= M[3] ? 1 : 0;
  let vy = Math.abs(mSymB) > 1e-7 ? mSymB : M[0] >= M[3] ? 0 : 1;
  const norm = Math.hypot(vx, vy) || 1;
  vx /= norm;
  vy /= norm;
  const ux = -vy;
  const uy = vx;

  return [
    e1 * vx * vx + e2 * ux * ux,
    e1 * vx * vy + e2 * ux * uy,
    e1 * vx * vy + e2 * ux * uy,
    e1 * vy * vy + e2 * uy * uy,
  ];
}

/**
 * Builds a 101-point smooth monotonic luminance transfer LUT (L* 0..100 -> L* 0..100)
 * matching source quantiles to target quantiles with clamped filmic shifts so
 * bright overcast skies never collapse into muddy dark midtones!
 */
function buildSmoothLumaCurve(srcQ: number[], tgtQ: number[]): Float32Array {
  const blackShift = Math.max(-8, Math.min(8, tgtQ[0] - srcQ[0]));
  const whiteShift = Math.max(-6, Math.min(4, tgtQ[tgtQ.length - 1] - srcQ[srcQ.length - 1]));

  // Clamp per-quantile shift so different scenes (e.g. bright sky ref vs shaded forest clip)
  // NEVER blow out leaves/smoke to clipped white or crush shadows harshly!
  const clampedTgtQ = tgtQ.map((tq, i) => {
    const sq = srcQ[i];
    const maxLift = sq > 62 ? 5.5 : 9.5;
    const maxPull = sq > 74 ? 6.5 : 10.5;
    const rawDelta = (tq - sq) * 0.72;
    const delta = Math.max(-maxPull, Math.min(maxLift, rawDelta));
    return Math.max(0, Math.min(97.5, sq + delta));
  });

  const xs = [0, ...srcQ, 100];
  const ys = [
    Math.max(0, Math.min(12, 0 + blackShift * 0.42)),
    ...clampedTgtQ,
    Math.min(100, Math.max(90, 100 + whiteShift * 0.4)),
  ];

  // Enforce strict monotonicity and gentle filmic slope [0.68, 1.38] (prevents highlight clipping!)
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] <= xs[i - 1] + 0.5) xs[i] = xs[i - 1] + 0.5;
    const dx = xs[i] - xs[i - 1];
    const minY = ys[i - 1] + dx * 0.68;
    const maxY = ys[i - 1] + dx * 1.38;
    ys[i] = Math.max(minY, Math.min(maxY, ys[i]));
  }

  // Evaluate piecewise linear into 101-sample table, then apply Gaussian smoothing
  const raw = new Float32Array(101);
  for (let L = 0; L <= 100; L++) {
    let seg = 0;
    while (seg < xs.length - 2 && L > xs[seg + 1]) seg++;
    const t = Math.max(0, Math.min(1, (L - xs[seg]) / Math.max(1e-4, xs[seg + 1] - xs[seg])));
    raw[L] = ys[seg] + t * (ys[seg + 1] - ys[seg]);
  }

  const smooth = new Float32Array(101);
  for (let L = 0; L <= 100; L++) {
    let sum = 0;
    let wSum = 0;
    for (let k = -6; k <= 6; k++) {
      const idx = Math.max(0, Math.min(100, L + k));
      const w = Math.exp(-0.5 * (k / 2.8) ** 2);
      sum += raw[idx] * w;
      wSum += w;
    }
    smooth[L] = Math.max(0, Math.min(100, sum / wSum));
  }
  return smooth;
}

function sampleCurve(curve: Float32Array, L: number): number {
  const c = Math.max(0, Math.min(100, L));
  const i0 = Math.floor(c);
  const i1 = Math.min(100, i0 + 1);
  const f = c - i0;
  return curve[i0] * (1 - f) + curve[i1] * f;
}

/**
 * 3D lattice Laplacian smoothing pass (keeps cube boundaries anchored cleanly).
 * Eliminates any micro-banding when DaVinci Resolve performs tetrahedral interpolation.
 */
function smoothLut3D(data: Float32Array, size: number, alpha = 0.16): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer(data.length * 4));
  out.set(data);
  const strideG = size;
  const strideB = size * size;

  for (let b = 1; b < size - 1; b++) {
    for (let g = 1; g < size - 1; g++) {
      for (let r = 1; r < size - 1; r++) {
        const i = (b * strideB + g * strideG + r) * 3;
        const n1 = i - 3;
        const n2 = i + 3;
        const n3 = i - strideG * 3;
        const n4 = i + strideG * 3;
        const n5 = i - strideB * 3;
        const n6 = i + strideB * 3;

        for (let ch = 0; ch < 3; ch++) {
          const avg =
            (data[n1 + ch] +
              data[n2 + ch] +
              data[n3 + ch] +
              data[n4 + ch] +
              data[n5 + ch] +
              data[n6 + ch]) /
            6;
          out[i + ch] = data[i + ch] * (1 - alpha) + avg * alpha;
        }
      }
    }
  }
  return out;
}

/**
 * Internal Legacy CIE Lab MKL 3D LUT compiler (preserved for A/B regression benchmarks).
 */
function compileLegacyLabMatchLutFromStats(
  src: RichColorStats,
  tgt: RichColorStats,
  settings: LutMatchSettings,
  size: number
): CompiledLut3D {
  // Stage 1: Smooth quantile luminance curve
  const lumaCurve = buildSmoothLumaCurve(src.lQuantiles, tgt.lQuantiles);

  // Stage 2: Regularized 2x2 Optimal Transport chroma matrix
  const M = computeOptimalTransport2x2(src, tgt);

  // Stage 3: 5-band neutral-axis split-toning deltas
  const srcNeutralA = src.bandA[1] * 0.3 + src.bandA[2] * 0.45 + src.bandA[3] * 0.25;
  const tgtNeutralA = tgt.bandA[1] * 0.3 + tgt.bandA[2] * 0.45 + tgt.bandA[3] * 0.25;
  const srcNeutralB = src.bandB[1] * 0.3 + src.bandB[2] * 0.45 + src.bandB[3] * 0.25;
  const tgtNeutralB = tgt.bandB[1] * 0.3 + tgt.bandB[2] * 0.45 + tgt.bandB[3] * 0.25;

  const rawGlobalDeltaA = tgtNeutralA - srcNeutralA;
  const rawGlobalDeltaB = tgtNeutralB - srcNeutralB;
  const clampedGlobalDeltaA = Math.max(-5.5, Math.min(5.5, rawGlobalDeltaA));
  const clampedGlobalDeltaB = Math.max(-10, Math.min(10, rawGlobalDeltaB));

  const bandDeltaA = Array.from({ length: 5 }, (_, i) => {
    const rawShift = tgt.bandA[i] - src.bandA[i];
    return Math.max(-5.0, Math.min(5.0, rawShift - clampedGlobalDeltaA * settings.colorMatrixWeight));
  });
  const bandDeltaB = Array.from({ length: 5 }, (_, i) => {
    const rawShift = tgt.bandB[i] - src.bandB[i];
    return Math.max(-8.5, Math.min(8.5, rawShift - clampedGlobalDeltaB * settings.colorMatrixWeight));
  });

  // Stage 4: 6-vector Hue-vs-Hue & Hue-vs-Sat deltas (ONLY on shared hues!)
  const hueRotDeg = new Float64Array(6);
  const hueSatRatio = new Float64Array(6).fill(1);
  for (let hi = 0; hi < 6; hi++) {
    if (src.huePresent[hi] && tgt.huePresent[hi]) {
      const rot = angularDiffDeg(tgt.hueAngleDeg[hi], src.hueAngleDeg[hi]);
      hueRotDeg[hi] = Math.max(-22, Math.min(22, rot * 0.55));
      hueSatRatio[hi] = Math.max(0.72, Math.min(1.38, tgt.hueMeanC[hi] / Math.max(8, src.hueMeanC[hi])));
    }
  }

  let data = new Float32Array(size * size * size * 3);
  let ptr = 0;

  for (let bi = 0; bi < size; bi++) {
    const bIn = bi / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const gIn = gi / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const rIn = ri / (size - 1);

        const [L, a, b] = rgb01ToLab(rIn, gIn, bIn);
        const origChroma = Math.hypot(a, b);

        const hiProtect =
          L <= 68 ? 1.0 : Math.max(0.16, 1.0 - Math.pow((L - 68) / 32, 1.35) * 0.84);
        const loProtect = L >= 12 ? 1.0 : Math.max(0.2, L / 12);
        const lumaEnvelope = hiProtect * loProtect;
        const neutralGuard = 0.42 + 0.58 * Math.min(1, origChroma / 14);

        const LCurve = sampleCurve(lumaCurve, L);
        const LTarget = L + (LCurve - L) * settings.lumaWeight;

        const da = a - srcNeutralA;
        const db = b - srcNeutralB;
        const meanScale = lumaEnvelope * neutralGuard;
        const aMkl = M[0] * da + M[1] * db + srcNeutralA + clampedGlobalDeltaA * meanScale;
        const bMkl = M[2] * da + M[3] * db + srcNeutralB + clampedGlobalDeltaB * meanScale;
        let aCur = a + (aMkl - a) * settings.colorMatrixWeight * lumaEnvelope;
        let bCur = b + (bMkl - b) * settings.colorMatrixWeight * lumaEnvelope;

        if (settings.splitToneWeight > 0) {
          let shiftA = 0;
          let shiftB = 0;
          let wSum = 0;
          for (let k = 0; k < 5; k++) {
            const dist = (L - SPLIT_CENTERS[k]) / 18;
            const w = Math.exp(-0.5 * dist * dist);
            shiftA += bandDeltaA[k] * w;
            shiftB += bandDeltaB[k] * w;
            wSum += w;
          }
          const endTaper = Math.pow(Math.sin(Math.max(0, Math.min(1, L / 100)) * Math.PI), 1.35);
          const spWeight = settings.splitToneWeight * endTaper * hiProtect;
          aCur += (shiftA / Math.max(1e-4, wSum)) * spWeight;
          bCur += (shiftB / Math.max(1e-4, wSum)) * spWeight;
        }

        const chroma = Math.hypot(aCur, bCur);
        if (settings.hueTrimWeight > 0 && chroma > 5) {
          let hDeg = (Math.atan2(bCur, aCur) * 180) / Math.PI;
          if (hDeg < 0) hDeg += 360;

          let rotSum = 0;
          let satLogSum = 0;
          let wSum = 0;
          for (let hi = 0; hi < 6; hi++) {
            const dist = angularDiffDeg(hDeg, HUE_CENTERS_DEG[hi]);
            const w = Math.exp(-0.5 * (dist / 24) ** 2);
            rotSum += hueRotDeg[hi] * w;
            satLogSum += Math.log(hueSatRatio[hi]) * w;
            wSum += w;
          }

          const chromaFade = Math.min(1, (chroma - 5) / 14);
          const rotRad = ((rotSum / Math.max(1e-4, wSum)) * settings.hueTrimWeight * chromaFade * Math.PI) / 180;
          const satMul = Math.exp((satLogSum / Math.max(1e-4, wSum)) * settings.hueTrimWeight * chromaFade * 0.55);

          const cosR = Math.cos(rotRad);
          const sinR = Math.sin(rotRad);
          const aRot = (aCur * cosR - bCur * sinR) * satMul;
          const bRot = (aCur * sinR + bCur * cosR) * satMul;
          aCur = aRot;
          bCur = bRot;
        }

        let effectiveColorStrength = settings.strength;
        if (settings.skinProtection > 0 && chroma >= 9 && chroma <= 44 && L >= 22 && L <= 84) {
          let origHue = (Math.atan2(b, a) * 180) / Math.PI;
          if (origHue < 0) origHue += 360;
          const skinHueDist = Math.abs(angularDiffDeg(origHue, 40));
          if (skinHueDist < 28) {
            const skinCone = Math.exp(-0.5 * (skinHueDist / 13) ** 2) * Math.exp(-0.5 * ((chroma - 22) / 14) ** 2);
            effectiveColorStrength = settings.strength * (1 - settings.skinProtection * skinCone * 0.65);
          }
        }

        const LFinal = L + (LTarget - L) * settings.strength;
        const aFinal = a + (aCur - a) * effectiveColorStrength;
        const bFinal = b + (bCur - b) * effectiveColorStrength;

        const [rOut, gOut, bOut] = labToGamutMappedRgb01(LFinal, aFinal, bFinal);
        data[ptr++] = rOut;
        data[ptr++] = gOut;
        data[ptr++] = bOut;
      }
    }
  }

  for (let pass = 0; pass < settings.smoothPasses; pass++) {
    data = smoothLut3D(data, size, 0.16);
  }

  return { size, data };
}

/**
 * Legacy CIE Lab MKL 3D LUT compiler (Browser LoadedStill wrapper, kept for A/B diagnostics).
 */
export function compileLegacyLabMatchLut3D(
  sourceStill: LoadedStill,
  targetStills: LoadedStill[],
  settings: LutMatchSettings,
  overrideSize?: number,
  roi?: NormalizedROI | null
): CompiledLut3D {
  const size = overrideSize ?? settings.cubeSize;
  const src = extractRichStatsFromStills([sourceStill], roi);
  const tgt = extractRichStatsFromStills(targetStills, roi);
  return compileLegacyLabMatchLutFromStats(src, tgt, settings, size);
}

/**
 * Legacy CIE Lab MKL 3D LUT compiler (Headless RGBA wrapper for automated Node benchmarks).
 */
export function compileLegacyLabMatchLutFromRgba(
  srcBuf: RgbaBuffer,
  tgtBufs: RgbaBuffer[],
  settings: LutMatchSettings,
  overrideSize?: number
): CompiledLut3D {
  const size = overrideSize ?? settings.cubeSize;
  const src = extractRichStatsFromRgbaBuffers([srcBuf]);
  const tgt = extractRichStatsFromRgbaBuffers(tgtBufs);
  return compileLegacyLabMatchLutFromStats(src, tgt, settings, size);
}

/**
 * Core Semantic Perceptual OKLab / OKLCh 3D LUT Compiler.
 * Preserves semantic chromatic identity (foliage, skin, earth, clean shadows, neutrals)
 * while transferring tonal character and harmonious regional color relationships.
 */
export function compileSemanticMatchLutFromProfiles(
  srcProfile: SemanticSceneProfile,
  tgtProfile: SemanticSceneProfile,
  settings: LutMatchSettings,
  size: number
): CompiledLut3D {
  const separation: ChromaticSeparationConfig = {
    ...DEFAULT_CHROMATIC_SEPARATION,
    ...(settings.chromaticSeparation ?? {}),
  };
  const plan = buildSemanticTransferPlan(srcProfile, tgtProfile, separation);
  const weights = {
    strength: settings.strength,
    lumaWeight: settings.lumaWeight,
    colorWeight: settings.colorMatrixWeight,
    splitToneWeight: settings.splitToneWeight,
    hueTrimWeight: settings.hueTrimWeight,
    skinProtection: settings.skinProtection,
  };

  let data = new Float32Array(size * size * size * 3);
  let ptr = 0;

  for (let bi = 0; bi < size; bi++) {
    const bIn = bi / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const gIn = gi / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const rIn = ri / (size - 1);
        const [okL, okA, okB] = evaluateSemanticTransferOklab(rIn, gIn, bIn, plan, weights);
        const [rOut, gOut, bOut] = oklabToGamutMappedRgb01(okL, okA, okB);
        data[ptr++] = rOut;
        data[ptr++] = gOut;
        data[ptr++] = bOut;
      }
    }
  }

  for (let pass = 0; pass < settings.smoothPasses; pass++) {
    data = smoothLut3D(data, size, 0.14);
  }

  return { size, data };
}

/**
 * Headless Semantic Perceptual OKLab/OKLCh 3D LUT compiler (works in Node & Browser!).
 */
export function compileSemanticMatchLutFromRgba(
  srcBuf: RgbaBuffer,
  tgtBuf: RgbaBuffer,
  settings: LutMatchSettings,
  overrideSize?: number
): CompiledLut3D {
  const size = overrideSize ?? settings.cubeSize;
  const srcProfile = extractSemanticProfileFromRgba(srcBuf.data, srcBuf.width, srcBuf.height);
  const tgtProfile = extractSemanticProfileFromRgba(tgtBuf.data, tgtBuf.width, tgtBuf.height);
  return compileSemanticMatchLutFromProfiles(srcProfile, tgtProfile, settings, size);
}

/**
 * Compiles the Semantic Perceptual OKLab/OKLCh 3D LUT in memory
 * (used both for LIVE preview AND `.cube` / 13-node DaVinci Resolve PowerGrade export!).
 */
export function compileMatchLut3D(
  sourceStill: LoadedStill,
  targetStills: LoadedStill[],
  settings: LutMatchSettings,
  overrideSize?: number,
  roi?: NormalizedROI | null
): CompiledLut3D {
  const size = overrideSize ?? settings.cubeSize;
  const srcProfile = extractSemanticProfileFromStills([sourceStill], roi);
  const tgtProfile = extractSemanticProfileFromStills(targetStills, roi);
  const lut = compileSemanticMatchLutFromProfiles(srcProfile, tgtProfile, settings, size);
  return settings.printFilm ? applyPrintFilmToLut(lut, settings.printFilm) : lut;
}

/**
 * Serializes a compiled 3D LUT into DaVinci Resolve / Adobe `.cube` text format.
 */
export function serializeLut3DToCube(lut: CompiledLut3D, title: string, settings: LutMatchSettings): string {
  const { size, data } = lut;
  const lines: string[] = [
    `# Generated by GradeSplit — DaVinci Resolve End-of-Tree Finishing Match LUT`,
    `# Strength: ${Math.round(settings.strength * 100)}% | Luma: ${Math.round(settings.lumaWeight * 100)}% | ColorMKL: ${Math.round(settings.colorMatrixWeight * 100)}% | SplitTone: ${Math.round(settings.splitToneWeight * 100)}% | SkinProtect: ${Math.round(settings.skinProtection * 100)}%`,
    `TITLE "${title.replace(/"/g, '')}"`,
    `LUT_3D_SIZE ${size}`,
    `DOMAIN_MIN 0.0 0.0 0.0`,
    `DOMAIN_MAX 1.0 1.0 1.0`,
    '',
  ];

  for (let i = 0; i < data.length; i += 3) {
    lines.push(`${data[i].toFixed(6)} ${data[i + 1].toFixed(6)} ${data[i + 2].toFixed(6)}`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Applies a compiled 3D LUT in-place or to a new Uint8ClampedArray RGBA buffer
 * using exact Sakamoto 6-tetrahedra interpolation (identical to DaVinci Resolve!).
 */
export function applyLut3DToRgba(
  srcPx: Uint8ClampedArray | Uint8Array,
  lut: CompiledLut3D
): Uint8ClampedArray {
  const px = new Uint8ClampedArray(srcPx.length);
  const { size, data } = lut;
  const maxIdx = size - 1;
  const strideG = size;
  const strideB = size * size;
  const inv255 = maxIdx / 255;

  for (let i = 0; i < srcPx.length; i += 4) {
    const rf = srcPx[i] * inv255;
    const gf = srcPx[i + 1] * inv255;
    const bf = srcPx[i + 2] * inv255;

    const r0 = Math.min(maxIdx - 1, rf | 0);
    const g0 = Math.min(maxIdx - 1, gf | 0);
    const b0 = Math.min(maxIdx - 1, bf | 0);

    const dr = rf - r0;
    const dg = gf - g0;
    const db = bf - b0;

    const idx000 = (b0 * strideB + g0 * strideG + r0) * 3;
    const idx100 = idx000 + 3;
    const idx010 = idx000 + strideG * 3;
    const idx110 = idx010 + 3;
    const idx001 = idx000 + strideB * 3;
    const idx101 = idx001 + 3;
    const idx011 = idx001 + strideG * 3;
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
    px[i] = Math.max(0, Math.min(255, Math.round((w0 * data[idx000] + w1 * data[c1] + w2 * data[c2] + w3 * data[idx111]) * 255)));
    px[i + 1] = Math.max(0, Math.min(255, Math.round((w0 * data[idx000 + 1] + w1 * data[c1 + 1] + w2 * data[c2 + 1] + w3 * data[idx111 + 1]) * 255)));
    px[i + 2] = Math.max(0, Math.min(255, Math.round((w0 * data[idx000 + 2] + w1 * data[c1 + 2] + w2 * data[c2 + 2] + w3 * data[idx111 + 2]) * 255)));
    px[i + 3] = srcPx[i + 3];
  }
  return px;
}

/**
 * Applies a compiled 3D LUT to a LoadedStill using exact Sakamoto 6-tetrahedra
 * interpolation (identical to DaVinci Resolve!) for zero neutral drift and crisp chroma.
 */
export function applyLut3DToStill(
  still: LoadedStill,
  lut: CompiledLut3D,
  maxLongEdge = 1600
): LoadedStill {
  const scale = Math.min(1, maxLongEdge / Math.max(still.width, still.height));
  const w = Math.max(16, Math.round(still.width * scale));
  const h = Math.max(16, Math.round(still.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(still.source, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const outPx = applyLut3DToRgba(imgData.data, lut);
  imgData.data.set(outPx);
  ctx.putImageData(imgData, 0, 0);

  return {
    ...still,
    id: `${still.id}-lut`,
    name: `${still.name} (+LUT)`,
    width: w,
    height: h,
    source: canvas,
  };
}

export function generateMatchCubeLut(
  sourceStill: LoadedStill,
  targetStills: LoadedStill[],
  title = 'GradeSplit_Match_LUT',
  settings: LutMatchSettings = DEFAULT_LUT_SETTINGS,
  roi?: NormalizedROI | null
): string {
  const compiled = compileMatchLut3D(sourceStill, targetStills, settings, settings.cubeSize, roi);
  return serializeLut3DToCube(compiled, title, settings);
}

/**
 * Parses an external DaVinci Resolve / Adobe `.cube` 3D LUT file into a CompiledLut3D
 * so colorists can preview any existing LUT from their library directly in GradeSplit.
 */
export function parseCubeLutText(
  text: string,
  fallbackName = 'LUT Externa'
): { title: string; lut: CompiledLut3D } {
  const lines = text.split(/\r?\n/);
  let size = 0;
  let title = fallbackName;
  const values: number[] = [];
  let has1D = false;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    // Fast path for data rows (digit, sign or dot): skipping the keyword regexes made 65³ parsing ~3x faster
    const c0 = line.charCodeAt(0);
    if ((c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 43 || c0 === 46) {
      const parts = line.split(/\s+/);
      if (parts.length >= 3) {
        const r = parseFloat(parts[0]);
        const g = parseFloat(parts[1]);
        const b = parseFloat(parts[2]);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
          values.push(Math.max(0, Math.min(1, r)), Math.max(0, Math.min(1, g)), Math.max(0, Math.min(1, b)));
        }
      }
      continue;
    }
    if (/^TITLE\s+/i.test(line)) {
      const m = line.match(/^TITLE\s+"?([^"]+)"?/i);
      if (m && m[1]) title = m[1].trim();
      continue;
    }
    if (/^LUT_3D_SIZE\s+/i.test(line)) {
      size = parseInt(line.split(/\s+/)[1], 10) || 0;
      continue;
    }
    if (/^(LUT_1D_SIZE|DOMAIN_MIN|DOMAIN_MAX|LUT_3D_INPUT_RANGE)/i.test(line)) {
      if (/^LUT_1D_SIZE/i.test(line)) has1D = true;
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = parseFloat(parts[0]);
      const g = parseFloat(parts[1]);
      const b = parseFloat(parts[2]);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        values.push(
          Math.max(0, Math.min(1, r)),
          Math.max(0, Math.min(1, g)),
          Math.max(0, Math.min(1, b))
        );
      }
    }
  }

  // A 1D shaper (e.g. 4096 rows) used to be mis-inferred as a 16³ 3D LUT
  if (size <= 1 && has1D) throw new Error('LUT 1D (shaper) no soportada: GradeSplit necesita una LUT 3D.');
  if (size <= 1) {
    const inferred = Math.round(Math.cbrt(values.length / 3));
    if (inferred * inferred * inferred * 3 === values.length) {
      size = inferred;
    }
  }

  const expected = size * size * size * 3;
  if (size < 2 || values.length < expected) {
    throw new Error('Archivo .cube inválido o no es una LUT 3D estándar.');
  }

  const data = new Float32Array(expected);
  for (let i = 0; i < expected; i++) data[i] = values[i];
  return { title, lut: { size, data } };
}

/**
 * Blends an external CompiledLut3D with identity at `strength` (0..1)
 */
export function applyExternalLutToStill(
  still: LoadedStill,
  lut: CompiledLut3D,
  strength = 1.0,
  maxLongEdge = 1280
): LoadedStill {
  if (strength >= 0.99) {
    return applyLut3DToStill(still, lut, maxLongEdge);
  }
  const size = lut.size;
  const blended = new Float32Array(lut.data.length);
  let ptr = 0;
  for (let bi = 0; bi < size; bi++) {
    const bId = bi / (size - 1);
    for (let gi = 0; gi < size; gi++) {
      const gId = gi / (size - 1);
      for (let ri = 0; ri < size; ri++) {
        const rId = ri / (size - 1);
        blended[ptr] = rId + (lut.data[ptr] - rId) * strength;
        blended[ptr + 1] = gId + (lut.data[ptr + 1] - gId) * strength;
        blended[ptr + 2] = bId + (lut.data[ptr + 2] - bId) * strength;
        ptr += 3;
      }
    }
  }
  return applyLut3DToStill(still, { size, data: blended }, maxLongEdge);
}
