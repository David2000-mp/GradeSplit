/**
 * GradeSplitFilm — Physical Linear-Light Halation Shaders (Apache-2.0)
 *
 * Pass 1A: Soft-knee highlight extraction in linear light preserving source chromaticity.
 * Pass 1B: Separable dual-scale exponential PSF (tight core + wide scatter halo) H/V at W/2 x H/2.
 */

import { GLSL_COLOR_SPACE_LIB } from './common.glsl';

export const HALATION_EXTRACT_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uLinearTex;
uniform float uThreshold; // display-domain threshold [0.35..0.98], converted to linear inside
uniform float uKnee;      // soft knee width (default 0.08)

in vec2 vUv;
out vec4 fragColor;

${GLSL_COLOR_SPACE_LIB}

void main() {
  vec3 c = max(texture(uLinearTex, vUv).rgb, vec3(0.0));
  float Y = luma709(c);
  float tLin = pow(clamp(uThreshold, 0.05, 0.99), 2.4);
  float k = max(0.01, uKnee);
  float gate = smoothstep(tLin - k, tLin + k, Y);
  float excess = max(0.0, Y - tLin * 0.85);
  float scale = (gate * excess) / max(Y, 1e-5);
  fragColor = vec4(c * scale, 1.0);
}
`;

export const HALATION_BLUR_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uTex;
uniform vec2 uTexelSize; // (1/w, 1/h) of the half-res halation buffer
uniform vec2 uAxis;      // (1,0) for horizontal, (0,1) for vertical
uniform float uRadiusPx; // radius in half-res pixels [2..32]

in vec2 vUv;
out vec4 fragColor;

void main() {
  float sigma1 = max(0.8, uRadiusPx * 0.35);
  float sigma2 = max(1.8, uRadiusPx * 1.0);
  // 41-tap symmetric separable dual-scale exponential PSF (stride <= 1.5 texels -> zero discrete rings!)
  float stride = max(1.0, uRadiusPx / 14.0);

  vec3 acc = texture(uTex, vUv).rgb;
  float wSum = 1.0;

  for (int i = 1; i <= 20; i++) {
    float d = float(i) * stride;
    float w = 0.55 * exp(-d / sigma1) + 0.45 * exp(-d / sigma2);
    vec2 off = uAxis * uTexelSize * d;
    acc += (texture(uTex, vUv + off).rgb + texture(uTex, vUv - off).rgb) * w;
    wSum += 2.0 * w;
  }

  fragColor = vec4(acc / wSum, 1.0);
}
`;
