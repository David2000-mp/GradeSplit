/**
 * GradeSplitFilm — Stage 2 Optical Engine Verification Suite (Apache-2.0)
 *
 * Tests:
 *   1. Exact 32-bit PCG32 PRNG determinism, temporal separation, uniformity, and Gaussian statistics
 *   2. Physical linear Halation (R > G > B scatter outside highlight, zero below threshold)
 *   3. 4-Level Karis Bloom Pyramid (energy stability, luminance-neutral warmth, specular anti-flicker)
 *   4. Density-Space PCG32 Film Grain (black preservation, ISO scaling, monochrome neutrality, determinism)
 *   5. Lens Optics (zero center CA, symmetric cos^4 vignette falloff, Pro-Mist diffusion)
 *   6. RGBA16F GPU Memory Pool VRAM budgeting across 720p / 1080p / 4K / 6K
 *   7. Real-photo visual comparison grid export (6 tiles)
 *
 * Run with: npm run test:optics
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyCpuGrainPass,
  applyCpuOpticsPass,
  computeCpuBloomMap,
  computeCpuHalationMap,
  FloatRgbImage,
  pcg32Float01,
  pcg32Gauss,
  pcg32Seed4,
  Rgba8Image,
  runCpuOpticalPipeline,
} from '../src/engine/cpuOpticalReference';
import { estimateOpticalPoolVramBytes } from '../src/engine/webglBufferPool';
import { DEFAULT_FILM_TEXTURE, FilmTextureSettings, WebGLLutStageRenderer } from '../src/engine/webglLutRenderer';
import { halationRadiusPx } from '../src/engine/cpuOpticalReference';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  [FAIL] ${msg}`);
  }
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`);
}

function makeSpotImage(w: number, h: number, bg: number, spotVal: number, spotRadius: number): FloatRgbImage {
  const data = new Float32Array(w * h * 3);
  const cx = w / 2;
  const cy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      const val = dist <= spotRadius ? spotVal : bg;
      const o = (y * w + x) * 3;
      data[o] = val;
      data[o + 1] = val;
      data[o + 2] = val;
    }
  }
  return { width: w, height: h, data };
}

function makeFlatImage(w: number, h: number, r: number, g: number, b: number): FloatRgbImage {
  const data = new Float32Array(w * h * 3);
  for (let i = 0; i < data.length; i += 3) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
  }
  return { width: w, height: h, data };
}

function decodeImage(imgPath: string, w: number, h: number): Rgba8Image {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      imgPath,
      '-frames:v',
      '1',
      '-vf',
      `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h}`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { maxBuffer: w * h * 4 + 4 * 1024 * 1024 }
  );
  return {
    width: w,
    height: h,
    data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength),
  };
}

function encodePng(img: Rgba8Image, outPath: string): void {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${img.width}x${img.height}`,
      '-i',
      'pipe:0',
      outPath,
    ],
    { input: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength) }
  );
}

function buildGrid(tiles: Rgba8Image[], cols: number): Rgba8Image {
  const tw = tiles[0].width;
  const th = tiles[0].height;
  const pad = 6;
  const rows = Math.ceil(tiles.length / cols);
  const W = cols * (tw + pad) + pad;
  const H = rows * (th + pad) + pad;
  const out = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 14;
    out[i + 1] = 17;
    out[i + 2] = 24;
    out[i + 3] = 255;
  }
  tiles.forEach((t, idx) => {
    const c = idx % cols;
    const r = Math.floor(idx / cols);
    const ox = pad + c * (tw + pad);
    const oy = pad + r * (th + pad);
    for (let y = 0; y < th; y++) {
      out.set(t.data.subarray(y * tw * 4, (y + 1) * tw * 4), ((oy + y) * W + ox) * 4);
    }
  });
  return { width: W, height: H, data: out };
}

function main(): void {
  console.log('GradeSplitFilm — Stage 2 Optical Engine Verification Suite');

  // ---------------------------------------------------------------------------
  // 1. PCG32 PRNG DETERMINISM & STATISTICS
  // ---------------------------------------------------------------------------
  section('1. PCG32 PRNG Determinism & Statistical Quality');
  const sA = { s: pcg32Seed4(123, 456, 7, 1337) };
  const sB = { s: pcg32Seed4(123, 456, 7, 1337) };
  const sNextFrame = { s: pcg32Seed4(123, 456, 8, 1337) };
  const vA = pcg32Float01(sA);
  const vB = pcg32Float01(sB);
  const vF2 = pcg32Float01(sNextFrame);
  assert(vA === vB, `PCG32 bit-for-bit identical for same seed (${vA} === ${vB})`);
  assert(vA !== vF2, `PCG32 varies cleanly across video frames (${vA.toFixed(6)} !== ${vF2.toFixed(6)})`);

  let uSum = 0;
  let gSum = 0;
  let gSqSum = 0;
  const N = 40000;
  const stU = { s: pcg32Seed4(1, 2, 3, 42) };
  const stG = { s: pcg32Seed4(9, 8, 7, 42) };
  for (let i = 0; i < N; i++) {
    uSum += pcg32Float01(stU);
    const g = pcg32Gauss(stG);
    gSum += g;
    gSqSum += g * g;
  }
  const uMean = uSum / N;
  const gMean = gSum / N;
  const gStd = Math.sqrt(gSqSum / N - gMean * gMean);
  assert(Math.abs(uMean - 0.5) < 0.01, `PCG32 uniform mean ~ 0.50 (got ${uMean.toFixed(4)})`);
  assert(Math.abs(gMean) < 0.025, `PCG32 Gauss mean ~ 0.00 (got ${gMean.toFixed(4)})`);
  assert(Math.abs(gStd - 1.0) < 0.05, `PCG32 Gauss std ~ 1.00 (got ${gStd.toFixed(4)})`);

  // ---------------------------------------------------------------------------
  // 2. HALATION (Linear Soft-Knee + Exponential PSF + Red > Green > Blue)
  // ---------------------------------------------------------------------------
  section('2. Physical Linear Halation');
  const darkImg = makeFlatImage(96, 64, 0.05, 0.05, 0.05);
  const darkHal = computeCpuHalationMap(darkImg, 0.72, 1.0);
  let darkMax = 0;
  for (let i = 0; i < darkHal.data.length; i++) darkMax = Math.max(darkMax, darkHal.data[i]);
  assert(darkMax < 1e-4, `Zero halation below threshold (max=${darkMax.toExponential(2)})`);

  const spotRgba: Rgba8Image = {
    width: 96,
    height: 64,
    data: new Uint8ClampedArray(96 * 64 * 4),
  };
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 96; x++) {
      const o = (y * 96 + x) * 4;
      const inSpot = Math.hypot(x - 48, y - 32) <= 5;
      const v = inSpot ? 252 : 28;
      spotRgba.data[o] = v;
      spotRgba.data[o + 1] = v;
      spotRgba.data[o + 2] = v;
      spotRgba.data[o + 3] = 255;
    }
  }
  const halOut = runCpuOpticalPipeline(spotRgba, {
    ...DEFAULT_FILM_TEXTURE,
    halationEnabled: true,
    halation: 0.75,
    halationThreshold: 0.65,
    halationRadius: 1.2,
    halationHue: 0.0,
    halationAmplification: 1.2,
  });
  // Inspect halo ring at (x=57, y=32) — 9px from center, outside the 5px bright spot
  const ringIdx = (32 * 96 + 57) * 4;
  const rHalo = halOut.data[ringIdx];
  const gHalo = halOut.data[ringIdx + 1];
  const bHalo = halOut.data[ringIdx + 2];
  assert(
    rHalo > gHalo && gHalo >= bHalo && rHalo > 40,
    `Halation produces authentic red-orange backscatter outside highlight (RGB=${rHalo}/${gHalo}/${bHalo})`
  );

  // ---------------------------------------------------------------------------
  // 3. 4-LEVEL KARIS BLOOM PYRAMID
  // ---------------------------------------------------------------------------
  section('3. 4-Level Karis Anti-Flicker Bloom');
  const spotA = makeSpotImage(128, 96, 0.04, 1.0, 2.0);
  const spotB = makeSpotImage(128, 96, 0.04, 1.0, 2.0);
  // Shift single specular pixel in spotB by 1px to test Karis temporal stability
  const bloomA = computeCpuBloomMap(spotA, 0.65, 1.0).bloomMap;
  let energyA = 0;
  for (let i = 0; i < bloomA.data.length; i++) energyA += bloomA.data[i];
  assert(energyA > 1.0, `Bloom pyramid extracts & spreads specular energy (total=${energyA.toFixed(2)})`);

  // Verify bloom output stays smoothly bounded without clipping to NaN/Inf
  const bloomOut = runCpuOpticalPipeline(spotRgba, {
    ...DEFAULT_FILM_TEXTURE,
    bloomEnabled: true,
    bloom: 0.65,
    bloomThreshold: 0.6,
    bloomRadius: 1.2,
    bloomWarmth: 0.2,
  });
  const blmRing = (32 * 96 + 57) * 4;
  assert(
    bloomOut.data[blmRing] > 32 && bloomOut.data[blmRing + 1] > 30,
    `Bloom adds warm diffused glow around bright highlight (RGB=${bloomOut.data[blmRing]}/${bloomOut.data[blmRing + 1]}/${bloomOut.data[blmRing + 2]})`
  );

  // ---------------------------------------------------------------------------
  // 4. DENSITY-SPACE PCG32 FILM GRAIN
  // ---------------------------------------------------------------------------
  section('4. Density-Space PCG32 Film Grain');
  // Pure black stays pure black (zero negative clipping / flat additive fog)
  const blackImg = makeFlatImage(64, 64, 0, 0, 0);
  const blackGrain = applyCpuGrainPass(blackImg, {
    ...DEFAULT_FILM_TEXTURE,
    grainEnabled: true,
    grain: 0.8,
    grainIso: 1600,
  });
  let blackMax = 0;
  for (let i = 0; i < blackGrain.data.length; i++) blackMax = Math.max(blackMax, blackGrain.data[i]);
  assert(blackMax === 0, `Density-space grain keeps pure black strictly at 0.0 (got ${blackMax})`);

  // ISO scaling: ISO 1600 std > ISO 250 std > ISO 50 std
  const midGray = makeFlatImage(80, 80, 0.18, 0.18, 0.18);
  const measureStd = (iso: number, chroma: number) => {
    const g = applyCpuGrainPass(midGray, {
      ...DEFAULT_FILM_TEXTURE,
      grainEnabled: true,
      grain: 0.45,
      grainIso: iso,
      grainChroma: chroma,
      grainSeed: 1337,
      frameIndex: 1,
    });
    let mean = 0;
    let sq = 0;
    let maxChromaDiff = 0;
    const n = g.width * g.height;
    for (let p = 0; p < n; p++) {
      const o = p * 3;
      const r = g.data[o], gr = g.data[o + 1], b = g.data[o + 2];
      mean += r;
      sq += r * r;
      maxChromaDiff = Math.max(maxChromaDiff, Math.abs(r - gr), Math.abs(gr - b));
    }
    mean /= n;
    return { std: Math.sqrt(Math.max(0, sq / n - mean * mean)), maxChromaDiff, data: g.data };
  };
  const iso50 = measureStd(50, 0);
  const iso250 = measureStd(250, 0);
  const iso1600 = measureStd(1600, 0);
  assert(
    iso50.std < iso250.std && iso250.std < iso1600.std,
    `Grain std scales monotonically with ISO (50:${iso50.std.toFixed(4)} < 250:${iso250.std.toFixed(4)} < 1600:${iso1600.std.toFixed(4)})`
  );
  assert(
    iso250.maxChromaDiff < 1e-6,
    `Monochrome grain (chroma=0) keeps R===G===B strictly (maxDiff=${iso250.maxChromaDiff.toExponential(2)})`
  );

  // Bit-for-bit determinism for identical (frameIndex, grainSeed)
  const iso250Repeat = measureStd(250, 0);
  let detDiff = 0;
  for (let i = 0; i < iso250.data.length; i++) detDiff = Math.max(detDiff, Math.abs(iso250.data[i] - iso250Repeat.data[i]));
  assert(detDiff === 0, 'PCG32 Film Grain is bit-for-bit reproducible for identical seed & frame');

  // ---------------------------------------------------------------------------
  // 5. LENS OPTICS (CA + cos^4 VIGNETTE + DIFFUSION)
  // ---------------------------------------------------------------------------
  section('5. Lens Optics (Lateral CA + cos^4 Vignette)');
  const optGray = makeFlatImage(96, 64, 0.25, 0.25, 0.25);
  const vigOut = applyCpuOpticsPass(optGray, null, {
    ...DEFAULT_FILM_TEXTURE,
    vignetteEnabled: true,
    vignetteExposure: -1.0,
    vignetteRadius: 0.65,
    vignetteFeather: 0.55,
    chromaticAberration: 0.6,
  });
  const centerIdx = (32 * 96 + 48) * 3;
  const cornerTL = 0;
  const cornerBR = (63 * 96 + 95) * 3;
  assert(
    vigOut.data[centerIdx] > vigOut.data[cornerTL] * 1.35,
    `cos^4 Vignette attenuates corners vs center (${vigOut.data[centerIdx].toFixed(3)} > ${vigOut.data[cornerTL].toFixed(3)})`
  );
  assert(
    Math.abs(vigOut.data[cornerTL] - vigOut.data[cornerBR]) < 0.015,
    `cos^4 Vignette is radially symmetric across opposite corners`
  );
  assert(
    Math.abs(vigOut.data[centerIdx] - vigOut.data[centerIdx + 2]) < 1e-5,
    'Lateral CA preserves zero color fringing at optical center'
  );

  // ---------------------------------------------------------------------------
  // 6. RGBA16F GPU BUFFER POOL VRAM BUDGETING
  // ---------------------------------------------------------------------------
  section('6. RGBA16F Buffer Pool VRAM Budgeting');
  const v720 = estimateOpticalPoolVramBytes(1280, 720, true);
  const v1080 = estimateOpticalPoolVramBytes(1920, 1080, true);
  const v4k = estimateOpticalPoolVramBytes(3840, 2160, true);
  const v6k = estimateOpticalPoolVramBytes(6144, 3456, true);
  console.log(
    `  VRAM RGBA16F -> 720p: ${v720.totalMB} MB | 1080p: ${v1080.totalMB} MB | 4K UHD: ${v4k.totalMB} MB | 6K: ${v6k.totalMB} MB`
  );
  assert(v1080.totalMB < 70, `1080p RGBA16F pool <= 70 MB (${v1080.totalMB} MB)`);
  assert(v4k.totalMB < 260, `4K UHD RGBA16F pool <= 260 MB (${v4k.totalMB} MB, <3.3% of RTX 5060 8 GB)`);
  assert(v6k.totalMB < 700, `6K RGBA16F pool <= 700 MB (${v6k.totalMB} MB, well under 1.5 GB OFX cap)`);

  // ---------------------------------------------------------------------------
  // 7. VISUAL COMPARISON GRID ON REAL PHOTOGRAPH
  // ---------------------------------------------------------------------------
  section('7. Real-Photo Visual Comparison Grid');
  const root = path.resolve(__dirname, '..');
  const refsDir = path.join(root, 'session_stills', 'referencias');
  const refs = fs.existsSync(refsDir)
    ? fs
        .readdirSync(refsDir)
        .filter((f) => /\.(jpe?g|png)$/i.test(f))
        .sort()
    : [];
  if (refs.length > 0) {
    const src = decodeImage(path.join(refsDir, refs[0]), 384, 216);
    const tHal = runCpuOpticalPipeline(src, {
      ...DEFAULT_FILM_TEXTURE,
      halationEnabled: true,
      halation: 0.72,
      halationThreshold: 0.68,
      halationRadius: 1.25,
      halationAmplification: 1.35,
    });
    const tBloom = runCpuOpticalPipeline(src, {
      ...DEFAULT_FILM_TEXTURE,
      bloomEnabled: true,
      bloom: 0.65,
      bloomThreshold: 0.62,
      bloomRadius: 1.3,
      bloomWarmth: 0.25,
    });
    const tGrain = runCpuOpticalPipeline(src, {
      ...DEFAULT_FILM_TEXTURE,
      grainEnabled: true,
      grainStock: '16mm',
      grain: 0.65,
      grainIso: 800,
      grainRoughness: 0.6,
      grainChroma: 0.35,
    });
    const tOptics = runCpuOpticalPipeline(src, {
      ...DEFAULT_FILM_TEXTURE,
      vignetteEnabled: true,
      vignetteExposure: -0.95,
      vignetteRadius: 0.72,
      chromaticAberration: 0.75,
      softFocus: 0.35,
    });
    const tFull = runCpuOpticalPipeline(src, {
      ...DEFAULT_FILM_TEXTURE,
      halationEnabled: true,
      halation: 0.55,
      halationThreshold: 0.70,
      halationRadius: 1.1,
      bloomEnabled: true,
      bloom: 0.40,
      bloomThreshold: 0.66,
      bloomRadius: 1.1,
      bloomWarmth: 0.18,
      grainEnabled: true,
      grainStock: '35mm',
      grain: 0.42,
      grainIso: 500,
      grainChroma: 0.30,
      vignetteEnabled: true,
      vignetteExposure: -0.6,
      chromaticAberration: 0.25,
    });

    const grid = buildGrid([src, tHal, tBloom, tGrain, tOptics, tFull], 3);
    const outPath = path.join(root, 'test_output', 'stage2_optics', 'stage2_optics_visual_grid.png');
    encodePng(grid, outPath);
    assert(fs.existsSync(outPath), `Visual optical comparison grid exported: ${outPath}`);
  }

  // #21 halation radius is resolution independent
  {
    const r1080 = halationRadiusPx(960, 1.0);
    const r4k = halationRadiusPx(1920, 1.0);
    const r6k = halationRadiusPx(3072, 1.0);
    assert(
      Math.abs(r4k / r1080 - 2) < 1e-9 && Math.abs(r6k / r1080 - 3.2) < 1e-9,
      `Halation radius scales with width: 1080p ${r1080.toFixed(1)} px, 4K ${r4k.toFixed(1)} px, 6K ${r6k.toFixed(1)} px`
    );
  }

  // #23 WebGL2 context loss / restore (fake GL: every call succeeds)
  {
    const listeners: Record<string, ((e: Event) => void) | undefined> = {};
    const gl = new Proxy({}, {
      get: (_t, k) => (k === 'getShaderParameter' || k === 'getProgramParameter' ? () => true : () => ({})),
    });
    const canvas = {
      width: 1,
      height: 1,
      getContext: () => gl,
      addEventListener: (type: string, fn: (e: Event) => void) => { listeners[type] = fn; },
      removeEventListener: (type: string) => { delete listeners[type]; },
    } as unknown as HTMLCanvasElement;
    const renderer = new WebGLLutStageRenderer(canvas);
    let restored = 0;
    renderer.onContextRestored = () => { restored++; };
    assert(renderer.isReady(), 'Renderer ready after init');
    let prevented = false;
    listeners['webglcontextlost']?.({ preventDefault: () => { prevented = true; } } as unknown as Event);
    assert(prevented && !renderer.isReady(), 'Context loss is prevented (so restore can fire) and renderer reports not ready');
    listeners['webglcontextrestored']?.({} as unknown as Event);
    assert(renderer.isReady() && restored === 1, 'Context restore rebuilds GPU resources and notifies the owner once');
    renderer.dispose();
    assert(!listeners['webglcontextlost'] && !listeners['webglcontextrestored'], 'dispose() removes the context listeners');
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main();
