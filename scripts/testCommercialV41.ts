/**
 * INTENZA Color v4.1.0 — Commercial Pillars & Scientific Validation Suite
 *
 * Verifies:
 *  1. Exact Sharma, Wu & Dalal (2005) CIEDE2000 (ΔE00) published ground-truth pairs (< 0.0002)
 *  2. Scientific buffer metrics (pixel-paired vs distribution-zones, 3x3 grid, JND buckets)
 *  3. Deterministic Reference Intelligence (palette, Kelvin CCT, Ref-vs-Ref comparison)
 *  4. Strictly Read-Only Node Structure Audit (single clip & cross-clip timeline consistency)
 *  5. Safe Timeline Operation Log (per-clip exclusion & crash/interruption resume)
 *  6. PowerGrade Intelligence (fingerprinting, comparison, reference-guided ranking)
 *  7. Commercial Client Report HTML (INTENZA brand, XSS escaping, separated metrics, zero legacy header)
 */
import assert from 'node:assert/strict';
import {
  CieLab,
  computeScientificMetricsFromBuffers,
  deltaE2000,
  srgb8ToCieLab,
} from '../src/engine/colorMetrics';
import {
  analyzeReferenceBuffer,
  compareReferenceProfiles,
} from '../src/engine/referenceIntelligence';
import {
  auditClipNodeStructure,
  auditTimelineNodeConsistency,
} from '../src/engine/nodeStructureAudit';
import {
  createTimelineOperationRun,
  finalizeTimelineRun,
  getPendingEntries,
  summarizeTimelineRun,
  updateTimelineEntry,
} from '../src/engine/timelineOperationLog';
import {
  AnalyzablePowerGrade,
  analyzePowerGrade,
  comparePowerGrades,
  rankPowerGradesForReference,
} from '../src/engine/powerGradeIntelligence';
import { buildCommercialClientReportHtml } from '../src/engine/reportExporter';
import type { ColorSimilarityReport } from '../src/engine/colorSimilarity';
import type { DaVinciBridgeStatus, TimelineFrameItem } from '../src/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

function makeSolidBuffer(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    buf[o] = r;
    buf[o + 1] = g;
    buf[o + 2] = b;
    buf[o + 3] = 255;
  }
  return buf;
}

function makeGradientBuffer(
  w: number,
  h: number,
  warmShift: number,
  contrastScale = 1
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const t = x / Math.max(1, w - 1);
      const v = (t - 0.5) * contrastScale + 0.5;
      const base = Math.max(0, Math.min(255, Math.round(v * 235 + 10)));
      buf[o] = Math.max(0, Math.min(255, base + warmShift));
      buf[o + 1] = Math.max(0, Math.min(255, base + Math.round(warmShift * 0.25)));
      buf[o + 2] = Math.max(0, Math.min(255, base - warmShift));
      buf[o + 3] = 255;
    }
  }
  return buf;
}

console.log('=== INTENZA Color v4.1.0 — Commercial & Scientific Validation ===');

// 1. Sharma, Wu & Dalal (2005) Table 1 published CIEDE2000 ground-truth pairs
test('1. CIEDE2000 matches Sharma, Wu & Dalal (2005) published pairs (< 0.0002)', () => {
  const pairs: Array<[CieLab, CieLab, number]> = [
    [[50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485], 2.0425], // Pair 1 (blue rotation RT)
    [[50.0, 3.1571, -77.2803], [50.0, 0.0, -82.7485], 2.8615], // Pair 2
    [[50.0, 2.8361, -74.0200], [50.0, 0.0, -82.7485], 3.4412], // Pair 3
    [[50.0, -1.3802, -84.2814], [50.0, 0.0, -82.7485], 1.0000], // Pair 4
    [[50.0, 0.0, 0.0], [50.0, -1.0, 2.0], 2.3669], // Pair 7 (achromatic neutral)
    [[50.0, 2.5, 0.0], [73.0, 25.0, -18.0], 27.1492], // Pair 17 (large diff)
    [[50.0, 2.5, 0.0], [61.0, -5.0, 29.0], 22.8977], // Pair 18
    [[50.0, 2.5, 0.0], [56.0, -27.0, -3.0], 31.9030], // Pair 19
    [[50.0, 2.5, 0.0], [58.0, 24.0, 15.0], 19.4535], // Pair 20
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644], // Pair 22
    [[63.0109, -31.0961, -5.8663], [62.8187, -29.7946, -4.0864], 1.2630], // Pair 23
    [[2.0776, 0.0795, -1.1350], [0.9033, -0.0636, -0.5514], 0.9082], // Pair 26 (deep shadow)
  ];

  for (const [a, b, expected] of pairs) {
    const got = deltaE2000(a, b);
    assert.ok(
      Math.abs(got - expected) < 0.0002,
      `CIEDE2000 mismatch for ${JSON.stringify(a)} vs ${JSON.stringify(b)}: got ${got}, expected ${expected}`
    );
  }

  // Exact white & black D65 anchors
  const white = srgb8ToCieLab(255, 255, 255);
  const black = srgb8ToCieLab(0, 0, 0);
  assert.ok(Math.abs(white[0] - 100) < 0.02 && Math.abs(white[1]) < 0.02 && Math.abs(white[2]) < 0.02);
  assert.ok(Math.abs(black[0]) < 0.001);
});

// 2. Scientific buffer metrics separation & honesty
test('2. ScientificColorMetrics separates Chromatic ΔE00, Tonal & Visual + 3x3 regional grid', () => {
  const w = 36;
  const h = 27;
  const ref = makeGradientBuffer(w, h, 0);
  const same = makeGradientBuffer(w, h, 0);
  const shifted = makeGradientBuffer(w, h, 28);

  const mSame = computeScientificMetricsFromBuffers({
    refRgba: ref,
    finRgba: same,
    width: w,
    height: h,
    isSameShot: true,
    structuralCorrelation: 1,
    visualSimilarityScore: 100,
    tonalSummary: { score: 100, meanDeltaL: 0, contrastDeltaL: 0, blackPointDeltaL: 0, whitePointDeltaL: 0 },
  });
  assert.equal(mSame.measurementBasis, 'pixel-paired');
  assert.equal(mSame.chromaticDifference.meanDeltaE2000, 0);
  assert.equal(mSame.chromaticDifference.pctBelowJnd2, 100);
  assert.equal(mSame.regionalGrid3x3.length, 9);

  const mShift = computeScientificMetricsFromBuffers({
    refRgba: ref,
    finRgba: shifted,
    width: w,
    height: h,
    isSameShot: false,
    structuralCorrelation: 0.4,
    visualSimilarityScore: 62,
    tonalSummary: { score: 91, meanDeltaL: 0.3, contrastDeltaL: 0.5, blackPointDeltaL: 0, whitePointDeltaL: 0 },
  });
  assert.equal(mShift.measurementBasis, 'distribution-zones');
  assert.ok(mShift.chromaticDifference.meanDeltaE2000 > 5.0);
  assert.ok(mShift.chromaticDifference.p95DeltaE2000 >= mShift.chromaticDifference.medianDeltaE2000);
  assert.equal(mShift.tonalSimilarity.score, 91);
  assert.equal(mShift.visualSimilarity.score, 62);
});

// 3. Reference Intelligence determinism, Kelvin & Ref-vs-Ref comparison
test('3. Reference Intelligence is 100% deterministic, estimates Kelvin CCT and compares references', () => {
  const w = 64;
  const h = 36;
  const warmBuf = makeGradientBuffer(w, h, 35, 1.0);
  const coolBuf = makeGradientBuffer(w, h, -35, 0.8);

  const p1 = analyzeReferenceBuffer({ rgba: warmBuf, width: w, height: h, name: 'WarmRef.png' });
  const p2 = analyzeReferenceBuffer({ rgba: warmBuf, width: w, height: h, name: 'WarmRef.png' });
  const pCool = analyzeReferenceBuffer({ rgba: coolBuf, width: w, height: h, name: 'CoolRef.png' });

  // Determinism: palette hexes & coverages must match identically
  assert.deepEqual(
    p1.palette.map((s) => [s.hex, s.coveragePct]),
    p2.palette.map((s) => [s.hex, s.coveragePct])
  );
  const sumPct = p1.palette.reduce((acc, s) => acc + s.coveragePct, 0);
  assert.ok(sumPct >= 98 && sumPct <= 102, `Palette coverage sum out of range: ${sumPct}`);
  assert.ok(
    p1.temperature.estimatedKelvin < pCool.temperature.estimatedKelvin,
    `Expected warm Kelvin (${p1.temperature.estimatedKelvin}) < cool Kelvin (${pCool.temperature.estimatedKelvin})`
  );

  const cmp = compareReferenceProfiles(p1, pCool);
  assert.ok(cmp.kelvinDelta > 400);
  assert.ok(cmp.paletteMeanDeltaE2000 > 5);
  assert.ok(cmp.compatibilityScore < 85);
});

// 4. Strictly Read-Only Node Structure Audit
test('4. Node Structure Audit is strictly readOnly and flags disabled/duplicate/complex/timeline issues', () => {
  const mockStatus: DaVinciBridgeStatus = {
    ok: true,
    connected: true,
    processRunning: true,
    pythonRuntime: 'python',
    projectName: 'Commercial_2027',
    timelineName: 'Master_Edit',
    clipName: 'A001_C012.mov',
    currentVersion: 'V1_Base',
    numNodes: 12,
    nodeDetails: [
      { index: 1, label: 'CST_IN', enabled: true, lut: 'Sony_SLog3.cube', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 2, label: 'Balance', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 3, label: 'Look', enabled: true, lut: 'Kodak_2383.cube', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 4, label: 'Look', enabled: true, lut: 'Kodak_2383.cube', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 5, label: 'Test_Old', enabled: false, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 6, label: 'Trim', enabled: true, lut: 'Trim_Rec709.cube', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 7, label: '', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 8, label: 'Grain', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 9, label: 'Halation', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 10, label: 'Sharpen', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 11, label: 'Vignette', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
      { index: 12, label: 'Out', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' },
    ],
  };

  const clipAudit = auditClipNodeStructure(mockStatus);
  assert.equal(clipAudit.readOnly, true);
  assert.equal(clipAudit.disabledNodes, 1);
  assert.equal(clipAudit.lutNodes, 4);
  const codes = new Set(clipAudit.findings.map((f) => f.code));
  assert.ok(codes.has('DISABLED_NODE'));
  assert.ok(codes.has('DUPLICATE_LUT'));
  assert.ok(codes.has('DUPLICATE_LABEL'));
  assert.ok(codes.has('COMPLEX_GRAPH'));
  assert.ok(codes.has('CHAINED_LUTS'));
  assert.ok(codes.has('REDUNDANT_PASSTHROUGH'));

  const tlItems: TimelineFrameItem[] = [
    { index: 0, track: 1, name: 'C001', uniqueId: 'u1', filePath: null, timecode: '01:00:00:00', numNodes: 13, hasGrade: true, version: 'V1' },
    { index: 1, track: 1, name: 'C002', uniqueId: 'u2', filePath: null, timecode: '01:00:04:00', numNodes: 13, hasGrade: true, version: 'V2' },
    { index: 2, track: 1, name: 'C003', uniqueId: 'u3', filePath: null, timecode: '01:00:08:00', numNodes: 1, hasGrade: false, version: 'V3' },
  ];
  const tlAudit = auditTimelineNodeConsistency(tlItems);
  assert.equal(tlAudit.readOnly, true);
  assert.equal(tlAudit.ungradedClips, 1);
  const tlCodes = new Set(tlAudit.findings.map((f) => f.code));
  assert.ok(tlCodes.has('TIMELINE_UNGRADED_CLIPS'));
  assert.ok(tlCodes.has('TIMELINE_NODE_MISMATCH'));
  assert.ok(tlCodes.has('TIMELINE_VERSION_DRIFT'));
});

// 5. Safe Timeline Operation Log (exclusion + crash recovery)
test('5. TimelineOperationLog respects clip exclusions and supports resumption after interruption', () => {
  let run = createTimelineOperationRun({
    timelineName: 'Edit_Main',
    clips: [
      { clipId: 'c1', resolveItemId: 'r1', clipName: 'Clip 1', refName: 'Ref A', excluded: false },
      { clipId: 'c2', resolveItemId: 'r2', clipName: 'Clip 2', refName: 'Ref A', excluded: true },
      { clipId: 'c3', resolveItemId: 'r3', clipName: 'Clip 3', refName: 'Ref A', excluded: false },
    ],
  });

  // Clip 1 succeeds, Clip 3 is interrupted before completion
  run = updateTimelineEntry(run, 'c1', {
    status: 'applied',
    previousVersion: 'Original',
    createdVersion: 'INTENZA_Look1',
  });
  run = finalizeTimelineRun(run, true);

  const st = summarizeTimelineRun(run);
  assert.equal(st.applied, 1);
  assert.equal(st.excluded, 1);
  assert.equal(st.pending, 1);
  assert.equal(st.canResume, true);

  const pending = getPendingEntries(run);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].clipId, 'c3');
});

// 6. PowerGrade Intelligence ranking & comparison
test('6. PowerGrade Intelligence fingerprints, compares, and ranks presets for a reference', () => {
  const warmRef = analyzeReferenceBuffer({
    rgba: makeSolidBuffer(32, 24, 210, 155, 95),
    width: 32,
    height: 24,
    name: 'GoldenHour.png',
  });

  const warmPg: AnalyzablePowerGrade = {
    id: 'pg-warm',
    name: 'Golden Warm 2383',
    primary: { exposure: 0.1, contrast: 0.15, temp: 0.45, tint: 0.05, saturation: 0.1 },
  };
  const coolPg: AnalyzablePowerGrade = {
    id: 'pg-cool',
    name: 'Arctic Blue',
    primary: { exposure: -0.2, contrast: -0.1, temp: -0.55, tint: -0.1, saturation: -0.3 },
  };

  const fpWarm = analyzePowerGrade(warmPg);
  assert.ok(fpWarm.traits.includes('Cálido'));

  const cmp = comparePowerGrades(warmPg, coolPg);
  assert.ok(cmp.similarityScore < 65);
  assert.ok(cmp.warmthDelta < -50);

  const ranked = rankPowerGradesForReference(warmRef, [coolPg, warmPg]);
  assert.equal(ranked[0].presetId, 'pg-warm');
  assert.ok(ranked[0].compatibilityScore > ranked[1].compatibilityScore);
});

// 7. Commercial Client Report HTML (brand, XSS safety, separated metrics)
test('7. Commercial Client Report uses INTENZA brand, escapes XSS, and separates ΔE00/Tonal/Visual', () => {
  const mockReport = {
    overall: 88,
    gradingDnaScore: 90,
    verdict: 'Grading muy parecido',
    comparisonContext: 'same-shot',
    structuralSimilarity: 95,
    exposureScore: 91,
    contrastScore: 89,
    colorBalanceScore: 87,
    saturationScore: 86,
    histogramScore: 88,
    toneCurveScore: 90,
    splitToneScore: 92,
    skinToneMatch: { detected: false, similarity: 0, note: '', refHex: '#000', finalHex: '#000' },
    exposureDeltaL: -0.4,
    contrastDelta: 1.2,
    blackPointDelta: 0.3,
    whitePointDelta: -0.5,
    saturationDeltaPct: 3,
    tempDeltaB: 0.8,
    tintDeltaA: -0.2,
    meanDeltaE: 1.85,
    refLook: { blackPoint: 5, whitePoint: 92, splitToneLabel: 'Neutro', contrastStyle: 'Medio', saturationStyle: 'Natural' },
    finalLook: { blackPoint: 5.3, whitePoint: 91.5, splitToneLabel: 'Neutro', contrastStyle: 'Medio', saturationStyle: 'Natural' },
    zones: {
      shadows: { label: 'Sombras (Lift)', similarity: 92, refHex: '#1c1c1e', finalHex: '#1d1c1f', deltaE: 1.4, lumaDiff: 0.2, tintNote: 'Tinte igualado' },
      midtones: { label: 'Medios (Gamma)', similarity: 90, refHex: '#7e7d7b', finalHex: '#807d7a', deltaE: 1.8, lumaDiff: -0.3, tintNote: 'Tinte igualado' },
      highlights: { label: 'Altas luces (Gain)', similarity: 89, refHex: '#e5e2dc', finalHex: '#e4e0da', deltaE: 2.1, lumaDiff: -0.4, tintNote: 'Tinte igualado' },
    },
    hueVectors: [],
    refLumaHist: [],
    finalLumaHist: [],
    suggestions: ['Look equilibrado.'],
    scientificMetrics: computeScientificMetricsFromBuffers({
      refRgba: makeSolidBuffer(18, 12, 128, 120, 110),
      finRgba: makeSolidBuffer(18, 12, 130, 121, 108),
      width: 18,
      height: 12,
      isSameShot: true,
      structuralCorrelation: 0.99,
      visualSimilarityScore: 88,
      tonalSummary: { score: 90, meanDeltaL: -0.4, contrastDeltaL: 1.2, blackPointDeltaL: 0.3, whitePointDeltaL: -0.5 },
    }),
  } as ColorSimilarityReport;

  const html = buildCommercialClientReportHtml({
    softwareVersion: '4.1.0',
    projectName: 'Spot <script>alert(1)</script> 2027',
    refName: 'Ref.png',
    finalName: 'Clip.mov',
    report: mockReport,
  });

  assert.ok(html.includes('#171717') && html.includes('#FFC400') && html.includes('#F04424'));
  assert.ok(html.includes('INTENZA — Independent Creative Software'));
  assert.ok(html.includes('1. Diferencia Cromática (CIEDE2000)'));
  assert.ok(html.includes('2. Similitud Tonal (CIE L*)'));
  assert.ok(html.includes('3. Similitud Visual (ADN Look)'));
  assert.ok(!html.includes('<script>alert(1)</script>'), 'XSS payload was not escaped!');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('GRADESPLIT'), 'Legacy GRADESPLIT header found in commercial client report!');
});

console.log(`\nALL COMMERCIAL & SCIENTIFIC CHECKS PASSED: ${passed}/${passed}`);
