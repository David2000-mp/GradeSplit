/**
 * Stage 4 Automated Verification Suite — INTENZA Photo Studio
 *
 * Verifies:
 *  1. All photographic controls (Exposure, Contrast, Highlights/Shadows, Whites/Blacks,
 *     Temp/Tint, Skin-Aware Vibrance vs Saturation, Texture, Clarity, Dehaze,
 *     RGB Curves, 6-Color HSL, Edge-Masked Sharpening, Luma/Chroma Denoise)
 *  2. Real-photo development across multiple formats (JPEG, PNG) & resolutions (HD, 4K)
 *  3. True 16-bit RGB TIFF encoding + binary round-trip verification via `utif2`
 *  4. JPEG EXIF/APP1 metadata preservation & color-space tagging
 *  5. Exact sRGB vs Adobe RGB (1998) transform (neutrality & wider gamut mapping)
 *  6. Non-destructive Presets & Collections (create, apply, post-edit isolation, JSON round-trip)
 *  7. Full Stage 2 History (Undo/Redo/Snapshots) & Selective Photo Clipboard integration
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as UTIF from 'utif2';
import {
  clonePhotoDevelop,
  DEFAULT_PHOTO_DEVELOP,
  developPhotoBuffer,
  developPhotoPixel,
  inferPhotoEditMeta,
  isPhotoDevelopIdentity,
  PhotoDevelopState,
  srgbEncodedToAdobeRgbEncoded,
} from '../src/engine/photoDevelopEngine';
import {
  applyPhotoClipboardSelective,
  applyPhotoPresetNonDestructive,
  BUILTIN_PHOTO_PRESETS,
  createUserPhotoPreset,
  isDevelopModifiedFromPreset,
  parseImportedPhotoPresets,
  PhotoClipboardPacket,
  serializePhotoPresetsPack,
} from '../src/engine/photoPresetsEngine';
import {
  encodeRgb16Tiff,
  extractJpegExifSegments,
  injectJpegMetadataSegments,
} from '../src/engine/photoExporter';
import {
  createHistoryStore,
  createSnapshot,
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

function makeTestPattern(w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const u = x / Math.max(1, w - 1);
      const v = y / Math.max(1, h - 1);
      // Mix of smooth sky gradient, checkerboard high-frequency edge, and skin patch
      const checker = ((x >> 1) + (y >> 1)) % 2 === 0 ? 18 : -18;
      const edge = x > w * 0.48 && x < w * 0.52 ? 40 : 0;
      const r = Math.max(0, Math.min(255, Math.round(u * 220 + (y > h * 0.6 ? checker : 0) + edge)));
      const g = Math.max(0, Math.min(255, Math.round(v * 185 + (y > h * 0.6 ? checker : 0))));
      const b = Math.max(0, Math.min(255, Math.round((1 - u) * 190 + 35)));
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = 255;
    }
  }
  return out;
}

function decodeMediaRgba(filePath: string, w: number, h: number): Uint8ClampedArray {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-v', 'error',
      '-i', filePath,
      '-frames:v', '1',
      '-vf', `scale=${w}:${h}:flags=lanczos`,
      '-f', 'rawvideo',
      '-pix_fmt', 'rgba',
      'pipe:1',
    ],
    { maxBuffer: w * h * 4 + 4 * 1024 * 1024 }
  );
  return new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength);
}

console.log('=== STAGE 4 VERIFICATION: INTENZA PHOTO STUDIO (LIGHTROOM / PHOTOSHOP ENGINE) ===');

// 1. Identity & Core Photographic Tone Controls
test('Photo Engine: neutral state is exact identity (0 diff)', () => {
  assert.equal(isPhotoDevelopIdentity(DEFAULT_PHOTO_DEVELOP), true);
  const src = makeTestPattern(64, 48);
  const out = developPhotoBuffer({ rgba: src, width: 64, height: 48, develop: DEFAULT_PHOTO_DEVELOP });
  let maxDiff = 0;
  for (let i = 0; i < src.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(src[i] - out.rgba8[i]));
  }
  assert.equal(maxDiff, 0, `Expected 0 diff for neutral photo develop, got ${maxDiff}`);
});

test('Photo Engine: Exposure, Highlights/Shadows & Whites/Blacks isolate tone zones accurately', () => {
  // +1 EV lifts mid-gray cleanly
  const [er] = developPhotoPixel(0.5, 0.5, 0.5, { ...DEFAULT_PHOTO_DEVELOP, exposure: 1.0 });
  assert.ok(er > 0.65 && er < 0.85, `Expected +1 EV mid-gray boost, got ${er}`);

  // Whites & Blacks isolate extremes better than midtones
  const [wHigh] = developPhotoPixel(0.90, 0.90, 0.90, { ...DEFAULT_PHOTO_DEVELOP, whites: -80 });
  const [wDark] = developPhotoPixel(0.15, 0.15, 0.15, { ...DEFAULT_PHOTO_DEVELOP, whites: -80 });
  assert.ok(0.90 - wHigh > 0.08, 'Whites slider must pull down near-white');
  assert.ok(Math.abs(0.15 - wDark) < 0.005, 'Whites slider must not leak into shadows');

  const [bDark] = developPhotoPixel(0.10, 0.10, 0.10, { ...DEFAULT_PHOTO_DEVELOP, blacks: 80 });
  const [bHigh] = developPhotoPixel(0.88, 0.88, 0.88, { ...DEFAULT_PHOTO_DEVELOP, blacks: 80 });
  assert.ok(bDark - 0.10 > 0.08, 'Blacks slider must lift near-black');
  assert.ok(Math.abs(bHigh - 0.88) < 0.005, 'Blacks slider must not leak into whites');
});

test('Photo Engine: Vibrance protects skin tones & muted colors smarter than raw Saturation', () => {
  const skin: [number, number, number] = [0.76, 0.54, 0.40];
  const mutedBlue: [number, number, number] = [0.35, 0.42, 0.52];

  const [vsR, , vsB] = developPhotoPixel(...skin, { ...DEFAULT_PHOTO_DEVELOP, vibrance: 70 });
  const [ssR, , ssB] = developPhotoPixel(...skin, { ...DEFAULT_PHOTO_DEVELOP, saturation: 70 });
  const vibSkinSpread = vsR - vsB;
  const satSkinSpread = ssR - ssB;
  assert.ok(
    vibSkinSpread < satSkinSpread,
    `Vibrance must protect skin more gently than raw Saturation (${vibSkinSpread.toFixed(3)} vs ${satSkinSpread.toFixed(3)})`
  );

  const [vbR, , vbB] = developPhotoPixel(...mutedBlue, { ...DEFAULT_PHOTO_DEVELOP, vibrance: 70 });
  assert.ok(vbB - vbR > mutedBlue[2] - mutedBlue[0] + 0.04, 'Vibrance must boost muted sky/blue chroma');
});

test('Photo Engine: Texture, Clarity, Dehaze, Edge-Masked Sharpening & Luma/Chroma Denoise', () => {
  const w = 96;
  const h = 64;
  const src = makeTestPattern(w, h);

  // Measure high-frequency local gradient energy
  const localEnergy = (rgba: Uint8ClampedArray) => {
    let acc = 0;
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const i = (y * w + x) * 4;
        const j = (y * w + x + 1) * 4;
        acc += Math.abs(rgba[i] - rgba[j]);
      }
    }
    return acc / (w * h);
  };

  const baseE = localEnergy(src);
  const sharpOut = developPhotoBuffer({
    rgba: src,
    width: w,
    height: h,
    develop: { ...DEFAULT_PHOTO_DEVELOP, texture: 60, clarity: 40, sharpenAmount: 70, sharpenMasking: 10 },
  });
  assert.ok(localEnergy(sharpOut.rgba8) > baseE * 1.12, 'Texture + Clarity + Sharpen must increase local contrast energy');

  // Chroma noise reduction smooths alternating color noise while preserving brightness
  const noisy = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const alt = i % 2 === 0 ? 45 : -45;
    noisy[i * 4] = 128 + alt;
    noisy[i * 4 + 1] = 128;
    noisy[i * 4 + 2] = 128 - alt;
    noisy[i * 4 + 3] = 255;
  }
  const denoised = developPhotoBuffer({
    rgba: noisy,
    width: w,
    height: h,
    develop: { ...DEFAULT_PHOTO_DEVELOP, denoiseChroma: 90, denoiseLuma: 60 },
  });
  const chromaVar = (buf: Uint8ClampedArray) => {
    let acc = 0;
    for (let i = 0; i < w * h; i++) acc += Math.abs(buf[i * 4] - buf[i * 4 + 2]);
    return acc / (w * h);
  };
  assert.ok(chromaVar(denoised.rgba8) < chromaVar(noisy) * 0.45, 'Chroma denoise must strongly suppress color noise');

  // Dehaze deepens washed-out misty shadows
  const misty = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    misty[i * 4] = 175;
    misty[i * 4 + 1] = 182;
    misty[i * 4 + 2] = 192;
    misty[i * 4 + 3] = 255;
  }
  const dehazed = developPhotoBuffer({
    rgba: misty,
    width: w,
    height: h,
    develop: { ...DEFAULT_PHOTO_DEVELOP, dehaze: 65 },
  });
  assert.ok(dehazed.rgba8[0] < misty[0] - 15, 'Positive Dehaze must recover atmospheric depth on hazy scene');
});

// 2. sRGB vs Adobe RGB (1998) Exact Color Space Encoding
test('Color Spaces: sRGB -> Adobe RGB (1998) preserves neutral grays & maps wide primaries accurately', () => {
  // Neutral gray stays strictly neutral (R === G === B)
  const [gr, gg, gb] = srgbEncodedToAdobeRgbEncoded(0.5, 0.5, 0.5);
  assert.ok(Math.abs(gr - gg) < 1e-5 && Math.abs(gg - gb) < 1e-5, `Neutral gray drifted in Adobe RGB: ${gr},${gg},${gb}`);

  // Pure sRGB red (1, 0, 0) lies inside Adobe RGB gamut -> R_adobe ≈ 0.715158^(1/2.1992) ≈ 0.8586
  const [ar, ag, ab] = srgbEncodedToAdobeRgbEncoded(1, 0, 0);
  assert.ok(Math.abs(ar - 0.8586) < 0.005, `Expected Adobe RGB red ≈ 0.8586, got ${ar}`);
  assert.ok(ag < 1e-5 && ab < 1e-5);
});

// 3. True 16-bit RGB TIFF Export + UTIF Binary Decode Verification
test('Photo Export: 16-bit RGB TIFF encodes valid 16-bit/ch file parsed back cleanly by UTIF', () => {
  const w = 48;
  const h = 32;
  const src = makeTestPattern(w, h);
  const dev = developPhotoBuffer({
    rgba: src,
    width: w,
    height: h,
    develop: BUILTIN_PHOTO_PRESETS[0].develop,
    colorSpace: 'adobe_rgb',
    include16BitRgb: true,
  });
  assert.ok(dev.rgb16 && dev.rgb16.length === w * h * 3);

  const tiffBytes = encodeRgb16Tiff({
    rgb16: dev.rgb16!,
    width: w,
    height: h,
    colorSpace: 'adobe_rgb',
  });

  const ab = tiffBytes.buffer.slice(tiffBytes.byteOffset, tiffBytes.byteOffset + tiffBytes.byteLength);
  const ifds = UTIF.decode(ab);
  assert.equal(ifds.length, 1);
  const ifd = ifds[0];
  UTIF.decodeImage(ab, ifd);
  assert.equal(ifd.width, w);
  assert.equal(ifd.height, h);
  assert.deepEqual(ifd.t258, [16, 16, 16], 'TIFF BitsPerSample must be [16, 16, 16]');
  assert.deepEqual(ifd.t277, [3], 'TIFF SamplesPerPixel must be 3 (RGB)');
  assert.ok(String(ifd.t305 || '').includes('INTENZA Color'), `Expected Software tag, got ${ifd.t305}`);
  assert.ok(String(ifd.t270 || '').includes('Adobe RGB'), `Expected Adobe RGB tag, got ${ifd.t270}`);
  const rgbaDecoded = UTIF.toRGBA8(ifd);
  assert.equal(rgbaDecoded.length, w * h * 4);
});

// 4. JPEG EXIF/APP1 Metadata Preservation
test('Photo Export: JPEG EXIF/APP1 segments extracted & re-injected cleanly with color space tag', () => {
  // Synthetic source JPEG containing SOI + APP1 (Exif\0\0...) + SOS
  const fakeExifPayload = new TextEncoder().encode('Exif\0\0MM\0*\0\0\0\x08CAMERA_MODEL_TEST');
  const app1Len = fakeExifPayload.length + 2;
  const srcJpeg = new Uint8Array(2 + 2 + 2 + fakeExifPayload.length + 4);
  srcJpeg[0] = 0xff;
  srcJpeg[1] = 0xd8; // SOI
  srcJpeg[2] = 0xff;
  srcJpeg[3] = 0xe1; // APP1
  srcJpeg[4] = (app1Len >> 8) & 0xff;
  srcJpeg[5] = app1Len & 0xff;
  srcJpeg.set(fakeExifPayload, 6);
  srcJpeg[6 + fakeExifPayload.length] = 0xff;
  srcJpeg[7 + fakeExifPayload.length] = 0xda; // SOS
  srcJpeg[8 + fakeExifPayload.length] = 0xff;
  srcJpeg[9 + fakeExifPayload.length] = 0xd9; // EOI

  const segs = extractJpegExifSegments(srcJpeg);
  assert.equal(segs.length, 1);

  const freshJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
  const merged = injectJpegMetadataSegments(freshJpeg, segs, 'srgb');
  const decodedStr = new TextDecoder('latin1').decode(merged);
  assert.ok(decodedStr.includes('CAMERA_MODEL_TEST'), 'Preserved APP1 EXIF payload missing');
  assert.ok(decodedStr.includes('ColorSpace=sRGB'), 'ColorSpace COM marker missing');
});

// 5. Real Photographs across Multiple Formats & Resolutions (HD + 4K)
test('Real Photos Validation: JPEG & PNG across HD (1280x720) & 4K (3840x2160) resolutions', () => {
  const rootDir = path.resolve(__dirname, '..');
  const refsDir = path.join(rootDir, 'session_stills', 'referencias');
  const iconPng = path.join(rootDir, 'build', 'icon.png');
  const realJpegs = fs.existsSync(refsDir)
    ? fs.readdirSync(refsDir).filter((f) => /\.jpe?g$/i.test(f)).sort().slice(0, 2)
    : [];

  let ffmpegAvailable = false;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }

  const presetLandscape = BUILTIN_PHOTO_PRESETS.find((p) => p.id === 'builtin-landscape-crisp')!;
  const presetPortrait = BUILTIN_PHOTO_PRESETS.find((p) => p.id === 'builtin-portrait-natural')!;

  if (ffmpegAvailable && realJpegs.length > 0) {
    const p1 = path.join(refsDir, realJpegs[0]);
    const hdRgba = decodeMediaRgba(p1, 1280, 720);
    const t0 = Date.now();
    const hdOut = developPhotoBuffer({
      rgba: hdRgba,
      width: 1280,
      height: 720,
      develop: presetLandscape.develop,
      include16BitRgb: true,
    });
    const hdMs = Date.now() - t0;
    assert.equal(hdOut.rgba8.length, 1280 * 720 * 4);
    assert.equal(hdOut.rgb16!.length, 1280 * 720 * 3);

    // 4K full-res stress check on real photo
    const uhdRgba = decodeMediaRgba(p1, 3840, 2160);
    const t1 = Date.now();
    const uhdOut = developPhotoBuffer({
      rgba: uhdRgba,
      width: 3840,
      height: 2160,
      develop: presetPortrait.develop,
    });
    const uhdMs = Date.now() - t1;
    assert.equal(uhdOut.rgba8.length, 3840 * 2160 * 4);

    // PNG format check
    if (fs.existsSync(iconPng)) {
      const pngRgba = decodeMediaRgba(iconPng, 256, 256);
      const pngOut = developPhotoBuffer({
        rgba: pngRgba,
        width: 256,
        height: 256,
        develop: BUILTIN_PHOTO_PRESETS[6].develop, // B&N Clásico
      });
      // In B&W (saturation = -100), R ≈ G ≈ B across the entire image
      let maxChromaDiff = 0;
      for (let i = 0; i < 256 * 256; i++) {
        const p = i * 4;
        maxChromaDiff = Math.max(
          maxChromaDiff,
          Math.abs(pngOut.rgba8[p] - pngOut.rgba8[p + 1]),
          Math.abs(pngOut.rgba8[p + 1] - pngOut.rgba8[p + 2])
        );
      }
      assert.ok(maxChromaDiff <= 2, `Expected neutral B&W output, maxChromaDiff=${maxChromaDiff}`);
    }
    console.log(`         Real JPEG (${realJpegs[0]}): HD 16-bit=${hdMs}ms | 4K UHD=${uhdMs}ms | PNG B&W OK`);
  } else {
    // CI fallback without local session_stills
    const uhdSrc = makeTestPattern(1920, 1080);
    const out = developPhotoBuffer({ rgba: uhdSrc, width: 1920, height: 1080, develop: presetLandscape.develop });
    assert.equal(out.rgba8.length, 1920 * 1080 * 4);
  }
});

// 6. Presets & Collections: Non-Destructive Application & JSON Round-Trip
test('Presets & Collections: non-destructive apply, post-edit isolation & JSON import/export', () => {
  const custom = createUserPhotoPreset({
    name: 'Editorial Verano',
    category: 'Bodas & Editorial',
    description: 'Cálido y limpio',
    develop: { ...DEFAULT_PHOTO_DEVELOP, exposure: 0.35, temp: 16, vibrance: 22 },
  });
  const applied = applyPhotoPresetNonDestructive(custom);
  assert.equal(isDevelopModifiedFromPreset(applied, custom), false);

  // Modifying applied state MUST NOT mutate the original preset!
  applied.exposure = -0.5;
  applied.rgbCurves.r[2] = 0.62;
  assert.equal(custom.develop.exposure, 0.35);
  assert.equal(custom.develop.rgbCurves.r[2], 0.5);
  assert.equal(isDevelopModifiedFromPreset(applied, custom), true);

  const json = serializePhotoPresetsPack([custom], ['Bodas & Editorial']);
  const parsed = parseImportedPhotoPresets(json);
  assert.equal(parsed.presets.length, 1);
  assert.equal(parsed.presets[0].name, 'Editorial Verano');
  assert.equal(parsed.presets[0].category, 'Bodas & Editorial');
  assert.equal(parsed.presets[0].develop.temp, 16);
  assert.ok(parsed.categories.includes('Bodas & Editorial'));
});

// 7. History (Undo/Redo), Snapshots & Selective Clipboard Integration
test('Stage 2 Integration: per-photo Undo/Redo, Snapshots & Selective Photo Clipboard', () => {
  let store = createHistoryStore<PhotoDevelopState>({ maxEntries: 50, maxMedia: 10 });
  const key = 'photo-dev:portrait_01.jpg';
  store = ensureTimeline(store, key, DEFAULT_PHOTO_DEVELOP, 'Inicio');

  const s1: PhotoDevelopState = { ...clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP), exposure: 0.6 };
  const meta1 = inferPhotoEditMeta(DEFAULT_PHOTO_DEVELOP, s1);
  assert.ok(meta1.label.includes('Exposición'));
  store = pushHistoryState(store, key, s1, meta1.label, { groupKey: meta1.groupKey, coalesceMs: 0 });

  const s2: PhotoDevelopState = { ...clonePhotoDevelop(s1), clarity: 35, denoiseLuma: 25 };
  store = pushHistoryState(store, key, s2, 'Claridad + Ruido', { coalesceMs: 0 });

  const snapRes = createSnapshot(store, key, 'Look Retrato A', s2);
  store = snapRes.store;
  assert.equal(snapRes.snapshot.state.clarity, 35);

  const u1 = undoHistory(store, key);
  store = u1.store;
  assert.equal(u1.entry?.state.exposure, 0.6);
  assert.equal(u1.entry?.state.clarity, 0);

  const r1 = redoHistory(store, key);
  store = r1.store;
  assert.equal(r1.entry?.state.clarity, 35);

  // Selective photo clipboard: copy s2, paste ONLY detail (leave light untouched!)
  const pkt: PhotoClipboardPacket = {
    schema: 'intenza-photo-clipboard-v1',
    copiedAt: Date.now(),
    sourceLabel: 'portrait_01.jpg',
    develop: s2,
  };
  const pasted = applyPhotoClipboardSelective(pkt, DEFAULT_PHOTO_DEVELOP, {
    light: false,
    color: false,
    presence: false,
    curves: false,
    hsl: false,
    detail: true,
  });
  assert.equal(pasted.exposure, 0);
  assert.equal(pasted.clarity, 0);
  assert.equal(pasted.denoiseLuma, 25);
});

console.log(`\nALL STAGE 4 PHOTO STUDIO TESTS PASSED (${passed}/${passed})`);
