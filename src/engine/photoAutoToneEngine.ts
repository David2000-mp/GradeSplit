/**
 * INTENZA Color — Smart Photographic Auto-Tone Engine (Stage F)
 *
 * Computes balanced, tasteful non-destructive develop settings in < 3 ms from
 * display or 16-bit linear RAW image percentiles (p01, p05, p50, p95, p99) and
 * conservative midtone gray-world chromatic balance.
 */
import type { PhotoDevelopState } from './photoDevelopEngine';
import { signedLinearToSrgb } from './photoColorScience';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface AutoToneResult {
  patch: Partial<PhotoDevelopState>;
  stats: {
    p01: number;
    p05: number;
    p50: number;
    p95: number;
    p99: number;
    meanSat: number;
  };
}

/**
 * Analyzes an 8-bit RGBA or 16-bit RGB buffer (linear or sRGB) and returns a
 * balanced, conservative Auto-Tone develop patch (Exposure, Contrast, Highlights,
 * Shadows, Whites, Blacks, Vibrance, Temp, Tint) without touching Look/Crop/Masks.
 */
export function computeAutoPhotoDevelop(params: {
  rgba?: Uint8ClampedArray | Uint8Array;
  rgb16?: Uint16Array;
  width: number;
  height: number;
  inputLinear?: boolean;
}): AutoToneResult {
  const { rgba, rgb16, width, height, inputLinear = false } = params;
  const totalPx = Math.max(1, width * height);
  // Sample at most ~16,384 pixels evenly across the image for instant (<2 ms) response
  const stride = Math.max(1, Math.floor(totalPx / 16384));

  const hist = new Uint32Array(256);
  let sampleCount = 0;
  let satSum = 0;
  let midR = 0;
  let midG = 0;
  let midB = 0;
  let midCount = 0;

  const inv16 = 1 / 65535;
  const inv8 = 1 / 255;

  for (let idx = 0; idx < totalPx; idx += stride) {
    let r = 0;
    let g = 0;
    let b = 0;
    if (rgb16) {
      const p3 = idx * 3;
      r = rgb16[p3] * inv16;
      g = rgb16[p3 + 1] * inv16;
      b = rgb16[p3 + 2] * inv16;
    } else if (rgba) {
      const p4 = idx * 4;
      r = rgba[p4] * inv8;
      g = rgba[p4 + 1] * inv8;
      b = rgba[p4 + 2] * inv8;
    }
    if (inputLinear) {
      r = clamp(signedLinearToSrgb(r), 0, 1);
      g = clamp(signedLinearToSrgb(g), 0, 1);
      b = clamp(signedLinearToSrgb(b), 0, 1);
    }

    const y = clamp(0.2126 * r + 0.7152 * g + 0.0722 * b, 0, 1);
    const bin = Math.min(255, Math.max(0, Math.round(y * 255)));
    hist[bin] += 1;
    sampleCount += 1;

    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    satSum += mx > 0.02 ? (mx - mn) / mx : 0;

    // Collect conservative midtone gray-world stats (ignore deep shadows & specular highlights)
    if (y > 0.14 && y < 0.86 && (mx - mn) < 0.35) {
      midR += r;
      midG += g;
      midB += b;
      midCount += 1;
    }
  }

  const percentile = (q: number): number => {
    const target = Math.max(1, Math.round(sampleCount * q));
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i / 255;
    }
    return 1;
  };

  const p01 = percentile(0.01);
  const p05 = percentile(0.05);
  const p50 = percentile(0.50);
  const p95 = percentile(0.95);
  const p99 = percentile(0.99);
  const meanSat = sampleCount > 0 ? satSum / sampleCount : 0.25;

  // 1. Exposure: move median gently toward 0.45 while respecting p99 highlight headroom
  const targetMid = 0.45;
  const safeP50 = Math.max(0.06, Math.min(0.88, p50));
  // Display gamma ~2.2: 1 EV ≈ 2^(1/2.2) ≈ 1.37x display brightness
  let expEv = (Math.log2(targetMid / safeP50) * 1.45) * 0.65;
  if (p99 > 0.92 && expEv > 0) {
    expEv *= clamp((1 - p99) / 0.08, 0.25, 1);
  }
  expEv = Math.round(clamp(expEv, -1.5, 1.65) * 20) / 20;

  // Estimate post-exposure percentiles
  const dispScale = Math.pow(2, expEv / 2.2);
  const estP01 = clamp(p01 * dispScale, 0, 1);
  const estP05 = clamp(p05 * dispScale, 0, 1);
  const estP95 = clamp(p95 * dispScale, 0, 1);
  const estP99 = clamp(p99 * dispScale, 0, 1);

  // 2. Highlights & Shadows (never push highlights positive if source p99 is already hot!)
  const effHi = Math.max(estP95, p99 > 0.90 ? p99 * 0.92 : estP95);
  let highlights = Math.round(
    clamp(effHi > 0.80 ? -(effHi - 0.78) * 210 : (0.76 - effHi) * 40, -60, 18)
  );
  if (p99 > 0.90 && highlights > 0) highlights = 0;
  const shadows = Math.round(
    clamp(estP05 < 0.22 ? (0.24 - estP05) * 220 : -(estP05 - 0.24) * 50, -16, 52)
  );

  // 3. Whites & Blacks anchor
  const whites = Math.round(clamp((0.94 - estP99) * 160, -32, 32));
  const blacks = Math.round(clamp((0.035 - estP01) * 180, -34, 28));

  // 4. Adaptive Contrast (lift flat images, restrain already punchy ones)
  const spread = Math.max(0.05, estP95 - estP05);
  const contrast = Math.round(clamp((0.72 - spread) * 70 + 8, -10, 26));

  // 5. Gentle Vibrance for muted RAWs
  const vibrance = Math.round(clamp((0.36 - meanSat) * 65, 0, 20));

  // 6. Conservative Gray-World White Balance (35% correction to preserve natural lighting mood)
  let temp = 0;
  let tint = 0;
  if (midCount > 64) {
    const ar = midR / midCount;
    const ag = midG / midCount;
    const ab = midB / midCount;
    const avg = (ar + ag + ab) / 3;
    if (avg > 0.05) {
      const rbImbalance = (ab - ar) / avg; // positive => image is cool => warm up (+)
      const gImbalance = (ag - (ar + ab) * 0.5) / avg; // positive => image is green => add magenta (+)
      temp = Math.round(clamp(rbImbalance * 38, -24, 24));
      tint = Math.round(clamp(gImbalance * 32, -16, 16));
    }
  }

  return {
    patch: {
      exposure: expEv,
      contrast,
      highlights,
      shadows,
      whites,
      blacks,
      vibrance,
      temp,
      tint,
    },
    stats: { p01, p05, p50, p95, p99, meanSat },
  };
}
