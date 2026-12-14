import {
  getNegativeProfile,
  getPrintProfile,
} from './photochemicalProfiles';
import { sampleLut3DTetrahedral } from './colorSpaceEngine';
import type { CompiledLut3D } from './lutGenerator';
import {
  applyCmyOpticalDensity,
  densityToTransmittance,
  displayRec709ToExtendedLinear,
  evaluateNegativeDisplay709,
  evaluatePrintDisplay709,
  applySemanticOklchGuards,
  NO_SEMANTIC_GUARDS,
  type SemanticGuardParams,
  extendedLinearToDisplayRec709,
  transmittanceToDensity,
} from './filmResponseEngine';
import {
  resolveGsFilmProfile,
  resolveGsPrintProfile,
} from './filmProfileRegistry';

// Real print LUTs (Resolve "Film Looks") loaded once from disk, keyed by their path under the LUT root.
const printFilmLuts = new Map<string, CompiledLut3D>();
export function registerPrintFilmLut(relPath: string, lut: CompiledLut3D): void {
  printFilmLuts.set(relPath, lut);
}
export function getRegisteredPrintFilmLut(relPath: string): CompiledLut3D | undefined {
  return printFilmLuts.get(relPath);
}

/** Display Rec.709 gamma 2.4 → Cineon log (95/685), as Resolve's CST "Gamma 2.4 → Cineon".
 * Checked against Resolve's "VFX IO/Linear to Cineon Log.cube": max |err| 0.0014 (only at pure black). */
export function rec709G24ToCineon(v: number): number {
  const lin = Math.pow(Math.max(0, v), 2.4);
  return (685 + 300 * Math.log10(lin * (1 - 0.0108) + 0.0108)) / 1023;
}
export interface PrintFilmSettings {
  profileId: string;
  exposure: number; // printer lights, stops
  lutMix: number; // 0..1
}

/** Appends a real print stage to an existing Rec.709 LUT (match → print), used by the Visor / Batch match LUTs. */
export function applyPrintFilmToLut(lut: CompiledLut3D, pf: PrintFilmSettings): CompiledLut3D {
  const lab: PhotochemicalLabState = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    print: { ...DEFAULT_PHOTOCHEMICAL_LAB.print, enabled: true, profileId: pf.profileId, exposure: pf.exposure, lutMix: pf.lutMix },
  };
  const data = new Float32Array(lut.data.length);
  for (let i = 0; i < data.length; i += 3) {
    const [r, g, b] = applyPhotochemicalStagesRgb(lut.data[i], lut.data[i + 1], lut.data[i + 2], lab);
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return { size: lut.size, data };
}

const CINEON_PER_STOP = (300 * Math.LOG10E * Math.LN2) / 1023; // one printer stop in Cineon code value

/**
 * Modular Photochemical Processing Engine (Stages B through G):
 * - B. Film Negative Emulation (H&D curve, dye coupling matrix, Push/Pull EV)
 * - C. Film Developer (contrast, gamma, subtractive color separation, density)
 * - D. Film Compression (smooth hyperbolic highlight roll-off, shoulder, shadow protect)
 * - E. Film Expand (black point, white point, shadow/highlight recovery)
 * - F. Print Film (independent positive print curve, density, split-tone)
 * - G. CMY Color Head (subtractive Cyan/Magenta/Yellow with luminance-preserving density comp)
 *
 * Strictly neutral-axis safe: neutral grays stay clean unless explicitly tinted by stock/CMY.
 */

export interface PhotochemicalLabState {
  negative: {
    enabled: boolean;
    profileId: string;
    engineMode?: 'physical_hd' | 'legacy_rec709';
    pushPullEv: number; // -2.0 .. +2.0 stops
    density: number; // 0 .. 1
    dirCouplerStrength?: number; // 0 .. 2 (1.0 = nominal)
  };
  developer: {
    enabled: boolean;
    contrast: number; // -0.5 .. +0.6
    gamma: number; // -0.4 .. +0.4
    colorSeparation: number; // -0.5 .. +0.8
    colorBoost: number; // -0.5 .. +0.8
  };
  compression: {
    enabled: boolean;
    rollOff: number; // 0 .. 1
    shoulder: number; // 0.55 .. 0.92
    whitePoint: number; // 0.85 .. 1.0
    shadowProtect: number; // 0 .. 1
  };
  expand: {
    enabled: boolean;
    blackPoint: number; // -0.10 .. +0.15
    whitePoint: number; // 0.85 .. 1.10
    shadowRecovery: number; // -0.5 .. +0.5
    highlightRecovery: number; // -0.5 .. +0.5
  };
  print: {
    enabled: boolean;
    profileId: string;
    engineMode?: 'physical_hd' | 'legacy_rec709';
    exposure: number; // -1.5 .. +1.5 stops (with real print LUT: printer lights in stops)
    printerLightR?: number; // -12 .. +12 printer points
    printerLightG?: number; // -12 .. +12 printer points
    printerLightB?: number; // -12 .. +12 printer points
    lutMix?: number; // 0..1, print intensity (default 1)
    contrast: number; // -0.4 .. +0.5
    density: number; // 0 .. 1
    saturation: number; // -0.5 .. +0.5
    shadowWarm?: number; // Print split-tone trims, -0.25 .. +0.25 (0 = bypass)
    shadowTint?: number;
    highlightWarm?: number;
    highlightTint?: number;
  };
  /** Skin/Foliage/Earth protection + 6-Hue Subtractive Dye (OKLCh). Omitted / zeros = bypass. */
  guards?: Partial<SemanticGuardParams>;
  cmyHead: {
    enabled: boolean;
    cyan: number; // -1 .. +1 (+cyan / -red)
    magenta: number; // -1 .. +1 (+magenta / -green)
    yellow: number; // -1 .. +1 (+yellow / -blue)
    densityComp: boolean;
  };
}

export const DEFAULT_PHOTOCHEMICAL_LAB: PhotochemicalLabState = {
  negative: {
    enabled: false,
    profileId: 'gs-daylight-250d',
    engineMode: 'physical_hd',
    pushPullEv: 0,
    density: 0.5,
    dirCouplerStrength: 1.0,
  },
  developer: {
    enabled: false,
    contrast: 0,
    gamma: 0,
    colorSeparation: 0,
    colorBoost: 0,
  },
  compression: {
    enabled: false,
    rollOff: 0.45,
    shoulder: 0.72,
    whitePoint: 0.98,
    shadowProtect: 0.5,
  },
  expand: {
    enabled: false,
    blackPoint: 0,
    whitePoint: 1.0,
    shadowRecovery: 0,
    highlightRecovery: 0,
  },
  print: {
    enabled: false,
    profileId: 'gs-print-cinema-d65',
    engineMode: 'physical_hd',
    exposure: 0,
    printerLightR: 0,
    printerLightG: 0,
    printerLightB: 0,
    lutMix: 1,
    contrast: 0,
    density: 0.5,
    saturation: 0,
  },
  cmyHead: {
    enabled: false,
    cyan: 0,
    magenta: 0,
    yellow: 0,
    densityComp: true,
  },
};

export function isPhotochemicalLabActive(lab?: PhotochemicalLabState | null): boolean {
  if (!lab) return false;
  return (
    lab.negative.enabled ||
    lab.developer.enabled ||
    lab.compression.enabled ||
    lab.expand.enabled ||
    lab.print.enabled ||
    lab.cmyHead.enabled
  );
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Hue- and luminance-preserving soft saturation (zero chroma clipping!):
 * Prevents boosting saturation from hard-clipping the weakest channel to 0 or strongest to 1.
 */
function applySoftSatRgb(r: number, g: number, b: number, sat: number): [number, number, number] {
  if (Math.abs(sat - 1) <= 0.001) return [clamp01(r), clamp01(g), clamp01(b)];
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const dr = (r - Y) * sat;
  const dg = (g - Y) * sat;
  const db = (b - Y) * sat;
  let scale = 1.0;
  for (const d of [dr, dg, db]) {
    // 0.004 / 0.996 guard band: identical to applySoftSatDisplay in filmResponseEngine.ts and gradesplit_film.hpp
    if (Y + d < 0.004 && d < -1e-6) {
      scale = Math.min(scale, Math.max(0, (Y - 0.004) / -d));
    } else if (Y + d > 0.996 && d > 1e-6) {
      scale = Math.min(scale, Math.max(0, (0.996 - Y) / d));
    }
  }
  return [clamp01(Y + dr * scale), clamp01(Y + dg * scale), clamp01(Y + db * scale)];
}

/** Subtractive film density: darkens saturated hues organically like real dye clouds! */
function applySubtractiveDensity(
  r: number,
  g: number,
  b: number,
  amount: number
): [number, number, number] {
  if (amount <= 0.001) return [r, g, b];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max > 1e-4 ? (max - min) / max : 0;
  // Subtractive dye density deepens luminance proportionally to saturation
  const factor = Math.max(0.55, 1.0 - sat * sat * amount * 0.42);
  return [clamp01(r * factor), clamp01(g * factor), clamp01(b * factor)];
}

/**
 * C² highlight soft-knee (mirror of compressionSoftKneeC2 in gradesplit_film.hpp).
 * Maps Y in [sh, 1] -> [sh, wp] with slope 1 and zero curvature at the knee (no kink -> no banding),
 * strictly monotonic: g(u) = u / (1 + (u/m)^p)^(1/p), m solved so that g(1 - sh) == wp - sh.
 */
export function compressionSoftKneeC2(Y: number, sh: number, wp: number, rollOff: number): number {
  const L = Math.max(1e-4, 1 - sh);
  const W = Math.max(1e-4, wp - sh);
  if (L - W < 1e-4) return Y; // white point at 1.0: nothing to compress
  const u = Y - sh;
  const pw = 2 + 2 * clamp01(rollOff);
  const m = L / Math.pow(Math.pow(L / W, pw) - 1, 1 / pw);
  return sh + u / Math.pow(1 + Math.pow(u / m, pw), 1 / pw);
}

/** Smooth S-curve with configurable toe, gamma slope, and shoulder */
function evalSensitometricChannel(x: number, gamma: number, toe: number, shoulder: number): number {
  let v = clamp01(x);
  // 1. Toe lift/softening in shadows
  if (toe > 0.001) {
    v = v + toe * 0.06 * Math.exp(-v * 6.5);
  }
  // 2. Midtone gamma contrast around 0.435 pivot
  const pivot = 0.435;
  if (Math.abs(gamma - 1) > 0.001) {
    const safe = Math.max(1e-5, v);
    v = pivot * Math.pow(safe / pivot, gamma);
  }
  // 3. Smooth hyperbolic highlight shoulder roll-off
  if (shoulder > 0.001 && v > 0.62) {
    const excess = v - 0.62;
    const headroom = 0.38;
    const k = 1 + shoulder * 2.2;
    v = 0.62 + headroom * (1 - Math.exp((-excess * k) / headroom)) / (1 - Math.exp(-k));
  }
  return clamp01(v);
}

/**
 * Evaluates Stages B through G in exact photochemical order on normalized Rec.709 RGB [0..1].
 * Executed both in the CPU scientific validator AND compiled directly into the 3D LUT!
 */
export function applyPhotochemicalStagesRgb(
  rIn: number,
  gIn: number,
  bIn: number,
  lab: PhotochemicalLabState
): [number, number, number] {
  let r = clamp01(rIn);
  let g = clamp01(gIn);
  let b = clamp01(bIn);

  // =========================================================================
  // B. FILM NEGATIVE EMULATION + PUSH/PULL (Physical H&D + DIR vs Legacy)
  // =========================================================================
  if (lab.negative.enabled) {
    if (lab.negative.engineMode !== 'legacy_rec709') {
      const gsProfile = resolveGsFilmProfile(lab.negative.profileId);
      [r, g, b] = evaluateNegativeDisplay709(r, g, b, gsProfile, {
        pushPullEv: lab.negative.pushPullEv,
        density: lab.negative.density,
        dirCouplerStrength: lab.negative.dirCouplerStrength ?? 1.0,
      });
    } else {
      const prof = getNegativeProfile(lab.negative.profileId);
      const push = lab.negative.pushPullEv; // -2..+2 EV
      // Push increases contrast & density slightly; Pull softens contrast & lifts shadows
      const effGamma = prof.gamma * (1 + push * 0.08);
      const effToe = Math.max(0.02, prof.toe - push * 0.03);
      const effShoulder = clamp01(prof.shoulder + push * 0.04);
      const expScale = Math.pow(2, push * 0.18);

      r = evalSensitometricChannel(r * expScale, effGamma, effToe, effShoulder);
      g = evalSensitometricChannel(g * expScale, effGamma, effToe, effShoulder);
      b = evalSensitometricChannel(b * expScale, effGamma, effToe, effShoulder);

      if (prof.isMonochrome) {
        const mono = clamp01(0.28 * r + 0.59 * g + 0.13 * b);
        r = mono;
        g = mono;
        b = mono;
      } else {
        // Dye-coupling 3x3 matrix (each row sums to 1.0 -> strict gray neutrality!)
        const m = prof.dyeMatrix;
        const rm = clamp01(m[0] * r + m[1] * g + m[2] * b);
        const gm = clamp01(m[3] * r + m[4] * g + m[5] * b);
        const bm = clamp01(m[6] * r + m[7] * g + m[8] * b);
        r = rm;
        g = gm;
        b = bm;

        // Subtle zone dye response (tapered at pure black & pure white)
        const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const wSh = Math.pow(1 - Y, 2.2) * Math.min(1, Y * 8);
        const wMid = 4 * Y * (1 - Y);
        const wHi = Math.pow(Y, 2.0) * Math.min(1, (1 - Y) * 6);
        r = clamp01(r + prof.shadowTintRgb[0] * wSh + prof.midTintRgb[0] * wMid + prof.hiTintRgb[0] * wHi);
        g = clamp01(g + prof.shadowTintRgb[1] * wSh + prof.midTintRgb[1] * wMid + prof.hiTintRgb[1] * wHi);
        b = clamp01(b + prof.shadowTintRgb[2] * wSh + prof.midTintRgb[2] * wMid + prof.hiTintRgb[2] * wHi);

        // Base stock saturation + subtractive density (hue/gamut-safe: zero chroma clipping!)
        const sat = prof.saturation * (1 + push * 0.05);
        [r, g, b] = applySoftSatRgb(r, g, b, sat);

        [r, g, b] = applySubtractiveDensity(r, g, b, prof.density * (0.4 + lab.negative.density * 1.2));
      }
    }
  }

  // =========================================================================
  // C. FILM DEVELOPER
  // =========================================================================
  if (lab.developer.enabled) {
    const dev = lab.developer;
    const cExp = Math.max(0.55, 1 + dev.contrast * 0.85);
    const pivot = 0.435;
    const applyDev = (v: number) => {
      let o = pivot * Math.pow(Math.max(1e-5, v) / pivot, cExp);
      if (Math.abs(dev.gamma) > 0.001) {
        o = Math.pow(clamp01(o), Math.pow(2, -dev.gamma * 0.7));
      }
      return clamp01(o);
    };
    r = applyDev(r);
    g = applyDev(g);
    b = applyDev(b);

    // Color Separation (pure chroma separation via opponent-axis expansion) & Color Boost
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max > 1e-4 ? (max - min) / max : 0;
    // Color boost lifts low-sat colors gently while protecting already-saturated hues (vibrance)
    const boostMul = 1 + dev.colorBoost * 0.55 * (1 - sat * 0.65);
    const sepMul = 1 + dev.colorSeparation * 0.4;
    const totalSat = Math.max(0, boostMul * sepMul);
    [r, g, b] = applySoftSatRgb(r, g, b, totalSat);

    if (dev.colorSeparation > 0.02) {
      [r, g, b] = applySubtractiveDensity(r, g, b, dev.colorSeparation * 0.28);
    }
  }

  // =========================================================================
  // D. FILM COMPRESSION (Smooth Hyperbolic Highlight Roll-Off)
  // =========================================================================
  if (lab.compression.enabled) {
    const cmp = lab.compression;
    const sh = Math.max(0.45, Math.min(0.92, cmp.shoulder));
    const wp = Math.max(sh + 0.05, Math.min(1.0, cmp.whitePoint));
    const compressCh = (v: number) => {
      if (v <= sh) {
        // Gentle shadow protection lift if requested
        if (cmp.shadowProtect > 0.01 && v < 0.22) {
          return clamp01(v + cmp.shadowProtect * 0.025 * Math.pow(1 - v / 0.22, 2));
        }
        return v;
      }
      return clamp01(compressionSoftKneeC2(v, sh, wp, cmp.rollOff));
    };

    // Preserve hue by compressing luminance ratio + subtle highlight desaturation
    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (Y > 1e-5) {
      const Yc = compressCh(Y);
      const ratio = Yc / Y;
      r = clamp01(r * ratio);
      g = clamp01(g * ratio);
      b = clamp01(b * ratio);
      if (Y > sh && cmp.rollOff > 0.05) {
        const hiDesat = ((Y - sh) / (1 - sh)) * cmp.rollOff * 0.28;
        r = clamp01(r + (Yc - r) * hiDesat);
        g = clamp01(g + (Yc - g) * hiDesat);
        b = clamp01(b + (Yc - b) * hiDesat);
      }
    }
  }

  // =========================================================================
  // E. FILM EXPAND (Black/White Point + Shadow/Highlight Recovery)
  // =========================================================================
  if (lab.expand.enabled) {
    const ex = lab.expand;
    const bp = ex.blackPoint;
    const wp = Math.max(bp + 0.2, ex.whitePoint);
    const invSpan = 1 / (wp - bp);
    const expandCh = (v: number) => {
      let o = clamp01((v - bp) * invSpan);
      if (Math.abs(ex.shadowRecovery) > 0.005) {
        o = clamp01(o + ex.shadowRecovery * 0.14 * Math.pow(1 - o, 2.4) * Math.min(1, o * 6));
      }
      if (Math.abs(ex.highlightRecovery) > 0.005) {
        o = clamp01(o - ex.highlightRecovery * 0.14 * Math.pow(o, 2.4) * Math.min(1, (1 - o) * 6));
      }
      return o;
    };
    r = expandCh(r);
    g = expandCh(g);
    b = expandCh(b);
  }

  // =========================================================================
  // G. CMY COLOR HEAD (Subtractive Printing Lights in Optical Density Space)
  // =========================================================================
  if (lab.cmyHead.enabled) {
    const cmy = lab.cmyHead;
    if (lab.negative.engineMode !== 'legacy_rec709') {
      // Beer-Lambert subtractive filtration in optical density space
      const rLin = displayRec709ToExtendedLinear(r);
      const gLin = displayRec709ToExtendedLinear(g);
      const bLin = displayRec709ToExtendedLinear(b);
      const Ybefore = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const midWeight = Math.min(1, Ybefore * 5) * Math.min(1, (1 - Ybefore) * 4 + 0.25);

      // Convert to optical density (-log10 T), apply subtractive CMY filtration, convert back via 10^-D
      const dR = -transmittanceToDensity(Math.max(1e-6, rLin));
      const dG = -transmittanceToDensity(Math.max(1e-6, gLin));
      const dB = -transmittanceToDensity(Math.max(1e-6, bLin));
      const [nR, nG, nB] = applyCmyOpticalDensity(
        dR,
        dG,
        dB,
        cmy.cyan * midWeight,
        cmy.magenta * midWeight,
        cmy.yellow * midWeight,
        cmy.densityComp
      );
      r = extendedLinearToDisplayRec709(densityToTransmittance(-nR));
      g = extendedLinearToDisplayRec709(densityToTransmittance(-nG));
      b = extendedLinearToDisplayRec709(densityToTransmittance(-nB));
    } else {
      // Legacy v2.7 display-space CMY
      const c = cmy.cyan * 0.24;
      const m = cmy.magenta * 0.24;
      const y = cmy.yellow * 0.24;

      const Ybefore = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      let rGain = Math.pow(2, -c);
      let gGain = Math.pow(2, -m);
      let bGain = Math.pow(2, -y);

      if (cmy.densityComp) {
        const lumaGain = 0.2126 * rGain + 0.7152 * gGain + 0.0722 * bGain;
        rGain /= lumaGain;
        gGain /= lumaGain;
        bGain /= lumaGain;
      }

      const midWeight = Math.min(1, Ybefore * 5) * Math.min(1, (1 - Ybefore) * 4 + 0.25);
      r = clamp01(r * (1 + (rGain - 1) * midWeight));
      g = clamp01(g * (1 + (gGain - 1) * midWeight));
      b = clamp01(b * (1 + (bGain - 1) * midWeight));
    }
  }

  // =========================================================================
  // F. PRINT FILM (Physical Double-Inversion Print Stock OR Resolve LUT)
  // =========================================================================
  const printProfile = lab.print.enabled ? getPrintProfile(lab.print.profileId) : null;
  if (printProfile?.resolveFilmLut) {
    // Real film print: Rec.709 2.4 -> Cineon (+ printer lights) -> official LUT. Not loaded yet = bypass.
    const lut = printFilmLuts.get(printProfile.resolveFilmLut);
    if (lut) {
      const offR = (lab.print.exposure + (lab.print.printerLightR ?? 0) / 24) * CINEON_PER_STOP;
      const offG = (lab.print.exposure + (lab.print.printerLightG ?? 0) / 24) * CINEON_PER_STOP;
      const offB = (lab.print.exposure + (lab.print.printerLightB ?? 0) / 24) * CINEON_PER_STOP;
      const [pr2, pg2, pb2] = sampleLut3DTetrahedral(
        lut,
        clamp01(rec709G24ToCineon(r) + offR),
        clamp01(rec709G24ToCineon(g) + offG),
        clamp01(rec709G24ToCineon(b) + offB)
      );
      const mix = clamp01(lab.print.lutMix ?? 1);
      r = r + (pr2 - r) * mix;
      g = g + (pg2 - g) * mix;
      b = b + (pb2 - b) * mix;
    }
  } else if (lab.print.enabled) {
    const gsPrint =
      lab.print.engineMode !== 'legacy_rec709' ? resolveGsPrintProfile(lab.print.profileId) : null;
    if (gsPrint) {
      [r, g, b] = evaluatePrintDisplay709(r, g, b, gsPrint, {
        exposureEv: lab.print.exposure,
        printerLightR: lab.print.printerLightR ?? 0,
        printerLightG: lab.print.printerLightG ?? 0,
        printerLightB: lab.print.printerLightB ?? 0,
        contrast: lab.print.contrast,
        density: lab.print.density,
        saturation: lab.print.saturation,
        mix: lab.print.lutMix ?? 1,
        shadowWarm: lab.print.shadowWarm ?? 0,
        shadowTint: lab.print.shadowTint ?? 0,
        highlightWarm: lab.print.highlightWarm ?? 0,
        highlightTint: lab.print.highlightTint ?? 0,
      });
    } else {
      const pr = getPrintProfile(lab.print.profileId);
      const expMul = Math.pow(2, lab.print.exposure * 0.5);
      const effContrast = pr.contrast * (1 + lab.print.contrast * 0.65);

      const applyPrint = (v: number) => {
        const scaled = clamp01(v * expMul);
        // Classic theater print S-curve
        const s = evalSensitometricChannel(scaled, effContrast, 0.08, 0.22);
        return clamp01(pr.blackFloor + s * (pr.whiteClip - pr.blackFloor));
      };

      r = applyPrint(r);
      g = applyPrint(g);
      b = applyPrint(b);

      const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const wSh = Math.pow(1 - Y, 2.2) * Math.min(1, Y * 8);
      const wHi = Math.pow(Y, 2.2) * Math.min(1, (1 - Y) * 5);
      r = clamp01(r + pr.shadowSplitRgb[0] * wSh + pr.highlightSplitRgb[0] * wHi);
      g = clamp01(g + pr.shadowSplitRgb[1] * wSh + pr.highlightSplitRgb[1] * wHi);
      b = clamp01(b + pr.shadowSplitRgb[2] * wSh + pr.highlightSplitRgb[2] * wHi);

      const sat = pr.saturation * (1 + lab.print.saturation * 0.6);
      [r, g, b] = applySoftSatRgb(r, g, b, sat);

      [r, g, b] = applySubtractiveDensity(r, g, b, pr.density * (0.4 + lab.print.density * 1.2));
    }
  }

  if (lab.guards) {
    [r, g, b] = applySemanticOklchGuards(
      [clamp01(r), clamp01(g), clamp01(b)],
      [clamp01(rIn), clamp01(gIn), clamp01(bIn)],
      { ...NO_SEMANTIC_GUARDS, ...lab.guards }
    );
  }

  return [clamp01(r), clamp01(g), clamp01(b)];
}
