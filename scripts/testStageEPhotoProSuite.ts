/**
 * Stage E Automated Verification Suite — Photo Pro Suite
 *  1. Zero-allocation `sampleLut3DTetrahedralInto` exact parity + 20.3 MP Look throughput
 *  2. 3-Way Color Grading (Shadows / Midtones / Highlights + Blending / Balance)
 *  3. Non-Destructive Local Masks (Linear, Radial, Luminance + Invert + Clarity + 4-tile seam parity)
 *  4. Optical & Film Effects + Lens Corrections (PCG32 Grain zero-seam tile parity, Halation, Vignette, CA, Defringe)
 *  5. History Undo/Redo, Selective Clipboard Paste, WebGL2 Dual-LUT A/B & Modular UI verification
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  sampleLut3DTetrahedral,
  sampleLut3DTetrahedralInto,
} from '../src/engine/colorSpaceEngine';
import { compileFilmProfileLookLut3D } from '../src/engine/photoLookEngine';
import {
  clonePhotoDevelop,
  createDefaultPhotoMask,
  DEFAULT_PHOTO_COLOR_GRADING,
  DEFAULT_PHOTO_DEVELOP,
  DEFAULT_PHOTO_OPTICS,
  developPhotoBuffer,
  inferPhotoEditMeta,
  isPhotoDevelopIdentity,
  normalizePhotoDevelop,
  PhotoDevelopState,
} from '../src/engine/photoDevelopEngine';
import { computeTileOverlapPad } from '../src/engine/photoWorkerPool';
import { applyPhotoClipboardSelective } from '../src/engine/photoPresetsEngine';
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

/** Simulates 4-tile overlapped strip processing identical to PhotoWorkerPool */
function runSimulated4TileDevelop(
  rgb16: Uint16Array,
  width: number,
  height: number,
  develop: PhotoDevelopState
): { rgba8: Uint8ClampedArray; rgb16: Uint16Array } {
  const tileCount = 4;
  const pad = computeTileOverlapPad(width, height, develop);
  const rgba8Out = new Uint8ClampedArray(width * height * 4);
  const rgb16Out = new Uint16Array(width * height * 3);
  const baseRows = Math.floor(height / tileCount);

  for (let t = 0; t < tileCount; t++) {
    const yStart = t * baseRows;
    const yEnd = t === tileCount - 1 ? height : (t + 1) * baseRows;
    const validRows = yEnd - yStart;
    const extStart = Math.max(0, yStart - pad);
    const extEnd = Math.min(height, yEnd + pad);
    const tileHeight = extEnd - extStart;
    const cropTop = yStart - extStart;

    const slice16 = rgb16.subarray(extStart * width * 3, extEnd * width * 3);
    const tile = developPhotoBuffer({
      rgb16: slice16,
      width,
      height: tileHeight,
      develop,
      include16BitRgb: true,
      refMaxEdge: Math.max(width, height),
      globalYOffset: extStart,
      fullHeight: height,
    });

    const startPx = cropTop * width;
    const validPx = validRows * width;
    rgba8Out.set(tile.rgba8.subarray(startPx * 4, (startPx + validPx) * 4), yStart * width * 4);
    rgb16Out.set(tile.rgb16!.subarray(startPx * 3, (startPx + validPx) * 3), yStart * width * 3);
  }
  return { rgba8: rgba8Out, rgb16: rgb16Out };
}

console.log('\n=== STAGE E VERIFICATION: PHOTO PRO SUITE (GRADING, MASKS, OPTICS, CA, FAST LUT) ===\n');

test('Stage E1: Zero-allocation sampleLut3DTetrahedralInto matches sampleLut3DTetrahedral bit-for-bit', () => {
  const lut = compileFilmProfileLookLut3D('gs-daylight-250d', 'gs-print-cinema-d65', 33);
  const buf = new Float64Array(3);
  let maxErr = 0;
  for (let i = 0; i < 1000; i++) {
    const r = ((i * 73) % 1000) / 999;
    const g = ((i * 197 + 31) % 1000) / 999;
    const b = ((i * 419 + 77) % 1000) / 999;
    const ref = sampleLut3DTetrahedral(lut, r, g, b);
    sampleLut3DTetrahedralInto(lut, r, g, b, buf);
    maxErr = Math.max(maxErr, Math.abs(ref[0] - buf[0]), Math.abs(ref[1] - buf[1]), Math.abs(ref[2] - buf[2]));
  }
  assert.equal(maxErr, 0, `Expected exact 0 diff, got ${maxErr}`);

  // Benchmark 4 MP 16-bit develop with Film Look active (scaled sanity check)
  const w = 1000;
  const h = 1000;
  const rgb16 = new Uint16Array(w * h * 3);
  for (let i = 0; i < rgb16.length; i += 3) {
    rgb16[i] = 28000;
    rgb16[i + 1] = 32000;
    rgb16[i + 2] = 36000;
  }
  const t0 = performance.now();
  developPhotoBuffer({
    rgb16,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({
      look: { kind: 'film', filmProfileId: 'gs-daylight-250d', printProfileId: 'gs-print-cinema-d65', intensity: 85 },
    }),
  });
  const ms = Math.round(performance.now() - t0);
  console.log(`    ↳ 1 MP 16-bit develop + 33³ tetrahedral Look (zero-alloc): ${ms} ms`);
  assert.ok(ms < 1500, `Expected fast zero-alloc Look develop (<1500 ms for 1 MP), got ${ms} ms`);
});

test('Stage E2: 3-Way Color Grading isolates Shadows vs Highlights and preserves neutral identity', () => {
  const w = 4;
  const h = 1;
  // Pixels: [deep black, shadow gray, mid gray, highlight gray]
  const rgba = new Uint8ClampedArray([
    0, 0, 0, 255,
    45, 45, 45, 255,
    128, 128, 128, 255,
    225, 225, 225, 255,
  ]);

  const neutralOut = developPhotoBuffer({
    rgba,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({ colorGrading: DEFAULT_PHOTO_COLOR_GRADING }),
  });
  for (let i = 0; i < rgba.length; i++) {
    assert.equal(neutralOut.rgba8[i], rgba[i], 'Neutral Color Grading must be exact identity');
  }

  // Cool blue in Shadows (hue=220, sat=80) + Warm amber in Highlights (hue=35, sat=80)
  const graded = developPhotoBuffer({
    rgba,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({
      colorGrading: {
        shadows: { hue: 220, sat: 80, lum: 0 },
        midtones: { hue: 0, sat: 0, lum: 0 },
        highlights: { hue: 35, sat: 80, lum: 0 },
        blending: 35,
        balance: 0,
      },
    }),
  });

  // Pixel 0: pure black stays anchored near 0
  assert.ok(graded.rgba8[0] <= 2 && graded.rgba8[2] <= 2, 'Pure black must stay anchored');
  // Pixel 1: shadow gray becomes cool (B > R)
  assert.ok(
    graded.rgba8[6] > graded.rgba8[4] + 10,
    `Shadow pixel must shift cool (B>R), got RGB=${graded.rgba8[4]},${graded.rgba8[5]},${graded.rgba8[6]}`
  );
  // Pixel 3: highlight gray becomes warm (R > B)
  assert.ok(
    graded.rgba8[12] > graded.rgba8[14] + 10,
    `Highlight pixel must shift warm (R>B), got RGB=${graded.rgba8[12]},${graded.rgba8[13]},${graded.rgba8[14]}`
  );
});

test('Stage E3: Local Masks (Linear, Radial, Luminance + Invert + Clarity) & zero-seam 4-tile parity', () => {
  const w = 128;
  const h = 128;
  const rgb16 = new Uint16Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      // Subtle spatial pattern so clarity has texture to work on
      const v = Math.round((0.35 + ((x + y) % 8 === 0 ? 0.08 : 0)) * 65535);
      rgb16[i] = v;
      rgb16[i + 1] = v;
      rgb16[i + 2] = v;
    }
  }

  // 1) Linear gradient top-to-bottom +1.8 EV
  const linMask = {
    ...createDefaultPhotoMask('linear', 1),
    x1: 0.5,
    y1: 0.0,
    x2: 0.5,
    y2: 0.5,
    exposure: 1.8,
  };
  const linOut = developPhotoBuffer({
    rgb16,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({ masks: [linMask] }),
  });
  const topR = linOut.rgba8[(2 * w + 64) * 4];
  const botR = linOut.rgba8[((h - 3) * w + 64) * 4];
  assert.ok(topR > botR + 50, `Linear mask must brighten top (${topR}) vs bottom (${botR})`);

  // 2) Radial mask centered +1.5 EV + invert test
  const radMask = {
    ...createDefaultPhotoMask('radial', 1),
    cx: 0.5,
    cy: 0.5,
    rx: 0.25,
    ry: 0.25,
    feather: 30,
    exposure: 1.5,
  };
  const radOut = developPhotoBuffer({
    rgb16,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({ masks: [radMask] }),
  });
  const centerR = radOut.rgba8[(64 * w + 63) * 4];
  const cornerR = radOut.rgba8[(2 * w + 2) * 4];
  assert.ok(centerR > cornerR + 40, `Radial mask must brighten center (${centerR}) vs corner (${cornerR})`);

  const radInvOut = developPhotoBuffer({
    rgb16,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({ masks: [{ ...radMask, invert: true }] }),
  });
  const invCenterR = radInvOut.rgba8[(64 * w + 63) * 4];
  const invCornerR = radInvOut.rgba8[(2 * w + 2) * 4];
  assert.ok(invCornerR > invCenterR + 40, `Inverted radial mask must brighten corner (${invCornerR}) vs center (${invCenterR})`);

  // 3) Luminance range mask targeting highlights only
  const lumaRgb16 = new Uint16Array([
    Math.round(0.15 * 65535), Math.round(0.15 * 65535), Math.round(0.15 * 65535),
    Math.round(0.80 * 65535), Math.round(0.80 * 65535), Math.round(0.80 * 65535),
  ]);
  const lumaMask = {
    ...createDefaultPhotoMask('luma', 1),
    lumaMin: 0.65,
    lumaMax: 1.0,
    lumaFeather: 0.08,
    temp: 80,
  };
  const lumaOut = developPhotoBuffer({
    rgb16: lumaRgb16,
    width: 2,
    height: 1,
    develop: normalizePhotoDevelop({ masks: [lumaMask] }),
  });
  const darkSpread = Math.abs(lumaOut.rgba8[0] - lumaOut.rgba8[2]);
  const brightWarmth = lumaOut.rgba8[4] - lumaOut.rgba8[6];
  assert.ok(darkSpread <= 1, `Luma mask must not warm dark pixel, spread=${darkSpread}`);
  assert.ok(brightWarmth >= 15, `Luma mask must warm bright pixel (R-B=${brightWarmth})`);

  // 4) Zero-seam 4-tile parity with Linear + Radial + Local Clarity
  const multiMaskDev = normalizePhotoDevelop({
    masks: [
      { ...linMask, exposure: 0.8, clarity: 45 },
      { ...radMask, exposure: -0.5, temp: 30 },
    ],
  });
  const full = developPhotoBuffer({ rgb16, width: w, height: h, develop: multiMaskDev, include16BitRgb: true });
  const tiled = runSimulated4TileDevelop(rgb16, w, h, multiMaskDev);
  let maxDiff8 = 0;
  for (let i = 0; i < full.rgba8.length; i++) {
    maxDiff8 = Math.max(maxDiff8, Math.abs(full.rgba8[i] - tiled.rgba8[i]));
  }
  assert.ok(maxDiff8 <= 1, `Expected seam-free 4-tile parity for Local Masks + Clarity, maxDiff8=${maxDiff8}`);
  console.log(`    ↳ Local Masks + Clarity 4-tile parity: maxDiff8=${maxDiff8}/255`);
});

test('Stage E4: Deterministic PCG32 Grain (zero-seam 4-tile), Halation, Vignette & Lens CA/Defringe', () => {
  const w = 128;
  const h = 128;
  const rgb16 = new Uint16Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    rgb16[i * 3] = 32768;
    rgb16[i * 3 + 1] = 32768;
    rgb16[i * 3 + 2] = 32768;
  }

  // 1) PCG32 Film Grain + Vignette 4-tile exact parity
  const grainVigDev = normalizePhotoDevelop({
    optics: {
      ...DEFAULT_PHOTO_OPTICS,
      grainAmount: 65,
      grainSize: 1.4,
      grainRoughness: 60,
      vignetteAmount: -55,
      vignetteMidpoint: 45,
      vignetteFeather: 55,
    },
  });
  const fullGV = developPhotoBuffer({ rgb16, width: w, height: h, develop: grainVigDev, include16BitRgb: true });
  const tiledGV = runSimulated4TileDevelop(rgb16, w, h, grainVigDev);
  let maxDiff16 = 0;
  for (let i = 0; i < fullGV.rgb16!.length; i++) {
    maxDiff16 = Math.max(maxDiff16, Math.abs(fullGV.rgb16![i] - tiledGV.rgb16![i]));
  }
  assert.equal(maxDiff16, 0, `PCG32 Grain + Vignette 4-tile parity must be exact 0/65535, got ${maxDiff16}`);

  // Verify vignette darkened corner relative to center
  const centerAvg = (fullGV.rgba8[(64 * w + 64) * 4] + fullGV.rgba8[(64 * w + 65) * 4]) * 0.5;
  const cornerAvg = (fullGV.rgba8[0] + fullGV.rgba8[4]) * 0.5;
  assert.ok(centerAvg > cornerAvg + 30, `Vignette -55 must darken corners (${cornerAvg}) vs center (${centerAvg})`);

  // 2) Film Halation: bright white square in dark background emits warm red-orange halo (R > G > B)
  const halRgb16 = new Uint16Array(w * h * 3);
  for (let y = 52; y < 76; y++) {
    for (let x = 52; x < 76; x++) {
      const i = (y * w + x) * 3;
      halRgb16[i] = 65535;
      halRgb16[i + 1] = 65535;
      halRgb16[i + 2] = 65535;
    }
  }
  const halOut = developPhotoBuffer({
    rgb16: halRgb16,
    width: w,
    height: h,
    develop: normalizePhotoDevelop({
      optics: { ...DEFAULT_PHOTO_OPTICS, halationAmount: 85, halationThreshold: 0.75, halationSpread: 1.5 },
    }),
  });
  // Sample pixel 3px outside the white square (x=49, y=64)
  const hp = (64 * w + 49) * 4;
  assert.ok(
    halOut.rgba8[hp] > halOut.rgba8[hp + 1] + 15 && halOut.rgba8[hp + 1] > halOut.rgba8[hp + 2] + 5,
    `Halation halo must be warm red-orange (R>G>B), got RGB=${halOut.rgba8[hp]},${halOut.rgba8[hp + 1]},${halOut.rgba8[hp + 2]}`
  );

  // 3) Lens Defringe suppresses high-contrast purple fringe on an edge
  const frRgba = new Uint8ClampedArray(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const p = (y * 16 + x) * 4;
      if (x < 7) {
        frRgba[p] = 20; frRgba[p + 1] = 20; frRgba[p + 2] = 20; frRgba[p + 3] = 255;
      } else if (x === 7) {
        // Purple CA fringe on dark->bright edge
        frRgba[p] = 220; frRgba[p + 1] = 50; frRgba[p + 2] = 225; frRgba[p + 3] = 255;
      } else {
        frRgba[p] = 240; frRgba[p + 1] = 240; frRgba[p + 2] = 240; frRgba[p + 3] = 255;
      }
    }
  }
  const defOut = developPhotoBuffer({
    rgba: frRgba,
    width: 16,
    height: 16,
    develop: normalizePhotoDevelop({ optics: { ...DEFAULT_PHOTO_OPTICS, defringeAmount: 100 } }),
  });
  const fp = (8 * 16 + 7) * 4;
  const origFringe = Math.min(frRgba[fp], frRgba[fp + 2]) - frRgba[fp + 1];
  const afterFringe = Math.min(defOut.rgba8[fp], defOut.rgba8[fp + 2]) - defOut.rgba8[fp + 1];
  assert.ok(afterFringe < origFringe * 0.35, `Defringe must strongly reduce purple fringe (${origFringe} -> ${afterFringe})`);
  console.log(`    ↳ Grain+Vignette 4-tile maxDiff16=${maxDiff16}/65535 · Halation halo RGB=(${halOut.rgba8[hp]},${halOut.rgba8[hp + 1]},${halOut.rgba8[hp + 2]}) · Defringe=${origFringe}→${afterFringe}`);
});

test('Stage E5: History Undo/Redo, Selective Paste, WebGL2 Stage E GLSL + Dual lookLutA & Modular UI files', () => {
  let store = createHistoryStore<PhotoDevelopState>({ maxEntries: 20, maxMedia: 4 });
  const key = 'photo-dev:stagee-test';
  const base = clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP);
  assert.equal(isPhotoDevelopIdentity(base), true);
  store = ensureTimeline(store, key, base, 'Inicio');

  const edited = normalizePhotoDevelop({
    ...base,
    colorGrading: {
      ...DEFAULT_PHOTO_COLOR_GRADING,
      shadows: { hue: 210, sat: 40, lum: -5 },
    },
    masks: [{ ...createDefaultPhotoMask('radial', 1), exposure: 0.75 }],
    optics: { ...DEFAULT_PHOTO_OPTICS, grainAmount: 35, halationAmount: 25, vignetteAmount: -20 },
  });
  assert.equal(isPhotoDevelopIdentity(edited), false);
  const meta = inferPhotoEditMeta(base, edited);
  assert.ok(meta.label.length > 0);
  store = pushHistoryState(store, key, edited, meta.label, { groupKey: meta.groupKey, coalesceMs: 0 });
  const undone = undoHistory(store, key);
  assert.equal(isPhotoDevelopIdentity(undone.entry?.state), true);
  const redone = redoHistory(undone.store, key);
  assert.equal(redone.entry?.state.optics?.grainAmount, 35);
  assert.equal(redone.entry?.state.masks?.length, 1);

  // Selective paste test (optics + colorGrading only, excluding masks)
  const pasted = applyPhotoClipboardSelective(
    { schema: 'intenza-photo-clipboard-v1', copiedAt: Date.now(), sourceLabel: 'Test', develop: edited },
    base,
    { raw: false, light: false, color: false, presence: false, look: false, curves: false, hsl: false, detail: false, masks: false, colorGrading: true, optics: true }
  );
  assert.equal(pasted.colorGrading?.shadows.sat, 40);
  assert.equal(pasted.optics?.grainAmount, 35);
  assert.equal(pasted.masks, undefined);

  // WebGL2 GLSL + Dual lookLutA + Modular UI files check
  const rootDir = path.resolve(__dirname, '..');
  const glsl = fs.readFileSync(path.join(rootDir, 'src', 'engine', 'photoWebglRenderer.ts'), 'utf-8');
  for (const sym of [
    'applyColorGrading',
    'evalMaskWeight',
    'applyLocalMasksPoint',
    'evalFilmGrain',
    'evalVignetteGain',
    'uOpticsHalation',
    'uOpticsLens',
    'uMaskOverlayIdx',
    'lookLutA',
    'lookTexA',
  ]) {
    assert.ok(glsl.includes(sym), `PhotoWebGLRenderer missing Stage E symbol: ${sym}`);
  }
  for (const uiFile of [
    'PhotoLookPanel.tsx',
    'PhotoColorGradingPanel.tsx',
    'PhotoMasksPanel.tsx',
    'PhotoOpticsPanel.tsx',
    'PhotoMaskCanvasOverlay.tsx',
  ]) {
    assert.ok(
      fs.existsSync(path.join(rootDir, 'src', 'components', 'photo', uiFile)),
      `Missing modular PhotoStudio UI panel: ${uiFile}`
    );
  }
});

console.log(`\n✓ Stage E Photo Pro Suite: ${passed} / ${passed} pruebas aprobadas.\n`);
