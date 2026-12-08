// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
// Source: profiles/**/*.gsfilm.json (14 original Apache-2.0 stocks)
// Generator: specs/sync_profiles_cpp.ts
#pragma once

#include <cstdint>

#ifdef __CUDACC__
#define GSF_HOST_DEVICE __host__ __device__
#else
#define GSF_HOST_DEVICE
#endif

namespace gsfilm {

struct HDChannelCurve {
  float dMin;
  float dMax;
  float gamma;
  float logEOffset;
  float toeSoftness;
  float shoulderSoftness;
};

struct FilmProfileData {
  int32_t category; // 0 = negative-color, 1 = slide, 2 = negative-bw
  int32_t iso;
  HDChannelCurve curveR;
  HDChannelCurve curveG;
  HDChannelCurve curveB;
  float dirMatrix[9];
  float subtractiveDensity;
  float saturation;
  float tintShadows[3];
  float tintMidtones[3];
  float tintHighlights[3];
  float spectralSensitivity[3];
};

struct PrintProfileData {
  HDChannelCurve curveR;
  HDChannelCurve curveG;
  HDChannelCurve curveB;
  float dirMatrix[9];
  float blackFloor;
  float whiteClip;
  float saturation;
  float subtractiveDensity;
  float shadowSplitRgb[3];
  float highlightSplitRgb[3];
};

constexpr int32_t kFilmProfileCount = 10;
constexpr int32_t kPrintProfileCount = 4;

inline const char* kFilmProfileIds[kFilmProfileCount] = {
  "gs-daylight-50d",
  "gs-daylight-250d",
  "gs-tungsten-500t",
  "gs-aurelia-200",
  "gs-lumen-soft-250",
  "gs-nocturne-800t",
  "gs-chromaslide-100",
  "gs-velvet-slide-50",
  "gs-argentum-400",
  "gs-ortho-80",
};

inline const char* kFilmProfileNames[kFilmProfileCount] = {
  "GradeSplit Daylight 50D (Fine Grain)",
  "GradeSplit Daylight 250D (Halide Cine)",
  "GradeSplit Tungsten 500T (Night Cine)",
  "GradeSplit Aurelia 200 (Golden Foliage)",
  "GradeSplit Lumen Soft 250 (Pastel Cine)",
  "GradeSplit Nocturne 800T (High Speed)",
  "GradeSplit ChromaSlide 100 (Reversal)",
  "GradeSplit Velvet Slide 50 (Landscape)",
  "GradeSplit Argentum 400 (B&W Panchromatic)",
  "GradeSplit Ortho 80 (B&W Orthochromatic)",
};

inline const char* kPrintProfileIds[kPrintProfileCount] = {
  "gs-print-cinema-d65",
  "gs-print-warm-d55",
  "gs-print-modern-cool",
  "gs-print-matte-editorial",
};

inline const char* kPrintProfileNames[kPrintProfileCount] = {
  "GradeSplit Cinema Print D65 (Sala 35mm)",
  "GradeSplit Warm Enlarger D55 (Dorado)",
  "GradeSplit Modern Print Cool (Limpio)",
  "GradeSplit Matte Editorial Print (Papel)",
};

GSF_HOST_DEVICE inline FilmProfileData getFilmProfileByIndex(int32_t idx) {
  switch (idx) {
    case 0: // gs-daylight-50d
      return FilmProfileData{
        0, 50,
        {0.14f, 2.38f, 0.68f, 0.0f, 0.3f, 0.42f},
        {0.14f, 2.38f, 0.68f, 0.0f, 0.3f, 0.42f},
        {0.14f, 2.38f, 0.68f, 0.0f, 0.3f, 0.42f},
        {1.07f, -0.04f, -0.03f, -0.03f, 1.06f, -0.03f, -0.02f, -0.04f, 1.06f},
        0.16f, 1.05f,
        {-0.004f, 0.001f, 0.005f},
        {0.002f, 0.001f, -0.002f},
        {0.006f, 0.002f, -0.005f},
        {0.28f, 0.59f, 0.13f}
      };
    case 1: // gs-daylight-250d
      return FilmProfileData{
        0, 250,
        {0.16f, 2.3f, 0.65f, 0.0f, 0.38f, 0.5f},
        {0.16f, 2.3f, 0.65f, 0.0f, 0.38f, 0.5f},
        {0.16f, 2.3f, 0.65f, 0.0f, 0.38f, 0.5f},
        {1.06f, -0.03f, -0.03f, -0.02f, 1.05f, -0.03f, -0.01f, -0.05f, 1.06f},
        0.15f, 1.04f,
        {-0.006f, 0.002f, 0.008f},
        {0.003f, 0.001f, -0.004f},
        {0.008f, 0.003f, -0.006f},
        {0.28f, 0.59f, 0.13f}
      };
    case 2: // gs-tungsten-500t
      return FilmProfileData{
        0, 500,
        {0.18f, 2.26f, 0.62f, 0.0f, 0.48f, 0.56f},
        {0.18f, 2.26f, 0.62f, 0.0f, 0.48f, 0.56f},
        {0.18f, 2.26f, 0.62f, 0.0f, 0.48f, 0.56f},
        {1.09f, -0.06f, -0.03f, -0.04f, 1.04f, 0.0f, -0.03f, -0.06f, 1.09f},
        0.22f, 0.99f,
        {-0.012f, 0.005f, 0.014f},
        {-0.003f, 0.002f, 0.003f},
        {0.013f, 0.004f, -0.011f},
        {0.28f, 0.59f, 0.13f}
      };
    case 3: // gs-aurelia-200
      return FilmProfileData{
        0, 200,
        {0.15f, 2.34f, 0.67f, 0.0f, 0.35f, 0.45f},
        {0.15f, 2.34f, 0.67f, 0.0f, 0.35f, 0.45f},
        {0.15f, 2.34f, 0.67f, 0.0f, 0.35f, 0.45f},
        {1.07f, -0.03f, -0.04f, 0.02f, 1.01f, -0.03f, -0.02f, -0.03f, 1.05f},
        0.18f, 1.05f,
        {-0.003f, 0.001f, 0.004f},
        {0.006f, 0.002f, -0.006f},
        {0.011f, 0.005f, -0.009f},
        {0.28f, 0.59f, 0.13f}
      };
    case 4: // gs-lumen-soft-250
      return FilmProfileData{
        0, 250,
        {0.19f, 2.18f, 0.56f, 0.0f, 0.55f, 0.65f},
        {0.19f, 2.18f, 0.56f, 0.0f, 0.55f, 0.65f},
        {0.19f, 2.18f, 0.56f, 0.0f, 0.55f, 0.65f},
        {0.99f, 0.02f, -0.01f, -0.01f, 1.02f, -0.01f, -0.02f, 0.03f, 0.99f},
        0.11f, 0.9f,
        {-0.008f, 0.004f, 0.006f},
        {-0.001f, 0.002f, 0.0f},
        {0.005f, 0.002f, -0.003f},
        {0.28f, 0.59f, 0.13f}
      };
    case 5: // gs-nocturne-800t
      return FilmProfileData{
        0, 800,
        {0.22f, 2.22f, 0.61f, 0.02f, 0.6f, 0.58f},
        {0.22f, 2.22f, 0.61f, 0.02f, 0.6f, 0.58f},
        {0.22f, 2.22f, 0.61f, 0.02f, 0.6f, 0.58f},
        {1.12f, -0.07f, -0.05f, -0.04f, 1.06f, -0.02f, -0.04f, -0.07f, 1.11f},
        0.24f, 1.03f,
        {-0.014f, 0.007f, 0.016f},
        {-0.002f, 0.001f, 0.004f},
        {0.015f, 0.004f, -0.012f},
        {0.28f, 0.59f, 0.13f}
      };
    case 6: // gs-chromaslide-100
      return FilmProfileData{
        1, 100,
        {0.1f, 2.95f, 0.84f, 0.0f, 0.18f, 0.24f},
        {0.1f, 2.95f, 0.84f, 0.0f, 0.18f, 0.24f},
        {0.1f, 2.95f, 0.84f, 0.0f, 0.18f, 0.24f},
        {1.14f, -0.08f, -0.06f, -0.05f, 1.11f, -0.06f, -0.05f, -0.07f, 1.12f},
        0.3f, 1.18f,
        {-0.006f, -0.003f, 0.01f},
        {0.003f, -0.001f, 0.001f},
        {0.006f, 0.002f, -0.005f},
        {0.28f, 0.59f, 0.13f}
      };
    case 7: // gs-velvet-slide-50
      return FilmProfileData{
        1, 50,
        {0.09f, 3.05f, 0.88f, 0.0f, 0.16f, 0.22f},
        {0.09f, 3.05f, 0.88f, 0.0f, 0.16f, 0.22f},
        {0.09f, 3.05f, 0.88f, 0.0f, 0.16f, 0.22f},
        {1.15f, -0.09f, -0.06f, -0.06f, 1.13f, -0.07f, -0.04f, -0.08f, 1.12f},
        0.34f, 1.22f,
        {-0.005f, 0.001f, 0.008f},
        {0.002f, 0.001f, -0.001f},
        {0.005f, 0.002f, -0.004f},
        {0.28f, 0.59f, 0.13f}
      };
    case 8: // gs-argentum-400
      return FilmProfileData{
        2, 400,
        {0.14f, 2.45f, 0.74f, 0.0f, 0.32f, 0.42f},
        {0.14f, 2.45f, 0.74f, 0.0f, 0.32f, 0.42f},
        {0.14f, 2.45f, 0.74f, 0.0f, 0.32f, 0.42f},
        {1.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f},
        0.0f, 0.0f,
        {0.0f, 0.0f, 0.0f},
        {0.0f, 0.0f, 0.0f},
        {0.0f, 0.0f, 0.0f},
        {0.28f, 0.59f, 0.13f}
      };
    case 9: // gs-ortho-80
      return FilmProfileData{
        2, 80,
        {0.11f, 2.65f, 0.8f, 0.0f, 0.24f, 0.34f},
        {0.11f, 2.65f, 0.8f, 0.0f, 0.24f, 0.34f},
        {0.11f, 2.65f, 0.8f, 0.0f, 0.24f, 0.34f},
        {1.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f},
        0.0f, 0.0f,
        {0.0f, 0.0f, 0.0f},
        {0.0f, 0.0f, 0.0f},
        {0.0f, 0.0f, 0.0f},
        {0.08f, 0.56f, 0.36f}
      };
    default:
      return getFilmProfileByIndex(1); // gs-daylight-250d
  }
}

GSF_HOST_DEVICE inline PrintProfileData getPrintProfileByIndex(int32_t idx) {
  switch (idx) {
    case 0: // gs-print-cinema-d65
      return PrintProfileData{
        {0.08f, 2.55f, 1.85f, 0.0f, 0.35f, 0.42f},
        {0.08f, 2.55f, 1.85f, 0.0f, 0.35f, 0.42f},
        {0.08f, 2.55f, 1.85f, 0.0f, 0.35f, 0.42f},
        {1.04f, -0.02f, -0.02f, -0.02f, 1.04f, -0.02f, -0.02f, -0.02f, 1.04f},
        0.004f, 0.988f, 1.06f, 0.18f,
        {-0.009f, 0.003f, 0.011f},
        {0.007f, 0.003f, -0.007f}
      };
    case 1: // gs-print-warm-d55
      return PrintProfileData{
        {0.08f, 2.52f, 1.8f, 0.0f, 0.38f, 0.44f},
        {0.08f, 2.52f, 1.8f, 0.0f, 0.38f, 0.44f},
        {0.08f, 2.52f, 1.8f, 0.0f, 0.38f, 0.44f},
        {1.05f, -0.02f, -0.03f, -0.01f, 1.03f, -0.02f, -0.02f, -0.02f, 1.04f},
        0.003f, 0.986f, 1.04f, 0.2f,
        {-0.005f, 0.002f, 0.007f},
        {0.012f, 0.005f, -0.011f}
      };
    case 2: // gs-print-modern-cool
      return PrintProfileData{
        {0.07f, 2.6f, 1.74f, 0.0f, 0.32f, 0.4f},
        {0.07f, 2.6f, 1.74f, 0.0f, 0.32f, 0.4f},
        {0.07f, 2.6f, 1.74f, 0.0f, 0.32f, 0.4f},
        {1.03f, -0.02f, -0.01f, -0.02f, 1.03f, -0.01f, -0.01f, -0.02f, 1.03f},
        0.002f, 0.994f, 1.02f, 0.14f,
        {-0.011f, 0.002f, 0.014f},
        {0.0f, 0.001f, 0.002f}
      };
    case 3: // gs-print-matte-editorial
      return PrintProfileData{
        {0.1f, 1.85f, 1.48f, 0.0f, 0.55f, 0.52f},
        {0.1f, 1.85f, 1.48f, 0.0f, 0.55f, 0.52f},
        {0.1f, 1.85f, 1.48f, 0.0f, 0.55f, 0.52f},
        {1.02f, -0.01f, -0.01f, -0.01f, 1.02f, -0.01f, -0.01f, -0.01f, 1.02f},
        0.014f, 0.962f, 0.92f, 0.1f,
        {-0.005f, 0.003f, 0.007f},
        {0.009f, 0.004f, -0.007f}
      };
    default:
      return getPrintProfileByIndex(0); // gs-print-cinema-d65
  }
}

} // namespace gsfilm
