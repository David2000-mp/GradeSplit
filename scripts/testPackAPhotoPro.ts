/**
 * Pack A — Fotografía Pro Automated Verification Suite
 *
 * Verifies all 5 phases of Pack A with real binary parsers & 20.3 MP benchmarks:
 *  - Fase A1: 20.3 MP (6000×3376) LUT-accelerated 16-bit develop throughput + overlapped strip-tile parity
 *  - Fase A2: Real binary ICC v2.1 profiles (sRGB & Adobe RGB 1998) embedded in TIFF 16-bit (Tag 34675),
 *             PNG (iCCP + zlib + CRC-32), and JPEG (APP2 ICC_PROFILE), plus binary EXIF 2.3 APP1 for RAW→JPEG
 *  - Fase A3: Non-destructive Crop, 90° Rotation & auto-inscribe Straighten (8-bit & 16-bit) + WB Eyedropper solver
 *  - Fase A4: Sidecar `.intenza.json` persistence round-trip & History/Undo-Redo integration with Crop
 *  - Fase A5: GPU RGBA16F separable blur pyramid + PowerGrade LUT panel CSS clipping regression check
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as UTIF from 'utif2';
import {
  applyPhotoCropToOutput,
  clonePhotoDevelop,
  computeCroppedDimensions,
  DEFAULT_PHOTO_CROP,
  DEFAULT_PHOTO_DEVELOP,
  developPhotoBuffer,
  inferPhotoEditMeta,
  isPhotoCropIdentity,
  normalizePhotoDevelop,
  PhotoDevelopState,
} from '../src/engine/photoDevelopEngine';
import { computeTileOverlapPad } from '../src/engine/photoWorkerPool';
import {
  buildBinaryIccProfile,
  buildExifApp1FromRawMeta,
  buildJpegIccApp2Segment,
  injectPngIccProfile,
} from '../src/engine/photoMetadataIcc';
import {
  encodeRgb16Tiff,
  injectJpegMetadataSegments,
} from '../src/engine/photoExporter';
import { solveWhiteBalanceFromRgb } from '../src/engine/colorSpaceEngine';
import {
  createHistoryStore,
  ensureTimeline,
  pushHistoryState,
  redoHistory,
  undoHistory,
} from '../src/engine/editHistoryEngine';
import type { RawMetadata } from '../src/types';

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

function readU32BE(buf: Uint8Array, off: number): number {
  return (
    ((buf[off] << 24) >>> 0) |
    (buf[off + 1] << 16) |
    (buf[off + 2] << 8) |
    buf[off + 3]
  ) >>> 0;
}

function readAscii(buf: Uint8Array, off: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(buf[off + i]);
  return out;
}

function makeMinimalValidPng(width: number, height: number): Uint8Array {
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdrData = new Uint8Array(13);
  const dv = new DataView(ihdrData.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const makeChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    // CRC32 over type + data
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) {
      crc ^= out[i];
      for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0, false);
    return out;
  };
  const ihdr = makeChunk('IHDR', ihdrData);
  const rawScan = new Uint8Array(height * (1 + width * 3));
  const idat = makeChunk('IDAT', new Uint8Array(zlib.deflateSync(rawScan)));
  const iend = makeChunk('IEND', new Uint8Array(0));
  const full = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let p = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    full.set(part, p);
    p += part.length;
  }
  return full;
}

function makeMinimalValidJpeg(): Uint8Array {
  // SOI + APP0(JFIF) + SOS + minimal payload + EOI
  return Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f,
    0xff, 0xd9,
  ]);
}

console.log('\n=== PACK A — FOTOGRAFÍA PRO VERIFICATION SUITE ===\n');

// ---------------------------------------------------------------------------
// FASE A1: 20.3 MP Throughput & Overlapped Strip-Tile Equivalence
// ---------------------------------------------------------------------------
test('Fase A1: Overlapped strip-tile processing matches full-frame develop (zero seams)', () => {
  const width = 320;
  const height = 240;
  const rgb16 = new Uint16Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const checker = ((x >> 4) ^ (y >> 4)) & 1 ? 12000 : 0;
      rgb16[idx] = Math.min(65535, Math.round((x / width) * 45000 + checker));
      rgb16[idx + 1] = Math.min(65535, Math.round((y / height) * 45000 + 8000));
      rgb16[idx + 2] = Math.min(65535, Math.round(((x + y) / (width + height)) * 40000 + 5000));
    }
  }

  const dev: PhotoDevelopState = normalizePhotoDevelop({
    exposure: 0.45,
    contrast: 22,
    highlights: -30,
    shadows: 35,
    temp: 14,
    tint: -6,
    vibrance: 24,
    texture: 35,
    clarity: 28,
    dehaze: 18,
    sharpenAmount: 40,
    sharpenRadius: 1.4,
    denoiseLuma: 22,
    denoiseChroma: 30,
  });

  const full = developPhotoBuffer({ rgb16, width, height, develop: dev, colorSpace: 'adobe_rgb', include16BitRgb: true });
  const pad = computeTileOverlapPad(width, height, dev);
  assert.ok(pad >= 16, `Expected tile halo pad >= 16 for clarity/dehaze, got ${pad}`);

  // Simulate 4 horizontal strip tiles exactly like photoWorkerPool.ts
  const tileCount = 4;
  const rowsPerTile = Math.ceil(height / tileCount);
  const stitchedRgba8 = new Uint8ClampedArray(width * height * 4);
  const stitchedRgb16 = new Uint16Array(width * height * 3);

  for (let t = 0; t < tileCount; t++) {
    const outY0 = t * rowsPerTile;
    const outY1 = Math.min(height, outY0 + rowsPerTile);
    const inY0 = Math.max(0, outY0 - pad);
    const inY1 = Math.min(height, outY1 + pad);
    const inH = inY1 - inY0;
    const slice = rgb16.subarray(inY0 * width * 3, inY1 * width * 3);
    const tileOut = developPhotoBuffer({
      rgb16: slice,
      width,
      height: inH,
      develop: dev,
      colorSpace: 'adobe_rgb',
      include16BitRgb: true,
      refMaxEdge: Math.max(width, height),
    });
    const cropTop = outY0 - inY0;
    const outRows = outY1 - outY0;
    stitchedRgba8.set(
      tileOut.rgba8.subarray(cropTop * width * 4, (cropTop + outRows) * width * 4),
      outY0 * width * 4
    );
    stitchedRgb16.set(
      tileOut.rgb16!.subarray(cropTop * width * 3, (cropTop + outRows) * width * 3),
      outY0 * width * 3
    );
  }

  let maxDiff8 = 0;
  for (let i = 0; i < full.rgba8.length; i++) {
    const d = Math.abs(full.rgba8[i] - stitchedRgba8[i]);
    if (d > maxDiff8) maxDiff8 = d;
  }
  let maxDiff16 = 0;
  for (let i = 0; i < full.rgb16!.length; i++) {
    const d = Math.abs(full.rgb16![i] - stitchedRgb16[i]);
    if (d > maxDiff16) maxDiff16 = d;
  }
  assert.ok(maxDiff8 <= 1, `Tile seam mismatch in 8-bit: maxDiff=${maxDiff8}`);
  assert.ok(maxDiff16 <= 257, `Tile seam mismatch in 16-bit: maxDiff=${maxDiff16}`);
  console.log(`    ↳ 4-tile halo=${pad}px parity: maxDiff8=${maxDiff8}/255, maxDiff16=${maxDiff16}/65535`);
});

test('Fase A1: 20.3 MP (6000×3376) LUT-accelerated 16-bit develop throughput benchmark', () => {
  const width = 6000;
  const height = 3376;
  const n = width * height;
  const rgb16 = new Uint16Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = (i * 2654435761) & 0xffff;
    rgb16[i * 3] = v;
    rgb16[i * 3 + 1] = (v * 3) & 0xffff;
    rgb16[i * 3 + 2] = (v * 5) & 0xffff;
  }
  const dev = normalizePhotoDevelop({
    exposure: 0.35,
    contrast: 18,
    highlights: -25,
    shadows: 25,
    temp: 10,
    vibrance: 18,
  });

  const LIMIT_MS = 12000;
  const runOnce = () => {
    const t0 = performance.now();
    const out = developPhotoBuffer({
      rgb16,
      width,
      height,
      develop: dev,
      colorSpace: 'srgb',
      include16BitRgb: true,
    });
    return { out, ms: Math.round(performance.now() - t0) };
  };
  // Shared CI runners (macOS) add one-off slow runs. A fast first run passes immediately; only when it is over the
  // limit do we take two more and judge the MEDIAN of three, so a single noisy outlier cannot fail the suite while a
  // genuinely slow develop (median over the limit) still does.
  const first = runOnce();
  const res = first.out;
  const samples = [first.ms];
  if (first.ms >= LIMIT_MS) samples.push(runOnce().ms, runOnce().ms);
  const ms = [...samples].sort((a, b) => a - b)[samples.length >> 1];
  assert.equal(res.rgb16?.length, n * 3);
  assert.ok(ms < LIMIT_MS, `Expected 20.3 MP single-thread Stage C (Bradford + OKLCh) develop < ${LIMIT_MS} ms (median of ${samples.length}), got ${ms} ms [${samples.join(', ')}]`);
  console.log(`    ↳ 20.3 MP (6000×3376) 16-bit single-thread develop (Bradford + OKLCh): ${ms} ms${samples.length > 1 ? ` (median of [${samples.join(', ')}])` : ''} (old baseline: ~14,200 ms; ~${(ms / 6000).toFixed(1)}s on 6 Worker cores)`);
});

// ---------------------------------------------------------------------------
// FASE A2: Real Binary ICC v2.1 Profiles & Binary EXIF 2.3 APP1
// ---------------------------------------------------------------------------
test('Fase A2: Binary ICC v2.1 profiles (sRGB & Adobe RGB 1998) header, tags & primaries', () => {
  const srgbIcc = buildBinaryIccProfile('srgb');
  const adobeIcc = buildBinaryIccProfile('adobe_rgb');

  for (const [label, icc] of [
    ['sRGB', srgbIcc],
    ['Adobe RGB', adobeIcc],
  ] as const) {
    assert.equal(readU32BE(icc, 0), icc.length, `${label} ICC length mismatch`);
    assert.equal(readAscii(icc, 12, 4), 'mntr', `${label} ICC device class must be mntr`);
    assert.equal(readAscii(icc, 16, 4), 'RGB ', `${label} ICC color space must be RGB `);
    assert.equal(readAscii(icc, 20, 4), 'XYZ ', `${label} ICC PCS must be XYZ `);
    assert.equal(readAscii(icc, 36, 4), 'acsp', `${label} ICC magic signature must be acsp`);

    const tagCount = readU32BE(icc, 128);
    assert.ok(tagCount >= 9, `${label} ICC should contain at least 9 required v2.1 tags, got ${tagCount}`);
    const tags = new Map<string, { off: number; size: number }>();
    for (let i = 0; i < tagCount; i++) {
      const base = 132 + i * 12;
      tags.set(readAscii(icc, base, 4), {
        off: readU32BE(icc, base + 4),
        size: readU32BE(icc, base + 8),
      });
    }
    for (const req of ['desc', 'cprt', 'wtpt', 'bkpt', 'rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC']) {
      assert.ok(tags.has(req), `${label} ICC missing tag ${req}`);
    }
  }

  // Verify Adobe RGB has distinct wider green XYZ primary than sRGB
  const readGxyzY = (icc: Uint8Array): number => {
    const tagCount = readU32BE(icc, 128);
    for (let i = 0; i < tagCount; i++) {
      const base = 132 + i * 12;
      if (readAscii(icc, base, 4) === 'gXYZ') {
        const off = readU32BE(icc, base + 4);
        return readU32BE(icc, off + 12) / 65536; // Y in s15Fixed16
      }
    }
    return 0;
  };
  const srgbGY = readGxyzY(srgbIcc);
  const adobeGY = readGxyzY(adobeIcc);
  assert.ok(
    Math.abs(srgbGY - 0.71688) < 0.002 && Math.abs(adobeGY - 0.62735) < 0.002,
    `Unexpected Bradford D50 gXYZ.Y values: sRGB=${srgbGY}, AdobeRGB=${adobeGY}`
  );
  console.log(`    ↳ sRGB ICC: ${srgbIcc.length} B · Adobe RGB (1998) ICC: ${adobeIcc.length} B`);
});

test('Fase A2: TIFF 16-bit embeds binary ICC Tag 34675 verified via UTIF.decode', () => {
  const rgb16 = new Uint16Array(16 * 12 * 3).fill(32768);
  for (const cs of ['srgb', 'adobe_rgb'] as const) {
    const tiffBytes = encodeRgb16Tiff({ rgb16, width: 16, height: 12, colorSpace: cs });
    const ab = tiffBytes.buffer.slice(tiffBytes.byteOffset, tiffBytes.byteOffset + tiffBytes.byteLength);
    const ifds = UTIF.decode(ab);
    assert.equal(ifds.length, 1);
    const ifd = ifds[0] as Record<string, unknown>;
    assert.deepEqual(ifd.t258, [16, 16, 16], 'TIFF must remain true 16-bit per channel');
    const embeddedIcc = ifd.t34675 as Uint8Array | undefined;
    assert.ok(embeddedIcc && embeddedIcc.length > 400, `TIFF Tag 34675 missing for ${cs}`);
    const expected = buildBinaryIccProfile(cs);
    assert.equal(embeddedIcc.length, expected.length, `TIFF ICC length mismatch for ${cs}`);
    assert.equal(readAscii(embeddedIcc, 36, 4), 'acsp', `TIFF embedded ICC invalid magic for ${cs}`);
  }
});

test('Fase A2: PNG embeds valid iCCP chunk (CRC-32 + RFC 1950 zlib inflating to exact ICC)', () => {
  const basePng = makeMinimalValidPng(8, 8);
  const outPng = injectPngIccProfile(basePng, 'adobe_rgb');
  assert.ok(outPng.length > basePng.length + 100);

  // Walk PNG chunks and inspect iCCP
  let offset = 8;
  let foundIccp = false;
  while (offset + 12 <= outPng.length) {
    const len = readU32BE(outPng, offset);
    const type = readAscii(outPng, offset + 4, 4);
    const data = outPng.subarray(offset + 8, offset + 8 + len);
    const storedCrc = readU32BE(outPng, offset + 8 + len);
    // Recompute IEEE CRC-32
    let crc = 0xffffffff;
    for (let i = offset + 4; i < offset + 8 + len; i++) {
      crc ^= outPng[i];
      for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    assert.equal((crc ^ 0xffffffff) >>> 0, storedCrc, `PNG chunk ${type} CRC mismatch`);

    if (type === 'iCCP') {
      foundIccp = true;
      const nul = data.indexOf(0);
      const name = readAscii(data, 0, nul);
      assert.equal(name, 'Adobe RGB (1998)');
      assert.equal(data[nul + 1], 0, 'iCCP compression method must be 0 (zlib)');
      const inflated = new Uint8Array(zlib.inflateSync(data.subarray(nul + 2)));
      const expected = buildBinaryIccProfile('adobe_rgb');
      assert.deepEqual(inflated, expected, 'Inflated PNG iCCP bytes must match binary ICC profile');
    }
    offset += 12 + len;
  }
  assert.ok(foundIccp, 'PNG iCCP chunk was not injected');
});

test('Fase A2: RAW → JPEG embeds binary EXIF 2.3 APP1 + APP2 ICC_PROFILE', () => {
  const mockSonyMeta: RawMetadata = {
    cameraMake: 'Sony',
    cameraModel: 'ZV-E10',
    lensModel: 'E PZ 16-50mm F3.5-5.6 OSS',
    iso: 100,
    shutterSec: 1 / 250,
    aperture: 5.6,
    focalLengthMm: 24,
    timestamp: Math.floor(new Date('2026-06-15T14:30:00Z').getTime() / 1000),
    width: 6024,
    height: 4024,
    rawWidth: 6048,
    rawHeight: 4032,
    bitDepth: 14,
    flip: 0,
    colors: 3,
    isXTrans: false,
    camMul: [2400, 1024, 1500, 1024],
  };

  const exifApp1 = buildExifApp1FromRawMeta(mockSonyMeta, 'adobe_rgb');
  const iccApp2 = buildJpegIccApp2Segment('adobe_rgb');
  assert.equal(exifApp1[0], 0xff);
  assert.equal(exifApp1[1], 0xe1);
  assert.equal(iccApp2[0], 0xff);
  assert.equal(iccApp2[1], 0xe2);

  const jpegOut = injectJpegMetadataSegments(
    makeMinimalValidJpeg(),
    [exifApp1],
    'adobe_rgb'
  );

  // Parse JPEG APP markers
  let pos = 2;
  let foundApp1: Uint8Array | null = null;
  let foundApp2: Uint8Array | null = null;
  while (pos + 4 < jpegOut.length && jpegOut[pos] === 0xff) {
    const marker = jpegOut[pos + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const segLen = (jpegOut[pos + 2] << 8) | jpegOut[pos + 3];
    const payload = jpegOut.subarray(pos + 4, pos + 2 + segLen);
    if (marker === 0xe1 && readAscii(payload, 0, 6) === 'Exif\0\0') {
      foundApp1 = payload.subarray(6);
    }
    if (marker === 0xe2 && readAscii(payload, 0, 12) === 'ICC_PROFILE\0') {
      foundApp2 = payload.subarray(14);
    }
    pos += 2 + segLen;
  }

  assert.ok(foundApp1 && foundApp1.length > 100, 'JPEG APP1 EXIF segment missing');
  assert.ok(foundApp2 && foundApp2.length === buildBinaryIccProfile('adobe_rgb').length, 'JPEG APP2 ICC_PROFILE segment missing');
  assert.equal(readAscii(foundApp2, 36, 4), 'acsp');

  // Decode embedded EXIF TIFF structure via UTIF.decode!
  const exifAb = foundApp1.buffer.slice(foundApp1.byteOffset, foundApp1.byteOffset + foundApp1.byteLength);
  const ifds = UTIF.decode(exifAb);
  assert.equal(ifds.length, 1);
  const ifd0 = ifds[0] as Record<string, unknown>;
  assert.equal(String(ifd0.t271?.[0] ?? ''), 'Sony');
  assert.equal(String(ifd0.t272?.[0] ?? ''), 'ZV-E10');
  assert.deepEqual(ifd0.t274, [1], 'Exported JPEG EXIF Orientation must be normalized to 1');
  assert.ok(String(ifd0.t305?.[0] ?? '').includes('INTENZA'));
  const sub = ifd0.exifIFD as Record<string, unknown> | undefined;
  assert.ok(sub, 'ExifSubIFD missing in binary EXIF APP1');
  assert.deepEqual(sub.t34855, [100], 'ISO 100 must be preserved in EXIF');
  assert.deepEqual(sub.t40961, [0xffff], 'Adobe RGB EXIF ColorSpace tag must be 0xFFFF (Uncalibrated)');
  assert.equal(String(sub.t42036?.[0] ?? ''), 'E PZ 16-50mm F3.5-5.6 OSS');
});

// ---------------------------------------------------------------------------
// FASE A3: Non-Destructive Crop, Straighten, 90° Rotation & WB Eyedropper
// ---------------------------------------------------------------------------
test('Fase A3: Non-destructive 90° rotation, aspect crop & auto-inscribe straighten (8-bit & 16-bit)', () => {
  const w = 200;
  const h = 100;
  const rgba8 = new Uint8ClampedArray(w * h * 4);
  const rgb16 = new Uint16Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i4 = (y * w + x) * 4;
      const i3 = (y * w + x) * 3;
      const isTopLeft = x < 20 && y < 20;
      rgba8[i4] = isTopLeft ? 255 : 220;
      rgba8[i4 + 1] = isTopLeft ? 0 : 220;
      rgba8[i4 + 2] = isTopLeft ? 0 : 220;
      rgba8[i4 + 3] = 255;
      rgb16[i3] = isTopLeft ? 65535 : 56000;
      rgb16[i3 + 1] = isTopLeft ? 0 : 56000;
      rgb16[i3 + 2] = isTopLeft ? 0 : 56000;
    }
  }

  // 1) 90° CW rotation swaps dimensions 200×100 → 100×200
  const rotCrop = { ...DEFAULT_PHOTO_CROP, rotate90: 90 as const };
  assert.equal(isPhotoCropIdentity(rotCrop), false);
  const dimsRot = computeCroppedDimensions(w, h, rotCrop);
  assert.deepEqual(dimsRot, { width: 100, height: 200 });
  const rotOut = applyPhotoCropToOutput({ rgba8, rgb16, width: w, height: h }, rotCrop);
  assert.equal(rotOut.width, 100);
  assert.equal(rotOut.height, 200);
  // Top-left red block should rotate to top-right (x ≈ 95, y ≈ 5)
  const trIdx = (5 * 100 + 95) * 3;
  assert.ok(rotOut.rgb16![trIdx] > 60000 && rotOut.rgb16![trIdx + 1] < 5000, '90° CW rotation misplaced top-left block');

  // 2) 1:1 square crop (x=0.25, w=0.5) → 100×100
  const sqCrop = { ...DEFAULT_PHOTO_CROP, x: 0.25, y: 0, w: 0.5, h: 1, aspectPreset: '1:1' as const };
  const sqOut = applyPhotoCropToOutput({ rgba8, rgb16, width: w, height: h }, sqCrop);
  assert.equal(sqOut.width, 100);
  assert.equal(sqOut.height, 100);

  // 3) Fine straighten (+12.5°) with auto-inscribe zoom must produce ZERO black corner pixels
  const strCrop = { ...DEFAULT_PHOTO_CROP, straightenDeg: 12.5 };
  const strOut = applyPhotoCropToOutput({ rgba8, rgb16, width: w, height: h }, strCrop);
  assert.equal(strOut.width, w);
  assert.equal(strOut.height, h);
  for (const [cx, cy] of [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ]) {
    const idx = (cy * w + cx) * 3;
    const sum = strOut.rgb16![idx] + strOut.rgb16![idx + 1] + strOut.rgb16![idx + 2];
    assert.ok(sum > 50000, `Black corner artifact detected at (${cx},${cy}) during straighten`);
  }
});

test('Fase A3: White-Balance Eyedropper solver directionality', () => {
  const blueCast = solveWhiteBalanceFromRgb(0.4, 0.52, 0.72);
  assert.ok(blueCast.temp > 0.3, `Expected warm positive temp for blue cast, got ${blueCast.temp}`);

  const warmCast = solveWhiteBalanceFromRgb(0.75, 0.55, 0.38);
  assert.ok(warmCast.temp < -0.3, `Expected cool negative temp for warm cast, got ${warmCast.temp}`);

  const greenCast = solveWhiteBalanceFromRgb(0.45, 0.68, 0.45);
  assert.ok(greenCast.tint > 0.3, `Expected magenta positive tint for green cast, got ${greenCast.tint}`);
});

// ---------------------------------------------------------------------------
// FASE A4: Sidecar `.intenza.json` Persistence & History/Undo-Redo Crop
// ---------------------------------------------------------------------------
test('Fase A4: Sidecar `.intenza.json` round-trip & History Undo/Redo with Crop', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intenza-packa-'));
  const sidecarPath = path.join(tmpDir, 'DSC9141.ARW.intenza.json');
  try {
    const edited = normalizePhotoDevelop({
      exposure: 0.65,
      contrast: 14,
      crop: {
        x: 0.1,
        y: 0.05,
        w: 0.8,
        h: 0.9,
        straightenDeg: -3.4,
        rotate90: 270,
        aspectPreset: '4:5',
      },
    });
    fs.writeFileSync(
      sidecarPath,
      JSON.stringify({ schema: 'intenza-sidecar-v1', updatedAt: new Date().toISOString(), develop: edited }, null, 2),
      'utf-8'
    );
    const parsed = JSON.parse(fs.readFileSync(sidecarPath, 'utf-8')) as { develop: Partial<PhotoDevelopState> };
    const restored = normalizePhotoDevelop(parsed.develop);
    assert.equal(restored.exposure, 0.65);
    assert.equal(restored.crop?.rotate90, 270);
    assert.equal(restored.crop?.straightenDeg, -3.4);
    assert.equal(restored.crop?.aspectPreset, '4:5');

    // History Undo / Redo check
    let store = createHistoryStore<PhotoDevelopState>({ maxEntries: 30, maxMedia: 4 });
    const mediaKey = 'photo-dev:test';
    const base = clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP);
    store = ensureTimeline(store, mediaKey, base, 'Inicio');
    const meta = inferPhotoEditMeta(base, restored);
    assert.ok(meta.label.length > 0);
    const cropOnly = normalizePhotoDevelop({ ...base, crop: edited.crop });
    const cropMeta = inferPhotoEditMeta(base, cropOnly);
    assert.ok(/Recorte|Rotar|Enderezar/i.test(cropMeta.label), `Expected Recorte/Rotar/Enderezar label, got ${cropMeta.label}`);
    store = pushHistoryState(store, mediaKey, cropOnly, cropMeta.label, { groupKey: cropMeta.groupKey, coalesceMs: 0 });
    const undone = undoHistory(store, mediaKey);
    assert.equal(isPhotoCropIdentity(undone.entry?.state.crop), true);
    const redone = redoHistory(undone.store, mediaKey);
    assert.equal(redone.entry?.state.crop?.rotate90, 270);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// FASE A5: GPU Multi-Pass Separable Blur & LUT Panel CSS Fix Verification
// ---------------------------------------------------------------------------
test('Fase A5: WebGL2 RGBA16F separable blur FBOs & PowerGrade LUT CSS clipping fix present', () => {
  const rootDir = path.resolve(__dirname, '..');
  const webglSrc = fs.readFileSync(path.join(rootDir, 'src', 'engine', 'photoWebglRenderer.ts'), 'utf-8');
  assert.ok(webglSrc.includes('BLUR_FRAG_SRC'), 'Missing separable blur shader in PhotoWebGLRenderer');
  assert.ok(webglSrc.includes('uBlurFineTex') && webglSrc.includes('uBlurWideTex'), 'Missing multi-scale GPU blur textures');
  assert.ok(webglSrc.includes('mapOutputUvToSource'), 'Missing GPU non-destructive crop/straighten/rotate mapping');
  assert.ok(webglSrc.includes('supportsGpu16BitExport'), 'Missing GPU 16-bit export capability evaluator');

  const cssSrc = ['powergrade', 'photostudio', 'layout', 'batch', 'video'].map((n) => fs.readFileSync(path.join(rootDir, 'src', 'styles', n + '.css'), 'utf-8')).join('\n');
  assert.ok(
    cssSrc.includes('grid-template-columns: repeat(2, minmax(0, 1fr))'),
    'PowerGrade .pg-lut-grid minmax(0, 1fr) clipping fix missing'
  );
  assert.ok(cssSrc.includes('.ps-hover-preview-pill'), 'Pack A hover preview pill styles missing');
  assert.ok(cssSrc.includes('.ps-crop-presets'), 'Pack A crop presets styles missing');
});

console.log(`\n✓ Pack A Fotografía Pro Suite: ${passed} / ${passed} pruebas aprobadas.\n`);
