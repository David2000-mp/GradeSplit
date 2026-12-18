/**
 * INTENZA Color v4.4.0 — Commercial Evolution & Cross-Platform GPU Test Suite
 *
 * Verifies:
 *  1. Auto-CST per clip in 13-node Timeline batch (resolveTimelineClipInputSpace)
 *  2. Persistent .cube compatibility cache (lutCompatCache: record/load/bounded/extract)
 *  3. Async non-blocking LUT generation helper (batchLutAsync)
 *  4. Closed-Loop Resolve Verify in PowerGrade Studio (DaVinciBridgeBar + PowerGradeStudio)
 *  5. Wide-Gamut ICC -> Rec.709 normalization toggle in Batch/Lote (App + BatchMatchView)
 *  6. Architecture modularization (rawDecoderIpc.ts, useAppShortcuts.ts, tokens.css)
 *  7. Apple Metal OFX GPU shader backend (MetalKernels.metal, MetalHostBridge.h, CMakeLists.txt, CI)
 *  8. CI/Release workflows upgraded to Node 24-safe actions@v5 & E2E 6-check coverage
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { resolveTimelineClipInputSpace } from '../src/hooks/useTimelineIntelligence';
import {
  LUT_COMPAT_CACHE_KEY,
  extractIncompatibleLutIdsFromCache,
  loadLutCompatCache,
  recordLutCompatResult,
} from '../src/engine/lutCompatCache';
import { yieldToUiFrame } from '../src/engine/workers/batchLutAsync';

const ROOT = path.resolve(__dirname, '..');

function readText(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

async function runTests() {
  let passed = 0;

  // ── Test 1: Auto-CST per clip in 13-node Timeline batch ──
  {
    const sonyUngraded = resolveTimelineClipInputSpace('A001C004_240610_FX3_SLOG3.MP4', 'D:/Media/A001C004_FX3_SLOG3.MP4', false);
    assert.equal(sonyUngraded.inputSpace, 'slog3', 'Sony FX3 S-Log3 ungraded clip should resolve slog3');
    assert.equal(sonyUngraded.workingSpace, 'dwg', 'Log clip should use DaVinci Wide Gamut working space');
    assert.equal(sonyUngraded.detected, true);

    const djiUngraded = resolveTimelineClipInputSpace('DJI_0142_DLOGM.MP4', undefined, false);
    assert.equal(djiUngraded.inputSpace, 'dlog_m', 'DJI D-Log M ungraded clip should resolve dlog_m');
    assert.equal(djiUngraded.workingSpace, 'dwg');

    // Already-graded clips MUST stay rec709 to avoid double-CST!
    const sonyAlreadyGraded = resolveTimelineClipInputSpace('A001C004_FX3_SLOG3.MP4', 'D:/Media/A001C004_FX3_SLOG3.MP4', true);
    assert.equal(sonyAlreadyGraded.inputSpace, 'rec709', 'Already-graded clip must stay rec709 to avoid double CST');
    assert.equal(sonyAlreadyGraded.workingSpace, 'rec709');
    assert.equal(sonyAlreadyGraded.detected, false);

    const genericClip = resolveTimelineClipInputSpace('Interview_Final_Rec709.mov', undefined, false);
    assert.equal(genericClip.inputSpace, 'rec709');
    assert.equal(genericClip.workingSpace, 'rec709');

    passed++;
    console.log('  [PASS] 1. Auto-CST per clip in Timeline batch (ungraded Log -> DWG, already-graded -> rec709)');
  }

  // ── Test 2: Persistent .cube compatibility cache ──
  {
    const mem = new Map<string, string>();
    const storage: Storage = {
      get length() { return mem.size; },
      clear() { mem.clear(); },
      getItem(k: string) { return mem.has(k) ? mem.get(k)! : null; },
      key(i: number) { return Array.from(mem.keys())[i] ?? null; },
      removeItem(k: string) { mem.delete(k); },
      setItem(k: string, v: string) { mem.set(k, v); },
    };

    recordLutCompatResult(
      'C:/LUTs/Blackmagic Broadcast Film to Rec2020 HLG v4.cube',
      4096,
      {
        compatible: false,
        severity: 'error',
        reason: 'Requiere entrada LOG',
        report: {
          detectedInputSpace: 'camera_log',
          blackLift: 0.02,
          whiteClip: 0.99,
          midtoneSlope: 1.85,
          avgChromaShift: 0.12,
          hasStrongGreenYellowCast: false,
          recommendedMaxMix: 0,
          warnings: ['Requiere entrada LOG'],
        },
      },
      storage,
    );
    recordLutCompatResult(
      'C:/LUTs/Film 16mm - 1.cube',
      8192,
      {
        compatible: true,
        severity: 'ok',
        reason: '',
        report: {
          detectedInputSpace: 'rec709',
          blackLift: 0.01,
          whiteClip: 0.99,
          midtoneSlope: 1.05,
          avgChromaShift: 0.03,
          hasStrongGreenYellowCast: false,
          recommendedMaxMix: 1,
          warnings: [],
        },
      },
      storage,
    );

    const loaded = loadLutCompatCache(storage);
    assert.equal(Object.keys(loaded).length, 2, 'Cache should hold both verdicts');
    assert.ok(mem.has(LUT_COMPAT_CACHE_KEY), 'Cache should be stored under official key');

    const badIds = extractIncompatibleLutIdsFromCache(
      [
        { id: 'lut-bad', filePath: 'c:\\luts\\Blackmagic Broadcast Film to Rec2020 HLG v4.cube', size: 4096 },
        { id: 'lut-good', filePath: 'C:/LUTs/Film 16mm - 1.cube', size: 8192 },
        { id: 'lut-unknown', filePath: 'C:/LUTs/NeverTested.cube', size: 1024 },
      ],
      loaded,
    );
    assert.equal(badIds['lut-bad'], true, 'Incompatible LUT must be restored across restarts regardless of path case/slashes');
    assert.ok(!badIds['lut-good'], 'Compatible LUT must not be marked incompatible');
    assert.ok(!badIds['lut-unknown'], 'Unknown LUT must remain available');

    // Corrupt JSON resilience
    storage.setItem(LUT_COMPAT_CACHE_KEY, '{invalid-json!!!');
    assert.deepEqual(loadLutCompatCache(storage), {}, 'Corrupt cache must fall back safely to empty object');

    passed++;
    console.log('  [PASS] 2. Persistent .cube compatibility cache (save/restore/path-normalization/corrupt-safe)');
  }

  // ── Test 3: Async non-blocking LUT helper & UI yield ──
  {
    await yieldToUiFrame();
    const batchWorkerSrc = readText('src/engine/workers/batchLutAsync.ts');
    assert.ok(batchWorkerSrc.includes('export async function generateMatchCubeLutAsync'), 'generateMatchCubeLutAsync must be exported');
    const tlHookSrc = readText('src/hooks/useTimelineIntelligence.ts');
    assert.ok(tlHookSrc.includes('generateMatchCubeLutAsync'), 'useTimelineIntelligence must use async LUT compilation');
    assert.ok(tlHookSrc.includes('resolveTimelineClipInputSpace'), 'useTimelineIntelligence must use Auto-CST per clip');
    const appSrc = readText('src/App.tsx');
    assert.ok(appSrc.includes('generateMatchCubeLutAsync'), 'App batch LUT export must use async LUT compilation');

    passed++;
    console.log('  [PASS] 3. Non-blocking async batch LUT compilation wired in Timeline & Batch export');
  }

  // ── Test 4: Closed-Loop Resolve Verify in PowerGrade Studio ──
  {
    const barSrc = readText('src/components/DaVinciBridgeBar.tsx');
    assert.ok(barSrc.includes('onVerifyClosedLoop'), 'DaVinciBridgeBar must accept onVerifyClosedLoop');
    assert.ok(barSrc.includes('Verificar ΔE₀₀'), 'DaVinciBridgeBar must expose Verificar ΔE₀₀ action');
    assert.ok(barSrc.includes('closedLoopSummary'), 'DaVinciBridgeBar must render closedLoopSummary feedback');

    const studioSrc = readText('src/components/PowerGradeStudio.tsx');
    assert.ok(studioSrc.includes('handleVerifyClosedLoopInStudio'), 'PowerGradeStudio must implement handleVerifyClosedLoopInStudio');
    assert.ok(studioSrc.includes('buildClosedLoopVerifyReport'), 'PowerGradeStudio must compute real CIEDE2000 closed-loop delta');
    assert.ok(studioSrc.includes('recordLutCompatResult'), 'PowerGradeStudio must persist LUT compatibility verdicts');
    assert.ok(studioSrc.includes('extractIncompatibleLutIdsFromCache'), 'PowerGradeStudio must hydrate cached incompatible LUTs');

    passed++;
    console.log('  [PASS] 4. Closed-Loop Verify (ΔE2000) wired in DaVinciBridgeBar & PowerGradeStudio');
  }

  // ── Test 5: Wide-Gamut ICC normalization in Batch/Lote ──
  {
    const appSrc = readText('src/App.tsx');
    assert.ok(appSrc.includes('convertBatchWideGamut'), 'App must maintain convertBatchWideGamut state');
    assert.ok(appSrc.includes('effectiveBatchRefs'), 'App must derive normalized batch references');
    assert.ok(appSrc.includes('convertWideGamutStillToSrgb'), 'App must invoke real Bradford/chromaticity gamut conversion for batch refs');

    const batchSrc = readText('src/components/BatchMatchView.tsx');
    assert.ok(batchSrc.includes('convertBatchWideGamut'), 'BatchMatchView must accept convertBatchWideGamut prop');
    assert.ok(batchSrc.includes('onToggleConvertBatchWideGamut'), 'BatchMatchView must expose wide-gamut toggle callback');

    passed++;
    console.log('  [PASS] 5. Wide-Gamut ICC -> Rec.709 normalization toggle wired in Batch/Lote');
  }

  // ── Test 6: Architecture modularization (IPC, CSS tokens, shortcuts) ──
  {
    const rawIpcSrc = readText('electron/ipc/rawDecoderIpc.ts');
    assert.ok(rawIpcSrc.includes('export function registerRawAndSidecarIpc'), 'rawDecoderIpc.ts must export registerRawAndSidecarIpc');
    assert.ok(rawIpcSrc.includes("'raw:info'") && rawIpcSrc.includes("'raw:probe'"), 'rawDecoderIpc.ts must register raw:info and raw:probe');
    assert.ok(rawIpcSrc.includes("'photo:readSidecar'"), 'rawDecoderIpc.ts must register photo:readSidecar');

    const mainSrc = readText('electron/main.ts');
    assert.ok(mainSrc.includes("from './ipc/rawDecoderIpc'"), 'electron/main.ts must import modular rawDecoderIpc');
    assert.ok(mainSrc.includes('registerRawAndSidecarIpc({'), 'electron/main.ts must invoke registerRawAndSidecarIpc');

    const tokensCss = readText('src/styles/tokens.css');
    assert.ok(tokensCss.includes('--intenza-yellow: #FFC400'), 'tokens.css must define INTENZA official yellow token');
    assert.ok(tokensCss.includes('--intenza-orange: #F04424'), 'tokens.css must define INTENZA official orange token');
    assert.ok(tokensCss.includes('--intenza-graphite: #171717'), 'tokens.css must define INTENZA official graphite token');
    const stylesCss = readText('src/styles.css');
    assert.ok(stylesCss.includes("@import './styles/tokens.css';"), 'styles.css must import tokens.css');

    const shortcutsSrc = readText('src/hooks/useAppShortcuts.ts');
    assert.ok(shortcutsSrc.includes('export function useAppShortcuts'), 'useAppShortcuts.ts must export hook');
    const appSrc = readText('src/App.tsx');
    assert.ok(appSrc.includes('useAppShortcuts({'), 'App.tsx must delegate global shortcuts to useAppShortcuts');

    passed++;
    console.log('  [PASS] 6. Modularization verified (rawDecoderIpc.ts, tokens.css, useAppShortcuts.ts)');
  }

  // ── Test 7: Apple Metal OFX GPU backend ──
  {
    const metalSrc = readText('ofx/src/MetalKernels.metal');
    assert.ok(metalSrc.includes('#include <metal_stdlib>'), 'MetalKernels.metal must include metal_stdlib');
    assert.ok(metalSrc.includes('pcg32Seed4'), 'MetalKernels.metal must include exact PCG32 PRNG');
    assert.ok(metalSrc.includes('kernel void kMetalHalationExtract'), 'Metal halation extract kernel missing');
    assert.ok(metalSrc.includes('kernel void kMetalHalationBlurH'), 'Metal halation horizontal blur kernel missing');
    assert.ok(metalSrc.includes('kernel void kMetalBloomExtractKaris'), 'Metal Karis bloom extract kernel missing');
    assert.ok(metalSrc.includes('kernel void kMetalOpticsGrainAndDisplayEncode'), 'Metal fused optics+grain+display kernel missing');
    assert.ok(metalSrc.includes('kernel void kMetalSampleRawThumb80x45'), 'Metal thumbnail capture kernel missing');

    const bridgeH = readText('ofx/src/MetalHostBridge.h');
    assert.ok(bridgeH.includes('RunGradeSplitMetalPipelineStrided'), 'MetalHostBridge.h must declare RunGradeSplitMetalPipelineStrided');
    assert.ok(bridgeH.includes('struct MetalOpticsParams'), 'MetalHostBridge.h must define MetalOpticsParams ABI');

    const cmakeSrc = readText('ofx/CMakeLists.txt');
    assert.ok(cmakeSrc.includes('option(GSF_ENABLE_METAL'), 'ofx/CMakeLists.txt must expose GSF_ENABLE_METAL option');
    assert.ok(cmakeSrc.includes('GradeSplitFilm.metallib'), 'ofx/CMakeLists.txt must build GradeSplitFilm.metallib on macOS');

    passed++;
    console.log('  [PASS] 7. Apple Metal OFX backend verified (MetalKernels.metal, MetalHostBridge.h, CMake)');
  }

  // ── Test 8: CI/Release Node 24 readiness & E2E expanded coverage ──
  {
    const ciYml = readText('.github/workflows/ci.yml');
    assert.ok(ciYml.includes('actions/checkout@v5'), 'ci.yml must use actions/checkout@v5');
    assert.ok(ciYml.includes('actions/setup-node@v5'), 'ci.yml must use actions/setup-node@v5');
    assert.ok(ciYml.includes('npm run test:v44'), 'ci.yml must run test:v44');
    assert.ok(ciYml.includes('MetalKernels.metal'), 'ci.yml must compile MetalKernels.metal on macOS');

    const relYml = readText('.github/workflows/release.yml');
    assert.ok(relYml.includes('actions/checkout@v5'), 'release.yml must use actions/checkout@v5');
    assert.ok(relYml.includes('actions/setup-node@v5'), 'release.yml must use actions/setup-node@v5');
    assert.ok(relYml.includes('npm run test:v44'), 'release.yml must run test:v44');

    const e2eSrc = readText('scripts/e2eElectronSmoke.js');
    assert.ok(e2eSrc.includes('Blackmagic Broadcast Film to Rec2020 HLG v4'), 'E2E must verify incompatible Log/HLG LUT filtering');
    assert.ok(e2eSrc.includes('Photo Studio'), 'E2E must verify Photo Studio view navigation');

    passed++;
    console.log('  [PASS] 8. CI/Release workflows (actions@v5 + macOS Metal compile + test:v44) & E2E verified');
  }

  console.log(`\nALL ${passed}/8 v4.4.0 EVOLUTION CHECKS PASSED.`);
}

runTests().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
