// GradeSplitFilm — Apple Metal OpenFX Host Bridge Header (Apache-2.0)
// Mirrors the C ABI of ofx/src/CudaKernels.cu so DaVinci Resolve OpenFX on macOS
// (Apple Silicon M1/M2/M3/M4 & Intel Metal) can dispatch GradeSplitFilm.metallib
// with identical per-queue RGBA16F buffer pooling and zero-copy MTLCommandQueue interop.
#pragma once

#include <cstddef>
#include <cstdint>

namespace gsfilm {

struct KernelParams;

// ABI-matched uniform block shared with ofx/src/MetalKernels.metal
struct MetalOpticsParams {
  int32_t width;
  int32_t height;
  int32_t halfWidth;
  int32_t halfHeight;
  uint32_t srcRowFloats;
  uint32_t dstRowFloats;

  uint32_t frameIndex;
  uint32_t grainSeed;
  int32_t grainEnabled;
  int32_t grainFormatIdx;
  int32_t grainIso;
  float grainAmount;
  float grainSize;
  float grainRoughness;
  float grainChroma;
  float grainShadows;
  float grainMidtones;
  float grainHighlights;

  int32_t halationEnabled;
  float halationAmount;
  float halationThreshold;
  float halationRadius;
  float halationHue;
  float halationAmp;

  int32_t bloomEnabled;
  float bloomAmount;
  float bloomThreshold;
  float bloomRadius;
  float bloomWarmth;

  float chromaticAberration;
  float softFocus;
  int32_t vignetteEnabled;
  float vignetteExposure;
  float vignetteRadius;
  float vignetteFeather;
  float vignetteCenterX;
  float vignetteCenterY;

  int32_t damageEnabled;
  float damageGateWeave;
  float damageFlicker;
  float damageDust;
  float damageScratches;
  float damageAging;

  float masterMix;
  int32_t opticsActive;
  int32_t hasHalation;
  int32_t hasBloom;
  int32_t hasDiffuse;
};

} // namespace gsfilm

#ifdef __cplusplus
extern "C" {
#endif

// Dispatches the Metal RGBA16F optical/grain/display pipeline on Resolve's id<MTLCommandQueue>.
// Returns false if Metal device/metallib is unavailable so the plugin falls back cleanly to CPU.
bool RunGradeSplitMetalPipelineStrided(
    void* p_MetalCmdQ,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const void* p_InputMtlBuffer,
    void* p_OutputMtlBuffer);

bool CaptureGradeSplitMetalThumb80x45(
    void* p_MetalCmdQ,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    const void* p_InputMtlBuffer,
    float* h_OutRgb3);

size_t GetGradeSplitMetalPoolBytes();
void RetainGradeSplitMetalPool();
void ReleaseGradeSplitMetalPoolRef();
void ReleaseGradeSplitMetalPool();

#ifdef __cplusplus
}
#endif
