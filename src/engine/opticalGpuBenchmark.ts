/**
 * GradeSplitFilm — Live WebGL2 RGBA16F GPU Benchmark & GPU-vs-CPU Parity Harness (Apache-2.0)
 *
 * Runs directly on the host GPU (WebGL2) to measure real render times (ms / FPS),
 * real RGBA16F VRAM pool footprint, shader compile cleanliness, and GPU readback
 * parity against the deterministic CPU reference (cpuOpticalReference.ts).
 */

import { WebGLOpticalPipeline } from './webglOpticalPipeline';
import {
  Rgba8Image,
  runCpuOpticalPipeline,
} from './cpuOpticalReference';
import { DEFAULT_FILM_TEXTURE, FilmTextureSettings } from './webglLutRenderer';

export interface ResolutionBenchResult {
  label: string;
  width: number;
  height: number;
  pixelFormat: 'RGBA16F' | 'RGBA8';
  avgFrameMs: number;
  estimatedFps: number;
  vramMB: number;
  targets: number;
}

export interface GpuParityResult {
  width: number;
  height: number;
  mae: number;
  rmse: number;
  maxPixelDiff255: number;
}

export interface OpticalGpuBenchmarkReport {
  gpuRenderer: string;
  pixelFormat: 'RGBA16F' | 'RGBA8';
  resolutions: ResolutionBenchResult[];
  parity: {
    halation: GpuParityResult;
    bloom: GpuParityResult;
    grain: GpuParityResult;
    optics: GpuParityResult;
    fullStack: GpuParityResult;
  };
}

function makeTestPatternRgba(w: number, h: number): Rgba8Image {
  const data = new Uint8ClampedArray(w * h * 4);
  const cx = w * 0.65;
  const cy = h * 0.42;
  const spotR = Math.min(w, h) * 0.08;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= spotR) {
        data[o] = 250;
        data[o + 1] = 248;
        data[o + 2] = 242;
      } else {
        // Smooth skin/landscape gradient
        const u = x / w;
        const v = y / h;
        data[o] = Math.round(32 + u * 130);
        data[o + 1] = Math.round(28 + v * 115);
        data[o + 2] = Math.round(26 + (1 - u) * 90);
      }
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

function createTex2DFromRgba(gl: WebGL2RenderingContext, img: Rgba8Image): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
  return tex;
}

function createIdentityLut3D(gl: WebGL2RenderingContext): WebGLTexture {
  const size = 2;
  const data = new Float32Array(size * size * size * 4);
  let p = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        data[p++] = r;
        data[p++] = g;
        data[p++] = b;
        data[p++] = 1;
      }
    }
  }
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA32F, size, size, size, 0, gl.RGBA, gl.FLOAT, data);
  return tex;
}

function compareGpuVsCpu(gpuBottomUp: Uint8Array, cpuTopDown: Rgba8Image): GpuParityResult {
  const { width: w, height: h, data: cpu } = cpuTopDown;
  let absSum = 0;
  let sqSum = 0;
  let maxDiff = 0;
  const n = w * h;
  for (let y = 0; y < h; y++) {
    const gy = h - 1 - y; // WebGL readPixels is bottom-up
    for (let x = 0; x < w; x++) {
      const ci = (y * w + x) * 4;
      const gi = (gy * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const diff = Math.abs(gpuBottomUp[gi + c] - cpu[ci + c]);
        absSum += diff / 255;
        sqSum += (diff / 255) * (diff / 255);
        if (diff > maxDiff) maxDiff = diff;
      }
    }
  }
  return {
    width: w,
    height: h,
    mae: +(absSum / (n * 3)).toFixed(5),
    rmse: +Math.sqrt(sqSum / (n * 3)).toFixed(5),
    maxPixelDiff255: maxDiff,
  };
}

export function runOpticalGpuBenchmark(): OpticalGpuBenchmarkReport {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 144;
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    throw new Error('WebGL2 context unavailable');
  }

  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpuRenderer = dbg
    ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));

  const pipeline = new WebGLOpticalPipeline(gl);
  const lutTex = createIdentityLut3D(gl);

  const fullFt: FilmTextureSettings = {
    ...DEFAULT_FILM_TEXTURE,
    halationEnabled: true,
    halation: 0.55,
    halationThreshold: 0.68,
    halationRadius: 1.1,
    bloomEnabled: true,
    bloom: 0.42,
    bloomThreshold: 0.65,
    bloomRadius: 1.15,
    bloomWarmth: 0.2,
    grainEnabled: true,
    grainStock: '35mm',
    grain: 0.35,
    grainIso: 400,
    grainChroma: 0.25,
    vignetteEnabled: true,
    vignetteExposure: -0.65,
    chromaticAberration: 0.35,
    softFocus: 0.2,
    frameIndex: 1,
  };

  // 1. Parity Check at 256x144 (exact readPixels vs CPU float32 reference)
  const pW = 256;
  const pH = 144;
  canvas.width = pW;
  canvas.height = pH;
  const testImg = makeTestPatternRgba(pW, pH);
  const origTex = createTex2DFromRgba(gl, testImg);

  const runParityCase = (ft: FilmTextureSettings): GpuParityResult => {
    pipeline.render({
      width: pW,
      height: pH,
      origTexture: origTex,
      refTexture: origTex,
      lutTexture: lutTex,
      lutSize: 2,
      hasLut: false,
      lutIntensity: 1,
      compareMode: 2,
      splitPos: 0.5,
      clipAspect: pW / pH,
      leftAspect: pW / pH,
      maskOverlay: 'off',
      filmTexture: ft,
    });
    gl.finish();
    const gpuBuf = new Uint8Array(pW * pH * 4);
    gl.readPixels(0, 0, pW, pH, gl.RGBA, gl.UNSIGNED_BYTE, gpuBuf);
    const cpuRef = runCpuOpticalPipeline(testImg, ft);
    return compareGpuVsCpu(gpuBuf, cpuRef);
  };

  const parity = {
    halation: runParityCase({ ...DEFAULT_FILM_TEXTURE, halationEnabled: true, halation: 0.6, halationThreshold: 0.68, halationRadius: 1.0 }),
    bloom: runParityCase({ ...DEFAULT_FILM_TEXTURE, bloomEnabled: true, bloom: 0.5, bloomThreshold: 0.62, bloomRadius: 1.1, bloomWarmth: 0.15 }),
    grain: runParityCase({ ...DEFAULT_FILM_TEXTURE, grainEnabled: true, grain: 0.4, grainIso: 400, grainChroma: 0.25, grainSeed: 1337, frameIndex: 1 }),
    optics: runParityCase({ ...DEFAULT_FILM_TEXTURE, vignetteEnabled: true, vignetteExposure: -0.7, chromaticAberration: 0.4 }),
    fullStack: runParityCase(fullFt),
  };

  // 2. Real GPU Resolution Benchmarks (720p, 1080p, 4K UHD) with gl.finish() timing
  const resList: Array<[string, number, number, number]> = [
    ['720p (1280x720)', 1280, 720, 20],
    ['1080p (1920x1080)', 1920, 1080, 15],
    ['4K UHD (3840x2160)', 3840, 2160, 8],
  ];
  const resolutions: ResolutionBenchResult[] = [];

  for (const [label, w, h, iters] of resList) {
    canvas.width = w;
    canvas.height = h;
    // Warmup frame allocates RGBA16F pool at this resolution
    pipeline.render({
      width: w,
      height: h,
      origTexture: origTex,
      refTexture: origTex,
      lutTexture: lutTex,
      lutSize: 2,
      hasLut: false,
      lutIntensity: 1,
      compareMode: 2,
      splitPos: 0.5,
      clipAspect: w / h,
      leftAspect: w / h,
      maskOverlay: 'off',
      filmTexture: fullFt,
    });
    gl.finish();
    const syncPx = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPx);

    const t0 = performance.now();
    for (let i = 0; i < iters; i++) {
      pipeline.render({
        width: w,
        height: h,
        origTexture: origTex,
        refTexture: origTex,
        lutTexture: lutTex,
        lutSize: 2,
        hasLut: false,
        lutIntensity: 1,
        compareMode: 2,
        splitPos: 0.5,
        clipAspect: w / h,
        leftAspect: w / h,
        maskOverlay: 'off',
        filmTexture: { ...fullFt, frameIndex: i + 1 },
      });
    }
    gl.finish();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, syncPx);
    const elapsed = performance.now() - t0;
    const avgMs = elapsed / iters;
    const mem = pipeline.getMemoryStats();
    resolutions.push({
      label,
      width: w,
      height: h,
      pixelFormat: mem.pixelFormat,
      avgFrameMs: +avgMs.toFixed(2),
      estimatedFps: +(1000 / Math.max(0.05, avgMs)).toFixed(1),
      vramMB: mem.totalMB,
      targets: mem.targetCount,
    });
  }

  const pixelFormat = pipeline.isFloat16Enabled() ? 'RGBA16F' : 'RGBA8';
  gl.deleteTexture(origTex);
  gl.deleteTexture(lutTex);
  pipeline.dispose();

  return {
    gpuRenderer,
    pixelFormat,
    resolutions,
    parity,
  };
}
