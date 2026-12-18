import {
  applyDwgToRec709Rgb,
  applyInputCstRgb,
  applyInputCstToDwgRgb,
  compileDwgToRec709Lut3D,
  compileInputCstLut3D,
  InputColorSpaceId,
  sampleLut3DTetrahedral,
} from './colorSpaceEngine';
import { RgbaBuffer } from './lutGenerator';
import { deltaE2000Rgb01, oklabToOklch, rgb01ToOklab } from './oklabEngine';
import { classifyPixelSemanticWeights } from './semanticColorEngine';

export interface PatchParityMetric {
  region: string;
  sampleCount: number;
  gsRgb: [number, number, number];
  resolveRgb: [number, number, number];
  deltaL: number;
  meanDeltaE2000: number;
}

export interface VisorVsResolveParityReport {
  timestamp: string;
  verdict: 'MATCH_EXACT' | 'MATCH_CLOSE' | 'MISMATCH_INVESTIGATE';
  summary: string;
  maeRgb: [number, number, number];
  maeLuma: number;
  meanDeltaE2000: number;
  p95DeltaE2000: number;
  maxDiffRgb: number;
  gsClipBlackPct: number;
  resolveClipBlackPct: number;
  gsClipWhitePct: number;
  resolveClipWhitePct: number;
  patches: PatchParityMetric[];
  /** Pearson correlation of luma between both images; <0.5 means they are different shots */
  lumaCorrelation: number;
}

export interface CameraLogValidationRow {
  spaceId: InputColorSpaceId;
  label: string;
  directVsDwgRoundtripDe2000: number;
  neutralGrayMaxChroma: number;
  shadowDetailL: number;
  highlightRollOffL: number;
  lut33VsExactDe2000: number;
  lut65VsExactDe2000: number;
  lut33ShadowP95De2000: number;
  lut65ShadowP95De2000: number;
  passed: boolean;
}

export interface ResolveValidationSuiteReport {
  timestamp: string;
  cameras: CameraLogValidationRow[];
  lut33Vs65Summary: string;
  allPassed: boolean;
}

/**
 * Pixel-by-pixel & region-by-region parity validator between GradeSplit's visor output
 * and DaVinci Resolve Studio's live rendered frame (ExportCurrentFrameAsStill).
 */
export function compareGradeSplitVsResolveFrames(
  gsRgba: RgbaBuffer,
  resolveRgba: RgbaBuffer
): VisorVsResolveParityReport {
  const w = Math.min(gsRgba.width, resolveRgba.width);
  const h = Math.min(gsRgba.height, resolveRgba.height);
  const n = Math.max(1, w * h);

  let errR = 0, errG = 0, errB = 0, errL = 0, maxD = 0;
  let gsBlk = 0, resBlk = 0, gsWht = 0, resWht = 0;
  const des: number[] = [];
  let sG = 0, sR = 0, sGG = 0, sRR = 0, sGR = 0; // luma sums for the same-frame check

  type PatchAcc = {
    cnt: number;
    gr: number; gg: number; gb: number;
    rr: number; rg: number; rb: number;
    dL: number; dE: number;
  };
  const mkAcc = (): PatchAcc => ({ cnt: 0, gr: 0, gg: 0, gb: 0, rr: 0, rg: 0, rb: 0, dL: 0, dE: 0 });
  const buckets: Record<string, PatchAcc> = {
    'Sombras (L<0.28)': mkAcc(),
    'Medios (0.28..0.68)': mkAcc(),
    'Altas (L>0.68)': mkAcc(),
    'Piel': mkAcc(),
    'Vegetación': mkAcc(),
    'Tierra / Madera': mkAcc(),
    'Neutros': mkAcc(),
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gi = (y * gsRgba.width + x) * 4;
      const ri = (y * resolveRgba.width + x) * 4;
      const gr = gsRgba.data[gi] / 255;
      const gg = gsRgba.data[gi + 1] / 255;
      const gb = gsRgba.data[gi + 2] / 255;
      const rr = resolveRgba.data[ri] / 255;
      const rg = resolveRgba.data[ri + 1] / 255;
      const rb = resolveRgba.data[ri + 2] / 255;

      const er = Math.abs(gr - rr);
      const eg = Math.abs(gg - rg);
      const eb = Math.abs(gb - rb);
      errR += er; errG += eg; errB += eb;
      if (er > maxD) maxD = er;
      if (eg > maxD) maxD = eg;
      if (eb > maxD) maxD = eb;

      if (Math.max(gr, gg, gb) <= 0.015) gsBlk++;
      if (Math.max(rr, rg, rb) <= 0.015) resBlk++;
      if (Math.max(gr, gg, gb) >= 0.98) gsWht++;
      if (Math.max(rr, rg, rb) >= 0.98) resWht++;

      const [Lg, ag, bg] = rgb01ToOklab(gr, gg, gb);
      const [Lr] = rgb01ToOklab(rr, rg, rb);
      const dL = Math.abs(Lg - Lr);
      errL += dL;
      sG += Lg; sR += Lr; sGG += Lg * Lg; sRR += Lr * Lr; sGR += Lg * Lr;

      // Sample ΔE2000 & semantic patches every 2nd pixel for instant UI responsiveness
      if (((y * w + x) & 1) === 0) {
        const de = deltaE2000Rgb01(gr, gg, gb, rr, rg, rb);
        des.push(de);
        const [, Cg, hg] = oklabToOklch(Lg, ag, bg);
        const sem = classifyPixelSemanticWeights(Lg, Cg, hg);

        const pushTo = (key: string) => {
          const b = buckets[key];
          b.cnt++;
          b.gr += gr; b.gg += gg; b.gb += gb;
          b.rr += rr; b.rg += rg; b.rb += rb;
          b.dL += (Lr - Lg);
          b.dE += de;
        };

        if (Lg < 0.28) pushTo('Sombras (L<0.28)');
        else if (Lg <= 0.68) pushTo('Medios (0.28..0.68)');
        else pushTo('Altas (L>0.68)');

        if (sem.skin > 0.42) pushTo('Piel');
        if (sem.vegetation > 0.42) pushTo('Vegetación');
        if (sem.earth > 0.42) pushTo('Tierra / Madera');
        if (sem.neutrals > 0.55) pushTo('Neutros');
      }
    }
  }

  des.sort((a, b) => a - b);
  const meanDe = des.reduce((s, v) => s + v, 0) / Math.max(1, des.length);
  const p95De = des[Math.min(des.length - 1, Math.floor(des.length * 0.95))] ?? 0;

  const patches: PatchParityMetric[] = Object.entries(buckets).map(([region, b]) => {
    const inv = b.cnt > 0 ? 1 / b.cnt : 0;
    return {
      region,
      sampleCount: b.cnt,
      gsRgb: [+(b.gr * inv).toFixed(3), +(b.gg * inv).toFixed(3), +(b.gb * inv).toFixed(3)],
      resolveRgb: [+(b.rr * inv).toFixed(3), +(b.rg * inv).toFixed(3), +(b.rb * inv).toFixed(3)],
      deltaL: +(b.dL * inv).toFixed(4),
      meanDeltaE2000: +(b.dE * inv).toFixed(2),
    };
  });

  // A grade/CST keeps luma strongly correlated; a different shot does not. Below 0.5 the ΔE is meaningless.
  const cov = sGR / n - (sG / n) * (sR / n);
  const varG = sGG / n - (sG / n) ** 2;
  const varR = sRR / n - (sR / n) ** 2;
  const lumaCorr = varG > 1e-8 && varR > 1e-8 ? cov / Math.sqrt(varG * varR) : 1;
  const differentFrame = lumaCorr < 0.5;

  let verdict: VisorVsResolveParityReport['verdict'] = 'MATCH_EXACT';
  let summary = `Paridad exacta GradeSplit ↔ DaVinci Resolve (ΔE2000 medio ${meanDe.toFixed(2)}, p95 ${p95De.toFixed(2)}).`;
  if (meanDe >= 3.5 || p95De >= 9.0) {
    verdict = 'MISMATCH_INVESTIGATE';
    summary = `Discrepancia detectada (ΔE2000 medio ${meanDe.toFixed(2)}, p95 ${p95De.toFixed(2)}): revisa Color Management, doble CST o si el clip/frame difiere.`;
  } else if (meanDe >= 1.6) {
    verdict = 'MATCH_CLOSE';
    summary = `Paridad cercana aceptable (ΔE2000 medio ${meanDe.toFixed(2)}, p95 ${p95De.toFixed(2)}): diferencias menores por interpolación o decodificador de video.`;
  }

  if (differentFrame) {
    verdict = 'MISMATCH_INVESTIGATE';
    summary = `No se comparan el mismo cuadro (correlación de luminancia ${lumaCorr.toFixed(2)}): el visor y Resolve muestran imágenes distintas, así que el ΔE2000 (${meanDe.toFixed(2)}) no es válido. Carga en el visor el clip activo de Resolve y repite.`;
  }

  return {
    timestamp: new Date().toLocaleTimeString(),
    verdict,
    summary,
    maeRgb: [+(errR / n).toFixed(4), +(errG / n).toFixed(4), +(errB / n).toFixed(4)],
    maeLuma: +(errL / n).toFixed(4),
    meanDeltaE2000: +meanDe.toFixed(2),
    p95DeltaE2000: +p95De.toFixed(2),
    maxDiffRgb: +maxD.toFixed(4),
    gsClipBlackPct: +((gsBlk / n) * 100).toFixed(2),
    resolveClipBlackPct: +((resBlk / n) * 100).toFixed(2),
    gsClipWhitePct: +((gsWht / n) * 100).toFixed(2),
    resolveClipWhitePct: +((resWht / n) * 100).toFixed(2),
    patches,
    lumaCorrelation: +lumaCorr.toFixed(3),
  };
}

/**
 * Validates gamma/gamut roundtrip neutrality and 33³ vs 65³ CST LUT precision
 * across the 4 primary cinema Log profiles: DJI D-Log M, Sony S-Log3, Panasonic V-Log, BMD Film Gen 5.
 */
export function runCameraLogAndCubePrecisionValidation(): ResolveValidationSuiteReport {
  const targets: Array<{ id: InputColorSpaceId; label: string }> = [
    { id: 'dlog_m', label: 'DJI D-Log M' },
    { id: 'slog3', label: 'Sony S-Log3 / S-Gamut3.Cine' },
    { id: 'vlog', label: 'Panasonic V-Log / V-Gamut' },
    { id: 'bmdfilm5', label: 'Blackmagic Film Gen 5' },
  ];

  // Shared 33³ and 65³ Output CST LUTs (DWG -> Rec.709 DRT)
  const out33 = compileDwgToRec709Lut3D(33, false);
  const out65 = compileDwgToRec709Lut3D(65, false);

  // Calibrated legal camera Log test lattice (above S-Log3 0.093 / V-Log 0.125 sensor black floor!)
  const testTriplets: Array<[number, number, number]> = [];
  const levels = [0.14, 0.22, 0.34, 0.48, 0.66, 0.84];
  for (const r of levels) {
    for (const g of levels) {
      for (const b of levels) {
        // Keep realistic camera Log chromaticities (within ±0.18 of luma)
        const m = (r + g + b) / 3;
        if (Math.abs(r - m) <= 0.16 && Math.abs(g - m) <= 0.16 && Math.abs(b - m) <= 0.16) {
          testTriplets.push([r, g, b]);
        }
      }
    }
  }

  const cameras: CameraLogValidationRow[] = [];

  for (const cam of targets) {
    const in33 = compileInputCstLut3D(cam.id, 33, null, 'dwg');
    const in65 = compileInputCstLut3D(cam.id, 65, null, 'dwg');

    let rtDeSum = 0;
    let de33Sum = 0;
    let de65Sum = 0;
    const shDe33: number[] = [];
    const shDe65: number[] = [];

    for (const [r, g, b] of testTriplets) {
      // Exact analytic DWG roundtrip vs Direct Rec.709
      const [dr, dg, db] = applyInputCstRgb(r, g, b, cam.id, null);
      const [dwR, dwG, dwB] = applyInputCstToDwgRgb(r, g, b, cam.id, null);
      const [er, eg, eb] = applyDwgToRec709Rgb(dwR, dwG, dwB, false);
      rtDeSum += deltaE2000Rgb01(dr, dg, db, er, eg, eb);

      // 33³ modular CST pair vs exact float
      const [d33r, d33g, d33b] = sampleLut3DTetrahedral(in33, r, g, b);
      const [o33r, o33g, o33b] = sampleLut3DTetrahedral(out33, d33r, d33g, d33b);
      const e33 = deltaE2000Rgb01(er, eg, eb, o33r, o33g, o33b);
      de33Sum += e33;

      // 65³ modular CST pair vs exact float
      const [d65r, d65g, d65b] = sampleLut3DTetrahedral(in65, r, g, b);
      const [o65r, o65g, o65b] = sampleLut3DTetrahedral(out65, d65r, d65g, d65b);
      const e65 = deltaE2000Rgb01(er, eg, eb, o65r, o65g, o65b);
      de65Sum += e65;

      const avgIn = (r + g + b) / 3;
      if (avgIn <= 0.30) {
        shDe33.push(e33);
        shDe65.push(e65);
      }
    }

    // Neutral gray ramp check (must remain 100% neutral across shadows -> highlights)
    let maxNeuC = 0;
    for (const v of [0.15, 0.25, 0.38, 0.50, 0.65, 0.80]) {
      const [dwR, dwG, dwB] = applyInputCstToDwgRgb(v, v, v, cam.id, null);
      const [er, eg, eb] = applyDwgToRec709Rgb(dwR, dwG, dwB, false);
      const [L, a, b] = rgb01ToOklab(er, eg, eb);
      const [, C] = oklabToOklch(L, a, b);
      if (C > maxNeuC) maxNeuC = C;
    }

    // Shadow & highlight anchor checks
    const [sR, sG, sB] = applyInputCstRgb(0.18, 0.18, 0.18, cam.id, null);
    const [hR, hG, hB] = applyInputCstRgb(0.92, 0.92, 0.92, cam.id, null);
    const [shadowDetailL] = rgb01ToOklab(sR, sG, sB);
    const [highlightRollOffL] = rgb01ToOklab(hR, hG, hB);

    shDe33.sort((a, b) => a - b);
    shDe65.sort((a, b) => a - b);
    const p95Sh33 = shDe33[Math.min(shDe33.length - 1, Math.floor(shDe33.length * 0.95))] ?? 0;
    const p95Sh65 = shDe65[Math.min(shDe65.length - 1, Math.floor(shDe65.length * 0.95))] ?? 0;

    const meanRt = rtDeSum / Math.max(1, testTriplets.length);
    const mean33 = de33Sum / Math.max(1, testTriplets.length);
    const mean65 = de65Sum / Math.max(1, testTriplets.length);

    const passed =
      meanRt <= 0.10 &&
      maxNeuC <= 0.002 &&
      mean65 <= 0.40 &&
      p95Sh65 <= 1.8 &&
      mean65 < mean33;

    cameras.push({
      spaceId: cam.id,
      label: cam.label,
      directVsDwgRoundtripDe2000: +meanRt.toFixed(4),
      neutralGrayMaxChroma: +maxNeuC.toFixed(5),
      shadowDetailL: +shadowDetailL.toFixed(3),
      highlightRollOffL: +highlightRollOffL.toFixed(3),
      lut33VsExactDe2000: +mean33.toFixed(3),
      lut65VsExactDe2000: +mean65.toFixed(3),
      lut33ShadowP95De2000: +p95Sh33.toFixed(2),
      lut65ShadowP95De2000: +p95Sh65.toFixed(2),
      passed,
    });
  }

  const avg33 = cameras.reduce((s, c) => s + c.lut33ShadowP95De2000, 0) / cameras.length;
  const avg65 = cameras.reduce((s, c) => s + c.lut65ShadowP95De2000, 0) / cameras.length;

  return {
    timestamp: new Date().toLocaleTimeString(),
    cameras,
    lut33Vs65Summary: `CST 65³ reduce el error p95 en sombras Log→DWG→Rec.709 de ΔE ${avg33.toFixed(2)} (33³) a ΔE ${avg65.toFixed(2)} (65³) — ${(avg33 / Math.max(0.05, avg65)).toFixed(1)}× mayor precisión.`,
    allPassed: cameras.every((c) => c.passed),
  };
}
