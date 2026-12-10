// GradeSplitFilm — Native CUDA GPU Kernels for DaVinci Resolve OpenFX (Apache-2.0)
//
// Operates strictly asynchronously on DaVinci Resolve's host-provided cudaStream_t
// directly on GPU float4 RGBA buffers (ZERO CPU-GPU image copies!).
// Uses a thread-safe reusable device buffer pool capped cleanly for RTX 5060 8 GB
// (1080p ~ 99 MB float4, 4K UHD ~ 399 MB float4, 6K ~ 1024 MB float4 < 1.5 GB cap).
//
// Targets: NVIDIA Blackwell sm_120 (RTX 5060) + sm_86/sm_89 + PTX compute_120.

#include <cuda_runtime.h>
#include <algorithm>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include "gradesplit_optics.hpp"

using namespace gsfilm;

namespace {

// Thread-safe high-water-mark GPU buffer pool:
//   - Zero cudaMalloc/cudaFree when alternating viewer (1080p/4K) <-> thumbnails (360x202)
//   - Synchronizes device before any buffer growth or final teardown
//   - Ref-counted across multiple OpenFX node instances so deleting one node never frees VRAM in use
struct CudaBufferPool {
  std::mutex mtx;
  size_t capFullPx = 0;
  size_t capHalfPx = 0;
  size_t capQ4Px = 0;
  size_t capQ8Px = 0;
  size_t capQ16Px = 0;
  size_t totalAllocatedBytes = 0;

  float* pingA = nullptr;
  float* pingB = nullptr;
  float* halA = nullptr;
  float* halB = nullptr;
  float* diffA = nullptr;
  float* diffB = nullptr;
  float* mip0 = nullptr;
  float* mip1 = nullptr;
  float* mip2 = nullptr;
  float* mip3 = nullptr;
  float* up2 = nullptr;
  float* up1 = nullptr;
  float* up0 = nullptr;

  static void safeFree(float*& ptr) {
    if (ptr) {
      cudaFree(ptr);
      ptr = nullptr;
    }
  }

  void releaseUnlocked() {
    if (totalAllocatedBytes > 0) {
      cudaDeviceSynchronize();
    }
    safeFree(pingA); safeFree(pingB);
    safeFree(halA);  safeFree(halB);
    safeFree(diffA); safeFree(diffB);
    safeFree(mip0);  safeFree(mip1); safeFree(mip2); safeFree(mip3);
    safeFree(up2);   safeFree(up1);  safeFree(up0);
    capFullPx = capHalfPx = capQ4Px = capQ8Px = capQ16Px = 0;
    totalAllocatedBytes = 0;
  }

  bool ensure(int w, int h) {
    const int w2 = std::max(1, w / 2), h2 = std::max(1, h / 2);
    const int w4 = std::max(1, w / 4), h4 = std::max(1, h / 4);
    const int w8 = std::max(1, w / 8), h8 = std::max(1, h / 8);
    const int w16 = std::max(1, w / 16), h16 = std::max(1, h / 16);

    const size_t needFull = static_cast<size_t>(w) * static_cast<size_t>(h);
    const size_t needHalf = static_cast<size_t>(w2) * static_cast<size_t>(h2);
    const size_t needQ4   = static_cast<size_t>(w4) * static_cast<size_t>(h4);
    const size_t needQ8   = static_cast<size_t>(w8) * static_cast<size_t>(h8);
    const size_t needQ16  = static_cast<size_t>(w16) * static_cast<size_t>(h16);

    if (pingA != nullptr &&
        needFull <= capFullPx && needHalf <= capHalfPx &&
        needQ4 <= capQ4Px && needQ8 <= capQ8Px && needQ16 <= capQ16Px) {
      return true;
    }

    const size_t newFull = std::max(capFullPx, needFull);
    const size_t newHalf = std::max(capHalfPx, needHalf);
    const size_t newQ4   = std::max(capQ4Px, needQ4);
    const size_t newQ8   = std::max(capQ8Px, needQ8);
    const size_t newQ16  = std::max(capQ16Px, needQ16);

    releaseUnlocked();

    auto allocPx = [&](float*& ptr, size_t nPx) -> bool {
      const size_t bytes = nPx * 4u * sizeof(float);
      if (cudaMalloc(&ptr, bytes) != cudaSuccess) return false;
      totalAllocatedBytes += bytes;
      return true;
    };

    bool ok =
        allocPx(pingA, newFull) && allocPx(pingB, newFull) &&
        allocPx(halA, newHalf)  && allocPx(halB, newHalf) &&
        allocPx(diffA, newHalf) && allocPx(diffB, newHalf) &&
        allocPx(mip0, newHalf)  && allocPx(mip1, newQ4) && allocPx(mip2, newQ8) && allocPx(mip3, newQ16) &&
        allocPx(up2, newQ8)     && allocPx(up1, newQ4)  && allocPx(up0, newHalf);

    if (!ok) {
      releaseUnlocked();
      return false;
    }
    capFullPx = newFull;
    capHalfPx = newHalf;
    capQ4Px   = newQ4;
    capQ8Px   = newQ8;
    capQ16Px  = newQ16;
    return true;
  }

  ~CudaBufferPool() {
    releaseUnlocked();
  }
};

CudaBufferPool g_cudaPool;
std::atomic<int> g_ofxInstanceRefs{0};

// ============================================================================
// CUDA KERNELS
// ============================================================================

__global__ void kFilmColorToLinear(
    int w, int h, ptrdiff_t srcRowBytes, KernelParams p,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float* sRow = reinterpret_cast<const float*>(
      reinterpret_cast<const uint8_t*>(src) + static_cast<ptrdiff_t>(y) * srcRowBytes);
  const int o = (y * w + x) * 4;
  const Vec3 inRgb = {sRow[x * 4 + 0], sRow[x * 4 + 1], sRow[x * 4 + 2]};
  const Vec3 lin = evaluateFilmColorStageToLinear(inRgb, p);
  dst[o + 0] = lin.x;
  dst[o + 1] = lin.y;
  dst[o + 2] = lin.z;
  dst[o + 3] = sRow[x * 4 + 3];
}

__global__ void kHalationExtract(
    int sw, int sh, int dw, int dh, float threshold,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const Vec3 c = sampleBilinearRGBA4(src, sw, sh, u, v);
  const float Y = luma709(c);
  const float tLin = powf(clampf(threshold, 0.05f, 0.99f), 2.4f);
  const float knee = 0.08f;
  const float gate = smoothstepf(tLin - knee, tLin + knee, Y);
  const float excess = fmaxf(0.0f, Y - tLin * 0.85f);
  const float sc = (gate * excess) / fmaxf(Y, 1e-5f);
  const int o = (y * dw + x) * 4;
  dst[o + 0] = c.x * sc;
  dst[o + 1] = c.y * sc;
  dst[o + 2] = c.z * sc;
  dst[o + 3] = 1.0f;
}

__global__ void kHalationBlur1D(
    int w, int h, float ax, float ay, float radiusPx,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const float sigma1 = fmaxf(0.8f, radiusPx * 0.35f);
  const float sigma2 = fmaxf(1.8f, radiusPx * 1.0f);
  const float stride = fmaxf(1.0f, radiusPx / 14.0f);

  Vec3 acc = sampleBilinearRGBA4(src, w, h, u, v);
  float wSum = 1.0f;
  for (int i = 1; i <= 20; ++i) {
    const float d = static_cast<float>(i) * stride;
    const float wt = 0.55f * expf(-d / sigma1) + 0.45f * expf(-d / sigma2);
    const float du = (ax * d) / static_cast<float>(w);
    const float dv = (ay * d) / static_cast<float>(h);
    const Vec3 cp = sampleBilinearRGBA4(src, w, h, u + du, v + dv);
    const Vec3 cm = sampleBilinearRGBA4(src, w, h, u - du, v - dv);
    acc.x += (cp.x + cm.x) * wt;
    acc.y += (cp.y + cm.y) * wt;
    acc.z += (cp.z + cm.z) * wt;
    wSum += 2.0f * wt;
  }
  const int o = (y * w + x) * 4;
  dst[o + 0] = acc.x / wSum;
  dst[o + 1] = acc.y / wSum;
  dst[o + 2] = acc.z / wSum;
  dst[o + 3] = 1.0f;
}

__device__ inline Vec3 extractBloomKnee(Vec3 c, float tLin) {
  const float Y = luma709(c);
  const float knee = 0.12f;
  float soft = clampf(Y - tLin + knee, 0.0f, 2.0f * knee);
  soft = (soft * soft) / (4.0f * knee + 1e-5f);
  const float contrib = fmaxf(fmaxf(0.0f, Y - tLin), soft);
  const float sc = contrib / fmaxf(Y, 1e-5f);
  return {c.x * sc, c.y * sc, c.z * sc};
}

__global__ void kBloomExtractKaris(
    int sw, int sh, int dw, int dh, float threshold,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const float hx = 0.5f / static_cast<float>(sw);
  const float hy = 0.5f / static_cast<float>(sh);
  const float tLin = powf(clampf(threshold, 0.1f, 0.99f), 2.4f);

  const Vec3 c0 = extractBloomKnee(sampleBilinearRGBA4(src, sw, sh, u - hx, v - hy), tLin);
  const Vec3 c1 = extractBloomKnee(sampleBilinearRGBA4(src, sw, sh, u + hx, v - hy), tLin);
  const Vec3 c2 = extractBloomKnee(sampleBilinearRGBA4(src, sw, sh, u - hx, v + hy), tLin);
  const Vec3 c3 = extractBloomKnee(sampleBilinearRGBA4(src, sw, sh, u + hx, v + hy), tLin);

  const float w0 = 1.0f / (1.0f + luma709(c0));
  const float w1 = 1.0f / (1.0f + luma709(c1));
  const float w2k = 1.0f / (1.0f + luma709(c2));
  const float w3k = 1.0f / (1.0f + luma709(c3));
  const float invW = 1.0f / fmaxf(w0 + w1 + w2k + w3k, 1e-5f);

  const int o = (y * dw + x) * 4;
  dst[o + 0] = (c0.x * w0 + c1.x * w1 + c2.x * w2k + c3.x * w3k) * invW;
  dst[o + 1] = (c0.y * w0 + c1.y * w1 + c2.y * w2k + c3.y * w3k) * invW;
  dst[o + 2] = (c0.z * w0 + c1.z * w1 + c2.z * w2k + c3.z * w3k) * invW;
  dst[o + 3] = 1.0f;
}

__global__ void kBloomDownsample(
    int sw, int sh, int dw, int dh,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const float dx = 1.0f / static_cast<float>(sw);
  const float dy = 1.0f / static_cast<float>(sh);

  const Vec3 c00 = sampleBilinearRGBA4(src, sw, sh, u, v);
  const Vec3 cl = sampleBilinearRGBA4(src, sw, sh, u - dx, v);
  const Vec3 cr = sampleBilinearRGBA4(src, sw, sh, u + dx, v);
  const Vec3 cu = sampleBilinearRGBA4(src, sw, sh, u, v - dy);
  const Vec3 cd = sampleBilinearRGBA4(src, sw, sh, u, v + dy);
  const Vec3 c1 = sampleBilinearRGBA4(src, sw, sh, u - dx, v - dy);
  const Vec3 c2 = sampleBilinearRGBA4(src, sw, sh, u + dx, v - dy);
  const Vec3 c3 = sampleBilinearRGBA4(src, sw, sh, u - dx, v + dy);
  const Vec3 c4 = sampleBilinearRGBA4(src, sw, sh, u + dx, v + dy);

  const int o = (y * dw + x) * 4;
  dst[o + 0] = c00.x * 0.25f + (cl.x + cr.x + cu.x + cd.x) * 0.125f + (c1.x + c2.x + c3.x + c4.x) * 0.0625f;
  dst[o + 1] = c00.y * 0.25f + (cl.y + cr.y + cu.y + cd.y) * 0.125f + (c1.y + c2.y + c3.y + c4.y) * 0.0625f;
  dst[o + 2] = c00.z * 0.25f + (cl.z + cr.z + cu.z + cd.z) * 0.125f + (c1.z + c2.z + c3.z + c4.z) * 0.0625f;
  dst[o + 3] = 1.0f;
}

__global__ void kBloomUpsample(
    int lw, int lh, int hw, int hh, float radiusW,
    const float* __restrict__ low, const float* __restrict__ high, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= hw || y >= hh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(hw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(hh);
  const float spread = 0.75f + 0.65f * radiusW;
  const float dx = spread / static_cast<float>(lw);
  const float dy = spread / static_cast<float>(lh);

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
  dst[o + 0] = (high[o + 0] + ux * radiusW) * 0.65f;
  dst[o + 1] = (high[o + 1] + uy * radiusW) * 0.65f;
  dst[o + 2] = (high[o + 2] + uz * radiusW) * 0.65f;
  dst[o + 3] = 1.0f;
}

__global__ void kCombineHalationBloom(
    int w, int h, int w2, int h2, KernelParams p,
    const float* __restrict__ base, const float* __restrict__ hal, const float* __restrict__ blm,
    float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const int o = (y * w + x) * 4;
  const Vec3 b = {base[o + 0], base[o + 1], base[o + 2]};
  const Vec3 hS = hal ? sampleBilinearRGBA4(hal, w2, h2, u, v) : Vec3{0, 0, 0};
  const Vec3 blS = blm ? sampleBilinearRGBA4(blm, w2, h2, u, v) : Vec3{0, 0, 0};
  const Vec3 comb = combineHalationBloomPixel(b, hS, blS, p);
  dst[o + 0] = comb.x;
  dst[o + 1] = comb.y;
  dst[o + 2] = comb.z;
  dst[o + 3] = base[o + 3];
}

__global__ void kDiffuseDownsample(
    int sw, int sh, int dw, int dh,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const Vec3 c = sampleBilinearRGBA4(src, sw, sh, u, v);
  const int o = (y * dw + x) * 4;
  dst[o + 0] = c.x; dst[o + 1] = c.y; dst[o + 2] = c.z; dst[o + 3] = 1.0f;
}

__global__ void kDiffuseBlur1D(
    int w, int h, float ax, float ay, float sigma,
    const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const float inv2s2 = 1.0f / (2.0f * sigma * sigma);
  const float stepPx = fmaxf(1.0f, sigma * 0.45f);
  Vec3 acc = sampleBilinearRGBA4(src, w, h, u, v);
  float wSum = 1.0f;
  for (int i = 1; i <= 7; ++i) {
    const float d = static_cast<float>(i) * stepPx;
    const float wt = expf(-d * d * inv2s2);
    const float du = (ax * d) / static_cast<float>(w);
    const float dv = (ay * d) / static_cast<float>(h);
    const Vec3 cp = sampleBilinearRGBA4(src, w, h, u + du, v + dv);
    const Vec3 cm = sampleBilinearRGBA4(src, w, h, u - du, v - dv);
    acc.x += (cp.x + cm.x) * wt;
    acc.y += (cp.y + cm.y) * wt;
    acc.z += (cp.z + cm.z) * wt;
    wSum += 2.0f * wt;
  }
  const int o = (y * w + x) * 4;
  dst[o + 0] = acc.x / wSum;
  dst[o + 1] = acc.y / wSum;
  dst[o + 2] = acc.z / wSum;
  dst[o + 3] = 1.0f;
}

__global__ void kOpticsPass(
    int w, int h, int w2, int h2, KernelParams p,
    const float* __restrict__ src, const float* __restrict__ diffHalf, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const int o = (y * w + x) * 4;
  const Vec3 opt = applyOpticsPixel(src, w, h, diffHalf, w2, h2, x, y, p);
  dst[o + 0] = opt.x;
  dst[o + 1] = opt.y;
  dst[o + 2] = opt.z;
  dst[o + 3] = src[o + 3];
}

__global__ void kGrainAndDisplayEncode(
    int w, int h, ptrdiff_t srcRowBytes, ptrdiff_t dstRowBytes, KernelParams p,
    const float* __restrict__ origSrc, const float* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const int o = (y * w + x) * 4;
  Vec3 cLin = {src[o + 0], src[o + 1], src[o + 2]};
  cLin = applyGrainPixel(cLin, x, y, h, p);
  Vec3 disp = {
    linearToDisplayRec709Ch(cLin.x),
    linearToDisplayRec709Ch(cLin.y),
    linearToDisplayRec709Ch(cLin.z)
  };
  const float mMix = clamp01(p.masterMix);
  if (mMix < 0.999f) {
    const float* sRow = reinterpret_cast<const float*>(
        reinterpret_cast<const uint8_t*>(origSrc) + static_cast<ptrdiff_t>(y) * srcRowBytes);
    const Vec3 rawRgb = {sRow[x * 4 + 0], sRow[x * 4 + 1], sRow[x * 4 + 2]};
    const Vec3 baseDisp = applyInputStage(rawRgb, p.inputSpaceIdx, p.exposureEv, p.tempShift, p.tintShift);
    disp.x = baseDisp.x + (disp.x - baseDisp.x) * mMix;
    disp.y = baseDisp.y + (disp.y - baseDisp.y) * mMix;
    disp.z = baseDisp.z + (disp.z - baseDisp.z) * mMix;
  }
  float* dRow = reinterpret_cast<float*>(
      reinterpret_cast<uint8_t*>(dst) + static_cast<ptrdiff_t>(y) * dstRowBytes);
  dRow[x * 4 + 0] = disp.x;
  dRow[x * 4 + 1] = disp.y;
  dRow[x * 4 + 2] = disp.z;
  dRow[x * 4 + 3] = src[o + 3];
}

inline dim3 grid2D(int w, int h, dim3 blk) {
  return dim3((w + blk.x - 1) / blk.x, (h + blk.y - 1) / blk.y, 1);
}

} // namespace

// Public strided entry point called from GradeSplitOfxPlugin.cpp (handles arbitrary OFX rowBytes padding)
extern "C" bool RunGradeSplitCudaPipelineStrided(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba,
    float* d_OutputRgba) {
  if (!paramsPtr || !d_InputRgba || !d_OutputRgba || width <= 0 || height <= 0) return false;
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  const ptrdiff_t dRowB = dstRowBytes != 0 ? dstRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  const KernelParams p = *paramsPtr;
  cudaStream_t stream = static_cast<cudaStream_t>(p_Stream);

  std::lock_guard<std::mutex> lock(g_cudaPool.mtx);
  if (!g_cudaPool.ensure(width, height)) return false;

  const dim3 blk(16, 16, 1);
  const int w2 = std::max(1, width / 2), h2 = std::max(1, height / 2);
  const int w4 = std::max(1, width / 4), h4 = std::max(1, height / 4);
  const int w8 = std::max(1, width / 8), h8 = std::max(1, height / 8);
  const int w16 = std::max(1, width / 16), h16 = std::max(1, height / 16);

  // Pass 0: Input CST + Film Engine -> Linear RGBA (pingA)
  kFilmColorToLinear<<<grid2D(width, height, blk), blk, 0, stream>>>(
      width, height, sRowB, p, d_InputRgba, g_cudaPool.pingA);

  float* current = g_cudaPool.pingA;
  float* spare = g_cudaPool.pingB;

  const bool halActive = p.halationEnabled && p.halationAmount > 0.001f;
  const bool bloomActive = p.bloomEnabled && p.bloomAmount > 0.001f;
  const bool softFocusActive = p.softFocus > 0.001f;

  // Pass 1: Halation (W/2 x H/2)
  if (halActive) {
    kHalationExtract<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        width, height, w2, h2, p.halationThreshold, current, g_cudaPool.halA);
    const float radiusPx = clampf(p.halationRadius, 0.1f, 2.0f) * clampf(static_cast<float>(w2) * 0.025f, 3.0f, 28.0f);
    kHalationBlur1D<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        w2, h2, 1.0f, 0.0f, radiusPx, g_cudaPool.halA, g_cudaPool.halB);
    kHalationBlur1D<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        w2, h2, 0.0f, 1.0f, radiusPx, g_cudaPool.halB, g_cudaPool.halA);
  }

  // Pass 2: Bloom Pyramid (Karis Extract + 4-Level Downsample + Tent Upsample)
  if (bloomActive) {
    kBloomExtractKaris<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        width, height, w2, h2, p.bloomThreshold, current, g_cudaPool.mip0);
    kBloomDownsample<<<grid2D(w4, h4, blk), blk, 0, stream>>>(w2, h2, w4, h4, g_cudaPool.mip0, g_cudaPool.mip1);
    kBloomDownsample<<<grid2D(w8, h8, blk), blk, 0, stream>>>(w4, h4, w8, h8, g_cudaPool.mip1, g_cudaPool.mip2);
    kBloomDownsample<<<grid2D(w16, h16, blk), blk, 0, stream>>>(w8, h8, w16, h16, g_cudaPool.mip2, g_cudaPool.mip3);

    const float radiusW = clampf(p.bloomRadius / 2.0f, 0.15f, 1.0f);
    kBloomUpsample<<<grid2D(w8, h8, blk), blk, 0, stream>>>(w16, h16, w8, h8, radiusW, g_cudaPool.mip3, g_cudaPool.mip2, g_cudaPool.up2);
    kBloomUpsample<<<grid2D(w4, h4, blk), blk, 0, stream>>>(w8, h8, w4, h4, radiusW, g_cudaPool.up2, g_cudaPool.mip1, g_cudaPool.up1);
    kBloomUpsample<<<grid2D(w2, h2, blk), blk, 0, stream>>>(w4, h4, w2, h2, radiusW, g_cudaPool.up1, g_cudaPool.mip0, g_cudaPool.up0);
  }

  // Pass 3: Combine Halation + Bloom in Linear Light
  if (halActive || bloomActive) {
    kCombineHalationBloom<<<grid2D(width, height, blk), blk, 0, stream>>>(
        width, height, w2, h2, p,
        current,
        halActive ? g_cudaPool.halA : nullptr,
        bloomActive ? g_cudaPool.up0 : nullptr,
        spare);
    std::swap(current, spare);
  }

  // Pass 3b: Decoupled Full-Range Optical Diffusion (Pro-Mist) separable blur (independent of Bloom!)
  if (softFocusActive) {
    kDiffuseDownsample<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        width, height, w2, h2, current, g_cudaPool.diffA);
    const float sigma = clampf(static_cast<float>(w2) * 0.0045f, 1.4f, 8.5f);
    kDiffuseBlur1D<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        w2, h2, 1.0f, 0.0f, sigma, g_cudaPool.diffA, g_cudaPool.diffB);
    kDiffuseBlur1D<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        w2, h2, 0.0f, 1.0f, sigma, g_cudaPool.diffB, g_cudaPool.diffA);
  }

  // Pass 4: Lens Optics
  const bool opticsActive =
      p.chromaticAberration > 0.001f ||
      softFocusActive ||
      (p.vignetteEnabled && fabsf(p.vignetteExposure) > 0.002f) ||
      p.damageEnabled;
  if (opticsActive) {
    kOpticsPass<<<grid2D(width, height, blk), blk, 0, stream>>>(
        width, height, w2, h2, p,
        current,
        softFocusActive ? g_cudaPool.diffA : nullptr,
        spare);
    std::swap(current, spare);
  }

  // Pass 5 + 6: PCG32 Grain + Display Rec.709 2.4 + Master Mix -> Resolve Output Buffer
  kGrainAndDisplayEncode<<<grid2D(width, height, blk), blk, 0, stream>>>(
      width, height, sRowB, dRowB, p, d_InputRgba, current, d_OutputRgba);

  return cudaGetLastError() == cudaSuccess;
}

extern "C" bool RunGradeSplitCudaPipeline(
    void* p_Stream,
    int width,
    int height,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba,
    float* d_OutputRgba) {
  return RunGradeSplitCudaPipelineStrided(
      p_Stream, width, height, 0, 0, paramsPtr, d_InputRgba, d_OutputRgba);
}

extern "C" size_t GetGradeSplitCudaPoolBytes() {
  std::lock_guard<std::mutex> lock(g_cudaPool.mtx);
  return g_cudaPool.totalAllocatedBytes;
}

extern "C" void RetainGradeSplitCudaPool() {
  g_ofxInstanceRefs.fetch_add(1, std::memory_order_relaxed);
}

extern "C" void ReleaseGradeSplitCudaPoolRef() {
  if (g_ofxInstanceRefs.fetch_sub(1, std::memory_order_acq_rel) <= 1) {
    g_ofxInstanceRefs.store(0, std::memory_order_relaxed);
    std::lock_guard<std::mutex> lock(g_cudaPool.mtx);
    g_cudaPool.releaseUnlocked();
  }
}

extern "C" void ReleaseGradeSplitCudaPool() {
  std::lock_guard<std::mutex> lock(g_cudaPool.mtx);
  g_cudaPool.releaseUnlocked();
}
