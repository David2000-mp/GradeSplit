/**
 * GradeSplitFilm — Physical Lens Optics & Deterministic Film Damage Shader (Apache-2.0)
 *
 * Operates in linear RGBA16F space:
 *   - Radial Lateral Chromatic Aberration (R/B dispersion, crisp optical center)
 *   - Physical cos^4(theta) Optical Lens Vignette + Power Window offset
 *   - Optical Pro-Mist Diffusion (blending subtle half-res diffuse veil)
 *   - Deterministic PCG32 Gate Weave, Dust, Scratches, and Flicker
 */

import { GLSL_COLOR_SPACE_LIB, GLSL_PCG32_LIB } from './common.glsl';

export const OPTICS_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uLinearTex;
uniform sampler2D uDiffuseTex; // half-res bloom mip 0 for optional softFocus / Pro-Mist veil
uniform vec2 uResolution;

uniform float uChromaticAberration; // [0..1]
uniform float uSoftFocus;           // [0..1] optical diffusion

uniform int uVignetteEnabled;
uniform float uVignetteExposure;    // [-1.5..+0.5] EV
uniform float uVignetteRadius;      // [0.35..1.15]
uniform float uVignetteFeather;     // [0.15..1.0]
uniform vec2 uVignetteCenter;       // [0.2..0.8]

uniform int uDamageEnabled;
uniform float uDamageDust;
uniform float uDamageScratches;
uniform float uDamageFlicker;
uniform float uDamageGateWeave;
uniform float uDamageAging;

uniform uint uFrameIndex;
uniform uint uUserSeed;

in vec2 vUv;
out vec4 fragColor;

${GLSL_COLOR_SPACE_LIB}
${GLSL_PCG32_LIB}

void main() {
  vec2 uv = vUv;

  // 1. Deterministic PCG32 mechanical Gate Weave (sub-pixel frame jitter)
  if (uDamageEnabled == 1 && uDamageGateWeave > 0.001) {
    uint sWeave = pcg32_seed4(17u, 31u, uFrameIndex, uUserSeed ^ 0x517cc1b7u);
    float wx = (pcg32_float01(sWeave) - 0.5) * 0.0042 * uDamageGateWeave;
    float wy = (pcg32_float01(sWeave) - 0.5) * 0.0032 * uDamageGateWeave;
    uv = clamp(uv + vec2(wx, wy), vec2(0.001), vec2(0.999));
  }

  // 2. Radial Lateral Chromatic Aberration (zero blur at optical center, realistic edge dispersion)
  vec3 cLin;
  if (uChromaticAberration > 0.001) {
    vec2 d = uv - vec2(0.5);
    float r2 = dot(d, d);
    float k = uChromaticAberration * 0.018;
    vec2 uvR = clamp(uv - d * (k * r2), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(uv + d * (k * r2), vec2(0.0), vec2(1.0));
    cLin = vec3(
      texture(uLinearTex, uvR).r,
      texture(uLinearTex, uv).g,
      texture(uLinearTex, uvB).b
    );
  } else {
    cLin = texture(uLinearTex, uv).rgb;
  }
  cLin = max(cLin, vec3(0.0));

  // 3. Energy-conserving Optical Pro-Mist Diffusion (decoupled from Bloom, matching C++/CUDA OFX)
  if (uSoftFocus > 0.001) {
    vec3 diff = max(texture(uDiffuseTex, uv).rgb, vec3(0.0));
    float k = clamp(uSoftFocus, 0.0, 1.0) * 0.34;
    float hiBoost = 1.0 + clamp(luma709(diff) * 1.4, 0.0, 1.0) * 0.35;
    float blend = k * 0.55;
    cLin = max(vec3(0.0), cLin * (1.0 - blend) + diff * (blend * hiBoost));
  }

  // 4. Physical cos^4(theta) Lens Vignette / Power Window in linear exposure
  if (uVignetteEnabled == 1 && abs(uVignetteExposure) > 0.002) {
    float aspect = uResolution.x / max(1.0, uResolution.y);
    vec2 delta = (uv - uVignetteCenter) * vec2(aspect, 1.0);
    float dist = length(delta) / max(0.5, 0.5 * aspect);
    float feather = max(0.08, uVignetteFeather);
    float t = clamp((dist - uVignetteRadius * 0.65) / feather, 0.0, 1.0);
    // Physical cos^4(theta) falloff over [0 .. pi/3]
    float cosT = cos(t * 1.04719755);
    float falloff = 1.0 - (cosT * cosT * cosT * cosT);
    float gain = mix(1.0, exp2(uVignetteExposure), clamp(falloff * 1.0666, 0.0, 1.0));
    cLin *= gain;
  }

  // 5. Deterministic PCG32 Film Damage (Flicker, Dust, Scratches, Aging)
  if (uDamageEnabled == 1) {
    if (uDamageFlicker > 0.001) {
      uint sFlick = pcg32_seed4(99u, 13u, uFrameIndex, uUserSeed ^ 0x1b873593u);
      float fl = (pcg32_float01(sFlick) - 0.5) * 0.09 * uDamageFlicker;
      cLin *= exp2(fl);
    }
    if (uDamageDust > 0.001) {
      vec2 grid = floor(uv * vec2(84.0, 48.0));
      uint sDust = pcg32_seed4(uint(grid.x), uint(grid.y), uFrameIndex, uUserSeed ^ 0x4cf5ad43u);
      float r = pcg32_float01(sDust);
      if (r > 0.9965 - uDamageDust * 0.0045) {
        vec2 f = fract(uv * vec2(84.0, 48.0)) - 0.5;
        float speck = smoothstep(0.18, 0.02, length(f));
        float polarity = pcg32_float01(sDust) > 0.55 ? 1.0 : 0.0;
        cLin = mix(cLin, vec3(polarity * 0.85), speck * uDamageDust * 0.72);
      }
    }
    if (uDamageScratches > 0.001) {
      float col = floor(uv.x * 260.0);
      uint sScr = pcg32_seed4(uint(col), 7u, uFrameIndex / 2u, uUserSeed ^ 0x6c8e9cf5u);
      float r = pcg32_float01(sScr);
      if (r > 0.994 - uDamageScratches * 0.006) {
        float xDist = abs(fract(uv.x * 260.0) - 0.5);
        float line = smoothstep(0.20, 0.0, xDist) * (0.45 + 0.55 * sin(uv.y * 19.0 + float(uFrameIndex)));
        cLin = mix(cLin, cLin * 0.25 + vec3(0.55), clamp(line, 0.0, 1.0) * uDamageScratches * 0.42);
      }
    }
    if (uDamageAging > 0.001) {
      // Subtle warm vintage base density shift + lifted toe
      float a = uDamageAging;
      cLin = cLin * vec3(1.0 + 0.05 * a, 1.0 + 0.01 * a, 1.0 - 0.06 * a) + vec3(0.004 * a);
    }
  }

  fragColor = vec4(max(cLin, vec3(0.0)), 1.0);
}
`;
