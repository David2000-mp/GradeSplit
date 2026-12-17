// GradeSplitFilm — Adobe Premiere Pro Mercury Playback Engine CUDA Adapter (Apache-2.0)
// Swizzles Premiere's GPU BGRA_4444_32f / BGRA_4444_16f buffers directly on device memory
// and dispatches the exact shared GradeSplitFilm CUDA pipeline (`RunGradeSplitCudaPipelineStrided`).

#include <cuda_fp16.h>
#include <cuda_runtime.h>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include "gradesplit_optics.hpp"

extern "C" bool RunGradeSplitCudaPipelineStrided(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba,
    float* d_OutputRgba);

namespace {

struct BgraScratch {
  std::mutex mtx;
  float* dInRgba = nullptr;
  float* dOutRgba = nullptr;
  size_t capPx = 0;

  bool ensure(size_t nPx) {
    if (nPx <= capPx && dInRgba && dOutRgba) return true;
    release();
    const size_t bytes = nPx * 4u * sizeof(float);
    if (cudaMalloc(&dInRgba, bytes) != cudaSuccess) {
      release();
      return false;
    }
    if (cudaMalloc(&dOutRgba, bytes) != cudaSuccess) {
      release();
      return false;
    }
    capPx = nPx;
    return true;
  }

  void release() {
    if (dInRgba) { cudaFree(dInRgba); dInRgba = nullptr; }
    if (dOutRgba) { cudaFree(dOutRgba); dOutRgba = nullptr; }
    capPx = 0;
  }

  ~BgraScratch() { release(); }
};

BgraScratch g_bgraScratch;

__global__ void kSwizzleBgra32fToRgba32f(
    int width, int height, ptrdiff_t srcRowBytes,
    const float* __restrict__ srcBgra,
    float* __restrict__ dstRgba) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= width || y >= height) return;
  const float* sRow = reinterpret_cast<const float*>(
      reinterpret_cast<const uint8_t*>(srcBgra) + static_cast<ptrdiff_t>(y) * srcRowBytes);
  const int o = (y * width + x) * 4;
  dstRgba[o + 0] = sRow[x * 4 + 2];
  dstRgba[o + 1] = sRow[x * 4 + 1];
  dstRgba[o + 2] = sRow[x * 4 + 0];
  dstRgba[o + 3] = sRow[x * 4 + 3];
}

__global__ void kSwizzleRgba32fToBgra32f(
    int width, int height, ptrdiff_t dstRowBytes,
    const float* __restrict__ srcRgba,
    float* __restrict__ dstBgra) {
  const int x = blockIdx.x * blockDim.x + threadIdx.x;
  const int y = blockIdx.y * blockDim.y + threadIdx.y;
  if (x >= width || y >= height) return;
  float* dRow = reinterpret_cast<float*>(
      reinterpret_cast<uint8_t*>(dstBgra) + static_cast<ptrdiff_t>(y) * dstRowBytes);
  const int o = (y * width + x) * 4;
  dRow[x * 4 + 0] = srcRgba[o + 2];
  dRow[x * 4 + 1] = srcRgba[o + 1];
  dRow[x * 4 + 2] = srcRgba[o + 0];
  dRow[x * 4 + 3] = srcRgba[o + 3];
}

inline dim3 grid2D(int w, int h, dim3 blk) {
  return dim3((w + blk.x - 1) / blk.x, (h + blk.y - 1) / blk.y, 1);
}

} // namespace

extern "C" bool RunGradeSplitPremiereCudaBgra32f(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputBgra,
    float* d_OutputBgra) {
  if (!paramsPtr || !d_InputBgra || !d_OutputBgra || width <= 0 || height <= 0) return false;
  const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  const ptrdiff_t dRowB = dstRowBytes != 0 ? dstRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
  const size_t nPx = static_cast<size_t>(width) * static_cast<size_t>(height);
  cudaStream_t stream = static_cast<cudaStream_t>(p_Stream);

  std::lock_guard<std::mutex> lock(g_bgraScratch.mtx);
  if (!g_bgraScratch.ensure(nPx)) return false;

  const dim3 blk(16, 16, 1);
  kSwizzleBgra32fToRgba32f<<<grid2D(width, height, blk), blk, 0, stream>>>(
      width, height, sRowB, d_InputBgra, g_bgraScratch.dInRgba);
  if (!RunGradeSplitCudaPipelineStrided(
          p_Stream, width, height, 0, 0, paramsPtr, g_bgraScratch.dInRgba, g_bgraScratch.dOutRgba)) {
    return false;
  }
  kSwizzleRgba32fToBgra32f<<<grid2D(width, height, blk), blk, 0, stream>>>(
      width, height, dRowB, g_bgraScratch.dOutRgba, d_OutputBgra);
  return cudaGetLastError() == cudaSuccess;
}

extern "C" void ReleaseGradeSplitPremiereCudaScratch() {
  std::lock_guard<std::mutex> lock(g_bgraScratch.mtx);
  g_bgraScratch.release();
}
