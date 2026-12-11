/**
 * GradeSplitFilm — Pass 0 (Exact Sakamoto Tetrahedral 3D LUT -> Linear RGBA16F)
 *                  & Pass 6 (Final Composite + A/B Split + 60 FPS OKLCh Semantic Masks) (Apache-2.0)
 *
 * Uses exact 6-tetrahedra texelFetch on RGBA32F 3D LUTs (zero dependency on OES_texture_float_linear,
 * exact parity with DaVinci Resolve) and matches WebGLLutStageRenderer compareMode 0|1|2|3 & coverUv.
 */

import { GLSL_COLOR_SPACE_LIB } from './common.glsl';

export const BASE_LUT_TO_LINEAR_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;

uniform sampler2D uImage;
uniform sampler3D uLut;
uniform float uLutSize;
uniform float uIntensity;
uniform int uHasLut;
uniform float uClipAspect;
uniform float uCanvasAspect;

in vec2 vUv;
out vec4 fragColor;

${GLSL_COLOR_SPACE_LIB}

vec2 coverUv(vec2 uv, float imgAspect, float boxAspect) {
  if (imgAspect > boxAspect) {
    float scale = boxAspect / imgAspect;
    return vec2((uv.x - 0.5) * scale + 0.5, uv.y);
  } else {
    float scale = imgAspect / boxAspect;
    return vec2(uv.x, (uv.y - 0.5) * scale + 0.5);
  }
}

vec3 fetchLut(ivec3 idx) {
  return texelFetch(uLut, idx, 0).rgb;
}

vec3 sampleLutTetrahedral(vec3 c) {
  vec3 cc = clamp(c, 0.0, 1.0);
  float maxIdx = uLutSize - 1.0;
  vec3 pos = cc * maxIdx;
  ivec3 i0 = ivec3(floor(pos));
  ivec3 i1 = min(i0 + ivec3(1), ivec3(int(maxIdx)));
  vec3 f = pos - vec3(i0);

  vec3 c000 = fetchLut(ivec3(i0.x, i0.y, i0.z));
  vec3 c111 = fetchLut(ivec3(i1.x, i1.y, i1.z));

  if (f.x >= f.y) {
    if (f.y >= f.z) {
      vec3 c100 = fetchLut(ivec3(i1.x, i0.y, i0.z));
      vec3 c110 = fetchLut(ivec3(i1.x, i1.y, i0.z));
      return c000 + (c100 - c000) * f.x + (c110 - c100) * f.y + (c111 - c110) * f.z;
    } else if (f.x >= f.z) {
      vec3 c100 = fetchLut(ivec3(i1.x, i0.y, i0.z));
      vec3 c101 = fetchLut(ivec3(i1.x, i0.y, i1.z));
      return c000 + (c100 - c000) * f.x + (c111 - c101) * f.y + (c101 - c100) * f.z;
    } else {
      vec3 c001 = fetchLut(ivec3(i0.x, i0.y, i1.z));
      vec3 c101 = fetchLut(ivec3(i1.x, i0.y, i1.z));
      return c000 + (c101 - c001) * f.x + (c111 - c101) * f.y + (c001 - c000) * f.z;
    }
  } else {
    if (f.z >= f.y) {
      vec3 c001 = fetchLut(ivec3(i0.x, i0.y, i1.z));
      vec3 c011 = fetchLut(ivec3(i0.x, i1.y, i1.z));
      return c000 + (c111 - c011) * f.x + (c011 - c001) * f.y + (c001 - c000) * f.z;
    } else if (f.z >= f.x) {
      vec3 c010 = fetchLut(ivec3(i0.x, i1.y, i0.z));
      vec3 c011 = fetchLut(ivec3(i0.x, i1.y, i1.z));
      return c000 + (c111 - c011) * f.x + (c010 - c000) * f.y + (c011 - c010) * f.z;
    } else {
      vec3 c010 = fetchLut(ivec3(i0.x, i1.y, i0.z));
      vec3 c110 = fetchLut(ivec3(i1.x, i1.y, i0.z));
      return c000 + (c110 - c010) * f.x + (c010 - c000) * f.y + (c111 - c110) * f.z;
    }
  }
}

void main() {
  vec2 clipUv = clamp(coverUv(vUv, uClipAspect, uCanvasAspect), 0.0, 1.0);
  vec3 orig = clamp(texture(uImage, clipUv).rgb, 0.0, 1.0);
  vec3 graded = orig;
  if (uHasLut == 1) {
    vec3 lutColor = sampleLutTetrahedral(orig);
    graded = mix(orig, lutColor, clamp(uIntensity, 0.0, 1.0));
  }
  vec3 lin = display709ToLinear(graded);
  fragColor = vec4(lin, 1.0);
}
`;

export const LINEAR_COMBINE_HALATION_BLOOM_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uBaseLinearTex;
uniform sampler2D uHalationTex;
uniform sampler2D uBloomTex;

uniform int uHalationEnabled;
uniform float uHalationAmount;
uniform float uHalationHue;
uniform float uHalationAmp;

uniform int uBloomEnabled;
uniform float uBloomAmount;
uniform float uBloomWarmth;

in vec2 vUv;
out vec4 fragColor;

void main() {
  vec3 cLin = max(texture(uBaseLinearTex, vUv).rgb, vec3(0.0));

  if (uHalationEnabled == 1 && uHalationAmount > 0.001) {
    vec3 h = max(texture(uHalationTex, vUv).rgb, vec3(0.0));
    vec3 spectral = vec3(
      1.0,
      clamp(0.26 + uHalationHue * 0.35, 0.06, 0.62),
      clamp(0.04 + uHalationHue * 0.08, 0.0, 0.16)
    );
    float hEnergy = 0.45 * h.r + 0.40 * h.g + 0.15 * h.b;
    vec3 halAdd = mix(vec3(hEnergy), h, 0.35) * spectral * (uHalationAmount * uHalationAmp * 0.85);
    cLin += halAdd;
  }

  if (uBloomEnabled == 1 && uBloomAmount > 0.001) {
    vec3 b = max(texture(uBloomTex, vUv).rgb, vec3(0.0));
    vec3 tint = vec3(
      1.0 + 0.18 * uBloomWarmth,
      1.0 + 0.04 * uBloomWarmth,
      1.0 - 0.18 * uBloomWarmth
    );
    float normL = max(0.2, 0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b);
    tint /= normL;
    cLin += b * tint * (uBloomAmount * 0.68);
  }

  vec3 excess = max(cLin - vec3(0.90), vec3(0.0));
  vec3 rolled = vec3(0.90) + vec3(0.10) * (excess / (excess + vec3(0.10)));
  vec3 safeLin = min(cLin, vec3(0.90)) + step(vec3(0.90), cLin) * (rolled - vec3(0.90));

  fragColor = vec4(max(safeLin, vec3(0.0)), 1.0);
}
`;

export const FINAL_COMPOSITE_FRAGMENT = `#version 300 es
precision highp float;

uniform sampler2D uOrigImage;
uniform sampler2D uRefImage;
uniform sampler2D uGradedLinear;
uniform int uCompareMode; // 0=split orig|graded, 1=split ref|graded, 2=graded only, 3=orig only
uniform float uSplitPos;
uniform float uClipAspect;
uniform float uLeftAspect;
uniform float uCanvasAspect;
uniform int uMaskOverlay; // 0=off, 1=all, 2=skin, 3=veg, 4=earth, 5=shadows

in vec2 vUv;
out vec4 fragColor;

${GLSL_COLOR_SPACE_LIB}

vec2 coverUv(vec2 uv, float imgAspect, float boxAspect) {
  if (imgAspect > boxAspect) {
    float scale = boxAspect / imgAspect;
    return vec2((uv.x - 0.5) * scale + 0.5, uv.y);
  } else {
    float scale = imgAspect / boxAspect;
    return vec2(uv.x, (uv.y - 0.5) * scale + 0.5);
  }
}

vec3 srgbToOklab(vec3 c) {
  vec3 lin = vec3(
    c.r <= 0.04045 ? c.r / 12.92 : pow((c.r + 0.055) / 1.055, 2.4),
    c.g <= 0.04045 ? c.g / 12.92 : pow((c.g + 0.055) / 1.055, 2.4),
    c.b <= 0.04045 ? c.b / 12.92 : pow((c.b + 0.055) / 1.055, 2.4)
  );
  float l = 0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b;
  float m = 0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b;
  float s = 0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b;
  float l_ = pow(max(0.0, l), 1.0 / 3.0);
  float m_ = pow(max(0.0, m), 1.0 / 3.0);
  float s_ = pow(max(0.0, s), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

float gaussGpu(float x, float sigma) {
  float t = x / sigma;
  return exp(-0.5 * t * t);
}

float angDiffDeg(float a, float b) {
  float d = abs(a - b);
  return d > 180.0 ? 360.0 - d : d;
}

vec3 applySemanticMaskOverlay(vec3 rgb, int mode) {
  if (mode == 0) return rgb;
  vec3 lab = srgbToOklab(rgb);
  float L = lab.x;
  float C = length(lab.yz);
  float h = degrees(atan(lab.z, lab.y));
  if (h < 0.0) h += 360.0;

  float skinW = gaussGpu(angDiffDeg(h, 44.0), 13.5)
    * clamp((C - 0.024) / 0.025, 0.0, 1.0) * clamp((0.175 - C) / 0.045, 0.0, 1.0)
    * clamp((L - 0.26) / 0.12, 0.0, 1.0) * clamp((0.88 - L) / 0.12, 0.0, 1.0);
  float vegW = gaussGpu(angDiffDeg(h, 136.0), 22.0)
    * clamp((C - 0.025) / 0.028, 0.0, 1.0)
    * clamp((L - 0.12) / 0.10, 0.0, 1.0) * clamp((0.88 - L) / 0.14, 0.0, 1.0);
  float earthW = gaussGpu(angDiffDeg(h, 68.0), 17.0)
    * clamp((C - 0.018) / 0.022, 0.0, 1.0) * clamp((0.155 - C) / 0.045, 0.0, 1.0)
    * clamp((L - 0.14) / 0.10, 0.0, 1.0) * clamp((0.68 - L) / 0.14, 0.0, 1.0)
    * (1.0 - skinW * 0.72);
  float shW = L < 0.36 ? pow(clamp((0.36 - L) / 0.30, 0.0, 1.0), 1.4) : 0.0;

  vec3 base = vec3(luma709(rgb) * 0.42);
  vec3 colSkin = vec3(1.0, 0.38, 0.44);
  vec3 colVeg = vec3(0.18, 0.90, 0.48);
  vec3 colEarth = vec3(0.96, 0.68, 0.24);
  vec3 colSh = vec3(0.26, 0.56, 1.0);

  if (mode == 2) return mix(base, mix(rgb, colSkin, 0.72), smoothstep(0.08, 0.65, skinW));
  if (mode == 3) return mix(base, mix(rgb, colVeg, 0.72), smoothstep(0.08, 0.65, vegW));
  if (mode == 4) return mix(base, mix(rgb, colEarth, 0.72), smoothstep(0.08, 0.65, earthW));
  if (mode == 5) return mix(base, mix(rgb, colSh, 0.72), smoothstep(0.12, 0.70, shW));

  vec3 acc = base;
  acc = mix(acc, colSh, smoothstep(0.18, 0.75, shW) * 0.52);
  acc = mix(acc, colEarth, smoothstep(0.15, 0.65, earthW) * 0.72);
  acc = mix(acc, colVeg, smoothstep(0.15, 0.65, vegW) * 0.78);
  acc = mix(acc, colSkin, smoothstep(0.15, 0.65, skinW) * 0.85);
  return clamp(acc, 0.0, 1.0);
}

void main() {
  vec2 uvTopDown = vec2(vUv.x, 1.0 - vUv.y);
  vec2 clipUv = clamp(coverUv(uvTopDown, uClipAspect, uCanvasAspect), 0.0, 1.0);
  vec3 orig = clamp(texture(uOrigImage, clipUv).rgb, 0.0, 1.0);

  if (uCompareMode == 3) {
    fragColor = vec4(orig, 1.0);
    return;
  }

  vec3 graded = applySemanticMaskOverlay(linearToDisplay709(texture(uGradedLinear, vUv).rgb), uMaskOverlay);

  if (uCompareMode == 2) {
    fragColor = vec4(graded, 1.0);
    return;
  }

  if (abs(vUv.x - uSplitPos) < 0.0012) {
    fragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  if (vUv.x < uSplitPos) {
    if (uCompareMode == 1) {
      vec2 leftUv = clamp(coverUv(uvTopDown, uLeftAspect, uCanvasAspect), 0.0, 1.0);
      fragColor = vec4(texture(uRefImage, leftUv).rgb, 1.0);
    } else {
      fragColor = vec4(orig, 1.0);
    }
  } else {
    fragColor = vec4(graded, 1.0);
  }
}
`;
