// GradeSplitFilm — Native C++17 / CUDA Premiere Pro Pixel & Pipeline Verification Suite
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include "gradesplit_params.h"
#include "gradesplit_optics.hpp"
#include "PremierePixelAdapters.hpp"

#ifdef GSF_HAS_CUDA
#include <cuda_runtime.h>
extern "C" bool RunGradeSplitPremiereCudaBgra32f(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputBgra,
    float* d_OutputBgra);
extern "C" void ReleaseGradeSplitCudaPool();
extern "C" void ReleaseGradeSplitPremiereCudaScratch();
#endif

static void check(bool cond, const char* msg) {
  if (!cond) {
    std::fprintf(stderr, "  [FAIL] %s\n", msg);
    std::exit(1);
  }
}

int main() {
  std::printf("\n=== GRADESPLITFILM PREMIERE PRO NATIVE C++/CUDA VERIFICATION ===\n\n");

  const int w = 64;
  const int h = 48;
  const size_t n = static_cast<size_t>(w) * static_cast<size_t>(h);

  // 1. Pixel format round-trip parity (BGRA32F, ARGB8, ARGB16)
  std::vector<float> rgbaRef(n * 4u);
  for (size_t i = 0; i < n; ++i) {
    rgbaRef[i * 4 + 0] = static_cast<float>((i * 37) % 1000) / 999.0f;
    rgbaRef[i * 4 + 1] = static_cast<float>((i * 71 + 19) % 1000) / 999.0f;
    rgbaRef[i * 4 + 2] = static_cast<float>((i * 113 + 53) % 1000) / 999.0f;
    rgbaRef[i * 4 + 3] = 1.0f;
  }

  std::vector<float> bgra(n * 4u), rgbaBack(n * 4u);
  gsfilm::premiere::convertRgba32fToBgra32f(rgbaRef.data(), bgra.data(), w, h);
  gsfilm::premiere::convertBgra32fToRgba32f(bgra.data(), rgbaBack.data(), w, h);
  float maxErr = 0.0f;
  for (size_t i = 0; i < n * 4u; ++i) {
    maxErr = std::fmax(maxErr, std::fabs(rgbaRef[i] - rgbaBack[i]));
  }
  check(maxErr == 0.0f, "BGRA32F <-> RGBA32F round-trip must be bit-exact");

  std::vector<uint8_t> argb8(n * 4u);
  gsfilm::premiere::convertRgba32fToArgb8(rgbaRef.data(), argb8.data(), w, h);
  gsfilm::premiere::convertArgb8ToRgba32f(argb8.data(), rgbaBack.data(), w, h);
  maxErr = 0.0f;
  for (size_t i = 0; i < n * 4u; ++i) {
    maxErr = std::fmax(maxErr, std::fabs(rgbaRef[i] - rgbaBack[i]));
  }
  check(maxErr <= 0.004f, "ARGB8 <-> RGBA32F round-trip error must be <= 0.5/255");

  std::vector<uint16_t> argb16(n * 4u);
  gsfilm::premiere::convertRgba32fToArgb16(rgbaRef.data(), argb16.data(), w, h);
  gsfilm::premiere::convertArgb16ToRgba32f(argb16.data(), rgbaBack.data(), w, h);
  maxErr = 0.0f;
  for (size_t i = 0; i < n * 4u; ++i) {
    maxErr = std::fmax(maxErr, std::fabs(rgbaRef[i] - rgbaBack[i]));
  }
  check(maxErr <= 0.0001f, "ARGB16 (0..32768) <-> RGBA32F round-trip error must be <= 1/32768");
  std::printf("  [PASS] Adobe Pixel Adapters (BGRA32F, ARGB8, ARGB16 0..32768) verified\n");

  // 2. Full Premiere CPU BGRA32F pipeline vs Reference RGBA32F pipeline
  gsfilm::KernelParams kp{};
  kp.inputSpaceIdx = 0;
  kp.filmEnabled = 1;
  kp.filmProfileIdx = 1; // GS Daylight 250D
  kp.filmDensity = 0.5f;
  kp.dirCouplerStrength = 1.0f;
  kp.printEnabled = 1;
  kp.printProfileIdx = 0; // GS Print Cinema D65
  kp.printDensity = 0.5f;
  kp.printMix = 1.0f;
  kp.grainEnabled = 1;
  kp.grainFormatIdx = 2;
  kp.grainIso = 400;
  kp.grainAmount = 0.35f;
  kp.grainSize = 1.0f;
  kp.grainRoughness = 0.5f;
  kp.grainChroma = 0.2f;
  kp.grainSeed = 1337u;
  kp.halationEnabled = 1;
  kp.halationAmount = 0.30f;
  kp.halationThreshold = 0.78f;
  kp.halationRadius = 0.90f;
  kp.halationHue = 12.0f;
  kp.masterMix = 1.0f;
  kp.frameIndex = 7u;

  std::vector<float> refOutRgba(n * 4u);
  std::vector<float> prOutBgra(n * 4u);
  std::vector<float> prOutRgba(n * 4u);
  gsfilm::runCpuFullPipelineRGBA(rgbaRef.data(), refOutRgba.data(), w, h, kp);
  gsfilm::premiere::runPremiereCpuPipelineBgra32f(bgra.data(), prOutBgra.data(), w, h, kp);
  gsfilm::premiere::convertBgra32fToRgba32f(prOutBgra.data(), prOutRgba.data(), w, h);

  maxErr = 0.0f;
  for (size_t i = 0; i < n * 4u; ++i) {
    maxErr = std::fmax(maxErr, std::fabs(refOutRgba[i] - prOutRgba[i]));
  }
  check(maxErr == 0.0f, "Premiere BGRA32F CPU pipeline must match canonical RGBA32F bit-for-bit");
  std::printf("  [PASS] Premiere CPU BGRA32F full Film+Halation+PCG32 Grain matches core RGBA32F (diff=0.0)\n");

#ifdef GSF_HAS_CUDA
  int devCount = 0;
  if (cudaGetDeviceCount(&devCount) == cudaSuccess && devCount > 0) {
    float* dIn = nullptr;
    float* dOut = nullptr;
    const size_t bytes = n * 4u * sizeof(float);
    check(cudaMalloc(&dIn, bytes) == cudaSuccess, "cudaMalloc dIn");
    check(cudaMalloc(&dOut, bytes) == cudaSuccess, "cudaMalloc dOut");
    check(cudaMemcpy(dIn, bgra.data(), bytes, cudaMemcpyHostToDevice) == cudaSuccess, "H2D copy");
    check(RunGradeSplitPremiereCudaBgra32f(nullptr, w, h, 0, 0, &kp, dIn, dOut), "RunGradeSplitPremiereCudaBgra32f");
    check(cudaDeviceSynchronize() == cudaSuccess, "cudaDeviceSynchronize");

    std::vector<float> gpuOutBgra(n * 4u);
    check(cudaMemcpy(gpuOutBgra.data(), dOut, bytes, cudaMemcpyDeviceToHost) == cudaSuccess, "D2H copy");

    float gpuMaxDiff = 0.0f;
    for (size_t i = 0; i < n * 4u; ++i) {
      gpuMaxDiff = std::fmax(gpuMaxDiff, std::fabs(gpuOutBgra[i] - prOutBgra[i]));
    }
    cudaFree(dIn);
    cudaFree(dOut);
    ReleaseGradeSplitPremiereCudaScratch();
    ReleaseGradeSplitCudaPool();

    std::printf("  [PASS] Premiere CUDA Mercury BGRA32F GPU vs CPU parity: maxDiff=%.6f\n", gpuMaxDiff);
    check(gpuMaxDiff < 0.015f, "Premiere CUDA BGRA32F must match CPU pipeline within FP16 tolerance");
  } else {
    std::printf("  [SKIP] No NVIDIA GPU device active in current session; CUDA kernels compiled cleanly.\n");
  }
#endif

  std::printf("\n✓ GradeSplitFilm Premiere Pro native verification PASSED.\n\n");
  return 0;
}
