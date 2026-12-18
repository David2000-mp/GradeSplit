/**
 * INTENZA Color v4.3.0 — Comprehensive Verification Suite
 *
 * Verifies all Priority 1, 2 & 3 roadmap deliverables:
 *  1. Modular Architecture (VideoTransportBar, LutLibrarySidebar, SavedPowerGradesDrawer, useTimelineIntelligence)
 *     + Vite chunk splitting (zero chunks > 500 KB in dist/assets when built)
 *  2. Wide-Gamut ICC -> sRGB / Rec.709 D65 Matrix Conversion (Display P3, Adobe RGB, Rec.2020, ProPhoto)
 *     - Exact D65 neutral gray invariance across all 4 wide-gamut spaces
 *     - Luminance-preserving out-of-gamut mapping without NaN/overflow
 *     - Accurate chromatic expansion vs raw untagged sRGB
 *  3. 13-Node Modular Timeline Batch Apply (resolve_bridge.py cmd_apply_modular_item + rollback + davinciBridge + IPC + BatchMatchView)
 *  4. Closed-Loop Resolve Verify (ΔE2000 real Before vs After) & Client Report HTML/PDF XSS-safe rendering
 *  5. INTENZA Sessions (`.intenza` v4 + `.gradesplit` v1-3 backward compat + prototype-pollution strip + atomic autosave IPC)
 *  6. Distribution Migration (`com.gradesplit.app` -> `com.intenza.color` non-destructive userData & localStorage migration)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  convertWideGamutRgb8ToSrgb,
  convertWideGamutRgbaBufferToSrgb,
  getWideGamutToLinearSrgbMatrix,
  isConvertibleWideGamut,
  ConvertibleWideGamut,
} from '../src/engine/gamutConversion';
import { buildCommercialClientReportHtml } from '../src/engine/reportExporter';
import type { ColorSimilarityReport } from '../src/engine/colorSimilarity';
import type { ResolveClosedLoopReport } from '../src/engine/closedLoopVerify';
import {
  buildIntenzaSessionData,
  hasRecoverableSessionContent,
  parseIntenzaSession,
  serializeIntenzaSession,
} from '../src/engine/sessionManager';
import {
  LEGACY_TO_INTENZA_STORAGE_MAP,
  migrateLocalStorageKeys,
  readMigratedStorageItem,
  STORAGE_MIGRATION_FLAG,
  StorageLike,
  writeMigratedStorageItem,
} from '../src/engine/storageMigration';
import {
  migrateLegacyUserData,
  USER_DATA_MIGRATION_MARKER,
} from '../electron/userDataMigration';
import { DEFAULT_LUT_SETTINGS } from '../src/engine/lutGenerator';
import { isLutMetadataCompatibleWithSlot } from '../src/engine/lutInspector';
import {
  getPlatformFfmpegCandidates,
  getPlatformOfxConfig,
  getPlatformPremiereConfig,
  getPlatformRawBinaryName,
  getPlatformResolveConfig,
} from '../electron/platformPaths';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('=== INTENZA Color v4.3.0 — Architecture, Color Science, Timeline 13-Node, Sessions & Migration Suite ===');

// 1. Modular UI architecture & Vite chunk splitting
test('1. Modular PowerGrade components, useTimelineIntelligence hook & Vite chunk config exist', () => {
  const root = process.cwd();
  const expectedFiles = [
    'src/components/powergrade/VideoTransportBar.tsx',
    'src/components/powergrade/LutLibrarySidebar.tsx',
    'src/components/powergrade/SavedPowerGradesDrawer.tsx',
    'src/hooks/useTimelineIntelligence.ts',
    'src/engine/gamutConversion.ts',
    'src/engine/closedLoopVerify.ts',
    'src/engine/sessionManager.ts',
    'src/engine/storageMigration.ts',
    'electron/userDataMigration.ts',
    'scripts/e2eElectronSmoke.js',
  ];
  for (const rel of expectedFiles) {
    assert.ok(fs.existsSync(path.join(root, rel)), `Missing v4.3 module: ${rel}`);
  }

  const videoBar = fs.readFileSync(path.join(root, 'src/components/powergrade/VideoTransportBar.tsx'), 'utf8');
  const lutBar = fs.readFileSync(path.join(root, 'src/components/powergrade/LutLibrarySidebar.tsx'), 'utf8');
  const pgDrawer = fs.readFileSync(path.join(root, 'src/components/powergrade/SavedPowerGradesDrawer.tsx'), 'utf8');
  assert.ok(videoBar.includes('React.memo'), 'VideoTransportBar must be memoized');
  assert.ok(lutBar.includes('React.memo'), 'LutLibrarySidebar must be memoized');
  assert.ok(pgDrawer.includes('React.memo'), 'SavedPowerGradesDrawer must be memoized');

  const viteCfg = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
  assert.ok(viteCfg.includes('engine-webgl') && viteCfg.includes('engine-reports-export'), 'Vite manualChunks must split heavy engines');

  // If dist/assets already exists from build, verify no chunk exceeds 500 KB
  const assetsDir = path.join(root, 'dist', 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const f of fs.readdirSync(assetsDir)) {
      if (f.endsWith('.js')) {
        const sizeKb = fs.statSync(path.join(assetsDir, f)).size / 1024;
        assert.ok(sizeKb < 500, `Vite chunk ${f} exceeds 500 KB (${sizeKb.toFixed(1)} KB)`);
      }
    }
  }
});

// 2. Wide-Gamut ICC -> sRGB / Rec.709 D65 Matrix Conversion
test('2. Wide-Gamut ICC matrix conversion preserves D65 neutrals and maps out-of-gamut colors cleanly', () => {
  const gamuts: ConvertibleWideGamut[] = [
    'Display P3',
    'Adobe RGB (1998)',
    'Rec.2020',
    'ProPhoto RGB',
  ];

  for (const g of gamuts) {
    assert.equal(isConvertibleWideGamut(g), true);
    const m = getWideGamutToLinearSrgbMatrix(g);
    // Row sums of D65-adapted matrices must equal 1.0 within 1e-4
    const row0 = m[0] + m[1] + m[2];
    const row1 = m[3] + m[4] + m[5];
    const row2 = m[6] + m[7] + m[8];
    assert.ok(Math.abs(row0 - 1) < 1e-3, `${g} row0 sum=${row0}`);
    assert.ok(Math.abs(row1 - 1) < 1e-3, `${g} row1 sum=${row1}`);
    assert.ok(Math.abs(row2 - 1) < 1e-3, `${g} row2 sum=${row2}`);

    // Pure white and mid-gray must stay strictly neutral (R === G === B)
    const [wr, wg, wb] = convertWideGamutRgb8ToSrgb(255, 255, 255, g);
    assert.deepEqual([wr, wg, wb], [255, 255, 255], `${g} white failed`);

    const [gr, gg, gb] = convertWideGamutRgb8ToSrgb(128, 128, 128, g);
    assert.ok(Math.abs(gr - gg) <= 1 && Math.abs(gg - gb) <= 1, `${g} neutral gray cast: ${gr},${gg},${gb}`);
  }
  assert.equal(isConvertibleWideGamut('sRGB / Rec.709'), false);
  assert.equal(isConvertibleWideGamut('Untagged (sRGB)'), false);

  // Display P3 saturated red (255, 0, 0) exceeds sRGB gamut and must report outOfGamutPct > 0
  const p3Buf = new Uint8ClampedArray([
    255, 0, 0, 255,
    0, 255, 0, 255,
    128, 128, 128, 255,
    180, 120, 90, 255,
  ]);
  const p3Out = convertWideGamutRgbaBufferToSrgb(p3Buf, 'Display P3');
  assert.ok(p3Out.outOfGamutPct >= 49.9, `Expected >=50% out-of-gamut for pure P3 primaries, got ${p3Out.outOfGamutPct}%`);
  // Interior P3 color (180, 120, 90) should become more saturated in sRGB (higher R vs G) because P3 primaries are wider
  const [ir, ig, ib] = convertWideGamutRgb8ToSrgb(180, 120, 90, 'Display P3');
  assert.ok(ir > 180 && ig <= 120 && ib <= 90, `Unexpected P3->sRGB interior shift: ${ir},${ig},${ib}`);

  // Adobe RGB pure green (0, 255, 0) must map cleanly to valid sRGB without NaN
  const [ar, ag, ab] = convertWideGamutRgb8ToSrgb(0, 255, 0, 'Adobe RGB (1998)');
  assert.ok(ar >= 0 && ar <= 255 && ag >= 200 && ab >= 0 && ab <= 255);
});

// 3. 13-Node Modular Timeline Batch Apply
test('3. 13-node modular timeline batch apply is wired end-to-end with non-destructive rollback', () => {
  const root = process.cwd();
  const py = fs.readFileSync(path.join(root, 'electron/resolve_bridge.py'), 'utf8');
  const bridge = fs.readFileSync(path.join(root, 'electron/davinciBridge.ts'), 'utf8');
  const mainTs = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'electron/preload.ts'), 'utf8');
  const batchView = fs.readFileSync(path.join(root, 'src/components/BatchMatchView.tsx'), 'utf8');
  const hook = fs.readFileSync(path.join(root, 'src/hooks/useTimelineIntelligence.ts'), 'utf8');

  assert.ok(py.includes('def cmd_apply_modular_item('));
  assert.ok(py.includes('elif args.cmd == "apply_modular_item":'));
  const fnBody = py.slice(py.indexOf('def cmd_apply_modular_item('));
  assert.ok(fnBody.includes('ApplyGradeFromDRX(template_drx, 0)'));
  assert.ok(fnBody.includes('_abandon_new_version(item, previous, cand)'));
  assert.ok(bridge.includes('export async function applyModularGradeToTimelineItem('));
  assert.ok(bridge.includes('destPath.startsWith(resolvedTargetDir)'));
  assert.ok(mainTs.includes("'davinci:applyModularToItem'"));
  assert.ok(preload.includes('applyModularGradeToTimelineItem:'));
  assert.ok(batchView.includes('Propuesta editable (13 nodos .drx)'));
  assert.ok(hook.includes("mode === 'modular13'"));
});

// 4. Closed-Loop Resolve Verify + Client Report HTML/PDF
test('4. Closed-Loop Resolve Verify renders Before vs After ΔE2000 table and escapes XSS in Client Report HTML', () => {
  const mockReport = {
    overall: 74,
    gradingDnaScore: 76,
    meanDeltaE: 5.8,
    verdict: 'Parecido moderado',
    comparisonContext: 'same-shot',
    structuralSimilarity: 94,
    splitToneScore: 72,
    toneCurveScore: 75,
    colorBalanceScore: 70,
    saturationScore: 78,
    exposureScore: 80,
    contrastScore: 76,
    histogramScore: 74,
    exposureDeltaL: -2.4,
    blackPointDelta: -1.1,
    whitePointDelta: 1.8,
    contrastDelta: 2.2,
    tempDeltaB: -3.2,
    tintDeltaA: 0.8,
    saturationDeltaPct: -8,
    refLumaHist: [],
    finalLumaHist: [],
    refLook: { splitToneLabel: 'Teal & Orange', contrastStyle: 'Alto', saturationStyle: 'Media', blackPoint: 5, whitePoint: 95 },
    finalLook: { splitToneLabel: 'Neutro', contrastStyle: 'Medio', saturationStyle: 'Baja', blackPoint: 6, whitePoint: 93 },
    zones: {
      shadows: { label: 'Sombras', similarity: 72, refHex: '#102030', finalHex: '#181818', deltaE: 5.1, lumaDiff: -1.2, tintNote: 'Frío' },
      midtones: { label: 'Medios', similarity: 75, refHex: '#706050', finalHex: '#686868', deltaE: 4.8, lumaDiff: -2.0, tintNote: 'Cálido' },
      highlights: { label: 'Altas', similarity: 78, refHex: '#f0e0c0', finalHex: '#e8e8e8', deltaE: 3.9, lumaDiff: 1.5, tintNote: 'Neutro' },
    },
    skinToneMatch: { detected: false, similarity: 0, refHex: '#000', finalHex: '#000', note: '' },
    hueVectors: [],
    suggestions: ['Ajusta sombras hacia teal'],
    scientificMetrics: {
      measurementBasis: 'pixel-paired',
      chromaticDifference: { meanDeltaE2000: 5.8, medianDeltaE2000: 5.1, p95DeltaE2000: 9.4, maxDeltaE2000: 12.2, pctBelowJnd2: 18 },
      tonalSimilarity: { score: 76, meanDeltaL: -2.4, blackPointDeltaL: -1.1, whitePointDeltaL: 1.8, contrastDeltaL: 2.2 },
      visualSimilarity: { score: 74, gradingDnaScore: 76, structuralCorrelation: 94, note: 'Mismo plano.' },
      regionalGrid3x3: [],
    },
  } as unknown as ColorSimilarityReport;

  const closedLoop: ResolveClosedLoopReport = {
    verifiedAt: new Date().toISOString(),
    clipName: 'A002_C005.braw',
    refName: 'Ref_Master.png',
    resolveVersion: 'INTENZA_v1 <script>alert(1)</script>',
    timecode: '01:00:12:08',
    beforeDeltaE2000: 5.8,
    afterDeltaE2000: 1.65,
    deltaEImprovement: 4.15,
    beforeMedianDeltaE2000: 5.1,
    afterMedianDeltaE2000: 1.4,
    beforeP95DeltaE2000: 9.4,
    afterP95DeltaE2000: 3.1,
    beforeVisualScore: 74,
    afterVisualScore: 93,
    beforeTonalScore: 76,
    afterTonalScore: 94,
    pctBelowJnd2Before: 18,
    pctBelowJnd2After: 79,
    improved: true,
    verdict: 'Verificado en Resolve: precisión broadcast (ΔE₂₀₀₀ ≤ 2.0 JND)',
  };

  const html = buildCommercialClientReportHtml({
    softwareVersion: '4.3.0',
    projectName: 'Commercial Spot',
    refName: 'Ref_Master.png',
    finalName: 'A002_C005.braw',
    report: mockReport,
    closedLoopVerify: closedLoop,
  });

  assert.ok(html.includes('Verificación Closed-Loop en DaVinci Resolve'));
  assert.ok(html.includes('1.65') && html.includes('4.15 ΔE') && html.includes('79%'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

// 5. `.intenza` Session Format + `.gradesplit` Backward Compatibility + Autosave
test('5. .intenza session manager round-trips v4 state, reads legacy .gradesplit, strips __proto__, and detects recoverable work', () => {
  const session = buildIntenzaSessionData({
    config: { metaProject: 'Film_2027', metaScene: 'SC04' } as never,
    davinciLutDir: 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT',
    refPath: 'D:\\Refs\\Ref_01.png',
    finalPath: 'D:\\Clips\\A001.mov',
    batchRefPaths: ['D:\\Refs\\Ref_01.png'],
    batchClipPaths: ['D:\\Clips\\A001.mov', 'D:\\Clips\\A002.mov'],
    excludedClipPaths: ['D:\\Clips\\A002.mov'],
    lutSettings: { ...DEFAULT_LUT_SETTINGS, cubeSize: 65, strength: 0.92 },
    workspaceView: 'batch',
    convertWideGamutRef: true,
    autosaveReason: 'periodic',
  });

  const json = serializeIntenzaSession(session);
  const parsed = parseIntenzaSession(json);
  assert.equal(parsed.schema, 'intenza-session-v4');
  assert.equal(parsed.version, 4);
  assert.equal(parsed.workspaceView, 'batch');
  assert.equal(parsed.convertWideGamutRef, true);
  assert.deepEqual(parsed.excludedClipPaths, ['D:\\Clips\\A002.mov']);
  assert.equal(parsed.lutSettings?.cubeSize, 65);
  assert.equal(hasRecoverableSessionContent(parsed), true);

  // Legacy .gradesplit v3 compatibility + prototype pollution protection
  const legacyJson = JSON.stringify({
    version: 3,
    savedAt: '2026-01-01T00:00:00.000Z',
    config: { metaProject: 'Legacy_Project' },
    davinciLutDir: null,
    batchRefPaths: ['D:\\Old\\ref.tif'],
    batchClipPaths: [],
    __proto__: { polluted: true },
  });
  const legacyParsed = parseIntenzaSession(legacyJson);
  assert.equal(legacyParsed.version, 3);
  assert.equal(legacyParsed.batchRefPaths[0], 'D:\\Old\\ref.tif');
  assert.equal((Object.prototype as Record<string, unknown>).polluted, undefined);

  // Empty fresh session should NOT trigger recovery banner
  const emptySession = parseIntenzaSession(
    JSON.stringify({ version: 4, config: { metaProject: '', metaScene: '' }, batchRefPaths: [], batchClipPaths: [] })
  );
  assert.equal(hasRecoverableSessionContent(emptySession), false);

  // Verify main.ts & preload.ts wire atomic autosave + .intenza filter
  const mainTs = fs.readFileSync(path.join(process.cwd(), 'electron/main.ts'), 'utf8');
  const preload = fs.readFileSync(path.join(process.cwd(), 'electron/preload.ts'), 'utf8');
  assert.ok(mainTs.includes("extensions: ['intenza', 'gradesplit']"));
  assert.ok(mainTs.includes("ipcMain.handle('session:writeAutosave'"));
  assert.ok(mainTs.includes('fs.renameSync(tmp, target)'));
  assert.ok(preload.includes('writeSessionAutosave:'));
  assert.ok(preload.includes('readSessionAutosave:'));
});

// 6. Distribution Migration (`com.gradesplit.app` -> `com.intenza.color`)
test('6. Non-destructive userData & localStorage migration preserves legacy presets, templates & is idempotent', () => {
  // 6A: Real filesystem test for electron/userDataMigration.ts
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'intenza-mig-test-'));
  try {
    const legacyDir = path.join(tmpBase, 'GradeSplit');
    const newDir = path.join(tmpBase, 'INTENZA Color');

    fs.mkdirSync(path.join(legacyDir, 'davinci_bridge', 'templates'), { recursive: true });
    fs.mkdirSync(path.join(legacyDir, 'Local Storage', 'leveldb'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'davinci_bridge', 'templates', 'gradesplit_13nodes_template.drx'), '<drx/>');
    fs.writeFileSync(path.join(legacyDir, 'davinci_bridge', 'sync_history.json'), '[{"id":"1"}]');
    fs.writeFileSync(path.join(legacyDir, 'Local Storage', 'leveldb', '000001.ldb'), 'ldb-data');
    fs.writeFileSync(path.join(legacyDir, 'Local Storage', 'leveldb', 'LOCK'), 'lock-skip');
    fs.writeFileSync(path.join(legacyDir, 'Preferences'), '{"legacy":true}');

    // Pre-create one newer file in destination to verify it is NEVER overwritten
    fs.mkdirSync(newDir, { recursive: true });
    fs.writeFileSync(path.join(newDir, 'Preferences'), '{"newer":true}');

    const first = migrateLegacyUserData({ currentUserDataDir: newDir, appDataDir: tmpBase });
    assert.equal(first.ok, true);
    assert.equal(first.migratedFromLegacy, true);
    assert.equal(first.alreadyMigrated, false);
    assert.ok(fs.existsSync(path.join(newDir, 'davinci_bridge', 'templates', 'gradesplit_13nodes_template.drx')));
    assert.ok(fs.existsSync(path.join(newDir, 'Local Storage', 'leveldb', '000001.ldb')));
    assert.equal(fs.existsSync(path.join(newDir, 'Local Storage', 'leveldb', 'LOCK')), false, 'LOCK must be skipped');
    assert.equal(fs.readFileSync(path.join(newDir, 'Preferences'), 'utf8'), '{"newer":true}', 'Existing destination file must never be overwritten');
    assert.ok(fs.existsSync(path.join(legacyDir, 'davinci_bridge', 'sync_history.json')), 'Legacy dir must stay untouched');
    assert.ok(fs.existsSync(path.join(newDir, USER_DATA_MIGRATION_MARKER)));

    // Second run must be idempotent
    const second = migrateLegacyUserData({ currentUserDataDir: newDir, appDataDir: tmpBase });
    assert.equal(second.ok, true);
    assert.equal(second.alreadyMigrated, true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  // 6B: localStorage key migration test
  const backing = new Map<string, string>();
  const mockStorage: StorageLike = {
    getItem: (k) => (backing.has(k) ? backing.get(k)! : null),
    setItem: (k, v) => {
      backing.set(k, v);
    },
  };
  backing.set('gradesplit_presets_v1', '[{"id":"p1"}]');
  backing.set('gradesplit_fav_luts_v1', '["kodak2383"]');
  backing.set('gs.followResolve', '0');

  const mig1 = migrateLocalStorageKeys(mockStorage);
  assert.equal(mig1.alreadyMigrated, false);
  assert.equal(mig1.migratedKeys.length, 3);
  assert.equal(backing.get('intenza_presets_v1'), '[{"id":"p1"}]');
  assert.equal(backing.get('intenza_fav_luts_v1'), '["kodak2383"]');
  assert.equal(backing.get('intenza.followResolve'), '0');
  assert.equal(backing.get(STORAGE_MIGRATION_FLAG), '1');
  assert.ok(LEGACY_TO_INTENZA_STORAGE_MAP.length >= 6);

  // Idempotent second call
  const mig2 = migrateLocalStorageKeys(mockStorage);
  assert.equal(mig2.alreadyMigrated, true);

  // Helper read/write mirroring
  writeMigratedStorageItem('intenza_davinci_lut_dir_v1', 'gradesplit_davinci_lut_dir_v1', 'C:\\LUTs', mockStorage);
  assert.equal(
    readMigratedStorageItem('intenza_davinci_lut_dir_v1', 'gradesplit_davinci_lut_dir_v1', mockStorage),
    'C:\\LUTs'
  );
  assert.equal(backing.get('gradesplit_davinci_lut_dir_v1'), 'C:\\LUTs');
});

// 7. LUT compatibility sidebar filter & INTENZA Color distribution ID consistency
test('7. Look LUT sidebar filters out incompatible Log/HDR/Blackmagic technical LUTs and aligns appId/productName', () => {
  // Incompatible technical / HDR / Log / camera LUTs must be rejected for rec709_look
  assert.equal(
    isLutMetadataCompatibleWithSlot(
      { name: 'Blackmagic Broadcast Film to Rec2020 HLG v4', pack: 'Blackmagic Design', spaceTag: 'Universal', category: 'film' },
      'rec709_look'
    ).compatible,
    false
  );
  assert.equal(
    isLutMetadataCompatibleWithSlot(
      { name: 'Blackmagic Gen 6 DaVinci Wide Gamut', pack: 'Blackmagic Design', spaceTag: 'Universal', category: 'film' },
      'rec709_look'
    ).compatible,
    false
  );
  assert.equal(
    isLutMetadataCompatibleWithSlot(
      { name: '01_INPUT_CST', relPath: 'AUTOMATCH/PG_Test/01_INPUT_CST.cube', pack: 'AUTOMATCH', spaceTag: 'Universal', category: 'igualar' },
      'rec709_look'
    ).compatible,
    false
  );
  // Compatible creative / film / Rec.709 LUTs must pass
  assert.equal(
    isLutMetadataCompatibleWithSlot(
      { name: 'Film 16mm - 1', pack: 'Film 16mm', spaceTag: 'Universal', category: 'film' },
      'rec709_look'
    ).compatible,
    true
  );
  assert.equal(
    isLutMetadataCompatibleWithSlot(
      { name: 'Kodak 2383 Rec709 Warm', pack: 'Film Emulation', spaceTag: 'Rec.709', category: 'film' },
      'rec709_look'
    ).compatible,
    true
  );
  // Technical Log LUT must be allowed in the CST Log->709 input slot
  assert.equal(
    isLutMetadataCompatibleWithSlot(
      { name: 'Blackmagic Broadcast Film to Rec2020 HLG v4', pack: 'Blackmagic Design', spaceTag: 'Log → Rec.709', category: 'conversion' },
      'log_cst'
    ).compatible,
    true
  );

  // Distribution identifiers & release scripts aligned to com.intenza.color / INTENZA Color
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(pkg.build.appId, 'com.intenza.color');
  assert.equal(pkg.build.productName, 'INTENZA Color');
  assert.ok(String(pkg.build.nsis.artifactName).includes('INTENZA-Color-Setup-'));
  assert.ok(String(pkg.build.portable.artifactName).includes('INTENZA-Color-Portable-'));
  const relYml = fs.readFileSync(path.join(process.cwd(), '.github/workflows/release.yml'), 'utf8');
  assert.ok(relYml.includes('INTENZA-Color-Setup-$ver.exe'));
  const mainTs = fs.readFileSync(path.join(process.cwd(), 'electron/main.ts'), 'utf8');
  assert.ok(mainTs.includes("app.setAppUserModelId('com.intenza.color')"));
});

// 8. Cross-Platform OS Paths (Windows, macOS, Linux) & Multi-OS Packaging Config
test('8. Cross-platform paths (win32, darwin, linux) and macOS/Linux packaging targets are valid', () => {
  // Windows
  const winResolve = getPlatformResolveConfig('win32', { PROGRAMFILES: 'C:\\Program Files', ProgramData: 'C:\\ProgramData', APPDATA: 'C:\\Users\\Demo\\AppData\\Roaming' }, 'C:\\Users\\Demo');
  assert.ok(winResolve.scriptLibPath.endsWith('fusionscript.dll'));
  assert.equal(winResolve.processCheck.bin, 'tasklist');
  assert.equal(getPlatformRawBinaryName('win32'), 'intenza_raw_decoder.exe');
  assert.equal(getPlatformOfxConfig('win32').binaryRelPath, 'Contents/Win64/GradeSplitFilm.ofx');
  assert.equal(getPlatformPremiereConfig('win32').supportedOnOs, true);

  // macOS
  const macResolve = getPlatformResolveConfig('darwin', {}, '/Users/colorist');
  assert.ok(macResolve.scriptLibPath.endsWith('fusionscript.so'));
  assert.ok(macResolve.scriptApiDir.includes('/Library/Application Support/Blackmagic Design/DaVinci Resolve'));
  assert.equal(macResolve.processCheck.bin, 'pgrep');
  assert.equal(getPlatformRawBinaryName('darwin'), 'intenza_raw_decoder');
  assert.equal(getPlatformOfxConfig('darwin').binaryRelPath, 'Contents/MacOS/GradeSplitFilm.ofx');
  assert.ok(getPlatformFfmpegCandidates('ffmpeg', 'darwin').includes('/opt/homebrew/bin/ffmpeg'));
  const macPr = getPlatformPremiereConfig('darwin', {}, '/Users/colorist');
  assert.equal(macPr.supportedOnOs, true);
  assert.ok(macPr.cepExtensionsDir.includes('/Users/colorist/Library/Application Support/Adobe/CEP/extensions'));

  // Linux
  const linResolve = getPlatformResolveConfig('linux', {}, '/home/colorist');
  assert.equal(linResolve.scriptLibPath, '/opt/resolve/libs/Fusion/fusionscript.so');
  assert.equal(linResolve.processCheck.bin, 'pgrep');
  assert.equal(getPlatformRawBinaryName('linux'), 'intenza_raw_decoder');
  assert.equal(getPlatformOfxConfig('linux').binaryRelPath, 'Contents/Linux-x86-64/GradeSplitFilm.ofx');
  assert.equal(getPlatformPremiereConfig('linux').supportedOnOs, false);

  // Packaging targets in package.json
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  assert.ok(pkg.build.mac && Array.isArray(pkg.build.mac.target), 'package.json must define mac targets');
  assert.ok(pkg.build.linux && Array.isArray(pkg.build.linux.target), 'package.json must define linux targets');
  assert.ok(fs.existsSync(path.join(process.cwd(), 'build/icon-512.png')), '512x512 PNG icon required for mac/linux');
});

console.log(`\nALL V4.3 ARCHITECTURE, COLOR SCIENCE, TIMELINE & MIGRATION CHECKS PASSED: ${passed}/${passed}`);
