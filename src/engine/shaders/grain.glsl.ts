/**
 * GradeSplitFilm — Deterministic PCG32 Silver-Halide Film Grain Shader (Apache-2.0)
 *
 * Operates in linear exposure / optical density space (E_out = E_in * exp(deltaD))
 * using genuine 32-bit PCG32 PRNG keyed by (cellX, cellY, frameIndex, seed) so grain
 * is 100% deterministic across GPUs, frames, and CPU/OFX reference implementations.
 */

import { GLSL_COLOR_SPACE_LIB, GLSL_PCG32_LIB } from './common.glsl';

export const GRAIN_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uLinearTex;
uniform vec2 uResolution;
uniform int uGrainEnabled;
uniform float uGrainAmount;      // [0..1]
uniform float uGrainPitchPx;     // base crystal pitch in px (8mm=2.2, 16mm=1.55, 35mm=1.0, 65mm=0.68) * size
uniform float uGrainRoughness;   // [0..1] balance between fine crystal and coarse silver clumping
uniform float uGrainChroma;      // [0..1] 0=monochrome silver, 1=full dye cloud RGB variation
uniform float uGrainIsoScale;    // sqrt(iso / 250.0)
uniform vec3 uGrainZones;        // (shadows, midtones, highlights)
uniform uint uFrameIndex;
uniform uint uUserSeed;

in vec2 vUv;
out vec4 fragColor;

${GLSL_COLOR_SPACE_LIB}
${GLSL_PCG32_LIB}

// Smooth bilinear Hermite crystal cluster sample using exact PCG32 integer lattice
float sampleClusterLattice(vec2 coord, uint frameIdx, uint seedSalt) {
  vec2 i0 = floor(coord);
  vec2 f = fract(coord);
  vec2 u = f * f * (3.0 - 2.0 * f);

  uint x0 = uint(max(0.0, i0.x));
  uint y0 = uint(max(0.0, i0.y));
  uint x1 = x0 + 1u;
  uint y1 = y0 + 1u;

  uint s00 = pcg32_seed4(x0, y0, frameIdx, seedSalt);
  uint s10 = pcg32_seed4(x1, y0, frameIdx, seedSalt);
  uint s01 = pcg32_seed4(x0, y1, frameIdx, seedSalt);
  uint s11 = pcg32_seed4(x1, y1, frameIdx, seedSalt);

  float g00 = pcg32_gauss(s00);
  float g10 = pcg32_gauss(s10);
  float g01 = pcg32_gauss(s01);
  float g11 = pcg32_gauss(s11);

  return mix(mix(g00, g10, u.x), mix(g01, g11, u.x), u.y);
}

void main() {
  vec3 cLin = max(texture(uLinearTex, vUv).rgb, vec3(0.0));
  if (uGrainEnabled == 0 || uGrainAmount <= 0.001) {
    fragColor = vec4(cLin, 1.0);
    return;
  }

  vec2 px = vUv * uResolution;
  // Resolution-independent physical gauge pitch (normalized to 1080p reference height, matching C++/CUDA OFX)
  float resScale = max(0.5, uResolution.y / 1080.0);
  float pitch = max(0.5, uGrainPitchPx * resScale);
  vec2 fineCoord = px / pitch;
  vec2 coarseCoord = px / (pitch * 2.15);

  // Multi-scale monochrome silver-halide clumping
  float gFine = sampleClusterLattice(fineCoord, uFrameIndex, uUserSeed ^ 0x9e3779b9u);
  float gCoarse = sampleClusterLattice(coarseCoord, uFrameIndex, uUserSeed ^ 0x85ebca6bu);
  float wCoarse = mix(0.28, 0.58, clamp(uGrainRoughness, 0.0, 1.0));
  float gMono = (gFine * (1.0 - wCoarse) + gCoarse * wCoarse) * 1.18;

  vec3 gVec = vec3(gMono);
  if (uGrainChroma > 0.001) {
    // Dye cloud chromatic variation uses independent PCG32 channel salts at slightly coarser scale
    vec2 dyeCoord = px / (pitch * 1.35);
    float gR = sampleClusterLattice(dyeCoord, uFrameIndex, uUserSeed ^ 0xc2b2ae35u);
    float gG = sampleClusterLattice(dyeCoord, uFrameIndex, uUserSeed ^ 0x27d4eb2fu);
    float gB = sampleClusterLattice(dyeCoord, uFrameIndex, uUserSeed ^ 0x165667b1u);
    vec3 gChroma = vec3(gR, gG, gB) - vec3((gR + gG + gB) * 0.3333333);
    gVec = vec3(gMono) + gChroma * (uGrainChroma * 0.72);
  }

  // Perceptual luminance bell-curve (in display-gamma space so zones match photographic stops)
  float yDisp = pow(clamp(luma709(cLin), 0.0, 1.0), 1.0 / 2.4);
  float wSh = (1.0 - yDisp) * (1.0 - yDisp) * sqrt(max(yDisp, 0.0)) * 2.2 * uGrainZones.x;
  float wMid = 4.0 * yDisp * (1.0 - yDisp) * uGrainZones.y;
  float wHi = yDisp * yDisp * sqrt(max(1.0 - yDisp, 0.0)) * 2.0 * uGrainZones.z;
  float zoneMod = clamp(wSh + wMid + wHi, 0.0, 1.35);

  // Multiplicative density-space grain (E_out = E_in * exp(deltaD)): zero negative clipping!
  float sigma = uGrainAmount * uGrainIsoScale * zoneMod * 0.14;
  vec3 deltaD = clamp(gVec * sigma, vec3(-0.65), vec3(0.65));
  vec3 outLin = cLin * exp(deltaD);

  fragColor = vec4(max(outLin, vec3(0.0)), 1.0);
}
`;
