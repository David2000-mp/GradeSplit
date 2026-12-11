// GradeSplitFilm — Full Float32 Multi-Pass CPU Reference & OpenFX Fallback Pipeline (Apache-2.0)
// Executes exact equation-for-equation parity with CudaKernels.cu and Stage 2 WebGL2 RGBA16F.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>
#include "gradesplit_optics.hpp"

namespace gsfilm {

using AbortCheckFn = bool (*)(void*);

inline void runCpuFullPipelineRGBA(
    const float* srcRgba,
    float* dstRgba,
    int width,
    int height,
    const KernelParams& p,
    ptrdiff_t srcRowBytes = 0,
    ptrdiff_t dstRowBytes = 0,
    AbortCheckFn shouldAbort = nullptr,
    void* abortCtx = nullptr) {
  auto isAborted = [&]() -> bool {
    return shouldAbort != nullptr && shouldAbort(abortCtx);
  };
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  const ptrdiff_t dRowB = dstRowBytes != 0 ? dstRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  auto srcRowPtr = [&](int y) -> const float* {
    return reinterpret_cast<const float*>(reinterpret_cast<const uint8_t*>(srcRgba) + static_cast<ptrdiff_t>(y) * sRowB);
  };
  auto dstRowPtr = [&](int y) -> float* {
    return reinterpret_cast<float*>(reinterpret_cast<uint8_t*>(dstRgba) + static_cast<ptrdiff_t>(y) * dRowB);
  };

  const int nPx = width * height;
  std::vector<float> bufA(static_cast<size_t>(nPx) * 4u, 0.0f);
  std::vector<float> bufB(static_cast<size_t>(nPx) * 4u, 0.0f);

  // Pass 0: Input CST + NaN Sanitize + Film Engine (H&D + DIR + Dev + Comp + Expand + CMY + Print) -> Linear RGBA
  for (int y = 0; y < height; ++y) {
    if ((y & 15) == 0 && isAborted()) return;
    const float* sRow = srcRowPtr(y);
    for (int x = 0; x < width; ++x) {
      const int o = (y * width + x) * 4;
      const Vec3 inRgb = {
        sanitizeFinite(sRow[x * 4 + 0]),
        sanitizeFinite(sRow[x * 4 + 1]),
        sanitizeFinite(sRow[x * 4 + 2])
      };
      const Vec3 lin = evaluateFilmColorStageToLinear(inRgb, p);
      bufA[o + 0] = lin.x;
      bufA[o + 1] = lin.y;
      bufA[o + 2] = lin.z;
      bufA[o + 3] = sanitizeFinite(sRow[x * 4 + 3]);
    }
  }

  float* current = bufA.data();
  float* spare = bufB.data();

  const int w2 = std::max(1, width / 2);
  const int h2 = std::max(1, height / 2);
  const bool halActive = p.halationEnabled && p.halationAmount > 0.001f;
  const bool bloomActive = p.bloomEnabled && p.bloomAmount > 0.001f;
  const bool softFocusActive = p.softFocus > 0.001f;

  // Pass 1: Halation (Soft-Knee Linear Extract + 41-Tap Dual-Scale Exponential Separable H/V at W/2xH/2)
  std::vector<float> halA, halB;
  if (halActive) {
    halA.resize(static_cast<size_t>(w2 * h2) * 4u, 0.0f);
    halB.resize(static_cast<size_t>(w2 * h2) * 4u, 0.0f);
    const float tLin = powf(clampf(p.halationThreshold, 0.05f, 0.99f), 2.4f);
    const float knee = 0.08f;

    for (int y = 0; y < h2; ++y) {
      const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h2);
      for (int x = 0; x < w2; ++x) {
        const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w2);
        const Vec3 c = sampleBilinearRGBA4(current, width, height, u, v);
        const float Y = luma709(c);
        const float gate = smoothstepf(tLin - knee, tLin + knee, Y);
        const float excess = fmaxf(0.0f, Y - tLin * 0.85f);
        const float sc = (gate * excess) / fmaxf(Y, 1e-5f);
        const int o = (y * w2 + x) * 4;
        halA[o + 0] = c.x * sc;
        halA[o + 1] = c.y * sc;
        halA[o + 2] = c.z * sc;
        halA[o + 3] = 1.0f;
      }
    }

    const float radiusPx = clampf(p.halationRadius, 0.1f, 2.0f) * clampf(static_cast<float>(w2) * 0.025f, 3.0f, 28.0f);
    const float sigma1 = fmaxf(0.8f, radiusPx * 0.35f);
    const float sigma2 = fmaxf(1.8f, radiusPx * 1.0f);
    const float stride = fmaxf(1.0f, radiusPx / 14.0f);

    auto blur1D = [&](const float* inp, float* out, float ax, float ay) {
      for (int y = 0; y < h2; ++y) {
        const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h2);
        for (int x = 0; x < w2; ++x) {
          const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w2);
          Vec3 acc = sampleBilinearRGBA4(inp, w2, h2, u, v);
          float wSum = 1.0f;
          for (int i = 1; i <= 20; ++i) {
            const float d = static_cast<float>(i) * stride;
            const float w = 0.55f * expf(-d / sigma1) + 0.45f * expf(-d / sigma2);
            const float du = (ax * d) / static_cast<float>(w2);
            const float dv = (ay * d) / static_cast<float>(h2);
            const Vec3 cp = sampleBilinearRGBA4(inp, w2, h2, u + du, v + dv);
            const Vec3 cm = sampleBilinearRGBA4(inp, w2, h2, u - du, v - dv);
            acc.x += (cp.x + cm.x) * w;
            acc.y += (cp.y + cm.y) * w;
            acc.z += (cp.z + cm.z) * w;
            wSum += 2.0f * w;
          }
          const int o = (y * w2 + x) * 4;
          out[o + 0] = acc.x / wSum;
          out[o + 1] = acc.y / wSum;
          out[o + 2] = acc.z / wSum;
          out[o + 3] = 1.0f;
        }
      }
    };
    blur1D(halA.data(), halB.data(), 1.0f, 0.0f);
    blur1D(halB.data(), halA.data(), 0.0f, 1.0f);
  }

  // Pass 2: Bloom Pyramid (Karis Anti-Flicker Extract + 4-Level Downsample + Tent Upsample)
  std::vector<float> mip0, mip1, mip2, mip3, up2, up1, up0;
  if (bloomActive) {
    const int w4 = std::max(1, width / 4), h4 = std::max(1, height / 4);
    const int w8 = std::max(1, width / 8), h8 = std::max(1, height / 8);
    const int w16 = std::max(1, width / 16), h16 = std::max(1, height / 16);

    mip0.resize(static_cast<size_t>(w2 * h2) * 4u, 0.0f);
    const float tLin = powf(clampf(p.bloomThreshold, 0.1f, 0.99f), 2.4f);
    const float hx = 0.5f / static_cast<float>(width);
    const float hy = 0.5f / static_cast<float>(height);

    auto extractKnee = [&](Vec3 c) -> Vec3 {
      const float Y = luma709(c);
      const float knee = 0.12f;
      float soft = clampf(Y - tLin + knee, 0.0f, 2.0f * knee);
      soft = (soft * soft) / (4.0f * knee + 1e-5f);
      const float contrib = fmaxf(fmaxf(0.0f, Y - tLin), soft);
      const float sc = contrib / fmaxf(Y, 1e-5f);
      return {c.x * sc, c.y * sc, c.z * sc};
    };

    for (int y = 0; y < h2; ++y) {
      const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h2);
      for (int x = 0; x < w2; ++x) {
        const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w2);
        const Vec3 c0 = extractKnee(sampleBilinearRGBA4(current, width, height, u - hx, v - hy));
        const Vec3 c1 = extractKnee(sampleBilinearRGBA4(current, width, height, u + hx, v - hy));
        const Vec3 c2 = extractKnee(sampleBilinearRGBA4(current, width, height, u - hx, v + hy));
        const Vec3 c3 = extractKnee(sampleBilinearRGBA4(current, width, height, u + hx, v + hy));
        const float w0 = 1.0f / (1.0f + luma709(c0));
        const float w1 = 1.0f / (1.0f + luma709(c1));
        const float w2k = 1.0f / (1.0f + luma709(c2));
        const float w3k = 1.0f / (1.0f + luma709(c3));
        const float invW = 1.0f / fmaxf(w0 + w1 + w2k + w3k, 1e-5f);
        const int o = (y * w2 + x) * 4;
        mip0[o + 0] = (c0.x * w0 + c1.x * w1 + c2.x * w2k + c3.x * w3k) * invW;
        mip0[o + 1] = (c0.y * w0 + c1.y * w1 + c2.y * w2k + c3.y * w3k) * invW;
        mip0[o + 2] = (c0.z * w0 + c1.z * w1 + c2.z * w2k + c3.z * w3k) * invW;
        mip0[o + 3] = 1.0f;
      }
    }

    if (bloomActive) {
      auto downsample = [](const float* inp, int sw, int sh, std::vector<float>& out, int dw, int dh) {
        out.resize(static_cast<size_t>(dw * dh) * 4u, 0.0f);
        const float dx = 1.0f / static_cast<float>(sw);
        const float dy = 1.0f / static_cast<float>(sh);
        for (int y = 0; y < dh; ++y) {
          const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
          for (int x = 0; x < dw; ++x) {
            const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
            const Vec3 c00 = sampleBilinearRGBA4(inp, sw, sh, u, v);
            const Vec3 cl = sampleBilinearRGBA4(inp, sw, sh, u - dx, v);
            const Vec3 cr = sampleBilinearRGBA4(inp, sw, sh, u + dx, v);
            const Vec3 cu = sampleBilinearRGBA4(inp, sw, sh, u, v - dy);
            const Vec3 cd = sampleBilinearRGBA4(inp, sw, sh, u, v + dy);
            const Vec3 c1 = sampleBilinearRGBA4(inp, sw, sh, u - dx, v - dy);
            const Vec3 c2 = sampleBilinearRGBA4(inp, sw, sh, u + dx, v - dy);
            const Vec3 c3 = sampleBilinearRGBA4(inp, sw, sh, u - dx, v + dy);
            const Vec3 c4 = sampleBilinearRGBA4(inp, sw, sh, u + dx, v + dy);
            const int o = (y * dw + x) * 4;
            out[o + 0] = c00.x * 0.25f + (cl.x + cr.x + cu.x + cd.x) * 0.125f + (c1.x + c2.x + c3.x + c4.x) * 0.0625f;
            out[o + 1] = c00.y * 0.25f + (cl.y + cr.y + cu.y + cd.y) * 0.125f + (c1.y + c2.y + c3.y + c4.y) * 0.0625f;
            out[o + 2] = c00.z * 0.25f + (cl.z + cr.z + cu.z + cd.z) * 0.125f + (c1.z + c2.z + c3.z + c4.z) * 0.0625f;
            out[o + 3] = 1.0f;
          }
        }
      };

      downsample(mip0.data(), w2, h2, mip1, w4, h4);
      downsample(mip1.data(), w4, h4, mip2, w8, h8);
      downsample(mip2.data(), w8, h8, mip3, w16, h16);

      const float radiusW = clampf(p.bloomRadius / 2.0f, 0.15f, 1.0f);
      auto upsample = [&](const float* low, int lw, int lh, const float* high, int hw, int hh, std::vector<float>& out) {
        out.resize(static_cast<size_t>(hw * hh) * 4u, 0.0f);
        const float spread = 0.75f + 0.65f * radiusW;
        const float dx = spread / static_cast<float>(lw);
        const float dy = spread / static_cast<float>(lh);
        for (int y = 0; y < hh; ++y) {
          const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(hh);
          for (int x = 0; x < hw; ++x) {
            const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(hw);
            const Vec3 c00 = sampleBilinearRGBA4(low, lw, lh, u, v);
            const Vec3 cl = sampleBilinearRGBA4(low, lw, lh, u - dx, v);
            const Vec3 cr = sampleBilinearRGBA4(low, lw, lh, u + dx, v);
            const Vec3 cu = sampleBilinearRGBA4(low, lw, lh, u, v - dy);
            const Vec3 cd = sampleBilinearRGBA4(low, lw, lh, u, v + dy);
            const Vec3 c1 = sampleBilinearRGBA4(low, lw, lh, u - dx, v - dy);
            const Vec3 c2 = sampleBilinearRGBA4(low, lw, lh, u + dx, v - dy);
            const Vec3 c3 = sampleBilinearRGBA4(low, lw, lh, u - dx, v + dy);
            const Vec3 c4 = sampleBilinearRGBA4(low, lw, lh, u + dx, v + dy);
            const float ux = (c00.x * 4.0f + (cl.x + cr.x + cu.x + cd.x) * 2.0f + (c1.x + c2.x + c3.x + c4.x)) * 0.0625f;
            const float uy = (c00.y * 4.0f + (cl.y + cr.y + cu.y + cd.y) * 2.0f + (c1.y + c2.y + c3.y + c4.y)) * 0.0625f;
            const float uz = (c00.z * 4.0f + (cl.z + cr.z + cu.z + cd.z) * 2.0f + (c1.z + c2.z + c3.z + c4.z)) * 0.0625f;
            const int o = (y * hw + x) * 4;
            out[o + 0] = (high[o + 0] + ux * radiusW) * 0.65f;
            out[o + 1] = (high[o + 1] + uy * radiusW) * 0.65f;
            out[o + 2] = (high[o + 2] + uz * radiusW) * 0.65f;
            out[o + 3] = 1.0f;
          }
        }
      };

      upsample(mip3.data(), w16, h16, mip2.data(), w8, h8, up2);
      upsample(up2.data(), w8, h8, mip1.data(), w4, h4, up1);
      upsample(up1.data(), w4, h4, mip0.data(), w2, h2, up0);
    }
  }

  // Pass 3: Combine Linear Halation + Bloom
  if (halActive || bloomActive) {
    for (int y = 0; y < height; ++y) {
      const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(height);
      for (int x = 0; x < width; ++x) {
        const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(width);
        const int o = (y * width + x) * 4;
        const Vec3 base = {current[o + 0], current[o + 1], current[o + 2]};
        const Vec3 halS = halActive ? sampleBilinearRGBA4(halA.data(), w2, h2, u, v) : Vec3{0, 0, 0};
        const Vec3 blmS = bloomActive ? sampleBilinearRGBA4(up0.data(), w2, h2, u, v) : Vec3{0, 0, 0};
        const Vec3 comb = combineHalationBloomPixel(base, halS, blmS, p);
        spare[o + 0] = comb.x;
        spare[o + 1] = comb.y;
        spare[o + 2] = comb.z;
        spare[o + 3] = current[o + 3];
      }
    }
    std::swap(current, spare);
  }

  // Pass 3b: Decoupled Full-Range Optical Diffusion (Pro-Mist) half-res separable Gaussian blur
  std::vector<float> diffA, diffB;
  if (softFocusActive) {
    diffA.resize(static_cast<size_t>(w2 * h2) * 4u, 0.0f);
    diffB.resize(static_cast<size_t>(w2 * h2) * 4u, 0.0f);
    for (int y = 0; y < h2; ++y) {
      const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h2);
      for (int x = 0; x < w2; ++x) {
        const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w2);
        const Vec3 c = sampleBilinearRGBA4(current, width, height, u, v);
        const int o = (y * w2 + x) * 4;
        diffA[o + 0] = c.x; diffA[o + 1] = c.y; diffA[o + 2] = c.z; diffA[o + 3] = 1.0f;
      }
    }
    const float sigma = clampf(static_cast<float>(w2) * 0.0045f, 1.4f, 8.5f);
    const float inv2s2 = 1.0f / (2.0f * sigma * sigma);
    const float stepPx = fmaxf(1.0f, sigma * 0.45f);
    auto blurDiff1D = [&](const float* inp, float* out, float ax, float ay) {
      for (int y = 0; y < h2; ++y) {
        const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h2);
        for (int x = 0; x < w2; ++x) {
          const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w2);
          Vec3 acc = sampleBilinearRGBA4(inp, w2, h2, u, v);
          float wSum = 1.0f;
          for (int i = 1; i <= 7; ++i) {
            const float d = static_cast<float>(i) * stepPx;
            const float wt = expf(-d * d * inv2s2);
            const float du = (ax * d) / static_cast<float>(w2);
            const float dv = (ay * d) / static_cast<float>(h2);
            const Vec3 cp = sampleBilinearRGBA4(inp, w2, h2, u + du, v + dv);
            const Vec3 cm = sampleBilinearRGBA4(inp, w2, h2, u - du, v - dv);
            acc.x += (cp.x + cm.x) * wt;
            acc.y += (cp.y + cm.y) * wt;
            acc.z += (cp.z + cm.z) * wt;
            wSum += 2.0f * wt;
          }
          const int o = (y * w2 + x) * 4;
          out[o + 0] = acc.x / wSum;
          out[o + 1] = acc.y / wSum;
          out[o + 2] = acc.z / wSum;
          out[o + 3] = 1.0f;
        }
      }
    };
    blurDiff1D(diffA.data(), diffB.data(), 1.0f, 0.0f);
    blurDiff1D(diffB.data(), diffA.data(), 0.0f, 1.0f);
  }

  // Pass 4: Lens Optics (CA + cos^4 Vignette + Decoupled Pro-Mist Diffusion + PCG32 Gate Weave)
  if (isAborted()) return;
  const bool opticsActive =
      p.chromaticAberration > 0.001f ||
      softFocusActive ||
      (p.vignetteEnabled && fabsf(p.vignetteExposure) > 0.002f) ||
      p.damageEnabled;
  if (opticsActive) {
    const float* diffPtr = !diffA.empty() ? diffA.data() : nullptr;
    for (int y = 0; y < height; ++y) {
      if ((y & 15) == 0 && isAborted()) return;
      for (int x = 0; x < width; ++x) {
        const int o = (y * width + x) * 4;
        const Vec3 opt = applyOpticsPixel(current, width, height, diffPtr, w2, h2, x, y, p);
        spare[o + 0] = opt.x;
        spare[o + 1] = opt.y;
        spare[o + 2] = opt.z;
        spare[o + 3] = current[o + 3];
      }
    }
    std::swap(current, spare);
  }

  // Pass 5 + 6: PCG32 Silver-Halide Film Grain + Soft HDR Roll-Off + Display Rec.709 2.4 + Master Mix
  auto softRollHdr = [](float v) -> float {
    v = fmaxf(0.0f, sanitizeFinite(v));
    return v <= 0.96f ? v : 0.96f + (0.04f * (v - 0.96f)) / (v - 0.96f + 0.04f);
  };
  const float mMix = clamp01(p.masterMix);
  for (int y = 0; y < height; ++y) {
    if ((y & 15) == 0 && isAborted()) return;
    const float* sRow = srcRowPtr(y);
    float* dRow = dstRowPtr(y);
    for (int x = 0; x < width; ++x) {
      const int o = (y * width + x) * 4;
      Vec3 cLin = {current[o + 0], current[o + 1], current[o + 2]};
      cLin = applyGrainPixel(cLin, x, y, height, p);
      Vec3 disp = {
        linearToDisplayRec709Ch(softRollHdr(cLin.x)),
        linearToDisplayRec709Ch(softRollHdr(cLin.y)),
        linearToDisplayRec709Ch(softRollHdr(cLin.z))
      };
      if (mMix < 0.999f) {
        const Vec3 rawRgb = {
          sanitizeFinite(sRow[x * 4 + 0]),
          sanitizeFinite(sRow[x * 4 + 1]),
          sanitizeFinite(sRow[x * 4 + 2])
        };
        const Vec3 baseDisp = applyInputStage(rawRgb, p.inputSpaceIdx, p.exposureEv, p.tempShift, p.tintShift);
        disp.x = baseDisp.x + (disp.x - baseDisp.x) * mMix;
        disp.y = baseDisp.y + (disp.y - baseDisp.y) * mMix;
        disp.z = baseDisp.z + (disp.z - baseDisp.z) * mMix;
      }
      dRow[x * 4 + 0] = disp.x;
      dRow[x * 4 + 1] = disp.y;
      dRow[x * 4 + 2] = disp.z;
      dRow[x * 4 + 3] = current[o + 3];
    }
  }
}

} // namespace gsfilm
