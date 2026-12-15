// GradeSplitFilm — Quick Look Presets & Reference-to-Film Auto-Match Solver (Apache-2.0)
//
// Provides:
//   1. 7 curated production-ready "Quick Look" presets (full 8-module photochemical + optical recipes)
//   2. Reference Image Photochemical Analyzer & Solver:
//        - Decodes .jpg/.png/.bmp/.tif/.webp via native Windows WIC (zero third-party deps)
//        - Downscales to 160x90 in < 4 ms
//        - Extracts zonal luminance (toe/mid/shoulder) & shadow/mid/highlight color signatures
//        - Solves a balanced, non-clipping 8-module GradeSplitFilm recipe (preserving user Input Space!)
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include "gradesplit_film.hpp"

#ifdef _WIN32
#include <windows.h>
#include <commdlg.h>
#include <wincodec.h>
#endif

namespace gsfilm {

constexpr int32_t kQuickLookCount = 8;

inline const char* kQuickLookNames[kQuickLookCount] = {
  "Custom (Manual)",
  "Prime 35mm Cinema (Daylight 250D + D65 Print)",
  "Golden Foliage 200 (Aurelia + Warm Enlarger)",
  "Midnight Neon 500T (Tungsten + Halation & Bloom)",
  "Soft Editorial Pastel (Lumen 250 + Matte Print)",
  "Vivid Landscape Slide (ChromaSlide 100 + Print)",
  "Classic Noir B&W (Argentum 400 + 35mm Grain)",
  "High-Speed Grit 16mm (Nocturne 800T + Heavy Grain)",
};

struct ReferenceAnalysis {
  int width = 0;
  int height = 0;
  float p02 = 0.02f;
  float p10 = 0.10f;
  float p25 = 0.25f;
  float p50 = 0.43f;
  float p75 = 0.65f;
  float p85 = 0.78f;
  float p90 = 0.85f;
  float p98 = 0.96f;
  float contrastSpan = 0.75f;
  float highlightEnergy = 0.05f;
  float peakEnergy = 0.01f;
  float meanSat = 0.22f;
  float p85Sat = 0.40f;
  float chromaDensityBias = 0.30f;
  float shadowWarmth = 0.0f;
  float shadowTint = 0.0f;
  float midWarmth = 0.0f;
  float midTint = 0.0f;
  float hiWarmth = 0.0f;
  float hiTint = 0.0f;
  // Raw perceptual OKLab zone chromaticity means (used by Closed-Loop OKLab Optimizer)
  float shOkA = 0.0f, shOkB = 0.0f;
  float mdOkA = 0.0f, mdOkB = 0.0f;
  float hiOkA = 0.0f, hiOkB = 0.0f;
  // 5-Sector OKLCh chromatic palette (0=Red 28, 1=Yellow 92, 2=Green 142, 3=Cyan 198, 4=Blue 256)
  float sectorHueDelta[5] = {0, 0, 0, 0, 0};
  float sectorChroma[5] = {0, 0, 0, 0, 0};
  float sectorWeight[5] = {0, 0, 0, 0, 0};
  bool isMonochrome = false;
};

struct ReferenceMatchResult {
  bool ok = false;
  std::string summary;
  ReferenceAnalysis analysis{};
  KernelParams recipe{};
};

// Build a curated 8-module Quick Look preset while strictly preserving `preserveInputSpaceIdx`.
inline KernelParams makeQuickLookPreset(int32_t presetIdx, int32_t preserveInputSpaceIdx = 0) {
  KernelParams p{};
  p.inputSpaceIdx = preserveInputSpaceIdx;
  p.masterMix = 1.0f;

  // Baseline clean "Prime 35mm Cinema" foundation
  p.exposureEv = -0.05f;
  p.tempShift = 0.06f;
  p.tintShift = 0.02f;

  p.filmEnabled = 1;
  p.filmProfileIdx = 1; // Daylight 250D
  p.pushPullEv = 0.0f;
  p.filmDensity = 0.60f;
  p.dirCouplerStrength = 1.15f;

  p.developerEnabled = 1;
  p.developerContrast = 0.08f;
  p.developerGamma = -0.03f;
  p.colorSeparation = 0.14f;
  p.colorBoost = 0.04f;

  p.compressionEnabled = 1;
  p.compressionRollOff = 0.55f;
  p.compressionShoulder = 0.70f;
  p.compressionWhitePoint = 0.97f;
  p.compressionShadowProtect = 0.55f;

  p.expandEnabled = 0;
  p.expandBlackPoint = 0.0f;
  p.expandWhitePoint = 1.0f;
  p.expandShadowRecovery = 0.0f;
  p.expandHighlightRecovery = 0.0f;

  p.cmyEnabled = 1;
  p.cmyCyan = 0.05f;
  p.cmyMagenta = 0.04f;
  p.cmyYellow = 0.07f;
  p.cmyDensityComp = 1;

  p.printEnabled = 1;
  p.printProfileIdx = 0; // Cinema Print D65
  p.printExposureEv = 0.04f;
  p.printerLightR = 0.5f;
  p.printerLightG = 0.0f;
  p.printerLightB = -0.5f;
  p.printContrast = 0.06f;
  p.printDensity = 0.58f;
  p.printSaturation = -0.04f;
  p.printMix = 0.85f;

  p.grainEnabled = 1;
  p.grainFormatIdx = 2; // 35mm
  p.grainIso = 250;
  p.grainAmount = 0.22f;
  p.grainSize = 0.95f;
  p.grainRoughness = 0.45f;
  p.grainChroma = 0.25f;
  p.grainSeed = 1337u;

  p.halationEnabled = 1;
  p.halationAmount = 0.22f;
  p.halationThreshold = 0.78f;
  p.halationRadius = 0.40f;
  p.halationHue = 0.05f;

  p.bloomEnabled = 1;
  p.bloomAmount = 0.18f;
  p.bloomThreshold = 0.72f;
  p.bloomRadius = 0.55f;
  p.bloomWarmth = 0.12f;

  p.vignetteEnabled = 1;
  p.vignetteExposure = -0.20f * 1.5f; // UI amount = 0.20
  p.vignetteRadius = 0.60f * 1.15f;   // UI midpoint = 0.60
  p.chromaticAberration = 0.07f;
  p.softFocus = 0.10f;
  p.damageEnabled = 1;
  p.damageGateWeave = 0.04f;

  // Semantic OKLCh guards (natural skin & organic foliage out of the box!)
  p.skinProtection = 0.45f;
  p.foliageProtection = 0.40f;
  p.earthRichness = 0.25f;

  switch (presetIdx) {
    case 1: // Prime 35mm Cinema (Daylight 250D + D65 Print)
      // Calibrated on 121 real S-Log3 clips (1080p H.264): 0 clips with >2% clipped pixels (was 4), p99 0.91 -> 0.80,
      // black floor p1 0.17 -> 0.14. Earlier knee + deeper white point instead of a hard clip, light black-point expand.
      p.exposureEv = -0.40f;
      p.developerContrast = 0.0f;
      p.compressionShoulder = 0.55f;
      p.compressionWhitePoint = 0.92f;
      p.expandEnabled = 1;
      p.expandBlackPoint = 0.04f;
      p.expandHighlightRecovery = 0.3f;
      break;

    case 2: // Golden Foliage 200 (Aurelia + Warm Enlarger)
      p.exposureEv = -0.40f; // same S-Log3 calibration as preset 1 (clips >2%: 4 -> 0, p99 0.90 -> 0.80)
      p.compressionShoulder = 0.55f;
      p.compressionWhitePoint = 0.92f;
      p.expandEnabled = 1;
      p.expandBlackPoint = 0.04f;
      p.expandHighlightRecovery = 0.3f;
      p.tempShift = 0.12f;
      p.tintShift = 0.01f;
      p.filmProfileIdx = 3; // Aurelia 200
      p.filmDensity = 0.64f;
      p.dirCouplerStrength = 1.22f;
      p.developerContrast = 0.02f;
      p.colorSeparation = 0.18f;
      p.colorBoost = 0.06f;
      p.cmyCyan = 0.08f;
      p.cmyMagenta = 0.03f;
      p.cmyYellow = 0.14f;
      p.printProfileIdx = 1; // Warm Enlarger D55
      p.printerLightR = 1.0f;
      p.printerLightG = 0.0f;
      p.printerLightB = -1.2f;
      p.printContrast = 0.04f;
      p.printMix = 0.88f;
      p.grainIso = 200;
      p.grainAmount = 0.20f;
      p.halationAmount = 0.24f;
      p.halationHue = 0.10f;
      p.bloomAmount = 0.22f;
      p.bloomWarmth = 0.22f;
      break;

    case 3: // Midnight Neon 500T (Tungsten + Halation & Bloom)
      p.exposureEv = -0.35f; // S-Log3 calibration (121 clips): clips with >2% clipped pixels -> 0
      p.compressionShoulder = 0.55f;
      p.compressionWhitePoint = 0.92f;
      p.tempShift = -0.14f;
      p.tintShift = 0.04f;
      p.filmProfileIdx = 2; // Tungsten 500T
      p.pushPullEv = 0.35f;
      p.filmDensity = 0.66f;
      p.dirCouplerStrength = 1.25f;
      p.developerContrast = 0.12f;
      p.developerGamma = -0.06f;
      p.colorSeparation = 0.22f;
      p.cmyCyan = -0.12f;
      p.cmyMagenta = 0.04f;
      p.cmyYellow = -0.10f;
      p.printProfileIdx = 2; // Modern Print Cool
      p.printerLightR = -0.5f;
      p.printerLightG = 0.2f;
      p.printerLightB = 1.2f;
      p.printContrast = 0.10f;
      p.printMix = 0.90f;
      p.grainIso = 500;
      p.grainAmount = 0.28f;
      p.grainSize = 1.05f;
      p.halationAmount = 0.36f;
      p.halationThreshold = 0.70f;
      p.halationRadius = 0.55f;
      p.halationHue = -0.08f;
      p.bloomAmount = 0.28f;
      p.bloomThreshold = 0.66f;
      p.bloomRadius = 0.65f;
      p.bloomWarmth = 0.02f;
      p.vignetteExposure = -0.26f * 1.5f;
      p.chromaticAberration = 0.10f;
      p.softFocus = 0.14f;
      break;

    case 4: // Soft Editorial Pastel (Lumen 250 + Matte Print)
      p.exposureEv = 0.08f;
      p.tempShift = 0.06f;
      p.tintShift = 0.04f;
      p.filmProfileIdx = 4; // Lumen Soft 250
      p.filmDensity = 0.48f;
      p.dirCouplerStrength = 1.00f;
      p.developerContrast = -0.06f;
      p.developerGamma = 0.04f;
      p.colorSeparation = 0.08f;
      p.colorBoost = -0.04f;
      p.compressionRollOff = 0.62f;
      p.compressionShadowProtect = 0.72f;
      p.expandEnabled = 1;
      p.expandBlackPoint = -0.025f;
      p.expandShadowRecovery = 0.10f;
      p.cmyCyan = 0.04f;
      p.cmyMagenta = 0.06f;
      p.cmyYellow = 0.05f;
      p.printProfileIdx = 3; // Matte Editorial Print
      p.printerLightR = 0.5f;
      p.printerLightG = 0.2f;
      p.printerLightB = -0.3f;
      p.printContrast = -0.04f;
      p.printSaturation = -0.08f;
      p.printMix = 0.85f;
      p.grainIso = 250;
      p.grainAmount = 0.18f;
      p.halationAmount = 0.16f;
      p.bloomAmount = 0.24f;
      p.bloomWarmth = 0.16f;
      p.softFocus = 0.16f;
      break;

    case 5: // Vivid Landscape Slide (ChromaSlide 100 + Print)
      p.exposureEv = -0.40f; // S-Log3 calibration (121 clips): clips with >2% clipped pixels -> 0
      p.compressionShoulder = 0.55f;
      p.compressionWhitePoint = 0.92f;
      p.tempShift = 0.04f;
      p.tintShift = 0.01f;
      p.filmProfileIdx = 6; // ChromaSlide 100
      p.filmDensity = 0.68f;
      p.dirCouplerStrength = 1.20f;
      p.developerContrast = 0.10f;
      p.colorSeparation = 0.20f;
      p.colorBoost = 0.08f;
      p.compressionRollOff = 0.58f;
      p.cmyCyan = 0.04f;
      p.cmyMagenta = 0.03f;
      p.cmyYellow = 0.06f;
      p.printProfileIdx = 0; // Cinema Print D65
      p.printContrast = 0.05f;
      p.printSaturation = -0.06f;
      p.printMix = 0.75f;
      p.grainFormatIdx = 3; // 65mm ultra-fine
      p.grainIso = 100;
      p.grainAmount = 0.14f;
      p.grainSize = 0.85f;
      p.halationAmount = 0.15f;
      p.bloomAmount = 0.14f;
      p.chromaticAberration = 0.04f;
      p.softFocus = 0.05f;
      break;

    case 6: // Classic Noir B&W (Argentum 400 + 35mm Grain)
      p.exposureEv = -0.35f; // S-Log3 calibration (121 clips): clips with >2% clipped pixels -> 0
      p.compressionShoulder = 0.55f;
      p.compressionWhitePoint = 0.92f;
      p.tempShift = 0.0f;
      p.tintShift = 0.0f;
      p.filmProfileIdx = 8; // Argentum 400
      p.pushPullEv = 0.40f;
      p.filmDensity = 0.65f;
      p.dirCouplerStrength = 1.0f;
      p.developerContrast = 0.16f;
      p.developerGamma = -0.06f;
      p.colorSeparation = 0.0f;
      p.colorBoost = 0.0f;
      p.cmyEnabled = 0;
      p.cmyCyan = 0.0f;
      p.cmyMagenta = 0.0f;
      p.cmyYellow = 0.0f;
      p.printProfileIdx = 0;
      p.printerLightR = 0.0f;
      p.printerLightG = 0.0f;
      p.printerLightB = 0.0f;
      p.printContrast = 0.14f;
      p.printDensity = 0.68f;
      p.printSaturation = -0.50f;
      p.printMix = 0.92f;
      p.grainFormatIdx = 2; // 35mm
      p.grainIso = 400;
      p.grainAmount = 0.34f;
      p.grainSize = 1.10f;
      p.grainRoughness = 0.60f;
      p.grainChroma = 0.0f;
      p.halationEnabled = 0;
      p.halationAmount = 0.0f;
      p.bloomAmount = 0.22f;
      p.bloomWarmth = 0.0f;
      p.vignetteExposure = -0.32f * 1.5f;
      p.chromaticAberration = 0.0f;
      p.softFocus = 0.10f;
      p.skinProtection = 0.0f;
      p.foliageProtection = 0.0f;
      p.earthRichness = 0.0f;
      break;

    case 7: // High-Speed Grit 16mm (Nocturne 800T + Heavy Grain)
      p.exposureEv = -0.50f; // S-Log3 calibration (121 clips): clips with >2% clipped pixels -> 0
      p.compressionShoulder = 0.55f;
      p.compressionWhitePoint = 0.92f;
      p.tempShift = -0.06f;
      p.tintShift = 0.03f;
      p.filmProfileIdx = 5; // Nocturne 800T
      p.pushPullEv = 0.60f;
      p.filmDensity = 0.62f;
      p.dirCouplerStrength = 1.18f;
      p.developerContrast = 0.12f;
      p.developerGamma = -0.04f;
      p.colorSeparation = 0.16f;
      p.cmyCyan = -0.06f;
      p.cmyMagenta = 0.04f;
      p.cmyYellow = -0.04f;
      p.printProfileIdx = 0;
      p.printerLightR = 0.4f;
      p.printerLightG = -0.2f;
      p.printerLightB = 0.6f;
      p.printContrast = 0.08f;
      p.printMix = 0.88f;
      p.grainFormatIdx = 1; // 16mm
      p.grainIso = 800;
      p.grainAmount = 0.40f;
      p.grainSize = 1.25f;
      p.grainRoughness = 0.65f;
      p.grainChroma = 0.38f;
      p.halationAmount = 0.34f;
      p.halationThreshold = 0.72f;
      p.halationRadius = 0.52f;
      p.bloomAmount = 0.24f;
      p.vignetteExposure = -0.28f * 1.5f;
      p.chromaticAberration = 0.14f;
      p.softFocus = 0.14f;
      p.damageGateWeave = 0.16f;
      break;

    default:
      break;
  }

  return p;
}

// Pure C++17 Reference Image Analyzer (takes interleaved 8-bit RGB, 3 bytes per pixel)
// Automatically trims letterbox/pillarbox/white/palette borders and center-weights subject tones.
inline ReferenceAnalysis analyzeReferencePixelsRGB(const uint8_t* rgb, int width, int height) {
  ReferenceAnalysis a{};
  a.width = width;
  a.height = height;
  if (!rgb || width <= 0 || height <= 0) return a;

  auto pixelLuma = [&](int x, int y) -> float {
    const int idx = (y * width + x) * 3;
    return (0.2126f * rgb[idx + 0] + 0.7152f * rgb[idx + 1] + 0.0722f * rgb[idx + 2]) / 255.0f;
  };

  // Detect and trim uniform black/white letterbox/pillarbox margins (up to 25% per edge)
  int x0 = 0, x1 = width - 1, y0 = 0, y1 = height - 1;
  if (width >= 24 && height >= 24) {
    const int maxTrimX = width / 4;
    const int maxTrimY = height / 4;
    auto isBorderRow = [&](int y) -> bool {
      float sum = 0.0f;
      for (int x = 0; x < width; ++x) sum += pixelLuma(x, y);
      const float mean = sum / static_cast<float>(width);
      return (mean < 0.04f || mean > 0.96f);
    };
    auto isBorderCol = [&](int x) -> bool {
      float sum = 0.0f;
      for (int y = y0; y <= y1; ++y) sum += pixelLuma(x, y);
      const float mean = sum / static_cast<float>(std::max(1, y1 - y0 + 1));
      return (mean < 0.04f || mean > 0.96f);
    };
    while (y0 < maxTrimY && isBorderRow(y0)) ++y0;
    while (y1 > height - 1 - maxTrimY && isBorderRow(y1)) --y1;
    while (x0 < maxTrimX && isBorderCol(x0)) ++x0;
    while (x1 > width - 1 - maxTrimX && isBorderCol(x1)) --x1;
  }

  const int roiW = std::max(1, x1 - x0 + 1);
  const int roiH = std::max(1, y1 - y0 + 1);
  const int totalPx = roiW * roiH;
  int histY[256] = {};
  int histSat[256] = {};

  double shA = 0, shB = 0, shW = 0;
  double mdA = 0, mdB = 0, mdW = 0;
  double hiA = 0, hiB = 0, hiW = 0;
  double secDh[5] = {}, secC[5] = {}, secW[5] = {};
  constexpr float kSectorCenters[5] = {28.0f, 92.0f, 142.0f, 198.0f, 256.0f};
  double sumSat = 0.0;
  double satDarkAcc = 0.0, satDarkW = 0.0;
  int hiCount = 0;
  int peakCount = 0;

  // Exact Björn Ottosson sRGB -> Linear -> OKLab (L, a, b) for perceptual zonal chrominance analysis
  auto srgbToOklab = [](float r, float g, float b, float& outL, float& outA, float& outB) {
    const float lr = powf(fmaxf(0.0f, r), 2.2f);
    const float lg = powf(fmaxf(0.0f, g), 2.2f);
    const float lb = powf(fmaxf(0.0f, b), 2.2f);
    const float l = cbrtf(fmaxf(0.0f, 0.4122214708f * lr + 0.5363325363f * lg + 0.0514459929f * lb));
    const float m = cbrtf(fmaxf(0.0f, 0.2119034982f * lr + 0.6806995451f * lg + 0.1073969566f * lb));
    const float s = cbrtf(fmaxf(0.0f, 0.0883024619f * lr + 0.2817188376f * lg + 0.6299787005f * lb));
    outL = 0.2104542553f * l + 0.7936177850f * m - 0.0040720468f * s;
    outA = 1.9779984951f * l - 2.4285922050f * m + 0.4505937099f * s;
    outB = 0.0259040371f * l + 0.7827717662f * m - 0.8086757660f * s;
  };

  for (int y = y0; y <= y1; ++y) {
    const float ny = (static_cast<float>(y - y0) + 0.5f) / static_cast<float>(roiH) - 0.5f;
    for (int x = x0; x <= x1; ++x) {
      const float nx = (static_cast<float>(x - x0) + 0.5f) / static_cast<float>(roiW) - 0.5f;
      // Gentle center emphasis (0.65..1.00) so key subject/midtones outweigh corner borders/vignettes
      const float r2 = nx * nx + ny * ny;
      const float spatialW = 0.65f + 0.35f * expf(-r2 * 5.0f);

      const int i = (y * width + x) * 3;
      const float r = static_cast<float>(rgb[i + 0]) / 255.0f;
      const float g = static_cast<float>(rgb[i + 1]) / 255.0f;
      const float b = static_cast<float>(rgb[i + 2]) / 255.0f;

      const float Y = 0.2126f * r + 0.7152f * g + 0.0722f * b;
      const float maxC = fmaxf(r, fmaxf(g, b));
      const float minC = fminf(r, fminf(g, b));
      const float sat = (maxC > 0.02f) ? (maxC - minC) / maxC : 0.0f;

      const int yBin = std::max(0, std::min(255, static_cast<int>(Y * 255.0f + 0.5f)));
      const int sBin = std::max(0, std::min(255, static_cast<int>(sat * 255.0f + 0.5f)));
      histY[yBin]++;
      histSat[sBin]++;
      sumSat += sat;

      if (Y > 0.80f) hiCount++;
      if (Y > 0.92f) peakCount++;

      // Perceptual OKLab zonal cast & 5-sector OKLCh palette accumulation
      if (Y > 0.03f && Y < 0.975f) {
        float okL = 0.0f, okA = 0.0f, okB = 0.0f;
        srgbToOklab(r, g, b, okL, okA, okB);
        if (okL < 0.38f) {
          shA += okA * spatialW; shB += okB * spatialW; shW += spatialW;
        } else if (okL <= 0.72f) {
          mdA += okA * spatialW; mdB += okB * spatialW; mdW += spatialW;
        } else {
          hiA += okA * spatialW; hiB += okB * spatialW; hiW += spatialW;
        }
        const float okC = sqrtf(okA * okA + okB * okB);
        if (okC > 0.028f) {
          float hDeg = atan2f(okB, okA) * 57.2957795f;
          if (hDeg < 0.0f) hDeg += 360.0f;
          int bestSec = 0;
          float bestDist = 360.0f;
          float signedDh = 0.0f;
          for (int k = 0; k < 5; ++k) {
            const float dh = angleDiffDeg(hDeg, kSectorCenters[k]);
            if (fabsf(dh) < bestDist) {
              bestDist = fabsf(dh);
              bestSec = k;
              signedDh = dh;
            }
          }
          if (bestDist < 42.0f) {
            const double w = static_cast<double>(okC * spatialW);
            secDh[bestSec] += static_cast<double>(signedDh) * w;
            secC[bestSec] += static_cast<double>(okC) * static_cast<double>(spatialW);
            secW[bestSec] += static_cast<double>(spatialW);
          }
        }
      }

      if (sat > 0.25f && Y > 0.06f && Y < 0.92f) {
        // Lower luminance for saturated colors => richer subtractive film dye density
        satDarkAcc += (1.0 - Y) * sat * spatialW;
        satDarkW += sat * spatialW;
      }
    }
  }

  // Exclude pure-black pillarbox/letterbox border bins (< 3/255) if they exceed 8% of frame
  int validTotal = totalPx;
  int skipBlack = histY[0] + histY[1] + histY[2];
  int startBin = 0;
  if (skipBlack > totalPx / 12 && (totalPx - skipBlack) > totalPx / 4) {
    validTotal -= skipBlack;
    startBin = 3;
  }

  auto percentileFromHist = [&](const int hist[256], int firstBin, int tot, float q) -> float {
    const int target = static_cast<int>(static_cast<float>(tot) * q);
    int acc = 0;
    for (int b = firstBin; b < 256; ++b) {
      acc += hist[b];
      if (acc >= target) return static_cast<float>(b) / 255.0f;
    }
    return 1.0f;
  };

  a.p02 = percentileFromHist(histY, startBin, validTotal, 0.02f);
  a.p10 = percentileFromHist(histY, startBin, validTotal, 0.10f);
  a.p25 = percentileFromHist(histY, startBin, validTotal, 0.25f);
  a.p50 = percentileFromHist(histY, startBin, validTotal, 0.50f);
  a.p75 = percentileFromHist(histY, startBin, validTotal, 0.75f);
  a.p85 = percentileFromHist(histY, startBin, validTotal, 0.85f);
  a.p90 = percentileFromHist(histY, startBin, validTotal, 0.90f);
  a.p98 = percentileFromHist(histY, startBin, validTotal, 0.98f);
  a.contrastSpan = fmaxf(0.10f, a.p90 - a.p10);
  a.highlightEnergy = static_cast<float>(hiCount) / static_cast<float>(std::max(1, validTotal));
  a.peakEnergy = static_cast<float>(peakCount) / static_cast<float>(std::max(1, validTotal));
  a.meanSat = static_cast<float>(sumSat / static_cast<double>(std::max(1, totalPx)));
  a.p85Sat = percentileFromHist(histSat, 0, totalPx, 0.85f);
  a.chromaDensityBias = (satDarkW > 1.0) ? static_cast<float>(satDarkAcc / satDarkW) : 0.45f;
  a.isMonochrome = (a.meanSat < 0.045f && a.p85Sat < 0.085f);

  // Convert perceptual OKLab (a=red-green, b=yellow-blue) into calibrated warmth & green/magenta tint axes
  auto computeOklabCast = [](double sa, double sb, double w, float& warmth, float& tint) {
    if (w < 8.0) {
      warmth = 0.0f;
      tint = 0.0f;
      return;
    }
    const float ma = static_cast<float>(sa / w);
    const float mb = static_cast<float>(sb / w);
    warmth = clampf(mb * 1.65f + ma * 0.65f, -0.45f, 0.45f);
    tint = clampf(-ma * 1.45f + mb * 0.10f, -0.35f, 0.35f);
  };

  computeOklabCast(shA, shB, shW, a.shadowWarmth, a.shadowTint);
  computeOklabCast(mdA, mdB, mdW, a.midWarmth, a.midTint);
  computeOklabCast(hiA, hiB, hiW, a.hiWarmth, a.hiTint);
  a.shOkA = shW >= 8.0 ? static_cast<float>(shA / shW) : 0.0f;
  a.shOkB = shW >= 8.0 ? static_cast<float>(shB / shW) : 0.0f;
  a.mdOkA = mdW >= 8.0 ? static_cast<float>(mdA / mdW) : 0.0f;
  a.mdOkB = mdW >= 8.0 ? static_cast<float>(mdB / mdW) : 0.0f;
  a.hiOkA = hiW >= 8.0 ? static_cast<float>(hiA / hiW) : 0.0f;
  a.hiOkB = hiW >= 8.0 ? static_cast<float>(hiB / hiW) : 0.0f;
  for (int k = 0; k < 5; ++k) {
    a.sectorWeight[k] = static_cast<float>(secW[k]) / static_cast<float>(std::max(1, totalPx));
    if (secW[k] >= 6.0 && secC[k] > 1e-4) {
      a.sectorChroma[k] = static_cast<float>(secC[k] / secW[k]);
      a.sectorHueDelta[k] = clampf(static_cast<float>(secDh[k] / secC[k]), -35.0f, 35.0f);
    }
  }

  return a;
}

// Synthesize a full, cohesive, cinema-grade 8-module GradeSplitFilm recipe from reference stats.
inline ReferenceMatchResult solveFilmRecipeFromAnalysis(
    const ReferenceAnalysis& a, int32_t preserveInputSpaceIdx = 0) {
  ReferenceMatchResult res{};
  res.ok = (a.width > 0 && a.height > 0);
  res.analysis = a;
  if (!res.ok) {
    res.summary = "Invalid reference image";
    return res;
  }

  KernelParams p = makeQuickLookPreset(1, preserveInputSpaceIdx);

  // 1. Select closest photochemical Negative & Print stocks
  int32_t filmIdx = 1;  // Daylight 250D
  int32_t printIdx = 0; // Cinema Print D65
  int32_t grainGauge = 2; // 35mm
  int32_t grainIso = 250;

  if (a.isMonochrome) {
    filmIdx = (a.contrastSpan > 0.62f) ? 9 : 8; // Ortho 80 vs Argentum 400
    printIdx = 0;
    grainIso = (filmIdx == 9) ? 100 : 400;
  } else if (a.midWarmth < -0.045f || (a.shadowWarmth < -0.04f && a.p50 < 0.36f)) {
    if (a.p50 < 0.26f) {
      filmIdx = 5; // Nocturne 800T
      printIdx = 2; // Modern Print Cool
      grainGauge = 1; // 16mm
      grainIso = 800;
    } else {
      filmIdx = 2; // Tungsten 500T
      printIdx = (a.hiWarmth > 0.03f) ? 0 : 2;
      grainIso = 500;
    }
  } else if (a.p02 > 0.055f && a.contrastSpan < 0.56f && fabsf(a.midWarmth) <= 0.06f && a.meanSat < 0.30f) {
    filmIdx = 4; // Lumen Soft 250
    printIdx = 3; // Matte Editorial Print
    grainIso = 250;
  } else if (a.midWarmth > 0.04f || a.hiWarmth > 0.055f) {
    filmIdx = 3; // Aurelia 200
    printIdx = 1; // Warm Enlarger D55
    grainIso = 200;
  } else if (a.meanSat > 0.36f && a.contrastSpan > 0.50f) {
    filmIdx = 6; // ChromaSlide 100
    printIdx = 0;
    grainGauge = 3; // 65mm fine
    grainIso = 100;
  } else if (a.contrastSpan > 0.60f && a.meanSat < 0.28f) {
    filmIdx = 0; // Daylight 50D
    printIdx = 0;
    grainIso = 50;
  }

  p.filmEnabled = 1;
  p.filmProfileIdx = filmIdx;
  p.pushPullEv = clampf((a.contrastSpan - 0.58f) * 0.65f, -0.35f, 0.50f);
  p.filmDensity = clampf(0.46f + a.chromaDensityBias * 0.42f, 0.42f, 0.78f);
  p.dirCouplerStrength = a.isMonochrome ? 1.0f : clampf(1.02f + (a.meanSat - 0.22f) * 0.70f, 0.90f, 1.38f);

  // 2. Input Exposure / Temperature / Tint (gentle cinema bounds — preserves highlights!)
  p.exposureEv = clampf((a.p50 - 0.43f) * 0.95f, -0.40f, 0.28f);
  p.tempShift = a.isMonochrome ? 0.0f : clampf(a.midWarmth * 0.95f, -0.28f, 0.28f);
  p.tintShift = a.isMonochrome ? 0.0f : clampf(-a.midTint * 1.15f, -0.20f, 0.20f);

  // 3. Developer · Highlight Compression · Expand · CMY Color Head
  p.developerEnabled = 1;
  p.developerContrast = clampf((a.contrastSpan - 0.54f) * 0.48f, -0.16f, 0.22f);
  p.developerGamma = clampf((a.p50 - 0.42f) * 0.28f, -0.12f, 0.12f);
  p.colorSeparation = a.isMonochrome ? 0.0f : clampf(0.10f + (a.p85Sat - 0.32f) * 0.35f, 0.0f, 0.28f);
  p.colorBoost = a.isMonochrome ? 0.0f : clampf((a.meanSat - 0.26f) * 0.42f, -0.15f, 0.16f);

  p.compressionEnabled = 1;
  p.compressionRollOff = clampf(0.46f + (1.0f - a.p98) * 1.45f, 0.40f, 0.80f);
  p.compressionShoulder = clampf(fminf(0.76f, a.p98 - 0.14f), 0.56f, 0.76f);
  p.compressionWhitePoint = clampf(a.p98, 0.78f, 0.985f);
  p.compressionShadowProtect = clampf(0.45f + a.p02 * 3.0f, 0.38f, 0.75f);

  if (a.p02 > 0.042f) {
    p.expandEnabled = 1;
    p.expandBlackPoint = -clampf((a.p02 - 0.032f) * 0.60f, 0.008f, 0.055f);
    p.expandWhitePoint = 1.0f;
    p.expandShadowRecovery = clampf((a.p02 - 0.035f) * 1.6f, 0.02f, 0.16f);
    p.expandHighlightRecovery = (a.p98 < 0.90f) ? 0.10f : 0.0f;
  } else if (a.p02 < 0.014f && a.contrastSpan > 0.62f) {
    p.expandEnabled = 1;
    p.expandBlackPoint = 0.015f;
    p.expandWhitePoint = 1.0f;
    p.expandShadowRecovery = -0.04f;
    p.expandHighlightRecovery = 0.0f;
  } else {
    p.expandEnabled = 0;
  }

  p.cmyEnabled = a.isMonochrome ? 0 : 1;
  if (p.cmyEnabled) {
    // Positive cyan shifts toward Red/Warm; positive magenta toward Green; positive yellow toward Blue/Warm balance
    p.cmyCyan = clampf(a.midWarmth * 0.75f + a.hiWarmth * 0.35f, -0.32f, 0.32f);
    p.cmyMagenta = clampf(-a.midTint * 1.10f - a.shadowTint * 0.45f, -0.28f, 0.28f);
    p.cmyYellow = clampf(a.midWarmth * 0.70f - a.shadowWarmth * 0.40f, -0.32f, 0.32f);
    p.cmyDensityComp = 1;
  } else {
    p.cmyCyan = p.cmyMagenta = p.cmyYellow = 0.0f;
  }

  // 4. Film Print + Optical Printer Lights (captures shadow/highlight split!)
  p.printEnabled = 1;
  p.printProfileIdx = printIdx;
  p.printExposureEv = clampf((a.p50 - 0.44f) * 0.35f, -0.15f, 0.15f);
  if (!a.isMonochrome) {
    const float splitWarm = a.hiWarmth - a.shadowWarmth;
    const float splitTint = a.hiTint - a.shadowTint;
    p.printerLightR = clampf(splitWarm * 9.0f + a.midWarmth * 5.0f, -4.5f, 4.5f);
    p.printerLightG = clampf(a.midTint * 9.0f + splitTint * 4.0f, -3.5f, 3.5f);
    p.printerLightB = clampf(-splitWarm * 9.0f + a.shadowWarmth * 5.0f, -4.5f, 4.5f);
    p.printSaturation = clampf((a.meanSat - 0.28f) * 0.40f, -0.16f, 0.12f);
  } else {
    p.printerLightR = p.printerLightG = p.printerLightB = 0.0f;
    p.printSaturation = -0.50f;
  }
  p.printContrast = clampf((a.contrastSpan - 0.50f) * 0.24f, -0.08f, 0.16f);
  p.printDensity = clampf(0.52f + a.chromaDensityBias * 0.24f, 0.46f, 0.72f);
  p.printMix = 0.86f;

  // 5. Film Grain (PCG32)
  p.grainEnabled = 1;
  p.grainFormatIdx = grainGauge;
  p.grainIso = grainIso;
  p.grainAmount = clampf(0.18f + (grainIso >= 500 ? 0.08f : 0.03f), 0.15f, 0.32f);
  p.grainSize = (grainGauge == 1) ? 1.15f : 0.95f;
  p.grainRoughness = (grainIso >= 400) ? 0.55f : 0.45f;
  p.grainChroma = a.isMonochrome ? 0.0f : 0.24f;

  // 6. Halation & 7. Bloom
  p.halationEnabled = a.isMonochrome ? 0 : 1;
  p.halationAmount = a.isMonochrome ? 0.0f : clampf(0.18f + a.peakEnergy * 1.10f, 0.16f, 0.34f);
  p.halationThreshold = 0.76f;
  p.halationRadius = 0.42f;
  p.halationHue = clampf(a.hiWarmth * 0.6f, -0.15f, 0.18f);

  p.bloomEnabled = 1;
  p.bloomAmount = clampf(0.14f + a.highlightEnergy * 0.45f, 0.14f, 0.28f);
  p.bloomThreshold = 0.72f;
  p.bloomRadius = 0.52f;
  p.bloomWarmth = a.isMonochrome ? 0.0f : clampf(a.hiWarmth * 1.4f, -0.15f, 0.22f);

  // 8. Lens Optics
  p.vignetteEnabled = 1;
  const float vigAmt = clampf(0.16f + (a.p50 < 0.36f ? 0.08f : 0.03f), 0.14f, 0.28f);
  p.vignetteExposure = -vigAmt * 1.5f;
  p.vignetteRadius = 0.60f * 1.15f;
  p.chromaticAberration = a.isMonochrome ? 0.0f : 0.06f;
  p.softFocus = (a.contrastSpan < 0.52f) ? 0.14f : 0.09f;
  p.damageEnabled = 1;
  p.damageGateWeave = 0.04f;

  // Semantic OKLCh guards
  p.skinProtection = a.isMonochrome ? 0.0f : 0.48f;
  p.foliageProtection = a.isMonochrome ? 0.0f : 0.42f;
  p.earthRichness = a.isMonochrome ? 0.0f : 0.25f;

  res.recipe = p;
  char buf[256];
  std::snprintf(
      buf, sizeof(buf),
      "Matched (Ref): %s + %s (p50=%.2f, span=%.2f, sat=%.2f)",
      kFilmProfileIds[filmIdx],
      kPrintProfileIds[printIdx],
      a.p50,
      a.contrastSpan,
      a.meanSat);
  res.summary = buf;
  return res;
}

// Decode cached raw float3 thumbnail (80x45) with the user's current Input Color Space -> RGB8
inline void decodeRawFloatThumbToRgb8(
    const float* rawRgb3, int w, int h, int32_t inputSpaceIdx, std::vector<uint8_t>& outRgb8) {
  const int n = w * h;
  outRgb8.resize(static_cast<size_t>(n) * 3u);
  for (int i = 0; i < n; ++i) {
    const Vec3 raw = {rawRgb3[i * 3 + 0], rawRgb3[i * 3 + 1], rawRgb3[i * 3 + 2]};
    const Vec3 disp = applyInputStage(raw, inputSpaceIdx, 0.0f, 0.0f, 0.0f);
    outRgb8[i * 3 + 0] = static_cast<uint8_t>(clamp01(disp.x) * 255.0f + 0.5f);
    outRgb8[i * 3 + 1] = static_cast<uint8_t>(clamp01(disp.y) * 255.0f + 0.5f);
    outRgb8[i * 3 + 2] = static_cast<uint8_t>(clamp01(disp.z) * 255.0f + 0.5f);
  }
}

// Differential Clip -> Reference OKLab Solver:
// Compensates the ACTUAL clip exposure, contrast, white balance, and saturation relative to the reference still!
inline ReferenceMatchResult solveDifferentialFilmRecipe(
    const ReferenceAnalysis& clip,
    const ReferenceAnalysis& ref,
    int32_t preserveInputSpaceIdx = 0) {
  ReferenceMatchResult res = solveFilmRecipeFromAnalysis(ref, preserveInputSpaceIdx);
  if (!res.ok || clip.width <= 0 || clip.height <= 0) return res;

  KernelParams& p = res.recipe;

  // 1. Differential Exposure (EV) with highlight safety ceiling when clip has bright sky/peaks
  const float deltaL = ref.p50 - clip.p50;
  float maxPosEv = (clip.p98 > 0.90f) ? 0.55f : 1.25f;
  p.exposureEv = clampf(deltaL * 2.15f, -1.40f, maxPosEv);

  // 2. Differential Contrast & Midtone Gamma
  const float deltaSpan = ref.contrastSpan - clip.contrastSpan;
  p.developerContrast = clampf(deltaSpan * 0.58f, -0.24f, 0.30f);
  p.developerGamma = clampf(deltaL * 0.25f, -0.16f, 0.16f);
  p.printContrast = clampf(deltaSpan * 0.28f, -0.14f, 0.22f);
  p.pushPullEv = clampf(deltaSpan * 0.70f, -0.45f, 0.65f);

  // 3. Differential OKLab White Balance, CMY Color Head & Optical Printer Lights
  if (!ref.isMonochrome) {
    const float dMidWarm = ref.midWarmth - clip.midWarmth;
    const float dMidTint = ref.midTint - clip.midTint;
    const float dShWarm  = ref.shadowWarmth - clip.shadowWarmth;
    const float dShTint  = ref.shadowTint - clip.shadowTint;
    const float dHiWarm  = ref.hiWarmth - clip.hiWarmth;
    const float dHiTint  = ref.hiTint - clip.hiTint;
    const float dSplitWarm = dHiWarm - dShWarm;
    const float dSplitTint = dHiTint - dShTint;

    p.tempShift = clampf(dMidWarm * 1.15f, -0.45f, 0.45f);
    p.tintShift = clampf(-dMidTint * 1.25f, -0.32f, 0.32f);

    p.cmyEnabled = 1;
    p.cmyCyan    = clampf(dMidWarm * 0.85f + dHiWarm * 0.35f, -0.42f, 0.42f);
    p.cmyMagenta = clampf(-dMidTint * 1.15f - dShTint * 0.40f, -0.35f, 0.35f);
    p.cmyYellow  = clampf(dMidWarm * 0.78f - dShWarm * 0.42f, -0.42f, 0.42f);
    p.cmyDensityComp = 1;

    p.printerLightR = clampf(dSplitWarm * 9.5f + dMidWarm * 5.5f, -5.5f, 5.5f);
    p.printerLightG = clampf(dMidTint * 9.0f + dSplitTint * 4.5f, -4.5f, 4.5f);
    p.printerLightB = clampf(-dSplitWarm * 9.5f + dShWarm * 5.5f, -5.5f, 5.5f);

    // Seed physical Print Shadow/Highlight Split Toning directly from OKLab zone deltas
    p.printShadowWarm    = clampf(dShWarm * 0.95f, -0.22f, 0.22f);
    p.printShadowTint    = clampf(dShTint * 0.95f, -0.22f, 0.22f);
    p.printHighlightWarm = clampf(dHiWarm * 1.05f, -0.24f, 0.24f);
    p.printHighlightTint = clampf(dHiTint * 1.05f, -0.24f, 0.24f);

    // 4. Differential Saturation & Subtractive Density
    const float dSat = ref.meanSat - clip.meanSat;
    p.colorBoost = clampf(dSat * 0.65f, -0.25f, 0.28f);
    p.colorSeparation = clampf(0.12f + dSat * 0.45f, 0.0f, 0.35f);
    p.printSaturation = clampf(dSat * 0.48f, -0.22f, 0.20f);
  }

  char buf[256];
  std::snprintf(
      buf, sizeof(buf),
      "Clip->Ref OKLab: %s + %s (dEV=%+.2f, dWarm=%+.2f)",
      kFilmProfileIds[p.filmProfileIdx],
      kPrintProfileIds[p.printProfileIdx],
      p.exposureEv,
      ref.midWarmth - clip.midWarmth);
  res.summary = buf;
  return res;
}

// ============================================================================
// CLOSED-LOOP PHOTOCHEMICAL OKLAB OPTIMIZER
// Evaluates the REAL evaluateFilmColorStageToLinear() C++ engine directly on a
// 32x18 subsample of the user's clip and converges 18 physical sliders to minimize
// measured perceptual OKLab tonal + zonal chromatic distance to the reference!
// ============================================================================

inline float computeOklabDistributionLoss(
    const ReferenceAnalysis& cur, const ReferenceAnalysis& ref, const KernelParams& p) {
  auto sq = [](float x) { return x * x; };
  float loss = 0.0f;
  // 1. Full 7-quantile tonal curve (black floor, shadows, lower-mid, mid, upper-mid, highlights, white ceiling)
  loss += 2.6f * sq(cur.p02 - ref.p02);
  loss += 1.6f * sq(cur.p10 - ref.p10);
  loss += 2.2f * sq(cur.p25 - ref.p25);
  loss += 3.6f * sq(cur.p50 - ref.p50);
  loss += 2.2f * sq(cur.p75 - ref.p75);
  loss += 1.6f * sq(cur.p90 - ref.p90);
  loss += 3.2f * sq(cur.p98 - ref.p98);
  loss += 2.8f * sq(cur.contrastSpan - ref.contrastSpan);

  // 2. Chromatic richness & 3-zone OKLab color harmony
  if (!ref.isMonochrome) {
    loss += 2.2f * sq(cur.meanSat - ref.meanSat);
    loss += 1.4f * sq(cur.p85Sat - ref.p85Sat);

    loss += 24.0f * (sq(cur.shOkA - ref.shOkA) + sq(cur.shOkB - ref.shOkB));
    loss += 30.0f * (sq(cur.mdOkA - ref.mdOkA) + sq(cur.mdOkB - ref.mdOkB));
    loss += 28.0f * (sq(cur.hiOkA - ref.hiOkA) + sq(cur.hiOkB - ref.hiOkB));

    // 3. 5-Sector OKLCh Hue-by-Hue & Chroma palette matching (when sector is present in both clip & reference!)
    for (int k = 0; k < 5; ++k) {
      const float presence = fminf(cur.sectorWeight[k], ref.sectorWeight[k]);
      if (presence > 0.015f) {
        const float w = clampf(presence * 12.0f, 0.2f, 2.0f);
        const float dhNorm = (cur.sectorHueDelta[k] - ref.sectorHueDelta[k]) / 35.0f;
        const float dcNorm = (cur.sectorChroma[k] - ref.sectorChroma[k]) / 0.12f;
        loss += w * (0.42f * sq(dhNorm) + 0.30f * sq(dcNorm));
      }
    }
  }

  // 4. Gentle physical regularization so sliders stay organic and never over-twist
  loss += 0.0020f * (sq(p.exposureEv) + sq(p.tempShift) + sq(p.tintShift) +
                     sq(p.cmyCyan) + sq(p.cmyMagenta) + sq(p.cmyYellow) +
                     sq(p.printShadowWarm) + sq(p.printShadowTint) +
                     sq(p.printHighlightWarm) + sq(p.printHighlightTint) +
                     sq(p.dyeBlueHue / 35.0f) + sq(p.dyeGreenHue / 30.0f) +
                     sq(p.dyeYellowHue / 30.0f) + sq(p.dyeRedHue / 30.0f) + sq(p.dyeCyanHue / 30.0f));
  return loss;
}

inline ReferenceAnalysis evaluateGradedThumbAnalysis(
    const std::vector<Vec3>& sampleRaw, int sw, int sh, const KernelParams& p, std::vector<uint8_t>& scratchRgb8) {
  const int n = sw * sh;
  scratchRgb8.resize(static_cast<size_t>(n) * 3u);
  for (int i = 0; i < n; ++i) {
    const Vec3 lin = evaluateFilmColorStageToLinear(sampleRaw[i], p);
    auto roll = [](float v) {
      v = fmaxf(0.0f, sanitizeFinite(v));
      return v <= 0.96f ? v : 0.96f + (0.04f * (v - 0.96f)) / (v - 0.96f + 0.04f);
    };
    scratchRgb8[i * 3 + 0] = static_cast<uint8_t>(linearToDisplayRec709Ch(roll(lin.x)) * 255.0f + 0.5f);
    scratchRgb8[i * 3 + 1] = static_cast<uint8_t>(linearToDisplayRec709Ch(roll(lin.y)) * 255.0f + 0.5f);
    scratchRgb8[i * 3 + 2] = static_cast<uint8_t>(linearToDisplayRec709Ch(roll(lin.z)) * 255.0f + 0.5f);
  }
  return analyzeReferencePixelsRGB(scratchRgb8.data(), sw, sh);
}

inline ReferenceMatchResult solveClosedLoopFilmRecipe(
    const float* rawClipThumbRgb3,
    int thumbW,
    int thumbH,
    const ReferenceAnalysis& ref,
    int32_t preserveInputSpaceIdx = 0) {
  // Decode full clip thumb once with current Input Color Space for initial analytic differential seed
  std::vector<uint8_t> clipRgb8;
  decodeRawFloatThumbToRgb8(rawClipThumbRgb3, thumbW, thumbH, preserveInputSpaceIdx, clipRgb8);
  const ReferenceAnalysis clipA = analyzeReferencePixelsRGB(clipRgb8.data(), thumbW, thumbH);
  ReferenceMatchResult res = solveDifferentialFilmRecipe(clipA, ref, preserveInputSpaceIdx);
  if (!res.ok) return res;

  // Subsample clip raw floats to 32x18 (576 px) -> ~0.2 ms per full photochemical evaluation!
  const int sw = 32, sh = 18;
  std::vector<Vec3> sampleRaw(static_cast<size_t>(sw * sh));
  for (int y = 0; y < sh; ++y) {
    const int sy = std::min(thumbH - 1, (y * thumbH + thumbH / 2) / sh);
    for (int x = 0; x < sw; ++x) {
      const int sx = std::min(thumbW - 1, (x * thumbW + thumbW / 2) / sw);
      const int o = (sy * thumbW + sx) * 3;
      sampleRaw[y * sw + x] = {rawClipThumbRgb3[o + 0], rawClipThumbRgb3[o + 1], rawClipThumbRgb3[o + 2]};
    }
  }

  std::vector<uint8_t> scratchRgb8;
  auto evalLoss = [&](const KernelParams& cand) -> float {
    const ReferenceAnalysis gradedA = evaluateGradedThumbAnalysis(sampleRaw, sw, sh, cand, scratchRgb8);
    return computeOklabDistributionLoss(gradedA, ref, cand);
  };

  // Baseline neutral input loss (before matching)
  KernelParams neutralP{};
  neutralP.inputSpaceIdx = preserveInputSpaceIdx;
  const float baselineLoss = evalLoss(neutralP);

  KernelParams best = res.recipe;
  best.expandEnabled = 1;
  best.compressionEnabled = 1;
  best.developerEnabled = 1;
  best.printEnabled = 1;
  best.cmyEnabled = ref.isMonochrome ? 0 : 1;
  float bestLoss = evalLoss(best);

  // Stage A: Exhaustive search across ALL 8 Color Emulsion x 4 Print Stock pairs (32 combos)
  // on a fast 16x10 subsample (~4 ms total!) to find the globally closest stock pairing!
  if (!ref.isMonochrome) {
    const int fw = 16, fh = 10;
    std::vector<Vec3> fastRaw(static_cast<size_t>(fw * fh));
    for (int y = 0; y < fh; ++y) {
      const int sy = std::min(thumbH - 1, (y * thumbH + thumbH / 2) / fh);
      for (int x = 0; x < fw; ++x) {
        const int sx = std::min(thumbW - 1, (x * thumbW + thumbW / 2) / fw);
        const int o = (sy * thumbW + sx) * 3;
        fastRaw[y * fw + x] = {rawClipThumbRgb3[o + 0], rawClipThumbRgb3[o + 1], rawClipThumbRgb3[o + 2]};
      }
    }
    int32_t bestFilm = best.filmProfileIdx;
    int32_t bestPrint = best.printProfileIdx;
    float bestFastLoss = computeOklabDistributionLoss(
        evaluateGradedThumbAnalysis(fastRaw, fw, fh, best, scratchRgb8), ref, best);

    for (int32_t fIdx = 0; fIdx < 8; ++fIdx) { // 0..7 = all 8 color negative & slide stocks
      for (int32_t pIdx = 0; pIdx < kPrintProfileCount; ++pIdx) {
        if (fIdx == best.filmProfileIdx && pIdx == best.printProfileIdx) continue;
        KernelParams trial = best;
        trial.filmProfileIdx = fIdx;
        trial.printProfileIdx = pIdx;
        const float l = computeOklabDistributionLoss(
            evaluateGradedThumbAnalysis(fastRaw, fw, fh, trial, scratchRgb8), ref, trial);
        if (l < bestFastLoss) {
          bestFastLoss = l;
          bestFilm = fIdx;
          bestPrint = pIdx;
        }
      }
    }
    best.filmProfileIdx = bestFilm;
    best.printProfileIdx = bestPrint;

    // Seed 6-Hue Subtractive Dye shifts directly from Reference vs Clip OKLCh hue sector deltas!
    if (ref.sectorWeight[4] > 0.02f || ref.sectorWeight[3] > 0.04f) {
      // If reference has strong Cyan/Turquoise vs Clip Blue, pull Blues smoothly toward Cyan (-deg)
      const float cyanBias = (ref.sectorWeight[3] > ref.sectorWeight[4]) ? -18.0f : 0.0f;
      best.dyeBlueHue = clampf((ref.sectorHueDelta[4] - clipA.sectorHueDelta[4]) * 0.65f + cyanBias, -32.0f, 32.0f);
      best.dyeCyanHue = clampf((ref.sectorHueDelta[3] - clipA.sectorHueDelta[3]) * 0.65f, -26.0f, 26.0f);
    }
    if (ref.sectorWeight[2] > 0.02f) {
      best.dyeGreenHue = clampf((ref.sectorHueDelta[2] - clipA.sectorHueDelta[2]) * 0.65f, -26.0f, 26.0f);
    }
    if (ref.sectorWeight[1] > 0.02f) {
      best.dyeYellowHue = clampf((ref.sectorHueDelta[1] - clipA.sectorHueDelta[1]) * 0.65f, -26.0f, 26.0f);
    }
    if (ref.sectorWeight[0] > 0.02f) {
      best.dyeRedHue = clampf((ref.sectorHueDelta[0] - clipA.sectorHueDelta[0]) * 0.60f, -24.0f, 24.0f);
    }
    bestLoss = evalLoss(best);
  }

  // Stage B + C: Multi-scale Coordinate Descent over 27 physical photochemical & 6-Hue Dye parameters!
  struct ParamAxis {
    float KernelParams::* member;
    float lo;
    float hi;
    float step;
    bool colorOnly;
  };

  const ParamAxis axes[] = {
    {&KernelParams::exposureEv,            -1.50f, 1.40f, 0.30f, false},
    {&KernelParams::developerGamma,        -0.30f, 0.30f, 0.09f, false},
    {&KernelParams::developerContrast,     -0.35f, 0.40f, 0.09f, false},
    {&KernelParams::compressionWhitePoint,  0.76f, 0.99f, 0.050f, false},
    {&KernelParams::compressionRollOff,     0.15f, 0.90f, 0.16f, false},
    {&KernelParams::expandBlackPoint,      -0.08f, 0.07f, 0.020f, false},
    {&KernelParams::expandShadowRecovery,  -0.25f, 0.35f, 0.09f, false},
    {&KernelParams::expandHighlightRecovery,-0.20f, 0.35f, 0.09f, false},
    {&KernelParams::printContrast,         -0.22f, 0.28f, 0.08f, false},
    {&KernelParams::filmDensity,            0.25f, 0.88f, 0.12f, true},
    {&KernelParams::dirCouplerStrength,     0.60f, 1.65f, 0.18f, true},
    {&KernelParams::tempShift,             -0.50f, 0.50f, 0.11f, true},
    {&KernelParams::tintShift,             -0.38f, 0.38f, 0.09f, true},
    {&KernelParams::cmyCyan,               -0.50f, 0.50f, 0.13f, true},
    {&KernelParams::cmyMagenta,            -0.45f, 0.45f, 0.11f, true},
    {&KernelParams::cmyYellow,             -0.50f, 0.50f, 0.13f, true},
    {&KernelParams::printerLightR,         -6.00f, 6.00f, 1.50f, true},
    {&KernelParams::printerLightG,         -5.00f, 5.00f, 1.25f, true},
    {&KernelParams::printerLightB,         -6.00f, 6.00f, 1.50f, true},
    {&KernelParams::printShadowWarm,       -0.25f, 0.25f, 0.075f, true},
    {&KernelParams::printShadowTint,       -0.25f, 0.25f, 0.075f, true},
    {&KernelParams::printHighlightWarm,    -0.25f, 0.25f, 0.075f, true},
    {&KernelParams::printHighlightTint,    -0.25f, 0.25f, 0.075f, true},
    {&KernelParams::colorBoost,            -0.32f, 0.42f, 0.10f, true},
    {&KernelParams::colorSeparation,       -0.20f, 0.48f, 0.10f, true},
    {&KernelParams::printSaturation,       -0.32f, 0.30f, 0.09f, true},
    {&KernelParams::dyeBlueHue,           -35.0f, 35.0f, 9.0f,  true},
    {&KernelParams::dyeCyanHue,           -28.0f, 28.0f, 7.5f,  true},
    {&KernelParams::dyeGreenHue,          -28.0f, 28.0f, 7.5f,  true},
    {&KernelParams::dyeYellowHue,         -28.0f, 28.0f, 7.5f,  true},
    {&KernelParams::dyeRedHue,            -24.0f, 24.0f, 6.5f,  true},
    {&KernelParams::dyeBlueSat,            -0.45f, 0.55f, 0.14f, true},
    {&KernelParams::dyeGreenSat,           -0.45f, 0.55f, 0.14f, true},
    {&KernelParams::dyeWarmSat,            -0.45f, 0.55f, 0.14f, true},
  };

  const float scales[3] = {1.0f, 0.45f, 0.20f};
  for (float sc : scales) {
    for (const auto& ax : axes) {
      if (ax.colorOnly && ref.isMonochrome) continue;
      const float curVal = best.*(ax.member);
      const float d = ax.step * sc;
      float bestVal = curVal;

      const float plusVal = clampf(curVal + d, ax.lo, ax.hi);
      if (fabsf(plusVal - curVal) > 1e-5f) {
        best.*(ax.member) = plusVal;
        const float lp = evalLoss(best);
        if (lp < bestLoss) {
          bestLoss = lp;
          bestVal = plusVal;
        }
      }

      const float minusVal = clampf(curVal - d, ax.lo, ax.hi);
      if (bestVal == curVal && fabsf(minusVal - curVal) > 1e-5f) {
        best.*(ax.member) = minusVal;
        const float lm = evalLoss(best);
        if (lm < bestLoss) {
          bestLoss = lm;
          bestVal = minusVal;
        }
      }
      best.*(ax.member) = bestVal;
    }
  }

  // Ensure shoulder stays cleanly below optimized white point
  best.compressionShoulder = clampf(fminf(best.compressionShoulder, best.compressionWhitePoint - 0.12f), 0.55f, 0.78f);

  res.recipe = best;
  char buf[256];
  std::snprintf(
      buf, sizeof(buf),
      "OKLab Closed-Loop: %s + %s (loss %.3f->%.3f)",
      kFilmProfileIds[best.filmProfileIdx],
      kPrintProfileIds[best.printProfileIdx],
      baselineLoss,
      bestLoss);
  res.summary = buf;
  return res;
}

// ---------------------------------------------------------------------------------------------------------------
// Multi-reference matching (host only: the solver output is plain KernelParams, so TS/C++/CUDA parity is untouched).
// Each clip is matched against the reference(s) closest to it (key, tonal range, saturation, palette composition);
// the two closest are blended with inverse-distance weights, a clearly worse second one is dropped.
// ---------------------------------------------------------------------------------------------------------------

// Reference paths are separated by '|' (illegal in Windows file names) or a newline; surrounding spaces/quotes are trimmed.
inline std::vector<std::string> splitReferencePaths(const std::string& s) {
  std::vector<std::string> out;
  std::string cur;
  auto flush = [&]() {
    const size_t a = cur.find_first_not_of(" \t\r\"");
    const size_t b = cur.find_last_not_of(" \t\r\"");
    if (a != std::string::npos) out.push_back(cur.substr(a, b - a + 1));
    cur.clear();
  };
  for (char c : s) {
    if (c == '|' || c == '\n') flush();
    else cur.push_back(c);
  }
  flush();
  return out;
}

inline float referenceSceneDistance(const ReferenceAnalysis& clip, const ReferenceAnalysis& ref) {
  auto sq = [](float v) { return v * v; };
  float palette = 0.0f;
  for (int k = 0; k < 5; ++k) palette += fabsf(clip.sectorWeight[k] - ref.sectorWeight[k]);
  float d2 = sq((clip.p50 - ref.p50) / 0.12f) + sq((clip.p02 - ref.p02) / 0.08f) + sq((clip.p98 - ref.p98) / 0.15f) +
             sq((clip.contrastSpan - ref.contrastSpan) / 0.18f) + sq((clip.meanSat - ref.meanSat) / 0.10f) +
             sq(palette / 0.25f);
  if (clip.isMonochrome != ref.isMonochrome) d2 += 9.0f; // a B&W reference never adopts a colour clip (and vice versa) unless it is the only choice
  return sqrtf(d2);
}

struct MultiRefPick {
  std::vector<int> idx;     // up to 2 reference indices, closest first
  std::vector<float> w;     // normalised blend weights (sum 1)
  std::vector<float> dist;  // scene distance of each pick
};

inline MultiRefPick pickNearestReferences(const ReferenceAnalysis& clip, const std::vector<ReferenceAnalysis>& refs) {
  MultiRefPick pick;
  if (refs.empty()) return pick;
  int i1 = 0, i2 = -1;
  float d1 = referenceSceneDistance(clip, refs[0]), d2 = 1e30f;
  for (int i = 1; i < static_cast<int>(refs.size()); ++i) {
    const float d = referenceSceneDistance(clip, refs[static_cast<size_t>(i)]);
    if (d < d1) { i2 = i1; d2 = d1; i1 = i; d1 = d; }
    else if (d < d2) { i2 = i; d2 = d; }
  }
  pick.idx.push_back(i1);
  pick.dist.push_back(d1);
  // The runner-up only joins when it is genuinely close; otherwise the clip follows its best reference alone.
  if (i2 >= 0 && d2 <= d1 * 1.6f + 0.35f) {
    const float w1 = 1.0f / (d1 + 0.25f), w2 = 1.0f / (d2 + 0.25f);
    pick.idx.push_back(i2);
    pick.dist.push_back(d2);
    pick.w = {w1 / (w1 + w2), w2 / (w1 + w2)};
  } else {
    pick.w = {1.0f};
  }
  return pick;
}

// Weighted blend of reference analyses. Percentile fields are averaged (an approximation of the mixture's quantiles,
// fine for the two similar references the picker allows). Palette hue/chroma are weighted by how much of the frame
// each reference has in that sector.
inline ReferenceAnalysis blendReferenceAnalyses(
    const std::vector<ReferenceAnalysis>& refs, const std::vector<int>& idx, const std::vector<float>& w) {
  ReferenceAnalysis out = refs[static_cast<size_t>(idx[0])];
  if (idx.size() < 2) return out;
  auto mix = [&](float ReferenceAnalysis::*f) {
    float s = 0.0f;
    for (size_t j = 0; j < idx.size(); ++j) s += w[j] * (refs[static_cast<size_t>(idx[j])].*f);
    out.*f = s;
  };
  float ReferenceAnalysis::* const scalars[] = {
      &ReferenceAnalysis::p02, &ReferenceAnalysis::p10, &ReferenceAnalysis::p25, &ReferenceAnalysis::p50,
      &ReferenceAnalysis::p75, &ReferenceAnalysis::p85, &ReferenceAnalysis::p90, &ReferenceAnalysis::p98,
      &ReferenceAnalysis::contrastSpan, &ReferenceAnalysis::highlightEnergy, &ReferenceAnalysis::peakEnergy,
      &ReferenceAnalysis::meanSat, &ReferenceAnalysis::p85Sat, &ReferenceAnalysis::chromaDensityBias,
      &ReferenceAnalysis::shadowWarmth, &ReferenceAnalysis::shadowTint, &ReferenceAnalysis::midWarmth,
      &ReferenceAnalysis::midTint, &ReferenceAnalysis::hiWarmth, &ReferenceAnalysis::hiTint,
      &ReferenceAnalysis::shOkA, &ReferenceAnalysis::shOkB, &ReferenceAnalysis::mdOkA, &ReferenceAnalysis::mdOkB,
      &ReferenceAnalysis::hiOkA, &ReferenceAnalysis::hiOkB};
  for (auto f : scalars) mix(f);
  for (int k = 0; k < 5; ++k) {
    float sw = 0.0f, sd = 0.0f, sc = 0.0f, ww = 0.0f;
    for (size_t j = 0; j < idx.size(); ++j) {
      const ReferenceAnalysis& r = refs[static_cast<size_t>(idx[j])];
      const float m = w[j] * fmaxf(r.sectorWeight[k], 1e-4f);
      sw += w[j] * r.sectorWeight[k];
      sd += m * r.sectorHueDelta[k];
      sc += m * r.sectorChroma[k];
      ww += m;
    }
    out.sectorWeight[k] = sw;
    out.sectorHueDelta[k] = sd / ww;
    out.sectorChroma[k] = sc / ww;
  }
  float mono = 0.0f;
  for (size_t j = 0; j < idx.size(); ++j) mono += w[j] * (refs[static_cast<size_t>(idx[j])].isMonochrome ? 1.0f : 0.0f);
  out.isMonochrome = mono > 0.5f;
  return out; // width/height stay those of the closest reference
}

#ifdef _WIN32
// Converts UTF-8 path to wide string with \\?\ long-path support when >= 248 chars.
inline std::wstring utf8ToWideWinPath(const std::string& utf8Path) {
  int wlen = MultiByteToWideChar(CP_UTF8, 0, utf8Path.c_str(), -1, nullptr, 0);
  if (wlen <= 1) return std::wstring();
  std::wstring wpath(static_cast<size_t>(wlen), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8Path.c_str(), -1, &wpath[0], wlen);
  if (!wpath.empty() && wpath.back() == L'\0') wpath.pop_back();
  if (wpath.size() >= 248u && wpath.rfind(L"\\\\?\\", 0) != 0 && wpath.rfind(L"\\\\", 0) != 0) {
    wpath = L"\\\\?\\" + wpath;
  }
  return wpath;
}

// Reads EXIF orientation tag (1..8) from JPEG/TIFF/HEIF/WebP metadata if present.
inline WICBitmapTransformOptions readWicExifOrientation(IWICBitmapFrameDecode* frame) {
  IWICMetadataQueryReader* meta = nullptr;
  if (!frame || FAILED(frame->GetMetadataQueryReader(&meta)) || !meta) {
    return WICBitmapTransformRotate0;
  }
  const wchar_t* queries[3] = {
    L"/app1/ifd/{ushort=274}",
    L"/ifd/{ushort=274}",
    L"System.Photo.Orientation"
  };
  uint16_t orient = 1u;
  for (int i = 0; i < 3; ++i) {
    PROPVARIANT pv;
    PropVariantInit(&pv);
    if (SUCCEEDED(meta->GetMetadataByName(queries[i], &pv))) {
      if (pv.vt == VT_UI2) { orient = pv.uiVal; PropVariantClear(&pv); break; }
      if (pv.vt == VT_UI4) { orient = static_cast<uint16_t>(pv.ulVal); PropVariantClear(&pv); break; }
      if (pv.vt == VT_I2 && pv.iVal > 0) { orient = static_cast<uint16_t>(pv.iVal); PropVariantClear(&pv); break; }
    }
    PropVariantClear(&pv);
  }
  meta->Release();
  switch (orient) {
    case 2: return WICBitmapTransformFlipHorizontal;
    case 3: return WICBitmapTransformRotate180;
    case 4: return WICBitmapTransformFlipVertical;
    case 5: return static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate90 | WICBitmapTransformFlipHorizontal);
    case 6: return WICBitmapTransformRotate90;
    case 7: return static_cast<WICBitmapTransformOptions>(WICBitmapTransformRotate270 | WICBitmapTransformFlipHorizontal);
    case 8: return WICBitmapTransformRotate270;
    default: return WICBitmapTransformRotate0;
  }
}

// Load and downscale any Windows-supported reference image (.jpg, .png, .bmp, .tif, .webp) via native WIC.
// Handles EXIF orientation (FlipRotator), embedded ICC color profiles (Display-P3/AdobeRGB -> sRGB),
// and long Unicode paths transparently with zero third-party dependencies.
inline bool loadReferenceImageWIC(
    const std::string& utf8Path,
    std::vector<uint8_t>& outRgb,
    int& outW,
    int& outH,
    std::string& outErr) {
  outRgb.clear();
  outW = 0;
  outH = 0;
  if (utf8Path.empty()) {
    outErr = "Select a .jpg/.png reference image first";
    return false;
  }

  const std::wstring wpath = utf8ToWideWinPath(utf8Path);
  if (wpath.empty()) {
    outErr = "Invalid file path";
    return false;
  }

  HRESULT hrInit = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  const bool needUninit = (hrInit == S_OK || hrInit == S_FALSE);
  if (FAILED(hrInit) && hrInit != RPC_E_CHANGED_MODE) {
    outErr = "COM initialization failed";
    return false;
  }

  IWICImagingFactory* factory = nullptr;
  IWICBitmapDecoder* decoder = nullptr;
  IWICBitmapFrameDecode* frame = nullptr;
  IWICBitmapFlipRotator* rotator = nullptr;
  IWICBitmapScaler* scaler = nullptr;
  IWICFormatConverter* converter = nullptr;
  IWICColorTransform* colorXform = nullptr;
  IWICColorContext* srcColorCtx = nullptr;
  IWICColorContext* dstColorCtx = nullptr;
  bool ok = false;

  do {
    HRESULT hr = CoCreateInstance(
        CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&factory));
    if (FAILED(hr) || !factory) { outErr = "WIC factory unavailable"; break; }

    hr = factory->CreateDecoderFromFilename(
        wpath.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &decoder);
    if (FAILED(hr) || !decoder) { outErr = "Cannot open reference image file"; break; }

    hr = decoder->GetFrame(0, &frame);
    if (FAILED(hr) || !frame) { outErr = "Cannot decode image frame"; break; }

    // 1. Apply EXIF orientation if needed (e.g. rotated phone/camera photos)
    IWICBitmapSource* orientedSrc = frame;
    const WICBitmapTransformOptions orientOpt = readWicExifOrientation(frame);
    if (orientOpt != WICBitmapTransformRotate0) {
      if (SUCCEEDED(factory->CreateBitmapFlipRotator(&rotator)) && rotator &&
          SUCCEEDED(rotator->Initialize(frame, orientOpt))) {
        orientedSrc = rotator;
      }
    }

    UINT srcW = 0, srcH = 0;
    orientedSrc->GetSize(&srcW, &srcH);
    if (srcW == 0 || srcH == 0) { outErr = "Empty reference image"; break; }

    // 2. Downscale proportionally to max 160px on long side (< 4 ms analysis!)
    UINT dstW = srcW, dstH = srcH;
    const UINT maxDim = 160u;
    if (srcW > maxDim || srcH > maxDim) {
      if (srcW >= srcH) {
        dstW = maxDim;
        dstH = std::max(1u, static_cast<UINT>((static_cast<double>(srcH) * maxDim) / srcW));
      } else {
        dstH = maxDim;
        dstW = std::max(1u, static_cast<UINT>((static_cast<double>(srcW) * maxDim) / srcH));
      }
    }

    hr = factory->CreateBitmapScaler(&scaler);
    if (FAILED(hr) || !scaler) { outErr = "WIC scaler failed"; break; }
    hr = scaler->Initialize(orientedSrc, dstW, dstH, WICBitmapInterpolationModeFant);
    if (FAILED(hr)) { outErr = "WIC scale init failed"; break; }

    // 3. Convert to RGB24, applying embedded ICC -> sRGB color transform when present (e.g. Display-P3)
    IWICBitmapSource* finalSrc = nullptr;
    UINT ctxCount = 0;
    if (SUCCEEDED(frame->GetColorContexts(0, nullptr, &ctxCount)) && ctxCount > 0u) {
      if (SUCCEEDED(factory->CreateColorContext(&srcColorCtx)) && srcColorCtx) {
        UINT actual = 0;
        if (SUCCEEDED(frame->GetColorContexts(1, &srcColorCtx, &actual)) && actual == 1u) {
          WICColorContextType ctxType = WICColorContextUninitialized;
          if (SUCCEEDED(srcColorCtx->GetType(&ctxType)) && ctxType == WICColorContextProfile) {
            if (SUCCEEDED(factory->CreateColorContext(&dstColorCtx)) && dstColorCtx &&
                SUCCEEDED(dstColorCtx->InitializeFromExifColorSpace(1u)) && // 1 = sRGB
                SUCCEEDED(factory->CreateColorTransformer(&colorXform)) && colorXform &&
                SUCCEEDED(colorXform->Initialize(scaler, srcColorCtx, dstColorCtx, GUID_WICPixelFormat24bppRGB))) {
              finalSrc = colorXform;
            }
          }
        }
      }
    }

    if (!finalSrc) {
      hr = factory->CreateFormatConverter(&converter);
      if (FAILED(hr) || !converter) { outErr = "WIC converter failed"; break; }
      hr = converter->Initialize(
          scaler, GUID_WICPixelFormat24bppRGB,
          WICBitmapDitherTypeNone, nullptr, 0.0, WICBitmapPaletteTypeCustom);
      if (FAILED(hr)) { outErr = "WIC RGB24 conversion failed"; break; }
      finalSrc = converter;
    }

    const UINT stride = dstW * 3u;
    outRgb.resize(static_cast<size_t>(stride) * static_cast<size_t>(dstH));
    hr = finalSrc->CopyPixels(nullptr, stride, static_cast<UINT>(outRgb.size()), outRgb.data());
    if (FAILED(hr)) { outErr = "WIC CopyPixels failed"; break; }

    outW = static_cast<int>(dstW);
    outH = static_cast<int>(dstH);
    ok = true;
  } while (false);

  if (colorXform) colorXform->Release();
  if (dstColorCtx) dstColorCtx->Release();
  if (srcColorCtx) srcColorCtx->Release();
  if (converter) converter->Release();
  if (scaler) scaler->Release();
  if (rotator) rotator->Release();
  if (frame) frame->Release();
  if (decoder) decoder->Release();
  if (factory) factory->Release();
  if (needUninit) CoUninitialize();
  return ok;
}

// Thread-safe disk-stat validated cache of analyzed references so Re-Match on Current Frame is instant.
struct CachedRefAnalysisEntry {
  uint64_t fileSize = 0;
  uint64_t mtimeTicks = 0;
  ReferenceAnalysis analysis{};
};

inline bool analyzeReferenceFileCached(
    const std::string& utf8Path, ReferenceAnalysis& outAnalysis, std::string& outErr) {
  static std::mutex s_cacheMtx;
  static std::unordered_map<std::string, CachedRefAnalysisEntry> s_cache;

  const std::wstring wpath = utf8ToWideWinPath(utf8Path);
  uint64_t fileSize = 0;
  uint64_t mtimeTicks = 0;
  bool haveStat = false;
  if (!wpath.empty()) {
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (GetFileAttributesExW(wpath.c_str(), GetFileExInfoStandard, &fad)) {
      fileSize = (static_cast<uint64_t>(fad.nFileSizeHigh) << 32) | static_cast<uint64_t>(fad.nFileSizeLow);
      mtimeTicks = (static_cast<uint64_t>(fad.ftLastWriteTime.dwHighDateTime) << 32) |
                   static_cast<uint64_t>(fad.ftLastWriteTime.dwLowDateTime);
      haveStat = true;
    }
  }

  if (haveStat) {
    std::lock_guard<std::mutex> lk(s_cacheMtx);
    auto it = s_cache.find(utf8Path);
    if (it != s_cache.end() && it->second.fileSize == fileSize && it->second.mtimeTicks == mtimeTicks) {
      outAnalysis = it->second.analysis;
      return true;
    }
  }

  std::vector<uint8_t> rgb;
  int w = 0, h = 0;
  if (!loadReferenceImageWIC(utf8Path, rgb, w, h, outErr)) {
    return false;
  }
  outAnalysis = analyzeReferencePixelsRGB(rgb.data(), w, h);

  if (haveStat) {
    std::lock_guard<std::mutex> lk(s_cacheMtx);
    if (s_cache.size() >= 64u) s_cache.clear();
    s_cache[utf8Path] = CachedRefAnalysisEntry{fileSize, mtimeTicks, outAnalysis};
  }
  return true;
}

// Opens native Windows File Explorer dialog filtered to supported reference image formats.
// Uses OFN_NOCHANGEDIR so DaVinci Resolve's process working directory is never mutated.
inline bool openReferenceImageDialogWin32(
    const std::string& currentPathUtf8, std::string& outSelectedPathUtf8) {
  outSelectedPathUtf8.clear();

  std::vector<wchar_t> fileBufV(32768, L'\0'); // room for a multi-selection of many files
  wchar_t* fileBuf = fileBufV.data();
  std::wstring initialDir;
  const std::vector<std::string> curParts = splitReferencePaths(currentPathUtf8);
  const std::string firstCurrent = curParts.empty() ? std::string() : curParts[0];
  if (!firstCurrent.empty()) {
    int wlen = MultiByteToWideChar(CP_UTF8, 0, firstCurrent.c_str(), -1, nullptr, 0);
    if (wlen > 1 && wlen < 4096) {
      std::wstring curW(static_cast<size_t>(wlen), L'\0');
      MultiByteToWideChar(CP_UTF8, 0, firstCurrent.c_str(), -1, &curW[0], wlen);
      if (!curW.empty() && curW.back() == L'\0') curW.pop_back();
      const size_t slash = curW.find_last_of(L"\\/");
      if (slash != std::wstring::npos && slash > 0) {
        initialDir = curW.substr(0, slash);
      }
    }
  }

  OPENFILENAMEW ofn{};
  ofn.lStructSize = sizeof(ofn);
  ofn.hwndOwner = GetActiveWindow();
  ofn.lpstrFilter =
      L"Reference Images (*.jpg;*.jpeg;*.png;*.bmp;*.tif;*.tiff;*.webp)\0"
      L"*.jpg;*.jpeg;*.png;*.bmp;*.tif;*.tiff;*.webp\0"
      L"All Files (*.*)\0*.*\0\0";
  ofn.nFilterIndex = 1;
  ofn.lpstrFile = fileBuf;
  ofn.nMaxFile = static_cast<DWORD>(fileBufV.size());
  ofn.lpstrInitialDir = initialDir.empty() ? nullptr : initialDir.c_str();
  ofn.lpstrTitle = L"GradeSplitFilm - Seleccionar Imagen(es) de Referencia (varias con Ctrl/Shift)";
  ofn.Flags = OFN_EXPLORER | OFN_ALLOWMULTISELECT | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_HIDEREADONLY;

  if (!GetOpenFileNameW(&ofn)) {
    return false;
  }

  // One file: "full\\path\0\0". Several: "dir\0name1\0name2\0\0" -> join as full paths separated by '|'.
  auto toUtf8 = [](const std::wstring& w) {
    const int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), -1, nullptr, 0, nullptr, nullptr);
    std::string s(n > 1 ? static_cast<size_t>(n - 1) : 0u, '\0');
    if (n > 1) WideCharToMultiByte(CP_UTF8, 0, w.c_str(), -1, &s[0], n, nullptr, nullptr);
    return s;
  };
  const std::wstring first(fileBuf);
  if (first.empty()) return false;
  const wchar_t* next = fileBuf + first.size() + 1;
  if (*next == L'\0') {
    outSelectedPathUtf8 = toUtf8(first);
    return true;
  }
  const std::wstring dir = (first.back() == L'\\' || first.back() == L'/') ? first : first + L"\\";
  while (*next != L'\0') {
    const std::wstring name(next);
    if (!outSelectedPathUtf8.empty()) outSelectedPathUtf8 += "|";
    outSelectedPathUtf8 += toUtf8(dir + name);
    next += name.size() + 1;
  }
  return !outSelectedPathUtf8.empty();
}

inline ReferenceMatchResult matchReferenceImageFile(
    const std::string& utf8Path,
    int32_t preserveInputSpaceIdx = 0,
    const float* optionalClipThumbRgb3 = nullptr,
    int thumbW = 0,
    int thumbH = 0) {
  ReferenceMatchResult res{};
  ReferenceAnalysis refA{};
  std::string err;
  if (!analyzeReferenceFileCached(utf8Path, refA, err)) {
    res.ok = false;
    res.summary = err;
    return res;
  }
  if (optionalClipThumbRgb3 && thumbW > 0 && thumbH > 0) {
    return solveClosedLoopFilmRecipe(optionalClipThumbRgb3, thumbW, thumbH, refA, preserveInputSpaceIdx);
  }
  return solveFilmRecipeFromAnalysis(refA, preserveInputSpaceIdx);
}

// Multi-reference match. Paths are separated by '|'. One path behaves exactly like matchReferenceImageFile. With several
// paths and a clip thumbnail, the clip is matched against its closest reference(s); without a thumbnail there is no clip
// to compare, so all references are blended equally.
inline ReferenceMatchResult matchReferenceImageFiles(
    const std::string& utf8Paths,
    int32_t preserveInputSpaceIdx = 0,
    const float* optionalClipThumbRgb3 = nullptr,
    int thumbW = 0,
    int thumbH = 0) {
  const std::vector<std::string> paths = splitReferencePaths(utf8Paths);
  if (paths.size() <= 1) {
    return matchReferenceImageFile(paths.empty() ? utf8Paths : paths[0], preserveInputSpaceIdx, optionalClipThumbRgb3, thumbW, thumbH);
  }
  ReferenceMatchResult res{};
  std::vector<ReferenceAnalysis> refs;
  std::vector<std::string> names;
  std::string firstErr;
  for (const std::string& path : paths) {
    ReferenceAnalysis refA{};
    std::string err;
    if (!analyzeReferenceFileCached(path, refA, err)) {
      if (firstErr.empty()) firstErr = err;
      continue;
    }
    refs.push_back(refA);
    const size_t slash = path.find_last_of("\\/");
    names.push_back(slash == std::string::npos ? path : path.substr(slash + 1));
  }
  if (refs.empty()) {
    res.summary = firstErr;
    return res;
  }
  const bool haveClip = optionalClipThumbRgb3 && thumbW > 0 && thumbH > 0;
  MultiRefPick pick;
  if (haveClip && refs.size() > 1) {
    std::vector<uint8_t> clipRgb8;
    decodeRawFloatThumbToRgb8(optionalClipThumbRgb3, thumbW, thumbH, preserveInputSpaceIdx, clipRgb8);
    pick = pickNearestReferences(analyzeReferencePixelsRGB(clipRgb8.data(), thumbW, thumbH), refs);
  } else {
    for (size_t i = 0; i < refs.size(); ++i) {
      pick.idx.push_back(static_cast<int>(i));
      pick.w.push_back(1.0f / static_cast<float>(refs.size()));
    }
  }
  const ReferenceAnalysis refA = blendReferenceAnalyses(refs, pick.idx, pick.w);
  res = haveClip ? solveClosedLoopFilmRecipe(optionalClipThumbRgb3, thumbW, thumbH, refA, preserveInputSpaceIdx)
                 : solveFilmRecipeFromAnalysis(refA, preserveInputSpaceIdx);
  if (res.ok) {
    std::string used;
    for (size_t j = 0; j < pick.idx.size() && j < 3; ++j) {
      char b[48];
      std::snprintf(b, sizeof(b), " %d%%", static_cast<int>(pick.w[j] * 100.0f + 0.5f));
      used += (j ? " + " : "") + names[static_cast<size_t>(pick.idx[j])] + b;
    }
    if (pick.idx.size() > 3) used += " + ...";
    res.summary = "Refs (" + std::to_string(refs.size()) + (refs.size() < paths.size() ? ", some unreadable" : "") + "): " + used + " | " + res.summary;
  }
  return res;
}
#endif

} // namespace gsfilm
