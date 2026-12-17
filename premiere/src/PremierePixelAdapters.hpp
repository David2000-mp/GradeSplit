// GradeSplitFilm — Adobe Premiere Pro & After Effects Pixel Format Adapters (Apache-2.0)
// Bridges Adobe's native pixel layouts (Premiere BGRA_4444_32f, AE ARGB8, AE ARGB16 [0..32768])
// directly into GradeSplitFilm's canonical float32 RGBA pipeline in `core/include`.
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <vector>
#include "gradesplit_cpu_pipeline.hpp"

namespace gsfilm {
namespace premiere {

inline float clamp01f(float v) {
  return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
}

/**
 * Premiere Pro 32-bit float BGRA (PrPixelFormat_BGRA_4444_32f) -> RGBA32F
 */
inline void convertBgra32fToRgba32f(
    const float* srcBgra,
    float* dstRgba,
    int width,
    int height,
    ptrdiff_t srcRowBytes = 0) {
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  for (int y = 0; y < height; ++y) {
    const float* s = reinterpret_cast<const float*>(
        reinterpret_cast<const uint8_t*>(srcBgra) + static_cast<ptrdiff_t>(y) * sRowB);
    float* d = dstRgba + static_cast<size_t>(y) * width * 4u;
    for (int x = 0; x < width; ++x) {
      d[x * 4 + 0] = s[x * 4 + 2]; // R <- B-slot[2]
      d[x * 4 + 1] = s[x * 4 + 1]; // G
      d[x * 4 + 2] = s[x * 4 + 0]; // B <- R-slot[0]
      d[x * 4 + 3] = s[x * 4 + 3]; // A
    }
  }
}

/**
 * RGBA32F -> Premiere Pro 32-bit float BGRA (PrPixelFormat_BGRA_4444_32f)
 */
inline void convertRgba32fToBgra32f(
    const float* srcRgba,
    float* dstBgra,
    int width,
    int height,
    ptrdiff_t dstRowBytes = 0) {
  const ptrdiff_t dRowB = dstRowBytes != 0 ? dstRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  for (int y = 0; y < height; ++y) {
    const float* s = srcRgba + static_cast<size_t>(y) * width * 4u;
    float* d = reinterpret_cast<float*>(
        reinterpret_cast<uint8_t*>(dstBgra) + static_cast<ptrdiff_t>(y) * dRowB);
    for (int x = 0; x < width; ++x) {
      d[x * 4 + 0] = s[x * 4 + 2]; // B
      d[x * 4 + 1] = s[x * 4 + 1]; // G
      d[x * 4 + 2] = s[x * 4 + 0]; // R
      d[x * 4 + 3] = s[x * 4 + 3]; // A
    }
  }
}

/**
 * After Effects / Premiere 8-bit ARGB (PF_Pixel8: A, R, G, B) -> RGBA32F
 */
inline void convertArgb8ToRgba32f(
    const uint8_t* srcArgb,
    float* dstRgba,
    int width,
    int height,
    ptrdiff_t srcRowBytes = 0) {
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4;
  constexpr float kInv255 = 1.0f / 255.0f;
  for (int y = 0; y < height; ++y) {
    const uint8_t* s = srcArgb + static_cast<ptrdiff_t>(y) * sRowB;
    float* d = dstRgba + static_cast<size_t>(y) * width * 4u;
    for (int x = 0; x < width; ++x) {
      d[x * 4 + 0] = static_cast<float>(s[x * 4 + 1]) * kInv255;
      d[x * 4 + 1] = static_cast<float>(s[x * 4 + 2]) * kInv255;
      d[x * 4 + 2] = static_cast<float>(s[x * 4 + 3]) * kInv255;
      d[x * 4 + 3] = static_cast<float>(s[x * 4 + 0]) * kInv255;
    }
  }
}

/**
 * RGBA32F -> After Effects / Premiere 8-bit ARGB (PF_Pixel8: A, R, G, B)
 */
inline void convertRgba32fToArgb8(
    const float* srcRgba,
    uint8_t* dstArgb,
    int width,
    int height,
    ptrdiff_t dstRowBytes = 0) {
  const ptrdiff_t dRowB = dstRowBytes != 0 ? dstRowBytes : static_cast<ptrdiff_t>(width) * 4;
  for (int y = 0; y < height; ++y) {
    const float* s = srcRgba + static_cast<size_t>(y) * width * 4u;
    uint8_t* d = dstArgb + static_cast<ptrdiff_t>(y) * dRowB;
    for (int x = 0; x < width; ++x) {
      d[x * 4 + 0] = static_cast<uint8_t>(clamp01f(s[x * 4 + 3]) * 255.0f + 0.5f);
      d[x * 4 + 1] = static_cast<uint8_t>(clamp01f(s[x * 4 + 0]) * 255.0f + 0.5f);
      d[x * 4 + 2] = static_cast<uint8_t>(clamp01f(s[x * 4 + 1]) * 255.0f + 0.5f);
      d[x * 4 + 3] = static_cast<uint8_t>(clamp01f(s[x * 4 + 2]) * 255.0f + 0.5f);
    }
  }
}

/**
 * After Effects 16-bit ARGB (PF_Pixel16: range 0..32768!) -> RGBA32F
 */
inline void convertArgb16ToRgba32f(
    const uint16_t* srcArgb16,
    float* dstRgba,
    int width,
    int height,
    ptrdiff_t srcRowBytes = 0) {
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(uint16_t);
  constexpr float kInv32768 = 1.0f / 32768.0f;
  for (int y = 0; y < height; ++y) {
    const uint16_t* s = reinterpret_cast<const uint16_t*>(
        reinterpret_cast<const uint8_t*>(srcArgb16) + static_cast<ptrdiff_t>(y) * sRowB);
    float* d = dstRgba + static_cast<size_t>(y) * width * 4u;
    for (int x = 0; x < width; ++x) {
      d[x * 4 + 0] = static_cast<float>(s[x * 4 + 1]) * kInv32768;
      d[x * 4 + 1] = static_cast<float>(s[x * 4 + 2]) * kInv32768;
      d[x * 4 + 2] = static_cast<float>(s[x * 4 + 3]) * kInv32768;
      d[x * 4 + 3] = static_cast<float>(s[x * 4 + 0]) * kInv32768;
    }
  }
}

/**
 * RGBA32F -> After Effects 16-bit ARGB (PF_Pixel16: range 0..32768)
 */
inline void convertRgba32fToArgb16(
    const float* srcRgba,
    uint16_t* dstArgb16,
    int width,
    int height,
    ptrdiff_t dstRowBytes = 0) {
  const ptrdiff_t dRowB = dstRowBytes != 0 ? dstRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(uint16_t);
  for (int y = 0; y < height; ++y) {
    const float* s = srcRgba + static_cast<size_t>(y) * width * 4u;
    uint16_t* d = reinterpret_cast<uint16_t*>(
        reinterpret_cast<uint8_t*>(dstArgb16) + static_cast<ptrdiff_t>(y) * dRowB);
    for (int x = 0; x < width; ++x) {
      d[x * 4 + 0] = static_cast<uint16_t>(clamp01f(s[x * 4 + 3]) * 32768.0f + 0.5f);
      d[x * 4 + 1] = static_cast<uint16_t>(clamp01f(s[x * 4 + 0]) * 32768.0f + 0.5f);
      d[x * 4 + 2] = static_cast<uint16_t>(clamp01f(s[x * 4 + 1]) * 32768.0f + 0.5f);
      d[x * 4 + 3] = static_cast<uint16_t>(clamp01f(s[x * 4 + 2]) * 32768.0f + 0.5f);
    }
  }
}

/**
 * Full Premiere Pro CPU 32-bit float BGRA pipeline (100% mathematical parity with DaVinci OFX & WebGL2).
 */
inline void runPremiereCpuPipelineBgra32f(
    const float* srcBgra,
    float* dstBgra,
    int width,
    int height,
    const KernelParams& p,
    ptrdiff_t srcRowBytes = 0,
    ptrdiff_t dstRowBytes = 0,
    AbortCheckFn shouldAbort = nullptr,
    void* abortCtx = nullptr) {
  const size_t n4 = static_cast<size_t>(width) * static_cast<size_t>(height) * 4u;
  std::vector<float> tmpIn(n4);
  std::vector<float> tmpOut(n4);
  convertBgra32fToRgba32f(srcBgra, tmpIn.data(), width, height, srcRowBytes);
  runCpuFullPipelineRGBA(tmpIn.data(), tmpOut.data(), width, height, p, 0, 0, shouldAbort, abortCtx);
  convertRgba32fToBgra32f(tmpOut.data(), dstBgra, width, height, dstRowBytes);
}

inline void runPremiereCpuPipelineArgb8(
    const uint8_t* srcArgb,
    uint8_t* dstArgb,
    int width,
    int height,
    const KernelParams& p,
    ptrdiff_t srcRowBytes = 0,
    ptrdiff_t dstRowBytes = 0,
    AbortCheckFn shouldAbort = nullptr,
    void* abortCtx = nullptr) {
  const size_t n4 = static_cast<size_t>(width) * static_cast<size_t>(height) * 4u;
  std::vector<float> tmpIn(n4);
  std::vector<float> tmpOut(n4);
  convertArgb8ToRgba32f(srcArgb, tmpIn.data(), width, height, srcRowBytes);
  runCpuFullPipelineRGBA(tmpIn.data(), tmpOut.data(), width, height, p, 0, 0, shouldAbort, abortCtx);
  convertRgba32fToArgb8(tmpOut.data(), dstArgb, width, height, dstRowBytes);
}

inline void runPremiereCpuPipelineArgb16(
    const uint16_t* srcArgb16,
    uint16_t* dstArgb16,
    int width,
    int height,
    const KernelParams& p,
    ptrdiff_t srcRowBytes = 0,
    ptrdiff_t dstRowBytes = 0,
    AbortCheckFn shouldAbort = nullptr,
    void* abortCtx = nullptr) {
  const size_t n4 = static_cast<size_t>(width) * static_cast<size_t>(height) * 4u;
  std::vector<float> tmpIn(n4);
  std::vector<float> tmpOut(n4);
  convertArgb16ToRgba32f(srcArgb16, tmpIn.data(), width, height, srcRowBytes);
  runCpuFullPipelineRGBA(tmpIn.data(), tmpOut.data(), width, height, p, 0, 0, shouldAbort, abortCtx);
  convertRgba32fToArgb16(tmpOut.data(), dstArgb16, width, height, dstRowBytes);
}

} // namespace premiere
} // namespace gsfilm
