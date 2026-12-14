// GradeSplitFilm — Native OpenFX 1.4 Plugin for DaVinci Resolve Studio (Apache-2.0)
//
// Bundle:      GradeSplitFilm.ofx.bundle
// Identifier:  com.gradesplit.film.engine
// Grouping:    GradeSplit
// Capabilities:
//   - CUDA GPU acceleration on host cudaStream_t (zero CPU-GPU copies, Blackwell sm_120 native)
//   - Full Float32 multi-pass CPU fallback
//   - SSOT parameter IDs from core/include/gradesplit_params.h
//   - 14 original .gsfilm.json profiles from core/include/gradesplit_profiles.h

#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "ofxsImageEffect.h"
#include "ofxsMultiThread.h"
#include "ofxsProcessing.h"
#include "ofxsSupportPrivate.h"

#include "gradesplit_params.h"
#include "gradesplit_profiles.h"
#include "gradesplit_cpu_pipeline.hpp"
#include "gradesplit_window.hpp"
#include "gradesplit_refmatch.hpp"

using namespace OFX;

#ifdef GSF_ENABLE_CUDA
extern "C" bool RunGradeSplitCudaPipelineStrided(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    ptrdiff_t dstRowBytes,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba,
    float* d_OutputRgba);
extern "C" bool CaptureGradeSplitCudaThumb80x45(
    void* p_Stream,
    int width,
    int height,
    ptrdiff_t srcRowBytes,
    const float* d_InputRgba,
    float* h_OutRgb3);
extern "C" void RetainGradeSplitCudaPool();
extern "C" void ReleaseGradeSplitCudaPoolRef();
#endif

namespace {

constexpr bool kSupportsTiles = false;
constexpr bool kSupportsMultiResolution = false;
constexpr bool kSupportsMultipleClipPARs = false;

static DoubleParamDescriptor* addDouble(
    ImageEffectDescriptor& desc, PageParamDescriptor* page, GroupParamDescriptor* grp,
    const char* id, const char* label, const char* hint,
    double defVal, double minVal, double maxVal, double inc = 0.01) {
  DoubleParamDescriptor* p = desc.defineDoubleParam(id);
  p->setLabels(label, label, label);
  p->setScriptName(id);
  p->setHint(hint);
  p->setDefault(defVal);
  p->setRange(minVal, maxVal);
  p->setDisplayRange(minVal, maxVal);
  p->setIncrement(inc);
  if (grp) p->setParent(*grp);
  if (page) page->addChild(*p);
  return p;
}

static BooleanParamDescriptor* addBool(
    ImageEffectDescriptor& desc, PageParamDescriptor* page, GroupParamDescriptor* grp,
    const char* id, const char* label, const char* hint, bool defVal) {
  BooleanParamDescriptor* p = desc.defineBooleanParam(id);
  p->setLabels(label, label, label);
  p->setScriptName(id);
  p->setHint(hint);
  p->setDefault(defVal);
  if (grp) p->setParent(*grp);
  if (page) page->addChild(*p);
  return p;
}

static IntParamDescriptor* addInt(
    ImageEffectDescriptor& desc, PageParamDescriptor* page, GroupParamDescriptor* grp,
    const char* id, const char* label, const char* hint,
    int defVal, int minVal, int maxVal) {
  IntParamDescriptor* p = desc.defineIntParam(id);
  p->setLabels(label, label, label);
  p->setScriptName(id);
  p->setHint(hint);
  p->setDefault(defVal);
  p->setRange(minVal, maxVal);
  p->setDisplayRange(minVal, maxVal);
  if (grp) p->setParent(*grp);
  if (page) page->addChild(*p);
  return p;
}

static ChoiceParamDescriptor* addChoice(
    ImageEffectDescriptor& desc, PageParamDescriptor* page, GroupParamDescriptor* grp,
    const char* id, const char* label, const char* hint, int defIdx) {
  ChoiceParamDescriptor* p = desc.defineChoiceParam(id);
  p->setLabels(label, label, label);
  p->setScriptName(id);
  p->setHint(hint);
  p->setDefault(defIdx);
  if (grp) p->setParent(*grp);
  if (page) page->addChild(*p);
  return p;
}

// ============================================================================
// IMAGE PROCESSOR (CUDA GPU + CPU FLOAT32 FALLBACK)
// ============================================================================

class GradeSplitProcessor : public OFX::ImageProcessor {
public:
  explicit GradeSplitProcessor(OFX::ImageEffect& instance)
      : OFX::ImageProcessor(instance), _srcImg(nullptr) {}

  void setSrcImg(OFX::Image* srcImg) { _srcImg = srcImg; }
  void setKernelParams(const gsfilm::KernelParams& params) { _params = params; }
  void setThumbCaptureTarget(float* outRgb3, bool shouldCapture) {
    _thumbOut = outRgb3;
    _captureThumb = shouldCapture;
    _thumbCaptured = false;
  }
  bool wasThumbCaptured() const { return _thumbCaptured; }

  // Both buffers aligned to the common frame window (their bounds origins can differ), see gsfilm::commonWindow.
  void alignedWindow(const float*& input, float*& output, int& width, int& height,
                     ptrdiff_t& srcRowBytes, ptrdiff_t& dstRowBytes) const {
    const OfxRectI& s = _srcImg->getBounds();
    const OfxRectI& d = _dstImg->getBounds();
    srcRowBytes = static_cast<ptrdiff_t>(_srcImg->getRowBytes());
    dstRowBytes = static_cast<ptrdiff_t>(_dstImg->getRowBytes());
    const gsfilm::CommonWindow cw = gsfilm::commonWindow(
        s.x1, s.y1, s.x2, s.y2, d.x1, d.y1, d.x2, d.y2, srcRowBytes, dstRowBytes);
    width = cw.width;
    height = cw.height;
    const uint8_t* sp = static_cast<const uint8_t*>(_srcImg->getPixelData());
    uint8_t* dp = static_cast<uint8_t*>(_dstImg->getPixelData());
    input = sp ? reinterpret_cast<const float*>(sp + cw.srcOffsetBytes) : nullptr;
    output = dp ? reinterpret_cast<float*>(dp + cw.dstOffsetBytes) : nullptr;
  }

#ifdef GSF_ENABLE_CUDA
  virtual void processImagesCUDA() override {
    const float* input = nullptr;
    float* output = nullptr;
    int width = 0, height = 0;
    ptrdiff_t srcRowBytes = 0, dstRowBytes = 0;
    alignedWindow(input, output, width, height, srcRowBytes, dstRowBytes);
    if (input && output && width > 0 && height > 0) {
      if (_captureThumb && _thumbOut) {
        _thumbCaptured = CaptureGradeSplitCudaThumb80x45(
            _pCudaStream, width, height, srcRowBytes, input, _thumbOut);
      }
      const bool ok = RunGradeSplitCudaPipelineStrided(
          _pCudaStream, width, height, srcRowBytes, dstRowBytes, &_params, input, output);
      if (!ok) {
        OFX::throwSuiteStatusException(kOfxStatErrMemory);
      }
    }
  }
#endif

  static bool checkOfxAbort(void* ctx) {
    return ctx != nullptr && static_cast<OFX::ImageEffect*>(ctx)->abort();
  }

  virtual void multiThreadProcessImages(OfxRectI /*procWindow*/) override {
    // Spatial multi-pass effects (Halation/Bloom/CA/Diffusion) require full-frame processing on CPU
    if (!_srcImg || !_dstImg) return;
    const float* input = nullptr;
    float* output = nullptr;
    int width = 0, height = 0;
    ptrdiff_t srcRowBytes = 0, dstRowBytes = 0;
    alignedWindow(input, output, width, height, srcRowBytes, dstRowBytes);
    if (input && output && width > 0 && height > 0) {
      if (_captureThumb && _thumbOut) {
        const ptrdiff_t sRowB = srcRowBytes != 0 ? srcRowBytes : static_cast<ptrdiff_t>(width) * 4 * sizeof(float);
        for (int ty = 0; ty < 45; ++ty) {
          const int sy = std::min(height - 1, static_cast<int>((static_cast<float>(ty) + 0.5f) * height / 45.0f));
          const float* sRow = reinterpret_cast<const float*>(
              reinterpret_cast<const uint8_t*>(input) + static_cast<ptrdiff_t>(sy) * sRowB);
          for (int tx = 0; tx < 80; ++tx) {
            const int sx = std::min(width - 1, static_cast<int>((static_cast<float>(tx) + 0.5f) * width / 80.0f));
            const int o = (ty * 80 + tx) * 3;
            _thumbOut[o + 0] = gsfilm::sanitizeFinite(sRow[sx * 4 + 0]);
            _thumbOut[o + 1] = gsfilm::sanitizeFinite(sRow[sx * 4 + 1]);
            _thumbOut[o + 2] = gsfilm::sanitizeFinite(sRow[sx * 4 + 2]);
          }
        }
        _thumbCaptured = true;
      }
      gsfilm::runCpuFullPipelineRGBA(
          input, output, width, height, _params, srcRowBytes, dstRowBytes,
          &GradeSplitProcessor::checkOfxAbort, &_effect);
    }
  }

  // Override process() so CPU fallback runs full-frame once (instead of splitting into horizontal strips
  // which would slice Halation/Bloom/Vignette spatially).
  void processSmart() {
    if (_isEnabledCudaRender) {
#ifdef GSF_ENABLE_CUDA
      processImagesCUDA();
      return;
#endif
    }
    OfxRectI win = _renderWindow;
    multiThreadProcessImages(win);
  }

private:
  OFX::Image* _srcImg;
  gsfilm::KernelParams _params;
  float* _thumbOut = nullptr;
  bool _captureThumb = false;
  bool _thumbCaptured = false;
};

// ============================================================================
// EFFECT INSTANCE
// ============================================================================

class GradeSplitFilmEffect : public OFX::ImageEffect {
public:
  explicit GradeSplitFilmEffect(OfxImageEffectHandle handle)
      : ImageEffect(handle) {
#ifdef GSF_ENABLE_CUDA
    RetainGradeSplitCudaPool();
#endif
    m_DstClip = fetchClip(kOfxImageEffectOutputClipName);
    m_SrcClip = fetchClip(kOfxImageEffectSimpleSourceClipName);

    // 0. Quick Look & Reference Auto-Match
    m_QuickLook = fetchChoiceParam(gsfilm::kParam_UX_QUICKLOOK);
    m_MasterMix = fetchDoubleParam(gsfilm::kParam_UX_MASTERMIX);
    m_RefPath = fetchStringParam(gsfilm::kParam_UX_REFPATH);
    m_RefMatchBtn = fetchPushButtonParam(gsfilm::kParam_UX_REFMATCHBTN);
    m_RefRematchBtn = fetchPushButtonParam(gsfilm::kParam_UX_REFREMATCHBTN);
    m_RefStatus = fetchStringParam(gsfilm::kParam_UX_REFSTATUS);

    // Input
    m_InputSpace = fetchChoiceParam(gsfilm::kParam_INPUT_INPUTSPACE);
    m_ExposureEv = fetchDoubleParam(gsfilm::kParam_INPUT_EXPOSUREEV);
    m_TempShift = fetchDoubleParam(gsfilm::kParam_INPUT_TEMPSHIFT);
    m_TintShift = fetchDoubleParam(gsfilm::kParam_INPUT_TINTSHIFT);

    // Film Negative + Developer + Compression + Expand + CMY
    m_FilmEnabled = fetchBooleanParam(gsfilm::kParam_FILM_ENABLED);
    m_FilmProfile = fetchChoiceParam(gsfilm::kParam_FILM_PROFILEID);
    m_PushPullEv = fetchDoubleParam(gsfilm::kParam_FILM_PUSHPULLEV);
    m_FilmDensity = fetchDoubleParam(gsfilm::kParam_FILM_DENSITY);
    m_DirStrength = fetchDoubleParam(gsfilm::kParam_FILM_DIRCOUPLERSTRENGTH);

    m_DevEnabled = fetchBooleanParam(gsfilm::kParam_FILM_DEVELOPERENABLED);
    m_DevContrast = fetchDoubleParam(gsfilm::kParam_FILM_DEVELOPERCONTRAST);
    m_DevGamma = fetchDoubleParam(gsfilm::kParam_FILM_DEVELOPERGAMMA);
    m_ColorSep = fetchDoubleParam(gsfilm::kParam_FILM_COLORSEPARATION);
    m_ColorBoost = fetchDoubleParam(gsfilm::kParam_FILM_COLORBOOST);

    m_CmpEnabled = fetchBooleanParam(gsfilm::kParam_FILM_COMPRESSIONENABLED);
    m_CmpRollOff = fetchDoubleParam(gsfilm::kParam_FILM_COMPRESSIONROLLOFF);
    m_CmpShoulder = fetchDoubleParam(gsfilm::kParam_FILM_COMPRESSIONSHOULDER);
    m_CmpWhite = fetchDoubleParam(gsfilm::kParam_FILM_COMPRESSIONWHITEPOINT);
    m_CmpShProt = fetchDoubleParam(gsfilm::kParam_FILM_COMPRESSIONSHADOWPROTECT);

    m_ExpEnabled = fetchBooleanParam(gsfilm::kParam_FILM_EXPANDENABLED);
    m_ExpBlack = fetchDoubleParam(gsfilm::kParam_FILM_EXPANDBLACKPOINT);
    m_ExpWhite = fetchDoubleParam(gsfilm::kParam_FILM_EXPANDWHITEPOINT);
    m_ExpShRec = fetchDoubleParam(gsfilm::kParam_FILM_EXPANDSHADOWRECOVERY);
    m_ExpHiRec = fetchDoubleParam(gsfilm::kParam_FILM_EXPANDHIGHLIGHTRECOVERY);

    m_CmyEnabled = fetchBooleanParam(gsfilm::kParam_FILM_CMYENABLED);
    m_CmyCyan = fetchDoubleParam(gsfilm::kParam_FILM_CMYCYAN);
    m_CmyMagenta = fetchDoubleParam(gsfilm::kParam_FILM_CMYMAGENTA);
    m_CmyYellow = fetchDoubleParam(gsfilm::kParam_FILM_CMYYELLOW);
    m_CmyDComp = fetchBooleanParam(gsfilm::kParam_FILM_CMYDENSITYCOMP);

    // Print
    m_PrintEnabled = fetchBooleanParam(gsfilm::kParam_PRINT_ENABLED);
    m_PrintProfile = fetchChoiceParam(gsfilm::kParam_PRINT_PROFILEID);
    m_PrintExpEv = fetchDoubleParam(gsfilm::kParam_PRINT_EXPOSUREEV);
    m_PrintLightR = fetchDoubleParam(gsfilm::kParam_PRINT_PRINTERLIGHTR);
    m_PrintLightG = fetchDoubleParam(gsfilm::kParam_PRINT_PRINTERLIGHTG);
    m_PrintLightB = fetchDoubleParam(gsfilm::kParam_PRINT_PRINTERLIGHTB);
    m_PrintContrast = fetchDoubleParam(gsfilm::kParam_PRINT_CONTRAST);
    m_PrintDensity = fetchDoubleParam(gsfilm::kParam_PRINT_DENSITY);
    m_PrintSat = fetchDoubleParam(gsfilm::kParam_PRINT_SATURATION);
    m_PrintMix = fetchDoubleParam(gsfilm::kParam_PRINT_LUTMIX);
    m_PrintShWarm = fetchDoubleParam(gsfilm::kParam_PRINT_SHADOWWARM);
    m_PrintShTint = fetchDoubleParam(gsfilm::kParam_PRINT_SHADOWTINT);
    m_PrintHiWarm = fetchDoubleParam(gsfilm::kParam_PRINT_HIGHLIGHTWARM);
    m_PrintHiTint = fetchDoubleParam(gsfilm::kParam_PRINT_HIGHLIGHTTINT);

    // Grain
    m_GrainEnabled = fetchBooleanParam(gsfilm::kParam_GRAIN_ENABLED);
    m_GrainFormat = fetchChoiceParam(gsfilm::kParam_GRAIN_FORMAT);
    m_GrainIso = fetchIntParam(gsfilm::kParam_GRAIN_ISO);
    m_GrainAmount = fetchDoubleParam(gsfilm::kParam_GRAIN_AMOUNT);
    m_GrainSize = fetchDoubleParam(gsfilm::kParam_GRAIN_SIZE);
    m_GrainRough = fetchDoubleParam(gsfilm::kParam_GRAIN_ROUGHNESS);
    m_GrainChroma = fetchDoubleParam(gsfilm::kParam_GRAIN_CHROMA);
    m_GrainSeed = fetchIntParam(gsfilm::kParam_GRAIN_SEED);

    // Halation
    m_HalEnabled = fetchBooleanParam(gsfilm::kParam_HALATION_ENABLED);
    m_HalAmount = fetchDoubleParam(gsfilm::kParam_HALATION_AMOUNT);
    m_HalThresh = fetchDoubleParam(gsfilm::kParam_HALATION_THRESHOLD);
    m_HalRadius = fetchDoubleParam(gsfilm::kParam_HALATION_RADIUS);
    m_HalHue = fetchDoubleParam(gsfilm::kParam_HALATION_HUE);

    // Bloom
    m_BloomEnabled = fetchBooleanParam(gsfilm::kParam_BLOOM_ENABLED);
    m_BloomAmount = fetchDoubleParam(gsfilm::kParam_BLOOM_AMOUNT);
    m_BloomThresh = fetchDoubleParam(gsfilm::kParam_BLOOM_THRESHOLD);
    m_BloomRadius = fetchDoubleParam(gsfilm::kParam_BLOOM_RADIUS);
    m_BloomWarmth = fetchDoubleParam(gsfilm::kParam_BLOOM_WARMTH);

    // Lens Optics
    m_VigEnabled = fetchBooleanParam(gsfilm::kParam_OPTICS_VIGNETTEENABLED);
    m_VigAmount = fetchDoubleParam(gsfilm::kParam_OPTICS_VIGNETTEAMOUNT);
    m_VigMidpoint = fetchDoubleParam(gsfilm::kParam_OPTICS_VIGNETTEMIDPOINT);
    m_ChromaticAberr = fetchDoubleParam(gsfilm::kParam_OPTICS_CHROMATICABERRATION);
    m_GateWeave = fetchDoubleParam(gsfilm::kParam_OPTICS_GATEWEAVE);
    m_SoftFocus = fetchDoubleParam(gsfilm::kParam_OPTICS_SOFTFOCUS);

    // Semantic OKLCh Protection & 6-Hue Subtractive Dye Calibration
    m_SkinProt = fetchDoubleParam(gsfilm::kParam_MASKS_SKINPROTECTION);
    m_FoliageProt = fetchDoubleParam(gsfilm::kParam_MASKS_FOLIAGEPROTECTION);
    m_EarthRich = fetchDoubleParam(gsfilm::kParam_MASKS_EARTHRICHNESS);
    m_DyeRedHue = fetchDoubleParam(gsfilm::kParam_DYE_REDHUE);
    m_DyeYellowHue = fetchDoubleParam(gsfilm::kParam_DYE_YELLOWHUE);
    m_DyeGreenHue = fetchDoubleParam(gsfilm::kParam_DYE_GREENHUE);
    m_DyeCyanHue = fetchDoubleParam(gsfilm::kParam_DYE_CYANHUE);
    m_DyeBlueHue = fetchDoubleParam(gsfilm::kParam_DYE_BLUEHUE);
    m_DyeBlueSat = fetchDoubleParam(gsfilm::kParam_DYE_BLUESAT);
    m_DyeGreenSat = fetchDoubleParam(gsfilm::kParam_DYE_GREENSAT);
    m_DyeWarmSat = fetchDoubleParam(gsfilm::kParam_DYE_WARMSAT);
  }

  ~GradeSplitFilmEffect() override {
#ifdef GSF_ENABLE_CUDA
    ReleaseGradeSplitCudaPoolRef();
#endif
  }

  // RAII: an exception from any setValue() must never leave Resolve's undo block open.
  struct EditBlockGuard {
    OFX::ImageEffect& fx;
    explicit EditBlockGuard(OFX::ImageEffect& f, const char* label) : fx(f) { fx.beginEditBlock(label); }
    ~EditBlockGuard() {
      try { fx.endEditBlock(); } catch (...) {}
    }
    EditBlockGuard(const EditBlockGuard&) = delete;
    EditBlockGuard& operator=(const EditBlockGuard&) = delete;
  };

  void applyRecipeToParams(const gsfilm::KernelParams& r, double /*t*/, const char* editLabel) {
    EditBlockGuard editGuard(*this, editLabel);
    // Deliberately preserve user's Input Color Space (m_InputSpace)!
    m_ExposureEv->setValue(static_cast<double>(r.exposureEv));
    m_TempShift->setValue(static_cast<double>(r.tempShift));
    m_TintShift->setValue(static_cast<double>(r.tintShift));

    m_FilmEnabled->setValue(r.filmEnabled != 0);
    m_FilmProfile->setValue(static_cast<int>(r.filmProfileIdx));
    m_PushPullEv->setValue(static_cast<double>(r.pushPullEv));
    m_FilmDensity->setValue(static_cast<double>(r.filmDensity));
    m_DirStrength->setValue(static_cast<double>(r.dirCouplerStrength));

    m_DevEnabled->setValue(r.developerEnabled != 0);
    m_DevContrast->setValue(static_cast<double>(r.developerContrast));
    m_DevGamma->setValue(static_cast<double>(r.developerGamma));
    m_ColorSep->setValue(static_cast<double>(r.colorSeparation));
    m_ColorBoost->setValue(static_cast<double>(r.colorBoost));

    m_CmpEnabled->setValue(r.compressionEnabled != 0);
    m_CmpRollOff->setValue(static_cast<double>(r.compressionRollOff));
    m_CmpShoulder->setValue(static_cast<double>(r.compressionShoulder));
    m_CmpWhite->setValue(static_cast<double>(r.compressionWhitePoint));
    m_CmpShProt->setValue(static_cast<double>(r.compressionShadowProtect));

    m_ExpEnabled->setValue(r.expandEnabled != 0);
    m_ExpBlack->setValue(static_cast<double>(r.expandBlackPoint));
    m_ExpWhite->setValue(static_cast<double>(r.expandWhitePoint));
    m_ExpShRec->setValue(static_cast<double>(r.expandShadowRecovery));
    m_ExpHiRec->setValue(static_cast<double>(r.expandHighlightRecovery));

    m_CmyEnabled->setValue(r.cmyEnabled != 0);
    m_CmyCyan->setValue(static_cast<double>(r.cmyCyan));
    m_CmyMagenta->setValue(static_cast<double>(r.cmyMagenta));
    m_CmyYellow->setValue(static_cast<double>(r.cmyYellow));
    m_CmyDComp->setValue(r.cmyDensityComp != 0);

    m_PrintEnabled->setValue(r.printEnabled != 0);
    m_PrintProfile->setValue(static_cast<int>(r.printProfileIdx));
    m_PrintExpEv->setValue(static_cast<double>(r.printExposureEv));
    m_PrintLightR->setValue(static_cast<double>(r.printerLightR));
    m_PrintLightG->setValue(static_cast<double>(r.printerLightG));
    m_PrintLightB->setValue(static_cast<double>(r.printerLightB));
    m_PrintContrast->setValue(static_cast<double>(r.printContrast));
    m_PrintDensity->setValue(static_cast<double>(r.printDensity));
    m_PrintSat->setValue(static_cast<double>(r.printSaturation));
    m_PrintMix->setValue(static_cast<double>(r.printMix));
    m_PrintShWarm->setValue(static_cast<double>(r.printShadowWarm));
    m_PrintShTint->setValue(static_cast<double>(r.printShadowTint));
    m_PrintHiWarm->setValue(static_cast<double>(r.printHighlightWarm));
    m_PrintHiTint->setValue(static_cast<double>(r.printHighlightTint));

    m_GrainEnabled->setValue(r.grainEnabled != 0);
    m_GrainFormat->setValue(static_cast<int>(r.grainFormatIdx));
    m_GrainIso->setValue(static_cast<int>(r.grainIso));
    m_GrainAmount->setValue(static_cast<double>(r.grainAmount));
    m_GrainSize->setValue(static_cast<double>(r.grainSize));
    m_GrainRough->setValue(static_cast<double>(r.grainRoughness));
    m_GrainChroma->setValue(static_cast<double>(r.grainChroma));

    m_HalEnabled->setValue(r.halationEnabled != 0);
    m_HalAmount->setValue(static_cast<double>(r.halationAmount));
    m_HalThresh->setValue(static_cast<double>(r.halationThreshold));
    m_HalRadius->setValue(static_cast<double>(r.halationRadius));
    m_HalHue->setValue(static_cast<double>(r.halationHue));

    m_BloomEnabled->setValue(r.bloomEnabled != 0);
    m_BloomAmount->setValue(static_cast<double>(r.bloomAmount));
    m_BloomThresh->setValue(static_cast<double>(r.bloomThreshold));
    m_BloomRadius->setValue(static_cast<double>(r.bloomRadius));
    m_BloomWarmth->setValue(static_cast<double>(r.bloomWarmth));

    m_VigEnabled->setValue(r.vignetteEnabled != 0);
    const double vigUiAmt = std::max(0.0, std::min(1.0, static_cast<double>(-r.vignetteExposure) / 1.5));
    const double vigUiMid = std::max(0.2, std::min(0.9, static_cast<double>(r.vignetteRadius) / 1.15));
    m_VigAmount->setValue(vigUiAmt);
    m_VigMidpoint->setValue(vigUiMid);
    m_ChromaticAberr->setValue(static_cast<double>(r.chromaticAberration));
    m_SoftFocus->setValue(static_cast<double>(r.softFocus));
    m_GateWeave->setValue(static_cast<double>(r.damageGateWeave));

    m_SkinProt->setValue(static_cast<double>(r.skinProtection));
    m_FoliageProt->setValue(static_cast<double>(r.foliageProtection));
    m_EarthRich->setValue(static_cast<double>(r.earthRichness));
    m_DyeRedHue->setValue(static_cast<double>(r.dyeRedHue));
    m_DyeYellowHue->setValue(static_cast<double>(r.dyeYellowHue));
    m_DyeGreenHue->setValue(static_cast<double>(r.dyeGreenHue));
    m_DyeCyanHue->setValue(static_cast<double>(r.dyeCyanHue));
    m_DyeBlueHue->setValue(static_cast<double>(r.dyeBlueHue));
    m_DyeBlueSat->setValue(static_cast<double>(r.dyeBlueSat));
    m_DyeGreenSat->setValue(static_cast<double>(r.dyeGreenSat));
    m_DyeWarmSat->setValue(static_cast<double>(r.dyeWarmSat));
  }

  void changedParam(const InstanceChangedArgs& args, const std::string& paramName) override {
    if (args.reason != eChangeUserEdit) return;

    int curInputSpace = 0;
    m_InputSpace->getValueAtTime(args.time, curInputSpace);

    if (paramName == gsfilm::kParam_UX_QUICKLOOK) {
      int presetIdx = 0;
      m_QuickLook->getValueAtTime(args.time, presetIdx);
      if (presetIdx > 0 && presetIdx < gsfilm::kQuickLookCount) {
        const gsfilm::KernelParams recipe = gsfilm::makeQuickLookPreset(presetIdx, curInputSpace);
        applyRecipeToParams(recipe, args.time, "Apply Quick Look Preset");
        m_RefStatus->setValue(std::string("Preset: ") + gsfilm::kQuickLookNames[presetIdx]);
      }
      return;
    }

    if (paramName == gsfilm::kParam_UX_REFMATCHBTN ||
        paramName == gsfilm::kParam_UX_REFREMATCHBTN ||
        paramName == gsfilm::kParam_UX_REFPATH) {
      std::string path;
      m_RefPath->getValue(path);

#ifdef _WIN32
      // Primary button opens the native Windows File Explorer picker directly!
      if (paramName == gsfilm::kParam_UX_REFMATCHBTN) {
        std::string chosen;
        if (!gsfilm::openReferenceImageDialogWin32(path, chosen)) {
          return; // User cancelled dialog -> keep existing grade untouched
        }
        path = chosen;
        m_RefPath->setValue(path);
      }

      if (path.empty()) {
        if (paramName == gsfilm::kParam_UX_REFREMATCHBTN) {
          m_RefStatus->setValue("Click 'Browse & Match Reference...' first");
        }
        return;
      }

      // Copy cached 80x45 raw clip thumbnail (if captured) and run Closed-Loop Photochemical OKLab Optimizer!
      std::vector<float> clipThumbCopy;
      {
        std::lock_guard<std::mutex> lk(m_ThumbMtx);
        if (m_HasClipThumb && m_ClipThumbRgb3.size() == 80u * 45u * 3u) {
          clipThumbCopy = m_ClipThumbRgb3;
        }
      }
      const gsfilm::ReferenceMatchResult match = gsfilm::matchReferenceImageFiles(
          path, curInputSpace,
          clipThumbCopy.empty() ? nullptr : clipThumbCopy.data(),
          clipThumbCopy.empty() ? 0 : 80,
          clipThumbCopy.empty() ? 0 : 45);
      if (match.ok) {
        applyRecipeToParams(match.recipe, args.time, "Match Reference Image");
        m_QuickLook->setValue(0); // Custom (Reference Matched)
        m_RefStatus->setValue(match.summary);
      } else {
        m_RefStatus->setValue(std::string("Error: ") + match.summary);
      }
#endif
      return;
    }
  }

  gsfilm::KernelParams readParamsAtTime(double t) const {
    auto readChoice = [t](OFX::ChoiceParam* p) -> int32_t {
      int v = 0;
      p->getValueAtTime(t, v);
      return static_cast<int32_t>(v);
    };
    gsfilm::KernelParams kp{};
    kp.masterMix = static_cast<float>(m_MasterMix->getValueAtTime(t));
    kp.inputSpaceIdx = readChoice(m_InputSpace);
    kp.exposureEv = static_cast<float>(m_ExposureEv->getValueAtTime(t));
    kp.tempShift = static_cast<float>(m_TempShift->getValueAtTime(t));
    kp.tintShift = static_cast<float>(m_TintShift->getValueAtTime(t));

    kp.filmEnabled = m_FilmEnabled->getValueAtTime(t) ? 1 : 0;
    kp.filmProfileIdx = readChoice(m_FilmProfile);
    kp.pushPullEv = static_cast<float>(m_PushPullEv->getValueAtTime(t));
    kp.filmDensity = static_cast<float>(m_FilmDensity->getValueAtTime(t));
    kp.dirCouplerStrength = static_cast<float>(m_DirStrength->getValueAtTime(t));

    kp.developerEnabled = m_DevEnabled->getValueAtTime(t) ? 1 : 0;
    kp.developerContrast = static_cast<float>(m_DevContrast->getValueAtTime(t));
    kp.developerGamma = static_cast<float>(m_DevGamma->getValueAtTime(t));
    kp.colorSeparation = static_cast<float>(m_ColorSep->getValueAtTime(t));
    kp.colorBoost = static_cast<float>(m_ColorBoost->getValueAtTime(t));

    kp.compressionEnabled = m_CmpEnabled->getValueAtTime(t) ? 1 : 0;
    kp.compressionRollOff = static_cast<float>(m_CmpRollOff->getValueAtTime(t));
    kp.compressionShoulder = static_cast<float>(m_CmpShoulder->getValueAtTime(t));
    kp.compressionWhitePoint = static_cast<float>(m_CmpWhite->getValueAtTime(t));
    kp.compressionShadowProtect = static_cast<float>(m_CmpShProt->getValueAtTime(t));

    kp.expandEnabled = m_ExpEnabled->getValueAtTime(t) ? 1 : 0;
    kp.expandBlackPoint = static_cast<float>(m_ExpBlack->getValueAtTime(t));
    kp.expandWhitePoint = static_cast<float>(m_ExpWhite->getValueAtTime(t));
    kp.expandShadowRecovery = static_cast<float>(m_ExpShRec->getValueAtTime(t));
    kp.expandHighlightRecovery = static_cast<float>(m_ExpHiRec->getValueAtTime(t));

    kp.cmyEnabled = m_CmyEnabled->getValueAtTime(t) ? 1 : 0;
    kp.cmyCyan = static_cast<float>(m_CmyCyan->getValueAtTime(t));
    kp.cmyMagenta = static_cast<float>(m_CmyMagenta->getValueAtTime(t));
    kp.cmyYellow = static_cast<float>(m_CmyYellow->getValueAtTime(t));
    kp.cmyDensityComp = m_CmyDComp->getValueAtTime(t) ? 1 : 0;

    kp.printEnabled = m_PrintEnabled->getValueAtTime(t) ? 1 : 0;
    kp.printProfileIdx = readChoice(m_PrintProfile);
    kp.printExposureEv = static_cast<float>(m_PrintExpEv->getValueAtTime(t));
    kp.printerLightR = static_cast<float>(m_PrintLightR->getValueAtTime(t));
    kp.printerLightG = static_cast<float>(m_PrintLightG->getValueAtTime(t));
    kp.printerLightB = static_cast<float>(m_PrintLightB->getValueAtTime(t));
    kp.printContrast = static_cast<float>(m_PrintContrast->getValueAtTime(t));
    kp.printDensity = static_cast<float>(m_PrintDensity->getValueAtTime(t));
    kp.printSaturation = static_cast<float>(m_PrintSat->getValueAtTime(t));
    kp.printMix = static_cast<float>(m_PrintMix->getValueAtTime(t));
    kp.printShadowWarm = static_cast<float>(m_PrintShWarm->getValueAtTime(t));
    kp.printShadowTint = static_cast<float>(m_PrintShTint->getValueAtTime(t));
    kp.printHighlightWarm = static_cast<float>(m_PrintHiWarm->getValueAtTime(t));
    kp.printHighlightTint = static_cast<float>(m_PrintHiTint->getValueAtTime(t));

    kp.grainEnabled = m_GrainEnabled->getValueAtTime(t) ? 1 : 0;
    kp.grainFormatIdx = readChoice(m_GrainFormat);
    kp.grainIso = m_GrainIso->getValueAtTime(t);
    kp.grainAmount = static_cast<float>(m_GrainAmount->getValueAtTime(t));
    kp.grainSize = static_cast<float>(m_GrainSize->getValueAtTime(t));
    kp.grainRoughness = static_cast<float>(m_GrainRough->getValueAtTime(t));
    kp.grainChroma = static_cast<float>(m_GrainChroma->getValueAtTime(t));
    kp.grainSeed = static_cast<uint32_t>(std::max(0, m_GrainSeed->getValueAtTime(t)));
    kp.frameIndex = static_cast<uint32_t>(std::max(1, static_cast<int>(std::llround(t)) + 1));

    kp.halationEnabled = m_HalEnabled->getValueAtTime(t) ? 1 : 0;
    kp.halationAmount = static_cast<float>(m_HalAmount->getValueAtTime(t));
    kp.halationThreshold = static_cast<float>(m_HalThresh->getValueAtTime(t));
    kp.halationRadius = static_cast<float>(m_HalRadius->getValueAtTime(t)) * 2.0f;
    kp.halationHue = static_cast<float>(m_HalHue->getValueAtTime(t));
    kp.halationAmp = 1.0f;

    kp.bloomEnabled = m_BloomEnabled->getValueAtTime(t) ? 1 : 0;
    kp.bloomAmount = static_cast<float>(m_BloomAmount->getValueAtTime(t));
    kp.bloomThreshold = static_cast<float>(m_BloomThresh->getValueAtTime(t));
    kp.bloomRadius = static_cast<float>(m_BloomRadius->getValueAtTime(t)) * 2.0f;
    kp.bloomWarmth = static_cast<float>(m_BloomWarmth->getValueAtTime(t));

    kp.vignetteEnabled = m_VigEnabled->getValueAtTime(t) ? 1 : 0;
    kp.vignetteExposure = -static_cast<float>(m_VigAmount->getValueAtTime(t)) * 1.5f;
    kp.vignetteRadius = std::max(0.35f, std::min(1.15f, static_cast<float>(m_VigMidpoint->getValueAtTime(t)) * 1.15f));
    kp.vignetteFeather = 0.55f;
    kp.vignetteCenterX = 0.5f;
    kp.vignetteCenterY = 0.5f;
    kp.chromaticAberration = static_cast<float>(m_ChromaticAberr->getValueAtTime(t));
    kp.softFocus = static_cast<float>(m_SoftFocus->getValueAtTime(t));

    const float weave = static_cast<float>(m_GateWeave->getValueAtTime(t));
    kp.damageEnabled = weave > 0.001f ? 1 : 0;
    kp.damageGateWeave = weave;

    kp.skinProtection = static_cast<float>(m_SkinProt->getValueAtTime(t));
    kp.foliageProtection = static_cast<float>(m_FoliageProt->getValueAtTime(t));
    kp.earthRichness = static_cast<float>(m_EarthRich->getValueAtTime(t));
    kp.dyeRedHue = static_cast<float>(m_DyeRedHue->getValueAtTime(t));
    kp.dyeYellowHue = static_cast<float>(m_DyeYellowHue->getValueAtTime(t));
    kp.dyeGreenHue = static_cast<float>(m_DyeGreenHue->getValueAtTime(t));
    kp.dyeCyanHue = static_cast<float>(m_DyeCyanHue->getValueAtTime(t));
    kp.dyeBlueHue = static_cast<float>(m_DyeBlueHue->getValueAtTime(t));
    kp.dyeBlueSat = static_cast<float>(m_DyeBlueSat->getValueAtTime(t));
    kp.dyeGreenSat = static_cast<float>(m_DyeGreenSat->getValueAtTime(t));
    kp.dyeWarmSat = static_cast<float>(m_DyeWarmSat->getValueAtTime(t));
    return kp;
  }

  bool isIdentity(const IsIdentityArguments& args, Clip*& identityClip, double& identityTime) override {
    const gsfilm::KernelParams p = readParamsAtTime(args.time);
    const bool anyInput =
        p.inputSpaceIdx != 0 || fabsf(p.exposureEv) > 1e-4f || fabsf(p.tempShift) > 1e-4f || fabsf(p.tintShift) > 1e-4f;
    if (p.masterMix <= 1e-4f && !anyInput) {
      identityClip = m_SrcClip;
      identityTime = args.time;
      return true;
    }
    const bool anyActive =
        anyInput ||
        p.filmEnabled || p.developerEnabled || p.compressionEnabled || p.expandEnabled || p.cmyEnabled ||
        p.printEnabled || (p.grainEnabled && p.grainAmount > 0.001f) ||
        (p.halationEnabled && p.halationAmount > 0.001f) || (p.bloomEnabled && p.bloomAmount > 0.001f) ||
        (p.vignetteEnabled && fabsf(p.vignetteExposure) > 0.002f) ||
        p.chromaticAberration > 0.001f || p.softFocus > 0.001f || p.damageEnabled ||
        p.skinProtection > 0.001f || p.foliageProtection > 0.001f || p.earthRichness > 0.001f ||
        fabsf(p.dyeRedHue) > 0.05f || fabsf(p.dyeYellowHue) > 0.05f || fabsf(p.dyeGreenHue) > 0.05f ||
        fabsf(p.dyeCyanHue) > 0.05f || fabsf(p.dyeBlueHue) > 0.05f || fabsf(p.dyeBlueSat) > 0.002f ||
        fabsf(p.dyeGreenSat) > 0.002f || fabsf(p.dyeWarmSat) > 0.002f;
    if (!anyActive) {
      identityClip = m_SrcClip;
      identityTime = args.time;
      return true;
    }
    return false;
  }

  void render(const RenderArguments& args) override {
    if (m_DstClip->getPixelDepth() != eBitDepthFloat || m_DstClip->getPixelComponents() != ePixelComponentRGBA) {
      OFX::throwSuiteStatusException(kOfxStatErrUnsupported);
    }
    std::unique_ptr<OFX::Image> dst(m_DstClip->fetchImage(args.time));
    std::unique_ptr<OFX::Image> src(m_SrcClip->fetchImage(args.time));
    if (!dst || !src) {
      OFX::throwSuiteStatusException(kOfxStatFailed);
    }
    // Validate the fetched images themselves (not only the clips): the kernels assume packed float RGBA.
    if (dst->getPixelDepth() != eBitDepthFloat || dst->getPixelComponents() != ePixelComponentRGBA ||
        src->getPixelDepth() != eBitDepthFloat || src->getPixelComponents() != ePixelComponentRGBA) {
      OFX::throwSuiteStatusException(kOfxStatErrUnsupported);
    }
    // A null buffer would otherwise skip processing silently and leave garbage in the output frame.
    if (!src->getPixelData() || !dst->getPixelData()) {
      OFX::throwSuiteStatusException(kOfxStatErrBadHandle);
    }
    // kSupportsTiles/MultiResolution are false: Resolve hands full frames, and the kernels index from
    // the image bounds origin, so grain/vignette/CA coordinates stay frame-absolute with any renderWindow.

    GradeSplitProcessor proc(*this);
    proc.setDstImg(dst.get());
    proc.setSrcImg(src.get());
    proc.setGPURenderArgs(args);
    proc.setRenderWindow(args.renderWindow);
    proc.setKernelParams(readParamsAtTime(args.time));

    // Capture a lightweight 80x45 raw clip thumbnail (first frame or time jump >= 12f) for differential Reference Match
    bool needThumb = false;
    {
      std::lock_guard<std::mutex> lk(m_ThumbMtx);
      if (!m_HasClipThumb || std::fabs(args.time - m_LastThumbTime) >= 12.0) {
        needThumb = true;
      }
    }
    std::vector<float> tmpThumb;
    if (needThumb) {
      tmpThumb.resize(80u * 45u * 3u, 0.0f);
      proc.setThumbCaptureTarget(tmpThumb.data(), true);
    }

    proc.processSmart();

    if (needThumb && proc.wasThumbCaptured()) {
      std::lock_guard<std::mutex> lk(m_ThumbMtx);
      m_ClipThumbRgb3.swap(tmpThumb);
      m_LastThumbTime = args.time;
      m_HasClipThumb = true;
    }
  }

private:
  Clip* m_DstClip;
  Clip* m_SrcClip;

  ChoiceParam* m_QuickLook;
  DoubleParam* m_MasterMix;
  StringParam* m_RefPath;
  PushButtonParam* m_RefMatchBtn;
  PushButtonParam* m_RefRematchBtn;
  StringParam* m_RefStatus;

  ChoiceParam* m_InputSpace;
  DoubleParam* m_ExposureEv;
  DoubleParam* m_TempShift;
  DoubleParam* m_TintShift;

  BooleanParam* m_FilmEnabled;
  ChoiceParam* m_FilmProfile;
  DoubleParam* m_PushPullEv;
  DoubleParam* m_FilmDensity;
  DoubleParam* m_DirStrength;

  BooleanParam* m_DevEnabled;
  DoubleParam* m_DevContrast;
  DoubleParam* m_DevGamma;
  DoubleParam* m_ColorSep;
  DoubleParam* m_ColorBoost;

  BooleanParam* m_CmpEnabled;
  DoubleParam* m_CmpRollOff;
  DoubleParam* m_CmpShoulder;
  DoubleParam* m_CmpWhite;
  DoubleParam* m_CmpShProt;

  BooleanParam* m_ExpEnabled;
  DoubleParam* m_ExpBlack;
  DoubleParam* m_ExpWhite;
  DoubleParam* m_ExpShRec;
  DoubleParam* m_ExpHiRec;

  BooleanParam* m_CmyEnabled;
  DoubleParam* m_CmyCyan;
  DoubleParam* m_CmyMagenta;
  DoubleParam* m_CmyYellow;
  BooleanParam* m_CmyDComp;

  BooleanParam* m_PrintEnabled;
  ChoiceParam* m_PrintProfile;
  DoubleParam* m_PrintExpEv;
  DoubleParam* m_PrintLightR;
  DoubleParam* m_PrintLightG;
  DoubleParam* m_PrintLightB;
  DoubleParam* m_PrintContrast;
  DoubleParam* m_PrintDensity;
  DoubleParam* m_PrintSat;
  DoubleParam* m_PrintMix;
  DoubleParam* m_PrintShWarm;
  DoubleParam* m_PrintShTint;
  DoubleParam* m_PrintHiWarm;
  DoubleParam* m_PrintHiTint;

  BooleanParam* m_GrainEnabled;
  ChoiceParam* m_GrainFormat;
  IntParam* m_GrainIso;
  DoubleParam* m_GrainAmount;
  DoubleParam* m_GrainSize;
  DoubleParam* m_GrainRough;
  DoubleParam* m_GrainChroma;
  IntParam* m_GrainSeed;

  BooleanParam* m_HalEnabled;
  DoubleParam* m_HalAmount;
  DoubleParam* m_HalThresh;
  DoubleParam* m_HalRadius;
  DoubleParam* m_HalHue;

  BooleanParam* m_BloomEnabled;
  DoubleParam* m_BloomAmount;
  DoubleParam* m_BloomThresh;
  DoubleParam* m_BloomRadius;
  DoubleParam* m_BloomWarmth;

  BooleanParam* m_VigEnabled;
  DoubleParam* m_VigAmount;
  DoubleParam* m_VigMidpoint;
  DoubleParam* m_ChromaticAberr;
  DoubleParam* m_GateWeave;
  DoubleParam* m_SoftFocus;

  DoubleParam* m_SkinProt;
  DoubleParam* m_FoliageProt;
  DoubleParam* m_EarthRich;
  DoubleParam* m_DyeRedHue;
  DoubleParam* m_DyeYellowHue;
  DoubleParam* m_DyeGreenHue;
  DoubleParam* m_DyeCyanHue;
  DoubleParam* m_DyeBlueHue;
  DoubleParam* m_DyeBlueSat;
  DoubleParam* m_DyeGreenSat;
  DoubleParam* m_DyeWarmSat;

  std::mutex m_ThumbMtx;
  std::vector<float> m_ClipThumbRgb3;
  double m_LastThumbTime = -1e9;
  bool m_HasClipThumb = false;
};

// ============================================================================
// PLUGIN FACTORY
// ============================================================================

class GradeSplitFilmFactory : public OFX::PluginFactoryHelper<GradeSplitFilmFactory> {
public:
  GradeSplitFilmFactory()
      : OFX::PluginFactoryHelper<GradeSplitFilmFactory>(
            gsfilm::kOfxIdentifier,
            gsfilm::kPluginVersionMajor,
            gsfilm::kPluginVersionMinor) {}

  void describe(ImageEffectDescriptor& desc) override {
    desc.setLabels("GradeSplitFilm", "GradeSplitFilm", "GradeSplitFilm Engine");
    desc.setPluginGrouping(gsfilm::kOfxCategory);
    desc.setPluginDescription(
        "Open-source photochemical film emulation & optical GPU engine "
        "(H&D sensitometry, CMY density, DIR couplers, Film Print, PCG32 Grain, Halation, Bloom, Optics). Apache-2.0.");

    desc.addSupportedContext(eContextFilter);
    desc.addSupportedContext(eContextGeneral);
    desc.addSupportedBitDepth(eBitDepthFloat);

    desc.setSingleInstance(false);
    desc.setHostFrameThreading(false);
    desc.setSupportsMultiResolution(kSupportsMultiResolution);
    desc.setSupportsTiles(kSupportsTiles);
    desc.setTemporalClipAccess(false);
    desc.setRenderTwiceAlways(false);
    desc.setSupportsMultipleClipPARs(kSupportsMultipleClipPARs);

#ifdef GSF_ENABLE_CUDA
    desc.setSupportsCudaRender(true);
    desc.setSupportsCudaStream(true);
#endif

    // Spatial effects (Halation, Bloom, CA, Gate Weave) require full spatial awareness!
    desc.setNoSpatialAwareness(false);
  }

  void describeInContext(ImageEffectDescriptor& desc, ContextEnum /*ctx*/) override {
    ClipDescriptor* srcClip = desc.defineClip(kOfxImageEffectSimpleSourceClipName);
    srcClip->addSupportedComponent(ePixelComponentRGBA);
    srcClip->setTemporalClipAccess(false);
    srcClip->setSupportsTiles(kSupportsTiles);
    srcClip->setIsMask(false);

    ClipDescriptor* dstClip = desc.defineClip(kOfxImageEffectOutputClipName);
    dstClip->addSupportedComponent(ePixelComponentRGBA);
    dstClip->setSupportsTiles(kSupportsTiles);

    PageParamDescriptor* page = desc.definePageParam("Controls");

    // 0. QUICK LOOK & REFERENCE AUTO-MATCH (Open by default for 1-click user experience!)
    GroupParamDescriptor* gUx = desc.defineGroupParam("grp_quicklook");
    gUx->setLabels("0. Quick Look & Reference Match", "0. Quick Look", "Quick Look");
    gUx->setOpen(true);
    ChoiceParamDescriptor* ql = addChoice(
        desc, page, gUx, gsfilm::kParam_UX_QUICKLOOK,
        "Quick Look Preset", "1-click curated 8-module film look (preserves Input Color Space)", 1);
    for (int i = 0; i < gsfilm::kQuickLookCount; ++i) ql->appendOption(gsfilm::kQuickLookNames[i]);
    addDouble(
        desc, page, gUx, gsfilm::kParam_UX_MASTERMIX,
        "Master Look Mix", "Overall film & optics intensity (0 = Input CST only, 1 = 100% look)",
        1.0, 0.0, 1.0, 0.01);
    PushButtonParamDescriptor* refBtn = desc.definePushButtonParam(gsfilm::kParam_UX_REFMATCHBTN);
    refBtn->setLabels("Browse & Match Reference...", "Browse Reference...", "Browse Reference");
    refBtn->setScriptName(gsfilm::kParam_UX_REFMATCHBTN);
    refBtn->setHint("Opens Windows Explorer to pick one or several (Ctrl/Shift) .jpg/.png references; with several, each clip is matched to its closest reference(s)");
    refBtn->setParent(*gUx);
    page->addChild(*refBtn);

    StringParamDescriptor* refPath = desc.defineStringParam(gsfilm::kParam_UX_REFPATH);
    refPath->setLabels("Reference Image Path", "Reference Path", "Reference Path");
    refPath->setScriptName(gsfilm::kParam_UX_REFPATH);
    refPath->setHint("Reference image path(s): paste one path, or several separated by | (Re-match picks the closest per clip)");
    refPath->setStringType(eStringTypeSingleLine);
    refPath->setDefault("");
    refPath->setAnimates(false);
    refPath->setParent(*gUx);
    page->addChild(*refPath);

    PushButtonParamDescriptor* rematchBtn = desc.definePushButtonParam(gsfilm::kParam_UX_REFREMATCHBTN);
    rematchBtn->setLabels("Re-Match on Current Frame", "Re-Match Frame", "Re-Match");
    rematchBtn->setScriptName(gsfilm::kParam_UX_REFREMATCHBTN);
    rematchBtn->setHint("Re-run differential Clip->Reference OKLab matching with the current clip frame");
    rematchBtn->setParent(*gUx);
    page->addChild(*rematchBtn);

    StringParamDescriptor* refStatus = desc.defineStringParam(gsfilm::kParam_UX_REFSTATUS);
    refStatus->setLabels("Match Status", "Status", "Status");
    refStatus->setScriptName(gsfilm::kParam_UX_REFSTATUS);
    refStatus->setHint("Shows the active preset or reference auto-match summary");
    refStatus->setStringType(eStringTypeSingleLine);
    refStatus->setDefault("Preset: Prime 35mm Cinema (Daylight 250D + D65 Print)");
    refStatus->setAnimates(false);
    refStatus->setEnabled(false);
    refStatus->setParent(*gUx);
    page->addChild(*refStatus);

    // 1. INPUT
    GroupParamDescriptor* gIn = desc.defineGroupParam("grp_input");
    gIn->setLabels("1. Input & Exposure", "1. Input", "Input");
    gIn->setOpen(true);
    ChoiceParamDescriptor* inSpace = addChoice(desc, page, gIn, gsfilm::kParam_INPUT_INPUTSPACE, "Input Color Space", "Camera Log/Rec.709 decode", 0);
    const char* spaceLabels[] = {
      "Rec.709 (Display 2.4)", "Sony S-Log3 / S-Gamut3.Cine", "Blackmagic Film Gen 5",
      "ARRI LogC3 (AWG3)", "ARRI LogC4 (AWG4)", "Canon Log 3", "Panasonic V-Log",
      "DJI D-Log M (10-bit)", "DJI D-Log", "RED Log3G10", "Apple Log (Rec.2020)",
      "DaVinci Wide Gamut / Intermediate", "Generic Film Log"
    };
    for (const char* lbl : spaceLabels) inSpace->appendOption(lbl);
    addDouble(desc, page, gIn, gsfilm::kParam_INPUT_EXPOSUREEV, "Scene Exposure (EV)", "Linear exposure stops", -0.05, -4.0, 4.0, 0.05);
    addDouble(desc, page, gIn, gsfilm::kParam_INPUT_TEMPSHIFT, "Temperature", "Warm/Cool balance", 0.06, -1.0, 1.0, 0.01);
    addDouble(desc, page, gIn, gsfilm::kParam_INPUT_TINTSHIFT, "Tint", "Green/Magenta balance", 0.02, -1.0, 1.0, 0.01);

    // 2. FILM NEGATIVE (H&D + DIR)
    GroupParamDescriptor* gFilm = desc.defineGroupParam("grp_film");
    gFilm->setLabels("2. Film Negative (H&D + DIR)", "2. Film", "Film Negative");
    gFilm->setOpen(false);
    addBool(desc, page, gFilm, gsfilm::kParam_FILM_ENABLED, "Enable Film Negative", "Master film stock switch", true);
    ChoiceParamDescriptor* filmProf = addChoice(desc, page, gFilm, gsfilm::kParam_FILM_PROFILEID, "Film Stock (.gsfilm)", "Original sensitometric film profile", 1);
    for (int i = 0; i < gsfilm::kFilmProfileCount; ++i) filmProf->appendOption(gsfilm::kFilmProfileNames[i]);
    addDouble(desc, page, gFilm, gsfilm::kParam_FILM_PUSHPULLEV, "Push / Pull (EV)", "Push/Pull development shift", 0.0, -2.0, 2.0, 0.1);
    addDouble(desc, page, gFilm, gsfilm::kParam_FILM_DENSITY, "CMY Optical Density", "Subtractive dye density", 0.60, 0.0, 1.0, 0.01);
    addDouble(desc, page, gFilm, gsfilm::kParam_FILM_DIRCOUPLERSTRENGTH, "DIR Couplers", "Interlayer DIR coupling strength", 1.15, 0.0, 2.0, 0.02);

    // 3. DEVELOPER / COMPRESSION / EXPAND / CMY
    GroupParamDescriptor* gLab = desc.defineGroupParam("grp_lab");
    gLab->setLabels("3. Developer · Compression · CMY", "3. Lab", "Lab");
    gLab->setOpen(false);
    addBool(desc, page, gLab, gsfilm::kParam_FILM_DEVELOPERENABLED, "Enable Developer", "Developer contrast/gamma", true);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_DEVELOPERCONTRAST, "Developer Contrast", "H&D contrast slope", 0.08, -0.5, 0.6, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_DEVELOPERGAMMA, "Developer Gamma", "Midtone gamma bias", -0.03, -0.4, 0.4, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COLORSEPARATION, "Color Separation", "Subtractive chroma separation", 0.14, -0.5, 0.8, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COLORBOOST, "Color Boost", "Vibrance chromatic lift", 0.04, -0.5, 0.8, 0.01);

    addBool(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONENABLED, "Enable Compression", "Highlight roll-off", true);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONROLLOFF, "Highlight Roll-Off", "Shoulder roll-off strength", 0.55, 0.0, 1.0, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONSHOULDER, "Shoulder Knee", "Compression threshold", 0.70, 0.55, 0.92, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONWHITEPOINT, "White Point", "Highlight ceiling", 0.97, 0.76, 1.0, 0.005);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONSHADOWPROTECT, "Shadow Protect", "Toe protection", 0.55, 0.0, 1.0, 0.01);

    addBool(desc, page, gLab, gsfilm::kParam_FILM_EXPANDENABLED, "Enable Film Expand", "Black/White point remap", false);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDBLACKPOINT, "Black Point", "Toe black point", 0.0, -0.1, 0.15, 0.005);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDWHITEPOINT, "White Point", "Shoulder white point", 1.0, 0.85, 1.1, 0.005);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDSHADOWRECOVERY, "Shadow Recovery", "Low-luma lift", 0.0, -0.5, 0.5, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDHIGHLIGHTRECOVERY, "Highlight Recovery", "High-luma roll-back", 0.0, -0.5, 0.5, 0.01);

    addBool(desc, page, gLab, gsfilm::kParam_FILM_CMYENABLED, "Enable CMY Color Head", "Beer-Lambert CMY filtration", true);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_CMYCYAN, "Cyan <-> Red", "Subtractive cyan density", 0.05, -1.0, 1.0, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_CMYMAGENTA, "Magenta <-> Green", "Subtractive magenta density", 0.04, -1.0, 1.0, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_CMYYELLOW, "Yellow <-> Blue", "Subtractive yellow density", 0.07, -1.0, 1.0, 0.01);
    addBool(desc, page, gLab, gsfilm::kParam_FILM_CMYDENSITYCOMP, "Luminance Density Comp", "Preserve neutral exposure", true);

    // 4. FILM PRINT
    GroupParamDescriptor* gPr = desc.defineGroupParam("grp_print");
    gPr->setLabels("4. Film Print (Positive)", "4. Print", "Film Print");
    gPr->setOpen(false);
    addBool(desc, page, gPr, gsfilm::kParam_PRINT_ENABLED, "Enable Film Print", "Double-inversion positive print", true);
    ChoiceParamDescriptor* prProf = addChoice(desc, page, gPr, gsfilm::kParam_PRINT_PROFILEID, "Print Stock (.gsfilm)", "Positive print emulsion", 0);
    for (int i = 0; i < gsfilm::kPrintProfileCount; ++i) prProf->appendOption(gsfilm::kPrintProfileNames[i]);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_EXPOSUREEV, "Printer Exposure (EV)", "Optical printer exposure", 0.04, -1.5, 1.5, 0.05);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_PRINTERLIGHTR, "Printer Light Red (pts)", "Red printer trim (12pts = 0.5EV)", 0.5, -12.0, 12.0, 0.5);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_PRINTERLIGHTG, "Printer Light Green (pts)", "Green printer trim", 0.0, -12.0, 12.0, 0.5);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_PRINTERLIGHTB, "Printer Light Blue (pts)", "Blue printer trim", -0.5, -12.0, 12.0, 0.5);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_CONTRAST, "Print Contrast", "Positive print gamma slope", 0.06, -0.4, 0.5, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_DENSITY, "Print Density (Dmax)", "Print dye density", 0.58, 0.0, 1.0, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_SATURATION, "Print Saturation", "Print chroma trim", -0.04, -0.5, 0.5, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_LUTMIX, "Print Mix", "Dry/Wet print blend", 0.85, 0.0, 1.0, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_SHADOWWARM, "Shadow Split Warm/Cool", "Print shadow warm/cool split trim", 0.0, -0.25, 0.25, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_SHADOWTINT, "Shadow Split Green/Magenta", "Print shadow green/magenta split trim", 0.0, -0.25, 0.25, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_HIGHLIGHTWARM, "Highlight Split Warm/Cool", "Print highlight warm/cool split trim", 0.0, -0.25, 0.25, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_HIGHLIGHTTINT, "Highlight Split Green/Magenta", "Print highlight green/magenta split trim", 0.0, -0.25, 0.25, 0.01);

    // 5. FILM GRAIN (PCG32)
    GroupParamDescriptor* gGrn = desc.defineGroupParam("grp_grain");
    gGrn->setLabels("5. Film Grain (PCG32)", "5. Grain", "Film Grain");
    gGrn->setOpen(false);
    addBool(desc, page, gGrn, gsfilm::kParam_GRAIN_ENABLED, "Enable Film Grain", "Deterministic silver-halide grain", true);
    ChoiceParamDescriptor* gFmt = addChoice(desc, page, gGrn, gsfilm::kParam_GRAIN_FORMAT, "Film Gauge", "Physical gauge pitch", 2);
    gFmt->appendOption("8mm"); gFmt->appendOption("16mm"); gFmt->appendOption("35mm"); gFmt->appendOption("65mm");
    addInt(desc, page, gGrn, gsfilm::kParam_GRAIN_ISO, "Film ISO", "Emulsion sensitivity", 250, 50, 3200);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_AMOUNT, "Grain Amount", "Density grain strength", 0.22, 0.0, 1.0, 0.01);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_SIZE, "Grain Size", "Crystal cluster multiplier", 0.95, 0.4, 2.5, 0.05);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_ROUGHNESS, "Grain Roughness", "Clumping balance", 0.45, 0.0, 1.0, 0.01);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_CHROMA, "Chroma Grain", "Dye cloud RGB variation", 0.25, 0.0, 1.0, 0.01);
    addInt(desc, page, gGrn, gsfilm::kParam_GRAIN_SEED, "Deterministic Seed", "PCG32 base seed", 1337, 0, 65535);

    // 6. HALATION
    GroupParamDescriptor* gHal = desc.defineGroupParam("grp_halation");
    gHal->setLabels("6. Halation (Linear)", "6. Halation", "Halation");
    gHal->setOpen(false);
    addBool(desc, page, gHal, gsfilm::kParam_HALATION_ENABLED, "Enable Halation", "Red-orange backing scatter", true);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_AMOUNT, "Halation Amount", "Scatter intensity", 0.22, 0.0, 1.0, 0.01);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_THRESHOLD, "Threshold", "Highlight extraction knee", 0.78, 0.35, 0.98, 0.01);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_RADIUS, "Radius", "Exponential scatter radius", 0.40, 0.1, 1.0, 0.01);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_HUE, "Red <-> Amber Hue", "Backing spectral hue trim", 0.05, -0.5, 0.5, 0.01);

    // 7. BLOOM
    GroupParamDescriptor* gBlm = desc.defineGroupParam("grp_bloom");
    gBlm->setLabels("7. Bloom (Karis Pyramid)", "7. Bloom", "Bloom");
    gBlm->setOpen(false);
    addBool(desc, page, gBlm, gsfilm::kParam_BLOOM_ENABLED, "Enable Bloom", "4-level Karis anti-flicker bloom", true);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_AMOUNT, "Bloom Amount", "Highlight veil intensity", 0.18, 0.0, 1.0, 0.01);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_THRESHOLD, "Threshold", "Soft-knee threshold", 0.72, 0.4, 0.98, 0.01);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_RADIUS, "Radius", "Pyramid spread", 0.55, 0.1, 1.0, 0.01);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_WARMTH, "Warmth", "Luminance-neutral warmth tint", 0.12, -0.5, 0.5, 0.01);

    // 8. LENS OPTICS
    GroupParamDescriptor* gOpt = desc.defineGroupParam("grp_optics");
    gOpt->setLabels("8. Lens Optics", "8. Optics", "Optics");
    gOpt->setOpen(false);
    addBool(desc, page, gOpt, gsfilm::kParam_OPTICS_VIGNETTEENABLED, "Enable cos^4 Vignette", "Optical corner falloff", true);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_VIGNETTEAMOUNT, "Vignette Amount", "Corner attenuation", 0.20, 0.0, 1.0, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_VIGNETTEMIDPOINT, "Vignette Midpoint", "Radial falloff midpoint", 0.60, 0.2, 0.9, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_CHROMATICABERRATION, "Chromatic Aberration", "Radial R/B lateral dispersion", 0.07, 0.0, 1.0, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_SOFTFOCUS, "Optical Diffusion (Pro-Mist)", "Soft diffuse micro-veil", 0.10, 0.0, 1.0, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_GATEWEAVE, "Gate Weave", "Deterministic PCG32 sub-pixel weave", 0.04, 0.0, 1.0, 0.01);

    // 9. SKIN, FOLIAGE & 6-HUE SUBTRACTIVE DYE (OKLCh)
    GroupParamDescriptor* gMsk = desc.defineGroupParam("grp_masks");
    gMsk->setLabels("9. Skin, Foliage & 6-Hue Dye (OKLCh)", "9. Dye & Masks", "Dye & Masks");
    gMsk->setOpen(false);
    addDouble(desc, page, gMsk, gsfilm::kParam_MASKS_SKINPROTECTION, "Skin Tone Protection", "Preserves natural OKLCh skin hue & chroma", 0.45, 0.0, 1.0, 0.01);
    addDouble(desc, page, gMsk, gsfilm::kParam_MASKS_FOLIAGEPROTECTION, "Foliage Control", "Tames fluorescent digital greens into filmic foliage", 0.40, 0.0, 1.0, 0.01);
    addDouble(desc, page, gMsk, gsfilm::kParam_MASKS_EARTHRICHNESS, "Earth & Wood Richness", "Adds organic subtractive depth to earth/amber tones", 0.25, 0.0, 1.0, 0.01);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_REDHUE, "Red Dye Hue (deg)", "Subtractive OKLCh Red hue rotation", 0.0, -30.0, 30.0, 0.5);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_YELLOWHUE, "Yellow/Gold Dye Hue (deg)", "Subtractive OKLCh Yellow/Amber hue rotation", 0.0, -30.0, 30.0, 0.5);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_GREENHUE, "Green/Foliage Dye Hue (deg)", "Subtractive OKLCh Green hue rotation", 0.0, -30.0, 30.0, 0.5);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_CYANHUE, "Cyan/Teal Dye Hue (deg)", "Subtractive OKLCh Cyan hue rotation", 0.0, -30.0, 30.0, 0.5);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_BLUEHUE, "Blue/Sky Dye Hue (deg)", "Subtractive OKLCh Blue hue rotation (negative -> turquoise)", 0.0, -35.0, 35.0, 0.5);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_BLUESAT, "Blue/Cyan Dye Chroma", "Subtractive OKLCh Blue/Cyan chroma trim", 0.0, -0.5, 0.6, 0.01);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_GREENSAT, "Green/Yellow Dye Chroma", "Subtractive OKLCh Green/Yellow chroma trim", 0.0, -0.5, 0.6, 0.01);
    addDouble(desc, page, gMsk, gsfilm::kParam_DYE_WARMSAT, "Red/Amber Dye Chroma", "Subtractive OKLCh Red/Amber chroma trim", 0.0, -0.5, 0.6, 0.01);
  }

  ImageEffect* createInstance(OfxImageEffectHandle handle, ContextEnum /*ctx*/) override {
    return new GradeSplitFilmEffect(handle);
  }
};

} // namespace

void OFX::Plugin::getPluginIDs(PluginFactoryArray& factoryArray) {
  static GradeSplitFilmFactory factory;
  factoryArray.push_back(&factory);
}
