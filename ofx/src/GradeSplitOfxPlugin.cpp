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
#include <string>

#include "ofxsImageEffect.h"
#include "ofxsMultiThread.h"
#include "ofxsProcessing.h"
#include "ofxsSupportPrivate.h"

#include "gradesplit_params.h"
#include "gradesplit_profiles.h"
#include "gradesplit_cpu_pipeline.hpp"

using namespace OFX;

#ifdef GSF_ENABLE_CUDA
extern "C" bool RunGradeSplitCudaPipeline(
    void* p_Stream,
    int width,
    int height,
    const gsfilm::KernelParams* paramsPtr,
    const float* d_InputRgba,
    float* d_OutputRgba);
extern "C" void ReleaseGradeSplitCudaPool();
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

#ifdef GSF_ENABLE_CUDA
  virtual void processImagesCUDA() override {
    const OfxRectI& bounds = _srcImg->getBounds();
    const int width = bounds.x2 - bounds.x1;
    const int height = bounds.y2 - bounds.y1;
    const float* input = static_cast<const float*>(_srcImg->getPixelData());
    float* output = static_cast<float*>(_dstImg->getPixelData());
    RunGradeSplitCudaPipeline(_pCudaStream, width, height, &_params, input, output);
  }
#endif

  virtual void multiThreadProcessImages(OfxRectI /*procWindow*/) override {
    // Spatial multi-pass effects (Halation/Bloom/CA) require full-frame contiguous processing on CPU
    if (!_srcImg || !_dstImg) return;
    const OfxRectI& bounds = _srcImg->getBounds();
    const int width = bounds.x2 - bounds.x1;
    const int height = bounds.y2 - bounds.y1;
    const float* input = static_cast<const float*>(_srcImg->getPixelData());
    float* output = static_cast<float*>(_dstImg->getPixelData());
    if (input && output && width > 0 && height > 0) {
      gsfilm::runCpuFullPipelineRGBA(input, output, width, height, _params);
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
};

// ============================================================================
// EFFECT INSTANCE
// ============================================================================

class GradeSplitFilmEffect : public OFX::ImageEffect {
public:
  explicit GradeSplitFilmEffect(OfxImageEffectHandle handle)
      : ImageEffect(handle) {
    m_DstClip = fetchClip(kOfxImageEffectOutputClipName);
    m_SrcClip = fetchClip(kOfxImageEffectSimpleSourceClipName);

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
  }

  ~GradeSplitFilmEffect() override {
#ifdef GSF_ENABLE_CUDA
    ReleaseGradeSplitCudaPool();
#endif
  }

  gsfilm::KernelParams readParamsAtTime(double t) const {
    auto readChoice = [t](OFX::ChoiceParam* p) -> int32_t {
      int v = 0;
      p->getValueAtTime(t, v);
      return static_cast<int32_t>(v);
    };
    gsfilm::KernelParams kp{};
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
    return kp;
  }

  bool isIdentity(const IsIdentityArguments& args, Clip*& identityClip, double& identityTime) override {
    const gsfilm::KernelParams p = readParamsAtTime(args.time);
    const bool anyActive =
        p.inputSpaceIdx != 0 || fabsf(p.exposureEv) > 1e-4f || fabsf(p.tempShift) > 1e-4f || fabsf(p.tintShift) > 1e-4f ||
        p.filmEnabled || p.developerEnabled || p.compressionEnabled || p.expandEnabled || p.cmyEnabled ||
        p.printEnabled || (p.grainEnabled && p.grainAmount > 0.001f) ||
        (p.halationEnabled && p.halationAmount > 0.001f) || (p.bloomEnabled && p.bloomAmount > 0.001f) ||
        (p.vignetteEnabled && fabsf(p.vignetteExposure) > 0.002f) ||
        p.chromaticAberration > 0.001f || p.softFocus > 0.001f || p.damageEnabled;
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
    if (src->getPixelDepth() != dst->getPixelDepth() || src->getPixelComponents() != dst->getPixelComponents()) {
      OFX::throwSuiteStatusException(kOfxStatErrValue);
    }

    GradeSplitProcessor proc(*this);
    proc.setDstImg(dst.get());
    proc.setSrcImg(src.get());
    proc.setGPURenderArgs(args);
    proc.setRenderWindow(args.renderWindow);
    proc.setKernelParams(readParamsAtTime(args.time));
    proc.processSmart();
  }

private:
  Clip* m_DstClip;
  Clip* m_SrcClip;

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

    // 1. INPUT
    GroupParamDescriptor* gIn = desc.defineGroupParam("grp_input");
    gIn->setLabels("1. Input & Exposure", "1. Input", "Input");
    ChoiceParamDescriptor* inSpace = addChoice(desc, page, gIn, gsfilm::kParam_INPUT_INPUTSPACE, "Input Color Space", "Camera Log/Rec.709 decode", 0);
    const char* spaceLabels[] = {
      "Rec.709 (Display 2.4)", "Sony S-Log3 / S-Gamut3.Cine", "Blackmagic Film Gen 5",
      "ARRI LogC3 (AWG3)", "ARRI LogC4 (AWG4)", "Canon Log 3", "Panasonic V-Log",
      "DJI D-Log M (10-bit)", "DJI D-Log", "RED Log3G10", "Apple Log (Rec.2020)",
      "DaVinci Wide Gamut / Intermediate", "Generic Film Log"
    };
    for (const char* lbl : spaceLabels) inSpace->appendOption(lbl);
    addDouble(desc, page, gIn, gsfilm::kParam_INPUT_EXPOSUREEV, "Scene Exposure (EV)", "Linear exposure stops", 0.0, -4.0, 4.0, 0.05);
    addDouble(desc, page, gIn, gsfilm::kParam_INPUT_TEMPSHIFT, "Temperature", "Warm/Cool balance", 0.0, -1.0, 1.0, 0.01);
    addDouble(desc, page, gIn, gsfilm::kParam_INPUT_TINTSHIFT, "Tint", "Green/Magenta balance", 0.0, -1.0, 1.0, 0.01);

    // 2. FILM NEGATIVE (H&D + DIR)
    GroupParamDescriptor* gFilm = desc.defineGroupParam("grp_film");
    gFilm->setLabels("2. Film Negative (H&D + DIR)", "2. Film", "Film Negative");
    addBool(desc, page, gFilm, gsfilm::kParam_FILM_ENABLED, "Enable Film Negative", "Master film stock switch", true);
    ChoiceParamDescriptor* filmProf = addChoice(desc, page, gFilm, gsfilm::kParam_FILM_PROFILEID, "Film Stock (.gsfilm)", "Original sensitometric film profile", 1);
    for (int i = 0; i < gsfilm::kFilmProfileCount; ++i) filmProf->appendOption(gsfilm::kFilmProfileNames[i]);
    addDouble(desc, page, gFilm, gsfilm::kParam_FILM_PUSHPULLEV, "Push / Pull (EV)", "Push/Pull development shift", 0.0, -2.0, 2.0, 0.1);
    addDouble(desc, page, gFilm, gsfilm::kParam_FILM_DENSITY, "CMY Optical Density", "Subtractive dye density", 0.5, 0.0, 1.0, 0.01);
    addDouble(desc, page, gFilm, gsfilm::kParam_FILM_DIRCOUPLERSTRENGTH, "DIR Couplers", "Interlayer DIR coupling strength", 1.0, 0.0, 2.0, 0.02);

    // 3. DEVELOPER / COMPRESSION / EXPAND / CMY
    GroupParamDescriptor* gLab = desc.defineGroupParam("grp_lab");
    gLab->setLabels("3. Developer · Compression · CMY", "3. Lab", "Lab");
    gLab->setOpen(false);
    addBool(desc, page, gLab, gsfilm::kParam_FILM_DEVELOPERENABLED, "Enable Developer", "Developer contrast/gamma", false);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_DEVELOPERCONTRAST, "Developer Contrast", "H&D contrast slope", 0.0, -0.5, 0.6, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_DEVELOPERGAMMA, "Developer Gamma", "Midtone gamma bias", 0.0, -0.4, 0.4, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COLORSEPARATION, "Color Separation", "Subtractive chroma separation", 0.0, -0.5, 0.8, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COLORBOOST, "Color Boost", "Vibrance chromatic lift", 0.0, -0.5, 0.8, 0.01);

    addBool(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONENABLED, "Enable Compression", "Highlight roll-off", false);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONROLLOFF, "Highlight Roll-Off", "Shoulder roll-off strength", 0.45, 0.0, 1.0, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONSHOULDER, "Shoulder Knee", "Compression threshold", 0.72, 0.55, 0.92, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONWHITEPOINT, "White Point", "Highlight ceiling", 0.98, 0.85, 1.0, 0.005);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_COMPRESSIONSHADOWPROTECT, "Shadow Protect", "Toe protection", 0.5, 0.0, 1.0, 0.01);

    addBool(desc, page, gLab, gsfilm::kParam_FILM_EXPANDENABLED, "Enable Film Expand", "Black/White point remap", false);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDBLACKPOINT, "Black Point", "Toe black point", 0.0, -0.1, 0.15, 0.005);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDWHITEPOINT, "White Point", "Shoulder white point", 1.0, 0.85, 1.1, 0.005);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDSHADOWRECOVERY, "Shadow Recovery", "Low-luma lift", 0.0, -0.5, 0.5, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_EXPANDHIGHLIGHTRECOVERY, "Highlight Recovery", "High-luma roll-back", 0.0, -0.5, 0.5, 0.01);

    addBool(desc, page, gLab, gsfilm::kParam_FILM_CMYENABLED, "Enable CMY Color Head", "Beer-Lambert CMY filtration", false);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_CMYCYAN, "Cyan <-> Red", "Subtractive cyan density", 0.0, -1.0, 1.0, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_CMYMAGENTA, "Magenta <-> Green", "Subtractive magenta density", 0.0, -1.0, 1.0, 0.01);
    addDouble(desc, page, gLab, gsfilm::kParam_FILM_CMYYELLOW, "Yellow <-> Blue", "Subtractive yellow density", 0.0, -1.0, 1.0, 0.01);
    addBool(desc, page, gLab, gsfilm::kParam_FILM_CMYDENSITYCOMP, "Luminance Density Comp", "Preserve neutral exposure", true);

    // 4. FILM PRINT
    GroupParamDescriptor* gPr = desc.defineGroupParam("grp_print");
    gPr->setLabels("4. Film Print (Positive)", "4. Print", "Film Print");
    addBool(desc, page, gPr, gsfilm::kParam_PRINT_ENABLED, "Enable Film Print", "Double-inversion positive print", false);
    ChoiceParamDescriptor* prProf = addChoice(desc, page, gPr, gsfilm::kParam_PRINT_PROFILEID, "Print Stock (.gsfilm)", "Positive print emulsion", 0);
    for (int i = 0; i < gsfilm::kPrintProfileCount; ++i) prProf->appendOption(gsfilm::kPrintProfileNames[i]);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_EXPOSUREEV, "Printer Exposure (EV)", "Optical printer exposure", 0.0, -1.5, 1.5, 0.05);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_PRINTERLIGHTR, "Printer Light Red (pts)", "Red printer trim (12pts = 0.5EV)", 0.0, -12.0, 12.0, 0.5);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_PRINTERLIGHTG, "Printer Light Green (pts)", "Green printer trim", 0.0, -12.0, 12.0, 0.5);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_PRINTERLIGHTB, "Printer Light Blue (pts)", "Blue printer trim", 0.0, -12.0, 12.0, 0.5);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_CONTRAST, "Print Contrast", "Positive print gamma slope", 0.0, -0.4, 0.5, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_DENSITY, "Print Density (Dmax)", "Print dye density", 0.5, 0.0, 1.0, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_SATURATION, "Print Saturation", "Print chroma trim", 0.0, -0.5, 0.5, 0.01);
    addDouble(desc, page, gPr, gsfilm::kParam_PRINT_LUTMIX, "Print Mix", "Dry/Wet print blend", 1.0, 0.0, 1.0, 0.01);

    // 5. FILM GRAIN (PCG32)
    GroupParamDescriptor* gGrn = desc.defineGroupParam("grp_grain");
    gGrn->setLabels("5. Film Grain (PCG32)", "5. Grain", "Film Grain");
    addBool(desc, page, gGrn, gsfilm::kParam_GRAIN_ENABLED, "Enable Film Grain", "Deterministic silver-halide grain", false);
    ChoiceParamDescriptor* gFmt = addChoice(desc, page, gGrn, gsfilm::kParam_GRAIN_FORMAT, "Film Gauge", "Physical gauge pitch", 2);
    gFmt->appendOption("8mm"); gFmt->appendOption("16mm"); gFmt->appendOption("35mm"); gFmt->appendOption("65mm");
    addInt(desc, page, gGrn, gsfilm::kParam_GRAIN_ISO, "Film ISO", "Emulsion sensitivity", 250, 50, 3200);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_AMOUNT, "Grain Amount", "Density grain strength", 0.25, 0.0, 1.0, 0.01);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_SIZE, "Grain Size", "Crystal cluster multiplier", 1.0, 0.4, 2.5, 0.05);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_ROUGHNESS, "Grain Roughness", "Clumping balance", 0.5, 0.0, 1.0, 0.01);
    addDouble(desc, page, gGrn, gsfilm::kParam_GRAIN_CHROMA, "Chroma Grain", "Dye cloud RGB variation", 0.3, 0.0, 1.0, 0.01);
    addInt(desc, page, gGrn, gsfilm::kParam_GRAIN_SEED, "Deterministic Seed", "PCG32 base seed", 1337, 0, 65535);

    // 6. HALATION
    GroupParamDescriptor* gHal = desc.defineGroupParam("grp_halation");
    gHal->setLabels("6. Halation (Linear)", "6. Halation", "Halation");
    addBool(desc, page, gHal, gsfilm::kParam_HALATION_ENABLED, "Enable Halation", "Red-orange backing scatter", false);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_AMOUNT, "Halation Amount", "Scatter intensity", 0.35, 0.0, 1.0, 0.01);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_THRESHOLD, "Threshold", "Highlight extraction knee", 0.72, 0.35, 0.98, 0.01);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_RADIUS, "Radius", "Exponential scatter radius", 0.45, 0.1, 1.0, 0.01);
    addDouble(desc, page, gHal, gsfilm::kParam_HALATION_HUE, "Red <-> Amber Hue", "Backing spectral hue trim", 0.0, -0.5, 0.5, 0.01);

    // 7. BLOOM
    GroupParamDescriptor* gBlm = desc.defineGroupParam("grp_bloom");
    gBlm->setLabels("7. Bloom (Karis Pyramid)", "7. Bloom", "Bloom");
    addBool(desc, page, gBlm, gsfilm::kParam_BLOOM_ENABLED, "Enable Bloom", "4-level Karis anti-flicker bloom", false);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_AMOUNT, "Bloom Amount", "Highlight veil intensity", 0.25, 0.0, 1.0, 0.01);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_THRESHOLD, "Threshold", "Soft-knee threshold", 0.68, 0.4, 0.98, 0.01);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_RADIUS, "Radius", "Pyramid spread", 0.5, 0.1, 1.0, 0.01);
    addDouble(desc, page, gBlm, gsfilm::kParam_BLOOM_WARMTH, "Warmth", "Luminance-neutral warmth tint", 0.1, -0.5, 0.5, 0.01);

    // 8. LENS OPTICS
    GroupParamDescriptor* gOpt = desc.defineGroupParam("grp_optics");
    gOpt->setLabels("8. Lens Optics", "8. Optics", "Optics");
    addBool(desc, page, gOpt, gsfilm::kParam_OPTICS_VIGNETTEENABLED, "Enable cos^4 Vignette", "Optical corner falloff", false);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_VIGNETTEAMOUNT, "Vignette Amount", "Corner attenuation", 0.28, 0.0, 1.0, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_VIGNETTEMIDPOINT, "Vignette Midpoint", "Radial falloff midpoint", 0.55, 0.2, 0.9, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_CHROMATICABERRATION, "Chromatic Aberration", "Radial R/B lateral dispersion", 0.0, 0.0, 1.0, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_SOFTFOCUS, "Optical Diffusion (Pro-Mist)", "Soft diffuse micro-veil", 0.0, 0.0, 1.0, 0.01);
    addDouble(desc, page, gOpt, gsfilm::kParam_OPTICS_GATEWEAVE, "Gate Weave", "Deterministic PCG32 sub-pixel weave", 0.0, 0.0, 1.0, 0.01);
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
