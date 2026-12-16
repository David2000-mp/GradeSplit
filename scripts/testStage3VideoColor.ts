/**
 * Stage 3 Automated Verification Suite:
 * - Independent RGB Curves (Y / R / G / B) with Fritsch-Carlson monotone spline
 * - 4-Way Color Wheels (Lift, Gamma, Gain, Offset) + Master Luminance rings
 * - Rec.709 chroma-preserving Highlights & Shadows tone recovery
 * - Direct Rec.709 composed LUT compilation (zero unnecessary DWG round-trips)
 * - Calibrated BT.709 Signal Telemetry (IRE / Clipping)
 * - Full Stage 2 History / Clipboard compatibility for all Stage 3 controls
 */
import assert from 'node:assert/strict';
import {
  buildRgbCurvesEvaluator,
  DEFAULT_RGB_CURVES,
  DEFAULT_TONE_CURVE,
  isRgbCurvesIdentity,
  normalizeRgbCurves,
  RgbCurvesState,
} from '../src/components/ToneCurveEditor';
import {
  DEFAULT_HDR_ZONES,
  DEFAULT_THREE_WAY_WHEELS,
  isThreeWayWheelsIdentity,
  ThreeWayWheels,
} from '../src/components/ColorWheelsMini';
import {
  applyRec709ToneRecoveryRgb,
  buildPowerGradeBlueprint,
  combineCdlWithUserPrimary,
  compileComposedPowerGradeLut,
  DEFAULT_PRIMARY_ADJUST,
  PowerGradeConfig,
} from '../src/engine/powerGradeEngine';
import { computeRec709SignalStats } from '../src/engine/scopesEngine';
import { DEFAULT_SIX_COLOR_HUES } from '../src/components/HueVectorsMini';
import { DEFAULT_PHOTOCHEMICAL_LAB } from '../src/engine/photochemicalEngine';
import { DEFAULT_FILM_TEXTURE } from '../src/engine/webglLutRenderer';
import {
  adaptGradePacketForTarget,
  FullGradeEditableState,
  GradeAdjustmentPacket,
} from '../src/engine/gradeClipboard';
import { LoadedStill } from '../src/types';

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

console.log('=== STAGE 3 VERIFICATION: RGB CURVES, 4-WAY WHEELS, REC.709 & SCOPES ===');

// 1. RGB Curves (Y / R / G / B)
test('RGB Curves: default is identity and evaluates bit-identically', () => {
  assert.equal(isRgbCurvesIdentity(DEFAULT_RGB_CURVES), true);
  const evalRgb = buildRgbCurvesEvaluator(DEFAULT_RGB_CURVES);
  for (let i = 0; i <= 10; i++) {
    const v = i / 10;
    const [r, g, b] = evalRgb(v, v * 0.8, v * 0.5);
    assert.ok(Math.abs(r - v) < 1e-6);
    assert.ok(Math.abs(g - v * 0.8) < 1e-6);
    assert.ok(Math.abs(b - v * 0.5) < 1e-6);
  }
});

test('RGB Curves: R-only curve shifts R while keeping G and B untouched', () => {
  const curves: RgbCurvesState = {
    ...DEFAULT_RGB_CURVES,
    r: [0, 0.30, 0.65, 0.84, 1],
  };
  assert.equal(isRgbCurvesIdentity(curves), false);
  const evalRgb = buildRgbCurvesEvaluator(curves);
  const [r, g, b] = evalRgb(0.5, 0.5, 0.5);
  assert.ok(Math.abs(r - 0.65) < 1e-4, `Expected R≈0.65, got ${r}`);
  assert.ok(Math.abs(g - 0.5) < 1e-6, `Expected G=0.5, got ${g}`);
  assert.ok(Math.abs(b - 0.5) < 1e-6, `Expected B=0.5, got ${b}`);
});

test('RGB Curves: Y master curve lifts R, G, B equally & remains monotone', () => {
  const curves: RgbCurvesState = {
    ...DEFAULT_RGB_CURVES,
    y: [0.02, 0.34, 0.62, 0.83, 0.99],
  };
  const evalRgb = buildRgbCurvesEvaluator(curves);
  let prevY = -1;
  for (let i = 0; i <= 100; i++) {
    const x = i / 100;
    const [r, g, b] = evalRgb(x, x, x);
    assert.ok(Math.abs(r - g) < 1e-6 && Math.abs(g - b) < 1e-6);
    assert.ok(r >= prevY - 1e-6, `Non-monotone spline at x=${x}: ${r} < ${prevY}`);
    assert.ok(r >= 0 && r <= 1, `Spline out of [0,1] bounds: ${r}`);
    prevY = r;
  }
});

test('RGB Curves: normalizeRgbCurves preserves legacy single toneCurve', () => {
  const legacyY: typeof DEFAULT_TONE_CURVE = [0, 0.22, 0.55, 0.78, 1];
  const norm = normalizeRgbCurves(legacyY, undefined);
  assert.deepEqual(norm.y, legacyY);
  assert.deepEqual(norm.r, DEFAULT_TONE_CURVE);
  assert.deepEqual(norm.g, DEFAULT_TONE_CURVE);
  assert.deepEqual(norm.b, DEFAULT_TONE_CURVE);
});

// 2. 4-Way Color Wheels + Master Luminance Rings
test('4-Way Wheels: identity detector catches Offset and Master Luminance edits', () => {
  assert.equal(isThreeWayWheelsIdentity(DEFAULT_THREE_WAY_WHEELS), true);
  assert.equal(
    isThreeWayWheelsIdentity({ ...DEFAULT_THREE_WAY_WHEELS, offset: { x: 0.2, y: 0 } }),
    false
  );
  assert.equal(
    isThreeWayWheelsIdentity({ ...DEFAULT_THREE_WAY_WHEELS, liftLuma: -0.15 }),
    false
  );
  assert.equal(
    isThreeWayWheelsIdentity({ ...DEFAULT_THREE_WAY_WHEELS, offsetLuma: 0.1 }),
    false
  );
});

test('4-Way Wheels: neutral state is bit-identical to legacy 3-Way CDL in Rec.709 & DWG', () => {
  const baseCdl = {
    slope: [1, 1, 1] as [number, number, number],
    offset: [0, 0, 0] as [number, number, number],
    power: [1, 1, 1] as [number, number, number],
    saturation: 1,
  };
  for (const ws of ['rec709', 'dwg'] as const) {
    const out = combineCdlWithUserPrimary(baseCdl, DEFAULT_PRIMARY_ADJUST, ws);
    assert.deepEqual(out.slope, [1, 1, 1]);
    assert.deepEqual(out.offset, [0, 0, 0]);
    assert.deepEqual(out.power, [1, 1, 1]);
    assert.equal(out.saturation, 1);
  }
});

test('4-Way Wheels: Offset + Master Luminance rings shift CDL accurately in Rec.709', () => {
  const baseCdl = {
    slope: [1, 1, 1] as [number, number, number],
    offset: [0, 0, 0] as [number, number, number],
    power: [1, 1, 1] as [number, number, number],
    saturation: 1,
  };
  const wheelsOffset: ThreeWayWheels = {
    ...DEFAULT_THREE_WAY_WHEELS,
    offsetLuma: 0.5,
    gainLuma: 0.4,
    gammaLuma: 0.3,
  };
  const out = combineCdlWithUserPrimary(
    baseCdl,
    { ...DEFAULT_PRIMARY_ADJUST, wheels: wheelsOffset },
    'rec709'
  );
  assert.ok(out.offset[0] > 0.05 && out.offset[1] > 0.05 && out.offset[2] > 0.05, 'offsetLuma must raise CDL offset');
  assert.ok(out.slope[0] > 1.1 && out.slope[1] > 1.1 && out.slope[2] > 1.1, 'gainLuma must raise CDL slope');
  assert.ok(out.power[0] < 0.95 && out.power[1] < 0.95 && out.power[2] < 0.95, 'positive gammaLuma lifts midtones (power < 1)');
});

// 3. Rec.709 Highlights & Shadows Recovery
test('Rec.709 Tone Recovery: zero is exact identity', () => {
  const [r, g, b] = applyRec709ToneRecoveryRgb(0.73, 0.42, 0.19, 0, 0);
  assert.equal(r, 0.73);
  assert.equal(g, 0.42);
  assert.equal(b, 0.19);
});

test('Rec.709 Tone Recovery: Highlights pull-down isolates brights and preserves hue', () => {
  const [hr, hg, hb] = applyRec709ToneRecoveryRgb(0.92, 0.84, 0.72, 0, -0.8);
  assert.ok(hr < 0.85, `Expected bright R pulled down, got ${hr}`);
  // Ratio ordering preserved (warm sky stays warm, no magenta/cyan clip shift)
  assert.ok(hr > hg && hg > hb, `Hue ordering broken: ${hr}, ${hg}, ${hb}`);

  // Shadows stay virtually untouched when only highlights are pulled down
  const [sr, sg, sb] = applyRec709ToneRecoveryRgb(0.12, 0.10, 0.08, 0, -0.8);
  assert.ok(Math.abs(sr - 0.12) < 0.005, `Highlights leaked into shadows: ${sr}`);
  assert.ok(Math.abs(sg - 0.10) < 0.005);
  assert.ok(Math.abs(sb - 0.08) < 0.005);
});

test('Rec.709 Tone Recovery: Shadows lift isolates darks without blowing highlights', () => {
  const [sr, sg, sb] = applyRec709ToneRecoveryRgb(0.14, 0.11, 0.09, 0.85, 0);
  assert.ok(sr > 0.20, `Expected shadow R lifted, got ${sr}`);
  assert.ok(sr > sg && sg > sb, 'Shadow hue ordering must be preserved');

  const [hr, hg, hb] = applyRec709ToneRecoveryRgb(0.90, 0.88, 0.85, 0.85, 0);
  assert.ok(Math.abs(hr - 0.90) < 0.01, `Shadows leaked into highlights: ${hr}`);
  assert.ok(Math.abs(hg - 0.88) < 0.01);
  assert.ok(Math.abs(hb - 0.85) < 0.01);
});

// 4. End-to-End Composed LUT in Pure Rec.709 Working Space
test('Composed PowerGrade LUT: neutral Rec.709 -> Rec.709 is exact identity', () => {
  const fakeStill = {
    id: 'test-still',
    name: 'test.png',
    width: 16,
    height: 16,
    format: 'PNG',
    source: null as unknown as HTMLCanvasElement,
    thumbUrl: '',
  } as LoadedStill;

  const cfg: PowerGradeConfig = {
    name: 'Test_Rec709_Neutral',
    sourceMode: 'lut-pack',
    direction: 'match-final-to-ref',
    inputSpace: 'rec709',
    workingSpace: 'rec709',
    exportCubeSize: 33,
    customCstLutItem: null,
    customCstLut: null,
    lookLutItem: null,
    lookLut: null,
    lookLutIntensity: 0,
    refMatchStrength: 0,
    primary: DEFAULT_PRIMARY_ADJUST,
    hdrZones: DEFAULT_HDR_ZONES,
    toneCurve: DEFAULT_TONE_CURVE,
    rgbCurves: DEFAULT_RGB_CURVES,
    sixColorHues: DEFAULT_SIX_COLOR_HUES,
    photochemicalLab: DEFAULT_PHOTOCHEMICAL_LAB,
    filmTexture: DEFAULT_FILM_TEXTURE,
    disabledNodes: {},
  };

  const bp = buildPowerGradeBlueprint({ config: cfg, clipStill: fakeStill, refStill: null, roi: null });
  const lut = compileComposedPowerGradeLut({
    blueprint: bp,
    config: cfg,
    refNodeLuts: { curveLut: null, splitLut: null, huesLut: null },
    size: 17,
  });

  let maxErr = 0;
  const n = lut.size;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const idx = ((b * n + g) * n + r) * 3;
        const er = Math.abs(lut.data[idx] - r / (n - 1));
        const eg = Math.abs(lut.data[idx + 1] - g / (n - 1));
        const eb = Math.abs(lut.data[idx + 2] - b / (n - 1));
        maxErr = Math.max(maxErr, er, eg, eb);
      }
    }
  }
  assert.ok(maxErr < 1e-5, `Expected identity Rec.709 LUT, maxErr=${maxErr}`);
});

test('Composed PowerGrade LUT: applies RGB Curves + Offset + Highlights/Shadows end-to-end', () => {
  const fakeStill = {
    id: 'test-still',
    name: 'test.png',
    width: 16,
    height: 16,
    format: 'PNG',
    source: null as unknown as HTMLCanvasElement,
    thumbUrl: '',
  } as LoadedStill;

  const cfg: PowerGradeConfig = {
    name: 'Test_Rec709_Graded',
    sourceMode: 'lut-pack',
    direction: 'match-final-to-ref',
    inputSpace: 'rec709',
    workingSpace: 'rec709',
    exportCubeSize: 33,
    customCstLutItem: null,
    customCstLut: null,
    lookLutItem: null,
    lookLut: null,
    lookLutIntensity: 0,
    refMatchStrength: 0,
    primary: {
      ...DEFAULT_PRIMARY_ADJUST,
      highlights: -0.45,
      shadows: 0.35,
      wheels: { ...DEFAULT_THREE_WAY_WHEELS, offsetLuma: 0.15 },
    },
    hdrZones: DEFAULT_HDR_ZONES,
    toneCurve: DEFAULT_TONE_CURVE,
    rgbCurves: {
      ...DEFAULT_RGB_CURVES,
      b: [0.05, 0.30, 0.56, 0.78, 0.98],
    },
    sixColorHues: DEFAULT_SIX_COLOR_HUES,
    photochemicalLab: DEFAULT_PHOTOCHEMICAL_LAB,
    filmTexture: DEFAULT_FILM_TEXTURE,
    disabledNodes: {},
  };

  const bp = buildPowerGradeBlueprint({ config: cfg, clipStill: fakeStill, refStill: null, roi: null });
  const lut = compileComposedPowerGradeLut({
    blueprint: bp,
    config: cfg,
    refNodeLuts: { curveLut: null, splitLut: null, huesLut: null },
    size: 17,
  });

  // Check mid-gray (8,8,8): B channel should be visibly higher than G because of B curve
  const midIdx = ((8 * 17 + 8) * 17 + 8) * 3;
  const rMid = lut.data[midIdx];
  const gMid = lut.data[midIdx + 1];
  const bMid = lut.data[midIdx + 2];
  assert.ok(bMid > gMid + 0.03, `Expected B curve shift at mid-gray: R=${rMid}, G=${gMid}, B=${bMid}`);
  assert.ok(Number.isFinite(rMid) && Number.isFinite(gMid) && Number.isFinite(bMid));
});

// 5. Calibrated Rec.709 Scopes Telemetry
test('Rec.709 Scopes Telemetry: exact BT.709 IRE coefficients & clipping metrics', () => {
  const makeBuf = (r: number, g: number, b: number, count = 16) => {
    const d = new Uint8ClampedArray(count * 4);
    for (let i = 0; i < count; i++) {
      d[i * 4] = r;
      d[i * 4 + 1] = g;
      d[i * 4 + 2] = b;
      d[i * 4 + 3] = 255;
    }
    return d;
  };

  const white = computeRec709SignalStats(makeBuf(255, 255, 255));
  assert.equal(white.maxIre, 100);
  assert.equal(white.avgIre, 100);
  assert.equal(white.clipHighPct, 100);
  assert.equal(white.clipLowPct, 0);

  const black = computeRec709SignalStats(makeBuf(0, 0, 0));
  assert.equal(black.minIre, 0);
  assert.equal(black.avgIre, 0);
  assert.equal(black.clipLowPct, 100);
  assert.equal(black.clipHighPct, 0);

  // BT.709 luma weights: 0.2126 R + 0.7152 G + 0.0722 B
  const green = computeRec709SignalStats(makeBuf(0, 255, 0));
  assert.ok(Math.abs(green.avgIre - 71.5) <= 0.2, `Expected BT.709 G≈71.5 IRE, got ${green.avgIre}`);
  const red = computeRec709SignalStats(makeBuf(255, 0, 0));
  assert.ok(Math.abs(red.avgIre - 21.3) <= 0.2, `Expected BT.709 R≈21.3 IRE, got ${red.avgIre}`);
  const blue = computeRec709SignalStats(makeBuf(0, 0, 255));
  assert.ok(Math.abs(blue.avgIre - 7.2) <= 0.2, `Expected BT.709 B≈7.2 IRE, got ${blue.avgIre}`);
});

// 6. Stage 2 Clipboard / History Compatibility
test('Smart Clipboard: preserves RGB Curves, 4-Way Wheels & Highlights/Shadows + selective paste', () => {
  const baseState: FullGradeEditableState = {
    sourceMode: 'lut-pack',
    inputSpace: 'rec709',
    workingSpace: 'rec709',
    lookLutIntensity: 0.5,
    refMatchStrength: 0.8,
    primary: DEFAULT_PRIMARY_ADJUST,
    hdrZones: DEFAULT_HDR_ZONES,
    toneCurve: DEFAULT_TONE_CURVE,
    rgbCurves: DEFAULT_RGB_CURVES,
    sixColorHues: DEFAULT_SIX_COLOR_HUES,
    photochemicalLab: DEFAULT_PHOTOCHEMICAL_LAB,
    filmTexture: DEFAULT_FILM_TEXTURE,
    disabledNodes: {},
  };

  const editedCurves: RgbCurvesState = {
    ...DEFAULT_RGB_CURVES,
    r: [0, 0.28, 0.58, 0.81, 1],
  };

  const packet: GradeAdjustmentPacket = {
    schema: 'intenza-grade-clipboard-v1',
    copiedAt: Date.now(),
    sourceLabel: 'Clip_A.mp4',
    sourceMediaType: 'video',
    sourceInputSpace: 'rec709',
    workingSpace: 'rec709',
    grade: {
      ...baseState,
      primary: {
        ...DEFAULT_PRIMARY_ADJUST,
        highlights: -0.4,
        shadows: 0.25,
        wheels: { ...DEFAULT_THREE_WAY_WHEELS, offsetLuma: 0.2 },
      },
      rgbCurves: editedCurves,
    },
  };

  // Full paste
  const full = adaptGradePacketForTarget(packet, baseState, {
    mediaType: 'video',
    inputSpace: 'rec709',
    workingSpace: 'rec709',
  });
  assert.equal(full.nextGrade.primary.highlights, -0.4);
  assert.equal(full.nextGrade.primary.shadows, 0.25);
  assert.equal(full.nextGrade.primary.wheels?.offsetLuma, 0.2);
  assert.deepEqual(full.nextGrade.rgbCurves?.r, editedCurves.r);

  // Selective paste: curves OFF, primary ON
  const sel = adaptGradePacketForTarget(
    packet,
    baseState,
    { mediaType: 'video', inputSpace: 'rec709', workingSpace: 'rec709' },
    { primary: true, toneCurve: false }
  );
  assert.equal(sel.nextGrade.primary.highlights, -0.4);
  assert.deepEqual(sel.nextGrade.rgbCurves?.r, DEFAULT_RGB_CURVES.r);
});

console.log(`\nALL STAGE 3 TESTS PASSED (${passed}/${passed})`);
