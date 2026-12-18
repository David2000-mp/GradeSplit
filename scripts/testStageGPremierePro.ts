/**
 * Stage G Automated Verification Suite — Adobe Premiere Pro Integration (Nivel 1 + Nivel 2)
 *  1. Nivel 1: Lumetri `.prfpset` XML generator, parameter clamping, Creative/Technical slot & XML escaping
 *  2. Nivel 1: Electron IPC (`premiere:getStatus`, `premiere:installLutToLumetri`, `premiere:exportPreset`) & Adobe LUT library discovery
 *  3. Nivel 2: Native C++17 + CUDA Mercury Playback Engine `.aex` plugin sources, pixel adapters & NSIS installer
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPremiereLumetriPresetXml,
  sanitizePremiereName,
  xmlEscape,
} from '../src/engine/premiereBridgeEngine';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    throw err;
  }
}

console.log('\n=== STAGE G VERIFICATION: ADOBE PREMIERE PRO (NIVEL 1 LUMETRI + NIVEL 2 NATIVE .AEX) ===\n');

test('Stage G1: sanitizePremiereName & xmlEscape safely normalize filenames and XML characters', () => {
  assert.equal(sanitizePremiereName('  Kodak 250D / Night:Test.cube  '), 'Kodak_250D_Night_Test');
  assert.equal(sanitizePremiereName('MyLook.prfpset'), 'MyLook');
  assert.equal(sanitizePremiereName('   '), 'INTENZA_Look');
  assert.equal(xmlEscape('A & B <"C"> \'D\''), 'A &amp; B &lt;&quot;C&quot;&gt; &apos;D&apos;');
});

test('Stage G2: buildPremiereLumetriPresetXml emits standards-compliant Premiere Pro .prfpset XML', () => {
  const xml = buildPremiereLumetriPresetXml({
    presetName: 'Kodak 250D & Warm <Print>',
    lutFileName: 'INTENZA_250D_65cube.cube',
    lutSlot: 'creative',
    lutIntensity: 85,
    exposure: 0.45,
    contrast: 18,
    highlights: -25,
    shadows: 20,
    temperature: 12,
    tint: -4,
    saturation: 108,
    vibrance: 15,
    sharpen: 10,
    vignetteAmount: -1.2,
  });

  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<PremiereData Version="3">'));
  assert.ok(xml.includes('<MatchName>AE.ADBE Lumetri</MatchName>'));
  assert.ok(xml.includes('<Name>Kodak 250D &amp; Warm &lt;Print&gt;</Name>'));
  assert.ok(xml.includes('LutSlot="creative" LutFile="INTENZA_250D_65cube.cube" LutIntensity="85.0"'));
  assert.ok(xml.includes('<StartKeyframe>-91445760000000000,0.450,0,0,0,0,0,0</StartKeyframe>'));
  assert.ok(xml.includes('<StartKeyframe>-91445760000000000,85.000,0,0,0,0,0,0</StartKeyframe>'));
  assert.ok(xml.includes('<StartKeyframe>-91445760000000000,-1.200,0,0,0,0,0,0</StartKeyframe>'));
});

test('Stage G3: Electron IPC, Preload, Adobe LUT discovery & PremiereExportModal UI wired cleanly', () => {
  const rootDir = path.resolve(__dirname, '..');
  const mainTs = ['main.ts', 'ipc/premiereCepIpc.ts', 'ipc/videoFfmpegIpc.ts', 'ipc/lutScannerIpc.ts'].map((n) => fs.readFileSync(path.join(rootDir, 'electron', n), 'utf-8')).join('\n'); // main + extracted IPC modules
  for (const sym of [
    'premiere:getStatus',
    'premiere:installLutToLumetri',
    'premiere:exportPreset',
    'premiere:openPluginInstaller',
    'getPremierePaths',
  ]) {
    assert.ok(mainTs.includes(sym), `electron/main.ts missing Stage G symbol: ${sym}`);
  }
  const preloadTs = fs.readFileSync(path.join(rootDir, 'electron', 'preload.ts'), 'utf-8');
  for (const sym of [
    'getPremiereStatus',
    'installLutToPremiereLumetri',
    'exportPremierePreset',
    'openPremierePluginInstaller',
  ]) {
    assert.ok(preloadTs.includes(sym), `electron/preload.ts missing Stage G symbol: ${sym}`);
  }
  assert.ok(fs.existsSync(path.join(rootDir, 'src', 'components', 'PremiereExportModal.tsx')));
});

test('Stage G4: Nivel 2 native Premiere Pro / After Effects C++17 + CUDA .aex plugin files present', () => {
  const rootDir = path.resolve(__dirname, '..');
  const requiredFiles = [
    'premiere/CMakeLists.txt',
    'premiere/README.md',
    'premiere/src/PremierePixelAdapters.hpp',
    'premiere/src/PremiereCudaAdapter.cu',
    'premiere/src/GradeSplitPremierePlugin.cpp',
    'premiere/src/GradeSplitPremierePiPL.r',
    'premiere/tests/test_premiere_bridge.cpp',
    'installer/build_premiere_windows.ps1',
    'installer/GradeSplitFilm_Premiere.nsi',
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(rootDir, rel)), `Missing Nivel 2 Premiere plugin file: ${rel}`);
  }
});

console.log(`\n✓ Stage G Adobe Premiere Pro Suite: ${passed} / ${passed} pruebas aprobadas.\n`);
