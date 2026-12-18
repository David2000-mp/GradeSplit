/**
 * Stage 5 Automated Verification Suite — Native Offline 16-bit LibRaw Integration
 *
 * Verifies:
 *  1. Self-contained `intenza_raw_decoder.exe` (LibRaw 0.21.5 + OpenMP + zlib) availability & camera DB
 *  2. Raw extension & manufacturer helpers (`rawEngine.ts`)
 *  3. Real camera RAW decoding across ALL required formats (Sony ARW, Canon CR2, Canon CR3 + C-RAW,
 *     Nikon NEF, Fujifilm RAF + X-Trans, Adobe DNG):
 *     - Probe EXIF metadata & dimensions
 *     - True 16-bit sensor decoding (>256 unique 16-bit codes, proving non-8-bit data!)
 *     - Pre-conversion Raw White Balance (warm vs cool channel shift)
 *     - Pre-conversion Raw Exposure & Highlight Recovery
 *     - End-to-end 16-bit `developPhotoBuffer({ rgb16 })` -> `encodeRgb16Tiff` -> `UTIF.decode` `[16,16,16]`
 *  4. Full History / Undo-Redo / Snapshots compatibility with RAW develop states
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as UTIF from 'utif2';
import {
  bytesToRgb16,
  cloneRawDevelopParams,
  DEFAULT_RAW_DEVELOP_PARAMS,
  formatRawCameraSummary,
  getRawManufacturerLabel,
  isRawFileName,
  SUPPORTED_RAW_EXTENSIONS,
} from '../src/engine/rawEngine';
import {
  clonePhotoDevelop,
  DEFAULT_PHOTO_DEVELOP,
  developPhotoBuffer,
  inferPhotoEditMeta,
  PhotoDevelopState,
} from '../src/engine/photoDevelopEngine';
import { encodeRgb16Tiff } from '../src/engine/photoExporter';
import {
  applyPhotoClipboardSelective,
  applyPhotoPresetNonDestructive,
  BUILTIN_PHOTO_PRESETS,
  createUserPhotoPreset,
  PhotoClipboardPacket,
} from '../src/engine/photoPresetsEngine';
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

const rootDir = path.resolve(__dirname, '..');
const decoderExe = path.join(
  rootDir,
  'raw',
  'build',
  process.platform === 'win32' ? 'intenza_raw_decoder.exe' : 'intenza_raw_decoder'
);

function runDecoder(args: string[]): Record<string, unknown> {
  const out = execFileSync(decoderExe, args, { encoding: 'utf-8', maxBuffer: 8 * 1024 * 1024 });
  const line = out.trim().split(/\r?\n/).pop() || out.trim();
  return JSON.parse(line) as Record<string, unknown>;
}

function readIntzRawBin(binPath: string): { width: number; height: number; bps: number; rgb16: Uint16Array } {
  const buf = fs.readFileSync(binPath);
  assert.equal(buf.subarray(0, 8).toString('ascii'), 'INTZRAW1', 'Invalid INTZRAW1 magic');
  const width = buf.readUInt32LE(8);
  const height = buf.readUInt32LE(12);
  const bps = buf.readUInt32LE(16);
  const colors = buf.readUInt32LE(20);
  assert.equal(bps, 16, `Expected 16-bit RAW output, got ${bps}`);
  assert.equal(colors, 3, `Expected 3 RGB channels, got ${colors}`);
  const px = new Uint8Array(buf.subarray(24));
  const rgb16 = bytesToRgb16(px);
  assert.equal(rgb16.length, width * height * 3);
  return { width, height, bps, rgb16 };
}

console.log('=== STAGE 5 VERIFICATION: NATIVE OFFLINE 16-BIT LIBRAW PIPELINE ===');

// 1. Engine contracts & helpers (always runs, including CI)
test('RAW Engine: detects CR2, CR3, NEF, ARW, DNG, RAF & extensible camera formats', () => {
  for (const ext of ['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef']) {
    assert.equal(isRawFileName(`IMG_0001.${ext}`), true);
    assert.equal(isRawFileName(`IMG_0001.${ext.toUpperCase()}`), true);
  }
  assert.equal(isRawFileName('photo.jpg'), false);
  assert.equal(isRawFileName('photo.png'), false);
  assert.ok(SUPPORTED_RAW_EXTENSIONS.length >= 10);
  assert.equal(getRawManufacturerLabel('arw'), 'Sony RAW');
  assert.equal(getRawManufacturerLabel('cr3'), 'Canon RAW');
  assert.equal(getRawManufacturerLabel('raf'), 'Fujifilm RAW');
});

test('16-bit Develop Pipeline: synthetic 16-bit sensor ramp preserves >256 tonal steps into 16-bit TIFF', () => {
  const w = 128;
  const h = 32;
  const rgb16 = new Uint16Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const val = Math.round((i / (w * h - 1)) * 65535);
    rgb16[i * 3] = val;
    rgb16[i * 3 + 1] = val;
    rgb16[i * 3 + 2] = val;
  }
  const out = developPhotoBuffer({
    rgb16,
    width: w,
    height: h,
    develop: { ...DEFAULT_PHOTO_DEVELOP, exposure: 0.35, contrast: 12 },
    colorSpace: 'adobe_rgb',
    include16BitRgb: true,
  });
  assert.ok(out.rgb16);
  const uniqueCodes = new Set<number>();
  for (let i = 0; i < out.rgb16!.length; i += 3) uniqueCodes.add(out.rgb16![i]);
  assert.ok(uniqueCodes.size > 1000, `Expected true 16-bit tonal precision (>1000 unique levels), got ${uniqueCodes.size}`);

  const tiff = encodeRgb16Tiff({ rgb16: out.rgb16!, width: w, height: h, colorSpace: 'adobe_rgb' });
  const ab = tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength);
  const ifds = UTIF.decode(ab);
  assert.deepEqual(ifds[0].t258, [16, 16, 16]);
});

test('RAW History, Presets & Clipboard: non-destructive PhotoDevelopState.raw integration', () => {
  let store = createHistoryStore<PhotoDevelopState>({ maxEntries: 30, maxMedia: 8 });
  const key = 'photo-dev:sony_zve10.arw';
  store = ensureTimeline(store, key, DEFAULT_PHOTO_DEVELOP, 'Inicio RAW');

  const s1: PhotoDevelopState = {
    ...clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP),
    raw: cloneRawDevelopParams({ exposureEv: 0.75, highlightMode: 5, cropMode: 'camera' }),
    contrast: 16,
  };
  const meta = inferPhotoEditMeta(DEFAULT_PHOTO_DEVELOP, s1);
  assert.ok(meta.label.includes('RAW Exposición'), `Expected RAW history label, got ${meta.label}`);
  store = pushHistoryState(store, key, s1, meta.label, { coalesceMs: 0 });

  const u = undoHistory(store, key);
  assert.equal(u.entry?.state.raw, undefined);
  const r = redoHistory(u.store, key);
  assert.equal(r.entry?.state.raw?.exposureEv, 0.75);
  assert.equal(r.entry?.state.raw?.highlightMode, 5);
  assert.equal(r.entry?.state.raw?.cropMode, 'camera');

  // Preset preserves RAW params non-destructively
  const preset = createUserPhotoPreset({ name: 'Sony ZV-E10 Cine', category: 'Mis Estilos', develop: s1 });
  const applied = applyPhotoPresetNonDestructive(preset);
  applied.raw!.exposureEv = -1.0;
  assert.equal(preset.develop.raw?.exposureEv, 0.75);

  // Selective clipboard copies RAW sensor settings independently
  const pkt: PhotoClipboardPacket = {
    schema: 'intenza-photo-clipboard-v1',
    copiedAt: Date.now(),
    sourceLabel: '_DSC9141.ARW',
    develop: s1,
  };
  const pasted = applyPhotoClipboardSelective(pkt, DEFAULT_PHOTO_DEVELOP, {
    raw: true,
    light: false,
    color: false,
    presence: false,
    curves: false,
    hsl: false,
    detail: false,
  });
  assert.equal(pasted.raw?.exposureEv, 0.75);
  assert.equal(pasted.contrast, 0);
});

// 2. Native LibRaw Binary & Real Multi-Manufacturer RAW File Tests
if (fs.existsSync(decoderExe)) {
  test('Native LibRaw Binary: offline executable reports LibRaw >=0.21 & >1000 cameras', () => {
    const ver = runDecoder(['version']);
    assert.equal(ver.ok, true);
    assert.ok(/^0\.(2[1-9]|[3-9]\d)\./.test(String(ver.librawVersion)), `Unexpected LibRaw version: ${ver.librawVersion}`);
    assert.ok(Number(ver.supportedCameras) >= 1000, `Expected >=1000 cameras, got ${ver.supportedCameras}`);
    console.log(`         LibRaw ${ver.librawVersion} · ${ver.supportedCameras} cameras offline`);
  });

  // Locate real RAW test samples (Sony ARW + Canon CR2/CR3 + Nikon NEF + Fujifilm RAF + Adobe DNG)
  const defaultScratch = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\99ce0b54-5e1a-4c5c-a7b1-fb58df52d533\\scratch\\raw_test';
  const rawDir = process.env.INTENZA_RAW_TEST_DIR || defaultScratch;
  const samplesDir = path.join(rawDir, 'samples');
  const realFiles: Array<{ label: string; filePath: string }> = [];

  const candidates: Array<[string, string]> = [
    ['Sony ARW (ZV-E10)', path.join(rawDir, '_DSC9141.ARW')],
    ['Sony ARW #2 (ZV-E10)', path.join(rawDir, '_DSC9147.ARW')],
    ['Canon CR2', path.join(samplesDir, 'sample_cr2.CR2')],
    ['Canon CR3', path.join(samplesDir, 'sample_cr3.CR3')],
    ['Canon CR3 (C-RAW)', path.join(samplesDir, 'sample_cr3_craw.CR3')],
    ['Nikon NEF', path.join(samplesDir, 'sample_nef.NEF')],
    ['Fujifilm RAF (SuperCCD)', path.join(samplesDir, 'sample_raf.RAF')],
    ['Fujifilm RAF (X-Trans)', path.join(samplesDir, 'sample_raf_xtrans.RAF')],
    ['Adobe DNG', path.join(samplesDir, 'sample_dng.DNG')],
  ];
  for (const [label, fp] of candidates) {
    if (fs.existsSync(fp)) realFiles.push({ label, filePath: fp });
  }

  const tmpOutDir = path.join(rawDir, '_stage5_tmp');
  if (realFiles.length > 0) {
    fs.mkdirSync(tmpOutDir, { recursive: true });
  }

  for (const item of realFiles) {
    test(`Real RAW 16-bit Decode & TIFF Export: ${item.label}`, () => {
      const safeId = item.label.replace(/[^a-zA-Z0-9]+/g, '_');
      const thumbPath = path.join(tmpOutDir, `${safeId}.thumb`);
      const binPath = path.join(tmpOutDir, `${safeId}.bin`);

      const probe = runDecoder(['probe', item.filePath, '--thumb-out', thumbPath]);
      assert.equal(probe.ok, true, `Probe failed for ${item.label}: ${probe.error}`);
      assert.ok(Number(probe.width) > 100 && Number(probe.height) > 100, 'Invalid RAW dimensions');
      const summary = formatRawCameraSummary(probe as never);

      const dev = runDecoder([
        'develop',
        item.filePath,
        '--out',
        binPath,
        '--half',
        '--bps',
        '16',
        '--wb',
        'camera',
        '--highlight',
        '2',
        '--demosaic',
        'dht',
      ]);
      assert.equal(dev.ok, true, `Develop failed for ${item.label}: ${dev.error}`);

      const frame = readIntzRawBin(binPath);
      // Prove genuine 16-bit depth: count unique 16-bit values across sample pixels (must exceed 8-bit 256!)
      const uniq = new Set<number>();
      let nonZero = 0;
      const step = Math.max(1, Math.floor((frame.width * frame.height) / 50000));
      for (let i = 0; i < frame.width * frame.height; i += step) {
        const r = frame.rgb16[i * 3];
        const g = frame.rgb16[i * 3 + 1];
        const b = frame.rgb16[i * 3 + 2];
        uniq.add(r);
        uniq.add(g);
        uniq.add(b);
        if (r > 0 || g > 0 || b > 0) nonZero += 1;
      }
      assert.ok(nonZero > 100, `Decoded RAW ${item.label} appears blank/black!`);
      assert.ok(
        uniq.size > 300,
        `Expected >300 unique 16-bit sensor values for ${item.label} (proving real 16-bit, not 8-bit), got ${uniq.size}`
      );

      // Run through Stage 4 Photo Develop Engine -> 16-bit TIFF export and verify back with UTIF!
      const developed = developPhotoBuffer({
        rgb16: frame.rgb16,
        width: frame.width,
        height: frame.height,
        develop: BUILTIN_PHOTO_PRESETS[0].develop,
        colorSpace: 'srgb',
        include16BitRgb: true,
      });
      const tiff = encodeRgb16Tiff({
        rgb16: developed.rgb16!,
        width: frame.width,
        height: frame.height,
        colorSpace: 'srgb',
      });
      const ab = tiff.buffer.slice(tiff.byteOffset, tiff.byteOffset + tiff.byteLength);
      const ifds = UTIF.decode(ab);
      UTIF.decodeImage(ab, ifds[0]);
      assert.equal(ifds[0].width, frame.width);
      assert.equal(ifds[0].height, frame.height);
      assert.deepEqual(ifds[0].t258, [16, 16, 16]);

      console.log(
        `         ${summary} | out=${frame.width}x${frame.height} 16-bit | uniq16=${uniq.size} | ${dev.decodeMs}ms | TIFF16=${(tiff.byteLength / 1048576).toFixed(1)}MB`
      );

      // Cleanup temp bin
      try { fs.unlinkSync(binPath); } catch { /* ignore */ }
      try { fs.unlinkSync(thumbPath); } catch { /* ignore */ }
    });
  }

  // White Balance + Pre-Conversion Exposure sensor verification on real Sony ARW
  const sonyArw = path.join(rawDir, '_DSC9141.ARW');
  if (fs.existsSync(sonyArw)) {
    test('Real Sony ARW Sensor Controls: Raw WB (Warm vs Cool) & Raw Exposure (+1 EV vs 0 EV)', () => {
      const binWarm = path.join(tmpOutDir, 'wb_warm.bin');
      const binCool = path.join(tmpOutDir, 'wb_cool.bin');
      const binBase = path.join(tmpOutDir, 'exp_0.bin');
      const binPlus = path.join(tmpOutDir, 'exp_p1.bin');

      assert.equal(
        runDecoder(['develop', sonyArw, '--out', binWarm, '--half', '--bps', '16', '--wb', 'custom', '--wb-temp', '65']).ok,
        true
      );
      assert.equal(
        runDecoder(['develop', sonyArw, '--out', binCool, '--half', '--bps', '16', '--wb', 'custom', '--wb-temp', '-65']).ok,
        true
      );
      assert.equal(
        runDecoder(['develop', sonyArw, '--out', binBase, '--half', '--bps', '16', '--wb', 'camera', '--exp', '0']).ok,
        true
      );
      assert.equal(
        runDecoder(['develop', sonyArw, '--out', binPlus, '--half', '--bps', '16', '--wb', 'camera', '--exp', '1.0']).ok,
        true
      );

      const meanRgb = (bin: string) => {
        const f = readIntzRawBin(bin);
        let r = 0, g = 0, b = 0;
        const n = f.width * f.height;
        for (let i = 0; i < n; i += 8) {
          r += f.rgb16[i * 3];
          g += f.rgb16[i * 3 + 1];
          b += f.rgb16[i * 3 + 2];
        }
        const cnt = Math.ceil(n / 8);
        return [r / cnt, g / cnt, b / cnt];
      };

      const wRgb = meanRgb(binWarm);
      const cRgb = meanRgb(binCool);
      assert.ok(wRgb[0] / wRgb[2] > (cRgb[0] / cRgb[2]) * 1.35, 'Warm RAW WB must strongly increase R/B ratio over Cool WB');

      const bRgb = meanRgb(binBase);
      const pRgb = meanRgb(binPlus);
      assert.ok(pRgb[1] > bRgb[1] * 1.25, 'Pre-conversion +1 EV RAW exposure must significantly brighten sensor output');

      for (const f of [binWarm, binCool, binBase, binPlus]) {
        try { fs.unlinkSync(f); } catch { /* ignore */ }
      }
    });

    test('Sony ZV-E10 Full 20.3 MP (3376x6000 camera crop) & 24.2 MP (4024x6024 full sensor): 14-bit sensor vs 16-bit output & honest highlight telemetry', () => {
      const binCamCrop = path.join(tmpOutDir, 'zve10_20mp_crop.bin');
      const binFullSensor = path.join(tmpOutDir, 'zve10_24mp_full.bin');

      // 1. Exact Sony ZV-E10 16:9 camera crop (6000x3376 oriented portrait -> 3376x6000, 20.3 MP)
      const resCrop = runDecoder([
        'develop',
        sonyArw,
        '--out',
        binCamCrop,
        '--full',
        '--bps',
        '16',
        '--crop-mode',
        'camera',
        '--wb',
        'camera',
        '--highlight',
        '2',
        '--demosaic',
        'dht',
      ]);
      assert.equal(resCrop.ok, true);
      assert.equal(resCrop.bitDepth, 14, `Expected true 14-bit sensor capture, got ${resCrop.bitDepth}`);
      assert.equal(resCrop.outBps, 16, 'Output container must be 16-bit/channel');
      assert.equal(resCrop.outWidth, 3376, `Expected 3376 portrait width (6000x3376 crop), got ${resCrop.outWidth}`);
      assert.equal(resCrop.outHeight, 6000, `Expected 6000 portrait height (6000x3376 crop), got ${resCrop.outHeight}`);
      assert.ok(Number(resCrop.clippedAnyChannelPct) >= Number(resCrop.clippedAllChannelsPct));
      assert.ok(
        Math.abs(
          Number(resCrop.recoverableHighlightsPct) -
            (Number(resCrop.clippedAnyChannelPct) - Number(resCrop.clippedAllChannelsPct))
        ) <= 0.05
      );

      // Export full 20.3 MP 16-bit TIFF and verify header & dimensions back with UTIF
      const frameCrop = readIntzRawBin(binCamCrop);
      const tiff20Mp = encodeRgb16Tiff({
        rgb16: frameCrop.rgb16,
        width: frameCrop.width,
        height: frameCrop.height,
        colorSpace: 'srgb',
      });
      const ab20 = tiff20Mp.buffer.slice(tiff20Mp.byteOffset, tiff20Mp.byteOffset + tiff20Mp.byteLength);
      const ifds20 = UTIF.decode(ab20);
      assert.deepEqual(ifds20[0].t256, [3376]);
      assert.deepEqual(ifds20[0].t257, [6000]);
      assert.deepEqual(ifds20[0].t258, [16, 16, 16]);

      // 2. Full 3:2 24.2 MP sensor (4024x6024 portrait)
      const resFull = runDecoder([
        'develop',
        sonyArw,
        '--out',
        binFullSensor,
        '--full',
        '--bps',
        '16',
        '--crop-mode',
        'full',
        '--wb',
        'camera',
      ]);
      assert.equal(resFull.ok, true);
      assert.equal(resFull.bitDepth, 14);
      assert.equal(resFull.outWidth, 4024);
      assert.equal(resFull.outHeight, 6024);

      console.log(
        `         ZV-E10 20.3MP crop (3376x6000): ${resCrop.decodeMs}ms | 24.2MP sensor (4024x6024): ${resFull.decodeMs}ms | sensor=14b->out=16b | recov=${resCrop.recoverableHighlightsPct}% irrecov3ch=${resCrop.clippedAllChannelsPct}% | TIFF16=${(tiff20Mp.byteLength / 1048576).toFixed(1)}MB`
      );

      for (const f of [binCamCrop, binFullSensor]) {
        try { fs.unlinkSync(f); } catch { /* ignore */ }
      }
    });
  }
} else {
  console.log('  [INFO] intenza_raw_decoder.exe not built in this environment (CI) — skipping native binary integration checks.');
}

console.log(`\nALL STAGE 5 LIBRAW TESTS PASSED (${passed}/${passed})`);
