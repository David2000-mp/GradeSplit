// GradeSplitFilm — C++17 / CUDA Color Space & Input CST Primitives (Apache-2.0)
// Exact mirror of src/engine/colorSpaceEngine.ts for 1:1 parity inside DaVinci Resolve OpenFX.
#pragma once

#include <cmath>
#include <cstdint>
#include "gradesplit_profiles.h"

namespace gsfilm {

struct Vec3 {
  float x;
  float y;
  float z;
};

GSF_HOST_DEVICE inline float sanitizeFinite(float v) {
  // Eliminates NaN / +Inf / -Inf from upstream RAW or float nodes before spatial blur passes
  return (v == v && v > -1e20f && v < 1e20f) ? v : 0.0f;
}

GSF_HOST_DEVICE inline Vec3 sanitizeRgb(Vec3 c) {
  return {sanitizeFinite(c.x), sanitizeFinite(c.y), sanitizeFinite(c.z)};
}

GSF_HOST_DEVICE inline float clampf(float v, float lo, float hi) {
  v = sanitizeFinite(v);
  return v < lo ? lo : (v > hi ? hi : v);
}

GSF_HOST_DEVICE inline float clamp01(float v) {
  v = sanitizeFinite(v);
  return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v);
}

GSF_HOST_DEVICE inline float luma709(Vec3 c) {
  return 0.2126f * c.x + 0.7152f * c.y + 0.0722f * c.z;
}

GSF_HOST_DEVICE inline float displayRec709ToLinearCh(float v) {
  return powf(fmaxf(0.0f, v), 2.4f);
}

GSF_HOST_DEVICE inline float linearToDisplayRec709Ch(float v) {
  return powf(clamp01(v), 1.0f / 2.4f);
}

// Exact algebraic inverse pair matching src/engine/filmResponseEngine.ts
GSF_HOST_DEVICE inline float displayRec709ToExtendedLinear(float v) {
  const float c = clamp01(v);
  const float baseLin = powf(c, 2.4f);
  if (baseLin <= 0.72f) return baseLin;
  const float excess = (baseLin - 0.72f) / 0.28f;
  return 0.72f + (0.28f * excess) / fmaxf(1e-4f, 1.0f - 0.88f * excess);
}

GSF_HOST_DEVICE inline float extendedLinearToDisplayRec709(float lin) {
  const float x = fmaxf(0.0f, lin);
  float dispLin;
  if (x <= 0.72f) {
    dispLin = x;
  } else {
    const float d = x - 0.72f;
    const float e = d / (0.28f + 0.88f * d);
    dispLin = 0.72f + 0.28f * e;
  }
  return powf(clamp01(dispLin), 1.0f / 2.4f);
}

// DaVinci Intermediate OETF decode (official Blackmagic Design whitepaper)
GSF_HOST_DEVICE inline float daVinciIntermediateToLinear(float v) {
  if (v <= 0.02740668f) {
    return v / 10.44426855f;
  }
  return powf(2.0f, (v / 0.07329248f) - 7.0f) - 0.0075f;
}

// Input OETF decode to scene-linear matching InputColorSpaceId enum order in specs/film_params.schema.json:
// 0=rec709, 1=slog3, 2=bmdfilm5, 3=logc3, 4=logc4, 5=clog3, 6=vlog, 7=dlog_m, 8=dlog,
// 9=redlog3g10, 10=applelog, 11=davinci_intermediate, 12=generic_log
GSF_HOST_DEVICE inline float decodeInputOetfToLinear(float x, int32_t spaceIdx) {
  switch (spaceIdx) {
    case 0: // rec709
      return powf(fmaxf(0.0f, x), 2.4f);
    case 1: // slog3
      if (x >= 171.2102946929f / 1023.0f) {
        return powf(10.0f, (x * 1023.0f - 420.0f) / 261.5f) * 0.19f - 0.01f;
      }
      return ((x * 1023.0f - 95.0f) * 0.01125f) / (171.2102946929f - 95.0f);
    case 2: // bmdfilm5
      // Official Blackmagic Film Gen 5 (mirror of colorSpaceEngine.ts); 18% gray at code 0.3836
      if (x < 0.100686685370811f) {
        return (x - 0.09246575342465753f) / 8.283605932402494f;
      }
      return expf((x - 0.5300133392291939f) / 0.08692876065491224f) - 0.005494072432257808f;
    case 3: // logc3 (EI 800)
      if (x > 0.1496582f) {
        return (powf(10.0f, (x - 0.385537f) / 0.2471896f) - 0.052272f) / 5.555556f;
      }
      return (x - 0.092809f) / 5.367655f;
    case 4: // logc4
      if (x >= 0.0f) {
        return (powf(2.0f, 14.0f * (x - 0.09286412512218964f) / 0.9071358748778104f + 6.0f) - 64.0f) /
               2231.8263090676883f;
      }
      return x * 0.1135972086105891f - 0.01805699611991131f;
    case 5: // clog3
      if (x < 0.097465473f) {
        return -(powf(10.0f, (0.12783901f - x) / 0.36726845f) - 1.0f) / 14.98325f;
      }
      if (x <= 0.15277891f) {
        return (x - 0.12512219f) / 1.9754798f;
      }
      return (powf(10.0f, (x - 0.12240537f) / 0.36726845f) - 1.0f) / 14.98325f;
    case 6: // vlog
      if (x >= 0.181f) {
        return powf(10.0f, (x - 0.598206f) / 0.241514f) - 0.00873f;
      }
      return (x - 0.125f) / 5.6f;
    case 7: { // dlog_m (calibrated C-infinity DJI D-Log M 10-bit)
      if (x <= 0.0f) return 0.0f;
      const float x4 = x * x * x * x;
      return 0.80078f * powf(x, 2.77886f) + 0.007031f * x4 * (expf(6.650844f * x) - 1.0f);
    }
    case 8: // dlog
      if (x > 0.14f) {
        return (powf(10.0f, (x - 0.584555f) / 0.256663f) - 0.00929f) / 0.9892f;
      }
      return (x - 0.0929f) / 6.025f;
    case 9: // redlog3g10
      if (x >= 0.0f) {
        return (powf(10.0f, x / 0.224282f) - 1.0f) / 155.975327f - 0.01f;
      }
      return x / 15.1927f - 0.01f;
    case 10: // applelog
      if (x >= 0.092814f) {
        return powf(2.0f, (x - 0.471856f) / 0.08550479f) - 0.00937677f;
      }
      return 0.0f;
    case 11: // davinci_intermediate
      return daVinciIntermediateToLinear(x);
    case 12: // generic_log
      return powf(10.0f, (x - 0.41f) / 0.26f) * 0.18f - 0.004f;
    default:
      return powf(fmaxf(0.0f, x), 2.4f);
  }
}

// Camera gamut -> Rec.709 linear matrices. GENERATED from INPUT_TO_REC709_MAT in src/engine/colorSpaceEngine.ts
// (exact CIE XYZ D65 from published primaries); do not edit by hand — parity is enforced by `npm run test:ofx`.
GSF_HOST_DEVICE inline Vec3 applyInputGamutToRec709(Vec3 c, int32_t spaceIdx) {
  auto mul = [&](float m0, float m1, float m2,
                 float m3, float m4, float m5,
                 float m6, float m7, float m8) -> Vec3 {
    return {
      m0 * c.x + m1 * c.y + m2 * c.z,
      m3 * c.x + m4 * c.y + m5 * c.z,
      m6 * c.x + m7 * c.y + m8 * c.z
    };
  };
  switch (spaceIdx) {
    case 1: // slog3
      return mul( 1.62694741f, -0.54013854f, -0.08680887f,
                 -0.17851553f,  1.41794093f, -0.23942540f,
                 -0.04443612f, -0.19591997f,  1.24035608f);
    case 2: // bmdfilm5
      return mul( 1.56844516f, -0.52271646f, -0.04572870f,
                 -0.08636089f,  1.34497613f, -0.25861523f,
                 -0.05204255f, -0.24914678f,  1.30118933f);
    case 3: // logc3
      return mul( 1.61752344f, -0.53728662f, -0.08023681f,
                 -0.07057274f,  1.33461306f, -0.26404032f,
                 -0.02110173f, -0.22695388f,  1.24805560f);
    case 4: // logc4
      return mul( 1.89312344f, -0.78088150f, -0.11224194f,
                 -0.20570036f,  1.34025749f, -0.13455713f,
                 -0.01270574f, -0.15218488f,  1.16489062f);
    case 5: // clog3
      return mul( 1.92386130f, -0.79876066f, -0.12510063f,
                 -0.20431085f,  1.49589851f, -0.29158766f,
                 -0.02368502f, -0.42012701f,  1.44381203f);
    case 6: // vlog
      return mul( 1.80657588f, -0.69569727f, -0.11087861f,
                 -0.17009034f,  1.30595522f, -0.13586487f,
                 -0.02520578f, -0.15446833f,  1.17967411f);
    case 7: // dlog_m
      return mul( 1.22494018f, -0.22494018f, -0.00000000f,
                 -0.04205695f,  1.04205695f,  0.00000000f,
                 -0.01963755f, -0.07863605f,  1.09827360f);
    case 8: // dlog
      return mul( 1.67472308f, -0.57978896f, -0.09493412f,
                 -0.09808773f,  1.33398371f, -0.23589597f,
                 -0.04096714f, -0.24298376f,  1.28395091f);
    case 9: // redlog3g10
      return mul( 1.98197602f, -0.90043184f, -0.08154418f,
                 -0.17814318f,  1.50046836f, -0.32232518f,
                 -0.10179597f, -0.53526346f,  1.63705943f);
    case 10: // applelog
      return mul( 1.66049100f, -0.58764114f, -0.07284986f,
                 -0.12455047f,  1.13289990f, -0.00834942f,
                 -0.01815076f, -0.10057890f,  1.11872966f);
    case 11: // davinci_intermediate
      return mul( 1.89861490f, -0.79217618f, -0.10643872f,
                 -0.16894879f,  1.48897575f, -0.32002697f,
                 -0.12153916f, -0.31567585f,  1.43721501f);
    default: // Rec.709 / Generic Log
      return c;
  }
}

// DaVinci-style luminance-preserving DRT (Scene-Linear Rec.709 -> Display Rec.709 Gamma 2.4)
GSF_HOST_DEVICE inline Vec3 sceneLinearRec709ToDisplayRec709(Vec3 cLin) {
  const float Yraw = fmaxf(0.0f, luma709(cLin));
  float r = cLin.x;
  float g = cLin.y;
  float b = cLin.z;
  const float minC = fminf(r, fminf(g, b));
  if (minC < 0.0f) {
    const float satScale = Yraw > 1e-6f ? Yraw / (Yraw - minC * 1.04f) : 0.0f;
    r = Yraw + (r - Yraw) * satScale;
    g = Yraw + (g - Yraw) * satScale;
    b = Yraw + (b - Yraw) * satScale;
  }
  const float Y = fmaxf(0.0f, 0.2126f * r + 0.7152f * g + 0.0722f * b);
  if (Y <= 1e-7f) return {0.0f, 0.0f, 0.0f};
  const float Yexp = Y * 1.28f;
  const float Ytoe = (Yexp * Yexp) / (Yexp + 0.012f);
  const float Ymapped = Ytoe / (Ytoe + 0.72f);
  const float ratio = Ymapped / Y;
  r *= ratio;
  g *= ratio;
  b *= ratio;

  const float hiDesat = powf(clamp01((Ymapped - 0.52f) / 0.48f), 1.8f) * 0.42f;
  if (hiDesat > 0.001f) {
    r += (Ymapped - r) * hiDesat;
    g += (Ymapped - g) * hiDesat;
    b += (Ymapped - b) * hiDesat;
  }
  const float maxC = fmaxf(r, fmaxf(g, b));
  if (maxC > 1.0f) {
    const float lum = fminf(0.995f, 0.2126f * r + 0.7152f * g + 0.0722f * b);
    const float t = (1.0f - lum) / fmaxf(1e-6f, maxC - lum);
    r = lum + (r - lum) * t;
    g = lum + (g - lum) * t;
    b = lum + (b - lum) * t;
  }
  return {linearToDisplayRec709Ch(r), linearToDisplayRec709Ch(g), linearToDisplayRec709Ch(b)};
}

// Applies pre-emulsion Input CST + Scene Exposure EV + Temp/Tint balance, outputting Display Rec.709 [0..1]
// Also optionally outputs unclamped scene-linear luminance peak (> 1.0) to preserve HDR specular headroom for Halation/Bloom.
GSF_HOST_DEVICE inline Vec3 applyInputStageWithPeak(
    Vec3 inRgb, int32_t spaceIdx, float exposureEv, float tempShift, float tintShift, float* outScenePeakLin) {
  inRgb = sanitizeRgb(inRgb);
  if (spaceIdx == 0 && fabsf(exposureEv) < 1e-4f && fabsf(tempShift) < 1e-4f && fabsf(tintShift) < 1e-4f) {
    if (outScenePeakLin) {
      const float maxIn = fmaxf(inRgb.x, fmaxf(inRgb.y, inRgb.z));
      *outScenePeakLin = maxIn > 1.0f ? powf(fminf(maxIn, 32.0f), 2.4f) : 0.0f;
    }
    return {clamp01(inRgb.x), clamp01(inRgb.y), clamp01(inRgb.z)};
  }
  Vec3 lin = {
    decodeInputOetfToLinear(fminf(fmaxf(inRgb.x, -0.5f), 32.0f), spaceIdx),
    decodeInputOetfToLinear(fminf(fmaxf(inRgb.y, -0.5f), 32.0f), spaceIdx),
    decodeInputOetfToLinear(fminf(fmaxf(inRgb.z, -0.5f), 32.0f), spaceIdx)
  };
  lin = applyInputGamutToRec709(lin, spaceIdx);

  const float expGain = exp2f(clampf(exposureEv, -4.0f, 4.0f));
  const float rBal = exp2f(tempShift * 0.35f + tintShift * 0.14f);
  const float gBal = exp2f(-tintShift * 0.28f);
  const float bBal = exp2f(-tempShift * 0.35f + tintShift * 0.14f);
  const float lumaNorm = 0.2126f * rBal + 0.7152f * gBal + 0.0722f * bBal;

  lin.x = sanitizeFinite(lin.x * expGain * (rBal / lumaNorm));
  lin.y = sanitizeFinite(lin.y * expGain * (gBal / lumaNorm));
  lin.z = sanitizeFinite(lin.z * expGain * (bBal / lumaNorm));
  if (spaceIdx == 0) {
    lin.x = fmaxf(0.0f, lin.x); lin.y = fmaxf(0.0f, lin.y); lin.z = fmaxf(0.0f, lin.z);
  }
  // Wide-gamut spaces keep negative lobes: sceneLinearRec709ToDisplayRec709 compresses them toward neutral
  // luminance (hue-preserving, same as colorSpaceEngine.ts) instead of hard-clipping each channel at 0.

  if (outScenePeakLin) {
    *outScenePeakLin = luma709(lin);
  }

  if (spaceIdx == 0) {
    return {linearToDisplayRec709Ch(lin.x), linearToDisplayRec709Ch(lin.y), linearToDisplayRec709Ch(lin.z)};
  }
  return sceneLinearRec709ToDisplayRec709(lin);
}

GSF_HOST_DEVICE inline Vec3 applyInputStage(Vec3 inRgb, int32_t spaceIdx, float exposureEv, float tempShift, float tintShift) {
  return applyInputStageWithPeak(inRgb, spaceIdx, exposureEv, tempShift, tintShift, nullptr);
}

// Hue-preserving HDR specular roll-off (shared identically by CUDA & CPU display encode).
// - All diffuse pixels with max(R,G,B) <= 0.96 linear pass through bit-identically (zero colorimetry drift).
// - Speculars > 0.96 linear compress their peak with a C1 hyperbolic shoulder while scaling RGB ratios
//   uniformly (preventing per-channel red->yellow / blue->cyan hue skew on LEDs & neons), paired with
//   gentle organic film-like highlight desaturation toward the compressed neutral core.
GSF_HOST_DEVICE inline Vec3 softRollHdrRgbHuePreserving(Vec3 c) {
  const float r = fmaxf(0.0f, sanitizeFinite(c.x));
  const float g = fmaxf(0.0f, sanitizeFinite(c.y));
  const float b = fmaxf(0.0f, sanitizeFinite(c.z));
  const float peak = fmaxf(r, fmaxf(g, b));
  if (peak <= 0.96f) {
    return {r, g, b};
  }
  const float excess = peak - 0.96f;
  const float peakOut = 0.96f + (0.04f * excess) / (excess + 0.04f);
  const float scale = peakOut / fmaxf(peak, 1e-6f);
  float ro = r * scale;
  float go = g * scale;
  float bo = b * scale;
  // Gentle film-emulsion core desaturation as specular energy rises well above diffuse white
  const float desat = clamp01(excess / (peak + 1.2f)) * 0.55f;
  ro += (peakOut - ro) * desat;
  go += (peakOut - go) * desat;
  bo += (peakOut - bo) * desat;
  return {clamp01(ro), clamp01(go), clamp01(bo)};
}

} // namespace gsfilm
