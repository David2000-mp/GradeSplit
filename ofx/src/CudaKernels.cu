// GradeSplitFilm — Native CUDA GPU Kernels for DaVinci Resolve OpenFX (Apache-2.0)
//
// Production-hardened multi-stream RGBA16F GPU pipeline:
//   - Per-cudaStream_t isolated buffer pools (true multi-stream concurrency, zero cross-stream races)
//   - High-water-mark RGBA16F (__half4, 8 B/px) intermediate buffers:
//       1080p ~ 57.9 MB | 4K UHD ~ 231.6 MB | 6K ~ 593.0 MB (< 600 MB on 8 GB RTX 5060!)
//   - Vectorized 64-bit __ldg() Half4 fetches + cache-optimal 32x8 horizontal / 16x16 vertical blur blocks
//   - Input NaN/Inf sanitization & extended HDR specular headroom into Halation & Bloom
//   - Arbitrary OFX rowBytes stride support (padded / anamorphic / cropped frames)
//   - Ref-counted multi-instance VRAM lifecycle
//
// Targets: NVIDIA Blackwell sm_120 (RTX 5060) + sm_86/sm_89 + PTX compute_120.

#include <cuda_fp16.h>
#include <cuda_runtime.h>
#include <algorithm>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <unordered_map>
#include "gradesplit_optics.hpp"

using namespace gsfilm;

namespace {

// Packed 8-byte RGBA16F pixel (identical precision to OpenEXR / Stage 2 WebGL2 RGBA16F)
struct alignas(8) Half4 {
  __half2 xy;
  __half2 zw;
};

__device__ inline float4 loadHalf4(const Half4* __restrict__ buf, int idx) {
  const uint2 raw = __ldg(reinterpret_cast<const uint2*>(buf + idx));
  const __half2 hxy = *reinterpret_cast<const __half2*>(&raw.x);
  const __half2 hzw = *reinterpret_cast<const __half2*>(&raw.y);
  const float2 fxy = __half22float2(hxy);
  const float2 fzw = __half22float2(hzw);
  return make_float4(fxy.x, fxy.y, fzw.x, fzw.y);
}

__device__ inline void storeHalf4(Half4* __restrict__ buf, int idx, float r, float g, float b, float a) {
  Half4 out;
  out.xy = __floats2half2_rn(clampf(r, -65000.0f, 65000.0f), clampf(g, -65000.0f, 65000.0f));
  out.zw = __floats2half2_rn(clampf(b, -65000.0f, 65000.0f), clampf(a, -65000.0f, 65000.0f));
  *reinterpret_cast<uint2*>(buf + idx) = *reinterpret_cast<const uint2*>(&out);
}

__device__ inline Vec3 sampleBilinearHalf4(
    const Half4* __restrict__ buf, int width, int height, float u, float v) {
  const float fx = clamp01(u) * static_cast<float>(width - 1);
  const float fy = clamp01(v) * static_cast<float>(height - 1);
  const int x0 = static_cast<int>(floorf(fx));
  const int y0 = static_cast<int>(floorf(fy));
  const int x1 = x0 + 1 < width ? x0 + 1 : width - 1;
  const int y1 = y0 + 1 < height ? y0 + 1 : height - 1;
  const float tx = fx - static_cast<float>(x0);
  const float ty = fy - static_cast<float>(y0);

  const float4 c00 = loadHalf4(buf, y0 * width + x0);
  const float4 c10 = loadHalf4(buf, y0 * width + x1);
  const float4 c01 = loadHalf4(buf, y1 * width + x0);
  const float4 c11 = loadHalf4(buf, y1 * width + x1);

  const float w00 = (1.0f - tx) * (1.0f - ty);
  const float w10 = tx * (1.0f - ty);
  const float w01 = (1.0f - tx) * ty;
  const float w11 = tx * ty;

  return {
    c00.x * w00 + c10.x * w10 + c01.x * w01 + c11.x * w11,
    c00.y * w00 + c10.y * w10 + c01.y * w01 + c11.y * w11,
    c00.z * w00 + c10.z * w10 + c01.z * w01 + c11.z * w11
  };
}

// ============================================================================
// PER-STREAM HIGH-WATER-MARK RGBA16F BUFFER POOL
// ============================================================================

struct StreamCudaPool {
  std::mutex slotMtx;
  cudaStream_t ownerStream = nullptr;
  uint64_t lastUsedTick = 0;

  size_t capFullPx = 0;
  size_t capHalfPx = 0;
  size_t capQ4Px = 0;
  size_t capQ8Px = 0;
  size_t capQ16Px = 0;
  size_t totalAllocatedBytes = 0;

  Half4* pingA = nullptr;
  Half4* pingB = nullptr;
  Half4* halA = nullptr;
  Half4* halB = nullptr;
  Half4* diffA = nullptr;
  Half4* diffB = nullptr;
  Half4* mip0 = nullptr;
  Half4* mip1 = nullptr;
  Half4* mip2 = nullptr;
  Half4* mip3 = nullptr;
  Half4* up2 = nullptr;
  Half4* up1 = nullptr;
  Half4* up0 = nullptr;
  float* thumbDev = nullptr; // Lazy 80x45x3 (43.2 KB) raw clip thumbnail for differential Reference Match

  static void safeFree(Half4*& ptr) {
    if (ptr) {
      cudaFree(ptr);
      ptr = nullptr;
    }
  }

  void releaseUnlocked(bool syncOwnerStream) {
    if (totalAllocatedBytes > 0 || thumbDev != nullptr) {
      if (syncOwnerStream && ownerStream != nullptr) {
        cudaStreamSynchronize(ownerStream);
      } else {
        cudaDeviceSynchronize();
      }
    }
    safeFree(pingA); safeFree(pingB);
    safeFree(halA);  safeFree(halB);
    safeFree(diffA); safeFree(diffB);
    safeFree(mip0);  safeFree(mip1); safeFree(mip2); safeFree(mip3);
    safeFree(up2);   safeFree(up1);  safeFree(up0);
    if (thumbDev) {
      cudaFree(thumbDev);
      thumbDev = nullptr;
    }
    capFullPx = capHalfPx = capQ4Px = capQ8Px = capQ16Px = 0;
    totalAllocatedBytes = 0;
  }

  bool ensure(int w, int h, cudaStream_t stream) {
    ownerStream = stream;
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

    releaseUnlocked(true);

    auto allocPx = [&](Half4*& ptr, size_t nPx) -> bool {
      const size_t bytes = nPx * sizeof(Half4);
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
      releaseUnlocked(false);
      return false;
    }
    capFullPx = newFull;
    capHalfPx = newHalf;
    capQ4Px   = newQ4;
    capQ8Px   = newQ8;
    capQ16Px  = newQ16;
    return true;
  }

  ~StreamCudaPool() {
    releaseUnlocked(false);
  }
};

struct StreamPoolManager {
  static constexpr size_t kMaxConcurrentPools = 3u;
  std::mutex mapMtx;
  std::unordered_map<uintptr_t, std::shared_ptr<StreamCudaPool>> pools;
  std::atomic<uint64_t> tick{1u};

  std::shared_ptr<StreamCudaPool> acquire(cudaStream_t stream) {
    const uintptr_t key = reinterpret_cast<uintptr_t>(stream);
    const uint64_t now = tick.fetch_add(1u, std::memory_order_relaxed);
    std::lock_guard<std::mutex> lk(mapMtx);

    auto it = pools.find(key);
    if (it != pools.end()) {
      it->second->lastUsedTick = now;
      return it->second;
    }

    // Evict least-recently-used stream slot if at concurrency cap
    while (pools.size() >= kMaxConcurrentPools) {
      auto lru = pools.begin();
      for (auto cur = pools.begin(); cur != pools.end(); ++cur) {
        if (cur->second->lastUsedTick < lru->second->lastUsedTick) {
          lru = cur;
        }
      }
      auto doomed = lru->second;
      pools.erase(lru);
      // Lock evicted slot to guarantee no active launch is using it, then release its VRAM cleanly
      std::lock_guard<std::mutex> dlk(doomed->slotMtx);
      doomed->releaseUnlocked(true);
    }

    auto created = std::make_shared<StreamCudaPool>();
    created->ownerStream = stream;
    created->lastUsedTick = now;
    pools.emplace(key, created);
    return created;
  }

  size_t totalBytes() {
    std::lock_guard<std::mutex> lk(mapMtx);
    size_t sum = 0;
    for (const auto& kv : pools) {
      sum += kv.second->totalAllocatedBytes;
    }
    return sum;
  }

  size_t activeSlotCount() {
    std::lock_guard<std::mutex> lk(mapMtx);
    return pools.size();
  }

  void releaseAll() {
    std::unordered_map<uintptr_t, std::shared_ptr<StreamCudaPool>> local;
    {
      std::lock_guard<std::mutex> lk(mapMtx);
      local.swap(pools);
    }
    for (auto& kv : local) {
      std::lock_guard<std::mutex> slk(kv.second->slotMtx);
      kv.second->releaseUnlocked(false);
    }
  }
};

StreamPoolManager g_poolMgr;
std::atomic<int> g_ofxInstanceRefs{0};

// ============================================================================
// CUDA KERNELS (RGBA16F INTERNAL + FLOAT32 HOST I/O)
// ============================================================================

__global__ void kFilmColorToLinear(
    int w, int h, ptrdiff_t srcRowBytes, KernelParams p,
    const float* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float* sRow = reinterpret_cast<const float*>(
      reinterpret_cast<const uint8_t*>(src) + static_cast<ptrdiff_t>(y) * srcRowBytes);
  const Vec3 inRgb = {
    sanitizeFinite(sRow[x * 4 + 0]),
    sanitizeFinite(sRow[x * 4 + 1]),
    sanitizeFinite(sRow[x * 4 + 2])
  };
  const float alpha = sanitizeFinite(sRow[x * 4 + 3]);
  const Vec3 lin = evaluateFilmColorStageToLinear(inRgb, p);
  storeHalf4(dst, y * w + x, lin.x, lin.y, lin.z, alpha);
}

__global__ void kHalationExtract(
    int sw, int sh, int dw, int dh, float threshold,
    const Half4* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const Vec3 c = sampleBilinearHalf4(src, sw, sh, u, v);
  const float Y = luma709(c);
  const float tLin = powf(clampf(threshold, 0.05f, 0.99f), 2.4f);
  const float knee = 0.08f;
  const float gate = smoothstepf(tLin - knee, tLin + knee, Y);
  const float excess = fmaxf(0.0f, Y - tLin * 0.85f);
  const float sc = (gate * excess) / fmaxf(Y, 1e-5f);
  storeHalf4(dst, y * dw + x, c.x * sc, c.y * sc, c.z * sc, 1.0f);
}

__global__ void kHalationBlur1D(
    int w, int h, float ax, float ay, float radiusPx,
    const Half4* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const float sigma1 = fmaxf(0.8f, radiusPx * 0.35f);
  const float sigma2 = fmaxf(1.8f, radiusPx * 1.0f);
  const float stride = fmaxf(1.0f, radiusPx / 14.0f);
  const float invW = 1.0f / static_cast<float>(w);
  const float invH = 1.0f / static_cast<float>(h);

  Vec3 acc = sampleBilinearHalf4(src, w, h, u, v);
  float wSum = 1.0f;
  #pragma unroll 4
  for (int i = 1; i <= 20; ++i) {
    const float d = static_cast<float>(i) * stride;
    const float wt = 0.55f * expf(-d / sigma1) + 0.45f * expf(-d / sigma2);
    const float du = ax * d * invW;
    const float dv = ay * d * invH;
    const Vec3 cp = sampleBilinearHalf4(src, w, h, u + du, v + dv);
    const Vec3 cm = sampleBilinearHalf4(src, w, h, u - du, v - dv);
    acc.x += (cp.x + cm.x) * wt;
    acc.y += (cp.y + cm.y) * wt;
    acc.z += (cp.z + cm.z) * wt;
    wSum += 2.0f * wt;
  }
  const float invSum = 1.0f / wSum;
  storeHalf4(dst, y * w + x, acc.x * invSum, acc.y * invSum, acc.z * invSum, 1.0f);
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
    const Half4* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const float hx = 0.5f / static_cast<float>(sw);
  const float hy = 0.5f / static_cast<float>(sh);
  const float tLin = powf(clampf(threshold, 0.1f, 0.99f), 2.4f);

  const Vec3 c0 = extractBloomKnee(sampleBilinearHalf4(src, sw, sh, u - hx, v - hy), tLin);
  const Vec3 c1 = extractBloomKnee(sampleBilinearHalf4(src, sw, sh, u + hx, v - hy), tLin);
  const Vec3 c2 = extractBloomKnee(sampleBilinearHalf4(src, sw, sh, u - hx, v + hy), tLin);
  const Vec3 c3 = extractBloomKnee(sampleBilinearHalf4(src, sw, sh, u + hx, v + hy), tLin);

  const float w0 = 1.0f / (1.0f + luma709(c0));
  const float w1 = 1.0f / (1.0f + luma709(c1));
  const float w2k = 1.0f / (1.0f + luma709(c2));
  const float w3k = 1.0f / (1.0f + luma709(c3));
  const float invW = 1.0f / fmaxf(w0 + w1 + w2k + w3k, 1e-5f);

  storeHalf4(dst, y * dw + x,
      (c0.x * w0 + c1.x * w1 + c2.x * w2k + c3.x * w3k) * invW,
      (c0.y * w0 + c1.y * w1 + c2.y * w2k + c3.y * w3k) * invW,
      (c0.z * w0 + c1.z * w1 + c2.z * w2k + c3.z * w3k) * invW,
      1.0f);
}

__global__ void kBloomDownsample(
    int sw, int sh, int dw, int dh,
    const Half4* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const float dx = 1.0f / static_cast<float>(sw);
  const float dy = 1.0f / static_cast<float>(sh);

  const Vec3 c00 = sampleBilinearHalf4(src, sw, sh, u, v);
  const Vec3 cl = sampleBilinearHalf4(src, sw, sh, u - dx, v);
  const Vec3 cr = sampleBilinearHalf4(src, sw, sh, u + dx, v);
  const Vec3 cu = sampleBilinearHalf4(src, sw, sh, u, v - dy);
  const Vec3 cd = sampleBilinearHalf4(src, sw, sh, u, v + dy);
  const Vec3 c1 = sampleBilinearHalf4(src, sw, sh, u - dx, v - dy);
  const Vec3 c2 = sampleBilinearHalf4(src, sw, sh, u + dx, v - dy);
  const Vec3 c3 = sampleBilinearHalf4(src, sw, sh, u - dx, v + dy);
  const Vec3 c4 = sampleBilinearHalf4(src, sw, sh, u + dx, v + dy);

  storeHalf4(dst, y * dw + x,
      c00.x * 0.25f + (cl.x + cr.x + cu.x + cd.x) * 0.125f + (c1.x + c2.x + c3.x + c4.x) * 0.0625f,
      c00.y * 0.25f + (cl.y + cr.y + cu.y + cd.y) * 0.125f + (c1.y + c2.y + c3.y + c4.y) * 0.0625f,
      c00.z * 0.25f + (cl.z + cr.z + cu.z + cd.z) * 0.125f + (c1.z + c2.z + c3.z + c4.z) * 0.0625f,
      1.0f);
}

__global__ void kBloomUpsample(
    int lw, int lh, int hw, int hh, float radiusW,
    const Half4* __restrict__ low, const Half4* __restrict__ high, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= hw || y >= hh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(hw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(hh);
  const float spread = 0.75f + 0.65f * radiusW;
  const float dx = spread / static_cast<float>(lw);
  const float dy = spread / static_cast<float>(lh);

  const Vec3 c00 = sampleBilinearHalf4(low, lw, lh, u, v);
  const Vec3 cl = sampleBilinearHalf4(low, lw, lh, u - dx, v);
  const Vec3 cr = sampleBilinearHalf4(low, lw, lh, u + dx, v);
  const Vec3 cu = sampleBilinearHalf4(low, lw, lh, u, v - dy);
  const Vec3 cd = sampleBilinearHalf4(low, lw, lh, u, v + dy);
  const Vec3 c1 = sampleBilinearHalf4(low, lw, lh, u - dx, v - dy);
  const Vec3 c2 = sampleBilinearHalf4(low, lw, lh, u + dx, v - dy);
  const Vec3 c3 = sampleBilinearHalf4(low, lw, lh, u - dx, v + dy);
  const Vec3 c4 = sampleBilinearHalf4(low, lw, lh, u + dx, v + dy);

  const float ux = (c00.x * 4.0f + (cl.x + cr.x + cu.x + cd.x) * 2.0f + (c1.x + c2.x + c3.x + c4.x)) * 0.0625f;
  const float uy = (c00.y * 4.0f + (cl.y + cr.y + cu.y + cd.y) * 2.0f + (c1.y + c2.y + c3.y + c4.y)) * 0.0625f;
  const float uz = (c00.z * 4.0f + (cl.z + cr.z + cu.z + cd.z) * 2.0f + (c1.z + c2.z + c3.z + c4.z)) * 0.0625f;

  const float4 hPx = loadHalf4(high, y * hw + x);
  storeHalf4(dst, y * hw + x,
      (hPx.x + ux * radiusW) * 0.65f,
      (hPx.y + uy * radiusW) * 0.65f,
      (hPx.z + uz * radiusW) * 0.65f,
      1.0f);
}

__global__ void kCombineHalationBloom(
    int w, int h, int w2, int h2, KernelParams p,
    const Half4* __restrict__ base, const Half4* __restrict__ hal, const Half4* __restrict__ blm,
    Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const float4 b4 = loadHalf4(base, y * w + x);
  const Vec3 b = {b4.x, b4.y, b4.z};
  const Vec3 hS = hal ? sampleBilinearHalf4(hal, w2, h2, u, v) : Vec3{0, 0, 0};
  const Vec3 blS = blm ? sampleBilinearHalf4(blm, w2, h2, u, v) : Vec3{0, 0, 0};
  const Vec3 comb = combineHalationBloomPixel(b, hS, blS, p);
  storeHalf4(dst, y * w + x, comb.x, comb.y, comb.z, b4.w);
}

__global__ void kDiffuseDownsample(
    int sw, int sh, int dw, int dh,
    const Half4* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= dw || y >= dh) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(dw);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(dh);
  const Vec3 c = sampleBilinearHalf4(src, sw, sh, u, v);
  storeHalf4(dst, y * dw + x, c.x, c.y, c.z, 1.0f);
}

__global__ void kDiffuseBlur1D(
    int w, int h, float ax, float ay, float sigma,
    const Half4* __restrict__ src, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float u = (static_cast<float>(x) + 0.5f) / static_cast<float>(w);
  const float v = (static_cast<float>(y) + 0.5f) / static_cast<float>(h);
  const float inv2s2 = 1.0f / (2.0f * sigma * sigma);
  const float stepPx = fmaxf(1.0f, sigma * 0.45f);
  const float invW = 1.0f / static_cast<float>(w);
  const float invH = 1.0f / static_cast<float>(h);

  Vec3 acc = sampleBilinearHalf4(src, w, h, u, v);
  float wSum = 1.0f;
  #pragma unroll
  for (int i = 1; i <= 7; ++i) {
    const float d = static_cast<float>(i) * stepPx;
    const float wt = expf(-d * d * inv2s2);
    const float du = ax * d * invW;
    const float dv = ay * d * invH;
    const Vec3 cp = sampleBilinearHalf4(src, w, h, u + du, v + dv);
    const Vec3 cm = sampleBilinearHalf4(src, w, h, u - du, v - dv);
    acc.x += (cp.x + cm.x) * wt;
    acc.y += (cp.y + cm.y) * wt;
    acc.z += (cp.z + cm.z) * wt;
    wSum += 2.0f * wt;
  }
  const float invSum = 1.0f / wSum;
  storeHalf4(dst, y * w + x, acc.x * invSum, acc.y * invSum, acc.z * invSum, 1.0f);
}

// Half4 device optics kernel matching gradesplit_optics.hpp::applyOpticsPixel equation-for-equation
__global__ void kOpticsPass(
    int w, int h, int w2, int h2, KernelParams p,
    const Half4* __restrict__ src, const Half4* __restrict__ diffHalf, Half4* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;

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
    c.x = sampleBilinearHalf4(src, w, h, clamp01(u - dx * k * r2), clamp01(v - dy * k * r2)).x;
    c.y = sampleBilinearHalf4(src, w, h, u, v).y;
    c.z = sampleBilinearHalf4(src, w, h, clamp01(u + dx * k * r2), clamp01(v + dy * k * r2)).z;
  } else {
    c = sampleBilinearHalf4(src, w, h, u, v);
  }
  c = {fmaxf(0.0f, c.x), fmaxf(0.0f, c.y), fmaxf(0.0f, c.z)};

  if (p.softFocus > 0.001f && diffHalf != nullptr) {
    const Vec3 diff = sampleBilinearHalf4(diffHalf, w2, h2, u, v);
    const float k = clamp01(p.softFocus) * 0.34f;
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
        const float xDist = fabsf((u * 260.0f - col) - 0.5f);
        const float line = smoothstepf(0.20f, 0.0f, xDist) * (0.45f + 0.55f * sinf(v * 19.0f + static_cast<float>(fIdx)));
        const float k = clamp01(line) * p.damageScratches * 0.42f;
        c.x += (c.x * 0.25f + 0.55f - c.x) * k;
        c.y += (c.y * 0.25f + 0.55f - c.y) * k;
        c.z += (c.z * 0.25f + 0.55f - c.z) * k;
      }
    }
    if (p.damageAging > 0.001f) {
      c.x *= 1.0f + p.damageAging * 0.05f;
      c.y *= 1.0f + p.damageAging * 0.015f;
      c.z *= 1.0f - p.damageAging * 0.06f;
    }
  }

  const float alpha = loadHalf4(src, y * w + x).w;
  storeHalf4(dst, y * w + x, fmaxf(0.0f, c.x), fmaxf(0.0f, c.y), fmaxf(0.0f, c.z), alpha);
}

__device__ inline float softRollHdrLin(float v) {
  v = fmaxf(0.0f, sanitizeFinite(v));
  return v <= 0.96f ? v : 0.96f + (0.04f * (v - 0.96f)) / (v - 0.96f + 0.04f);
}

__global__ void kGrainAndDisplayEncode(
    int w, int h, ptrdiff_t srcRowBytes, ptrdiff_t dstRowBytes, KernelParams p,
    const float* __restrict__ origSrc, const Half4* __restrict__ src, float* __restrict__ dst) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= w || y >= h) return;
  const float4 px = loadHalf4(src, y * w + x);
  Vec3 cLin = {px.x, px.y, px.z};
  cLin = applyGrainPixel(cLin, x, y, h, p);
  Vec3 disp = {
    linearToDisplayRec709Ch(softRollHdrLin(cLin.x)),
    linearToDisplayRec709Ch(softRollHdrLin(cLin.y)),
    linearToDisplayRec709Ch(softRollHdrLin(cLin.z))
  };
  const float mMix = clamp01(p.masterMix);
  if (mMix < 0.999f) {
    const float* sRow = reinterpret_cast<const float*>(
        reinterpret_cast<const uint8_t*>(origSrc) + static_cast<ptrdiff_t>(y) * srcRowBytes);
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
  float* dRow = reinterpret_cast<float*>(
      reinterpret_cast<uint8_t*>(dst) + static_cast<ptrdiff_t>(y) * dstRowBytes);
  dRow[x * 4 + 0] = disp.x;
  dRow[x * 4 + 1] = disp.y;
  dRow[x * 4 + 2] = disp.z;
  dRow[x * 4 + 3] = px.w;
}

__global__ void kSampleRawThumb80x45(
    int sw, int sh, ptrdiff_t srcRowBytes,
    const float* __restrict__ src, float* __restrict__ dstRgb3) {
  const int tx = blockIdx.x * blockDim.x + threadIdx.x;
  const int ty = blockIdx.y * blockDim.y + threadIdx.y;
  if (tx >= 80 || ty >= 45) return;
  const int sx = min(sw - 1, static_cast<int>((static_cast<float>(tx) + 0.5f) * static_cast<float>(sw) / 80.0f));
  const int sy = min(sh - 1, static_cast<int>((static_cast<float>(ty) + 0.5f) * static_cast<float>(sh) / 45.0f));
  const float* sRow = reinterpret_cast<const float*>(
      reinterpret_cast<const uint8_t*>(src) + static_cast<ptrdiff_t>(sy) * srcRowBytes);
  const int o = (ty * 80 + tx) * 3;
  dstRgb3[o + 0] = sanitizeFinite(sRow[sx * 4 + 0]);
  dstRgb3[o + 1] = sanitizeFinite(sRow[sx * 4 + 1]);
  dstRgb3[o + 2] = sanitizeFinite(sRow[sx * 4 + 2]);
}

inline dim3 grid2D(int w, int h, dim3 blk) {
  return dim3((w + blk.x - 1) / blk.x, (h + blk.y - 1) / blk.y, 1);
}

} // namespace

// Public strided entry point called from GradeSplitOfxPlugin.cpp (per-stream isolated RGBA16F pool!)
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

  auto pool = g_poolMgr.acquire(stream);
  std::lock_guard<std::mutex> lock(pool->slotMtx);
  if (!pool->ensure(width, height, stream)) return false;

  const dim3 blk(16, 16, 1);
  const dim3 blkH(32, 8, 1); // Wide-row warp block for 1D horizontal L1 locality!
  const int w2 = std::max(1, width / 2), h2 = std::max(1, height / 2);
  const int w4 = std::max(1, width / 4), h4 = std::max(1, height / 4);
  const int w8 = std::max(1, width / 8), h8 = std::max(1, height / 8);
  const int w16 = std::max(1, width / 16), h16 = std::max(1, height / 16);

  // Pass 0: Input CST + NaN Sanitize + Film Engine -> Linear RGBA16F (pingA)
  kFilmColorToLinear<<<grid2D(width, height, blk), blk, 0, stream>>>(
      width, height, sRowB, p, d_InputRgba, pool->pingA);

  Half4* current = pool->pingA;
  Half4* spare = pool->pingB;

  const bool halActive = p.halationEnabled && p.halationAmount > 0.001f;
  const bool bloomActive = p.bloomEnabled && p.bloomAmount > 0.001f;
  const bool softFocusActive = p.softFocus > 0.001f;

  // Pass 1: Halation (W/2 x H/2 RGBA16F)
  if (halActive) {
    kHalationExtract<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        width, height, w2, h2, p.halationThreshold, current, pool->halA);
    const float radiusPx = clampf(p.halationRadius, 0.1f, 2.0f) * clampf(static_cast<float>(w2) * 0.025f, 3.0f, 28.0f);
    kHalationBlur1D<<<grid2D(w2, h2, blkH), blkH, 0, stream>>>(
        w2, h2, 1.0f, 0.0f, radiusPx, pool->halA, pool->halB);
    kHalationBlur1D<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        w2, h2, 0.0f, 1.0f, radiusPx, pool->halB, pool->halA);
  }

  // Pass 2: Bloom Pyramid (Karis Extract + 4-Level Downsample + Tent Upsample in RGBA16F)
  if (bloomActive) {
    kBloomExtractKaris<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        width, height, w2, h2, p.bloomThreshold, current, pool->mip0);
    kBloomDownsample<<<grid2D(w4, h4, blk), blk, 0, stream>>>(w2, h2, w4, h4, pool->mip0, pool->mip1);
    kBloomDownsample<<<grid2D(w8, h8, blk), blk, 0, stream>>>(w4, h4, w8, h8, pool->mip1, pool->mip2);
    kBloomDownsample<<<grid2D(w16, h16, blk), blk, 0, stream>>>(w8, h8, w16, h16, pool->mip2, pool->mip3);

    const float radiusW = clampf(p.bloomRadius / 2.0f, 0.15f, 1.0f);
    kBloomUpsample<<<grid2D(w8, h8, blk), blk, 0, stream>>>(w16, h16, w8, h8, radiusW, pool->mip3, pool->mip2, pool->up2);
    kBloomUpsample<<<grid2D(w4, h4, blk), blk, 0, stream>>>(w8, h8, w4, h4, radiusW, pool->up2, pool->mip1, pool->up1);
    kBloomUpsample<<<grid2D(w2, h2, blk), blk, 0, stream>>>(w4, h4, w2, h2, radiusW, pool->up1, pool->mip0, pool->up0);
  }

  // Pass 3: Combine Halation + Bloom in Linear Light
  if (halActive || bloomActive) {
    kCombineHalationBloom<<<grid2D(width, height, blk), blk, 0, stream>>>(
        width, height, w2, h2, p,
        current,
        halActive ? pool->halA : nullptr,
        bloomActive ? pool->up0 : nullptr,
        spare);
    std::swap(current, spare);
  }

  // Pass 3b: Decoupled Full-Range Optical Diffusion (Pro-Mist) separable blur (independent of Bloom!)
  if (softFocusActive) {
    kDiffuseDownsample<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        width, height, w2, h2, current, pool->diffA);
    const float sigma = clampf(static_cast<float>(w2) * 0.0045f, 1.4f, 8.5f);
    kDiffuseBlur1D<<<grid2D(w2, h2, blkH), blkH, 0, stream>>>(
        w2, h2, 1.0f, 0.0f, sigma, pool->diffA, pool->diffB);
    kDiffuseBlur1D<<<grid2D(w2, h2, blk), blk, 0, stream>>>(
        w2, h2, 0.0f, 1.0f, sigma, pool->diffB, pool->diffA);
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
        softFocusActive ? pool->diffA : nullptr,
        spare);
    std::swap(current, spare);
  }

  // Pass 5 + 6: PCG32 Grain + Soft HDR Roll-Off + Display Rec.709 2.4 + Master Mix -> Resolve Float32 Output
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

extern "C" bool CaptureGradeSplitCudaThumb80x45(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    const float* d_InputRgba,
    float* h_OutRgb3) {
  if (!d_InputRgba || !h_OutRgb3 || width <= 0 || height <= 0) return false;
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  cudaStream_t stream = static_cast<cudaStream_t>(p_Stream);
  auto pool = g_poolMgr.acquire(stream);
  std::lock_guard<std::mutex> lock(pool->slotMtx);
  const size_t bytes = 80u * 45u * 3u * sizeof(float);
  if (!pool->thumbDev) {
    if (cudaMalloc(&pool->thumbDev, bytes) != cudaSuccess) return false;
  }
  const dim3 blk(16, 16, 1);
  kSampleRawThumb80x45<<<grid2D(80, 45, blk), blk, 0, stream>>>(
      width, height, sRowB, d_InputRgba, pool->thumbDev);
  if (cudaMemcpyAsync(h_OutRgb3, pool->thumbDev, bytes, cudaMemcpyDeviceToHost, stream) != cudaSuccess) {
    return false;
  }
  return cudaStreamSynchronize(stream) == cudaSuccess;
}

extern "C" size_t GetGradeSplitCudaPoolBytes() {
  return g_poolMgr.totalBytes();
}

extern "C" size_t GetGradeSplitCudaStreamSlotCount() {
  return g_poolMgr.activeSlotCount();
}

extern "C" void RetainGradeSplitCudaPool() {
  g_ofxInstanceRefs.fetch_add(1, std::memory_order_relaxed);
}

extern "C" void ReleaseGradeSplitCudaPoolRef() {
  if (g_ofxInstanceRefs.fetch_sub(1, std::memory_order_acq_rel) <= 1) {
    g_ofxInstanceRefs.store(0, std::memory_order_relaxed);
    g_poolMgr.releaseAll();
  }
}

extern "C" void ReleaseGradeSplitCudaPool() {
  g_poolMgr.releaseAll();
}
