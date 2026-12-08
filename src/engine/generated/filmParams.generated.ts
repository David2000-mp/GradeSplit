/* eslint-disable */
// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.
// Source: specs/film_params.schema.json (v1.0.0)
// Ecosystem: GradeSplitFilm · License: Apache-2.0

export const GSF_SCHEMA_VERSION = '1.0.0' as const;
export const GSF_PLUGIN_BUNDLE = 'GradeSplitFilm.ofx.bundle' as const;
export const GSF_OFX_IDENTIFIER = 'com.gradesplit.film.engine' as const;
export const GSF_OFX_CATEGORY = 'GradeSplit' as const;

export type StudioSectionId = 'input' | 'film' | 'print' | 'grain' | 'halation' | 'bloom' | 'optics' | 'masks';

export interface StudioSectionMeta {
  id: StudioSectionId;
  label: string;
  order: number;
  description: string;
}

export const STUDIO_SECTIONS: readonly StudioSectionMeta[] = [
  {
    "id": "input",
    "label": "Input",
    "order": 1,
    "description": "Color space decode, working space, and scene exposure/white balance."
  },
  {
    "id": "film",
    "label": "Film",
    "order": 2,
    "description": "Physical Hurter-Driffield (H&D) sensitometry, CMY optical density, DIR couplers, and developer/compression/expand."
  },
  {
    "id": "print",
    "label": "Print",
    "order": 3,
    "description": "Positive print emulsion H&D curve, RGB optical printer lights, and print stock tone reproduction."
  },
  {
    "id": "grain",
    "label": "Grain",
    "order": 4,
    "description": "Silver-halide density-space film grain parameters (spatial multi-pass in Stage 2 / OFX Stage 3)."
  },
  {
    "id": "halation",
    "label": "Halation",
    "order": 5,
    "description": "Anti-halation backing red-orange optical backscatter parameters."
  },
  {
    "id": "bloom",
    "label": "Bloom",
    "order": 6,
    "description": "Linear-light optical highlight glow and diffusion parameters."
  },
  {
    "id": "optics",
    "label": "Optics",
    "order": 7,
    "description": "Lens vignette, chromatic aberration, gate weave, dust, scratches, and diffusion."
  },
  {
    "id": "masks",
    "label": "Masks",
    "order": 8,
    "description": "Perceptual OKLCh semantic mask overlays and chromatic separation guards."
  }
] as const;

export interface FilmParamSpec {
  key: string;
  ofxId: string;
  section: StudioSectionId;
  type: 'float' | 'int' | 'bool' | 'enum' | 'string';
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  default: number | boolean | string;
  enumValues?: readonly string[];
  description: string;
}

export const FILM_PARAM_SPECS: readonly FilmParamSpec[] = [
  {
    "key": "input.inputSpace",
    "ofxId": "gsf_in_space",
    "section": "input",
    "type": "enum",
    "label": "Input Color Space",
    "default": "rec709",
    "enumValues": [
      "rec709",
      "slog3",
      "bmdfilm5",
      "logc3",
      "logc4",
      "clog3",
      "vlog",
      "dlog_m",
      "dlog",
      "redlog3g10",
      "applelog",
      "davinci_intermediate",
      "generic_log",
      "custom_cst_lut"
    ],
    "description": "Camera OETF / gamut decoded to scene-linear before sensitometry."
  },
  {
    "key": "input.workingSpace",
    "ofxId": "gsf_in_work_space",
    "section": "input",
    "type": "enum",
    "label": "Working Color Space",
    "default": "dwg",
    "enumValues": [
      "dwg",
      "rec709"
    ],
    "description": "Internal wide-gamut or display-referred working space."
  },
  {
    "key": "input.exposureEv",
    "ofxId": "gsf_in_exp_ev",
    "section": "input",
    "type": "float",
    "label": "Scene Exposure",
    "unit": "EV",
    "min": -4,
    "max": 4,
    "step": 0.05,
    "default": 0,
    "description": "Photographic scene-linear exposure compensation in stops (2^EV)."
  },
  {
    "key": "input.tempShift",
    "ofxId": "gsf_in_temp",
    "section": "input",
    "type": "float",
    "label": "Color Temperature",
    "unit": "",
    "min": -1,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Pre-emulsion chromatic adaptation along warm/cool axis."
  },
  {
    "key": "input.tintShift",
    "ofxId": "gsf_in_tint",
    "section": "input",
    "type": "float",
    "label": "Green / Magenta Tint",
    "unit": "",
    "min": -1,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Pre-emulsion green/magenta balance."
  },
  {
    "key": "film.enabled",
    "ofxId": "gsf_film_enable",
    "section": "film",
    "type": "bool",
    "label": "Enable Film Negative",
    "default": false,
    "description": "Master bypass for the photochemical film negative stage."
  },
  {
    "key": "film.profileId",
    "ofxId": "gsf_film_profile",
    "section": "film",
    "type": "string",
    "label": "Film Profile ID",
    "default": "gs-daylight-250d",
    "description": "Identifier of an original .gsfilm.json negative/slide/B&W profile."
  },
  {
    "key": "film.engineMode",
    "ofxId": "gsf_film_mode",
    "section": "film",
    "type": "enum",
    "label": "Film Math Engine",
    "default": "physical_hd",
    "enumValues": [
      "physical_hd",
      "legacy_rec709"
    ],
    "description": "Physical log10(E) H&D + CMY density + DIR engine vs legacy v2.7 display curve."
  },
  {
    "key": "film.pushPullEv",
    "ofxId": "gsf_film_push_ev",
    "section": "film",
    "type": "float",
    "label": "Push / Pull",
    "unit": "EV",
    "min": -2,
    "max": 2,
    "step": 0.1,
    "default": 0,
    "description": "Push (+EV) or Pull (-EV) development shift modifying exposure index, gamma slope, and toe."
  },
  {
    "key": "film.density",
    "ofxId": "gsf_film_density",
    "section": "film",
    "type": "float",
    "label": "Optical Density",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Subtractive CMY optical dye density scaling (0.5 = profile nominal)."
  },
  {
    "key": "film.dirCouplerStrength",
    "ofxId": "gsf_film_dir",
    "section": "film",
    "type": "float",
    "label": "DIR Coupler Strength",
    "unit": "",
    "min": 0,
    "max": 2,
    "step": 0.02,
    "default": 1,
    "description": "Interlayer Dye Inhibitor Releasing (DIR) coupling multiplier in optical density space."
  },
  {
    "key": "film.developerEnabled",
    "ofxId": "gsf_dev_enable",
    "section": "film",
    "type": "bool",
    "label": "Enable Film Developer",
    "default": false,
    "description": "Enables developer contrast, gamma, color separation, and boost."
  },
  {
    "key": "film.developerContrast",
    "ofxId": "gsf_dev_contrast",
    "section": "film",
    "type": "float",
    "label": "Developer Contrast",
    "unit": "",
    "min": -0.5,
    "max": 0.6,
    "step": 0.01,
    "default": 0,
    "description": "H&D midtone slope adjustment from development time/agitation."
  },
  {
    "key": "film.developerGamma",
    "ofxId": "gsf_dev_gamma",
    "section": "film",
    "type": "float",
    "label": "Developer Gamma",
    "unit": "",
    "min": -0.4,
    "max": 0.4,
    "step": 0.01,
    "default": 0,
    "description": "Midtone density gamma bias."
  },
  {
    "key": "film.colorSeparation",
    "ofxId": "gsf_dev_sep",
    "section": "film",
    "type": "float",
    "label": "Color Separation",
    "unit": "",
    "min": -0.5,
    "max": 0.8,
    "step": 0.01,
    "default": 0,
    "description": "Subtractive chroma separation with luminance-preserving dye deepening."
  },
  {
    "key": "film.colorBoost",
    "ofxId": "gsf_dev_boost",
    "section": "film",
    "type": "float",
    "label": "Color Boost",
    "unit": "",
    "min": -0.5,
    "max": 0.8,
    "step": 0.01,
    "default": 0,
    "description": "Vibrance-weighted chromatic lift protecting already saturated hues."
  },
  {
    "key": "film.compressionEnabled",
    "ofxId": "gsf_cmp_enable",
    "section": "film",
    "type": "bool",
    "label": "Enable Film Compression",
    "default": false,
    "description": "Enables smooth hyperbolic highlight shoulder compression."
  },
  {
    "key": "film.compressionRollOff",
    "ofxId": "gsf_cmp_rolloff",
    "section": "film",
    "type": "float",
    "label": "Highlight Roll-Off",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.45,
    "description": "Strength of exponential shoulder compression."
  },
  {
    "key": "film.compressionShoulder",
    "ofxId": "gsf_cmp_shoulder",
    "section": "film",
    "type": "float",
    "label": "Shoulder Knee",
    "unit": "",
    "min": 0.55,
    "max": 0.92,
    "step": 0.01,
    "default": 0.72,
    "description": "Luminance threshold where highlight roll-off begins."
  },
  {
    "key": "film.compressionWhitePoint",
    "ofxId": "gsf_cmp_white",
    "section": "film",
    "type": "float",
    "label": "Compression White Point",
    "unit": "",
    "min": 0.85,
    "max": 1,
    "step": 0.005,
    "default": 0.98,
    "description": "Asymptotic highlight ceiling."
  },
  {
    "key": "film.compressionShadowProtect",
    "ofxId": "gsf_cmp_sh_prot",
    "section": "film",
    "type": "float",
    "label": "Shadow Protect",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Prevents toe crushing during strong highlight compression."
  },
  {
    "key": "film.expandEnabled",
    "ofxId": "gsf_exp_enable",
    "section": "film",
    "type": "bool",
    "label": "Enable Film Expand",
    "default": false,
    "description": "Black/white point expansion and shadow/highlight recovery."
  },
  {
    "key": "film.expandBlackPoint",
    "ofxId": "gsf_exp_black",
    "section": "film",
    "type": "float",
    "label": "Black Point",
    "unit": "",
    "min": -0.1,
    "max": 0.15,
    "step": 0.005,
    "default": 0,
    "description": "Toe black point remapping."
  },
  {
    "key": "film.expandWhitePoint",
    "ofxId": "gsf_exp_white",
    "section": "film",
    "type": "float",
    "label": "White Point",
    "unit": "",
    "min": 0.85,
    "max": 1.1,
    "step": 0.005,
    "default": 1,
    "description": "Shoulder white point remapping."
  },
  {
    "key": "film.expandShadowRecovery",
    "ofxId": "gsf_exp_sh_rec",
    "section": "film",
    "type": "float",
    "label": "Shadow Recovery",
    "unit": "",
    "min": -0.5,
    "max": 0.5,
    "step": 0.01,
    "default": 0,
    "description": "Smooth low-luma recovery."
  },
  {
    "key": "film.expandHighlightRecovery",
    "ofxId": "gsf_exp_hi_rec",
    "section": "film",
    "type": "float",
    "label": "Highlight Recovery",
    "unit": "",
    "min": -0.5,
    "max": 0.5,
    "step": 0.01,
    "default": 0,
    "description": "Smooth high-luma recovery."
  },
  {
    "key": "film.cmyEnabled",
    "ofxId": "gsf_cmy_enable",
    "section": "film",
    "type": "bool",
    "label": "Enable CMY Color Head",
    "default": false,
    "description": "Subtractive Cyan/Magenta/Yellow optical enlarger filtration."
  },
  {
    "key": "film.cmyCyan",
    "ofxId": "gsf_cmy_cyan",
    "section": "film",
    "type": "float",
    "label": "Cyan Filter",
    "unit": "",
    "min": -1,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Subtractive Cyan density (+Cyan / -Red)."
  },
  {
    "key": "film.cmyMagenta",
    "ofxId": "gsf_cmy_magenta",
    "section": "film",
    "type": "float",
    "label": "Magenta Filter",
    "unit": "",
    "min": -1,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Subtractive Magenta density (+Magenta / -Green)."
  },
  {
    "key": "film.cmyYellow",
    "ofxId": "gsf_cmy_yellow",
    "section": "film",
    "type": "float",
    "label": "Yellow Filter",
    "unit": "",
    "min": -1,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Subtractive Yellow density (+Yellow / -Blue)."
  },
  {
    "key": "film.cmyDensityComp",
    "ofxId": "gsf_cmy_dcomp",
    "section": "film",
    "type": "bool",
    "label": "CMY Density Compensation",
    "default": true,
    "description": "Normalizes transmittance so CMY filtration preserves neutral luminance."
  },
  {
    "key": "print.enabled",
    "ofxId": "gsf_prt_enable",
    "section": "print",
    "type": "bool",
    "label": "Enable Film Print",
    "default": false,
    "description": "Enables positive print stock H&D emulation and RGB printer lights."
  },
  {
    "key": "print.profileId",
    "ofxId": "gsf_prt_profile",
    "section": "print",
    "type": "string",
    "label": "Print Profile ID",
    "default": "gs-print-cinema-d65",
    "description": "Identifier of an original .gsfilm.json print stock or Resolve LUT print profile."
  },
  {
    "key": "print.exposureEv",
    "ofxId": "gsf_prt_exp_ev",
    "section": "print",
    "type": "float",
    "label": "Printer Exposure",
    "unit": "EV",
    "min": -1.5,
    "max": 1.5,
    "step": 0.05,
    "default": 0,
    "description": "Master optical printer exposure in stops."
  },
  {
    "key": "print.printerLightR",
    "ofxId": "gsf_prt_light_r",
    "section": "print",
    "type": "float",
    "label": "Printer Light Red",
    "unit": "pts",
    "min": -12,
    "max": 12,
    "step": 0.5,
    "default": 0,
    "description": "Optical printer Red light trim in printer points (12 pts = 0.5 EV)."
  },
  {
    "key": "print.printerLightG",
    "ofxId": "gsf_prt_light_g",
    "section": "print",
    "type": "float",
    "label": "Printer Light Green",
    "unit": "pts",
    "min": -12,
    "max": 12,
    "step": 0.5,
    "default": 0,
    "description": "Optical printer Green light trim in printer points."
  },
  {
    "key": "print.printerLightB",
    "ofxId": "gsf_prt_light_b",
    "section": "print",
    "type": "float",
    "label": "Printer Light Blue",
    "unit": "pts",
    "min": -12,
    "max": 12,
    "step": 0.5,
    "default": 0,
    "description": "Optical printer Blue light trim in printer points."
  },
  {
    "key": "print.contrast",
    "ofxId": "gsf_prt_contrast",
    "section": "print",
    "type": "float",
    "label": "Print Contrast",
    "unit": "",
    "min": -0.4,
    "max": 0.5,
    "step": 0.01,
    "default": 0,
    "description": "Positive print emulsion gamma slope adjustment."
  },
  {
    "key": "print.density",
    "ofxId": "gsf_prt_density",
    "section": "print",
    "type": "float",
    "label": "Print Density",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Print dye density and Dmax saturation depth."
  },
  {
    "key": "print.saturation",
    "ofxId": "gsf_prt_sat",
    "section": "print",
    "type": "float",
    "label": "Print Saturation",
    "unit": "",
    "min": -0.5,
    "max": 0.5,
    "step": 0.01,
    "default": 0,
    "description": "Print stock chromatic amplitude trim."
  },
  {
    "key": "print.lutMix",
    "ofxId": "gsf_prt_mix",
    "section": "print",
    "type": "float",
    "label": "Print Mix",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 1,
    "description": "Blend between dry signal and print output."
  },
  {
    "key": "grain.enabled",
    "ofxId": "gsf_grn_enable",
    "section": "grain",
    "type": "bool",
    "label": "Enable Film Grain",
    "default": false,
    "description": "Enables silver-halide film grain."
  },
  {
    "key": "grain.format",
    "ofxId": "gsf_grn_format",
    "section": "grain",
    "type": "enum",
    "label": "Film Gauge",
    "default": "35mm",
    "enumValues": [
      "8mm",
      "16mm",
      "35mm",
      "65mm"
    ],
    "description": "Simulated film gauge controlling grain scale and clumping."
  },
  {
    "key": "grain.iso",
    "ofxId": "gsf_grn_iso",
    "section": "grain",
    "type": "int",
    "label": "Film ISO",
    "unit": "ISO",
    "min": 50,
    "max": 3200,
    "step": 50,
    "default": 250,
    "description": "Simulated emulsion sensitivity affecting grain variance."
  },
  {
    "key": "grain.amount",
    "ofxId": "gsf_grn_amount",
    "section": "grain",
    "type": "float",
    "label": "Grain Amount",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.25,
    "description": "Overall film grain modulation strength."
  },
  {
    "key": "grain.size",
    "ofxId": "gsf_grn_size",
    "section": "grain",
    "type": "float",
    "label": "Grain Size",
    "unit": "",
    "min": 0.4,
    "max": 2.5,
    "step": 0.05,
    "default": 1,
    "description": "Relative grain crystal cluster size."
  },
  {
    "key": "grain.roughness",
    "ofxId": "gsf_grn_rough",
    "section": "grain",
    "type": "float",
    "label": "Grain Roughness",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Micro-clumping variance."
  },
  {
    "key": "grain.chroma",
    "ofxId": "gsf_grn_chroma",
    "section": "grain",
    "type": "float",
    "label": "Chroma Grain",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.3,
    "description": "Dye cloud chromatic separation (0 = monochrome silver grain)."
  },
  {
    "key": "grain.seed",
    "ofxId": "gsf_grn_seed",
    "section": "grain",
    "type": "int",
    "label": "Grain Seed",
    "unit": "",
    "min": 0,
    "max": 65535,
    "step": 1,
    "default": 1337,
    "description": "Deterministic PCG32 base seed for reproducible renders."
  },
  {
    "key": "halation.enabled",
    "ofxId": "gsf_hal_enable",
    "section": "halation",
    "type": "bool",
    "label": "Enable Halation",
    "default": false,
    "description": "Enables optical red-orange halation backscatter."
  },
  {
    "key": "halation.amount",
    "ofxId": "gsf_hal_amount",
    "section": "halation",
    "type": "float",
    "label": "Halation Amount",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.35,
    "description": "Intensity of red-orange backing reflection."
  },
  {
    "key": "halation.threshold",
    "ofxId": "gsf_hal_thresh",
    "section": "halation",
    "type": "float",
    "label": "Halation Threshold",
    "unit": "",
    "min": 0.35,
    "max": 0.98,
    "step": 0.01,
    "default": 0.78,
    "description": "Highlight luminance threshold triggering halation."
  },
  {
    "key": "halation.radius",
    "ofxId": "gsf_hal_radius",
    "section": "halation",
    "type": "float",
    "label": "Halation Radius",
    "unit": "",
    "min": 0.1,
    "max": 1,
    "step": 0.01,
    "default": 0.45,
    "description": "Normalized spatial diffusion radius."
  },
  {
    "key": "halation.hue",
    "ofxId": "gsf_hal_hue",
    "section": "halation",
    "type": "float",
    "label": "Halation Hue",
    "unit": "",
    "min": -0.5,
    "max": 0.5,
    "step": 0.01,
    "default": 0,
    "description": "Red-to-amber tint trim for halation backscatter."
  },
  {
    "key": "bloom.enabled",
    "ofxId": "gsf_blm_enable",
    "section": "bloom",
    "type": "bool",
    "label": "Enable Bloom",
    "default": false,
    "description": "Enables optical highlight bloom."
  },
  {
    "key": "bloom.amount",
    "ofxId": "gsf_blm_amount",
    "section": "bloom",
    "type": "float",
    "label": "Bloom Amount",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.25,
    "description": "Intensity of soft highlight glow."
  },
  {
    "key": "bloom.threshold",
    "ofxId": "gsf_blm_thresh",
    "section": "bloom",
    "type": "float",
    "label": "Bloom Threshold",
    "unit": "",
    "min": 0.4,
    "max": 0.98,
    "step": 0.01,
    "default": 0.72,
    "description": "Highlight knee where optical bloom activates."
  },
  {
    "key": "bloom.radius",
    "ofxId": "gsf_blm_radius",
    "section": "bloom",
    "type": "float",
    "label": "Bloom Radius",
    "unit": "",
    "min": 0.1,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Diffusion spread radius."
  },
  {
    "key": "bloom.warmth",
    "ofxId": "gsf_blm_warmth",
    "section": "bloom",
    "type": "float",
    "label": "Bloom Warmth",
    "unit": "",
    "min": -0.5,
    "max": 0.5,
    "step": 0.01,
    "default": 0.1,
    "description": "Warm/cool color tint of diffused highlight veil."
  },
  {
    "key": "optics.vignetteEnabled",
    "ofxId": "gsf_opt_vig_en",
    "section": "optics",
    "type": "bool",
    "label": "Enable Lens Vignette",
    "default": false,
    "description": "Cosine-fourth optical lens falloff."
  },
  {
    "key": "optics.vignetteAmount",
    "ofxId": "gsf_opt_vig_amt",
    "section": "optics",
    "type": "float",
    "label": "Vignette Amount",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.28,
    "description": "Corner illumination attenuation."
  },
  {
    "key": "optics.vignetteMidpoint",
    "ofxId": "gsf_opt_vig_mid",
    "section": "optics",
    "type": "float",
    "label": "Vignette Midpoint",
    "unit": "",
    "min": 0.2,
    "max": 0.9,
    "step": 0.01,
    "default": 0.55,
    "description": "Normalized radial midpoint of lens falloff."
  },
  {
    "key": "optics.chromaticAberration",
    "ofxId": "gsf_opt_ca",
    "section": "optics",
    "type": "float",
    "label": "Chromatic Aberration",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Radial red/blue lateral chromatic dispersion."
  },
  {
    "key": "optics.gateWeave",
    "ofxId": "gsf_opt_weave",
    "section": "optics",
    "type": "float",
    "label": "Gate Weave",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Sub-pixel mechanical film gate oscillation."
  },
  {
    "key": "optics.softFocus",
    "ofxId": "gsf_opt_soft",
    "section": "optics",
    "type": "float",
    "label": "Optical Diffusion",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0,
    "description": "Pro-Mist style highlight halation/micro-contrast diffusion."
  },
  {
    "key": "masks.overlayMode",
    "ofxId": "gsf_msk_overlay",
    "section": "masks",
    "type": "enum",
    "label": "Semantic Mask Overlay",
    "default": "off",
    "enumValues": [
      "off",
      "all",
      "skin",
      "vegetation",
      "earth",
      "shadows"
    ],
    "description": "Live GPU OKLCh semantic region QC visualization."
  },
  {
    "key": "masks.skinProtection",
    "ofxId": "gsf_msk_skin",
    "section": "masks",
    "type": "float",
    "label": "Skin Protection",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.72,
    "description": "OKLCh skin hue & chroma preservation factor."
  },
  {
    "key": "masks.foliageProtection",
    "ofxId": "gsf_msk_veg",
    "section": "masks",
    "type": "float",
    "label": "Foliage Richness",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Vegetation chromatic separation guard."
  },
  {
    "key": "masks.earthRichness",
    "ofxId": "gsf_msk_earth",
    "section": "masks",
    "type": "float",
    "label": "Earth Richness",
    "unit": "",
    "min": 0,
    "max": 1,
    "step": 0.01,
    "default": 0.5,
    "description": "Soil and earth anti-magenta preservation."
  }
] as const;

export interface GradeSplitFilmParams {
  input: {
    inputSpace: 'rec709' | 'slog3' | 'bmdfilm5' | 'logc3' | 'logc4' | 'clog3' | 'vlog' | 'dlog_m' | 'dlog' | 'redlog3g10' | 'applelog' | 'davinci_intermediate' | 'generic_log' | 'custom_cst_lut';
    workingSpace: 'dwg' | 'rec709';
    exposureEv: number;
    tempShift: number;
    tintShift: number;
  };
  film: {
    enabled: boolean;
    profileId: string;
    engineMode: 'physical_hd' | 'legacy_rec709';
    pushPullEv: number;
    density: number;
    dirCouplerStrength: number;
    developerEnabled: boolean;
    developerContrast: number;
    developerGamma: number;
    colorSeparation: number;
    colorBoost: number;
    compressionEnabled: boolean;
    compressionRollOff: number;
    compressionShoulder: number;
    compressionWhitePoint: number;
    compressionShadowProtect: number;
    expandEnabled: boolean;
    expandBlackPoint: number;
    expandWhitePoint: number;
    expandShadowRecovery: number;
    expandHighlightRecovery: number;
    cmyEnabled: boolean;
    cmyCyan: number;
    cmyMagenta: number;
    cmyYellow: number;
    cmyDensityComp: boolean;
  };
  print: {
    enabled: boolean;
    profileId: string;
    exposureEv: number;
    printerLightR: number;
    printerLightG: number;
    printerLightB: number;
    contrast: number;
    density: number;
    saturation: number;
    lutMix: number;
  };
  grain: {
    enabled: boolean;
    format: '8mm' | '16mm' | '35mm' | '65mm';
    iso: number;
    amount: number;
    size: number;
    roughness: number;
    chroma: number;
    seed: number;
  };
  halation: {
    enabled: boolean;
    amount: number;
    threshold: number;
    radius: number;
    hue: number;
  };
  bloom: {
    enabled: boolean;
    amount: number;
    threshold: number;
    radius: number;
    warmth: number;
  };
  optics: {
    vignetteEnabled: boolean;
    vignetteAmount: number;
    vignetteMidpoint: number;
    chromaticAberration: number;
    gateWeave: number;
    softFocus: number;
  };
  masks: {
    overlayMode: 'off' | 'all' | 'skin' | 'vegetation' | 'earth' | 'shadows';
    skinProtection: number;
    foliageProtection: number;
    earthRichness: number;
  };
}

export const DEFAULT_FILM_PARAMS: GradeSplitFilmParams = {
  input: {
    inputSpace: "rec709",
    workingSpace: "dwg",
    exposureEv: 0,
    tempShift: 0,
    tintShift: 0,
  },
  film: {
    enabled: false,
    profileId: "gs-daylight-250d",
    engineMode: "physical_hd",
    pushPullEv: 0,
    density: 0.5,
    dirCouplerStrength: 1,
    developerEnabled: false,
    developerContrast: 0,
    developerGamma: 0,
    colorSeparation: 0,
    colorBoost: 0,
    compressionEnabled: false,
    compressionRollOff: 0.45,
    compressionShoulder: 0.72,
    compressionWhitePoint: 0.98,
    compressionShadowProtect: 0.5,
    expandEnabled: false,
    expandBlackPoint: 0,
    expandWhitePoint: 1,
    expandShadowRecovery: 0,
    expandHighlightRecovery: 0,
    cmyEnabled: false,
    cmyCyan: 0,
    cmyMagenta: 0,
    cmyYellow: 0,
    cmyDensityComp: true,
  },
  print: {
    enabled: false,
    profileId: "gs-print-cinema-d65",
    exposureEv: 0,
    printerLightR: 0,
    printerLightG: 0,
    printerLightB: 0,
    contrast: 0,
    density: 0.5,
    saturation: 0,
    lutMix: 1,
  },
  grain: {
    enabled: false,
    format: "35mm",
    iso: 250,
    amount: 0.25,
    size: 1,
    roughness: 0.5,
    chroma: 0.3,
    seed: 1337,
  },
  halation: {
    enabled: false,
    amount: 0.35,
    threshold: 0.78,
    radius: 0.45,
    hue: 0,
  },
  bloom: {
    enabled: false,
    amount: 0.25,
    threshold: 0.72,
    radius: 0.5,
    warmth: 0.1,
  },
  optics: {
    vignetteEnabled: false,
    vignetteAmount: 0.28,
    vignetteMidpoint: 0.55,
    chromaticAberration: 0,
    gateWeave: 0,
    softFocus: 0,
  },
  masks: {
    overlayMode: "off",
    skinProtection: 0.72,
    foliageProtection: 0.5,
    earthRichness: 0.5,
  },
};

export interface FilmParamsValidationResult {
  valid: boolean;
  errors: string[];
}

export function clampFilmParams(input: Partial<GradeSplitFilmParams>): GradeSplitFilmParams {
  const out: any = {
    input: { ...DEFAULT_FILM_PARAMS.input, ...(input.input ?? {}) },
    film: { ...DEFAULT_FILM_PARAMS.film, ...(input.film ?? {}) },
    print: { ...DEFAULT_FILM_PARAMS.print, ...(input.print ?? {}) },
    grain: { ...DEFAULT_FILM_PARAMS.grain, ...(input.grain ?? {}) },
    halation: { ...DEFAULT_FILM_PARAMS.halation, ...(input.halation ?? {}) },
    bloom: { ...DEFAULT_FILM_PARAMS.bloom, ...(input.bloom ?? {}) },
    optics: { ...DEFAULT_FILM_PARAMS.optics, ...(input.optics ?? {}) },
    masks: { ...DEFAULT_FILM_PARAMS.masks, ...(input.masks ?? {}) },
  };
  for (const spec of FILM_PARAM_SPECS) {
    const [sec, field] = spec.key.split('.');
    const val = out[sec][field];
    if (spec.type === 'float' || spec.type === 'int') {
      let n = typeof val === "number" && Number.isFinite(val) ? val : (spec.default as number);
      if (spec.min !== undefined) n = Math.max(spec.min, n);
      if (spec.max !== undefined) n = Math.min(spec.max, n);
      if (spec.type === 'int') n = Math.round(n);
      out[sec][field] = n;
    } else if (spec.type === 'bool') {
      out[sec][field] = Boolean(val);
    } else if (spec.type === 'enum' && spec.enumValues) {
      out[sec][field] = spec.enumValues.includes(String(val)) ? String(val) : spec.default;
    } else if (spec.type === 'string') {
      out[sec][field] = typeof val === "string" && val.length > 0 ? val : spec.default;
    }
  }
  return out as GradeSplitFilmParams;
}

export function validateFilmParams(params: GradeSplitFilmParams): FilmParamsValidationResult {
  const errors: string[] = [];
  for (const spec of FILM_PARAM_SPECS) {
    const [sec, field] = spec.key.split('.');
    const sectionObj = (params as any)?.[sec];
    if (!sectionObj || !(field in sectionObj)) {
      errors.push(`Missing parameter ${spec.key}`);
      continue;
    }
    const val = sectionObj[field];
    if (spec.type === 'float' || spec.type === 'int') {
      if (typeof val !== "number" || !Number.isFinite(val)) {
        errors.push(`${spec.key} must be a finite number`);
      } else {
        if (spec.min !== undefined && val < spec.min - 1e-6) errors.push(`${spec.key} (${val}) < min (${spec.min})`);
        if (spec.max !== undefined && val > spec.max + 1e-6) errors.push(`${spec.key} (${val}) > max (${spec.max})`);
      }
    } else if (spec.type === 'bool') {
      if (typeof val !== "boolean") errors.push(`${spec.key} must be boolean`);
    } else if (spec.type === 'enum' && spec.enumValues) {
      if (!spec.enumValues.includes(String(val))) errors.push(`${spec.key} invalid enum "${val}"`);
    } else if (spec.type === 'string') {
      if (typeof val !== "string" || val.length === 0) errors.push(`${spec.key} must be non-empty string`);
    }
  }
  return { valid: errors.length === 0, errors };
}
