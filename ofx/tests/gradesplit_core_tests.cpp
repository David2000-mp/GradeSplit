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
#include <limits>
#include <string>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#endif

#include "ofxCore.h"
#include "gradesplit_params.h"
#include "gradesplit_profiles.h"
#include "gradesplit_cpu_pipeline.hpp"
#include "gradesplit_window.hpp"
#include "gradesplit_refmatch.hpp"

#ifdef GSF_ENABLE_CUDA
#include <cuda_runtime.h>
extern "C" bool RunGradeSplitCudaPipeline(
    void* p_Stream, int width, int height,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba, float* d_OutputRgba);
extern "C" bool RunGradeSplitCudaPipelineStrided(
    void* p_Stream, int width, int height,
    ptrdiff_t srcRowBytes, ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba, float* d_OutputRgba);
extern "C" bool CaptureGradeSplitCudaThumb80x45(
    void* p_Stream, int width, int height, ptrdiff_t srcRowBytes,
    const float* d_InputRgba, float* h_OutRgb3);
extern "C" size_t GetGradeSplitCudaPoolBytes();
extern "C" size_t GetGradeSplitCudaStreamSlotCount();
extern "C" void RetainGradeSplitCudaPool();
extern "C" void ReleaseGradeSplitCudaPoolRef();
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

  // Calibration audit: scene-linear 18% gray through every film stock (default density/DIR) and through
  // every film x print pair. Reports exposure shift (EV vs 0.18) and neutral cast (R/G, B/G in stops).
  {
    const float inDisp = std::pow(0.18f, 1.0f / 2.4f);
    const Vec3 gray = {inDisp, inDisp, inDisp};
    auto probe = [&](int film, int print, float dirStrength, float& ev, float& rg, float& bg) {
      KernelParams k{};
      k.filmEnabled = 1; k.filmProfileIdx = film; k.dirCouplerStrength = dirStrength; k.filmDensity = 0.5f;
      k.printEnabled = print >= 0 ? 1 : 0; k.printProfileIdx = print >= 0 ? print : 0; k.printDensity = 0.5f;
      const Vec3 o = evaluateFilmColorStageToLinear(gray, k);
      ev = std::log2(std::fmax(1e-6f, luma709(o)) / 0.18f);
      rg = std::log2(std::fmax(1e-6f, o.x) / std::fmax(1e-6f, o.y));
      bg = std::log2(std::fmax(1e-6f, o.z) / std::fmax(1e-6f, o.y));
    };
    float worstDirCast = 0.0f;
    float worstAbsEv = 0.0f;
    for (int f = 0; f < kFilmProfileCount; ++f) {
      float ev, rg, bg;
      probe(f, -1, 1.0f, ev, rg, bg);
      worstAbsEv = std::fmax(worstAbsEv, std::fabs(ev));
      std::printf("  AUDIT_FILM[%d] neg-only dEV=%+.3f castRG=%+.3f castBG=%+.3f", f, ev, rg, bg);
      for (int pr = 0; pr < kPrintProfileCount; ++pr) {
        probe(f, pr, 1.0f, ev, rg, bg);
        worstAbsEv = std::fmax(worstAbsEv, std::fabs(ev));
        std::printf(" | print%d dEV=%+.3f", pr, ev);
      }
      std::printf("\n");
      // DIR strength must never change the neutral cast (rows are normalized)
      float ev0, rg0, bg0;
      probe(f, -1, 0.0f, ev0, rg0, bg0);
      for (float ds : {0.5f, 1.0f, 2.0f}) {
        probe(f, -1, ds, ev, rg, bg);
        worstDirCast = std::fmax(worstDirCast, std::fmax(std::fabs(rg - rg0), std::fabs(bg - bg0)));
      }
    }
    std::printf("  AUDIT worst neutral-cast change from DIR strength 0->2: %.5f stops | worst |dEV| film x print: %.3f\n", worstDirCast, worstAbsEv);
    check(worstDirCast < 1e-4f, "DIR strength (0..2) never changes the neutral cast of any stock");
    check(worstAbsEv < 0.15f, "Scene 18% gray stays within +/-0.15 EV across all film stocks and film x print pairs");
  }

  // Highlight compression soft-knee must be C2 at the knee, monotonic, compressive and land exactly on the white point
  {
    int monoBad = 0, overBad = 0;
    float worstEnd = 0.0f, worstKneeSlope = 0.0f, worstKneeCurv = 0.0f;
    for (float sh : {0.55f, 0.65f, 0.72f, 0.85f}) {
      for (float wpOff : {0.05f, 0.15f, 0.27f, 1.0f}) {
        const float wp = std::fmin(1.0f, sh + wpOff);
        if (wp < sh + 0.05f) continue;
        for (float roll : {0.0f, 0.3f, 0.6f, 1.0f}) {
          float prev = sh;
          for (int s = 1; s <= 2000; ++s) {
            const float Y = sh + (1.0f - sh) * (s / 2000.0f);
            const float g = compressionSoftKneeC2(Y, sh, wp, roll);
            if (!(g >= prev - 1e-7f)) ++monoBad;
            if (g > Y + 1e-5f) ++overBad;
            prev = g;
          }
          if (wp < 0.9999f) worstEnd = std::fmax(worstEnd, std::fabs(compressionSoftKneeC2(1.0f, sh, wp, roll) - wp));
          const float h = 2e-3f;
          const float g0 = compressionSoftKneeC2(sh, sh, wp, roll);
          const float g1 = compressionSoftKneeC2(sh + h, sh, wp, roll);
          const float g2 = compressionSoftKneeC2(sh + 2 * h, sh, wp, roll);
          worstKneeSlope = std::fmax(worstKneeSlope, std::fabs((g1 - g0) / h - 1.0f));
          worstKneeCurv = std::fmax(worstKneeCurv, std::fabs((g2 - 2 * g1 + g0) / (h * h)));
        }
      }
    }
    std::printf("  SOFTKNEE monoBad=%d overBad=%d endErr=%.2e kneeSlopeErr=%.2e kneeCurvature=%.3f\n",
                monoBad, overBad, worstEnd, worstKneeSlope, worstKneeCurv);
    check(monoBad == 0 && overBad == 0, "Compression soft-knee is monotonic and never expands highlights");
    check(worstEnd < 1e-4f, "Compression soft-knee lands exactly on the white point at Y=1");
    // g''(0+) = 0 analytically (g = u - u^(p+1)/(p m^p), p >= 2); finite differences at h=2e-3 only prove it is bounded (no kink impulse)
    check(worstKneeSlope < 5e-3f && worstKneeCurv < 10.0f, "Compression soft-knee: slope 1 at the knee (no kink) with bounded curvature");
  }

  // Skin mask calibration (#5) and dye sector continuity (#6)
  {
    struct Sw { const char* name; float r, g, b; };
    auto maskOf = [](const Sw& s) {
      const Vec3 lab = displayRgbToOklab({s.r / 255.0f, s.g / 255.0f, s.b / 255.0f});
      const float C = std::sqrt(lab.y * lab.y + lab.z * lab.z);
      const float h = std::atan2(lab.z, lab.y) * 57.2957795f;
      return skinMaskOklch(lab.x, C, h);
    };
    // Fitzpatrick I-VI, Macbeth skins, and the same tones under a tungsten / mixed-light cast (display-linear gains)
    auto cast = [](float v, float k) { return 255.0f * std::pow(std::fmin(1.0f, std::pow(v / 255.0f, 2.4f) * k), 1.0f / 2.4f); };
    const float tone[5][3] = {{241, 194, 164}, {224, 172, 125}, {198, 134, 86}, {141, 85, 52}, {90, 56, 37}};
    float minSkin = 1.0f;
    const char* minName = "";
    const Sw skins[] = {{"skin I", 255, 224, 196}, {"skin II", 241, 194, 164}, {"skin III", 224, 172, 125},
                        {"skin IV", 198, 134, 86}, {"skin V", 141, 85, 52}, {"skin VI", 90, 56, 37},
                        {"Macbeth dark", 115, 82, 68}, {"Macbeth light", 194, 150, 130}};
    for (const Sw& s : skins) {
      const float m = maskOf(s);
      if (m < minSkin) { minSkin = m; minName = s.name; }
    }
    for (int i = 0; i < 5; ++i) {
      const Sw tung = {"tungsten", cast(tone[i][0], 1.35f), cast(tone[i][1], 1.0f), cast(tone[i][2], 0.55f)};
      const Sw mixd = {"mixed", cast(tone[i][0], 1.1f), cast(tone[i][1], 1.12f), cast(tone[i][2], 0.85f)};
      for (const Sw& s : {tung, mixd}) {
        const float m = maskOf(s);
        if (m < minSkin) { minSkin = m; minName = s.name; }
      }
    }
    const Sw firebrick = {"firebrick", 178, 34, 34}, brick = {"brick", 150, 62, 45}, sand = {"sand", 194, 178, 128},
             grass = {"dry grass", 189, 183, 107}, oak = {"dark oak", 101, 67, 33}, orange = {"orange", 255, 140, 0};
    const float mFire = maskOf(firebrick), mBrick = maskOf(brick), mSand = maskOf(sand), mGrass = maskOf(grass),
                mOak = maskOf(oak), mOrange = maskOf(orange);
    std::printf("  SKINMASK min skin=%.2f (%s) | firebrick=%.2f brick=%.2f sand=%.2f grass=%.2f oak=%.2f orange=%.2f\n",
                minSkin, minName, mFire, mBrick, mSand, mGrass, mOak, mOrange);
    check(minSkin >= 0.5f, "Skin mask covers Fitzpatrick I-VI + tungsten/mixed-light casts (min weight >= 0.5)");
    check(mFire <= 0.15f && mSand <= 0.15f && mGrass <= 0.15f, "Skin mask rejects firebrick, sand and dry grass (<= 0.15)");
    check(mBrick <= 0.5f && mOak <= 0.6f && mOrange <= 0.15f, "Skin mask keeps brick, dark oak and saturated orange low");

    // Dye sectors: partition of unity (uniform trim moves every hue equally) and bounded slope for distinct trims
    float worstSumErr = 0.0f, worstSlope = 0.0f;
    const float par[5] = {10.0f, -8.0f, 12.0f, -10.0f, 15.0f};
    float prevShift = 0.0f;
    for (int i = 0; i <= 720; ++i) {
      const float h = i * 0.5f;
      float w[5];
      dyeSectorWeights(h, w);
      worstSumErr = std::fmax(worstSumErr, std::fabs(w[0] + w[1] + w[2] + w[3] + w[4] - 1.0f));
      float shift = 0.0f;
      for (int k = 0; k < 5; ++k) shift += w[k] * par[k];
      if (i > 0) worstSlope = std::fmax(worstSlope, std::fabs(shift - prevShift) / 0.5f);
      prevShift = shift;
    }
    std::printf("  DYE partition-of-unity error=%.2e | max slope=%.3f deg/deg\n", worstSumErr, worstSlope);
    check(worstSumErr < 1e-5f, "6-Hue dye sectors sum to 1 at every hue (no coverage gap, no overshoot)");
    check(worstSlope < 0.6f, "6-Hue dye hue-shift stays smooth across sectors (no jumps)");
  }

  // Optical blur sizes must be resolution independent (#21): 1080p / 4K UHD / 6K half-res widths
  {
    const int w2s[3] = {960, 1920, 3072};
    float worstRel = 0.0f;
    for (int i = 0; i < 3; ++i) {
      const float k = static_cast<float>(w2s[i]) / static_cast<float>(w2s[0]);
      const float hr = halationRadiusPx(w2s[i], 1.0f), ds = diffuseSigmaPx(w2s[i]);
      worstRel = std::fmax(worstRel, std::fabs(hr / (halationRadiusPx(w2s[0], 1.0f) * k) - 1.0f));
      worstRel = std::fmax(worstRel, std::fabs(ds / (diffuseSigmaPx(w2s[0]) * k) - 1.0f));
      std::printf("  OPTICS w2=%4d halation radius=%6.2f px (%.4f of w2) diffuse sigma=%5.2f px (%.4f of w2)\n",
                  w2s[i], hr, hr / static_cast<float>(w2s[i]), ds, ds / static_cast<float>(w2s[i]));
    }
    check(worstRel < 1e-5f, "Halation radius and diffusion sigma scale linearly with resolution (1080p/4K/6K)");
  }

  // Cross-language goldens (consumed by scripts/verifyCrossParity.ts):
  //  - GOLDEN_INPUT: Input CST of the 13 camera spaces (log code values -> Display Rec.709)
  //  - GOLDEN_STAGES: Developer + Compression + Expand chain
  {
    const Vec3 inPatches[7] = {
      {0.10f, 0.10f, 0.10f}, {0.35f, 0.35f, 0.35f}, {0.55f, 0.55f, 0.55f}, {0.70f, 0.70f, 0.70f},
      {0.45f, 0.38f, 0.30f}, {0.30f, 0.45f, 0.35f}, {0.30f, 0.35f, 0.55f},
    };
    for (int s = 0; s < 13; ++s) {
      for (int i = 0; i < 7; ++i) {
        const Vec3 o = applyInputStage(inPatches[i], s, 0.0f, 0.0f, 0.0f);
        std::printf("  GOLDEN_INPUT[%d][%d]=%.6f,%.6f,%.6f\n", s, i, o.x, o.y, o.z);
      }
    }

    // GOLDEN_FULL: film + CMY + print + split-tone trims + skin/foliage/earth guards + 6-Hue Dye, 12 hue patches
    {
      KernelParams fp{};
      fp.filmEnabled = 1; fp.filmProfileIdx = 2; fp.pushPullEv = 0.4f; fp.dirCouplerStrength = 1.2f;
      fp.cmyEnabled = 1; fp.cmyCyan = 0.12f; fp.cmyYellow = 0.08f;
      fp.printEnabled = 1; fp.printProfileIdx = 0; fp.printerLightR = 2.0f;
      fp.printShadowWarm = 0.15f; fp.printShadowTint = -0.10f; fp.printHighlightWarm = -0.12f; fp.printHighlightTint = 0.08f;
      fp.skinProtection = 0.5f; fp.foliageProtection = 0.4f; fp.earthRichness = 0.3f;
      fp.dyeRedHue = 10.0f; fp.dyeYellowHue = -8.0f; fp.dyeGreenHue = 12.0f; fp.dyeCyanHue = -10.0f; fp.dyeBlueHue = 15.0f;
      fp.dyeBlueSat = 0.20f; fp.dyeGreenSat = -0.15f; fp.dyeWarmSat = 0.25f;
      const Vec3 fullPatches[18] = {
        {0.80f, 0.15f, 0.12f}, {0.85f, 0.50f, 0.15f}, {0.85f, 0.80f, 0.20f}, {0.55f, 0.80f, 0.15f},
        {0.24f, 0.48f, 0.22f}, {0.15f, 0.70f, 0.70f}, {0.26f, 0.48f, 0.78f}, {0.75f, 0.20f, 0.65f},
        {0.76f, 0.56f, 0.44f}, {0.45f, 0.30f, 0.22f}, {0.55f, 0.40f, 0.22f}, {0.50f, 0.50f, 0.50f},
        {1.00f, 0.878f, 0.769f}, {0.85f, 0.60f, 0.30f}, {0.95f, 0.80f, 0.62f}, {0.59f, 0.24f, 0.18f},
        {0.76f, 0.70f, 0.50f}, {0.78f, 0.59f, 0.35f},
      };
      for (int i = 0; i < 18; ++i) {
        const Vec3 lin = evaluateFilmColorStageToLinear(fullPatches[i], fp);
        std::printf("  GOLDEN_FULL[%d]=%.6f,%.6f,%.6f\n", i,
                    linearToDisplayRec709Ch(lin.x), linearToDisplayRec709Ch(lin.y), linearToDisplayRec709Ch(lin.z));
      }
    }

    KernelParams sp{};
    sp.developerEnabled = 1; sp.developerContrast = 0.30f; sp.developerGamma = 0.10f;
    sp.colorSeparation = 0.40f; sp.colorBoost = 0.30f;
    sp.compressionEnabled = 1; sp.compressionRollOff = 0.60f; sp.compressionShoulder = 0.65f;
    sp.compressionWhitePoint = 0.95f; sp.compressionShadowProtect = 0.60f;
    sp.expandEnabled = 1; sp.expandBlackPoint = 0.03f; sp.expandWhitePoint = 0.97f;
    sp.expandShadowRecovery = 0.20f; sp.expandHighlightRecovery = 0.15f;
    const Vec3 stPatches[8] = {
      {0.18f, 0.18f, 0.18f}, {0.50f, 0.50f, 0.50f}, {0.85f, 0.85f, 0.85f}, {0.76f, 0.56f, 0.44f},
      {0.24f, 0.48f, 0.22f}, {0.26f, 0.48f, 0.78f}, {0.80f, 0.15f, 0.12f}, {0.95f, 0.90f, 0.70f},
    };
    for (int i = 0; i < 8; ++i) {
      const Vec3 lin = evaluateFilmColorStageToLinear(stPatches[i], sp);
      std::printf("  GOLDEN_STAGES[%d]=%.6f,%.6f,%.6f\n", i,
                  linearToDisplayRec709Ch(lin.x), linearToDisplayRec709Ch(lin.y), linearToDisplayRec709Ch(lin.z));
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

  // -------------------------------------------------------------------------
  // 5. QUICK LOOK PRESETS, MASTER MIX & REFERENCE AUTO-MATCH SOLVER (WIC)
  // -------------------------------------------------------------------------
  std::printf("\n=== 5. Quick Look Presets, Master Mix & Reference Auto-Match ===\n");
  {
    // 5a. All 7 curated presets preserve user Input Color Space (e.g. 7 = DJI D-Log M)
    bool allPresetsOk = true;
    for (int idx = 1; idx < gsfilm::kQuickLookCount; ++idx) {
      const gsfilm::KernelParams pr = gsfilm::makeQuickLookPreset(idx, 7);
      if (pr.inputSpaceIdx != 7 || pr.filmEnabled != 1 || pr.printEnabled != 1 ||
          pr.filmProfileIdx < 0 || pr.filmProfileIdx >= gsfilm::kFilmProfileCount ||
          pr.printProfileIdx < 0 || pr.printProfileIdx >= gsfilm::kPrintProfileCount) {
        allPresetsOk = false;
      }
    }
    check(allPresetsOk, "All 7 Quick Look presets preserve Input Space & populate valid 8-module recipes");

    // 5b. Master Look Mix = 0.0 on Rec.709 is exact identity; 0.5 is exact midpoint
    const int mw = 32, mh = 24;
    std::vector<float> mSrc(mw * mh * 4), mOut0(mw * mh * 4), mOut5(mw * mh * 4), mOut1(mw * mh * 4);
    for (int i = 0; i < mw * mh; ++i) {
      mSrc[i * 4 + 0] = 0.2f + 0.6f * static_cast<float>(i % mw) / mw;
      mSrc[i * 4 + 1] = 0.25f + 0.5f * static_cast<float>(i / mw) / mh;
      mSrc[i * 4 + 2] = 0.3f + 0.4f * static_cast<float>((i * 7) % mw) / mw;
      mSrc[i * 4 + 3] = 1.0f;
    }
    gsfilm::KernelParams pm0 = gsfilm::makeQuickLookPreset(1, 0);
    pm0.exposureEv = 0.0f; pm0.tempShift = 0.0f; pm0.tintShift = 0.0f; pm0.masterMix = 0.0f;
    gsfilm::runCpuFullPipelineRGBA(mSrc.data(), mOut0.data(), mw, mh, pm0);
    float maxIdErr = 0.0f;
    for (int i = 0; i < mw * mh * 4; ++i) maxIdErr = std::fmax(maxIdErr, std::fabs(mSrc[i] - mOut0[i]));
    check(maxIdErr < 1e-4f, "Master Look Mix = 0.0 on Rec.709 produces exact identity");

    gsfilm::KernelParams pm1 = pm0; pm1.masterMix = 1.0f;
    gsfilm::KernelParams pm5 = pm0; pm5.masterMix = 0.5f;
    gsfilm::runCpuFullPipelineRGBA(mSrc.data(), mOut1.data(), mw, mh, pm1);
    gsfilm::runCpuFullPipelineRGBA(mSrc.data(), mOut5.data(), mw, mh, pm5);
    float maxMidErr = 0.0f;
    for (int i = 0; i < mw * mh * 4; ++i) {
      const float expected = 0.5f * (mOut0[i] + mOut1[i]);
      maxMidErr = std::fmax(maxMidErr, std::fabs(mOut5[i] - expected));
    }
    check(maxMidErr < 1e-4f, "Master Look Mix = 0.5 produces exact linear midpoint");

    // 5c. Synthetic reference classification (B&W Noir, Cool Teal Night, Warm Golden)
    auto makeSolidRef = [](uint8_t r, uint8_t g, uint8_t b, int n) {
      std::vector<uint8_t> buf(static_cast<size_t>(n) * 3u);
      for (int i = 0; i < n; ++i) {
        const float k = 0.35f + 0.65f * static_cast<float>(i % 64) / 63.0f;
        buf[i * 3 + 0] = static_cast<uint8_t>(std::min(255.0f, r * k));
        buf[i * 3 + 1] = static_cast<uint8_t>(std::min(255.0f, g * k));
        buf[i * 3 + 2] = static_cast<uint8_t>(std::min(255.0f, b * k));
      }
      return buf;
    };
    const auto bwRef = makeSolidRef(180, 180, 180, 64 * 48);
    const auto bwMatch = gsfilm::solveFilmRecipeFromAnalysis(gsfilm::analyzeReferencePixelsRGB(bwRef.data(), 64, 48), 7);
    check(bwMatch.ok && bwMatch.analysis.isMonochrome && (bwMatch.recipe.filmProfileIdx == 8 || bwMatch.recipe.filmProfileIdx == 9) &&
          bwMatch.recipe.grainChroma == 0.0f && bwMatch.recipe.inputSpaceIdx == 7,
          "Reference Solver detects B&W monochrome -> Argentum/Ortho & preserves Input Space");

    const auto coolRef = makeSolidRef(55, 110, 140, 64 * 48);
    const auto coolMatch = gsfilm::solveFilmRecipeFromAnalysis(gsfilm::analyzeReferencePixelsRGB(coolRef.data(), 64, 48), 1);
    check(coolMatch.ok && (coolMatch.recipe.filmProfileIdx == 2 || coolMatch.recipe.filmProfileIdx == 5) && coolMatch.recipe.inputSpaceIdx == 1,
          "Reference Solver detects Cool/Teal Night -> Tungsten 500T / Nocturne 800T");

    const auto warmRef = makeSolidRef(210, 155, 95, 64 * 48);
    const auto warmMatch = gsfilm::solveFilmRecipeFromAnalysis(gsfilm::analyzeReferencePixelsRGB(warmRef.data(), 64, 48), 7);
    check(warmMatch.ok && warmMatch.recipe.filmProfileIdx == 3 && warmMatch.recipe.printProfileIdx == 1,
          "Reference Solver detects Warm Golden -> Aurelia 200 + Warm Enlarger D55");

#ifdef _WIN32
    // 5d. Real Windows WIC decode + solve on a real PNG reference still (if present in workspace)
    const char* realRefPath = "C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\scratch\\gradesplit\\test_output\\resolve_ofx_val\\00_baseline_before.png";
    if (GetFileAttributesA(realRefPath) != INVALID_FILE_ATTRIBUTES) {
      const auto t0 = std::chrono::steady_clock::now();
      const auto realMatch = gsfilm::matchReferenceImageFile(realRefPath, 7);
      const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
      std::printf("  WIC Real PNG Match (%.1f ms): %s\n", ms, realMatch.summary.c_str());
      check(realMatch.ok && realMatch.recipe.inputSpaceIdx == 7 && ms < 250.0,
            "Windows WIC decodes real PNG reference & solves 8-module recipe cleanly");
    }
#endif
  }

  // -------------------------------------------------------------------------
  // 6. HARDENING VERIFICATION (STRIDE, POOL HIGH-WATER-MARK, REFCOUNT, PRO-MIST, BORDER TRIM)
  // -------------------------------------------------------------------------
  std::printf("\n=== 6. Hardening Verification (Stride, High-Water Pool, Pro-Mist, Border Trim) ===\n");
  {
    // 6a. Letterbox border trimming on Reference Auto-Match
    const int rw = 80, rh = 60;
    std::vector<uint8_t> lbRef(static_cast<size_t>(rw * rh) * 3u, 0);
    for (int y = 10; y < rh - 10; ++y) {
      for (int x = 12; x < rw - 12; ++x) {
        const float k = 0.35f + 0.65f * static_cast<float>(x - 12) / static_cast<float>(rw - 24);
        const int idx = (y * rw + x) * 3;
        lbRef[idx + 0] = static_cast<uint8_t>(std::min(255.0f, 210.0f * k));
        lbRef[idx + 1] = static_cast<uint8_t>(std::min(255.0f, 155.0f * k));
        lbRef[idx + 2] = static_cast<uint8_t>(std::min(255.0f, 95.0f * k));
      }
    }
    const auto lbMatch = gsfilm::solveFilmRecipeFromAnalysis(gsfilm::analyzeReferencePixelsRGB(lbRef.data(), rw, rh), 7);
    check(lbMatch.ok && lbMatch.recipe.filmProfileIdx == 3 && lbMatch.recipe.printProfileIdx == 1,
          "Letterboxed warm reference trims black margins & still selects Aurelia 200 + Warm D55");

    // 6b. Decoupled Pro-Mist Optical Diffusion works even when Bloom is completely OFF
    const int dw = 64, dh = 48;
    std::vector<float> edgeIn(dw * dh * 4, 0.0f), edgeNoDiff(dw * dh * 4), edgeDiff(dw * dh * 4);
    for (int y = 0; y < dh; ++y) {
      for (int x = 0; x < dw; ++x) {
        const float val = (x >= dw / 2) ? 0.90f : 0.12f;
        const int o = (y * dw + x) * 4;
        edgeIn[o + 0] = val; edgeIn[o + 1] = val; edgeIn[o + 2] = val; edgeIn[o + 3] = 1.0f;
      }
    }
    gsfilm::KernelParams pNoDiff{}; pNoDiff.bloomEnabled = 0; pNoDiff.softFocus = 0.0f;
    gsfilm::KernelParams pDiff{};   pDiff.bloomEnabled = 0;   pDiff.softFocus = 0.65f;
    gsfilm::runCpuFullPipelineRGBA(edgeIn.data(), edgeNoDiff.data(), dw, dh, pNoDiff);
    gsfilm::runCpuFullPipelineRGBA(edgeIn.data(), edgeDiff.data(), dw, dh, pDiff);
    const int probeOff = ((dh / 2) * dw + (dw / 2 - 2)) * 4;
    check(edgeDiff[probeOff] > edgeNoDiff[probeOff] + 0.01f,
          "Decoupled Pro-Mist Optical Diffusion softens edge softly with Bloom OFF");

#ifdef GSF_ENABLE_CUDA
    int devCnt = 0;
    if (cudaGetDeviceCount(&devCnt) == cudaSuccess && devCnt > 0) {
      cudaStream_t st = nullptr;
      cudaStreamCreate(&st);

      // 6c. Padded rowBytes stride parity (CPU vs CUDA + padding sentinels untouched!)
      const int sw = 64, sh = 48;
      const int srcStridePx = sw + 13;
      const int dstStridePx = sw + 9;
      const ptrdiff_t srcRowBytes = static_cast<ptrdiff_t>(srcStridePx) * 4 * sizeof(float);
      const ptrdiff_t dstRowBytes = static_cast<ptrdiff_t>(dstStridePx) * 4 * sizeof(float);
      std::vector<float> hSrc(srcStridePx * sh * 4, -99.0f);
      std::vector<float> hCpuDst(dstStridePx * sh * 4, 77.0f);
      std::vector<float> hGpuDst(dstStridePx * sh * 4, 77.0f);
      for (int y = 0; y < sh; ++y) {
        for (int x = 0; x < sw; ++x) {
          const int o = (y * srcStridePx + x) * 4;
          hSrc[o + 0] = 0.15f + 0.7f * static_cast<float>(x) / sw;
          hSrc[o + 1] = 0.20f + 0.5f * static_cast<float>(y) / sh;
          hSrc[o + 2] = 0.35f;
          hSrc[o + 3] = 1.0f;
        }
      }
      gsfilm::KernelParams sp = gsfilm::makeQuickLookPreset(1, 0);
      sp.softFocus = 0.40f;
      sp.masterMix = 0.75f;
      gsfilm::runCpuFullPipelineRGBA(hSrc.data(), hCpuDst.data(), sw, sh, sp, srcRowBytes, dstRowBytes);

      float* dS = nullptr; float* dD = nullptr;
      cudaMalloc(&dS, hSrc.size() * sizeof(float));
      cudaMalloc(&dD, hGpuDst.size() * sizeof(float));
      cudaMemcpy(dS, hSrc.data(), hSrc.size() * sizeof(float), cudaMemcpyHostToDevice);
      cudaMemcpy(dD, hGpuDst.data(), hGpuDst.size() * sizeof(float), cudaMemcpyHostToDevice);

      RetainGradeSplitCudaPool();
      RetainGradeSplitCudaPool();
      bool okStrided = RunGradeSplitCudaPipelineStrided(st, sw, sh, srcRowBytes, dstRowBytes, &sp, dS, dD);
      cudaStreamSynchronize(st);
      cudaMemcpy(hGpuDst.data(), dD, hGpuDst.size() * sizeof(float), cudaMemcpyDeviceToHost);

      float maxStridedDiff = 0.0f;
      bool sentinelIntact = true;
      for (int y = 0; y < sh; ++y) {
        for (int x = 0; x < sw; ++x) {
          const int o = (y * dstStridePx + x) * 4;
          for (int c = 0; c < 4; ++c) {
            maxStridedDiff = std::fmax(maxStridedDiff, std::fabs(hCpuDst[o + c] - hGpuDst[o + c]));
          }
        }
        for (int x = sw; x < dstStridePx; ++x) {
          const int o = (y * dstStridePx + x) * 4;
          if (hGpuDst[o] != 77.0f || hCpuDst[o] != 77.0f) sentinelIntact = false;
        }
      }
      std::printf("  Strided CPU vs CUDA RGBA16F Parity (64x48, padded rowBytes): MaxDiff = %.6f | Sentinels = %s\n",
          maxStridedDiff, sentinelIntact ? "OK" : "CORRUPT");
      check(okStrided && maxStridedDiff < 0.003f && sentinelIntact,
            "Padded rowBytes stride matches CPU<->CUDA RGBA16F & keeps padding sentinels intact");

      // 6d. High-water-mark RGBA16F pool: grow to 1920x1080 (~58 MB) then 360x202 thumbnail -> zero shrink/realloc!
      float* dBig = nullptr; float* dBigOut = nullptr;
      cudaMalloc(&dBig, 1920u * 1080u * 4u * sizeof(float));
      cudaMalloc(&dBigOut, 1920u * 1080u * 4u * sizeof(float));
      cudaMemset(dBig, 0, 1920u * 1080u * 4u * sizeof(float));
      RunGradeSplitCudaPipeline(st, 1920, 1080, &sp, dBig, dBigOut);
      const size_t bytesAt1080 = GetGradeSplitCudaPoolBytes();
      RunGradeSplitCudaPipeline(st, 360, 202, &sp, dBig, dBigOut);
      const size_t bytesAfterThumb = GetGradeSplitCudaPoolBytes();
      check(bytesAt1080 > 0 && bytesAt1080 < 68u * 1024u * 1024u && bytesAfterThumb == bytesAt1080,
            "CUDA RGBA16F high-water pool < 68 MB at 1080p & zero realloc thrashing on 360x202 thumbnail");

      // 6e. Multi-stream isolation: 2 distinct cudaStream_t concurrently processing Red vs Blue frames!
      cudaStream_t stB = nullptr;
      cudaStreamCreate(&stB);
      const int mw = 64, mh = 48;
      std::vector<float> hRed(mw * mh * 4), hBlue(mw * mh * 4), hOutRed(mw * mh * 4), hOutBlue(mw * mh * 4);
      for (int i = 0; i < mw * mh; ++i) {
        hRed[i * 4 + 0] = 0.85f; hRed[i * 4 + 1] = 0.12f; hRed[i * 4 + 2] = 0.10f; hRed[i * 4 + 3] = 1.0f;
        hBlue[i * 4 + 0] = 0.10f; hBlue[i * 4 + 1] = 0.15f; hBlue[i * 4 + 2] = 0.85f; hBlue[i * 4 + 3] = 1.0f;
      }
      float *dRed = nullptr, *dBlue = nullptr, *dOutRed = nullptr, *dOutBlue = nullptr;
      const size_t mBytes = hRed.size() * sizeof(float);
      cudaMalloc(&dRed, mBytes); cudaMalloc(&dBlue, mBytes);
      cudaMalloc(&dOutRed, mBytes); cudaMalloc(&dOutBlue, mBytes);
      cudaMemcpy(dRed, hRed.data(), mBytes, cudaMemcpyHostToDevice);
      cudaMemcpy(dBlue, hBlue.data(), mBytes, cudaMemcpyHostToDevice);

      RunGradeSplitCudaPipeline(st, mw, mh, &sp, dRed, dOutRed);
      RunGradeSplitCudaPipeline(stB, mw, mh, &sp, dBlue, dOutBlue);
      cudaStreamSynchronize(st);
      cudaStreamSynchronize(stB);
      cudaMemcpy(hOutRed.data(), dOutRed, mBytes, cudaMemcpyDeviceToHost);
      cudaMemcpy(hOutBlue.data(), dOutBlue, mBytes, cudaMemcpyDeviceToHost);
      const size_t slotCnt = GetGradeSplitCudaStreamSlotCount();
      const int cIdx = ((mh / 2) * mw + (mw / 2)) * 4;
      check(slotCnt >= 2 && hOutRed[cIdx + 0] > hOutRed[cIdx + 2] + 0.25f &&
            hOutBlue[cIdx + 2] > hOutBlue[cIdx + 0] + 0.25f,
            "Per-stream CUDA pool isolates 2 concurrent streams with zero cross-stream contamination");

      // 6f. NaN / +Inf / -Inf input sanitization (must NOT propagate black NaN halo box in CUDA!)
      std::vector<float> hNan(mw * mh * 4, 0.45f), hNanOut(mw * mh * 4, 0.0f);
      const int mid = ((mh / 2) * mw + (mw / 2)) * 4;
      hNan[mid + 0] = std::numeric_limits<float>::quiet_NaN();
      hNan[mid + 1] = std::numeric_limits<float>::infinity();
      hNan[mid + 2] = -std::numeric_limits<float>::infinity();
      cudaMemcpy(dRed, hNan.data(), mBytes, cudaMemcpyHostToDevice);
      RunGradeSplitCudaPipeline(st, mw, mh, &sp, dRed, dOutRed);
      cudaStreamSynchronize(st);
      cudaMemcpy(hNanOut.data(), dOutRed, mBytes, cudaMemcpyDeviceToHost);
      int badPx = 0;
      for (float v : hNanOut) { if (!std::isfinite(v)) ++badPx; }
      check(badPx == 0, "CUDA Pass 0 NaN/Inf sanitization prevents spatial blur corruption (0 NaNs)");

      // 6f2. CUDA 80x45 raw clip thumbnail capture for Differential Reference Auto-Match
      std::vector<float> hThumb(80u * 45u * 3u, -1.0f);
      const bool okThumb = CaptureGradeSplitCudaThumb80x45(st, mw, mh, 0, dBlue, hThumb.data());
      std::vector<uint8_t> decodedThumb;
      gsfilm::decodeRawFloatThumbToRgb8(hThumb.data(), 80, 45, 0, decodedThumb);
      const auto clipThumbA = gsfilm::analyzeReferencePixelsRGB(decodedThumb.data(), 80, 45);
      const auto diffMatch = gsfilm::solveDifferentialFilmRecipe(clipThumbA, lbMatch.analysis, 0);
      std::printf("  Differential Clip(Blue)->Ref(Warm) OKLab: %s\n", diffMatch.summary.c_str());
      check(okThumb && hThumb[2] > 0.7f && diffMatch.ok && diffMatch.recipe.tempShift > 0.15f,
            "CUDA 80x45 thumb capture + Differential OKLab solver compensates cool clip -> warm ref");

      cudaFree(dRed); cudaFree(dBlue); cudaFree(dOutRed); cudaFree(dOutBlue);
      cudaStreamDestroy(stB);

      // 6g. Multi-instance ref-counting: releasing 1 of 2 instances keeps pools alive; 2nd frees cleanly
      const size_t bytesBeforeRefDrop = GetGradeSplitCudaPoolBytes();
      ReleaseGradeSplitCudaPoolRef();
      const size_t bytesWithOneRef = GetGradeSplitCudaPoolBytes();
      ReleaseGradeSplitCudaPoolRef();
      const size_t bytesWithZeroRefs = GetGradeSplitCudaPoolBytes();
      check(bytesWithOneRef == bytesBeforeRefDrop && bytesWithZeroRefs == 0,
            "CUDA pool ref-counting preserves VRAM across active nodes & frees on last instance");

      cudaFree(dBig); cudaFree(dBigOut);
      cudaFree(dS); cudaFree(dD);
      cudaStreamDestroy(st);
    }
#endif

    // 6h. All 4 newly added camera gamut matrices (ARRI AWG4, Canon Cinema, DJI D-Gamut, REDWideGamutRGB)
    bool allNewGamutsOk = true;
    const int newSpaces[4] = {4, 5, 8, 9};
    for (int spIdx : newSpaces) {
      const gsfilm::Vec3 neu = gsfilm::applyInputGamutToRec709({0.5f, 0.5f, 0.5f}, spIdx);
      const gsfilm::Vec3 red = gsfilm::applyInputGamutToRec709({1.0f, 0.0f, 0.0f}, spIdx);
      if (std::fabs(neu.x - 0.5f) > 1e-4f || std::fabs(neu.y - 0.5f) > 1e-4f || std::fabs(neu.z - 0.5f) > 1e-4f ||
          red.x <= 1.2f) {
        allNewGamutsOk = false;
      }
    }
    check(allNewGamutsOk, "ARRI AWG4, Canon Cinema, DJI D-Gamut, REDWideGamutRGB matrices preserve D65 neutral & map primaries");

    // 6i. Extended HDR specular headroom (> 1.0 linear) preserved for Halation/Bloom on super-white Log inputs
    gsfilm::KernelParams pHdr{};
    pHdr.inputSpaceIdx = 1; // S-Log3
    pHdr.filmEnabled = 1;
    pHdr.filmProfileIdx = 1;
    const gsfilm::Vec3 hdrOut = gsfilm::evaluateFilmColorStageToLinear({0.95f, 0.95f, 0.95f}, pHdr);
    const gsfilm::Vec3 midOut = gsfilm::evaluateFilmColorStageToLinear({0.41f, 0.41f, 0.41f}, pHdr);
    check(hdrOut.x > 1.05f && midOut.x < 0.5f,
          "Extended HDR specular headroom (> 1.0 linear) preserved for Halation/Bloom while midtones stay anchored");

    // 6j. Cooperative CPU abort() cancellation returns immediately without touching sentinel
    std::vector<float> abIn(64 * 48 * 4, 0.5f), abOut(64 * 48 * 4, 123.0f);
    auto alwaysAbort = [](void*) -> bool { return true; };
    gsfilm::runCpuFullPipelineRGBA(abIn.data(), abOut.data(), 64, 48, pDiff, 0, 0, alwaysAbort, nullptr);
    check(abOut[0] == 123.0f, "CPU fallback cooperative abort() cancels immediately on host scrub");

    // 6k. OKLCh Skin Tone Protection preserves natural skin hue under heavy green/teal CMY cast
    gsfilm::KernelParams pSkinOff{};
    pSkinOff.cmyEnabled = 1; pSkinOff.cmyCyan = -0.55f; pSkinOff.cmyMagenta = -0.60f; pSkinOff.skinProtection = 0.0f;
    gsfilm::KernelParams pSkinOn = pSkinOff; pSkinOn.skinProtection = 0.90f;
    const gsfilm::Vec3 skinBase = {0.78f, 0.56f, 0.42f};
    const gsfilm::Vec3 linOff = gsfilm::evaluateFilmColorStageToLinear(skinBase, pSkinOff);
    const gsfilm::Vec3 linOn  = gsfilm::evaluateFilmColorStageToLinear(skinBase, pSkinOn);
    const gsfilm::Vec3 dispOff = {gsfilm::linearToDisplayRec709Ch(linOff.x), gsfilm::linearToDisplayRec709Ch(linOff.y), gsfilm::linearToDisplayRec709Ch(linOff.z)};
    const gsfilm::Vec3 dispOn  = {gsfilm::linearToDisplayRec709Ch(linOn.x),  gsfilm::linearToDisplayRec709Ch(linOn.y),  gsfilm::linearToDisplayRec709Ch(linOn.z)};
    const gsfilm::Vec3 labBase = gsfilm::displayRgbToOklab(skinBase);
    const gsfilm::Vec3 labOff  = gsfilm::displayRgbToOklab(dispOff);
    const gsfilm::Vec3 labOn   = gsfilm::displayRgbToOklab(dispOn);
    const float hBase = std::atan2(labBase.z, labBase.y) * 57.29578f;
    const float errOff = std::fabs(gsfilm::angleDiffDeg(std::atan2(labOff.z, labOff.y) * 57.29578f, hBase));
    const float errOn  = std::fabs(gsfilm::angleDiffDeg(std::atan2(labOn.z,  labOn.y)  * 57.29578f, hBase));
    std::printf("  OKLCh Skin Protection Hue Drift: Off = %.1f deg -> On = %.1f deg\n", errOff, errOn);
    check(errOn < errOff * 0.45f, "OKLCh Skin Protection reduces skin hue drift by >55% under extreme CMY cast");

    // 6l. OKLCh Foliage Control tames fluorescent digital green into deeper organic forest green
    gsfilm::KernelParams pVegOff{}; pVegOff.foliageProtection = 0.0f;
    gsfilm::KernelParams pVegOn{};  pVegOn.foliageProtection = 0.85f;
    const gsfilm::Vec3 neonGreen = {0.22f, 0.88f, 0.14f};
    const gsfilm::Vec3 vOff = gsfilm::evaluateFilmColorStageToLinear(neonGreen, pVegOff);
    const gsfilm::Vec3 vOn  = gsfilm::evaluateFilmColorStageToLinear(neonGreen, pVegOn);
    check(vOn.y < vOff.y * 0.94f, "OKLCh Foliage Control tames fluorescent digital green luminance/chroma");

    // 6m. Differential exposure direction: dark clip -> bright ref (+EV) vs bright clip -> dark ref (-EV)
    auto makeToneRamp = [](uint8_t r, uint8_t g, uint8_t b, int n) {
      std::vector<uint8_t> buf(static_cast<size_t>(n) * 3u);
      for (int i = 0; i < n; ++i) {
        const float k = 0.35f + 0.65f * static_cast<float>(i % 64) / 63.0f;
        buf[i * 3 + 0] = static_cast<uint8_t>(std::min(255.0f, r * k));
        buf[i * 3 + 1] = static_cast<uint8_t>(std::min(255.0f, g * k));
        buf[i * 3 + 2] = static_cast<uint8_t>(std::min(255.0f, b * k));
      }
      return buf;
    };
    const auto darkClipBuf = makeToneRamp(80, 95, 115, 64 * 48);
    const auto brightClipBuf = makeToneRamp(215, 200, 185, 64 * 48);
    const auto darkClipA = gsfilm::analyzeReferencePixelsRGB(darkClipBuf.data(), 64, 48);
    const auto brightClipA = gsfilm::analyzeReferencePixelsRGB(brightClipBuf.data(), 64, 48);
    const auto upMatch = gsfilm::solveDifferentialFilmRecipe(darkClipA, brightClipA, 7);
    const auto dnMatch = gsfilm::solveDifferentialFilmRecipe(brightClipA, darkClipA, 7);
    check(upMatch.recipe.exposureEv > 0.30f && dnMatch.recipe.exposureEv < -0.30f &&
          upMatch.recipe.inputSpaceIdx == 7 && dnMatch.recipe.inputSpaceIdx == 7,
          "Differential OKLab solver lifts dark clips (+EV) & pulls bright clips (-EV) preserving Input Space");

    // 6n. Closed-Loop Photochemical OKLab Optimizer convergence & speed verification
    std::vector<float> clClip(80u * 45u * 3u);
    for (int y = 0; y < 45; ++y) {
      for (int x = 0; x < 80; ++x) {
        const float t = static_cast<float>(x) / 79.0f;
        const int o = (y * 80 + x) * 3;
        // Simulated dark cool flat clip (p50 ~ 0.30, wide span, slightly cool)
        clClip[o + 0] = 0.06f + 0.72f * t * t;
        clClip[o + 1] = 0.07f + 0.74f * t * t;
        clClip[o + 2] = 0.09f + 0.78f * t * t;
      }
    }
    // Simulated bright creamy reference with warm shadows & cool cyan-turquoise highlights
    std::vector<uint8_t> clRefRgb(80u * 45u * 3u);
    for (int y = 0; y < 45; ++y) {
      for (int x = 0; x < 80; ++x) {
        const float t = static_cast<float>(x) / 79.0f;
        const float L = 0.08f + 0.72f * std::pow(t, 0.72f); // p50 ~ 0.56, p98 ~ 0.80
        const float r = std::min(1.0f, std::max(0.0f, L + (1.0f - t) * 0.06f - t * 0.14f));
        const float g = std::min(1.0f, std::max(0.0f, L + (1.0f - t) * 0.02f + t * 0.03f));
        const float b = std::min(1.0f, std::max(0.0f, L - (1.0f - t) * 0.05f + t * 0.08f));
        const int o = (y * 80 + x) * 3;
        clRefRgb[o + 0] = static_cast<uint8_t>(r * 255.0f + 0.5f);
        clRefRgb[o + 1] = static_cast<uint8_t>(g * 255.0f + 0.5f);
        clRefRgb[o + 2] = static_cast<uint8_t>(b * 255.0f + 0.5f);
      }
    }
    const auto clRefA = gsfilm::analyzeReferencePixelsRGB(clRefRgb.data(), 80, 45);
    const auto tCl0 = std::chrono::steady_clock::now();
    const auto clRes = gsfilm::solveClosedLoopFilmRecipe(clClip.data(), 80, 45, clRefA, 0);
    const double clMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - tCl0).count();
    std::vector<gsfilm::Vec3> evalSample(80u * 45u);
    for (size_t i = 0; i < 80u * 45u; ++i) evalSample[i] = {clClip[i * 3 + 0], clClip[i * 3 + 1], clClip[i * 3 + 2]};
    std::vector<uint8_t> tmp8;
    gsfilm::KernelParams pBase{}; pBase.inputSpaceIdx = 0;
    const float lossBefore = gsfilm::computeOklabDistributionLoss(
        gsfilm::evaluateGradedThumbAnalysis(evalSample, 80, 45, pBase, tmp8), clRefA, pBase);
    const float lossAfter = gsfilm::computeOklabDistributionLoss(
        gsfilm::evaluateGradedThumbAnalysis(evalSample, 80, 45, clRes.recipe, tmp8), clRefA, clRes.recipe);
    std::printf("  Closed-Loop OKLab+6Hue Optimizer (%.1f ms): %s | Loss %.4f -> %.4f (-%.1f%%)\n",
        clMs, clRes.summary.c_str(), lossBefore, lossAfter, (1.0f - lossAfter / std::fmax(1e-5f, lossBefore)) * 100.0f);
    check(clRes.ok && lossAfter < lossBefore * 0.25f && clMs < 350.0,
          "Closed-Loop OKLab+6Hue Optimizer cuts loss by >75% in <350 ms");

    // 6o. 6-Hue Subtractive Dye rotates Blue -> Turquoise while keeping Neutral Gray 100% untouched!
    gsfilm::KernelParams pDye{};
    pDye.dyeBlueHue = -28.0f;
    pDye.dyeBlueSat = 0.25f;
    const gsfilm::Vec3 neuLin = gsfilm::evaluateFilmColorStageToLinear({0.5f, 0.5f, 0.5f}, pDye);
    const gsfilm::Vec3 bluLin = gsfilm::evaluateFilmColorStageToLinear({0.18f, 0.35f, 0.85f}, pDye);
    const gsfilm::Vec3 bluRef = gsfilm::evaluateFilmColorStageToLinear({0.18f, 0.35f, 0.85f}, pBase);
    check(std::fabs(neuLin.x - neuLin.y) < 1e-4f && std::fabs(neuLin.y - neuLin.z) < 1e-4f &&
          bluLin.y > bluRef.y + 0.03f,
          "6-Hue Subtractive Dye shifts Blue->Turquoise cleanly while keeping Neutral Gray invariant");
  }

  // -------------------------------------------------------------------------
  // 7. RELEASE HARDENING: ROI offset, odd sizes, NaN/Inf in every camera space, temporal stability
  // -------------------------------------------------------------------------
  std::printf("\n=== 7. Release Hardening (ROI offset, odd sizes, NaN/Inf x 13 spaces, temporal) ===\n");
  {
    auto richParams = []() {
      KernelParams q = makeQuickLookPreset(1, 0);
      q.halationEnabled = 1; q.halationAmount = 0.5f; q.halationThreshold = 0.6f; q.halationRadius = 1.0f;
      q.bloomEnabled = 1; q.bloomAmount = 0.35f; q.bloomThreshold = 0.6f; q.bloomRadius = 1.0f;
      q.grainEnabled = 1; q.grainFormatIdx = 2; q.grainIso = 400; q.grainAmount = 0.35f; q.grainChroma = 0.25f;
      q.vignetteEnabled = 1; q.vignetteExposure = -0.6f; q.chromaticAberration = 0.3f; q.softFocus = 0.3f;
      q.frameIndex = 3u;
      return q;
    };
    // Smooth gradient with a bright HDR disc (feeds halation/bloom), written into a padded buffer.
    auto fillImage = [](std::vector<float>& v, int w, int h, int stridePx) {
      const float rad = static_cast<float>(std::min(w, h)) / 6.0f;
      for (int y = 0; y < h; ++y) {
        for (int x = 0; x < w; ++x) {
          const float dx = static_cast<float>(x - w / 2), dy = static_cast<float>(y - h / 2);
          const float hot = (dx * dx + dy * dy < rad * rad) ? 2.5f : 1.0f;
          const int o = (y * stridePx + x) * 4;
          v[o + 0] = (0.10f + 0.80f * static_cast<float>(x) / static_cast<float>(w)) * hot;
          v[o + 1] = (0.10f + 0.80f * static_cast<float>(y) / static_cast<float>(h)) * hot;
          v[o + 2] = 0.45f * hot;
          v[o + 3] = 1.0f;
        }
      }
    };
    auto rowPtr = [](const float* base, ptrdiff_t rowBytes, int y) {
      return reinterpret_cast<const float*>(reinterpret_cast<const uint8_t*>(base) + static_cast<ptrdiff_t>(y) * rowBytes);
    };
    auto regionDiff = [&](const float* a, ptrdiff_t aRB, const float* b, ptrdiff_t bRB, int w, int h, double& mae) {
      float maxd = 0.0f;
      double sum = 0.0;
      for (int y = 0; y < h; ++y) {
        const float* ra = rowPtr(a, aRB, y);
        const float* rb = rowPtr(b, bRB, y);
        for (int i = 0; i < w * 4; ++i) {
          const float d = std::fabs(ra[i] - rb[i]);
          maxd = std::fmax(maxd, d);
          sum += d;
        }
      }
      mae = sum / static_cast<double>(w * h * 4);
      return maxd;
    };

    // 7a. commonWindow arithmetic
    {
      const CommonWindow a = commonWindow(-8, -4, 64, 52, 0, 0, 48, 36, 1600, 800);
      check(a.width == 48 && a.height == 36 && a.srcOffsetBytes == 4 * 1600 + 8 * 16 && a.dstOffsetBytes == 0,
            "commonWindow: larger/offset source RoD -> source pointer advances to the output origin");
      const CommonWindow b = commonWindow(0, 0, 40, 30, -5, -5, 45, 35, 1600, 800);
      check(b.width == 40 && b.height == 30 && b.srcOffsetBytes == 0 && b.dstOffsetBytes == 5 * 800 + 5 * 16,
            "commonWindow: larger/offset destination RoD -> destination pointer advances to the source origin");
      const CommonWindow c = commonWindow(0, 0, 10, 10, 20, 20, 30, 30, 160, 160);
      check(c.width == 0 && c.height == 0, "commonWindow: disjoint bounds -> empty window");
    }

    // 7b. Partial ROI with offset origins must equal processing the tight crop (CPU), and CUDA must agree
    {
      const int sw = 72, sh = 56, dw = 48, dh = 36;
      const int sStride = sw + 5, dStride = dw + 3;
      const ptrdiff_t sRB = static_cast<ptrdiff_t>(sStride) * 4 * sizeof(float);
      const ptrdiff_t dRB = static_cast<ptrdiff_t>(dStride) * 4 * sizeof(float);
      std::vector<float> src(static_cast<size_t>(sStride) * sh * 4, -99.0f);
      fillImage(src, sw, sh, sStride);
      const CommonWindow cw = commonWindow(-8, -4, 64, 52, 0, 0, dw, dh, sRB, dRB);

      std::vector<float> tight(static_cast<size_t>(dw) * dh * 4), expect(static_cast<size_t>(dw) * dh * 4);
      for (int y = 0; y < dh; ++y)
        for (int x = 0; x < dw; ++x)
          for (int c = 0; c < 4; ++c) tight[(y * dw + x) * 4 + c] = src[((y + 4) * sStride + (x + 8)) * 4 + c];
      const KernelParams q = richParams();
      runCpuFullPipelineRGBA(tight.data(), expect.data(), dw, dh, q);

      std::vector<float> got(static_cast<size_t>(dStride) * dh * 4, 77.0f);
      const float* in = reinterpret_cast<const float*>(reinterpret_cast<const uint8_t*>(src.data()) + cw.srcOffsetBytes);
      float* out = reinterpret_cast<float*>(reinterpret_cast<uint8_t*>(got.data()) + cw.dstOffsetBytes);
      runCpuFullPipelineRGBA(in, out, cw.width, cw.height, q, sRB, dRB);
      double mae = 0.0;
      const float maxd = regionDiff(expect.data(), dw * 16, got.data(), dRB, dw, dh, mae);
      bool pad = true;
      for (int y = 0; y < dh; ++y)
        for (int x = dw * 4; x < dStride * 4; ++x) pad = pad && got[y * dStride * 4 + x] == 77.0f;

      // What the plugin did before this fix: both pointers at their own bounds origin (misaligned by (8,4) px)
      std::vector<float> legacy(static_cast<size_t>(dStride) * dh * 4, 77.0f);
      runCpuFullPipelineRGBA(src.data(), legacy.data(), dw, dh, q, sRB, dRB);
      double legacyMae = 0.0;
      const float legacyMax = regionDiff(expect.data(), dw * 16, legacy.data(), dRB, dw, dh, legacyMae);
      std::printf("  ROI offset (src RoD -8,-4..64,52 -> dst 0,0..48,36): aligned maxDiff=%.2e | old misaligned maxDiff=%.4f MAE=%.4f\n",
                  maxd, legacyMax, legacyMae);
      check(maxd < 1e-6f, "Partial ROI with offset origins equals processing the tight crop (CPU, bit-exact)");
      check(pad, "ROI processing leaves row padding untouched");
      check(legacyMax > 0.01f, "Control: the old unaligned pointers really did produce a different image");

      // Destination RoD larger than source: output lands at the right offset, outside stays untouched
      {
        const int ow = 50, oh = 40, ow2 = 40, oh2 = 30;
        const ptrdiff_t oRB = static_cast<ptrdiff_t>(ow) * 16;
        const CommonWindow cd = commonWindow(0, 0, ow2, oh2, -5, -5, 45, 35, sRB, oRB);
        std::vector<float> outBig(static_cast<size_t>(ow) * oh * 4, 77.0f);
        const float* in2 = src.data();
        float* out2 = reinterpret_cast<float*>(reinterpret_cast<uint8_t*>(outBig.data()) + cd.dstOffsetBytes);
        runCpuFullPipelineRGBA(in2, out2, cd.width, cd.height, q, sRB, oRB);
        bool outside = true;
        for (int y = 0; y < oh; ++y)
          for (int x = 0; x < ow; ++x) {
            const bool inside = x >= 5 && y >= 5 && x < 45 && y < 35;
            if (!inside) outside = outside && outBig[(y * ow + x) * 4] == 77.0f;
          }
        check(outside && cd.width == ow2 && cd.height == oh2 && outBig[((5) * ow + 5) * 4] != 77.0f,
              "Destination RoD larger than source: result lands at the offset and nothing outside is written");
      }

#ifdef GSF_ENABLE_CUDA
      int devCount = 0;
      if (cudaGetDeviceCount(&devCount) == cudaSuccess && devCount > 0) {
        cudaStream_t st = nullptr;
        cudaStreamCreate(&st);
        float *dS = nullptr, *dD = nullptr;
        cudaMalloc(&dS, src.size() * sizeof(float));
        cudaMalloc(&dD, got.size() * sizeof(float));
        cudaMemcpy(dS, src.data(), src.size() * sizeof(float), cudaMemcpyHostToDevice);
        std::vector<float> gpuGot(got.size(), 77.0f);
        cudaMemcpy(dD, gpuGot.data(), gpuGot.size() * sizeof(float), cudaMemcpyHostToDevice);
        const float* dIn = reinterpret_cast<const float*>(reinterpret_cast<const uint8_t*>(dS) + cw.srcOffsetBytes);
        float* dOut = reinterpret_cast<float*>(reinterpret_cast<uint8_t*>(dD) + cw.dstOffsetBytes);
        const bool ok = RunGradeSplitCudaPipelineStrided(st, cw.width, cw.height, sRB, dRB, &q, dIn, dOut);
        cudaStreamSynchronize(st);
        cudaMemcpy(gpuGot.data(), dD, gpuGot.size() * sizeof(float), cudaMemcpyDeviceToHost);
        double gmae = 0.0;
        regionDiff(expect.data(), dw * 16, gpuGot.data(), dRB, dw, dh, gmae);
        bool gpad = true;
        for (int y = 0; y < dh; ++y)
          for (int x = dw * 4; x < dStride * 4; ++x) gpad = gpad && gpuGot[y * dStride * 4 + x] == 77.0f;
        std::printf("  ROI offset CUDA vs CPU crop: MAE=%.6f\n", gmae);
        check(ok && gmae < 0.002 && gpad, "Partial ROI with offset origins: CUDA matches the CPU crop (MAE < 0.002, padding intact)");
        cudaFree(dS);
        cudaFree(dD);
        cudaStreamDestroy(st);
      }
#endif
    }

    // 7c. Odd and degenerate resolutions: finite output, CPU vs CUDA parity
    {
      struct Sz { int w, h; };
      const Sz sizes[] = {{1919, 1079}, {7, 5}, {1, 1}};
      const KernelParams q = richParams();
#ifdef GSF_ENABLE_CUDA
      int devCount = 0;
      const bool haveGpu = cudaGetDeviceCount(&devCount) == cudaSuccess && devCount > 0;
      cudaStream_t st = nullptr;
      if (haveGpu) cudaStreamCreate(&st);
#endif
      for (const Sz& s : sizes) {
        std::vector<float> in(static_cast<size_t>(s.w) * s.h * 4), cpu(in.size());
        fillImage(in, s.w, s.h, s.w);
        runCpuFullPipelineRGBA(in.data(), cpu.data(), s.w, s.h, q);
        int bad = 0;
        for (float v : cpu) if (!std::isfinite(v)) ++bad;
        char msg[160];
        std::snprintf(msg, sizeof(msg), "Odd size %dx%d: CPU output is finite", s.w, s.h);
        check(bad == 0, msg);
#ifdef GSF_ENABLE_CUDA
        if (haveGpu && s.w > 1) {
          float *dI = nullptr, *dO = nullptr;
          cudaMalloc(&dI, in.size() * sizeof(float));
          cudaMalloc(&dO, in.size() * sizeof(float));
          cudaMemcpy(dI, in.data(), in.size() * sizeof(float), cudaMemcpyHostToDevice);
          const bool ok = RunGradeSplitCudaPipeline(st, s.w, s.h, &q, dI, dO);
          cudaStreamSynchronize(st);
          std::vector<float> gpu(in.size());
          cudaMemcpy(gpu.data(), dO, gpu.size() * sizeof(float), cudaMemcpyDeviceToHost);
          double sum = 0.0;
          int gBad = 0;
          for (size_t i = 0; i < gpu.size(); ++i) {
            if (!std::isfinite(gpu[i])) ++gBad;
            sum += std::fabs(gpu[i] - cpu[i]);
          }
          const double gmae = sum / static_cast<double>(gpu.size());
          std::printf("  Odd size %4dx%-4d CPU vs CUDA MAE=%.6f NaN=%d\n", s.w, s.h, gmae, gBad);
          std::snprintf(msg, sizeof(msg), "Odd size %dx%d: CUDA finite and within MAE 0.002 of CPU", s.w, s.h);
          check(ok && gBad == 0 && gmae < 0.002, msg);
          cudaFree(dI);
          cudaFree(dO);
        }
#endif
      }
#ifdef GSF_ENABLE_CUDA
      if (haveGpu) {
        cudaStreamDestroy(st);
        ReleaseGradeSplitCudaPool();
      }
#endif
    }

    // 7d. NaN / +-Inf / huge values never leak into the output, in any of the 13 camera spaces
    {
      const float bad[] = {std::numeric_limits<float>::quiet_NaN(), std::numeric_limits<float>::infinity(),
                           -std::numeric_limits<float>::infinity(), 1e30f, -1e30f, 0.0f, 0.5f};
      const int w = 14, h = 8;
      int leaks = 0, worstSpace = -1;
      for (int space = 0; space < 13; ++space) {
        std::vector<float> in(static_cast<size_t>(w) * h * 4), out(in.size());
        for (int i = 0; i < w * h; ++i) {
          in[i * 4 + 0] = bad[i % 7];
          in[i * 4 + 1] = bad[(i / 2 + 3) % 7];
          in[i * 4 + 2] = bad[(i + 5) % 7];
          in[i * 4 + 3] = (i % 5 == 0) ? std::numeric_limits<float>::quiet_NaN() : 1.0f;
        }
        KernelParams q = richParams();
        q.inputSpaceIdx = space;
        runCpuFullPipelineRGBA(in.data(), out.data(), w, h, q);
        int n = 0;
        for (size_t i = 0; i < out.size(); ++i) if (!std::isfinite(out[i])) ++n;
        if (n > 0) { leaks += n; worstSpace = space; }
      }
      std::printf("  NaN/Inf stress over 13 camera spaces: non-finite outputs = %d%s\n", leaks,
                  leaks ? (std::string(" (first bad space idx ") + std::to_string(worstSpace) + ")").c_str() : "");
      check(leaks == 0, "NaN/Inf/1e30 input yields finite output in all 13 camera spaces (CPU full pipeline)");
    }

    // 7e. Temporal behaviour: deterministic per frameIndex, grain animates but does not flicker the exposure
    {
      const int w = 96, h = 54;
      std::vector<float> in(static_cast<size_t>(w) * h * 4);
      fillImage(in, w, h, w);
      auto run = [&](const KernelParams& q) { std::vector<float> o(in.size()); runCpuFullPipelineRGBA(in.data(), o.data(), w, h, q); return o; };
      auto mean = [](const std::vector<float>& v) { double s = 0; for (size_t i = 0; i < v.size(); i += 4) s += v[i] + v[i + 1] + v[i + 2]; return s / (v.size() / 4 * 3); };
      KernelParams g = richParams();
      g.damageEnabled = 0;
      g.frameIndex = 1u;
      const auto f1a = run(g), f1b = run(g);
      g.frameIndex = 2u;
      const auto f2 = run(g);
      check(f1a == f1b, "Same frameIndex renders bit-identical frames (deterministic grain)");
      double diffSum = 0.0;
      for (size_t i = 0; i < f1a.size(); ++i) diffSum += std::fabs(f1a[i] - f2[i]);
      const double meanShift = std::fabs(mean(f1a) - mean(f2));
      std::printf("  Temporal: mean|f1-f2|=%.5f | frame mean shift=%.5f\n", diffSum / static_cast<double>(f1a.size()), meanShift);
      check(diffSum > 0.0 && meanShift < 0.003, "Grain animates between frames without flickering the frame mean (< 0.003)");
      KernelParams still = richParams();
      still.grainEnabled = 0; still.damageEnabled = 0;
      still.frameIndex = 1u;
      const auto s1 = run(still);
      still.frameIndex = 9u;
      const auto s9 = run(still);
      check(s1 == s9, "With grain and damage off the output does not depend on frameIndex (no hidden temporal state)");
    }
  }

  // 8. Multi-reference matching: closest-reference pick, blend, and the file-level entry point
  std::printf("\n[8] Multi-reference matching\n");
  {
    auto mkRef = [](float p02, float p50, float p98, float span, float sat) {
      ReferenceAnalysis a;
      a.width = a.height = 100;
      a.p02 = p02; a.p50 = p50; a.p98 = p98; a.contrastSpan = span; a.meanSat = sat;
      return a;
    };
    // 8a. path splitting
    {
      const auto one = splitReferencePaths("C:\\refs\\a.png");
      const auto two = splitReferencePaths(" \"C:\\refs\\a.png\" | C:\\refs\\b b.png\n C:\\refs\\c.png ");
      check(one.size() == 1 && one[0] == "C:\\refs\\a.png", "splitReferencePaths: a single path is returned untouched");
      check(two.size() == 3 && two[0] == "C:\\refs\\a.png" && two[1] == "C:\\refs\\b b.png" && two[2] == "C:\\refs\\c.png",
            "splitReferencePaths: '|' and newline separate, spaces/quotes are trimmed, spaces inside a name survive");
      check(splitReferencePaths("").empty() && splitReferencePaths(" | |\n").empty(), "splitReferencePaths: empty entries are dropped");
      check(splitReferencePaths("C:\\a;b.png").size() == 1, "splitReferencePaths: ';' is a legal file-name character, not a separator");
    }
    // 8b. picking
    const ReferenceAnalysis dark = mkRef(0.02f, 0.25f, 0.70f, 0.50f, 0.15f);
    const ReferenceAnalysis mid = mkRef(0.04f, 0.45f, 0.88f, 0.65f, 0.22f);
    const ReferenceAnalysis bright = mkRef(0.08f, 0.66f, 0.98f, 0.72f, 0.30f);
    const std::vector<ReferenceAnalysis> refs = {bright, dark, mid};
    {
      const MultiRefPick pd = pickNearestReferences(mkRef(0.02f, 0.24f, 0.69f, 0.49f, 0.14f), refs);
      const MultiRefPick pb = pickNearestReferences(mkRef(0.08f, 0.67f, 0.98f, 0.73f, 0.30f), refs);
      check(!pd.idx.empty() && pd.idx[0] == 1, "A dark clip picks the dark reference first (not the first in the list)");
      check(!pb.idx.empty() && pb.idx[0] == 0, "A bright clip picks the bright reference first");
      check(pd.idx.size() == 1 && std::fabs(pd.w[0] - 1.0f) < 1e-6f, "A clip very close to one reference follows it alone (runner-up dropped)");
      const MultiRefPick pm = pickNearestReferences(mkRef(0.05f, 0.455f, 0.84f, 0.61f, 0.225f), {dark, bright}); // exact midpoint of the two
      check(pm.idx.size() == 2 && std::fabs(pm.w[0] + pm.w[1] - 1.0f) < 1e-5f && pm.w[0] >= pm.w[1],
            "A clip between two references blends both with normalised weights, closest weighted higher");
      check(std::fabs(pm.w[0] - 0.5f) < 0.15f, "A clip halfway between two references weights them near 50/50");
      const MultiRefPick pf = pickNearestReferences(mkRef(0.02f, 0.24f, 0.69f, 0.49f, 0.14f), {dark, bright});
      check(pf.idx.size() == 1, "A clearly worse runner-up (bright ref for a dark clip) is not blended in");
      ReferenceAnalysis mono = dark; mono.isMonochrome = true;
      const MultiRefPick pmono = pickNearestReferences(mkRef(0.02f, 0.25f, 0.70f, 0.50f, 0.15f), {mono, mid});
      check(pmono.idx[0] == 1, "A colour clip prefers a colour reference over an equally close monochrome one");
      check(pickNearestReferences(dark, {}).idx.empty(), "No references -> empty pick");
    }
    // 8c. blending
    {
      const MultiRefPick two = {{1, 0}, {0.75f, 0.25f}, {0.1f, 0.2f}};
      const ReferenceAnalysis b = blendReferenceAnalyses(refs, two.idx, two.w);
      check(std::fabs(b.p50 - (0.75f * dark.p50 + 0.25f * bright.p50)) < 1e-6f &&
            std::fabs(b.meanSat - (0.75f * dark.meanSat + 0.25f * bright.meanSat)) < 1e-6f, "Blend: scalar statistics are the weighted average");
      const ReferenceAnalysis single = blendReferenceAnalyses(refs, {1}, {1.0f});
      check(single.p50 == dark.p50 && single.width == dark.width, "Blend of a single pick is that reference unchanged");
      ReferenceAnalysis ga = dark, gb = bright;
      ga.sectorWeight[2] = 0.30f; ga.sectorChroma[2] = 0.10f; ga.sectorHueDelta[2] = 10.0f;
      gb.sectorWeight[2] = 0.01f; gb.sectorChroma[2] = 0.20f; gb.sectorHueDelta[2] = -20.0f;
      const ReferenceAnalysis g = blendReferenceAnalyses({ga, gb}, {0, 1}, {0.5f, 0.5f});
      check(g.sectorHueDelta[2] > 5.0f, "Blend: a reference with much more green in frame dominates the green hue shift");
      check(std::fabs(g.sectorWeight[2] - 0.155f) < 1e-5f, "Blend: sector presence is the weighted average");
    }
    // 8d. the solver sees a blend that lies between the single-reference results
    {
      const ReferenceMatchResult rd = solveFilmRecipeFromAnalysis(dark, 1);
      const ReferenceMatchResult rb = solveFilmRecipeFromAnalysis(bright, 1);
      const ReferenceMatchResult rm = solveFilmRecipeFromAnalysis(blendReferenceAnalyses({dark, bright}, {0, 1}, {0.5f, 0.5f}), 1);
      const float lo = std::fmin(rd.recipe.developerContrast, rb.recipe.developerContrast);
      const float hi = std::fmax(rd.recipe.developerContrast, rb.recipe.developerContrast);
      std::printf("  developerContrast: dark %.3f | blend %.3f | bright %.3f\n", rd.recipe.developerContrast, rm.recipe.developerContrast, rb.recipe.developerContrast);
      check(rd.ok && rb.ok && rm.ok && rm.recipe.inputSpaceIdx == 1, "Solver accepts a blended analysis and preserves the Input Color Space");
      check(rm.recipe.developerContrast >= lo - 1e-4f && rm.recipe.developerContrast <= hi + 1e-4f, "Blended recipe stays between the two single-reference recipes");
    }
    // 8e. file-level entry point (Windows/WIC): real images, closest reference chosen from a clip thumbnail
    {
      auto writeBmp = [](const std::string& path, int w, int h, float v0, float v1) {
        const int rowBytes = (w * 3 + 3) & ~3;
        std::vector<uint8_t> px(static_cast<size_t>(rowBytes) * h, 0);
        for (int y = 0; y < h; ++y)
          for (int x = 0; x < w; ++x) {
            const float v = v0 + (v1 - v0) * (static_cast<float>(x) / static_cast<float>(w - 1));
            const uint8_t c = static_cast<uint8_t>(v * 255.0f + 0.5f);
            for (int k = 0; k < 3; ++k) px[static_cast<size_t>(y) * rowBytes + x * 3 + k] = c;
          }
        uint8_t hdr[54] = {'B', 'M'};
        const uint32_t size = 54u + static_cast<uint32_t>(px.size()), off = 54u, dib = 40u;
        const int32_t bw = w, bh = h;
        const uint16_t planes = 1, bpp = 24;
        std::memcpy(hdr + 2, &size, 4); std::memcpy(hdr + 10, &off, 4); std::memcpy(hdr + 14, &dib, 4);
        std::memcpy(hdr + 18, &bw, 4); std::memcpy(hdr + 22, &bh, 4); std::memcpy(hdr + 26, &planes, 2); std::memcpy(hdr + 28, &bpp, 2);
        std::FILE* f = std::fopen(path.c_str(), "wb");
        if (!f) return false;
        std::fwrite(hdr, 1, 54, f); std::fwrite(px.data(), 1, px.size(), f); std::fclose(f);
        return true;
      };
      char tmp[MAX_PATH] = {};
      GetTempPathA(MAX_PATH, tmp);
      const std::string dir = tmp;
      const std::string pDark = dir + "gsf_ref_dark.bmp", pBright = dir + "gsf_ref_bright.bmp";
      const bool wrote = writeBmp(pDark, 64, 36, 0.03f, 0.50f) && writeBmp(pBright, 64, 36, 0.45f, 0.97f);
      check(wrote, "Test reference images written");
      if (wrote) {
        std::vector<float> thumbDark(80u * 45u * 3u), thumbBright(80u * 45u * 3u);
        for (int y = 0; y < 45; ++y) for (int x = 0; x < 80; ++x) for (int k = 0; k < 3; ++k) {
          thumbDark[(static_cast<size_t>(y) * 80 + x) * 3 + k] = 0.04f + 0.42f * x / 79.0f;
          thumbBright[(static_cast<size_t>(y) * 80 + x) * 3 + k] = 0.48f + 0.46f * x / 79.0f;
        }
        const std::string both = pBright + "|" + pDark;
        const ReferenceMatchResult rDark = matchReferenceImageFiles(both, 0, thumbDark.data(), 80, 45);
        const ReferenceMatchResult rBright = matchReferenceImageFiles(both, 0, thumbBright.data(), 80, 45);
        std::printf("  dark clip   -> %s\n  bright clip -> %s\n", rDark.summary.c_str(), rBright.summary.c_str());
        auto firstPos = [](const std::string& s, const char* k) { const size_t p = s.find(k); return p == std::string::npos ? static_cast<size_t>(1u << 30) : p; };
        check(rDark.ok && firstPos(rDark.summary, "gsf_ref_dark") < firstPos(rDark.summary, "gsf_ref_bright"), "File entry point: a dark clip is matched to the dark reference first");
        check(rBright.ok && firstPos(rBright.summary, "gsf_ref_bright") < firstPos(rBright.summary, "gsf_ref_dark"), "File entry point: a bright clip is matched to the bright reference first");
        check(rDark.ok && rBright.ok && rDark.recipe.exposureEv != rBright.recipe.exposureEv, "Different clips get different recipes from the same reference list");
        const ReferenceMatchResult single = matchReferenceImageFiles(pDark, 0, thumbDark.data(), 80, 45);
        const ReferenceMatchResult legacy = matchReferenceImageFile(pDark, 0, thumbDark.data(), 80, 45);
        check(single.ok && legacy.ok && single.recipe.exposureEv == legacy.recipe.exposureEv && single.summary == legacy.summary,
              "One path behaves exactly like the single-reference function");
        const ReferenceMatchResult partial = matchReferenceImageFiles(pDark + "|" + dir + "gsf_missing_ref.bmp", 0, thumbDark.data(), 80, 45);
        check(partial.ok, "An unreadable reference in the list is skipped, the readable one is still used");
        const ReferenceMatchResult none = matchReferenceImageFiles(dir + "gsf_missing_a.bmp|" + dir + "gsf_missing_b.bmp", 0, thumbDark.data(), 80, 45);
        check(!none.ok && !none.summary.empty(), "All references unreadable -> error with a message");
        const ReferenceMatchResult noThumb = matchReferenceImageFiles(both, 0, nullptr, 0, 0);
        check(noThumb.ok, "Without a clip thumbnail all references are blended equally and a recipe is still produced");
      }
      std::remove(pDark.c_str()); std::remove(pBright.c_str());
    }

    // 9. Hue-Preserving HDR Roll-Off + Zero-VRAM CUDA Fast Path (v1.1.0)
    {
      const gsfilm::Vec3 diffuseIn = {0.42f, 0.71f, 0.18f};
      const gsfilm::Vec3 diffuseOut = gsfilm::softRollHdrRgbHuePreserving(diffuseIn);
      check(diffuseOut.x == diffuseIn.x && diffuseOut.y == diffuseIn.y && diffuseOut.z == diffuseIn.z,
            "Hue-preserving HDR roll-off leaves diffuse pixels (<= 0.96 linear) bit-identical");

      const gsfilm::Vec3 neonRed = {2.80f, 0.35f, 0.08f};
      const gsfilm::Vec3 rolledRed = gsfilm::softRollHdrRgbHuePreserving(neonRed);
      // Verify bounded <= 1.0, monotonic R > G > B, and pure red hue preserved (not skewed toward yellow!)
      const float origRatio = (neonRed.y - neonRed.z) / (neonRed.x - neonRed.z);
      const float rolledRatio = (rolledRed.y - rolledRed.z) / fmaxf(1e-5f, rolledRed.x - rolledRed.z);
      check(rolledRed.x <= 1.0f && rolledRed.x > rolledRed.y && rolledRed.y > rolledRed.z &&
            std::fabs(rolledRatio - origRatio) < 0.01f,
            "Hue-preserving HDR roll-off compresses super-bright neon without red->yellow hue skew");

#ifdef GSF_ENABLE_CUDA
      int devCount = 0;
      if (cudaGetDeviceCount(&devCount) == cudaSuccess && devCount > 0) {
        ReleaseGradeSplitCudaPool();
        const int fw = 128, fh = 72;
        std::vector<float> fIn(fw * fh * 4, 0.45f), fCpu(fw * fh * 4, 0.0f), fGpu(fw * fh * 4, 0.0f);
        for (int i = 0; i < fw * fh; ++i) {
          fIn[i * 4 + 0] = 0.25f + 0.55f * (float(i % fw) / float(fw));
          fIn[i * 4 + 1] = 0.20f + 0.40f * (float(i / fw) / float(fh));
          fIn[i * 4 + 2] = 0.30f;
          fIn[i * 4 + 3] = 1.0f;
        }
        gsfilm::KernelParams pFast{};
        pFast.filmEnabled = 1; pFast.printEnabled = 1; pFast.grainEnabled = 1; pFast.grainAmount = 0.22f;
        pFast.halationEnabled = 0; pFast.bloomEnabled = 0; pFast.vignetteEnabled = 0; pFast.softFocus = 0.0f;
        pFast.chromaticAberration = 0.0f; pFast.damageEnabled = 0;
        gsfilm::runCpuFullPipelineRGBA(fIn.data(), fCpu.data(), fw, fh, pFast);

        float *dIn = nullptr, *dOut = nullptr;
        const size_t nBytes = fIn.size() * sizeof(float);
        cudaMalloc(&dIn, nBytes); cudaMalloc(&dOut, nBytes);
        cudaMemcpy(dIn, fIn.data(), nBytes, cudaMemcpyHostToDevice);
        cudaStream_t stFast = nullptr; cudaStreamCreate(&stFast);
        const bool okFast = RunGradeSplitCudaPipeline(stFast, fw, fh, &pFast, dIn, dOut);
        cudaStreamSynchronize(stFast);
        const size_t fastPoolBytes = GetGradeSplitCudaPoolBytes();
        cudaMemcpy(fGpu.data(), dOut, nBytes, cudaMemcpyDeviceToHost);
        double fastMae = 0.0;
        for (size_t i = 0; i < fCpu.size(); ++i) fastMae += std::fabs(fCpu[i] - fGpu[i]);
        fastMae /= static_cast<double>(fCpu.size());
        std::printf("  Zero-VRAM Fused CUDA Fast Path: poolBytes=%zu | CPU/GPU MAE=%.6f\n", fastPoolBytes, fastMae);
        check(okFast && fastPoolBytes == 0u && fastMae < 0.0005,
              "Zero-VRAM fused CUDA fast path allocates 0 pool bytes and matches CPU reference");
        cudaStreamDestroy(stFast); cudaFree(dIn); cudaFree(dOut);
      }
#endif
    }
  }

  std::printf("\nSUMMARY: %d passed, %d failed.\n", g_passed, g_failed);
  return g_failed == 0 ? 0 : 1;
}
