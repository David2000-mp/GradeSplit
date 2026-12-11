// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
// Source: specs/film_params.schema.json (v1.0.0)
// Ecosystem: GradeSplitFilm · License: Apache-2.0
#pragma once

#include <cstdint>

namespace gsfilm {

constexpr const char* kSchemaVersion = "1.0.0";
constexpr const char* kPluginBundle = "GradeSplitFilm.ofx.bundle";
constexpr const char* kOfxIdentifier = "com.gradesplit.film.engine";
constexpr const char* kOfxCategory = "GradeSplit";
constexpr const char* kOfxLabel = "GradeSplitFilm Engine";
constexpr int32_t kPluginVersionMajor = 1;
constexpr int32_t kPluginVersionMinor = 0;

// Canonical OpenFX parameter IDs (<= 32 ASCII chars)
constexpr const char* kParam_UX_QUICKLOOK = "gsf_quick_look";
constexpr const char* kParam_UX_MASTERMIX = "gsf_master_mix";
constexpr const char* kParam_UX_REFPATH = "gsf_ref_path";
constexpr const char* kParam_UX_REFMATCHBTN = "gsf_ref_match_btn";
constexpr const char* kParam_UX_REFREMATCHBTN = "gsf_ref_rematch_btn";
constexpr const char* kParam_UX_REFSTATUS = "gsf_ref_status";
constexpr const char* kParam_PRINT_SHADOWWARM = "gsf_prt_sh_warm";
constexpr const char* kParam_PRINT_SHADOWTINT = "gsf_prt_sh_tint";
constexpr const char* kParam_PRINT_HIGHLIGHTWARM = "gsf_prt_hi_warm";
constexpr const char* kParam_PRINT_HIGHLIGHTTINT = "gsf_prt_hi_tint";
constexpr const char* kParam_DYE_REDHUE = "gsf_dye_r_hue";
constexpr const char* kParam_DYE_YELLOWHUE = "gsf_dye_y_hue";
constexpr const char* kParam_DYE_GREENHUE = "gsf_dye_g_hue";
constexpr const char* kParam_DYE_CYANHUE = "gsf_dye_c_hue";
constexpr const char* kParam_DYE_BLUEHUE = "gsf_dye_b_hue";
constexpr const char* kParam_DYE_BLUESAT = "gsf_dye_b_sat";
constexpr const char* kParam_DYE_GREENSAT = "gsf_dye_g_sat";
constexpr const char* kParam_DYE_WARMSAT = "gsf_dye_w_sat";
constexpr const char* kParam_INPUT_INPUTSPACE = "gsf_in_space";
constexpr const char* kParam_INPUT_WORKINGSPACE = "gsf_in_work_space";
constexpr const char* kParam_INPUT_EXPOSUREEV = "gsf_in_exp_ev";
constexpr const char* kParam_INPUT_TEMPSHIFT = "gsf_in_temp";
constexpr const char* kParam_INPUT_TINTSHIFT = "gsf_in_tint";
constexpr const char* kParam_FILM_ENABLED = "gsf_film_enable";
constexpr const char* kParam_FILM_PROFILEID = "gsf_film_profile";
constexpr const char* kParam_FILM_ENGINEMODE = "gsf_film_mode";
constexpr const char* kParam_FILM_PUSHPULLEV = "gsf_film_push_ev";
constexpr const char* kParam_FILM_DENSITY = "gsf_film_density";
constexpr const char* kParam_FILM_DIRCOUPLERSTRENGTH = "gsf_film_dir";
constexpr const char* kParam_FILM_DEVELOPERENABLED = "gsf_dev_enable";
constexpr const char* kParam_FILM_DEVELOPERCONTRAST = "gsf_dev_contrast";
constexpr const char* kParam_FILM_DEVELOPERGAMMA = "gsf_dev_gamma";
constexpr const char* kParam_FILM_COLORSEPARATION = "gsf_dev_sep";
constexpr const char* kParam_FILM_COLORBOOST = "gsf_dev_boost";
constexpr const char* kParam_FILM_COMPRESSIONENABLED = "gsf_cmp_enable";
constexpr const char* kParam_FILM_COMPRESSIONROLLOFF = "gsf_cmp_rolloff";
constexpr const char* kParam_FILM_COMPRESSIONSHOULDER = "gsf_cmp_shoulder";
constexpr const char* kParam_FILM_COMPRESSIONWHITEPOINT = "gsf_cmp_white";
constexpr const char* kParam_FILM_COMPRESSIONSHADOWPROTECT = "gsf_cmp_sh_prot";
constexpr const char* kParam_FILM_EXPANDENABLED = "gsf_exp_enable";
constexpr const char* kParam_FILM_EXPANDBLACKPOINT = "gsf_exp_black";
constexpr const char* kParam_FILM_EXPANDWHITEPOINT = "gsf_exp_white";
constexpr const char* kParam_FILM_EXPANDSHADOWRECOVERY = "gsf_exp_sh_rec";
constexpr const char* kParam_FILM_EXPANDHIGHLIGHTRECOVERY = "gsf_exp_hi_rec";
constexpr const char* kParam_FILM_CMYENABLED = "gsf_cmy_enable";
constexpr const char* kParam_FILM_CMYCYAN = "gsf_cmy_cyan";
constexpr const char* kParam_FILM_CMYMAGENTA = "gsf_cmy_magenta";
constexpr const char* kParam_FILM_CMYYELLOW = "gsf_cmy_yellow";
constexpr const char* kParam_FILM_CMYDENSITYCOMP = "gsf_cmy_dcomp";
constexpr const char* kParam_PRINT_ENABLED = "gsf_prt_enable";
constexpr const char* kParam_PRINT_PROFILEID = "gsf_prt_profile";
constexpr const char* kParam_PRINT_EXPOSUREEV = "gsf_prt_exp_ev";
constexpr const char* kParam_PRINT_PRINTERLIGHTR = "gsf_prt_light_r";
constexpr const char* kParam_PRINT_PRINTERLIGHTG = "gsf_prt_light_g";
constexpr const char* kParam_PRINT_PRINTERLIGHTB = "gsf_prt_light_b";
constexpr const char* kParam_PRINT_CONTRAST = "gsf_prt_contrast";
constexpr const char* kParam_PRINT_DENSITY = "gsf_prt_density";
constexpr const char* kParam_PRINT_SATURATION = "gsf_prt_sat";
constexpr const char* kParam_PRINT_LUTMIX = "gsf_prt_mix";
constexpr const char* kParam_GRAIN_ENABLED = "gsf_grn_enable";
constexpr const char* kParam_GRAIN_FORMAT = "gsf_grn_format";
constexpr const char* kParam_GRAIN_ISO = "gsf_grn_iso";
constexpr const char* kParam_GRAIN_AMOUNT = "gsf_grn_amount";
constexpr const char* kParam_GRAIN_SIZE = "gsf_grn_size";
constexpr const char* kParam_GRAIN_ROUGHNESS = "gsf_grn_rough";
constexpr const char* kParam_GRAIN_CHROMA = "gsf_grn_chroma";
constexpr const char* kParam_GRAIN_SEED = "gsf_grn_seed";
constexpr const char* kParam_HALATION_ENABLED = "gsf_hal_enable";
constexpr const char* kParam_HALATION_AMOUNT = "gsf_hal_amount";
constexpr const char* kParam_HALATION_THRESHOLD = "gsf_hal_thresh";
constexpr const char* kParam_HALATION_RADIUS = "gsf_hal_radius";
constexpr const char* kParam_HALATION_HUE = "gsf_hal_hue";
constexpr const char* kParam_BLOOM_ENABLED = "gsf_blm_enable";
constexpr const char* kParam_BLOOM_AMOUNT = "gsf_blm_amount";
constexpr const char* kParam_BLOOM_THRESHOLD = "gsf_blm_thresh";
constexpr const char* kParam_BLOOM_RADIUS = "gsf_blm_radius";
constexpr const char* kParam_BLOOM_WARMTH = "gsf_blm_warmth";
constexpr const char* kParam_OPTICS_VIGNETTEENABLED = "gsf_opt_vig_en";
constexpr const char* kParam_OPTICS_VIGNETTEAMOUNT = "gsf_opt_vig_amt";
constexpr const char* kParam_OPTICS_VIGNETTEMIDPOINT = "gsf_opt_vig_mid";
constexpr const char* kParam_OPTICS_CHROMATICABERRATION = "gsf_opt_ca";
constexpr const char* kParam_OPTICS_GATEWEAVE = "gsf_opt_weave";
constexpr const char* kParam_OPTICS_SOFTFOCUS = "gsf_opt_soft";
constexpr const char* kParam_MASKS_OVERLAYMODE = "gsf_msk_overlay";
constexpr const char* kParam_MASKS_SKINPROTECTION = "gsf_msk_skin";
constexpr const char* kParam_MASKS_FOLIAGEPROTECTION = "gsf_msk_veg";
constexpr const char* kParam_MASKS_EARTHRICHNESS = "gsf_msk_earth";

struct FilmParams {
  struct Input {
    int32_t inputSpace = 0; // rec709 | slog3 | bmdfilm5 | logc3 | logc4 | clog3 | vlog | dlog_m | dlog | redlog3g10 | applelog | davinci_intermediate | generic_log | custom_cst_lut
    int32_t workingSpace = 0; // dwg | rec709
    float exposureEv = 0.0f; // [-4, 4]
    float tempShift = 0.0f; // [-1, 1]
    float tintShift = 0.0f; // [-1, 1]
  } input;
  struct Film {
    bool enabled = false;
    char profileId[64] = "gs-daylight-250d";
    int32_t engineMode = 0; // physical_hd | legacy_rec709
    float pushPullEv = 0.0f; // [-2, 2]
    float density = 0.5f; // [0, 1]
    float dirCouplerStrength = 1.0f; // [0, 2]
    bool developerEnabled = false;
    float developerContrast = 0.0f; // [-0.5, 0.6]
    float developerGamma = 0.0f; // [-0.4, 0.4]
    float colorSeparation = 0.0f; // [-0.5, 0.8]
    float colorBoost = 0.0f; // [-0.5, 0.8]
    bool compressionEnabled = false;
    float compressionRollOff = 0.45f; // [0, 1]
    float compressionShoulder = 0.72f; // [0.55, 0.92]
    float compressionWhitePoint = 0.98f; // [0.85, 1]
    float compressionShadowProtect = 0.5f; // [0, 1]
    bool expandEnabled = false;
    float expandBlackPoint = 0.0f; // [-0.1, 0.15]
    float expandWhitePoint = 1.0f; // [0.85, 1.1]
    float expandShadowRecovery = 0.0f; // [-0.5, 0.5]
    float expandHighlightRecovery = 0.0f; // [-0.5, 0.5]
    bool cmyEnabled = false;
    float cmyCyan = 0.0f; // [-1, 1]
    float cmyMagenta = 0.0f; // [-1, 1]
    float cmyYellow = 0.0f; // [-1, 1]
    bool cmyDensityComp = true;
  } film;
  struct Print {
    bool enabled = false;
    char profileId[64] = "gs-print-cinema-d65";
    float exposureEv = 0.0f; // [-1.5, 1.5]
    float printerLightR = 0.0f; // [-12, 12]
    float printerLightG = 0.0f; // [-12, 12]
    float printerLightB = 0.0f; // [-12, 12]
    float contrast = 0.0f; // [-0.4, 0.5]
    float density = 0.5f; // [0, 1]
    float saturation = 0.0f; // [-0.5, 0.5]
    float lutMix = 1.0f; // [0, 1]
  } print;
  struct Grain {
    bool enabled = false;
    int32_t format = 2; // 8mm | 16mm | 35mm | 65mm
    int32_t iso = 250; // [50, 3200]
    float amount = 0.25f; // [0, 1]
    float size = 1.0f; // [0.4, 2.5]
    float roughness = 0.5f; // [0, 1]
    float chroma = 0.3f; // [0, 1]
    int32_t seed = 1337; // [0, 65535]
  } grain;
  struct Halation {
    bool enabled = false;
    float amount = 0.35f; // [0, 1]
    float threshold = 0.78f; // [0.35, 0.98]
    float radius = 0.45f; // [0.1, 1]
    float hue = 0.0f; // [-0.5, 0.5]
  } halation;
  struct Bloom {
    bool enabled = false;
    float amount = 0.25f; // [0, 1]
    float threshold = 0.72f; // [0.4, 0.98]
    float radius = 0.5f; // [0.1, 1]
    float warmth = 0.1f; // [-0.5, 0.5]
  } bloom;
  struct Optics {
    bool vignetteEnabled = false;
    float vignetteAmount = 0.28f; // [0, 1]
    float vignetteMidpoint = 0.55f; // [0.2, 0.9]
    float chromaticAberration = 0.0f; // [0, 1]
    float gateWeave = 0.0f; // [0, 1]
    float softFocus = 0.0f; // [0, 1]
  } optics;
  struct Masks {
    int32_t overlayMode = 0; // off | all | skin | vegetation | earth | shadows
    float skinProtection = 0.72f; // [0, 1]
    float foliageProtection = 0.5f; // [0, 1]
    float earthRichness = 0.5f; // [0, 1]
  } masks;
};

inline FilmParams defaultFilmParams() { return FilmParams{}; }

} // namespace gsfilm
