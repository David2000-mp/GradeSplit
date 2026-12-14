/**
 * GradeSplitFilm — 3-Way Cross-Language Parity Test (TypeScript <-> C++17 <-> CUDA sm_120)
 *
 * Runs the compiled native gradesplit_core_tests.exe, parses its GOLDEN_COLOR[0..5] and
 * PCG32 golden sample outputs, and compares them directly against TypeScript
 * (photochemicalEngine.ts + cpuOpticalReference.ts) using CIE ΔE2000.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  applyPhotochemicalStagesRgb,
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from '../src/engine/photochemicalEngine';
import { deltaE2000Rgb01 } from '../src/engine/oklabEngine';
import { applyInputCstRgb, InputColorSpaceId } from '../src/engine/colorSpaceEngine';
import { pcg32Float01, pcg32Seed4 } from '../src/engine/cpuOpticalReference';

function main(): void {
  const root = path.resolve(__dirname, '..');
  const testExe = path.join(root, 'ofx', 'build', 'gradesplit_core_tests.exe');
  const stdout = execFileSync(testExe, { encoding: 'utf8' });

  // 1. Verify bit-exact PCG32 parity
  const pcgMatch = stdout.match(/PCG32 golden sample\(123,456,7,1337\) = ([0-9.]+)/);
  if (!pcgMatch) throw new Error('Missing PCG32 golden sample in native output');
  const cppPcg = Number(pcgMatch[1]);
  const tsPcg = Number(pcg32Float01({ s: pcg32Seed4(123, 456, 7, 1337) }).toFixed(8));
  console.log(`PCG32 Parity -> TS: ${tsPcg.toFixed(8)} | C++/CUDA: ${cppPcg.toFixed(8)} | diff=${Math.abs(tsPcg - cppPcg).toExponential(2)}`);
  if (Math.abs(tsPcg - cppPcg) > 1e-8) {
    throw new Error(`PCG32 mismatch: TS=${tsPcg} vs C++=${cppPcg}`);
  }

  // 2. Verify 6 Macbeth/skin/foliage/gray/highlight color patches across full Film + DIR + CMY + Print chain
  const lab: PhotochemicalLabState = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    negative: {
      ...DEFAULT_PHOTOCHEMICAL_LAB.negative,
      enabled: true,
      profileId: 'gs-tungsten-500t',
      engineMode: 'physical_hd',
      pushPullEv: 0.4,
      dirCouplerStrength: 1.2,
    },
    cmyHead: {
      ...DEFAULT_PHOTOCHEMICAL_LAB.cmyHead,
      enabled: true,
      cyan: 0.12,
      magenta: 0.0,
      yellow: 0.08,
      densityComp: true,
    },
    print: {
      ...DEFAULT_PHOTOCHEMICAL_LAB.print,
      enabled: true,
      profileId: 'gs-print-cinema-d65',
      engineMode: 'physical_hd',
      printerLightR: 2.0,
    },
  };

  const patches: Array<{ name: string; rgb: [number, number, number] }> = [
    { name: 'Dark Gray', rgb: [0.18, 0.18, 0.18] },
    { name: 'Mid Gray', rgb: [0.50, 0.50, 0.50] },
    { name: 'Highlight', rgb: [0.85, 0.85, 0.85] },
    { name: 'Skin Tone', rgb: [0.76, 0.56, 0.44] },
    { name: 'Foliage', rgb: [0.24, 0.48, 0.22] },
    { name: 'Sky Blue', rgb: [0.26, 0.48, 0.78] },
  ];

  console.log('\nPATCH       | TS RGB                | C++/CUDA RGB          | ΔE2000 | STATUS');
  console.log('-'.repeat(80));
  let maxDe = 0;
  for (let i = 0; i < patches.length; i++) {
    const re = new RegExp(`GOLDEN_COLOR\\[${i}\\]=([0-9.]+),([0-9.]+),([0-9.]+)`);
    const m = stdout.match(re);
    if (!m) throw new Error(`Missing GOLDEN_COLOR[${i}] in native output`);
    const cppRgb: [number, number, number] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const tsRgb = applyPhotochemicalStagesRgb(
      patches[i].rgb[0],
      patches[i].rgb[1],
      patches[i].rgb[2],
      lab
    );
    const de = deltaE2000Rgb01(tsRgb[0], tsRgb[1], tsRgb[2], cppRgb[0], cppRgb[1], cppRgb[2]);
    maxDe = Math.max(maxDe, de);
    const ok = de < 0.05;
    console.log(
      `${patches[i].name.padEnd(11)} | ${tsRgb.map((v) => v.toFixed(4)).join(',')} | ${cppRgb.map((v) => v.toFixed(4)).join(',')} | ${de.toFixed(4)} | ${ok ? 'PASS' : 'FAIL'}`
    );
    if (!ok) throw new Error(`Cross-language ΔE2000 too high on ${patches[i].name}: ${de}`);
  }
  console.log(`\n3-WAY CROSS-LANGUAGE PARITY PASSED (Max ΔE2000 = ${maxDe.toFixed(5)} < 0.05)`);

  // 3. Input CST of the 13 camera spaces (C++ hardcoded 5-digit matrices vs TS exact-primaries matrices)
  const spaces: InputColorSpaceId[] = [
    'rec709', 'slog3', 'bmdfilm5', 'logc3', 'logc4', 'clog3', 'vlog', 'dlog_m', 'dlog',
    'redlog3g10', 'applelog', 'davinci_intermediate', 'generic_log',
  ];
  const inPatches: Array<[number, number, number]> = [
    [0.10, 0.10, 0.10], [0.35, 0.35, 0.35], [0.55, 0.55, 0.55], [0.70, 0.70, 0.70],
    [0.45, 0.38, 0.30], [0.30, 0.45, 0.35], [0.30, 0.35, 0.55],
  ];
  console.log('\nINPUT CST (13 spaces) | max ΔE2000 over 7 patches');
  let maxIn = 0;
  const inFails: string[] = [];
  spaces.forEach((id, s) => {
    let worst = 0;
    inPatches.forEach((p, i) => {
      const m = stdout.match(new RegExp(`GOLDEN_INPUT\\[${s}\\]\\[${i}\\]=([0-9.\\-]+),([0-9.\\-]+),([0-9.\\-]+)`));
      if (!m) throw new Error(`Missing GOLDEN_INPUT[${s}][${i}]`);
      const ts = applyInputCstRgb(p[0], p[1], p[2], id);
      worst = Math.max(worst, deltaE2000Rgb01(ts[0], ts[1], ts[2], Number(m[1]), Number(m[2]), Number(m[3])));
    });
    maxIn = Math.max(maxIn, worst);
    console.log(`  ${id.padEnd(22)} ${worst.toFixed(4)} ${worst < 0.05 ? 'PASS' : 'FAIL'}`);
    if (worst >= 0.05) inFails.push(id);
  });

  // 4. Developer + Compression + Expand chain
  const stageLab: PhotochemicalLabState = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    developer: { enabled: true, contrast: 0.3, gamma: 0.1, colorSeparation: 0.4, colorBoost: 0.3 },
    compression: { enabled: true, rollOff: 0.6, shoulder: 0.65, whitePoint: 0.95, shadowProtect: 0.6 },
    expand: { enabled: true, blackPoint: 0.03, whitePoint: 0.97, shadowRecovery: 0.2, highlightRecovery: 0.15 },
  };
  const stPatches: Array<[number, number, number]> = [
    [0.18, 0.18, 0.18], [0.5, 0.5, 0.5], [0.85, 0.85, 0.85], [0.76, 0.56, 0.44],
    [0.24, 0.48, 0.22], [0.26, 0.48, 0.78], [0.8, 0.15, 0.12], [0.95, 0.9, 0.7],
  ];
  console.log('\nDEVELOPER+COMPRESSION+EXPAND | ΔE2000');
  let maxSt = 0;
  stPatches.forEach((p, i) => {
    const m = stdout.match(new RegExp(`GOLDEN_STAGES\\[${i}\\]=([0-9.\\-]+),([0-9.\\-]+),([0-9.\\-]+)`));
    if (!m) throw new Error(`Missing GOLDEN_STAGES[${i}]`);
    const ts = applyPhotochemicalStagesRgb(p[0], p[1], p[2], stageLab);
    const de = deltaE2000Rgb01(ts[0], ts[1], ts[2], Number(m[1]), Number(m[2]), Number(m[3]));
    maxSt = Math.max(maxSt, de);
    console.log(`  patch ${i} ${de.toFixed(4)} ${de < 0.05 ? 'PASS' : 'FAIL'}`);
  });
  // 5. Full chain with Print Split-Tone trims + Skin/Foliage/Earth guards + 6-Hue Subtractive Dye
  const fullLab: PhotochemicalLabState = {
    ...lab,
    print: { ...lab.print, shadowWarm: 0.15, shadowTint: -0.1, highlightWarm: -0.12, highlightTint: 0.08 },
    guards: {
      skinProtection: 0.5, foliageProtection: 0.4, earthRichness: 0.3,
      dyeRedHue: 10, dyeYellowHue: -8, dyeGreenHue: 12, dyeCyanHue: -10, dyeBlueHue: 15,
      dyeBlueSat: 0.2, dyeGreenSat: -0.15, dyeWarmSat: 0.25,
    },
  };
  const fullPatches: Array<[string, [number, number, number]]> = [
    ['red', [0.8, 0.15, 0.12]], ['orange', [0.85, 0.5, 0.15]], ['yellow', [0.85, 0.8, 0.2]], ['lime', [0.55, 0.8, 0.15]],
    ['green', [0.24, 0.48, 0.22]], ['cyan', [0.15, 0.7, 0.7]], ['blue', [0.26, 0.48, 0.78]], ['magenta', [0.75, 0.2, 0.65]],
    ['skin', [0.76, 0.56, 0.44]], ['dark skin', [0.45, 0.3, 0.22]], ['earth', [0.55, 0.4, 0.22]], ['gray', [0.5, 0.5, 0.5]],
    ['light skin I', [1.0, 0.878, 0.769]], ['tungsten tan', [0.85, 0.6, 0.3]], ['mixed light', [0.95, 0.8, 0.62]],
    ['brick', [0.59, 0.24, 0.18]], ['sand', [0.76, 0.7, 0.5]], ['pine wood', [0.78, 0.59, 0.35]],
  ];
  console.log('\nFULL CHAIN + SPLIT-TONE TRIMS + OKLCh GUARDS + 6-HUE DYE | ΔE2000');
  let maxFull = 0;
  fullPatches.forEach(([name, p], i) => {
    const m = stdout.match(new RegExp(`GOLDEN_FULL\\[${i}\\]=([0-9.\\-]+),([0-9.\\-]+),([0-9.\\-]+)`));
    if (!m) throw new Error(`Missing GOLDEN_FULL[${i}]`);
    const ts = applyPhotochemicalStagesRgb(p[0], p[1], p[2], fullLab);
    const de = deltaE2000Rgb01(ts[0], ts[1], ts[2], Number(m[1]), Number(m[2]), Number(m[3]));
    maxFull = Math.max(maxFull, de);
    console.log(`  ${name.padEnd(10)} ${de.toFixed(4)} ${de < 0.05 ? 'PASS' : 'FAIL'}`);
  });

  console.log(`\nInput CST max ΔE2000 = ${maxIn.toFixed(4)} | Stages max ΔE2000 = ${maxSt.toFixed(4)} | Full+Dye max ΔE2000 = ${maxFull.toFixed(4)}`);
  if (inFails.length || maxSt >= 0.05 || maxFull >= 0.05) {
    throw new Error(`Cross-language parity FAILED: input spaces [${inFails.join(', ')}], stages ΔE ${maxSt.toFixed(4)}, full+dye ΔE ${maxFull.toFixed(4)}`);
  }
}

main();
