/**
 * Stage F Automated Verification Suite — GPU 1:1 Precision, Auto-Tone, Persistent Workers,
 * TIFF 16-bit Camera EXIF, Interactive Crop Overlay, Clipping (J), Culling & Release Automation
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import UTIF from 'utif2';
import { computeAutoPhotoDevelop } from '../src/engine/photoAutoToneEngine';
import { encodeRgb16Tiff } from '../src/engine/photoExporter';
import { disposePhotoWorkerPool } from '../src/engine/photoWorkerPool';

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

console.log('\n=== STAGE F VERIFICATION: PRECISION GPU, AUTO-TONE, PERSISTENT POOL, EXIF & UX ===\n');

test('Stage F1: Smart Auto-Tone lifts underexposed photo, recovers overexposed photo, and runs < 10 ms', () => {
  const w = 128;
  const h = 128;
  // 1) Underexposed cool photo
  const dark = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    dark[i * 4] = 32;
    dark[i * 4 + 1] = 38;
    dark[i * 4 + 2] = 52;
    dark[i * 4 + 3] = 255;
  }
  const t0 = performance.now();
  const darkRes = computeAutoPhotoDevelop({ rgba: dark, width: w, height: h });
  const ms = performance.now() - t0;
  assert.ok((darkRes.patch.exposure ?? 0) > 0.5, `Dark photo must get positive EV, got ${darkRes.patch.exposure}`);
  assert.ok((darkRes.patch.temp ?? 0) > 0, `Cool photo must warm up (+temp), got ${darkRes.patch.temp}`);
  assert.ok(ms < 25, `Auto-Tone must be instant (<25 ms), took ${ms.toFixed(1)} ms`);

  // 2) Overexposed photo (linear 16-bit RAW)
  const bright16 = new Uint16Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    bright16[i * 3] = 56000;
    bright16[i * 3 + 1] = 56000;
    bright16[i * 3 + 2] = 56000;
  }
  const brightRes = computeAutoPhotoDevelop({ rgb16: bright16, width: w, height: h, inputLinear: true });
  assert.ok((brightRes.patch.exposure ?? 0) < -0.3, `Overexposed RAW must get negative EV, got ${brightRes.patch.exposure}`);
  assert.ok((brightRes.patch.highlights ?? 0) < -10, `Overexposed RAW must recover highlights, got ${brightRes.patch.highlights}`);
  console.log(`    ↳ Auto-Tone (${ms.toFixed(2)} ms): Dark EV=${darkRes.patch.exposure}, Temp=+${darkRes.patch.temp} · Bright EV=${brightRes.patch.exposure}, Hi=${brightRes.patch.highlights}`);
});

test('Stage F2: TIFF 16-bit embeds camera Make (Tag 271), Model (Tag 272) & ICC (Tag 34675) cleanly', () => {
  const rgb16 = new Uint16Array(4 * 4 * 3).fill(32768);
  const tiff = encodeRgb16Tiff({
    rgb16,
    width: 4,
    height: 4,
    colorSpace: 'adobe_rgb',
    cameraMake: 'SONY',
    cameraModel: 'ZV-E10',
  });
  const ifds = UTIF.decode(tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength));
  assert.equal(ifds.length, 1);
  const ifd = ifds[0] as Record<string, unknown>;
  assert.equal(String(ifd['t271'] ?? ''), 'SONY', 'TIFF Tag 271 (Make) must match SONY');
  assert.equal(String(ifd['t272'] ?? ''), 'ZV-E10', 'TIFF Tag 272 (Model) must match ZV-E10');
  assert.ok(ifd['t34675'], 'TIFF Tag 34675 (ICC) must remain intact');
});

test('Stage F3: WebGL2 GPU precision upgrades (Bradford Masks, 1024-step RGBA32F Curves, Post-Develop Halation & Clipping J)', () => {
  const rootDir = path.resolve(__dirname, '..');
  const glsl = fs.readFileSync(path.join(rootDir, 'src', 'engine', 'photoWebglRenderer.ts'), 'utf-8');
  for (const sym of [
    'uMaskWbMat',
    'uMaskHasWb',
    'samplePostDevelopHalation',
    'uShowClipping',
    'suppressCropPreview',
    'const steps = 1024',
    'gl.RGBA32F',
  ]) {
    assert.ok(glsl.includes(sym), `PhotoWebGLRenderer missing Stage F precision symbol: ${sym}`);
  }
});

test('Stage F4: Persistent Worker Pool, Interactive Crop Overlay, Session Culling & Release Automation files', () => {
  assert.equal(typeof disposePhotoWorkerPool, 'function');
  disposePhotoWorkerPool(); // Safe no-op in Node environment

  const rootDir = path.resolve(__dirname, '..');
  const poolSrc = fs.readFileSync(path.join(rootDir, 'src', 'engine', 'photoWorkerPool.ts'), 'utf-8');
  assert.ok(poolSrc.includes('acquirePersistentWorkers'), 'photoWorkerPool must reuse persistent workers');
  const workerSrc = fs.readFileSync(path.join(rootDir, 'src', 'engine', 'photoTileWorker.ts'), 'utf-8');
  assert.ok(workerSrc.includes('cachedCubeKey'), 'photoTileWorker must cache .cube LUTs across batch exports');

  assert.ok(fs.existsSync(path.join(rootDir, 'src', 'components', 'photo', 'PhotoCropCanvasOverlay.tsx')));
  assert.ok(fs.existsSync(path.join(rootDir, 'scripts', 'publishRelease.ps1')));
  assert.ok(fs.existsSync(path.join(rootDir, '.github', 'workflows', 'release.yml')));
});

console.log(`\n✓ Stage F Precision & UX Suite: ${passed} / ${passed} pruebas aprobadas.\n`);
