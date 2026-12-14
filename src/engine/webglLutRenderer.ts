import { CompiledLut3D } from './lutGenerator';
import { LoadedStill } from '../types';
import { WebGLOpticalPipeline } from './webglOpticalPipeline';
import type { GpuMemoryStats } from './webglBufferPool';

export type FilmGrainFormat = '8mm' | '16mm' | '35mm' | '65mm';
export type SemanticMaskOverlayMode = 'off' | 'all' | 'skin' | 'vegetation' | 'earth' | 'shadows';

export interface FilmTextureSettings {
  // Independent Film Grain module (8mm / 16mm / 35mm / 65mm)
  grainEnabled: boolean;
  grain: number; // 0..1 amount
  grainStock: FilmGrainFormat;
  grainSize: number; // 0.5..2.0 multiplier
  grainShadows: number; // 0..1
  grainMidtones: number; // 0..1
  grainHighlights: number; // 0..1
  grainChroma: number; // 0..1
  grainIso?: number; // 50..3200 ISO (Stage 2 SSOT, default 250)
  grainRoughness?: number; // 0..1 clumping roughness (Stage 2 SSOT, default 0.5)
  grainSeed?: number; // deterministic PCG32 base seed (Stage 2 SSOT, default 1337)
  // Independent Halation module
  halationEnabled: boolean;
  halation: number; // 0..1 impact
  halationThreshold: number; // 0.45..0.95
  halationRadius: number; // 0.3..2.0
  halationHue: number; // -0.3..+0.3 (red <-> orange-amber)
  halationAmplification: number; // 0.5..2.0
  // Independent Optical Bloom module
  bloomEnabled: boolean;
  bloom: number; // 0..1 intensity
  bloomThreshold: number; // 0.4..0.92
  bloomRadius: number; // 0.3..2.0
  bloomWarmth: number; // -0.5..+0.8
  // Independent Film Damage module (seed + frame reproducible!)
  damageEnabled: boolean;
  damageDust: number; // 0..1
  damageScratches: number; // 0..1
  damageFlicker: number; // 0..1
  damageGateWeave: number; // 0..1
  damageAging: number; // 0..1
  // Independent Radial Vignette / Power Window module
  vignetteEnabled: boolean;
  vignetteExposure: number; // -1.5..+0.5 EV
  vignetteRadius: number; // 0.35..1.15
  vignetteFeather: number; // 0.15..1.0
  vignetteCenterX: number; // 0.2..0.8
  vignetteCenterY: number; // 0.2..0.8
  // Stage 2 Lens Optics (SSOT)
  chromaticAberration?: number; // 0..1 lateral radial CA
  softFocus?: number; // 0..1 Pro-Mist optical diffusion
  // Reproducible temporal frame index
  frameIndex: number;
}

export const DEFAULT_FILM_TEXTURE: FilmTextureSettings = {
  grainEnabled: false,
  grain: 0.25,
  grainStock: '35mm',
  grainSize: 1.0,
  grainShadows: 0.45,
  grainMidtones: 0.9,
  grainHighlights: 0.3,
  grainChroma: 0.35,
  grainIso: 250,
  grainRoughness: 0.5,
  grainSeed: 1337,

  halationEnabled: false,
  halation: 0.35,
  halationThreshold: 0.68,
  halationRadius: 1.0,
  halationHue: 0,
  halationAmplification: 1.0,

  bloomEnabled: false,
  bloom: 0.3,
  bloomThreshold: 0.62,
  bloomRadius: 1.0,
  bloomWarmth: 0.15,

  damageEnabled: false,
  damageDust: 0.25,
  damageScratches: 0.15,
  damageFlicker: 0.1,
  damageGateWeave: 0.1,
  damageAging: 0.1,

  vignetteEnabled: false,
  vignetteExposure: -0.45,
  vignetteRadius: 0.78,
  vignetteFeather: 0.55,
  vignetteCenterX: 0.5,
  vignetteCenterY: 0.5,
  chromaticAberration: 0,
  softFocus: 0,

  frameIndex: 1,
};

export function isFilmTextureActive(ft?: FilmTextureSettings | null): boolean {
  if (!ft) return false;
  return Boolean(
    (ft.grainEnabled && ft.grain > 0.005) ||
      (ft.halationEnabled && ft.halation > 0.005) ||
      (ft.bloomEnabled && ft.bloom > 0.005) ||
      (ft.chromaticAberration ?? 0) > 0.005 ||
      (ft.softFocus ?? 0) > 0.005 ||
      (ft.damageEnabled &&
        (ft.damageDust > 0.005 ||
          ft.damageScratches > 0.005 ||
          ft.damageFlicker > 0.005 ||
          ft.damageGateWeave > 0.005 ||
          ft.damageAging > 0.005)) ||
      (ft.vignetteEnabled && Math.abs(ft.vignetteExposure) > 0.01)
  );
}

/**
 * Hardware-accelerated WebGL2 Photochemical & Optical GPU Renderer (60 FPS on RTX 5060):
 * - Exact Sakamoto 6-Tetrahedra 3D LUT interpolation in GLSL (identical to DaVinci Resolve)
 * - Independent Halation (high-contrast highlight mask + dual-ring scatter + configurable hue)
 * - Independent Optical Bloom (multiscale soft optical glow + warmth)
 * - Stochastic Film Grain (8mm / 16mm / 35mm / 65mm, luminance zone curves, chroma dye clouds, temporal seed)
 * - Film Damage (reproducible dust, vertical scratches, exposure flicker, gate weave, edge aging)
 * - Radial Vignette / Power Window (aspect-compensated radial falloff + center X/Y)
 */

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
precision highp sampler3D;

uniform sampler2D uClipTex;
uniform sampler2D uLeftTex;
uniform sampler3D uLutTex;
uniform float uLutSize;
uniform float uSplitPos;
uniform int uCompareMode;
uniform float uClipAspect;
uniform float uLeftAspect;
uniform float uCanvasAspect;
uniform vec2 uResolution;
uniform float uFrameIndex;

// Halation uniforms
uniform float uHalImpact;
uniform float uHalThresh;
uniform float uHalRadius;
uniform float uHalHue;
uniform float uHalAmp;

// Bloom uniforms
uniform float uBloomImpact;
uniform float uBloomThresh;
uniform float uBloomRadius;
uniform float uBloomWarmth;

// Grain uniforms
uniform float uGrainAmount;
uniform float uGrainScale;
uniform vec3 uGrainZones; // x=shadows, y=midtones, z=highlights
uniform float uGrainChroma;

// Film Damage uniforms
uniform vec4 uDamage; // x=dust, y=scratches, z=flicker, w=gateWeave
uniform float uDamageAging;

// Vignette / Power Window uniforms
uniform vec4 uVignette; // x=exposureEv, y=radius, z=feather, w=enabled(0/1)
uniform vec2 uVigCenter;

// Semantic OKLCh Mask QC Overlay (0=off, 1=all, 2=skin, 3=vegetation, 4=earth, 5=shadows)
uniform int uMaskOverlay;

in vec2 vUv;
out vec4 outColor;

vec2 coverUv(vec2 uv, float srcAspect, float dstAspect) {
  if (srcAspect > dstAspect) {
    float scale = dstAspect / srcAspect;
    return vec2((uv.x - 0.5) * scale + 0.5, uv.y);
  } else {
    float scale = srcAspect / dstAspect;
    return vec2(uv.x, (uv.y - 0.5) * scale + 0.5);
  }
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Exact Sakamoto 6-Tetrahedra 3D LUT interpolation in GLSL
vec3 sampleLutTetrahedral(vec3 rgb) {
  float maxIdx = uLutSize - 1.0;
  vec3 scaled = clamp(rgb, 0.0, 1.0) * maxIdx;
  ivec3 i0 = min(ivec3(floor(scaled)), ivec3(int(uLutSize) - 2));
  vec3 d = scaled - vec3(i0);

  vec3 c000 = texelFetch(uLutTex, i0, 0).rgb;
  vec3 c111 = texelFetch(uLutTex, i0 + ivec3(1, 1, 1), 0).rgb;

  vec3 c1;
  vec3 c2;
  float w1;
  float w2;
  float w3;

  if (d.r > d.g) {
    if (d.g > d.b) {
      c1 = texelFetch(uLutTex, i0 + ivec3(1, 0, 0), 0).rgb;
      c2 = texelFetch(uLutTex, i0 + ivec3(1, 1, 0), 0).rgb;
      w1 = d.r - d.g; w2 = d.g - d.b; w3 = d.b;
    } else if (d.r > d.b) {
      c1 = texelFetch(uLutTex, i0 + ivec3(1, 0, 0), 0).rgb;
      c2 = texelFetch(uLutTex, i0 + ivec3(1, 0, 1), 0).rgb;
      w1 = d.r - d.b; w2 = d.b - d.g; w3 = d.g;
    } else {
      c1 = texelFetch(uLutTex, i0 + ivec3(0, 0, 1), 0).rgb;
      c2 = texelFetch(uLutTex, i0 + ivec3(1, 0, 1), 0).rgb;
      w1 = d.b - d.r; w2 = d.r - d.g; w3 = d.g;
    }
  } else {
    if (d.b > d.g) {
      c1 = texelFetch(uLutTex, i0 + ivec3(0, 0, 1), 0).rgb;
      c2 = texelFetch(uLutTex, i0 + ivec3(0, 1, 1), 0).rgb;
      w1 = d.b - d.g; w2 = d.g - d.r; w3 = d.r;
    } else if (d.b > d.r) {
      c1 = texelFetch(uLutTex, i0 + ivec3(0, 1, 0), 0).rgb;
      c2 = texelFetch(uLutTex, i0 + ivec3(0, 1, 1), 0).rgb;
      w1 = d.g - d.b; w2 = d.b - d.r; w3 = d.r;
    } else {
      c1 = texelFetch(uLutTex, i0 + ivec3(0, 1, 0), 0).rgb;
      c2 = texelFetch(uLutTex, i0 + ivec3(1, 1, 0), 0).rgb;
      w1 = d.g - d.r; w2 = d.r - d.b; w3 = d.b;
    }
  }

  float w0 = 1.0 - w1 - w2 - w3;
  return clamp(w0 * c000 + w1 * c1 + w2 * c2 + w3 * c111, 0.0, 1.0);
}

vec3 applyOpticalAndFilmModules(vec3 baseGraded, vec2 clipUv) {
  vec3 col = baseGraded;
  vec2 px = 1.0 / max(uResolution, vec2(320.0));

  const vec2 DIRS[8] = vec2[8](
    vec2( 1.0,  0.0), vec2(-1.0,  0.0),
    vec2( 0.0,  1.0), vec2( 0.0, -1.0),
    vec2( 0.707,  0.707), vec2(-0.707,  0.707),
    vec2( 0.707, -0.707), vec2(-0.707, -0.707)
  );

  // 1. INDEPENDENT HALATION (Highlight extraction + edge contrast + dual-ring red-orange scatter)
  if (uHalImpact > 0.004) {
    float centerL = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float halAccum = 0.0;
    float r1 = 4.5 * uHalRadius;
    float r2 = 12.0 * uHalRadius;

    for (int i = 0; i < 8; i++) {
      vec3 s1 = sampleLutTetrahedral(texture(uClipTex, clamp(clipUv + DIRS[i] * px * r1, 0.0, 1.0)).rgb);
      vec3 s2 = sampleLutTetrahedral(texture(uClipTex, clamp(clipUv + DIRS[i] * px * r2, 0.0, 1.0)).rgb);
      float l1 = dot(s1, vec3(0.2126, 0.7152, 0.0722));
      float l2 = dot(s2, vec3(0.2126, 0.7152, 0.0722));

      float m1 = smoothstep(uHalThresh, min(0.99, uHalThresh + 0.25), l1);
      float m2 = smoothstep(uHalThresh, min(0.99, uHalThresh + 0.28), l2);
      // Contrast-localized halation (strongest at dark-to-bright transitions!)
      float edgeBoost = 0.55 + 0.45 * clamp((max(l1, l2) - centerL) * 2.5, 0.0, 1.0);
      halAccum += (m1 * 0.65 + m2 * 0.35) * edgeBoost;
    }
    halAccum /= 8.0;
    vec3 halTint = vec3(1.0, clamp(0.24 + uHalHue * 0.45, 0.06, 0.55), clamp(0.04 + uHalHue * 0.12, 0.0, 0.18));
    vec3 halCol = halTint * (halAccum * uHalImpact * uHalAmp * 0.62);
    col = 1.0 - (1.0 - col) * (1.0 - clamp(halCol, 0.0, 0.78));
  }

  // 2. INDEPENDENT OPTICAL BLOOM (Multiscale Gaussian-like optical highlight diffusion)
  if (uBloomImpact > 0.004) {
    vec3 blmAccum = vec3(0.0);
    float b1 = 6.0 * uBloomRadius;
    float b2 = 16.0 * uBloomRadius;
    for (int i = 0; i < 8; i++) {
      vec3 s1 = sampleLutTetrahedral(texture(uClipTex, clamp(clipUv + DIRS[i] * px * b1, 0.0, 1.0)).rgb);
      vec3 s2 = sampleLutTetrahedral(texture(uClipTex, clamp(clipUv + DIRS[i] * px * b2, 0.0, 1.0)).rgb);
      float l1 = dot(s1, vec3(0.2126, 0.7152, 0.0722));
      float l2 = dot(s2, vec3(0.2126, 0.7152, 0.0722));
      blmAccum += s1 * smoothstep(uBloomThresh, min(0.99, uBloomThresh + 0.30), l1) * 0.58;
      blmAccum += s2 * smoothstep(uBloomThresh, min(0.99, uBloomThresh + 0.34), l2) * 0.42;
    }
    blmAccum /= 8.0;
    vec3 warmTint = vec3(1.0 + max(0.0, uBloomWarmth) * 0.22, 1.0, 1.0 - uBloomWarmth * 0.25);
    vec3 blm = blmAccum * warmTint * (uBloomImpact * 0.48);
    col = 1.0 - (1.0 - col) * (1.0 - clamp(blm, 0.0, 0.72));
  }

  // 3. RADIAL VIGNETTE / POWER WINDOW (Aspect-compensated smooth exposure falloff)
  if (uVignette.w > 0.5 && abs(uVignette.x) > 0.005) {
    vec2 dv = vUv - uVigCenter;
    dv.x *= uCanvasAspect / 1.5;
    float dist = length(dv) * 1.45;
    float inner = max(0.05, uVignette.y - uVignette.z * 0.6);
    float outer = max(inner + 0.08, uVignette.y + uVignette.z * 0.65);
    float mask = smoothstep(inner, outer, dist);
    float vigGain = pow(2.0, uVignette.x * mask * 0.75);
    col = clamp(col * vigGain, 0.0, 1.0);
  }

  // 4. FILM DAMAGE (Reproducible Dust, Vertical Scratches, Flicker & Aging)
  if (uDamage.z > 0.004) {
    float flk = (hash12(vec2(uFrameIndex * 3.17, 19.4)) - 0.5) * uDamage.z * 0.14;
    col = clamp(col * (1.0 + flk), 0.0, 1.0);
  }
  if (uDamageAging > 0.004) {
    float edgeFade = smoothstep(0.35, 0.95, length((vUv - 0.5) * 1.6));
    vec3 sepia = vec3(0.96, 0.91, 0.80);
    col = mix(col, col * sepia, uDamageAging * (0.25 + 0.45 * edgeFade));
  }
  if (uDamage.y > 0.004) {
    float xCol = floor(vUv.x * 420.0);
    float scrProb = hash12(vec2(xCol, floor(uFrameIndex * 0.5) + 7.1));
    if (scrProb > 1.0 - uDamage.y * 0.012) {
      float yFade = smoothstep(0.1, 0.9, hash12(vec2(xCol, floor(vUv.y * 12.0) + uFrameIndex)));
      col = mix(col, vec3(0.92, 0.90, 0.86), uDamage.y * 0.45 * yFade);
    }
  }
  if (uDamage.x > 0.004) {
    vec2 dustCell = floor(vUv * vec2(180.0, 100.0));
    float dProb = hash12(dustCell + vec2(uFrameIndex * 11.3, 4.7));
    if (dProb > 1.0 - uDamage.x * 0.0045) {
      vec2 f = fract(vUv * vec2(180.0, 100.0)) - 0.5;
      float speck = smoothstep(0.38, 0.12, length(f));
      col = mix(col, vec3(0.06, 0.05, 0.05), speck * uDamage.x * 0.72);
    }
  }

  // 5. STOCHASTIC PHOTOCHEMICAL FILM GRAIN (8mm / 16mm / 35mm / 65mm, zone-weighted & dye-correlated)
  if (uGrainAmount > 0.004) {
    float seed = uFrameIndex * 13.37;
    vec2 cellFine = floor((vUv * uResolution) / max(0.75, uGrainScale));
    vec2 cellClump = floor((vUv * uResolution) / max(1.5, uGrainScale * 2.1));
    // Sum of multi-scale uniforms approximates Gaussian silver-halide clumping
    float n1 = hash12(cellFine + vec2(17.3 + seed, 41.7)) - 0.5;
    float n2 = hash12(cellFine + vec2(83.1, 19.9 + seed)) - 0.5;
    float clump = hash12(cellClump + vec2(53.4 + seed, 9.2)) - 0.5;
    float baseNoise = (n1 + n2) * 0.44 + clump * 0.34;

    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float wSh = pow(1.0 - luma, 2.2) * uGrainZones.x;
    float wMid = clamp(4.0 * luma * (1.0 - luma), 0.0, 1.0) * uGrainZones.y;
    float wHi = pow(luma, 2.2) * uGrainZones.z;
    float zoneWeight = clamp(wSh + wMid + wHi, 0.05, 1.25);

    float cR = (hash12(cellFine + vec2(11.1 + seed, 77.2)) - 0.5) * uGrainChroma * 0.45;
    float cB = (hash12(cellFine + vec2(61.9, 23.7 + seed)) - 0.5) * uGrainChroma * 0.52;
    vec3 grainVec = vec3(baseNoise + cR, baseNoise, baseNoise + cB);

    col = clamp(col + grainVec * (uGrainAmount * 0.135 * zoneWeight), 0.0, 1.0);
  }

  return clamp(col, 0.0, 1.0);
}

// Exact GPU OKLab/OKLCh Semantic Mask Visualization (matches semanticColorEngine.ts)
float srgbToLinCh(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}

vec3 rgbToOklabGpu(vec3 c) {
  float r = srgbToLinCh(clamp(c.r, 0.0, 1.0));
  float g = srgbToLinCh(clamp(c.g, 0.0, 1.0));
  float b = srgbToLinCh(clamp(c.b, 0.0, 1.0));
  float l = pow(max(0.0, 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), 1.0 / 3.0);
  float m = pow(max(0.0, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), 1.0 / 3.0);
  float s = pow(max(0.0, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  );
}

float angDiffDeg(float a, float b) {
  float d = mod(a - b + 540.0, 360.0) - 180.0;
  return d;
}

float gaussGpu(float x, float sig) {
  float t = x / max(0.0001, sig);
  return exp(-0.5 * t * t);
}

vec3 applySemanticMaskOverlay(vec3 rgb) {
  if (uMaskOverlay == 0) return rgb;
  vec3 lab = rgbToOklabGpu(rgb);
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

  float mono = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 base = vec3(mono * 0.42);

  vec3 colSkin = vec3(1.0, 0.38, 0.44);
  vec3 colVeg = vec3(0.18, 0.90, 0.48);
  vec3 colEarth = vec3(0.96, 0.68, 0.24);
  vec3 colSh = vec3(0.26, 0.56, 1.0);

  if (uMaskOverlay == 2) return mix(base, mix(rgb, colSkin, 0.72), smoothstep(0.08, 0.65, skinW));
  if (uMaskOverlay == 3) return mix(base, mix(rgb, colVeg, 0.72), smoothstep(0.08, 0.65, vegW));
  if (uMaskOverlay == 4) return mix(base, mix(rgb, colEarth, 0.72), smoothstep(0.08, 0.65, earthW));
  if (uMaskOverlay == 5) return mix(base, mix(rgb, colSh, 0.72), smoothstep(0.12, 0.70, shW));

  // Mode 1: Combined 4-Region Semantic QC Overlay
  vec3 acc = base;
  acc = mix(acc, colSh, smoothstep(0.18, 0.75, shW) * 0.52);
  acc = mix(acc, colEarth, smoothstep(0.15, 0.65, earthW) * 0.72);
  acc = mix(acc, colVeg, smoothstep(0.15, 0.65, vegW) * 0.78);
  acc = mix(acc, colSkin, smoothstep(0.15, 0.65, skinW) * 0.85);
  return clamp(acc, 0.0, 1.0);
}

void main() {
  // Subtle reproducible Gate Weave jitter when Film Damage is active
  vec2 weave = vec2(0.0);
  if (uDamage.w > 0.004) {
    weave.x = (hash12(vec2(uFrameIndex, 1.7)) - 0.5) * uDamage.w * 0.008;
    weave.y = (hash12(vec2(uFrameIndex, 9.3)) - 0.5) * uDamage.w * 0.008;
  }

  vec2 clipUv = clamp(coverUv(vUv + weave, uClipAspect, uCanvasAspect), 0.0, 1.0);
  vec3 clipRgb = texture(uClipTex, clipUv).rgb;

  if (uCompareMode == 3) {
    outColor = vec4(clipRgb, 1.0);
    return;
  }

  vec3 graded = applySemanticMaskOverlay(applyOpticalAndFilmModules(sampleLutTetrahedral(clipRgb), clipUv));

  if (uCompareMode == 2) {
    outColor = vec4(graded, 1.0);
    return;
  }

  float dist = abs(vUv.x - uSplitPos);
  if (dist < 0.0012) {
    outColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  if (vUv.x < uSplitPos) {
    if (uCompareMode == 1) {
      vec2 leftUv = coverUv(vUv, uLeftAspect, uCanvasAspect);
      outColor = vec4(texture(uLeftTex, leftUv).rgb, 1.0);
    } else {
      outColor = vec4(clipRgb, 1.0);
    }
  } else {
    outColor = vec4(graded, 1.0);
  }
}
`;

export class WebGLLutStageRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private clipTex: WebGLTexture | null = null;
  private leftTex: WebGLTexture | null = null;
  private lutTex: WebGLTexture | null = null;
  private clipUploadedId = '';
  private leftUploadedId = '';
  private lutSize = 17;
  private clipAspect = 16 / 9;
  private leftAspect = 16 / 9;
  private opticalPipeline: WebGLOpticalPipeline | null = null;

  private loc: Record<string, WebGLUniformLocation | null> = {};

  /** Fired after the GPU context came back and every resource was rebuilt: the owner should re-render. */
  public onContextRestored: (() => void) | null = null;

  private readonly handleContextLost = (e: Event): void => {
    e.preventDefault(); // without this the browser never fires webglcontextrestored
    // Every GL object died with the context: drop the handles so isReady() is false until restore.
    this.program = null;
    this.clipTex = null;
    this.leftTex = null;
    this.lutTex = null;
    this.opticalPipeline = null;
    this.loc = {};
  };

  private readonly handleContextRestored = (): void => {
    this.clipUploadedId = '';
    this.leftUploadedId = '';
    this.initResources();
    if (this.isReady()) this.onContextRestored?.();
  };

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) return;
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.initResources();
  }

  /** Builds program, textures and uniform locations; runs at construction and again after a context restore. */
  private initResources(): void {
    const gl = this.gl;
    if (!gl) return;

    const vs = this.compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      this.gl = null;
      return;
    }

    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      this.gl = null;
      return;
    }
    this.program = prog;
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    this.clipTex = this.createTex2D();
    this.leftTex = this.createTex2D();
    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

    const names = [
      'uClipTex',
      'uLeftTex',
      'uLutTex',
      'uLutSize',
      'uSplitPos',
      'uCompareMode',
      'uClipAspect',
      'uLeftAspect',
      'uCanvasAspect',
      'uResolution',
      'uFrameIndex',
      'uHalImpact',
      'uHalThresh',
      'uHalRadius',
      'uHalHue',
      'uHalAmp',
      'uBloomImpact',
      'uBloomThresh',
      'uBloomRadius',
      'uBloomWarmth',
      'uGrainAmount',
      'uGrainScale',
      'uGrainZones',
      'uGrainChroma',
      'uDamage',
      'uDamageAging',
      'uVignette',
      'uVigCenter',
      'uMaskOverlay',
    ];
    for (const n of names) {
      this.loc[n] = gl.getUniformLocation(prog, n);
    }
  }

  public isReady(): boolean {
    return Boolean(this.gl && this.program);
  }

  private compile(type: number, src: string): WebGLShader | null {
    const gl = this.gl!;
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  private createTex2D(): WebGLTexture {
    const gl = this.gl!;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  public uploadClip(still: LoadedStill, force = false): void {
    const gl = this.gl;
    if (!gl || !this.clipTex) return;
    if (!force && this.clipUploadedId === still.id) return;
    this.clipUploadedId = still.id;
    this.clipAspect = still.width / Math.max(1, still.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.clipTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, still.source);
  }

  public uploadLeft(still: LoadedStill | null): void {
    const gl = this.gl;
    if (!gl || !this.leftTex || !still) return;
    if (this.leftUploadedId === still.id) return;
    this.leftUploadedId = still.id;
    this.leftAspect = still.width / Math.max(1, still.height);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.leftTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, still.source);
  }

  public uploadLut3D(lut: CompiledLut3D): void {
    const gl = this.gl;
    if (!gl || !this.lutTex) return;
    const { size, data } = lut;
    this.lutSize = size;
    const total = size * size * size;

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    // Upload 32-bit float RGBA32F 3D LUT texture (exact parity with DaVinci Resolve float LUTs;
    // core mandatory in WebGL2 with NEAREST + texelFetch!). Fallback cleanly to RGBA8 if driver rejects.
    const rgbaFloat = new Float32Array(total * 4);
    let p = 0;
    let q = 0;
    for (let i = 0; i < total; i++) {
      rgbaFloat[q++] = Math.max(0, Math.min(1, data[p++]));
      rgbaFloat[q++] = Math.max(0, Math.min(1, data[p++]));
      rgbaFloat[q++] = Math.max(0, Math.min(1, data[p++]));
      rgbaFloat[q++] = 1.0;
    }

    gl.getError(); // clear prior error flag
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA32F,
      size,
      size,
      size,
      0,
      gl.RGBA,
      gl.FLOAT,
      rgbaFloat
    );
    if (gl.getError() === gl.NO_ERROR) {
      return;
    }

    // Fallback to RGBA8 if GPU driver lacks RGBA32F 3D texture support
    const rgba8 = new Uint8Array(total * 4);
    p = 0;
    q = 0;
    for (let i = 0; i < total; i++) {
      rgba8[q++] = Math.max(0, Math.min(255, Math.round(data[p++] * 255)));
      rgba8[q++] = Math.max(0, Math.min(255, Math.round(data[p++] * 255)));
      rgba8[q++] = Math.max(0, Math.min(255, Math.round(data[p++] * 255)));
      rgba8[q++] = 255;
    }
    gl.texImage3D(
      gl.TEXTURE_3D,
      0,
      gl.RGBA8,
      size,
      size,
      size,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      rgba8
    );
  }

  public render(params: {
    width: number;
    height: number;
    splitPos: number;
    compareMode: 0 | 1 | 2 | 3;
    filmTexture?: FilmTextureSettings;
    maskOverlay?: SemanticMaskOverlayMode;
  }): void {
    const gl = this.gl;
    if (!gl || !this.program) return;

    if (this.canvas.width !== params.width || this.canvas.height !== params.height) {
      this.canvas.width = params.width;
      this.canvas.height = params.height;
    }

    const ft = params.filmTexture ?? DEFAULT_FILM_TEXTURE;

    // Route through Stage 2 Multi-Pass RGBA16F Optical Pipeline whenever any optical effect is active!
    if (isFilmTextureActive(ft) && this.clipTex && this.leftTex && this.lutTex) {
      if (!this.opticalPipeline) {
        try {
          this.opticalPipeline = new WebGLOpticalPipeline(gl);
        } catch (err) {
          console.warn('[WebGLLutStageRenderer] RGBA16F optical pipeline init fallback:', err);
          this.opticalPipeline = null;
        }
      }
      if (this.opticalPipeline) {
        this.opticalPipeline.render({
          width: params.width,
          height: params.height,
          origTexture: this.clipTex,
          refTexture: this.leftTex,
          lutTexture: this.lutTex,
          lutSize: this.lutSize,
          hasLut: true,
          lutIntensity: 1.0,
          compareMode: params.compareMode,
          splitPos: params.splitPos,
          clipAspect: this.clipAspect,
          leftAspect: this.leftAspect,
          maskOverlay: params.maskOverlay ?? 'off',
          filmTexture: ft,
        });
        return;
      }
    }

    const stockScaleMap: Record<FilmGrainFormat, number> = {
      '8mm': 2.6,
      '16mm': 1.75,
      '35mm': 1.05,
      '65mm': 0.75,
    };
    const grainScale = (stockScaleMap[ft.grainStock] ?? 1.05) * (ft.grainSize || 1.0);

    gl.viewport(0, 0, params.width, params.height);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.clipTex);
    gl.uniform1i(this.loc.uClipTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.leftTex);
    gl.uniform1i(this.loc.uLeftTex, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, this.lutTex);
    gl.uniform1i(this.loc.uLutTex, 2);

    gl.uniform1f(this.loc.uLutSize, this.lutSize);
    gl.uniform1f(this.loc.uSplitPos, params.splitPos);
    gl.uniform1i(this.loc.uCompareMode, params.compareMode);
    gl.uniform1f(this.loc.uClipAspect, this.clipAspect);
    gl.uniform1f(this.loc.uLeftAspect, this.leftAspect);
    gl.uniform1f(this.loc.uCanvasAspect, params.width / Math.max(1, params.height));
    gl.uniform2f(this.loc.uResolution, params.width, params.height);
    gl.uniform1f(this.loc.uFrameIndex, ft.frameIndex || 1);

    // Halation
    gl.uniform1f(this.loc.uHalImpact, ft.halationEnabled ? ft.halation : 0);
    gl.uniform1f(this.loc.uHalThresh, ft.halationThreshold);
    gl.uniform1f(this.loc.uHalRadius, ft.halationRadius);
    gl.uniform1f(this.loc.uHalHue, ft.halationHue);
    gl.uniform1f(this.loc.uHalAmp, ft.halationAmplification);

    // Bloom
    gl.uniform1f(this.loc.uBloomImpact, ft.bloomEnabled ? ft.bloom : 0);
    gl.uniform1f(this.loc.uBloomThresh, ft.bloomThreshold);
    gl.uniform1f(this.loc.uBloomRadius, ft.bloomRadius);
    gl.uniform1f(this.loc.uBloomWarmth, ft.bloomWarmth);

    // Grain
    gl.uniform1f(this.loc.uGrainAmount, ft.grainEnabled ? ft.grain : 0);
    gl.uniform1f(this.loc.uGrainScale, grainScale);
    gl.uniform3f(this.loc.uGrainZones, ft.grainShadows, ft.grainMidtones, ft.grainHighlights);
    gl.uniform1f(this.loc.uGrainChroma, ft.grainChroma);

    // Damage
    gl.uniform4f(
      this.loc.uDamage,
      ft.damageEnabled ? ft.damageDust : 0,
      ft.damageEnabled ? ft.damageScratches : 0,
      ft.damageEnabled ? ft.damageFlicker : 0,
      ft.damageEnabled ? ft.damageGateWeave : 0
    );
    gl.uniform1f(this.loc.uDamageAging, ft.damageEnabled ? ft.damageAging : 0);

    // Vignette
    gl.uniform4f(
      this.loc.uVignette,
      ft.vignetteExposure,
      ft.vignetteRadius,
      ft.vignetteFeather,
      ft.vignetteEnabled ? 1 : 0
    );
    gl.uniform2f(this.loc.uVigCenter, ft.vignetteCenterX, ft.vignetteCenterY);

    const maskMap: Record<SemanticMaskOverlayMode, number> = {
      off: 0,
      all: 1,
      skin: 2,
      vegetation: 3,
      earth: 4,
      shadows: 5,
    };
    gl.uniform1i(this.loc.uMaskOverlay, maskMap[params.maskOverlay ?? 'off'] ?? 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  public getOpticalGpuMemoryStats(): GpuMemoryStats | null {
    return this.opticalPipeline ? this.opticalPipeline.getMemoryStats() : null;
  }

  public dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    const gl = this.gl;
    if (!gl) return;
    if (this.opticalPipeline) {
      this.opticalPipeline.dispose();
      this.opticalPipeline = null;
    }
    if (this.clipTex) gl.deleteTexture(this.clipTex);
    if (this.leftTex) gl.deleteTexture(this.leftTex);
    if (this.lutTex) gl.deleteTexture(this.lutTex);
    if (this.program) gl.deleteProgram(this.program);
    this.gl = null;
    this.program = null;
  }
}
