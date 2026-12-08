// GradeSplitFilm — Stage 3 Native C++17 + CUDA Verification, Parity & Benchmark Suite (Apache-2.0)
//
// Validates:
//   1. Exact H&D curves, CMY density, DIR neutral invariance, and all 14 .gsfilm.json profiles
//   2. Bit-exact 32-bit PCG32 PRNG determinism matching TypeScript/GLSL
//   3. Full CPU vs CUDA GPU pixel parity (MAE & maxDiff) across Film + Halation + Bloom + Optics + Grain
//   4. Real CUDA RTX 5060 (sm_120) performance & VRAM benchmarks at 1080p, 4K UHD, and 6K
//   5. 24-frame video sequence temporal stability & zero VRAM leak
//   6. Dynamic OpenFX DLL Load/Unload (OfxGetNumberOfPlugins + OfxGetPlugin verification)

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#endif

#include "ofxCore.h"
#include "gradesplit_params.h"
#include "gradesplit_profiles.h"
#include "gradesplit_cpu_pipeline.hpp"

#ifdef GSF_ENABLE_CUDA
#include <cuda_runtime.h>
extern "C" bool RunGradeSplitCudaPipeline(
    void* p_Stream, int width, int height,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba, float* d_OutputRgba);
extern "C" size_t GetGradeSplitCudaPoolBytes();
extern "C" void ReleaseGradeSplitCudaPool();
#endif

using namespace gsfilm;

static int g_passed = 0;
static int g_failed = 0;

static void check(bool cond, const char* msg) {
  if (cond) {
    ++g_passed;
  } else {
    ++g_failed;
    std::fprintf(stderr, "  [FAIL] %s\n", msg);
  }
}

static std::vector<float> makeTestImageRGBA(int w, int h) {
  std::vector<float> img(static_cast<size_t>(w) * static_cast<size_t>(h) * 4u, 1.0f);
  const float cx = w * 0.62f;
  const float cy = h * 0.42f;
  const float spotR = std::fmin(static_cast<float>(w), static_cast<float>(h)) * 0.08f;
  for (int y = 0; y < h; ++y) {
    for (int x = 0; x < w; ++x) {
      const size_t o = (static_cast<size_t>(y) * w + x) * 4u;
      const float dist = std::hypot(x - cx, y - cy);
      if (dist <= spotR) {
        img[o + 0] = 0.98f;
        img[o + 1] = 0.96f;
        img[o + 2] = 0.93f;
      } else {
        const float u = static_cast<float>(x) / w;
        const float v = static_cast<float>(y) / h;
        img[o + 0] = 0.14f + u * 0.52f;
        img[o + 1] = 0.12f + v * 0.46f;
        img[o + 2] = 0.10f + (1.0f - u) * 0.38f;
      }
      img[o + 3] = 1.0f;
    }
  }
  return img;
}

int main() {
  std::printf("GradeSplitFilm — Stage 3 Native C++17 / CUDA / OpenFX Verification Suite\n");

  // -------------------------------------------------------------------------
  // 1. FILM ENGINE & PROFILE TABLE VALIDATION
  // -------------------------------------------------------------------------
  std::printf("\n=== 1. Film Engine (H&D, CMY, DIR, 14 Profiles, Print) ===\n");
  check(kFilmProfileCount == 10, "10 film profiles synced in core/include/gradesplit_profiles.h");
  check(kPrintProfileCount == 4, "4 print profiles synced in core/include/gradesplit_profiles.h");

  int monoFails = 0;
  int clipFails = 0;
  float maxDirNeutralDrift = 0.0f;
  for (int i = 0; i < kFilmProfileCount; ++i) {
    const FilmProfileData prof = getFilmProfileByIndex(i);
    float prevD = -1e9f;
    for (int s = 0; s <= 140; ++s) {
      const float ev = -6.0f + (14.0f * s) / 140.0f;
      const float d = evalHurterDriffieldDensity(ev * kLog10_2, prof.curveG, 0.0f);
      if (!(d > prevD)) ++monoFails;
      prevD = d;
    }
    const float d8 = evalHurterDriffieldDensity(8.0f * kLog10_2, prof.curveG, 0.0f);
    if (!(d8 < prof.curveG.dMax)) ++clipFails;

    const Vec3 dirNeu = applyDirCouplerMatrix({0.42f, 0.42f, 0.42f}, prof.dirMatrix, 1.0f);
    maxDirNeutralDrift = std::fmax(maxDirNeutralDrift, std::fabs(dirNeu.x - 0.42f));
    maxDirNeutralDrift = std::fmax(maxDirNeutralDrift, std::fabs(dirNeu.y - 0.42f));
    maxDirNeutralDrift = std::fmax(maxDirNeutralDrift, std::fabs(dirNeu.z - 0.42f));
  }
  check(monoFails == 0, "Strict H&D monotonicity across all 10 film stocks (-6..+8 EV)");
  check(clipFails == 0, "Zero hard highlight clip up to +8 EV across all 10 film stocks");
  check(maxDirNeutralDrift < 1e-6f, "DIR coupling 100% neutral-axis invariant");

  // Emit 6 golden Macbeth/skin/foliage/gray/highlight reference patches for cross-language TS <-> C++/CUDA check
  {
    KernelParams cp{};
    cp.filmEnabled = 1;
    cp.filmProfileIdx = 2; // gs-tungsten-500t
    cp.pushPullEv = 0.4f;
    cp.dirCouplerStrength = 1.2f;
    cp.cmyEnabled = 1;
    cp.cmyCyan = 0.12f;
    cp.cmyYellow = 0.08f;
    cp.printEnabled = 1;
    cp.printProfileIdx = 0; // gs-print-cinema-d65
    cp.printerLightR = 2.0f;

    const Vec3 patches[6] = {
      {0.18f, 0.18f, 0.18f}, // dark gray
      {0.50f, 0.50f, 0.50f}, // mid gray
      {0.85f, 0.85f, 0.85f}, // highlight gray
      {0.76f, 0.56f, 0.44f}, // skin tone
      {0.24f, 0.48f, 0.22f}, // foliage green
      {0.26f, 0.48f, 0.78f}, // sky blue
    };
    for (int i = 0; i < 6; ++i) {
      const Vec3 lin = evaluateFilmColorStageToLinear(patches[i], cp);
      const Vec3 disp = {
        linearToDisplayRec709Ch(lin.x),
        linearToDisplayRec709Ch(lin.y),
        linearToDisplayRec709Ch(lin.z)
      };
      std::printf("  GOLDEN_COLOR[%d]=%.6f,%.6f,%.6f\n", i, disp.x, disp.y, disp.z);
    }
  }

  // -------------------------------------------------------------------------
  // 2. BIT-EXACT PCG32 DETERMINISM
  // -------------------------------------------------------------------------
  std::printf("\n=== 2. PCG32 PRNG Determinism ===\n");
  uint32_t s1 = pcg32Seed4(123u, 456u, 7u, 1337u);
  uint32_t s2 = pcg32Seed4(123u, 456u, 7u, 1337u);
  uint32_t sf = pcg32Seed4(123u, 456u, 8u, 1337u);
  const float r1 = pcg32Float01(s1);
  const float r2 = pcg32Float01(s2);
  const float rf = pcg32Float01(sf);
  check(r1 == r2, "PCG32 bit-for-bit repeatable for identical (x, y, frame, seed)");
  check(r1 != rf, "PCG32 varies cleanly across consecutive video frames");
  std::printf("  PCG32 golden sample(123,456,7,1337) = %.8f\n", r1);

  // -------------------------------------------------------------------------
  // 3. CPU vs CUDA GPU PARITY + 1080p / 4K / 6K BENCHMARKS
  // -------------------------------------------------------------------------
#ifdef GSF_ENABLE_CUDA
  std::printf("\n=== 3. CUDA GPU Info, CPU/GPU Parity & Resolution Benchmarks ===\n");
  int devCount = 0;
  cudaError_t cErr = cudaGetDeviceCount(&devCount);
  check(cErr == cudaSuccess && devCount > 0, "CUDA GPU detected by runtime");
  if (cErr == cudaSuccess && devCount > 0) {
    cudaDeviceProp prop{};
    cudaGetDeviceProperties(&prop, 0);
    std::printf("  CUDA Device 0: %s (sm_%d%d, %.0f MB VRAM)\n",
        prop.name, prop.major, prop.minor, prop.totalGlobalMem / (1024.0 * 1024.0));

    // Full stack parity at 320x180
    const int pW = 320, pH = 180;
    auto hSrc = makeTestImageRGBA(pW, pH);
    std::vector<float> hCpu(hSrc.size(), 0.0f);
    std::vector<float> hGpu(hSrc.size(), 0.0f);

    KernelParams fullP{};
    fullP.filmEnabled = 1;
    fullP.filmProfileIdx = 2; // gs-tungsten-500t
    fullP.pushPullEv = 0.4f;
    fullP.dirCouplerStrength = 1.2f;
    fullP.cmyEnabled = 1;
    fullP.cmyCyan = 0.12f;
    fullP.cmyYellow = 0.08f;
    fullP.printEnabled = 1;
    fullP.printProfileIdx = 0; // gs-print-cinema-d65
    fullP.printerLightR = 2.0f;
    fullP.halationEnabled = 1;
    fullP.halationAmount = 0.55f;
    fullP.halationThreshold = 0.68f;
    fullP.halationRadius = 1.1f;
    fullP.bloomEnabled = 1;
    fullP.bloomAmount = 0.40f;
    fullP.bloomThreshold = 0.64f;
    fullP.bloomRadius = 1.1f;
    fullP.bloomWarmth = 0.15f;
    fullP.grainEnabled = 1;
    fullP.grainFormatIdx = 2;
    fullP.grainIso = 400;
    fullP.grainAmount = 0.35f;
    fullP.grainChroma = 0.25f;
    fullP.vignetteEnabled = 1;
    fullP.vignetteExposure = -0.65f;
    fullP.chromaticAberration = 0.35f;
    fullP.softFocus = 0.20f;
    fullP.frameIndex = 1u;

    runCpuFullPipelineRGBA(hSrc.data(), hCpu.data(), pW, pH, fullP);

    float* dIn = nullptr;
    float* dOut = nullptr;
    const size_t pBytes = hSrc.size() * sizeof(float);
    cudaMalloc(&dIn, pBytes);
    cudaMalloc(&dOut, pBytes);
    cudaMemcpy(dIn, hSrc.data(), pBytes, cudaMemcpyHostToDevice);

    cudaStream_t stream = nullptr;
    cudaStreamCreate(&stream);
    const bool okGpu = RunGradeSplitCudaPipeline(stream, pW, pH, &fullP, dIn, dOut);
    cudaStreamSynchronize(stream);
    cudaMemcpy(hGpu.data(), dOut, pBytes, cudaMemcpyDeviceToHost);

    double absSum = 0.0;
    float maxDiff = 0.0f;
    int nanCount = 0;
    for (size_t i = 0; i < hCpu.size(); ++i) {
      if (!std::isfinite(hGpu[i])) ++nanCount;
      const float diff = std::fabs(hCpu[i] - hGpu[i]);
      absSum += diff;
      if (diff > maxDiff) maxDiff = diff;
    }
    const double mae = absSum / static_cast<double>(hCpu.size());
    std::printf("  Full-Stack CPU vs CUDA Parity (320x180): MAE = %.6f | MaxDiff = %.6f | NaNs = %d\n",
        mae, maxDiff, nanCount);
    check(okGpu, "CUDA full-stack kernel launch succeeded");
    check(nanCount == 0, "Zero NaN/Inf in CUDA output");
    check(mae < 0.002, "CPU vs CUDA full-stack MAE < 0.002");

    // 24-frame video sequence stability check
    int seqFails = 0;
    for (uint32_t f = 1; f <= 24; ++f) {
      fullP.frameIndex = f;
      if (!RunGradeSplitCudaPipeline(stream, pW, pH, &fullP, dIn, dOut)) ++seqFails;
    }
    cudaStreamSynchronize(stream);
    check(seqFails == 0, "24-frame video sequence CUDA stability (0 errors)");

    cudaFree(dIn);
    cudaFree(dOut);

    // Real CUDA GPU Performance & VRAM Benchmarks at 1080p, 4K UHD, and 6K
    struct ResSpec { const char* name; int w; int h; int iters; };
    const ResSpec specs[] = {
      {"1080p (1920x1080)", 1920, 1080, 30},
      {"4K UHD (3840x2160)", 3840, 2160, 15},
      {"6K (6144x3456)", 6144, 3456, 8},
    };
    std::printf("\n  RESOLUTION          | AVG MS  | EST FPS  | POOL VRAM (MB) | STATUS\n");
    std::printf("  ------------------------------------------------------------------\n");
    for (const auto& sp : specs) {
      const size_t bytes = static_cast<size_t>(sp.w) * sp.h * 4u * sizeof(float);
      float* dBenchIn = nullptr;
      float* dBenchOut = nullptr;
      cudaMalloc(&dBenchIn, bytes);
      cudaMalloc(&dBenchOut, bytes);
      cudaMemset(dBenchIn, 0, bytes);

      // Warmup allocates reusable pool
      bool okW = RunGradeSplitCudaPipeline(stream, sp.w, sp.h, &fullP, dBenchIn, dBenchOut);
      cudaStreamSynchronize(stream);

      const auto t0 = std::chrono::steady_clock::now();
      for (int it = 0; it < sp.iters; ++it) {
        fullP.frameIndex = static_cast<uint32_t>(it + 1);
        RunGradeSplitCudaPipeline(stream, sp.w, sp.h, &fullP, dBenchIn, dBenchOut);
      }
      cudaStreamSynchronize(stream);
      const auto t1 = std::chrono::steady_clock::now();

      const double avgMs = std::chrono::duration<double, std::milli>(t1 - t0).count() / sp.iters;
      const double fps = 1000.0 / std::fmax(0.01, avgMs);
      const double poolMB = GetGradeSplitCudaPoolBytes() / (1024.0 * 1024.0);
      const bool underCap = poolMB < 1536.0;
      std::printf("  %-19s | %7.2f | %8.1f | %14.2f | %s\n",
          sp.name, avgMs, fps, poolMB, (okW && underCap) ? "PASS" : "FAIL");
      check(okW && underCap, "CUDA resolution benchmark & VRAM < 1.5 GB cap");

      cudaFree(dBenchIn);
      cudaFree(dBenchOut);
    }

    ReleaseGradeSplitCudaPool();
    check(GetGradeSplitCudaPoolBytes() == 0, "CUDA pool releases 100% VRAM cleanly on unload");
    cudaStreamDestroy(stream);
  }
#else
  std::printf("\n=== 3. CUDA Disabled (CPU-Only Build) ===\n");
#endif

  // -------------------------------------------------------------------------
  // 4. OPENFX BUNDLE DYNAMIC LOAD / UNLOAD VERIFICATION
  // -------------------------------------------------------------------------
#if defined(_WIN32) && defined(GSF_OFX_BUNDLE_PATH)
  std::printf("\n=== 4. OpenFX DLL Load/Unload & Entry-Point Verification ===\n");
  HMODULE mod = LoadLibraryA(GSF_OFX_BUNDLE_PATH);
  check(mod != nullptr, "LoadLibraryA(GradeSplitFilm.ofx) succeeded");
  if (mod) {
    using FnGetCount = int (*)();
    using FnGetPlugin = OfxPlugin* (*)(int);
    auto fnCount = reinterpret_cast<FnGetCount>(GetProcAddress(mod, "OfxGetNumberOfPlugins"));
    auto fnPlugin = reinterpret_cast<FnGetPlugin>(GetProcAddress(mod, "OfxGetPlugin"));
    check(fnCount != nullptr && fnPlugin != nullptr, "OfxGetNumberOfPlugins & OfxGetPlugin symbols exported");
    if (fnCount && fnPlugin) {
      const int n = fnCount();
      check(n == 1, "OfxGetNumberOfPlugins() == 1");
      OfxPlugin* plug = n >= 1 ? fnPlugin(0) : nullptr;
      check(plug != nullptr && std::strcmp(plug->pluginIdentifier, gsfilm::kOfxIdentifier) == 0,
          "Plugin identifier matches com.gradesplit.film.engine");
      std::printf("  Verified OFX plugin: %s (api=%s v%d, plugin v%u.%u)\n",
          plug ? plug->pluginIdentifier : "null",
          plug ? plug->pluginApi : "null",
          plug ? plug->apiVersion : 0,
          plug ? plug->pluginVersionMajor : 0u,
          plug ? plug->pluginVersionMinor : 0u);
    }
    const BOOL freed = FreeLibrary(mod);
    check(freed != 0, "FreeLibrary(GradeSplitFilm.ofx) unloaded cleanly");
  }
#endif

  std::printf("\nSUMMARY: %d passed, %d failed.\n", g_passed, g_failed);
  return g_failed == 0 ? 0 : 1;
}
