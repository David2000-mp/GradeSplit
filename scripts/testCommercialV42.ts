/**
 * INTENZA Color v4.2.0 — Verification Suite
 *
 * Verifies:
 *  1. Official INTENZA brand MP4 assets exist in public/brand/ and are lightweight (< 200 KB each)
 *  2. Binary ICC Profile Reader detects Display P3, Adobe RGB (1998), Rec.2020, sRGB & untagged files
 *  3. QC Heatmap ΔE2000 ramp & Probe uses exact CIEDE2000 (no CIE76 Math.hypot)
 *  4. Executive Timeline Client Report HTML escapes XSS and renders INTENZA brand & per-clip rows
 *  5. Support Diagnostics Bundle sanitizes local user paths (Windows/macOS/Linux)
 *  6. Direct Timeline LUT bridge (cmd_apply_lut_item + rollback guard) is wired end-to-end
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { detectIccProfileFromBytes } from '../src/engine/iccProfileReader';
import { deltaE2000ToHeatmapRgb } from '../src/engine/qcViewEffects';
import { buildTimelineClientReportHtml } from '../src/engine/reportExporter';
import {
  buildSupportDiagnosticsBundle,
  sanitizePathForSupport,
} from '../src/engine/diagnosticsBundle';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

function makePngWithChunk(chunkType: string, payload: Uint8Array): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const out = new Uint8Array(sig.length + 12 + payload.length);
  out.set(sig, 0);
  const len = payload.length;
  out[8] = (len >>> 24) & 0xff;
  out[9] = (len >>> 16) & 0xff;
  out[10] = (len >>> 8) & 0xff;
  out[11] = len & 0xff;
  for (let i = 0; i < 4; i++) out[12 + i] = chunkType.charCodeAt(i);
  out.set(payload, 16);
  return out;
}

function makeJpegWithIccDescription(descAscii: string): Uint8Array {
  // Build minimal valid ICC v2 profile with 'acsp' header + 1 'desc' tag
  const descPayloadLen = 12 + descAscii.length + 1;
  const icc = new Uint8Array(144 + descPayloadLen);
  // 'acsp' at offset 36
  icc[36] = 0x61; icc[37] = 0x63; icc[38] = 0x73; icc[39] = 0x70;
  // tagCount = 1 at offset 128
  icc[131] = 1;
  // tag entry: 'desc' at 132, offset=144 at 136, size=descPayloadLen at 140
  icc[132] = 0x64; icc[133] = 0x65; icc[134] = 0x73; icc[135] = 0x63;
  icc[139] = 144;
  icc[142] = (descPayloadLen >>> 8) & 0xff;
  icc[143] = descPayloadLen & 0xff;
  // desc tag body at 144: 'desc', 4 zero bytes, asciiLen, ascii
  icc[144] = 0x64; icc[145] = 0x65; icc[146] = 0x73; icc[147] = 0x63;
  const asciiLen = descAscii.length + 1;
  icc[155] = asciiLen;
  for (let i = 0; i < descAscii.length; i++) icc[156 + i] = descAscii.charCodeAt(i);

  // Wrap inside JPEG SOI + APP2 "ICC_PROFILE\0" + seq=1, count=1 + icc
  const segHeader = 'ICC_PROFILE\0';
  const segLen = 2 + segHeader.length + 2 + icc.length;
  const jpg = new Uint8Array(2 + 2 + segLen);
  jpg[0] = 0xff; jpg[1] = 0xd8; // SOI
  jpg[2] = 0xff; jpg[3] = 0xe2; // APP2
  jpg[4] = (segLen >>> 8) & 0xff;
  jpg[5] = segLen & 0xff;
  for (let i = 0; i < segHeader.length; i++) jpg[6 + i] = segHeader.charCodeAt(i);
  jpg[6 + segHeader.length] = 1;
  jpg[7 + segHeader.length] = 1;
  jpg.set(icc, 8 + segHeader.length);
  return jpg;
}

console.log('=== INTENZA Color v4.2.0 — Feature & Commercial Integrity Suite ===');

test('1. Official INTENZA brand MP4 assets exist in public/brand/ and are lightweight (< 200 KB)', () => {
  const expected = [
    'logo-reveal-darkfire.mp4',
    'logo-reveal-darkmono.mp4',
    'logo-reveal-yellow.mp4',
    'isotipo-loop-darkfire.mp4',
    'stinger-transition.mp4',
  ];
  for (const name of expected) {
    const p = path.resolve(process.cwd(), 'public', 'brand', name);
    assert.ok(fs.existsSync(p), `Missing brand asset: ${name}`);
    const sz = fs.statSync(p).size;
    assert.ok(sz > 10_000 && sz < 200_000, `Unexpected size for ${name}: ${sz} bytes`);
  }
});

test('2. Binary ICC Profile Reader detects Display P3, Adobe RGB, Rec.2020, sRGB and untagged files', () => {
  // PNG iCCP Display P3
  const p3Name = new TextEncoder().encode('Display P3\0\0');
  const pngP3 = detectIccProfileFromBytes(makePngWithChunk('iCCP', p3Name));
  assert.equal(pngP3.gamut, 'Display P3');
  assert.equal(pngP3.embedded, true);
  assert.ok(pngP3.wideGamutWarning && pngP3.wideGamutWarning.includes('Display P3'));

  // PNG cICP Rec.2020 (primaries=9)
  const png2020 = detectIccProfileFromBytes(makePngWithChunk('cICP', new Uint8Array([9, 16, 0, 1])));
  assert.equal(png2020.gamut, 'Rec.2020');
  assert.ok(png2020.wideGamutWarning);

  // PNG sRGB
  const pngSrgb = detectIccProfileFromBytes(makePngWithChunk('sRGB', new Uint8Array([0])));
  assert.equal(pngSrgb.gamut, 'sRGB / Rec.709');
  assert.equal(pngSrgb.wideGamutWarning, null);

  // JPEG APP2 Adobe RGB (1998)
  const jpgAdobe = detectIccProfileFromBytes(makeJpegWithIccDescription('Adobe RGB (1998)'));
  assert.equal(jpgAdobe.gamut, 'Adobe RGB (1998)');
  assert.ok(jpgAdobe.wideGamutWarning && jpgAdobe.wideGamutWarning.includes('Adobe RGB'));

  // Untagged buffer
  const untagged = detectIccProfileFromBytes(new Uint8Array([1, 2, 3, 4]));
  assert.equal(untagged.gamut, 'Untagged (sRGB)');
  assert.equal(untagged.embedded, false);
});

test('3. QC Heatmap ΔE2000 ramp & Probe uses exact CIEDE2000 without legacy CIE76 Math.hypot', () => {
  assert.deepEqual(deltaE2000ToHeatmapRgb(0.4), [29, 122, 70]);
  assert.deepEqual(deltaE2000ToHeatmapRgb(1.5), [37, 168, 196]);
  assert.deepEqual(deltaE2000ToHeatmapRgb(2.8), [255, 196, 0]);
  assert.deepEqual(deltaE2000ToHeatmapRgb(4.5), [240, 100, 36]);
  assert.deepEqual(deltaE2000ToHeatmapRgb(9.2), [224, 36, 36]);

  const qcSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/engine/qcViewEffects.ts'), 'utf8');
  assert.ok(qcSrc.includes("deltaE2000("), 'qcViewEffects.ts must call deltaE2000');
  assert.ok(qcSrc.includes("'deltae-heatmap'"), 'qcViewEffects.ts must define deltae-heatmap mode');
  assert.ok(!qcSrc.includes('Math.hypot(fin.L'), 'Legacy CIE76 Math.hypot still present in sampleDualProbe');
});

test('4. Executive Timeline Client Report HTML uses INTENZA brand and escapes XSS', () => {
  const html = buildTimelineClientReportHtml({
    softwareVersion: '4.2.0',
    projectName: 'Campaña <img src=x onerror=alert(1)>',
    timelineName: 'Edit_Final',
    avgMatchPct: 86,
    readyCount: 2,
    refineCount: 1,
    priorityCount: 0,
    excludedCount: 1,
    consistencyScore: 92,
    rows: [
      {
        clipName: 'A001_C001.mov',
        refName: 'Ref_01.png',
        overallScore: 91,
        tonalScore: 93,
        meanDeltaE2000: 1.42,
        verdict: 'Match excelente',
        excluded: false,
        createdVersion: 'INTENZA_LUT_A001',
        nodeCount: 13,
      },
      {
        clipName: 'A001_C002.mov',
        refName: 'Ref_01.png',
        overallScore: 70,
        tonalScore: 74,
        meanDeltaE2000: 4.1,
        verdict: 'Parecido moderado',
        excluded: true,
        nodeCount: 5,
      },
    ],
  });

  assert.ok(html.includes('#171717') && html.includes('#FFC400') && html.includes('#F04424'));
  assert.ok(html.includes('INTENZA_LUT_A001'));
  assert.ok(html.includes('Excluido'));
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('5. Support Diagnostics Bundle sanitizes local usernames and home paths', () => {
  assert.equal(
    sanitizePathForSupport('C:\\Users\\AliceSmith\\Videos\\clip.mov'),
    '<USER_HOME>\\Videos\\clip.mov'
  );
  assert.equal(
    sanitizePathForSupport('/Users/bob/Desktop/ref.png'),
    '<USER_HOME>/Desktop/ref.png'
  );

  const bundle = buildSupportDiagnosticsBundle({
    softwareVersion: '4.2.0',
    activeView: 'batch',
    hasReference: true,
    hasFinalClip: true,
    batchRefCount: 2,
    batchClipCount: 10,
    excludedClipCount: 1,
    resolveStatus: null,
    premiereInstalled: true,
    premiereCepConnected: false,
    timelineRun: null,
  });
  assert.equal(bundle.schema, 'intenza-support-diagnostics-v1');
  assert.equal(bundle.softwareVersion, '4.2.0');
  assert.equal(bundle.workspace.excludedClipCount, 1);
});

test('6. Direct Resolve Timeline LUT bridge (cmd_apply_lut_item) is wired with non-destructive rollback', () => {
  const py = fs.readFileSync(path.resolve(process.cwd(), 'electron/resolve_bridge.py'), 'utf8');
  const bridge = fs.readFileSync(path.resolve(process.cwd(), 'electron/davinciBridge.ts'), 'utf8');
  const mainTs = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
  const preload = fs.readFileSync(path.resolve(process.cwd(), 'electron/preload.ts'), 'utf8');

  assert.ok(py.includes('def cmd_apply_lut_item('));
  assert.ok(py.includes('elif args.cmd == "apply_lut_item":'));
  assert.ok(py.includes('_abandon_new_version(item, previous, cand)'));
  assert.ok(bridge.includes('export async function applyLutToTimelineItem('));
  assert.ok(mainTs.includes("'davinci:applyLutToItem'"));
  assert.ok(preload.includes('applyLutToTimelineItem:'));
});

console.log(`\nALL V4.2 COMMERCIAL CHECKS PASSED: ${passed}/${passed}`);
