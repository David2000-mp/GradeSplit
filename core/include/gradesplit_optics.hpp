// GradeSplitFilm — C++17 / CUDA Optical Engine Primitives & Exact PCG32 (Apache-2.0)
// Bit-for-bit identical PCG32 PRNG and linear-light math to Stage 2 WebGL2 GLSL & CPU reference.
#pragma once

#include <cmath>
#include <cstdint>
#include "gradesplit_color.hpp"
#include "gradesplit_film.hpp"

namespace gsfilm {

// Blur sizes in half-res pixels. They scale linearly with the half-res width (no upper clamp) so a 1080p frame and its
// 4K / 6K version get the same optical look; the old 28 px / 8.5 px caps made halation 40% smaller at 4K and 70% at 6K.
// Mirror of halationRadiusPx in src/engine/cpuOpticalReference.ts. The floors only protect thumbnails.
GSF_HOST_DEVICE inline float halationRadiusPx(int w2, float radiusNorm) {
  return clampf(radiusNorm, 0.1f, 2.0f) * fmaxf(3.0f, static_cast<float>(w2) * 0.025f);
}
GSF_HOST_DEVICE inline float diffuseSigmaPx(int w2) {
  return fmaxf(1.4f, static_cast<float>(w2) * 0.0045f);
}

// ============================================================================
// EXACT 32-BIT PCG32 PRNG (BIT-IDENTICAL TO GLSL uint & TS Math.imul)
// ============================================================================

GSF_HOST_DEVICE inline uint32_t pcg32Next(uint32_t& state) {
  state = state * 747796405u + 2891336453u;
  const uint32_t word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

GSF_HOST_DEVICE inline uint32_t pcg32Seed4(uint32_t x, uint32_t y, uint32_t frameIdx, uint32_t userSeed) {
  uint32_t h = (x * 374761393u) ^ (y * 668265263u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h ^= frameIdx * 2246822519u;
  h = (h ^ (h >> 16u)) * 2654435761u;
  h ^= userSeed * 3266489917u;
  h = (h ^ (h >> 15u)) * 2246822507u;
  uint32_t s = h ^ (h >> 16u);
  pcg32Next(s);
  return s;
}

GSF_HOST_DEVICE inline float pcg32Float01(uint32_t& state) {
  return static_cast<float>(pcg32Next(state) >> 8u) * (1.0f / 16777216.0f);
}

GSF_HOST_DEVICE inline float pcg32Gauss(uint32_t& state) {
  const float u1 = pcg32Float01(state);
  const float u2 = pcg32Float01(state);
  const float u3 = pcg32Float01(state);
  return (u1 + u2 + u3 - 1.5f) * 2.0f;
}

GSF_HOST_DEVICE inline float smoothstepf(float e0, float e1, float x) {
  const float t = clamp01((x - e0) / fmaxf(1e-6f, e1 - e0));
  return t * t * (3.0f - 2.0f * t);
}

GSF_HOST_DEVICE inline float grainPitchForFormat(int32_t fmtIdx, float sizeMul) {
  const float base = fmtIdx == 0 ? 2.2f : (fmtIdx == 1 ? 1.55f : (fmtIdx == 3 ? 0.68f : 1.0f));
  return fmaxf(0.5f, base * sizeMul);
}

GSF_HOST_DEVICE inline Vec3 sampleBilinearRGBA4(const float* buf, int width, int height, float u, float v) {
  const float fx = clamp01(u) * static_cast<float>(width - 1);
  const float fy = clamp01(v) * static_cast<float>(height - 1);
  const int x0 = static_cast<int>(floorf(fx));
  const int y0 = static_cast<int>(floorf(fy));
  const int x1 = x0 + 1 < width ? x0 + 1 : width - 1;
  const int y1 = y0 + 1 < height ? y0 + 1 : height - 1;
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);

  const int i00 = (y0 * width + x0) * 4;
  const int i10 = (y0 * width + x1) * 4;
  const int i01 = (y1 * width + x0) * 4;
  const int i11 = (y1 * width + x1) * 4;

  const float w00 = (1.0f - tx) * (1.0f - ty);
  const float w10 = tx * (1.0f - ty);
  const float w01 = (1.0f - tx) * ty;
  const float w11 = tx * ty;

  return {
    buf[i00 + 0] * w00 + buf[i10 + 0] * w10 + buf[i01 + 0] * w01 + buf[i11 + 0] * w11,
    buf[i00 + 1] * w00 + buf[i10 + 1] * w10 + buf[i01 + 1] * w01 + buf[i11 + 1] * w11,
    buf[i00 + 2] * w00 + buf[i10 + 2] * w10 + buf[i01 + 2] * w01 + buf[i11 + 2] * w11
  };
}

GSF_HOST_DEVICE inline float sampleClusterLattice(float cx, float cy, uint32_t frameIdx, uint32_t seedSalt) {
  const float flx = floorf(cx);
  const float fly = floorf(cy);
  const float fx = cx - flx;
  const float fy = cy - fly;
  const float ux = fx * fx * (3.0f - 2.0f * fx);
  const float uy = fy * fy * (3.0f - 2.0f * fy);

  const uint32_t x0 = flx > 0.0f ? static_cast<uint32_t>(flx) : 0u;
  const uint32_t y0 = fly > 0.0f ? static_cast<uint32_t>(fly) : 0u;

  uint32_t s00 = pcg32Seed4(x0, y0, frameIdx, seedSalt);
  uint32_t s10 = pcg32Seed4(x0 + 1u, y0, frameIdx, seedSalt);
  uint32_t s01 = pcg32Seed4(x0, y0 + 1u, frameIdx, seedSalt);
  uint32_t s11 = pcg32Seed4(x0 + 1u, y0 + 1u, frameIdx, seedSalt);

  const float g00 = pcg32Gauss(s00);
  const float g10 = pcg32Gauss(s10);
  const float g01 = pcg32Gauss(s01);
  const float g11 = pcg32Gauss(s11);

  const float top = g00 + (g10 - g00) * ux;
  const float bot = g01 + (g11 - g01) * ux;
  return top + (bot - top) * uy;
}

GSF_HOST_DEVICE inline Vec3 applyGrainPixel(Vec3 cLin, int x, int y, int height, const KernelParams& p) {
  if (!p.grainEnabled || p.grainAmount <= 0.001f) return cLin;
  const float px = static_cast<float>(x) + 0.5f;
  const float py = static_cast<float>(y) + 0.5f;
  // Resolution-independent physical gauge pitch (normalized to 1080p reference height)
  const float resScale = fmaxf(0.5f, static_cast<float>(height) / 1080.0f);
  const float pitch = grainPitchForFormat(p.grainFormatIdx, p.grainSize) * resScale;
  const uint32_t fIdx = p.frameIndex > 0u ? p.frameIndex : 1u;
  const uint32_t seed = p.grainSeed;
  const float wCoarse = 0.28f + (0.58f - 0.28f) * clamp01(p.grainRoughness);

  const float gFine = sampleClusterLattice(px / pitch, py / pitch, fIdx, seed ^ 0x9e3779b9u);
  const float gCoarse = sampleClusterLattice(px / (pitch * 2.15f), py / (pitch * 2.15f), fIdx, seed ^ 0x85ebca6bu);
  const float gMono = (gFine * (1.0f - wCoarse) + gCoarse * wCoarse) * 1.18f;

  float gr = gMono, gg = gMono, gb = gMono;
  if (p.grainChroma > 0.001f) {
    const float dp = pitch * 1.35f;
    const float cR = sampleClusterLattice(px / dp, py / dp, fIdx, seed ^ 0xc2b2ae35u);
    const float cG = sampleClusterLattice(px / dp, py / dp, fIdx, seed ^ 0x27d4eb2fu);
    const float cB = sampleClusterLattice(px / dp, py / dp, fIdx, seed ^ 0x165667b1u);
    const float mean = (cR + cG + cB) * 0.33333333f;
    const float k = p.grainChroma * 0.72f;
    gr += (cR - mean) * k;
    gg += (cG - mean) * k;
    gb += (cB - mean) * k;
  }

  const float yDisp = powf(clamp01(luma709(cLin)), 1.0f / 2.4f);
  const float wSh = (1.0f - yDisp) * (1.0f - yDisp) * sqrtf(yDisp) * 2.2f * p.grainShadows;
  const float wMid = 4.0f * yDisp * (1.0f - yDisp) * p.grainMidtones;
  const float wHi = yDisp * yDisp * sqrtf(1.0f - yDisp) * 2.0f * p.grainHighlights;
  const float zoneMod = clampf(wSh + wMid + wHi, 0.0f, 1.35f);
  const float isoScale = sqrtf(clampf(static_cast<float>(p.grainIso), 50.0f, 3200.0f) / 250.0f);
  const float sigma = p.grainAmount * isoScale * zoneMod * 0.14f;

  return {
    fmaxf(0.0f, cLin.x * expf(clampf(gr * sigma, -0.65f, 0.65f))),
    fmaxf(0.0f, cLin.y * expf(clampf(gg * sigma, -0.65f, 0.65f))),
    fmaxf(0.0f, cLin.z * expf(clampf(gb * sigma, -0.65f, 0.65f)))
  };
}

GSF_HOST_DEVICE inline Vec3 combineHalationBloomPixel(
    Vec3 baseLin, Vec3 halSample, Vec3 bloomSample, const KernelParams& p) {
  Vec3 c = {fmaxf(0.0f, baseLin.x), fmaxf(0.0f, baseLin.y), fmaxf(0.0f, baseLin.z)};

  if (p.halationEnabled && p.halationAmount > 0.001f) {
    const float sG = clampf(0.26f + p.halationHue * 0.35f, 0.06f, 0.62f);
    const float sB = clampf(0.04f + p.halationHue * 0.08f, 0.0f, 0.16f);
    const float hE = 0.45f * halSample.x + 0.40f * halSample.y + 0.15f * halSample.z;
    const float gain = p.halationAmount * p.halationAmp * 0.85f;
    c.x += (hE * 0.65f + halSample.x * 0.35f) * 1.0f * gain;
    c.y += (hE * 0.65f + halSample.y * 0.35f) * sG * gain;
    c.z += (hE * 0.65f + halSample.z * 0.35f) * sB * gain;
  }

  if (p.bloomEnabled && p.bloomAmount > 0.001f) {
    float tR = 1.0f + 0.18f * p.bloomWarmth;
    float tG = 1.0f + 0.04f * p.bloomWarmth;
    float tB = 1.0f - 0.18f * p.bloomWarmth;
    const float normL = fmaxf(0.2f, 0.2126f * tR + 0.7152f * tG + 0.0722f * tB);
    tR /= normL; tG /= normL; tB /= normL;
    const float gain = p.bloomAmount * 0.68f;
    c.x += bloomSample.x * tR * gain;
    c.y += bloomSample.y * tG * gain;
    c.z += bloomSample.z * tB * gain;
  }

  auto shoulder = [](float v) -> float {
    return v <= 0.90f ? v : 0.90f + (0.10f * (v - 0.90f)) / (v - 0.90f + 0.10f);
  };
  return {shoulder(fmaxf(0.0f, c.x)), shoulder(fmaxf(0.0f, c.y)), shoulder(fmaxf(0.0f, c.z))};
}

GSF_HOST_DEVICE inline Vec3 applyOpticsPixel(
    const float* srcLinRgba, int w, int h,
    const float* diffuseHalfRgba, int w2, int h2,
    int x, int y, const KernelParams& p) {
  float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const uint32_t fIdx = p.frameIndex > 0u ? p.frameIndex : 1u;
  const uint32_t seed = p.grainSeed;

  if (p.damageEnabled && p.damageGateWeave > 0.001f) {
    uint32_t sw = pcg32Seed4(17u, 31u, fIdx, seed ^ 0x517cc1b7u);
    u = clampf(u + (pcg32Float01(sw) - 0.5f) * 0.0042f * p.damageGateWeave, 0.001f, 0.999f);
    v = clampf(v + (pcg32Float01(sw) - 0.5f) * 0.0032f * p.damageGateWeave, 0.001f, 0.999f);
  }

  Vec3 c;
  if (p.chromaticAberration > 0.001f) {
    const float dx = u - 0.5f;
    const float dy = v - 0.5f;
    const float r2 = dx * dx + dy * dy;
    const float k = p.chromaticAberration * 0.018f;
    c.x = sampleBilinearRGBA4(srcLinRgba, w, h, clamp01(u - dx * k * r2), clamp01(v - dy * k * r2)).x;
    c.y = sampleBilinearRGBA4(srcLinRgba, w, h, u, v).y;
    c.z = sampleBilinearRGBA4(srcLinRgba, w, h, clamp01(u + dx * k * r2), clamp01(v + dy * k * r2)).z;
  } else {
    c = sampleBilinearRGBA4(srcLinRgba, w, h, u, v);
  }
  c = {fmaxf(0.0f, c.x), fmaxf(0.0f, c.y), fmaxf(0.0f, c.z)};

  if (p.softFocus > 0.001f && diffuseHalfRgba != nullptr) {
    const Vec3 diff = sampleBilinearRGBA4(diffuseHalfRgba, w2, h2, u, v);
    const float k = clamp01(p.softFocus) * 0.34f;
    // Energy-conserving Pro-Mist diffusion: softens micro-detail while halating bright tones softly
    const float hiBoost = 1.0f + clamp01(luma709(diff) * 1.4f) * 0.35f;
    const float blend = k * 0.55f;
    c.x = fmaxf(0.0f, c.x * (1.0f - blend) + fmaxf(0.0f, diff.x) * (blend * hiBoost));
    c.y = fmaxf(0.0f, c.y * (1.0f - blend) + fmaxf(0.0f, diff.y) * (blend * hiBoost));
    c.z = fmaxf(0.0f, c.z * (1.0f - blend) + fmaxf(0.0f, diff.z) * (blend * hiBoost));
  }

  if (p.vignetteEnabled && fabsf(p.vignetteExposure) > 0.002f) {
    const float aspect = static_cast<float>(w) / fmaxf(1.0f, static_cast<float>(h));
    const float ddx = (u - p.vignetteCenterX) * aspect;
    const float ddy = v - p.vignetteCenterY;
    const float dist = sqrtf(ddx * ddx + ddy * ddy) / fmaxf(0.5f, 0.5f * aspect);
    const float feather = fmaxf(0.08f, p.vignetteFeather);
    const float t = clamp01((dist - p.vignetteRadius * 0.65f) / feather);
    const float cosT = cosf(t * 1.04719755f);
    const float falloff = 1.0f - (cosT * cosT * cosT * cosT);
    const float gain = 1.0f + (exp2f(p.vignetteExposure) - 1.0f) * clamp01(falloff * 1.0666f);
    c.x *= gain; c.y *= gain; c.z *= gain;
  }

  if (p.damageEnabled) {
    if (p.damageFlicker > 0.001f) {
      uint32_t sf = pcg32Seed4(99u, 13u, fIdx, seed ^ 0x1b873593u);
      const float gF = exp2f((pcg32Float01(sf) - 0.5f) * 0.09f * p.damageFlicker);
      c.x *= gF; c.y *= gF; c.z *= gF;
    }
    if (p.damageDust > 0.001f) {
      const float gx = floorf(u * 84.0f);
      const float gy = floorf(v * 48.0f);
      uint32_t sd = pcg32Seed4(static_cast<uint32_t>(gx), static_cast<uint32_t>(gy), fIdx, seed ^ 0x4cf5ad43u);
      if (pcg32Float01(sd) > 0.9965f - p.damageDust * 0.0045f) {
        const float fx = (u * 84.0f - gx) - 0.5f;
        const float fy = (v * 48.0f - gy) - 0.5f;
        const float speck = smoothstepf(0.18f, 0.02f, sqrtf(fx * fx + fy * fy));
        const float pol = pcg32Float01(sd) > 0.55f ? 0.85f : 0.0f;
        const float k = speck * p.damageDust * 0.72f;
        c.x += (pol - c.x) * k;
        c.y += (pol - c.y) * k;
        c.z += (pol - c.z) * k;
      }
    }
    if (p.damageScratches > 0.001f) {
      const float col = floorf(u * 260.0f);
      uint32_t ss = pcg32Seed4(static_cast<uint32_t>(col), 7u, fIdx / 2u, seed ^ 0x6c8e9cf5u);
      if (pcg32Float01(ss) > 0.994f - p.damageScratches * 0.006f) {
        const float xd = fabsf((u * 260.0f - col) - 0.5f);
        const float line = clamp01(smoothstepf(0.20f, 0.0f, xd) * (0.45f + 0.55f * sinf(v * 19.0f + static_cast<float>(fIdx))));
        const float k = line * p.damageScratches * 0.42f;
        c.x += ((c.x * 0.25f + 0.55f) - c.x) * k;
        c.y += ((c.y * 0.25f + 0.55f) - c.y) * k;
        c.z += ((c.z * 0.25f + 0.55f) - c.z) * k;
      }
    }
    if (p.damageAging > 0.001f) {
      const float a = p.damageAging;
      c.x = c.x * (1.0f + 0.05f * a) + 0.004f * a;
      c.y = c.y * (1.0f + 0.01f * a) + 0.004f * a;
      c.z = c.z * (1.0f - 0.06f * a) + 0.004f * a;
    }
  }
  return {fmaxf(0.0f, c.x), fmaxf(0.0f, c.y), fmaxf(0.0f, c.z)};
}

} // namespace gsfilm
