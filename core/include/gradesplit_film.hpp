// GradeSplitFilm — C++17 / CUDA Physical Film Engine (Apache-2.0)
// Equation-for-equation mirror of src/engine/filmResponseEngine.ts & photochemicalEngine.ts:
//   - Hurter-Driffield (H&D) C1 two-branch tanh curves
//   - Beer-Lambert CMY optical density & transmittance
//   - Row-normalized DIR interlayer couplers in density space
//   - Film Developer / Highlight Compression / Film Expand / CMY Color Head
//   - Physical Double-Inversion Film Print + RGB Printer Lights
#pragma once

#include <cmath>
#include <cstdint>
#include "gradesplit_color.hpp"
#include "gradesplit_params.h"
#include "gradesplit_profiles.h"

namespace gsfilm {

constexpr float kMidGrayLinear = 0.18f;
constexpr float kLog10MidGray = -0.7447274948966939f;
constexpr float kNominalNegGamma = 0.65f;
constexpr float kLog10_2 = 0.3010299956639812f;

GSF_HOST_DEVICE inline float computeHDMidDensity(const HDChannelCurve& curve) {
  const float span = fmaxf(0.1f, curve.dMax - curve.dMin);
  const float asym = clampf(0.48f + 0.14f * (curve.shoulderSoftness - curve.toeSoftness), 0.28f, 0.72f);
  return curve.dMin + span * asym;
}

GSF_HOST_DEVICE inline float evalHurterDriffieldDensity(
    float log10RelE, const HDChannelCurve& curve, float pushPullEv = 0.0f, float contrastDelta = 0.0f) {
  const float span = fmaxf(0.1f, curve.dMax - curve.dMin);
  const float effGamma = fmaxf(0.15f, curve.gamma * (1.0f + pushPullEv * 0.085f) * (1.0f + contrastDelta * 0.65f));
  const float effToe = clampf(curve.toeSoftness - pushPullEv * 0.03f, 0.04f, 0.95f);
  const float effShoulder = clampf(curve.shoulderSoftness + pushPullEv * 0.03f, 0.04f, 0.95f);
  const float asym = clampf(0.48f + 0.14f * (effShoulder - effToe), 0.28f, 0.72f);

  const float dMid = curve.dMin + span * asym;
  const float upperSpan = fmaxf(0.05f, curve.dMax - dMid);
  const float lowerSpan = fmaxf(0.05f, dMid - curve.dMin);
  const float u = log10RelE + curve.logEOffset + pushPullEv * kLog10_2 * 0.32f;

  if (u >= 0.0f) {
    return dMid + upperSpan * tanhf((effGamma / upperSpan) * u);
  }
  return dMid + lowerSpan * tanhf((effGamma / lowerSpan) * u);
}

// C² highlight soft-knee (mirror of compressionSoftKneeC2 in src/engine/photochemicalEngine.ts).
// Maps Y in [sh, 1] -> [sh, wp] with slope 1 and zero curvature at the knee (no kink -> no banding) and
// strictly monotonic: g(u) = u / (1 + (u/m)^p)^(1/p), m solved so that g(1 - sh) == wp - sh.
GSF_HOST_DEVICE inline float compressionSoftKneeC2(float Y, float sh, float wp, float rollOff) {
  const float L = fmaxf(1e-4f, 1.0f - sh);
  const float W = fmaxf(1e-4f, wp - sh);
  if (L - W < 1e-4f) return Y; // white point at 1.0: nothing to compress
  const float u = Y - sh;
  const float pw = 2.0f + 2.0f * clamp01(rollOff);
  const float m = L / powf(powf(L / W, pw) - 1.0f, 1.0f / pw);
  return sh + u / powf(1.0f + powf(u / m, pw), 1.0f / pw);
}

GSF_HOST_DEVICE inline Vec3 applyDirCouplerMatrix(Vec3 d, const float m[9], float strength) {
  const float alpha = clampf(strength, 0.0f, 2.0f);
  if (alpha <= 1e-5f) return d;

  auto rowDot = [&](int i0, int i1, int i2) -> float {
    const float sum = m[i0] + m[i1] + m[i2];
    if (fabsf(sum) < 1e-6f) return d.x;
    const float inv = 1.0f / sum;
    return (m[i0] * d.x + m[i1] * d.y + m[i2] * d.z) * inv;
  };
  const float rawC = rowDot(0, 1, 2);
  const float rawM = rowDot(3, 4, 5);
  const float rawY = rowDot(6, 7, 8);
  return {
    d.x + (rawC - d.x) * alpha,
    d.y + (rawM - d.y) * alpha,
    d.z + (rawY - d.z) * alpha
  };
}

GSF_HOST_DEVICE inline Vec3 applyCmyOpticalDensity(
    Vec3 d, float cyan, float magenta, float yellow, bool densityComp) {
  if (fabsf(cyan) <= 1e-5f && fabsf(magenta) <= 1e-5f && fabsf(yellow) <= 1e-5f) {
    return d;
  }
  float ddC = cyan * 0.16f;
  float ddM = magenta * 0.16f;
  float ddY = yellow * 0.16f;
  if (densityComp) {
    const float meanD = 0.2126f * ddC + 0.7152f * ddM + 0.0722f * ddY;
    ddC -= meanD;
    ddM -= meanD;
    ddY -= meanD;
  }
  return {d.x - ddC, d.y - ddM, d.z - ddY};
}

GSF_HOST_DEVICE inline Vec3 applySubtractiveDyeDensityLinear(Vec3 c, float amount) {
  if (amount <= 1e-4f) return c;
  const float maxC = fmaxf(c.x, fmaxf(c.y, fmaxf(c.z, 1e-6f)));
  const float minC = fmaxf(0.0f, fminf(c.x, fminf(c.y, c.z)));
  const float purity = clamp01((maxC - minC) / maxC);
  const float atten = powf(10.0f, -purity * purity * amount * 0.28f);
  return {c.x * atten, c.y * atten, c.z * atten};
}

GSF_HOST_DEVICE inline Vec3 applySoftSatDisplay(Vec3 c, float sat) {
  if (fabsf(sat - 1.0f) <= 0.001f) return {clamp01(c.x), clamp01(c.y), clamp01(c.z)};
  const float Y = luma709(c);
  const float dr = (c.x - Y) * sat;
  const float dg = (c.y - Y) * sat;
  const float db = (c.z - Y) * sat;
  float scale = 1.0f;
  const float ds[3] = {dr, dg, db};
  for (int i = 0; i < 3; ++i) {
    if (Y + ds[i] < 0.004f && ds[i] < -1e-6f) {
      scale = fminf(scale, fmaxf(0.0f, (Y - 0.004f) / -ds[i]));
    } else if (Y + ds[i] > 0.996f && ds[i] > 1e-6f) {
      scale = fminf(scale, fmaxf(0.0f, (0.996f - Y) / ds[i]));
    }
  }
  return {clamp01(Y + dr * scale), clamp01(Y + dg * scale), clamp01(Y + db * scale)};
}

// Physical Film Negative / Slide / B&W emulsion in Scene-Linear RGB
GSF_HOST_DEVICE inline Vec3 evaluateNegativeSceneLinear(
    Vec3 lin, const FilmProfileData& prof, float pushPullEv, float density, float dirStrength) {
  const float push = clampf(pushPullEv, -2.0f, 2.0f);
  const float densityScale = clampf(0.4f + density * 1.2f, 0.2f, 1.8f);

  float eR = fmaxf(1e-6f, lin.x);
  float eG = fmaxf(1e-6f, lin.y);
  float eB = fmaxf(1e-6f, lin.z);
  if (prof.category == 2) {
    const float wSum = fmaxf(1e-6f, prof.spectralSensitivity[0] + prof.spectralSensitivity[1] + prof.spectralSensitivity[2]);
    const float mono = fmaxf(1e-6f,
        (prof.spectralSensitivity[0] * eR + prof.spectralSensitivity[1] * eG + prof.spectralSensitivity[2] * eB) / wSum);
    eR = eG = eB = mono;
  }

  const float logER = log10f(eR) - kLog10MidGray;
  const float logEG = log10f(eG) - kLog10MidGray;
  const float logEB = log10f(eB) - kLog10MidGray;

  const float netC = fmaxf(0.0f, evalHurterDriffieldDensity(logER, prof.curveR, push) - prof.curveR.dMin);
  const float netM = fmaxf(0.0f, evalHurterDriffieldDensity(logEG, prof.curveG, push) - prof.curveG.dMin);
  const float netY = fmaxf(0.0f, evalHurterDriffieldDensity(logEB, prof.curveB, push) - prof.curveB.dMin);

  Vec3 rel = {
    netC - (computeHDMidDensity(prof.curveR) - prof.curveR.dMin),
    netM - (computeHDMidDensity(prof.curveG) - prof.curveG.dMin),
    netY - (computeHDMidDensity(prof.curveB) - prof.curveB.dMin)
  };

  if (prof.category != 2) {
    rel = applyDirCouplerMatrix(rel, prof.dirMatrix, dirStrength);
  }

  const float invRefGamma = 1.0f / kNominalNegGamma;
  Vec3 s = {
    kMidGrayLinear * powf(10.0f, rel.x * invRefGamma),
    kMidGrayLinear * powf(10.0f, rel.y * invRefGamma),
    kMidGrayLinear * powf(10.0f, rel.z * invRefGamma)
  };

  if (prof.category != 2) {
    s = applySubtractiveDyeDensityLinear(s, prof.subtractiveDensity * densityScale);
    const float Ylin = fmaxf(0.0f, luma709(s));
    const float yNorm = Ylin / (Ylin + 0.35f);
    const float wSh = powf(1.0f - yNorm, 2.2f) * fminf(1.0f, yNorm * 8.0f);
    const float wMid = 4.0f * yNorm * (1.0f - yNorm);
    const float wHi = powf(yNorm, 2.0f) * fminf(1.0f, (1.0f - yNorm) * 6.0f);

    const float tR = prof.tintShadows[0] * wSh + prof.tintMidtones[0] * wMid + prof.tintHighlights[0] * wHi;
    const float tG = prof.tintShadows[1] * wSh + prof.tintMidtones[1] * wMid + prof.tintHighlights[1] * wHi;
    const float tB = prof.tintShadows[2] * wSh + prof.tintMidtones[2] * wMid + prof.tintHighlights[2] * wHi;

    s.x = fmaxf(0.0f, s.x * exp2f(tR * 3.0f));
    s.y = fmaxf(0.0f, s.y * exp2f(tG * 3.0f));
    s.z = fmaxf(0.0f, s.z * exp2f(tB * 3.0f));

    const float sat = prof.saturation * (1.0f + push * 0.04f);
    if (fabsf(sat - 1.0f) > 1e-3f) {
      const float Ys = fmaxf(1e-6f, luma709(s));
      const float dr = (s.x - Ys) * sat;
      const float dg = (s.y - Ys) * sat;
      const float db = (s.z - Ys) * sat;
      float sc = 1.0f;
      if (Ys + dr < 0.0f && dr < -1e-6f) sc = fminf(sc, fmaxf(0.0f, (Ys * 0.98f) / -dr));
      if (Ys + dg < 0.0f && dg < -1e-6f) sc = fminf(sc, fmaxf(0.0f, (Ys * 0.98f) / -dg));
      if (Ys + db < 0.0f && db < -1e-6f) sc = fminf(sc, fmaxf(0.0f, (Ys * 0.98f) / -db));
      s = {fmaxf(0.0f, Ys + dr * sc), fmaxf(0.0f, Ys + dg * sc), fmaxf(0.0f, Ys + db * sc)};
    }
  }
  return s;
}

// Physical Double-Inversion Film Print in linear light -> Display-Linear Rec.709 [0..1]
GSF_HOST_DEVICE inline Vec3 evaluateFilmPrintSceneLinear(
    Vec3 lin, const PrintProfileData& pr,
    float exposureEv, float pLightR, float pLightG, float pLightB,
    float contrast, float density, float saturation,
    float shadowWarm = 0.0f, float shadowTint = 0.0f,
    float highlightWarm = 0.0f, float highlightTint = 0.0f) {
  const float expEv = clampf(exposureEv, -1.5f, 1.5f);
  const float evR = expEv + clampf(pLightR, -12.0f, 12.0f) / 24.0f;
  const float evG = expEv + clampf(pLightG, -12.0f, 12.0f) / 24.0f;
  const float evB = expEv + clampf(pLightB, -12.0f, 12.0f) / 24.0f;
  const float contrastDelta = clampf(contrast, -0.4f, 0.5f);
  const float densityScale = clampf(0.4f + density * 1.2f, 0.2f, 1.8f);

  const float logEPR = -kNominalNegGamma * (log10f(fmaxf(1e-6f, lin.x)) - kLog10MidGray) - evR * kLog10_2 * kNominalNegGamma;
  const float logEPG = -kNominalNegGamma * (log10f(fmaxf(1e-6f, lin.y)) - kLog10MidGray) - evG * kLog10_2 * kNominalNegGamma;
  const float logEPB = -kNominalNegGamma * (log10f(fmaxf(1e-6f, lin.z)) - kLog10MidGray) - evB * kLog10_2 * kNominalNegGamma;

  auto evalCh = [&](float logEP, const HDChannelCurve& curve) -> float {
    const float dAnchor = clampf(curve.dMin + 0.7447f, curve.dMin + 0.25f, curve.dMax - 0.35f);
    const float upperSpan = curve.dMax - dAnchor;
    const float lowerSpan = dAnchor - curve.dMin;
    const float effGamma = fmaxf(0.3f, curve.gamma * (1.0f + contrastDelta * 0.7f));
    const float u = logEP + curve.logEOffset;
    if (u >= 0.0f) return dAnchor + upperSpan * tanhf((effGamma / upperSpan) * u);
    return dAnchor + lowerSpan * tanhf((effGamma / lowerSpan) * u);
  };

  const float dC0 = evalCh(logEPR, pr.curveR);
  const float dM0 = evalCh(logEPG, pr.curveG);
  const float dY0 = evalCh(logEPB, pr.curveB);

  Vec3 dirNet = applyDirCouplerMatrix(
      {dC0 - pr.curveR.dMin, dM0 - pr.curveG.dMin, dY0 - pr.curveB.dMin},
      pr.dirMatrix, 1.0f);
  const float dC = pr.curveR.dMin + fmaxf(0.0f, dirNet.x);
  const float dM = pr.curveG.dMin + fmaxf(0.0f, dirNet.y);
  const float dY = pr.curveB.dMin + fmaxf(0.0f, dirNet.z);

  auto projNorm = [&](float d, const HDChannelCurve& curve) -> float {
    const float t = powf(10.0f, -d);
    const float tWhite = powf(10.0f, -curve.dMin);
    const float tBlack = powf(10.0f, -curve.dMax);
    const float norm = (t - tBlack) / fmaxf(1e-6f, tWhite - tBlack);
    return clamp01(pr.blackFloor + norm * (pr.whiteClip - pr.blackFloor));
  };

  Vec3 p = {projNorm(dC, pr.curveR), projNorm(dM, pr.curveG), projNorm(dY, pr.curveB)};
  p = applySubtractiveDyeDensityLinear(p, pr.subtractiveDensity * densityScale);

  const float Ylin = fmaxf(0.0f, luma709(p));
  const float yDisp = powf(clamp01(Ylin), 1.0f / 2.4f);
  // Exact profile base split weights (bit-locked to src/engine/filmResponseEngine.ts!)
  const float wSh = powf(1.0f - yDisp, 2.2f) * fminf(1.0f, yDisp * 8.0f);
  const float wHi = powf(yDisp, 2.2f) * fminf(1.0f, (1.0f - yDisp) * 5.0f);
  // Extended highlight/shadow trim weights so Split-Tone controls tint creamy skies (0.65..0.95) cleanly
  const float wShTrim = powf(1.0f - yDisp, 2.0f) * fminf(1.0f, yDisp * 8.0f + 0.15f);
  const float wHiTrim = powf(yDisp, 2.0f) * fminf(1.0f, (1.0f - yDisp) * 12.0f + 0.25f);

  const float shTrimR = shadowWarm * 0.22f - shadowTint * 0.10f;
  const float shTrimG = shadowTint * 0.22f;
  const float shTrimB = -shadowWarm * 0.22f - shadowTint * 0.10f;
  const float hiTrimR = highlightWarm * 0.22f - highlightTint * 0.10f;
  const float hiTrimG = highlightTint * 0.22f;
  const float hiTrimB = -highlightWarm * 0.22f - highlightTint * 0.10f;

  Vec3 dDisp = {
    clamp01(powf(clamp01(p.x), 1.0f / 2.4f) + pr.shadowSplitRgb[0] * wSh + pr.highlightSplitRgb[0] * wHi + shTrimR * wShTrim + hiTrimR * wHiTrim),
    clamp01(powf(clamp01(p.y), 1.0f / 2.4f) + pr.shadowSplitRgb[1] * wSh + pr.highlightSplitRgb[1] * wHi + shTrimG * wShTrim + hiTrimG * wHiTrim),
    clamp01(powf(clamp01(p.z), 1.0f / 2.4f) + pr.shadowSplitRgb[2] * wSh + pr.highlightSplitRgb[2] * wHi + shTrimB * wShTrim + hiTrimB * wHiTrim)
  };
  const float sat = pr.saturation * (1.0f + clampf(saturation, -0.5f, 0.5f) * 0.6f);
  dDisp = applySoftSatDisplay(dDisp, sat);
  return {powf(dDisp.x, 2.4f), powf(dDisp.y, 2.4f), powf(dDisp.z, 2.4f)};
}

// Runtime POD parameter bundle specifically indexed for C++/CUDA kernels
struct KernelParams {
  // Master Look Mix (0.0 = Input CST only, 1.0 = Full 8-module Film + Optical Engine)
  float masterMix = 1.0f;

  // Input
  int32_t inputSpaceIdx = 0;
  float exposureEv = 0.0f;
  float tempShift = 0.0f;
  float tintShift = 0.0f;

  // Film Negative + Developer + Compression + Expand + CMY
  int32_t filmEnabled = 0;
  int32_t filmProfileIdx = 1; // gs-daylight-250d
  float pushPullEv = 0.0f;
  float filmDensity = 0.5f;
  float dirCouplerStrength = 1.0f;

  int32_t developerEnabled = 0;
  float developerContrast = 0.0f;
  float developerGamma = 0.0f;
  float colorSeparation = 0.0f;
  float colorBoost = 0.0f;

  int32_t compressionEnabled = 0;
  float compressionRollOff = 0.45f;
  float compressionShoulder = 0.72f;
  float compressionWhitePoint = 0.98f;
  float compressionShadowProtect = 0.5f;

  int32_t expandEnabled = 0;
  float expandBlackPoint = 0.0f;
  float expandWhitePoint = 1.0f;
  float expandShadowRecovery = 0.0f;
  float expandHighlightRecovery = 0.0f;

  int32_t cmyEnabled = 0;
  float cmyCyan = 0.0f;
  float cmyMagenta = 0.0f;
  float cmyYellow = 0.0f;
  int32_t cmyDensityComp = 1;

  // Print
  int32_t printEnabled = 0;
  int32_t printProfileIdx = 0; // gs-print-cinema-d65
  float printExposureEv = 0.0f;
  float printerLightR = 0.0f;
  float printerLightG = 0.0f;
  float printerLightB = 0.0f;
  float printContrast = 0.0f;
  float printDensity = 0.5f;
  float printSaturation = 0.0f;
  float printMix = 1.0f;
  float printShadowWarm = 0.0f;
  float printShadowTint = 0.0f;
  float printHighlightWarm = 0.0f;
  float printHighlightTint = 0.0f;

  // Grain (PCG32)
  int32_t grainEnabled = 0;
  int32_t grainFormatIdx = 2; // 0=8mm, 1=16mm, 2=35mm, 3=65mm
  int32_t grainIso = 250;
  float grainAmount = 0.25f;
  float grainSize = 1.0f;
  float grainRoughness = 0.5f;
  float grainChroma = 0.30f;
  float grainShadows = 0.45f;
  float grainMidtones = 0.90f;
  float grainHighlights = 0.30f;
  uint32_t grainSeed = 1337u;
  uint32_t frameIndex = 1u;

  // Halation
  int32_t halationEnabled = 0;
  float halationAmount = 0.35f;
  float halationThreshold = 0.72f;
  float halationRadius = 1.0f;
  float halationHue = 0.0f;
  float halationAmp = 1.0f;

  // Bloom
  int32_t bloomEnabled = 0;
  float bloomAmount = 0.25f;
  float bloomThreshold = 0.68f;
  float bloomRadius = 1.0f;
  float bloomWarmth = 0.12f;

  // Lens Optics
  int32_t vignetteEnabled = 0;
  float vignetteExposure = -0.45f;
  float vignetteRadius = 0.78f;
  float vignetteFeather = 0.55f;
  float vignetteCenterX = 0.5f;
  float vignetteCenterY = 0.5f;
  float chromaticAberration = 0.0f;
  float softFocus = 0.0f;
  int32_t damageEnabled = 0;
  float damageDust = 0.0f;
  float damageScratches = 0.0f;
  float damageFlicker = 0.0f;
  float damageGateWeave = 0.0f;
  float damageAging = 0.0f;

  // Semantic OKLCh Guards (0.0 = bypassed for exact legacy parity)
  float skinProtection = 0.0f;
  float foliageProtection = 0.0f;
  float earthRichness = 0.0f;

  // 6-Hue Subtractive Dye Calibration in OKLCh (0.0 = bypassed for exact legacy parity!)
  float dyeRedHue = 0.0f;    // deg [-30..+30]
  float dyeYellowHue = 0.0f; // deg [-30..+30]
  float dyeGreenHue = 0.0f;  // deg [-30..+30]
  float dyeCyanHue = 0.0f;   // deg [-30..+30]
  float dyeBlueHue = 0.0f;   // deg [-35..+35]
  float dyeBlueSat = 0.0f;   // [-0.5..+0.6]
  float dyeGreenSat = 0.0f;  // [-0.5..+0.6]
  float dyeWarmSat = 0.0f;   // [-0.5..+0.6]
};

// Exact Björn Ottosson Display Rec.709 -> OKLab / OKLCh helpers for semantic skin & foliage guards
GSF_HOST_DEVICE inline Vec3 displayRgbToOklab(Vec3 c) {
  const float r = powf(clamp01(c.x), 2.4f);
  const float g = powf(clamp01(c.y), 2.4f);
  const float b = powf(clamp01(c.z), 2.4f);
  const float l = cbrtf(fmaxf(0.0f, 0.4122214708f * r + 0.5363325363f * g + 0.0514459929f * b));
  const float m = cbrtf(fmaxf(0.0f, 0.2119034982f * r + 0.6806995451f * g + 0.1073969566f * b));
  const float s = cbrtf(fmaxf(0.0f, 0.0883024619f * r + 0.2817188376f * g + 0.6299787005f * b));
  return {
    0.2104542553f * l + 0.7936177850f * m - 0.0040720468f * s,
    1.9779984951f * l - 2.4285922050f * m + 0.4505937099f * s,
    0.0259040371f * l + 0.7827717662f * m - 0.8086757660f * s
  };
}

GSF_HOST_DEVICE inline Vec3 oklabToDisplayRgb(Vec3 lab) {
  const float l_ = lab.x + 0.3963377774f * lab.y + 0.2158037573f * lab.z;
  const float m_ = lab.x - 0.1055613458f * lab.y - 0.0638541728f * lab.z;
  const float s_ = lab.x - 0.0894841775f * lab.y - 1.2914855480f * lab.z;
  const float l = l_ * l_ * l_;
  const float m = m_ * m_ * m_;
  const float s = s_ * s_ * s_;
  const float r = fmaxf(0.0f,  4.0767416621f * l - 3.3077115913f * m + 0.2309699292f * s);
  const float g = fmaxf(0.0f, -1.2684380046f * l + 2.6097574011f * m - 0.3413193965f * s);
  const float b = fmaxf(0.0f, -0.0041960863f * l - 0.7034186147f * m + 1.7076147010f * s);
  return {linearToDisplayRec709Ch(r), linearToDisplayRec709Ch(g), linearToDisplayRec709Ch(b)};
}

GSF_HOST_DEVICE inline float angleDiffDeg(float a, float b) {
  float d = a - b;
  while (d > 180.0f) d -= 360.0f;
  while (d < -180.0f) d += 360.0f;
  return d;
}

GSF_HOST_DEVICE inline float smoothstep01(float x, float a, float b) {
  const float t = clamp01((x - a) / (b - a));
  return t * t * (3.0f - 2.0f * t);
}

// Skin mask in OKLCh (the "gsf_msk_skin" weight, 0..1) from the BASE (pre-grade) colour.
// Calibrated on Fitzpatrick I-VI swatches incl. tungsten / mixed-light casts (see gradesplit_core_tests.cpp):
//  - hue centre 48 deg; tolerance toward red (brick) is tight (12 deg) while the tolerance toward yellow
//    grows with lightness (13 -> 21 deg): light skin under tungsten drifts to 65-70 deg, dark wood does not
//  - chroma gate 0.016..0.040 up, falls 0.125..0.19 (skin under tungsten reaches ~0.14, saturated orange 0.18)
//  - lightness covers very light skin (up to L 0.985) and very dark skin (from L 0.18)
// Mirror of skinMaskOklch in src/engine/filmResponseEngine.ts.
GSF_HOST_DEVICE inline float skinMaskOklch(float L, float C, float hDeg) {
  if (!(C > 0.016f && L > 0.18f && L < 0.985f)) return 0.0f;
  const float dh = angleDiffDeg(hDeg, 48.0f);
  const float sigma = dh < 0.0f ? 12.0f : 13.0f + 8.0f * smoothstep01(L, 0.55f, 0.80f);
  const float wHue = expf(-(dh * dh) / (2.0f * sigma * sigma));
  const float wChr = clamp01((C - 0.016f) / 0.024f) * clamp01((0.19f - C) / 0.065f);
  const float wLum = clamp01((L - 0.18f) / 0.12f) * clamp01((1.0f - L) / 0.07f);
  return wHue * wChr * wLum;
}

// Normalised Gaussian hue sectors Red/Yellow/Green/Cyan/Blue (centres 28/92/142/198/256 deg).
// Weights sum to exactly 1 at every hue (partition of unity): a uniform dye trim moves every hue equally, with no
// uncovered gap (the raw Gaussians left magenta at ~10% coverage and over-covered lime/turquoise at ~125%).
GSF_HOST_DEVICE inline void dyeSectorWeights(float hDeg, float w[5]) {
  const float centers[5] = {28.0f, 92.0f, 142.0f, 198.0f, 256.0f};
  const float sigmas[5] = {24.0f, 24.0f, 26.0f, 26.0f, 30.0f};
  float sum = 0.0f;
  for (int i = 0; i < 5; ++i) {
    const float d = angleDiffDeg(hDeg, centers[i]);
    w[i] = expf(-(d * d) / (2.0f * sigmas[i] * sigmas[i]));
    sum += w[i];
  }
  const float inv = 1.0f / fmaxf(1e-4f, sum);
  for (int i = 0; i < 5; ++i) w[i] *= inv;
}

GSF_HOST_DEVICE inline Vec3 applySemanticOklchGuards(
    Vec3 cGraded, Vec3 cBase, const KernelParams& p) {
  const bool hasDye =
      fabsf(p.dyeRedHue) > 0.05f || fabsf(p.dyeYellowHue) > 0.05f ||
      fabsf(p.dyeGreenHue) > 0.05f || fabsf(p.dyeCyanHue) > 0.05f ||
      fabsf(p.dyeBlueHue) > 0.05f || fabsf(p.dyeBlueSat) > 0.002f ||
      fabsf(p.dyeGreenSat) > 0.002f || fabsf(p.dyeWarmSat) > 0.002f;
  if (p.skinProtection <= 0.001f && p.foliageProtection <= 0.001f && p.earthRichness <= 0.001f && !hasDye) {
    return cGraded;
  }
  const Vec3 labB = displayRgbToOklab(cBase);
  const Vec3 labG = displayRgbToOklab(cGraded);

  const float cB = sqrtf(labB.y * labB.y + labB.z * labB.z);
  float cG = sqrtf(labG.y * labG.y + labG.z * labG.z);
  if (cB < 0.012f && cG < 0.012f) return cGraded;

  const float radToDeg = 57.2957795f;
  const float degToRad = 0.0174532925f;
  const float hB = atan2f(labB.z, labB.y) * radToDeg;
  float hG = atan2f(labG.z, labG.y) * radToDeg;
  float L = labG.x;

  // 0. 6-Hue Subtractive Dye Calibration (smooth Gaussian OKLCh hue sectors — neutrals remain 100% untouched!)
  if (hasDye && cG > 0.015f) {
    const float chrGate = clamp01((cG - 0.015f) / 0.045f);
    float sw[5];
    dyeSectorWeights(hG, sw);
    const float wR = sw[0], wY = sw[1], wG = sw[2], wC = sw[3], wB = sw[4];

    const float hueShift =
        wR * p.dyeRedHue + wY * p.dyeYellowHue + wG * p.dyeGreenHue +
        wC * p.dyeCyanHue + wB * p.dyeBlueHue;
    hG += hueShift * chrGate;

    const float satTrim =
        (wB + wC * 0.7f) * p.dyeBlueSat +
        (wG + wY * 0.55f) * p.dyeGreenSat +
        (wR + wY * 0.45f) * p.dyeWarmSat;
    if (fabsf(satTrim) > 0.002f) {
      const float mult = clampf(1.0f + satTrim * chrGate, 0.40f, 1.65f);
      cG *= mult;
      // Subtractive dye density coupling: more dye chroma subtly deepens luminance like real film!
      if (satTrim > 0.0f) {
        L *= (1.0f - clampf(satTrim * cG * 0.22f * chrGate, 0.0f, 0.08f));
      }
    }
  }

  // 1. Skin Tone Protection (OKLCh hue centered ~48 deg — applied AFTER dye shifts so faces stay pristine!)
  if (p.skinProtection > 0.001f) {
    const float wSkin = skinMaskOklch(labB.x, cB, hB) * clamp01(p.skinProtection);
    if (wSkin > 0.002f) {
      hG += angleDiffDeg(hB, hG) * (wSkin * 0.80f);
      const float maxSafeC = fmaxf(cB * 1.12f, 0.065f);
      if (cG > maxSafeC) {
        cG = cG + (maxSafeC - cG) * (wSkin * 0.74f);
      }
    }
  }

  // 2. Foliage Protection (tames fluorescent digital yellow-greens into deep cinematic forest greens)
  if (p.foliageProtection > 0.001f && cG > 0.030f && L > 0.15f && L < 0.88f) {
    const float dh = angleDiffDeg(hG, 134.0f);
    const float wHue = expf(-(dh * dh) / (2.0f * 22.0f * 22.0f));
    const float wChr = clamp01((cG - 0.030f) / 0.055f);
    const float wVeg = wHue * wChr * clamp01(p.foliageProtection);
    if (wVeg > 0.002f) {
      if (hG < 138.0f && hG > 95.0f) {
        hG += (138.0f - hG) * 0.14f * wVeg;
      }
      const float neonExcess = fmaxf(0.0f, cG - 0.115f);
      cG -= neonExcess * 0.42f * wVeg;
      L *= (1.0f - 0.045f * wVeg);
    }
  }

  // 3. Earth Richness (adds organic subtractive depth to wood, soil, stone, and warm golden browns)
  if (p.earthRichness > 0.001f && cG > 0.025f && L > 0.16f && L < 0.74f) {
    const float dh = angleDiffDeg(hG, 78.0f);
    const float wHue = expf(-(dh * dh) / (2.0f * 15.0f * 15.0f));
    const float wChr = clamp01((cG - 0.025f) / 0.04f) * clamp01((0.18f - cG) / 0.06f);
    const float wEarth = wHue * wChr * clamp01(p.earthRichness);
    if (wEarth > 0.002f) {
      cG *= (1.0f + 0.14f * wEarth);
      L *= (1.0f - 0.035f * wEarth);
    }
  }

  const float hRad = hG * degToRad;
  return oklabToDisplayRgb({clamp01(L), cG * cosf(hRad), cG * sinf(hRad)});
}

// Complete per-pixel Color + Film Engine stage (Output: linear RGB [0..inf) ready for Optical Engine!)
GSF_HOST_DEVICE inline Vec3 evaluateFilmColorStageToLinear(Vec3 inRgb, const KernelParams& p) {
  float scenePeakLin = 0.0f;
  Vec3 c = applyInputStageWithPeak(inRgb, p.inputSpaceIdx, p.exposureEv, p.tempShift, p.tintShift, &scenePeakLin);
  const Vec3 cBase = c;

  // 1. Film Negative H&D + DIR
  if (p.filmEnabled) {
    const FilmProfileData prof = getFilmProfileByIndex(p.filmProfileIdx);
    const Vec3 lin = {
      displayRec709ToExtendedLinear(c.x),
      displayRec709ToExtendedLinear(c.y),
      displayRec709ToExtendedLinear(c.z)
    };
    const Vec3 negLin = evaluateNegativeSceneLinear(lin, prof, p.pushPullEv, p.filmDensity, p.dirCouplerStrength);
    c = {
      extendedLinearToDisplayRec709(negLin.x),
      extendedLinearToDisplayRec709(negLin.y),
      extendedLinearToDisplayRec709(negLin.z)
    };
  }

  // 2. Film Developer
  if (p.developerEnabled) {
    const float cExp = fmaxf(0.55f, 1.0f + p.developerContrast * 0.85f);
    const float pivot = 0.435f;
    auto applyDev = [&](float v) -> float {
      float o = pivot * powf(fmaxf(1e-5f, v) / pivot, cExp);
      if (fabsf(p.developerGamma) > 0.001f) {
        o = powf(clamp01(o), exp2f(-p.developerGamma * 0.7f));
      }
      return clamp01(o);
    };
    c = {applyDev(c.x), applyDev(c.y), applyDev(c.z)};
    const float maxC = fmaxf(c.x, fmaxf(c.y, c.z));
    const float minC = fminf(c.x, fminf(c.y, c.z));
    const float sat = maxC > 1e-4f ? (maxC - minC) / maxC : 0.0f;
    const float boostMul = 1.0f + p.colorBoost * 0.55f * (1.0f - sat * 0.65f);
    const float sepMul = 1.0f + p.colorSeparation * 0.4f;
    c = applySoftSatDisplay(c, fmaxf(0.0f, boostMul * sepMul));
    if (p.colorSeparation > 0.02f) {
      // Saturation is re-measured AFTER the soft-sat stage (mirror of applySubtractiveDensity in photochemicalEngine.ts)
      const float maxS = fmaxf(c.x, fmaxf(c.y, c.z));
      const float minS = fminf(c.x, fminf(c.y, c.z));
      const float satS = maxS > 1e-4f ? (maxS - minS) / maxS : 0.0f;
      const float fac = fmaxf(0.55f, 1.0f - satS * satS * p.colorSeparation * 0.28f * 0.42f);
      c = {clamp01(c.x * fac), clamp01(c.y * fac), clamp01(c.z * fac)};
    }
  }

  // 3. Film Compression
  if (p.compressionEnabled) {
    const float sh = clampf(p.compressionShoulder, 0.45f, 0.92f);
    const float wp = clampf(p.compressionWhitePoint, sh + 0.05f, 1.0f);
    const float Y = luma709(c);
    if (Y > 1e-5f) {
      float Yc = Y;
      if (Y <= sh) {
        if (p.compressionShadowProtect > 0.01f && Y < 0.22f) {
          const float t = 1.0f - Y / 0.22f;
          Yc = clamp01(Y + p.compressionShadowProtect * 0.025f * t * t);
        }
      } else {
        Yc = clamp01(compressionSoftKneeC2(Y, sh, wp, p.compressionRollOff));
      }
      const float ratio = Yc / Y;
      c = {clamp01(c.x * ratio), clamp01(c.y * ratio), clamp01(c.z * ratio)};
      if (Y > sh && p.compressionRollOff > 0.05f) {
        const float hiDesat = ((Y - sh) / (1.0f - sh)) * p.compressionRollOff * 0.28f;
        c = {
          clamp01(c.x + (Yc - c.x) * hiDesat),
          clamp01(c.y + (Yc - c.y) * hiDesat),
          clamp01(c.z + (Yc - c.z) * hiDesat)
        };
      }
    }
  }

  // 4. Film Expand
  if (p.expandEnabled) {
    const float bp = p.expandBlackPoint;
    const float wp = fmaxf(bp + 0.2f, p.expandWhitePoint);
    const float invSpan = 1.0f / (wp - bp);
    auto expandCh = [&](float v) -> float {
      float o = clamp01((v - bp) * invSpan);
      if (fabsf(p.expandShadowRecovery) > 0.005f) {
        o = clamp01(o + p.expandShadowRecovery * 0.14f * powf(1.0f - o, 2.4f) * fminf(1.0f, o * 6.0f));
      }
      if (fabsf(p.expandHighlightRecovery) > 0.005f) {
        o = clamp01(o - p.expandHighlightRecovery * 0.14f * powf(o, 2.4f) * fminf(1.0f, (1.0f - o) * 6.0f));
      }
      return o;
    };
    c = {expandCh(c.x), expandCh(c.y), expandCh(c.z)};
  }

  // 5. CMY Color Head (Beer-Lambert Optical Density Space)
  if (p.cmyEnabled) {
    const float Ybefore = luma709(c);
    const float midW = fminf(1.0f, Ybefore * 5.0f) * fminf(1.0f, (1.0f - Ybefore) * 4.0f + 0.25f);
    const Vec3 d = {
      log10f(fmaxf(1e-6f, displayRec709ToExtendedLinear(c.x))),
      log10f(fmaxf(1e-6f, displayRec709ToExtendedLinear(c.y))),
      log10f(fmaxf(1e-6f, displayRec709ToExtendedLinear(c.z)))
    };
    const Vec3 nd = applyCmyOpticalDensity(
        d, p.cmyCyan * midW, p.cmyMagenta * midW, p.cmyYellow * midW, p.cmyDensityComp != 0);
    c = {
      extendedLinearToDisplayRec709(powf(10.0f, nd.x)),
      extendedLinearToDisplayRec709(powf(10.0f, nd.y)),
      extendedLinearToDisplayRec709(powf(10.0f, nd.z))
    };
  }

  // 6. Double-Inversion Film Print + RGB Printer Lights
  if (p.printEnabled) {
    const PrintProfileData pr = getPrintProfileByIndex(p.printProfileIdx);
    const Vec3 lin = {
      displayRec709ToExtendedLinear(c.x),
      displayRec709ToExtendedLinear(c.y),
      displayRec709ToExtendedLinear(c.z)
    };
    const Vec3 pLin = evaluateFilmPrintSceneLinear(
        lin, pr,
        p.printExposureEv, p.printerLightR, p.printerLightG, p.printerLightB,
        p.printContrast, p.printDensity, p.printSaturation,
        p.printShadowWarm, p.printShadowTint, p.printHighlightWarm, p.printHighlightTint);
    const float mix = clamp01(p.printMix);
    const Vec3 pDisp = {
      linearToDisplayRec709Ch(pLin.x),
      linearToDisplayRec709Ch(pLin.y),
      linearToDisplayRec709Ch(pLin.z)
    };
    c = {
      clamp01(c.x + (pDisp.x - c.x) * mix),
      clamp01(c.y + (pDisp.y - c.y) * mix),
      clamp01(c.z + (pDisp.z - c.z) * mix)
    };
  }

  // 7. 6-Hue Subtractive Dye Calibration + Semantic OKLCh Skin/Foliage/Earth Protection
  c = applySemanticOklchGuards(c, cBase, p);

  // Return display-linear RGB ready for the Linear Optical Engine (Halation, Bloom, Optics, Grain).
  // Preserve extended HDR specular headroom (> 1.0) for genuinely super-white Log/HDR light sources
  // (leaving all diffuse whites <= 0.86 display untouched so colorimetry stays 100% faithful!).
  Vec3 outLin = {
    displayRec709ToLinearCh(c.x),
    displayRec709ToLinearCh(c.y),
    displayRec709ToLinearCh(c.z)
  };
  if (scenePeakLin > 1.0f) {
    const float yDisp = luma709(c);
    if (yDisp > 0.86f) {
      const float t = clamp01((yDisp - 0.86f) / 0.12f);
      const float gate = t * t * (3.0f - 2.0f * t);
      const float hdrGain = 1.0f + gate * clampf(log2f(scenePeakLin) * 0.42f, 0.0f, 1.85f);
      outLin.x *= hdrGain;
      outLin.y *= hdrGain;
      outLin.z *= hdrGain;
    }
  }
  return {fmaxf(0.0f, sanitizeFinite(outLin.x)), fmaxf(0.0f, sanitizeFinite(outLin.y)), fmaxf(0.0f, sanitizeFinite(outLin.z))};
}

} // namespace gsfilm
