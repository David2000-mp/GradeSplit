/**
 * GradeSplitFilm — Stage 1 Mathematical & Integration Test Suite (Apache-2.0)
 *
 * Verifies:
 *   1. SSOT Parameter Contract (TS + C++17 header sync + clamping/validation)
 *   2. Hurter-Driffield (H&D) characteristic curves (strict monotonicity, C1 continuity, zero hard clip up to +8 EV, Push/Pull)
 *   3. CMY Optical Density & Beer-Lambert transmittance (exact round-trip, subtractive polarity, luminance compensation)
 *   4. DIR Interlayer Couplers (strict neutral gray invariance + chromatic purity enhancement)
 *   5. Original .gsfilm.json Profile Registry & Validator (all 14 profiles, aliases, custom JSON load & invalid rejection)
 *   6. Physical Double-Inversion Film Print (monotonicity, reproducibility, RGB printer lights, Resolve compatibility)
 *   7. Full Pipeline Display Rec.709 Integration & Extended Linear Round-Trip
 *
 * Run with: npm run test:film
 */

import * as fs from 'fs';
import * as path from 'path';
import {
  clampFilmParams,
  DEFAULT_FILM_PARAMS,
  FILM_PARAM_SPECS,
  GSF_OFX_CATEGORY,
  GSF_PLUGIN_BUNDLE,
  STUDIO_SECTIONS,
  validateFilmParams,
} from '../src/engine/generated/filmParams.generated';
import {
  applyCmyOpticalDensity,
  applyDirCouplerMatrix,
  densityToTransmittance,
  displayRec709ToExtendedLinear,
  evalHurterDriffieldDensity,
  evalHurterDriffieldSlope,
  evaluateFilmPrintSceneLinear,
  evaluateNegativeEmulsionSceneLinear,
  extendedLinearToDisplayRec709,
  MID_GRAY_LINEAR,
  transmittanceToDensity,
} from '../src/engine/filmResponseEngine';
import {
  BUILTIN_GSFILM_PROFILES,
  BUILTIN_GSPRINT_PROFILES,
  clearCustomGsFilmProfiles,
  listGsFilmProfiles,
  registerGsFilmProfileFromJson,
  resolveGsFilmProfile,
  resolveGsPrintProfile,
  validateGsFilmProfileJson,
} from '../src/engine/filmProfileRegistry';
import {
  applyPhotochemicalStagesRgb,
  DEFAULT_PHOTOCHEMICAL_LAB,
} from '../src/engine/photochemicalEngine';
import {
  filmParamsToPhotochemicalLab,
  filmParamsToTextureSettings,
  studioStateToFilmParams,
} from '../src/engine/filmParamsAdapter';
import {
  decodeInputToSceneLinearRgb,
  dwgToSceneLinearRec709,
  sceneLinearRec709ToDwg,
} from '../src/engine/colorSpaceEngine';
import { lutWorkerClient, LutWorkerClient, LutJobSuperseded } from '../src/engine/workers/lutWorkerClient';

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string): void {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  [FAIL] ${msg}`);
  }
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

async function main(): Promise<void> {
  console.log('GradeSplitFilm — Stage 1 Mathematical Verification Suite');

  // ---------------------------------------------------------------------------
  // 1. SSOT PARAMETER CONTRACT
  // ---------------------------------------------------------------------------
  section('1. SSOT Parameter Contract');
  assert(STUDIO_SECTIONS.length === 8, `Expected 8 studio sections (got ${STUDIO_SECTIONS.length})`);
  assert(GSF_PLUGIN_BUNDLE === 'GradeSplitFilm.ofx.bundle', `Bundle name matches decision (${GSF_PLUGIN_BUNDLE})`);
  assert(GSF_OFX_CATEGORY === 'GradeSplit', `OFX category matches decision (${GSF_OFX_CATEGORY})`);

  const defValidation = validateFilmParams(DEFAULT_FILM_PARAMS);
  assert(defValidation.valid, `DEFAULT_FILM_PARAMS valid (${defValidation.errors.join('; ')})`);

  const clamped = clampFilmParams({
    film: { ...DEFAULT_FILM_PARAMS.film, pushPullEv: 99, dirCouplerStrength: -5 },
    print: { ...DEFAULT_FILM_PARAMS.print, printerLightR: 50 },
  });
  assert(clamped.film.pushPullEv === 2.0, `Clamp pushPullEv upper bound -> 2.0 (got ${clamped.film.pushPullEv})`);
  assert(clamped.film.dirCouplerStrength === 0.0, `Clamp dirCouplerStrength lower bound -> 0.0 (got ${clamped.film.dirCouplerStrength})`);
  assert(clamped.print.printerLightR === 12.0, `Clamp printerLightR upper bound -> 12.0 (got ${clamped.print.printerLightR})`);

  // Verify C++17 generated header matches every ofxId in schema
  const cppHeaderPath = path.resolve(__dirname, '..', 'core', 'include', 'gradesplit_params.h');
  assert(fs.existsSync(cppHeaderPath), `Generated C++ header exists at ${cppHeaderPath}`);
  const cppText = fs.readFileSync(cppHeaderPath, 'utf8');
  let missingOfxIds = 0;
  for (const spec of FILM_PARAM_SPECS) {
    if (!cppText.includes(`"${spec.ofxId}"`)) missingOfxIds++;
  }
  assert(missingOfxIds === 0, `All ${FILM_PARAM_SPECS.length} SSOT OpenFX IDs present in core/include/gradesplit_params.h`);

  // Verify SSOT adapter round-trip
  const hydratedLab = filmParamsToPhotochemicalLab(DEFAULT_FILM_PARAMS);
  const hydratedTex = filmParamsToTextureSettings(DEFAULT_FILM_PARAMS);
  const roundTripParams = studioStateToFilmParams({
    inputSpace: DEFAULT_FILM_PARAMS.input.inputSpace,
    workingSpace: DEFAULT_FILM_PARAMS.input.workingSpace,
    exposureEv: DEFAULT_FILM_PARAMS.input.exposureEv,
    tempShift: DEFAULT_FILM_PARAMS.input.tempShift,
    tintShift: DEFAULT_FILM_PARAMS.input.tintShift,
    lab: hydratedLab,
    filmTexture: hydratedTex,
    maskOverlay: DEFAULT_FILM_PARAMS.masks.overlayMode,
    skinProtection: DEFAULT_FILM_PARAMS.masks.skinProtection,
    foliageProtection: DEFAULT_FILM_PARAMS.masks.foliageProtection,
    earthRichness: DEFAULT_FILM_PARAMS.masks.earthRichness,
  });
  assert(validateFilmParams(roundTripParams).valid, 'SSOT adapter round-trip produces valid GradeSplitFilmParams');

  // ---------------------------------------------------------------------------
  // 2. HURTER-DRIFFIELD (H&D) CURVES
  // ---------------------------------------------------------------------------
  section('2. Hurter-Driffield (H&D) Sensitometric Curves');
  let monoFailures = 0;
  let c1MaxErr = 0;
  let hardClipFailures = 0;

  for (const profile of BUILTIN_GSFILM_PROFILES) {
    for (const ch of ['r', 'g', 'b'] as const) {
      const curve = profile.hdCurves[ch];
      // Strict monotonicity across -6 EV .. +8 EV (200 steps)
      let prevD = -Infinity;
      for (let i = 0; i <= 200; i++) {
        const ev = -6 + (14 * i) / 200;
        const log10RelE = ev * Math.LOG10E * Math.LN2;
        const d = evalHurterDriffieldDensity(log10RelE, curve, 0, 0);
        if (!(d > prevD)) monoFailures++;
        prevD = d;
      }
      // C1 continuity check at u = 0 (left & right finite differences vs analytical slope)
      const eps = 1e-5;
      const hCenter = -curve.logEOffset;
      const dLeft =
        (evalHurterDriffieldDensity(hCenter, curve) -
          evalHurterDriffieldDensity(hCenter - eps, curve)) /
        eps;
      const dRight =
        (evalHurterDriffieldDensity(hCenter + eps, curve) -
          evalHurterDriffieldDensity(hCenter, curve)) /
        eps;
      const dAna = evalHurterDriffieldSlope(hCenter, curve);
      c1MaxErr = Math.max(c1MaxErr, Math.abs(dLeft - dAna), Math.abs(dRight - dAna));

      // Zero hard highlight clipping up to +5 EV and +8 EV
      const dPlus5 = evalHurterDriffieldDensity(5 * Math.LOG10E * Math.LN2, curve);
      const dPlus8 = evalHurterDriffieldDensity(8 * Math.LOG10E * Math.LN2, curve);
      if (!(dPlus5 < dPlus8 && dPlus8 < curve.dMax)) hardClipFailures++;
    }
  }
  assert(monoFailures === 0, `Strict H&D monotonicity across all 10 film stocks (-6..+8 EV, failures=${monoFailures})`);
  assert(c1MaxErr < 1e-4, `H&D C1 slope continuity at inflection (maxErr=${c1MaxErr.toExponential(2)})`);
  assert(hardClipFailures === 0, `Zero hard highlight clipping up to +8 EV across all stocks (failures=${hardClipFailures})`);

  // Push/Pull behavior on Daylight 250D
  const d250 = resolveGsFilmProfile('gs-daylight-250d');
  const slopePull = evalHurterDriffieldSlope(0, d250.hdCurves.g, -1.5, 0);
  const slopeNom = evalHurterDriffieldSlope(0, d250.hdCurves.g, 0, 0);
  const slopePush = evalHurterDriffieldSlope(0, d250.hdCurves.g, +1.5, 0);
  assert(
    slopePull < slopeNom && slopeNom < slopePush,
    `Push/Pull modulates H&D slope monotonically (pull=${slopePull.toFixed(3)} < nom=${slopeNom.toFixed(3)} < push=${slopePush.toFixed(3)})`
  );

  // ---------------------------------------------------------------------------
  // 3. CMY OPTICAL DENSITY & BEER-LAMBERT TRANSMITTANCE
  // ---------------------------------------------------------------------------
  section('3. CMY Optical Density & Beer-Lambert Transmittance');
  let blMaxErr = 0;
  for (let d = 0.05; d <= 3.0; d += 0.15) {
    const t = densityToTransmittance(d);
    const dBack = transmittanceToDensity(t);
    blMaxErr = Math.max(blMaxErr, Math.abs(dBack - d));
  }
  assert(blMaxErr < 1e-12, `Beer-Lambert D <-> T round-trip exact (maxErr=${blMaxErr.toExponential(2)})`);

  // Positive Cyan reduces Red transmittance (densityComp=false)
  const [cR, cG, cB] = applyCmyOpticalDensity(0, 0, 0, +0.8, 0, 0, false);
  assert(cR < 0 && cG === 0 && cB === 0, `Positive Cyan subtracts Red density channel only (${cR.toFixed(4)}, ${cG}, ${cB})`);

  // Density compensation preserves Rec.709 neutral luminance
  const [ccR, ccG, ccB] = applyCmyOpticalDensity(0, 0, 0, +0.8, -0.3, +0.4, true);
  const weightedSum = 0.2126 * ccR + 0.7152 * ccG + 0.0722 * ccB;
  assert(
    Math.abs(weightedSum) < 1e-12,
    `CMY densityComp=true keeps Rec.709 weighted density shift = 0 (got ${weightedSum.toExponential(2)})`
  );

  // ---------------------------------------------------------------------------
  // 4. DIR INTERLAYER COUPLERS
  // ---------------------------------------------------------------------------
  section('4. DIR Interlayer Couplers');
  let maxNeutralDrift = 0;
  for (const profile of BUILTIN_GSFILM_PROFILES) {
    for (const d of [-0.5, -0.1, 0.0, 0.25, 0.75, 1.4]) {
      const [oC, oM, oY] = applyDirCouplerMatrix(d, d, d, profile.dirMatrix, 1.0);
      maxNeutralDrift = Math.max(
        maxNeutralDrift,
        Math.abs(oC - d),
        Math.abs(oM - d),
        Math.abs(oY - d)
      );
    }
  }
  assert(
    maxNeutralDrift < 1e-12,
    `DIR coupling is 100% neutral-axis invariant across all stocks (maxDrift=${maxNeutralDrift.toExponential(2)})`
  );

  // DIR increases chromatic separation on saturated red patch
  const redNoDir = evaluateNegativeEmulsionSceneLinear(0.55, 0.10, 0.08, d250, {
    pushPullEv: 0,
    density: 0.5,
    dirCouplerStrength: 0.0,
  }).scannedLinearRgb;
  const redWithDir = evaluateNegativeEmulsionSceneLinear(0.55, 0.10, 0.08, d250, {
    pushPullEv: 0,
    density: 0.5,
    dirCouplerStrength: 1.0,
  }).scannedLinearRgb;
  const ratioNoDir = redNoDir[0] / Math.max(1e-6, redNoDir[1]);
  const ratioWithDir = redWithDir[0] / Math.max(1e-6, redWithDir[1]);
  assert(
    ratioWithDir > ratioNoDir,
    `DIR increases Red/Green chromatic purity (${ratioNoDir.toFixed(3)} -> ${ratioWithDir.toFixed(3)})`
  );

  // ---------------------------------------------------------------------------
  // 5. .GSFILM.JSON PROFILE REGISTRY & VALIDATOR
  // ---------------------------------------------------------------------------
  section('5. Original .gsfilm.json Profiles & Registry');
  assert(BUILTIN_GSFILM_PROFILES.length === 10, `10 built-in film profiles loaded (${BUILTIN_GSFILM_PROFILES.length})`);
  assert(BUILTIN_GSPRINT_PROFILES.length === 4, `4 built-in print profiles loaded (${BUILTIN_GSPRINT_PROFILES.length})`);

  let schemaErrors = 0;
  for (const p of [...BUILTIN_GSFILM_PROFILES, ...BUILTIN_GSPRINT_PROFILES]) {
    const res = validateGsFilmProfileJson(p);
    if (!res.valid) {
      schemaErrors++;
      console.error(`  Invalid built-in profile ${p.id}: ${res.errors.join(', ')}`);
    }
  }
  assert(schemaErrors === 0, 'All 14 built-in .gsfilm.json profiles pass strict v2 validation');

  // Legacy aliases resolve seamlessly
  assert(resolveGsFilmProfile('neutral-250d').id === 'gs-daylight-250d', 'Legacy alias neutral-250d -> gs-daylight-250d');
  assert(resolveGsFilmProfile('tungsten-500t').id === 'gs-tungsten-500t', 'Legacy alias tungsten-500t -> gs-tungsten-500t');
  assert(resolveGsFilmProfile('silver-400-bw').id === 'gs-argentum-400', 'Legacy alias silver-400-bw -> gs-argentum-400');
  assert(resolveGsPrintProfile('cine-print-d65')?.id === 'gs-print-cinema-d65', 'Legacy alias cine-print-d65 -> gs-print-cinema-d65');
  assert(resolveGsPrintProfile('resolve-2383-d65') === null, 'Resolve LUT ID resolve-2383-d65 deferred cleanly to Resolve LUT path');

  // B&W Ortho vs Panchromatic spectral difference on deep red
  const ortho = resolveGsFilmProfile('gs-ortho-80');
  const pan = resolveGsFilmProfile('gs-argentum-400');
  const redOrtho = evaluateNegativeEmulsionSceneLinear(0.7, 0.05, 0.05, ortho, {
    pushPullEv: 0,
    density: 0.5,
    dirCouplerStrength: 1,
  }).scannedLinearRgb;
  const redPan = evaluateNegativeEmulsionSceneLinear(0.7, 0.05, 0.05, pan, {
    pushPullEv: 0,
    density: 0.5,
    dirCouplerStrength: 1,
  }).scannedLinearRgb;
  assert(
    Math.abs(redOrtho[0] - redOrtho[1]) < 1e-12 && redOrtho[0] < redPan[0],
    `B&W Ortho suppresses red vs Panchromatic (ortho=${redOrtho[0].toFixed(4)} < pan=${redPan[0].toFixed(4)})`
  );

  // Runtime custom JSON profile registration + invalid rejection
  const customProfile = {
    ...d250,
    id: 'gs-custom-test-160',
    name: 'Custom Community 160D',
    shortName: 'Custom 160D',
  };
  const regOk = registerGsFilmProfileFromJson(JSON.stringify(customProfile));
  assert(regOk.ok && listGsFilmProfiles().some((p) => p.id === 'gs-custom-test-160'), 'Custom community .gsfilm.json loads & registers cleanly');

  const badDirProfile = {
    ...customProfile,
    id: 'gs-bad-dir',
    dirMatrix: [1.5, 0.2, 0.2, 0, 1, 0, 0, 0, 1], // row 0 sums to 1.9!
  };
  const regBad = registerGsFilmProfileFromJson(JSON.stringify(badDirProfile));
  assert(!regBad.ok && regBad.errors.length > 0, `Invalid .gsfilm.json rejected (${regBad.errors[0]})`);
  clearCustomGsFilmProfiles();

  // ---------------------------------------------------------------------------
  // 6. PHYSICAL DOUBLE-INVERSION FILM PRINT
  // ---------------------------------------------------------------------------
  section('6. Physical Double-Inversion Film Print');
  const cinemaPrint = resolveGsPrintProfile('gs-print-cinema-d65')!;
  let printMonoFails = 0;
  let prevPrintY = -1;
  for (let i = 0; i <= 100; i++) {
    const ev = -4 + (9 * i) / 100; // -4 EV .. +5 EV
    const E = MID_GRAY_LINEAR * Math.pow(2, ev);
    const [pr, pg, pb] = evaluateFilmPrintSceneLinear(E, E, E, cinemaPrint, {
      exposureEv: 0,
      printerLightR: 0,
      printerLightG: 0,
      printerLightB: 0,
      contrast: 0,
      density: 0.5,
      saturation: 0,
    });
    const Y = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
    if (!(Y > prevPrintY)) printMonoFails++;
    prevPrintY = Y;
  }
  assert(printMonoFails === 0, `Film Print strictly monotonic from -4 EV to +5 EV (failures=${printMonoFails})`);

  // Bit-for-bit deterministic reproducibility
  const runA = evaluateFilmPrintSceneLinear(0.28, 0.18, 0.11, cinemaPrint, {
    exposureEv: 0.15,
    printerLightR: 3,
    printerLightG: -1,
    printerLightB: -2,
    contrast: 0.1,
    density: 0.6,
    saturation: 0.05,
  });
  const runB = evaluateFilmPrintSceneLinear(0.28, 0.18, 0.11, cinemaPrint, {
    exposureEv: 0.15,
    printerLightR: 3,
    printerLightG: -1,
    printerLightB: -2,
    contrast: 0.1,
    density: 0.6,
    saturation: 0.05,
  });
  assert(
    runA[0] === runB[0] && runA[1] === runB[1] && runA[2] === runB[2],
    'Film Print produces bit-for-bit reproducible results'
  );

  // RGB Printer Lights polarity (+R warms / boosts Red relative to Green)
  const pBase = evaluateFilmPrintSceneLinear(0.18, 0.18, 0.18, cinemaPrint, {
    exposureEv: 0,
    printerLightR: 0,
    printerLightG: 0,
    printerLightB: 0,
    contrast: 0,
    density: 0.5,
    saturation: 0,
  });
  const pWarmR = evaluateFilmPrintSceneLinear(0.18, 0.18, 0.18, cinemaPrint, {
    exposureEv: 0,
    printerLightR: +6,
    printerLightG: 0,
    printerLightB: 0,
    contrast: 0,
    density: 0.5,
    saturation: 0,
  });
  const pCoolB = evaluateFilmPrintSceneLinear(0.18, 0.18, 0.18, cinemaPrint, {
    exposureEv: 0,
    printerLightR: 0,
    printerLightG: 0,
    printerLightB: +6,
    contrast: 0,
    density: 0.5,
    saturation: 0,
  });
  assert(
    pWarmR[0] > pBase[0] && pCoolB[2] > pBase[2],
    `RGB Printer Lights polarity verified (+R: ${pBase[0].toFixed(4)}->${pWarmR[0].toFixed(4)}, +B: ${pBase[2].toFixed(4)}->${pCoolB[2].toFixed(4)})`
  );

  // ---------------------------------------------------------------------------
  // 7. DISPLAY EXTENDED-LINEAR ROUND-TRIP & PIPELINE INTEGRATION
  // ---------------------------------------------------------------------------
  section('7. Extended Linear Round-Trip, Scene-Linear DWG & Full Pipeline');
  let extRtMaxErr = 0;
  for (let i = 0; i <= 255; i++) {
    const x = i / 255;
    const rt = extendedLinearToDisplayRec709(displayRec709ToExtendedLinear(x));
    extRtMaxErr = Math.max(extRtMaxErr, Math.abs(rt - x));
  }
  assert(extRtMaxErr < 1e-12, `Display Rec.709 <-> Extended Linear round-trip exact (maxErr=${extRtMaxErr.toExponential(2)})`);

  // Scene-linear <-> DWG round-trip helper
  const slIn = decodeInputToSceneLinearRgb(0.41, 0.41, 0.41, 'slog3');
  const dwg = sceneLinearRec709ToDwg(slIn[0], slIn[1], slIn[2]);
  const slOut = dwgToSceneLinearRec709(dwg[0], dwg[1], dwg[2]);
  const dwgRtErr = Math.max(
    Math.abs(slOut[0] - slIn[0]),
    Math.abs(slOut[1] - slIn[1]),
    Math.abs(slOut[2] - slIn[2])
  );
  assert(dwgRtErr < 1e-6, `Scene-Linear <-> DWG helper round-trip exact (maxErr=${dwgRtErr.toExponential(2)})`);

  // Full chained applyPhotochemicalStagesRgb (Negative + Developer + Compression + CMY + Print)
  const fullLab = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    negative: { ...DEFAULT_PHOTOCHEMICAL_LAB.negative, enabled: true, profileId: 'gs-daylight-250d', pushPullEv: 0.5 },
    developer: { ...DEFAULT_PHOTOCHEMICAL_LAB.developer, enabled: true, contrast: 0.1 },
    compression: { ...DEFAULT_PHOTOCHEMICAL_LAB.compression, enabled: true, rollOff: 0.4 },
    cmyHead: { ...DEFAULT_PHOTOCHEMICAL_LAB.cmyHead, enabled: true, cyan: 0.15, magenta: -0.05, yellow: 0.1, densityComp: true },
    print: { ...DEFAULT_PHOTOCHEMICAL_LAB.print, enabled: true, profileId: 'gs-print-cinema-d65', printerLightR: 2 },
  };
  let finiteFails = 0;
  for (let i = 0; i <= 16; i++) {
    const v = i / 16;
    const [ro, go, bo] = applyPhotochemicalStagesRgb(v, v * 0.9, v * 0.8, fullLab);
    if (!Number.isFinite(ro) || !Number.isFinite(go) || !Number.isFinite(bo) || ro < 0 || ro > 1 || go < 0 || go > 1 || bo < 0 || bo > 1) {
      finiteFails++;
    }
  }
  assert(finiteFails === 0, 'Full chained applyPhotochemicalStagesRgb produces clean finite [0..1] RGB across full ramp');

  // Verify off-thread LUT worker (with Node sync fallback) matches direct evaluation bit-for-bit
  const compiled17 = await lutWorkerClient.compilePhotochemicalLut3D(17, fullLab);
  assert(
    compiled17.size === 17 && compiled17.data.length === 17 * 17 * 17 * 3,
    `lutWorkerClient compiled 17³ LUT (${compiled17.data.length} floats)`
  );
  const midIdx = (8 * 17 * 17 + 8 * 17 + 8) * 3;
  const directMid = applyPhotochemicalStagesRgb(0.5, 0.5, 0.5, fullLab);
  const lutDiff = Math.max(
    Math.abs(compiled17.data[midIdx] - directMid[0]),
    Math.abs(compiled17.data[midIdx + 1] - directMid[1]),
    Math.abs(compiled17.data[midIdx + 2] - directMid[2])
  );
  assert(lutDiff < 1e-6, `lutWorkerClient matches direct evaluation (maxDiff=${lutDiff.toExponential(2)})`);

  // #24 stale LUT jobs are superseded; the busy worker is restarted and other kinds are replayed
  {
    interface FakeMsg { id: number; kind: string }
    const made: FakeWorker[] = [];
    class FakeWorker {
      terminated = false;
      posted: FakeMsg[] = [];
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: { message: string }) => void) | null = null;
      constructor() { made.push(this); }
      postMessage(m: FakeMsg) { this.posted.push(m); }
      terminate() { this.terminated = true; }
    }
    class TestClient extends LutWorkerClient {
      protected createWorker(): Worker { return new FakeWorker() as unknown as Worker; }
    }
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = {};
    g.Worker = FakeWorker;
    try {
      const c = new TestClient();
      const p1 = c.compilePhotochemicalLut3D(17, fullLab);
      const other = c.compileOutputCstLut3D(17, false);
      const p1Result = p1.then(() => 'resolved', (e) => (e instanceof LutJobSuperseded ? 'superseded' : 'error'));
      const p2 = c.compilePhotochemicalLut3D(33, fullLab);
      const w0 = made[0], w1 = made[1];
      assert(made.length === 2 && w0.terminated, 'Superseding request restarts the busy LUT worker');
      assert((await p1Result) === 'superseded', 'Stale LUT job rejects with LutJobSuperseded');
      const replayed = w1.posted.map((m) => m.kind).join(',');
      assert(replayed === 'output_cst,photochemical', `Other-kind job is replayed, then the new job runs (${replayed})`);
      w1.onmessage?.({ data: { id: w1.posted[0].id, size: 17, data: new Float32Array(17 * 17 * 17 * 3), elapsedMs: 0 } });
      w1.onmessage?.({ data: { id: w1.posted[1].id, size: 33, data: new Float32Array(33 * 33 * 33 * 3), elapsedMs: 0 } });
      const [o, n] = await Promise.all([other, p2]);
      assert(o.size === 17 && n.size === 33, 'Replayed and latest jobs both resolve with their own LUT');
      c.dispose();
    } finally {
      delete g.window;
      delete g.Worker;
    }
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
