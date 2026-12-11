/**
 * GradeSplitFilm — Multi-Pass WebGL2 RGBA16F Optical Engine (Apache-2.0)
 *
 * Orchestrates the 6-stage GPU optical pipeline:
 *   Pass 0: 3D LUT (33³ RGBA32F) -> Linear Light (RGBA16F full-res)
 *   Pass 1: Halation (Soft-Knee Extract + Dual-Scale Exponential Separable Blur H/V at W/2 x H/2)
 *   Pass 2: Bloom (Karis Anti-Flicker Extract + 4-Level Downsample + 3x3 Tent Upsample)
 *   Pass 3: Linear Combine (Halation + Bloom + Smooth Specular Shoulder)
 *   Pass 4: Lens Optics (Lateral CA + cos^4 Vignette + Pro-Mist Diffusion + PCG32 Gate Weave/Damage)
 *   Pass 5: Film Grain (Deterministic PCG32 Silver-Halide Clumping in Optical Density Space)
 *   Pass 6: Final Composite (Rec.709 2.4 Encode + A/B Split Wipe + 60 FPS OKLCh Semantic Masks)
 */

import { GpuMemoryStats, RenderTargetSlot, WebGLBufferPool } from './webglBufferPool';
import {
  FULLSCREEN_VERTEX_SHADER,
  FULLSCREEN_VERTEX_SHADER_FLIP_Y,
} from './shaders/common.glsl';
import {
  HALATION_BLUR_FRAGMENT,
  HALATION_EXTRACT_FRAGMENT,
} from './shaders/halation.glsl';
import {
  BLOOM_DOWNSAMPLE_FRAGMENT,
  BLOOM_EXTRACT_KARIS_FRAGMENT,
  BLOOM_UPSAMPLE_FRAGMENT,
} from './shaders/bloom.glsl';
import { GRAIN_FRAGMENT } from './shaders/grain.glsl';
import { OPTICS_FRAGMENT } from './shaders/optics.glsl';
import {
  BASE_LUT_TO_LINEAR_FRAGMENT,
  FINAL_COMPOSITE_FRAGMENT,
  LINEAR_COMBINE_HALATION_BLOOM_FRAGMENT,
} from './shaders/composite.glsl';
import { grainPitchForStock } from './cpuOpticalReference';
import type { FilmTextureSettings, SemanticMaskOverlayMode } from './webglLutRenderer';

function compileProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
  label: string
): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER)!;
  gl.shaderSource(vs, vsSource);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vs);
    gl.deleteShader(vs);
    throw new Error(`[OpticalPipeline:${label}:VS] ${log}`);
  }
  const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
  gl.shaderSource(fs, fsSource);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`[OpticalPipeline:${label}:FS] ${log}`);
  }
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[OpticalPipeline:${label}:LINK] ${log}`);
  }
  return prog;
}

export interface OpticalRenderParams {
  width: number;
  height: number;
  origTexture: WebGLTexture;
  refTexture: WebGLTexture;
  lutTexture: WebGLTexture;
  lutSize: number;
  hasLut: boolean;
  lutIntensity: number;
  compareMode: 0 | 1 | 2 | 3;
  splitPos: number;
  clipAspect: number;
  leftAspect: number;
  maskOverlay: SemanticMaskOverlayMode;
  filmTexture: FilmTextureSettings;
}

export class WebGLOpticalPipeline {
  private gl: WebGL2RenderingContext;
  private pool: WebGLBufferPool;
  private vao: WebGLVertexArrayObject;

  private progBaseLut: WebGLProgram;
  private progHalExtract: WebGLProgram;
  private progHalBlur: WebGLProgram;
  private progBloomExtract: WebGLProgram;
  private progBloomDown: WebGLProgram;
  private progBloomUp: WebGLProgram;
  private progCombine: WebGLProgram;
  private progOptics: WebGLProgram;
  private progGrain: WebGLProgram;
  private progComposite: WebGLProgram;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.pool = new WebGLBufferPool(gl);
    this.vao = gl.createVertexArray()!;

    // Pass 0 samples the uploaded HTML image/canvas (which is top-down), so flip Y once on ingest!
    this.progBaseLut = compileProgram(gl, FULLSCREEN_VERTEX_SHADER_FLIP_Y, BASE_LUT_TO_LINEAR_FRAGMENT, 'BaseLut');
    this.progHalExtract = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, HALATION_EXTRACT_FRAGMENT, 'HalExtract');
    this.progHalBlur = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, HALATION_BLUR_FRAGMENT, 'HalBlur');
    this.progBloomExtract = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, BLOOM_EXTRACT_KARIS_FRAGMENT, 'BloomExtract');
    this.progBloomDown = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, BLOOM_DOWNSAMPLE_FRAGMENT, 'BloomDown');
    this.progBloomUp = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, BLOOM_UPSAMPLE_FRAGMENT, 'BloomUp');
    this.progCombine = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, LINEAR_COMBINE_HALATION_BLOOM_FRAGMENT, 'Combine');
    this.progOptics = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, OPTICS_FRAGMENT, 'Optics');
    this.progGrain = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, GRAIN_FRAGMENT, 'Grain');
    this.progComposite = compileProgram(gl, FULLSCREEN_VERTEX_SHADER, FINAL_COMPOSITE_FRAGMENT, 'Composite');
  }

  public isFloat16Enabled(): boolean {
    return this.pool.isFloat16Enabled();
  }

  public getMemoryStats(): GpuMemoryStats {
    return this.pool.getMemoryStats();
  }

  private drawQuadTo(target: RenderTargetSlot | null, width: number, height: number): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
    gl.viewport(0, 0, target ? target.width : width, target ? target.height : height);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private bindTex2D(unit: number, tex: WebGLTexture): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  public render(params: OpticalRenderParams): void {
    const gl = this.gl;
    const { width, height, filmTexture: ft } = params;
    const w2 = Math.max(1, Math.floor(width / 2));
    const h2 = Math.max(1, Math.floor(height / 2));
    const w4 = Math.max(1, Math.floor(width / 4));
    const h4 = Math.max(1, Math.floor(height / 4));
    const w8 = Math.max(1, Math.floor(width / 8));
    const h8 = Math.max(1, Math.floor(height / 8));
    const w16 = Math.max(1, Math.floor(width / 16));
    const h16 = Math.max(1, Math.floor(height / 16));

    const pingA = this.pool.acquire('ping_full_a', width, height);
    const pingB = this.pool.acquire('ping_full_b', width, height);

    // =========================================================================
    // PASS 0: Source + 3D LUT (RGBA32F) -> Linear RGBA16F (pingA)
    // =========================================================================
    gl.useProgram(this.progBaseLut);
    this.bindTex2D(0, params.origTexture);
    gl.uniform1i(gl.getUniformLocation(this.progBaseLut, 'uImage'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, params.lutTexture);
    gl.uniform1i(gl.getUniformLocation(this.progBaseLut, 'uLut'), 1);
    gl.uniform1f(gl.getUniformLocation(this.progBaseLut, 'uLutSize'), params.lutSize);
    gl.uniform1f(gl.getUniformLocation(this.progBaseLut, 'uIntensity'), params.lutIntensity);
    gl.uniform1i(gl.getUniformLocation(this.progBaseLut, 'uHasLut'), params.hasLut ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.progBaseLut, 'uClipAspect'), params.clipAspect);
    gl.uniform1f(gl.getUniformLocation(this.progBaseLut, 'uCanvasAspect'), width / Math.max(1, height));
    this.drawQuadTo(pingA, width, height);

    let current = pingA;
    let spare = pingB;

    const halActive = ft.halationEnabled && ft.halation > 0.001;
    const bloomActive = ft.bloomEnabled && ft.bloom > 0.001;
    const softFocusActive = (ft.softFocus ?? 0) > 0.001;

    // =========================================================================
    // PASS 1: HALATION (Linear Soft-Knee + Dual-Scale Exponential Separable H/V)
    // =========================================================================
    let halTex: WebGLTexture = pingA.texture;
    if (halActive) {
      const halA = this.pool.acquire('halation_half_a', w2, h2);
      const halB = this.pool.acquire('halation_half_b', w2, h2);

      gl.useProgram(this.progHalExtract);
      this.bindTex2D(0, current.texture);
      gl.uniform1i(gl.getUniformLocation(this.progHalExtract, 'uLinearTex'), 0);
      gl.uniform1f(gl.getUniformLocation(this.progHalExtract, 'uThreshold'), ft.halationThreshold);
      gl.uniform1f(gl.getUniformLocation(this.progHalExtract, 'uKnee'), 0.08);
      this.drawQuadTo(halA, w2, h2);

      const radiusPx = Math.max(3, Math.min(28, w2 * 0.025)) * Math.max(0.1, ft.halationRadius);

      // Horizontal exponential PSF
      gl.useProgram(this.progHalBlur);
      this.bindTex2D(0, halA.texture);
      gl.uniform1i(gl.getUniformLocation(this.progHalBlur, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.progHalBlur, 'uTexelSize'), 1 / w2, 1 / h2);
      gl.uniform2f(gl.getUniformLocation(this.progHalBlur, 'uAxis'), 1, 0);
      gl.uniform1f(gl.getUniformLocation(this.progHalBlur, 'uRadiusPx'), radiusPx);
      this.drawQuadTo(halB, w2, h2);

      // Vertical exponential PSF
      this.bindTex2D(0, halB.texture);
      gl.uniform2f(gl.getUniformLocation(this.progHalBlur, 'uAxis'), 0, 1);
      this.drawQuadTo(halA, w2, h2);

      halTex = halA.texture;
    }

    // =========================================================================
    // PASS 2: BLOOM PYRAMID (Karis Extract + 4-Level Downsample + Tent Upsample)
    // =========================================================================
    let bloomTex: WebGLTexture = pingA.texture;
    if (bloomActive) {
      const mip0 = this.pool.acquire('bloom_mip_0', w2, h2);
      const mip1 = this.pool.acquire('bloom_mip_1', w4, h4);
      const mip2 = this.pool.acquire('bloom_mip_2', w8, h8);
      const mip3 = this.pool.acquire('bloom_mip_3', w16, h16);
      const up2 = this.pool.acquire('bloom_up_2', w8, h8);
      const up1 = this.pool.acquire('bloom_up_1', w4, h4);
      const up0 = this.pool.acquire('bloom_up_0', w2, h2);

      // 2A. Karis Anti-Flicker Soft-Knee Extract (Full -> W/2)
      gl.useProgram(this.progBloomExtract);
      this.bindTex2D(0, current.texture);
      gl.uniform1i(gl.getUniformLocation(this.progBloomExtract, 'uLinearTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.progBloomExtract, 'uSrcTexelSize'), 1 / width, 1 / height);
      gl.uniform1f(gl.getUniformLocation(this.progBloomExtract, 'uThreshold'), ft.bloomThreshold);
      this.drawQuadTo(mip0, w2, h2);

      if (bloomActive) {
        // 2B. Downsample pyramid W/2 -> W/4 -> W/8 -> W/16
        gl.useProgram(this.progBloomDown);
        gl.uniform1i(gl.getUniformLocation(this.progBloomDown, 'uTex'), 0);

        this.bindTex2D(0, mip0.texture);
        gl.uniform2f(gl.getUniformLocation(this.progBloomDown, 'uSrcTexelSize'), 1 / w2, 1 / h2);
        this.drawQuadTo(mip1, w4, h4);

        this.bindTex2D(0, mip1.texture);
        gl.uniform2f(gl.getUniformLocation(this.progBloomDown, 'uSrcTexelSize'), 1 / w4, 1 / h4);
        this.drawQuadTo(mip2, w8, h8);

        this.bindTex2D(0, mip2.texture);
        gl.uniform2f(gl.getUniformLocation(this.progBloomDown, 'uSrcTexelSize'), 1 / w8, 1 / h8);
        this.drawQuadTo(mip3, w16, h16);

        // 2C. Tent Upsample pyramid W/16 -> W/8 -> W/4 -> W/2
        const radiusWeight = Math.max(0.15, Math.min(1.0, ft.bloomRadius / 2.0));
        gl.useProgram(this.progBloomUp);
        gl.uniform1i(gl.getUniformLocation(this.progBloomUp, 'uLowTex'), 0);
        gl.uniform1i(gl.getUniformLocation(this.progBloomUp, 'uHighTex'), 1);
        gl.uniform1f(gl.getUniformLocation(this.progBloomUp, 'uRadiusWeight'), radiusWeight);

        this.bindTex2D(0, mip3.texture);
        this.bindTex2D(1, mip2.texture);
        gl.uniform2f(gl.getUniformLocation(this.progBloomUp, 'uLowTexelSize'), 1 / w16, 1 / h16);
        this.drawQuadTo(up2, w8, h8);

        this.bindTex2D(0, up2.texture);
        this.bindTex2D(1, mip1.texture);
        gl.uniform2f(gl.getUniformLocation(this.progBloomUp, 'uLowTexelSize'), 1 / w8, 1 / h8);
        this.drawQuadTo(up1, w4, h4);

        this.bindTex2D(0, up1.texture);
        this.bindTex2D(1, mip0.texture);
        gl.uniform2f(gl.getUniformLocation(this.progBloomUp, 'uLowTexelSize'), 1 / w4, 1 / h4);
        this.drawQuadTo(up0, w2, h2);

        bloomTex = up0.texture;
      }
    }

    // =========================================================================
    // PASS 3: LINEAR COMBINE (Halation + Bloom + Smooth Shoulder)
    // =========================================================================
    if (halActive || bloomActive) {
      gl.useProgram(this.progCombine);
      this.bindTex2D(0, current.texture);
      this.bindTex2D(1, halTex);
      this.bindTex2D(2, bloomTex);
      gl.uniform1i(gl.getUniformLocation(this.progCombine, 'uBaseLinearTex'), 0);
      gl.uniform1i(gl.getUniformLocation(this.progCombine, 'uHalationTex'), 1);
      gl.uniform1i(gl.getUniformLocation(this.progCombine, 'uBloomTex'), 2);

      gl.uniform1i(gl.getUniformLocation(this.progCombine, 'uHalationEnabled'), halActive ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.progCombine, 'uHalationAmount'), ft.halation);
      gl.uniform1f(gl.getUniformLocation(this.progCombine, 'uHalationHue'), ft.halationHue);
      gl.uniform1f(gl.getUniformLocation(this.progCombine, 'uHalationAmp'), ft.halationAmplification);

      gl.uniform1i(gl.getUniformLocation(this.progCombine, 'uBloomEnabled'), bloomActive ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.progCombine, 'uBloomAmount'), ft.bloom);
      gl.uniform1f(gl.getUniformLocation(this.progCombine, 'uBloomWarmth'), ft.bloomWarmth);

      this.drawQuadTo(spare, width, height);
      [current, spare] = [spare, current];
    }

    // =========================================================================
    // PASS 3B: DECOUPLED FULL-RANGE OPTICAL DIFFUSION (Pro-Mist, independent of Bloom)
    // =========================================================================
    let diffuseTex: WebGLTexture = current.texture;
    if (softFocusActive) {
      const diffA = this.pool.acquire('diffuse_half_a', w2, h2);
      const diffB = this.pool.acquire('diffuse_half_b', w2, h2);
      // Downsample full linear image (no highlight threshold gate) -> separable soft blur
      gl.useProgram(this.progBloomDown);
      this.bindTex2D(0, current.texture);
      gl.uniform1i(gl.getUniformLocation(this.progBloomDown, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.progBloomDown, 'uSrcTexelSize'), 1 / width, 1 / height);
      this.drawQuadTo(diffA, w2, h2);

      const diffRadius = Math.max(2.0, Math.min(10.0, w2 * 0.006));
      gl.useProgram(this.progHalBlur);
      this.bindTex2D(0, diffA.texture);
      gl.uniform1i(gl.getUniformLocation(this.progHalBlur, 'uTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.progHalBlur, 'uTexelSize'), 1 / w2, 1 / h2);
      gl.uniform2f(gl.getUniformLocation(this.progHalBlur, 'uAxis'), 1, 0);
      gl.uniform1f(gl.getUniformLocation(this.progHalBlur, 'uRadiusPx'), diffRadius);
      this.drawQuadTo(diffB, w2, h2);

      this.bindTex2D(0, diffB.texture);
      gl.uniform2f(gl.getUniformLocation(this.progHalBlur, 'uAxis'), 0, 1);
      this.drawQuadTo(diffA, w2, h2);
      diffuseTex = diffA.texture;
    }

    // =========================================================================
    // PASS 4: LENS OPTICS (CA + cos^4 Vignette + Diffusion + PCG32 Damage)
    // =========================================================================
    const ca = ft.chromaticAberration ?? 0;
    const opticsActive =
      ca > 0.001 ||
      softFocusActive ||
      (ft.vignetteEnabled && Math.abs(ft.vignetteExposure) > 0.002) ||
      ft.damageEnabled;

    const frameIdx = (ft.frameIndex >>> 0) || 1;
    const userSeed = (ft.grainSeed ?? 1337) >>> 0;

    if (opticsActive) {
      gl.useProgram(this.progOptics);
      this.bindTex2D(0, current.texture);
      this.bindTex2D(1, diffuseTex);
      gl.uniform1i(gl.getUniformLocation(this.progOptics, 'uLinearTex'), 0);
      gl.uniform1i(gl.getUniformLocation(this.progOptics, 'uDiffuseTex'), 1);
      gl.uniform2f(gl.getUniformLocation(this.progOptics, 'uResolution'), width, height);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uChromaticAberration'), ca);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uSoftFocus'), ft.softFocus ?? 0);

      gl.uniform1i(gl.getUniformLocation(this.progOptics, 'uVignetteEnabled'), ft.vignetteEnabled ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uVignetteExposure'), ft.vignetteExposure);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uVignetteRadius'), ft.vignetteRadius);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uVignetteFeather'), ft.vignetteFeather);
      gl.uniform2f(gl.getUniformLocation(this.progOptics, 'uVignetteCenter'), ft.vignetteCenterX, ft.vignetteCenterY);

      gl.uniform1i(gl.getUniformLocation(this.progOptics, 'uDamageEnabled'), ft.damageEnabled ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uDamageDust'), ft.damageDust);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uDamageScratches'), ft.damageScratches);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uDamageFlicker'), ft.damageFlicker);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uDamageGateWeave'), ft.damageGateWeave);
      gl.uniform1f(gl.getUniformLocation(this.progOptics, 'uDamageAging'), ft.damageAging);

      gl.uniform1ui(gl.getUniformLocation(this.progOptics, 'uFrameIndex'), frameIdx);
      gl.uniform1ui(gl.getUniformLocation(this.progOptics, 'uUserSeed'), userSeed);

      this.drawQuadTo(spare, width, height);
      [current, spare] = [spare, current];
    }

    // =========================================================================
    // PASS 5: FILM GRAIN PCG32 (Multi-Scale Density-Space Silver Halide)
    // =========================================================================
    if (ft.grainEnabled && ft.grain > 0.001) {
      gl.useProgram(this.progGrain);
      this.bindTex2D(0, current.texture);
      gl.uniform1i(gl.getUniformLocation(this.progGrain, 'uLinearTex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.progGrain, 'uResolution'), width, height);
      gl.uniform1i(gl.getUniformLocation(this.progGrain, 'uGrainEnabled'), 1);
      gl.uniform1f(gl.getUniformLocation(this.progGrain, 'uGrainAmount'), ft.grain);
      gl.uniform1f(
        gl.getUniformLocation(this.progGrain, 'uGrainPitchPx'),
        grainPitchForStock(ft.grainStock, ft.grainSize)
      );
      gl.uniform1f(gl.getUniformLocation(this.progGrain, 'uGrainRoughness'), ft.grainRoughness ?? 0.5);
      gl.uniform1f(gl.getUniformLocation(this.progGrain, 'uGrainChroma'), ft.grainChroma);
      gl.uniform1f(
        gl.getUniformLocation(this.progGrain, 'uGrainIsoScale'),
        Math.sqrt(Math.max(50, Math.min(3200, ft.grainIso ?? 250)) / 250)
      );
      gl.uniform3f(
        gl.getUniformLocation(this.progGrain, 'uGrainZones'),
        ft.grainShadows,
        ft.grainMidtones,
        ft.grainHighlights
      );
      gl.uniform1ui(gl.getUniformLocation(this.progGrain, 'uFrameIndex'), frameIdx);
      gl.uniform1ui(gl.getUniformLocation(this.progGrain, 'uUserSeed'), userSeed);

      this.drawQuadTo(spare, width, height);
      [current, spare] = [spare, current];
    }

    // =========================================================================
    // PASS 6: FINAL COMPOSITE (Rec.709 2.4 + A/B Split + OKLCh QC Masks) -> Canvas
    // =========================================================================
    const maskInt =
      params.maskOverlay === 'all'
        ? 1
        : params.maskOverlay === 'skin'
          ? 2
          : params.maskOverlay === 'vegetation'
            ? 3
            : params.maskOverlay === 'earth'
              ? 4
              : params.maskOverlay === 'shadows'
                ? 5
                : 0;

    gl.useProgram(this.progComposite);
    this.bindTex2D(0, params.origTexture);
    this.bindTex2D(1, params.refTexture);
    this.bindTex2D(2, current.texture);
    gl.uniform1i(gl.getUniformLocation(this.progComposite, 'uOrigImage'), 0);
    gl.uniform1i(gl.getUniformLocation(this.progComposite, 'uRefImage'), 1);
    gl.uniform1i(gl.getUniformLocation(this.progComposite, 'uGradedLinear'), 2);
    gl.uniform1i(gl.getUniformLocation(this.progComposite, 'uCompareMode'), params.compareMode);
    gl.uniform1f(gl.getUniformLocation(this.progComposite, 'uSplitPos'), params.splitPos);
    gl.uniform1f(gl.getUniformLocation(this.progComposite, 'uClipAspect'), params.clipAspect);
    gl.uniform1f(gl.getUniformLocation(this.progComposite, 'uLeftAspect'), params.leftAspect);
    gl.uniform1f(gl.getUniformLocation(this.progComposite, 'uCanvasAspect'), width / Math.max(1, height));
    gl.uniform1i(gl.getUniformLocation(this.progComposite, 'uMaskOverlay'), maskInt);

    this.drawQuadTo(null, width, height);
  }

  public dispose(): void {
    const gl = this.gl;
    this.pool.dispose();
    gl.deleteVertexArray(this.vao);
    for (const prog of [
      this.progBaseLut,
      this.progHalExtract,
      this.progHalBlur,
      this.progBloomExtract,
      this.progBloomDown,
      this.progBloomUp,
      this.progCombine,
      this.progOptics,
      this.progGrain,
      this.progComposite,
    ]) {
      gl.deleteProgram(prog);
    }
  }
}
