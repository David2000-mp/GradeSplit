/**
 * GradeSplitFilm — Linear-Light 4-Level Bloom Pyramid Shaders (Apache-2.0)
 *
 * Uses Karis anti-flicker luminance weighting on level 0 downsample to eliminate
 * single-pixel specular firefly flickering during video playback, followed by
 * separable Gaussian downsample and 3x3 tent upsample accumulation.
 */

import { GLSL_COLOR_SPACE_LIB } from './common.glsl';

export const BLOOM_EXTRACT_KARIS_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uLinearTex;
uniform vec2 uSrcTexelSize;
uniform float uThreshold; // display-domain threshold [0.40..0.98]

in vec2 vUv;
out vec4 fragColor;

${GLSL_COLOR_SPACE_LIB}

vec3 extractSoftKnee(vec3 c, float tLin) {
  float Y = luma709(c);
  float knee = 0.12;
  float soft = clamp(Y - tLin + knee, 0.0, 2.0 * knee);
  soft = (soft * soft) / (4.0 * knee + 1e-5);
  float contrib = max(max(0.0, Y - tLin), soft);
  return c * (contrib / max(Y, 1e-5));
}

void main() {
  float tLin = pow(clamp(uThreshold, 0.1, 0.99), 2.4);
  vec2 h = uSrcTexelSize * 0.5;
  vec3 c0 = extractSoftKnee(max(texture(uLinearTex, vUv + vec2(-h.x, -h.y)).rgb, vec3(0.0)), tLin);
  vec3 c1 = extractSoftKnee(max(texture(uLinearTex, vUv + vec2( h.x, -h.y)).rgb, vec3(0.0)), tLin);
  vec3 c2 = extractSoftKnee(max(texture(uLinearTex, vUv + vec2(-h.x,  h.y)).rgb, vec3(0.0)), tLin);
  vec3 c3 = extractSoftKnee(max(texture(uLinearTex, vUv + vec2( h.x,  h.y)).rgb, vec3(0.0)), tLin);

  // Karis 2014 inverse-luminance weights prevent specular firefly flicker on video pans
  float w0 = 1.0 / (1.0 + luma709(c0));
  float w1 = 1.0 / (1.0 + luma709(c1));
  float w2 = 1.0 / (1.0 + luma709(c2));
  float w3 = 1.0 / (1.0 + luma709(c3));

  vec3 outC = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / max(w0 + w1 + w2 + w3, 1e-5);
  fragColor = vec4(outC, 1.0);
}
`;

export const BLOOM_DOWNSAMPLE_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uTex;
uniform vec2 uSrcTexelSize;

in vec2 vUv;
out vec4 fragColor;

// 9-tap tent downsample (energy conserving, zero checkerboard aliasing)
void main() {
  vec2 d = uSrcTexelSize;
  vec3 c = texture(uTex, vUv).rgb * 0.25;
  c += (texture(uTex, vUv + vec2(-d.x, 0.0)).rgb +
        texture(uTex, vUv + vec2( d.x, 0.0)).rgb +
        texture(uTex, vUv + vec2(0.0, -d.y)).rgb +
        texture(uTex, vUv + vec2(0.0,  d.y)).rgb) * 0.125;
  c += (texture(uTex, vUv + vec2(-d.x, -d.y)).rgb +
        texture(uTex, vUv + vec2( d.x, -d.y)).rgb +
        texture(uTex, vUv + vec2(-d.x,  d.y)).rgb +
        texture(uTex, vUv + vec2( d.x,  d.y)).rgb) * 0.0625;
  fragColor = vec4(c, 1.0);
}
`;

export const BLOOM_UPSAMPLE_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uLowTex;
uniform sampler2D uHighTex;
uniform vec2 uLowTexelSize;
uniform float uRadiusWeight; // [0.2..1.0] controls energy spread across mip levels

in vec2 vUv;
out vec4 fragColor;

// 3x3 tent filter upsample + energy-balanced accumulation with higher-res mip
void main() {
  vec2 d = uLowTexelSize * (0.75 + 0.65 * uRadiusWeight);
  vec3 up = texture(uLowTex, vUv).rgb * 4.0;
  up += (texture(uLowTex, vUv + vec2(-d.x, 0.0)).rgb +
         texture(uLowTex, vUv + vec2( d.x, 0.0)).rgb +
         texture(uLowTex, vUv + vec2(0.0, -d.y)).rgb +
         texture(uLowTex, vUv + vec2(0.0,  d.y)).rgb) * 2.0;
  up += (texture(uLowTex, vUv + vec2(-d.x, -d.y)).rgb +
         texture(uLowTex, vUv + vec2( d.x, -d.y)).rgb +
         texture(uLowTex, vUv + vec2(-d.x,  d.y)).rgb +
         texture(uLowTex, vUv + vec2( d.x,  d.y)).rgb);
  up *= (1.0 / 16.0);

  vec3 high = texture(uHighTex, vUv).rgb;
  fragColor = vec4(mix(high, high + up, clamp(uRadiusWeight, 0.15, 1.0)) * 0.65, 1.0);
}
`;
