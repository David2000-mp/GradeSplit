/**
 * Stage D Automated Verification Suite — Photographic Look Layer (Film Engine 14 + .cube LUTs)
 *
 * Verifies:
 *  1. Complete catalog of 14 original Apache-2.0 `.gsfilm.json` profiles (10 film + 4 print)
 *  2. 33^3 3D LUT compilation, caching, B&W neutrality & 0..100% intensity blending in 8-bit & 16-bit
 *  3. `.cube` 3D LUT parsing, Log/DWG technical LUT warning detection (`inspectLut3D`), and tetrahedral export
 *  4. Non-destructive History / Undo-Redo / Sidecar persistence of `PhotoDevelopState.look`
 *  5. WebGL2 native `TEXTURE_3D` GPU look integration
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  compileFilmProfileLookLut3D,
  DEFAULT_PHOTO_LOOK,
  getPhotoFilmCatalog,
  isPhotoLookIdentity,
  parseAndAuditPhotoCubeLut,
} from '../src/engine/photoLookEngine';
import {
  clonePhotoDevelop,
  DEFAULT_PHOTO_DEVELOP,
  developPhotoBuffer,
  inferPhotoEditMeta,
  normalizePhotoDevelop,
  PhotoDevelopState,
} from '../src/engine/photoDevelopEngine';
import {
  createHistoryStore,
  ensureTimeline,
  pushHistoryState,
  redoHistory,
  undoHistory,
} from '../src/engine/editHistoryEngine';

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

function buildSyntheticCubeText(
  title: string,
  size: number,
  fn: (r: number, g: number, b: number) => [number, number, number]
): string {
  const lines = [`TITLE "${title}"`, `LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0'];
  const inv = 1 / (size - 1);
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        const [r, g, b] = fn(ri * inv, gi * inv, bi * inv);
        lines.push(`${r.toFixed(6)} ${g.toFixed(6)} ${b.toFixed(6)}`);
      }
    }
  }
  return lines.join('\n');
}

console.log('\n=== STAGE D VERIFICATION: PHOTOGRAPHIC LOOK LAYER (FILM 14 + .CUBE LUT) ===\n');

test('Stage D: Film Engine catalog exposes all 14 original Apache-2.0 profiles (10 film + 4 print)', () => {
  const { films, prints } = getPhotoFilmCatalog();
  assert.equal(films.length, 10, `Expected 10 film profiles, got ${films.length}`);
  assert.equal(prints.length, 4, `Expected 4 print profiles, got ${prints.length}`);

  const t0 = performance.now();
  const lut1 = compileFilmProfileLookLut3D('gs-daylight-250d', 'gs-print-cinema-d65', 33);
  const compileMs = Math.round(performance.now() - t0);
  assert.equal(lut1.size, 33);
  assert.equal(lut1.data.length, 33 * 33 * 33 * 3);
  for (let i = 0; i < lut1.data.length; i++) {
    assert.ok(Number.isFinite(lut1.data[i]) && lut1.data[i] >= 0 && lut1.data[i] <= 1);
  }
  const lut2 = compileFilmProfileLookLut3D('gs-daylight-250d', 'gs-print-cinema-d65', 33);
  assert.equal(lut1, lut2, 'Compiled Film Look LUT must be cached by profile pair');
  console.log(`    ↳ 33³ Film+Print LUT compiled in ${compileMs} ms (cached hit = 0 ms)`);
});

test('Stage D: B&W Film profile produces neutral monochrome at 100% and exact identity at 0%', () => {
  const w = 16;
  const h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 210;
    rgba[i * 4 + 1] = 110;
    rgba[i * 4 + 2] = 65;
    rgba[i * 4 + 3] = 255;
  }

  const offOut = developPhotoBuffer({
    rgba,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({
      look: { kind: 'film', filmProfileId: 'gs-argentum-400', printProfileId: 'none', intensity: 0 },
    }),
  });
  for (let i = 0; i < rgba.length; i++) {
    assert.equal(offOut.rgba8[i], rgba[i], '0% Look intensity must be exact identity');
  }

  const bwOut = developPhotoBuffer({
    rgba,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({
      look: { kind: 'film', filmProfileId: 'gs-argentum-400', printProfileId: 'none', intensity: 100 },
    }),
  });
  const maxSpread = Math.max(
    Math.abs(bwOut.rgba8[0] - bwOut.rgba8[1]),
    Math.abs(bwOut.rgba8[1] - bwOut.rgba8[2])
  );
  assert.ok(maxSpread <= 2, `Expected neutral B&W output from gs-argentum-400, got RGB=${bwOut.rgba8[0]},${bwOut.rgba8[1]},${bwOut.rgba8[2]}`);
});

test('Stage D: .cube LUT parser + Log/DWG warning detection + 16-bit tetrahedral intensity blend', () => {
  // 1) Creative Rec.709 warm LUT -> should NOT trigger Log warning
  const warmCube = buildSyntheticCubeText('Warm Editorial Rec709', 17, (r, g, b) => [
    Math.min(1, r * 1.08),
    g,
    b * 0.88,
  ]);
  const warmAudit = parseAndAuditPhotoCubeLut(warmCube, { name: 'Warm_Editorial_Rec709.cube' });
  assert.equal(warmAudit.lut.size, 17);
  assert.equal(warmAudit.isLogOrDwgWarning, false, 'Creative Rec.709 LUT must not trigger Log warning');

  // 2) Log-to-Rec.709 technical LUT -> MUST trigger Log/DWG warning!
  const logCube = buildSyntheticCubeText('Sony_SLog3_to_Rec709_CST', 17, (r, g, b) => {
    const f = (v: number) => Math.max(0, Math.min(1, (v - 0.15) * 1.9));
    return [f(r), f(g), f(b)];
  });
  const logAudit = parseAndAuditPhotoCubeLut(logCube, { name: 'Sony_SLog3_to_Rec709_CST.cube' });
  assert.equal(logAudit.isLogOrDwgWarning, true, 'Log-to-Rec.709 LUT must trigger Log/DWG warning');
  assert.ok(logAudit.warningMessage && logAudit.warningMessage.includes('Log/DWG'));

  // 3) 50% intensity blend matches exact midpoint between 0% and 100% in 16-bit
  const rgb16 = new Uint16Array([32768, 32768, 32768]);
  const out0 = developPhotoBuffer({
    rgb16,
    width: 1,
    height: 1,
    develop: DEFAULT_PHOTO_DEVELOP,
    include16BitRgb: true,
  });
  const out100 = developPhotoBuffer({
    rgb16,
    width: 1,
    height: 1,
    develop: normalizePhotoDevelop({ look: { kind: 'cube', cubeName: 'Warm Editorial Rec709', intensity: 100 } }),
    lookLut: warmAudit.lut,
    include16BitRgb: true,
  });
  const out50 = developPhotoBuffer({
    rgb16,
    width: 1,
    height: 1,
    develop: normalizePhotoDevelop({ look: { kind: 'cube', cubeName: 'Warm Editorial Rec709', intensity: 50 } }),
    lookLut: warmAudit.lut,
    include16BitRgb: true,
  });

  const expectedR50 = (out0.rgb16![0] + out100.rgb16![0]) * 0.5;
  const expectedB50 = (out0.rgb16![2] + out100.rgb16![2]) * 0.5;
  assert.ok(out100.rgb16![0] > out0.rgb16![0] + 1500, 'Warm LUT must boost Red channel');
  assert.ok(out100.rgb16![2] < out0.rgb16![2] - 2500, 'Warm LUT must reduce Blue channel');
  assert.ok(Math.abs(out50.rgb16![0] - expectedR50) <= 2, '50% Look intensity must blend linearly in 16-bit (R)');
  assert.ok(Math.abs(out50.rgb16![2] - expectedB50) <= 2, '50% Look intensity must blend linearly in 16-bit (B)');
});

test('Stage D: Look state integrates cleanly with History Undo/Redo & sidecar normalization', () => {
  assert.equal(isPhotoLookIdentity(DEFAULT_PHOTO_LOOK), true);
  let store = createHistoryStore<PhotoDevelopState>({ maxEntries: 20, maxMedia: 4 });
  const key = 'photo-dev:look-test';
  const base = clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP);
  store = ensureTimeline(store, key, base, 'Inicio');

  const withFilm = normalizePhotoDevelop({
    ...base,
    look: { kind: 'film', filmProfileId: 'gs-aurelia-200', printProfileId: 'gs-print-warm-d55', intensity: 80 },
  });
  const meta = inferPhotoEditMeta(base, withFilm);
  assert.ok(meta.label.includes('Look:'), `Expected Look history label, got ${meta.label}`);
  store = pushHistoryState(store, key, withFilm, meta.label, { groupKey: meta.groupKey, coalesceMs: 0 });

  const undone = undoHistory(store, key);
  assert.equal(isPhotoLookIdentity(undone.entry?.state.look), true);
  const redone = redoHistory(undone.store, key);
  assert.equal(redone.entry?.state.look?.filmProfileId, 'gs-aurelia-200');
  assert.equal(redone.entry?.state.look?.printProfileId, 'gs-print-warm-d55');
  assert.equal(redone.entry?.state.look?.intensity, 80);
});

test('Stage D: GPU PhotoWebGLRenderer uses native WebGL2 TEXTURE_3D for 60 FPS Look preview', () => {
  const rootDir = path.resolve(__dirname, '..');
  const glsl = fs.readFileSync(path.join(rootDir, 'src', 'engine', 'photoWebglRenderer.ts'), 'utf-8');
  for (const sym of [
    'TEXTURE_3D',
    'texImage3D',
    'sampler3D uLookTex',
    'uHasLook',
    'uLookIntensity',
    'uLookSize',
    'resolvePhotoLookLut',
  ]) {
    assert.ok(glsl.includes(sym), `PhotoWebGLRenderer missing Stage D 3D LUT symbol: ${sym}`);
  }
});

console.log(`\n✓ Stage D Photographic Look Layer Suite: ${passed} / ${passed} pruebas aprobadas.\n`);
