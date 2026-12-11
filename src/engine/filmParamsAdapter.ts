/**
 * GradeSplitFilm — SSOT Parameter Adapter (Apache-2.0)
 *
 * Bridges the canonical SSOT GradeSplitFilmParams contract (generated from specs/film_params.schema.json)
 * to and from the live PowerGrade Studio state (PhotochemicalLabState, FilmTextureSettings, Input/Masks).
 */

import {
  clampFilmParams,
  DEFAULT_FILM_PARAMS,
  GradeSplitFilmParams,
} from './generated/filmParams.generated';
import {
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from './photochemicalEngine';
import {
  DEFAULT_FILM_TEXTURE,
  type FilmGrainFormat,
  type FilmTextureSettings,
  type SemanticMaskOverlayMode,
} from './webglLutRenderer';
import type { InputColorSpaceId, WorkingColorSpaceId } from './colorSpaceEngine';

export interface StudioAdapterState {
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  exposureEv: number;
  tempShift: number;
  tintShift: number;
  lab: PhotochemicalLabState;
  filmTexture: FilmTextureSettings;
  maskOverlay: SemanticMaskOverlayMode;
  skinProtection: number;
  foliageProtection: number;
  earthRichness: number;
}

/**
 * Serializes current PowerGrade Studio state into the canonical SSOT GradeSplitFilmParams object.
 * Suitable for preset export (.gsfilm-preset.json) and Stage 3 OpenFX parameter bridge.
 */
export function studioStateToFilmParams(state: StudioAdapterState): GradeSplitFilmParams {
  const lab = state.lab;
  const ft = state.filmTexture;
  return clampFilmParams({
    input: {
      inputSpace: state.inputSpace,
      workingSpace: state.workingSpace,
      exposureEv: state.exposureEv,
      tempShift: state.tempShift,
      tintShift: state.tintShift,
    },
    film: {
      enabled: lab.negative.enabled,
      profileId: lab.negative.profileId,
      engineMode: lab.negative.engineMode ?? 'physical_hd',
      pushPullEv: lab.negative.pushPullEv,
      density: lab.negative.density,
      dirCouplerStrength: lab.negative.dirCouplerStrength ?? 1.0,
      developerEnabled: lab.developer.enabled,
      developerContrast: lab.developer.contrast,
      developerGamma: lab.developer.gamma,
      colorSeparation: lab.developer.colorSeparation,
      colorBoost: lab.developer.colorBoost,
      compressionEnabled: lab.compression.enabled,
      compressionRollOff: lab.compression.rollOff,
      compressionShoulder: lab.compression.shoulder,
      compressionWhitePoint: lab.compression.whitePoint,
      compressionShadowProtect: lab.compression.shadowProtect,
      expandEnabled: lab.expand.enabled,
      expandBlackPoint: lab.expand.blackPoint,
      expandWhitePoint: lab.expand.whitePoint,
      expandShadowRecovery: lab.expand.shadowRecovery,
      expandHighlightRecovery: lab.expand.highlightRecovery,
      cmyEnabled: lab.cmyHead.enabled,
      cmyCyan: lab.cmyHead.cyan,
      cmyMagenta: lab.cmyHead.magenta,
      cmyYellow: lab.cmyHead.yellow,
      cmyDensityComp: lab.cmyHead.densityComp,
    },
    print: {
      enabled: lab.print.enabled,
      profileId: lab.print.profileId,
      exposureEv: lab.print.exposure,
      printerLightR: lab.print.printerLightR ?? 0,
      printerLightG: lab.print.printerLightG ?? 0,
      printerLightB: lab.print.printerLightB ?? 0,
      contrast: lab.print.contrast,
      density: lab.print.density,
      saturation: lab.print.saturation,
      lutMix: lab.print.lutMix ?? 1,
    },
    grain: {
      enabled: ft.grainEnabled,
      format: ft.grainStock,
      iso: ft.grainIso ?? DEFAULT_FILM_PARAMS.grain.iso,
      amount: ft.grain,
      size: ft.grainSize,
      roughness: ft.grainRoughness ?? DEFAULT_FILM_PARAMS.grain.roughness,
      chroma: ft.grainChroma,
      seed: ft.grainSeed ?? DEFAULT_FILM_PARAMS.grain.seed,
    },
    halation: {
      enabled: ft.halationEnabled,
      amount: ft.halation,
      threshold: ft.halationThreshold,
      radius: Math.min(1, ft.halationRadius / 2),
      hue: ft.halationHue,
    },
    bloom: {
      enabled: ft.bloomEnabled,
      amount: ft.bloom,
      threshold: ft.bloomThreshold,
      radius: Math.min(1, ft.bloomRadius / 2),
      warmth: ft.bloomWarmth,
    },
    optics: {
      vignetteEnabled: ft.vignetteEnabled,
      vignetteAmount: Math.min(1, Math.max(0, -ft.vignetteExposure / 1.5)),
      vignetteMidpoint: Math.min(0.9, Math.max(0.2, ft.vignetteRadius / 1.15)),
      chromaticAberration: ft.chromaticAberration ?? 0,
      gateWeave: ft.damageEnabled ? ft.damageGateWeave : 0,
      softFocus: ft.softFocus ?? 0,
    },
    masks: {
      overlayMode: state.maskOverlay,
      skinProtection: state.skinProtection,
      foliageProtection: state.foliageProtection,
      earthRichness: state.earthRichness,
    },
  });
}

/**
 * Hydrates PhotochemicalLabState from a canonical SSOT GradeSplitFilmParams object.
 */
export function filmParamsToPhotochemicalLab(params: GradeSplitFilmParams): PhotochemicalLabState {
  const c = clampFilmParams(params);
  return {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    negative: {
      enabled: c.film.enabled,
      profileId: c.film.profileId,
      engineMode: c.film.engineMode,
      pushPullEv: c.film.pushPullEv,
      density: c.film.density,
      dirCouplerStrength: c.film.dirCouplerStrength,
    },
    developer: {
      enabled: c.film.developerEnabled,
      contrast: c.film.developerContrast,
      gamma: c.film.developerGamma,
      colorSeparation: c.film.colorSeparation,
      colorBoost: c.film.colorBoost,
    },
    compression: {
      enabled: c.film.compressionEnabled,
      rollOff: c.film.compressionRollOff,
      shoulder: c.film.compressionShoulder,
      whitePoint: c.film.compressionWhitePoint,
      shadowProtect: c.film.compressionShadowProtect,
    },
    expand: {
      enabled: c.film.expandEnabled,
      blackPoint: c.film.expandBlackPoint,
      whitePoint: c.film.expandWhitePoint,
      shadowRecovery: c.film.expandShadowRecovery,
      highlightRecovery: c.film.expandHighlightRecovery,
    },
    print: {
      enabled: c.print.enabled,
      profileId: c.print.profileId,
      engineMode: c.film.engineMode,
      exposure: c.print.exposureEv,
      printerLightR: c.print.printerLightR,
      printerLightG: c.print.printerLightG,
      printerLightB: c.print.printerLightB,
      lutMix: c.print.lutMix,
      contrast: c.print.contrast,
      density: c.print.density,
      saturation: c.print.saturation,
    },
    cmyHead: {
      enabled: c.film.cmyEnabled,
      cyan: c.film.cmyCyan,
      magenta: c.film.cmyMagenta,
      yellow: c.film.cmyYellow,
      densityComp: c.film.cmyDensityComp,
    },
  };
}

/**
 * Hydrates FilmTextureSettings from canonical SSOT GradeSplitFilmParams.
 */
export function filmParamsToTextureSettings(params: GradeSplitFilmParams): FilmTextureSettings {
  const c = clampFilmParams(params);
  return {
    ...DEFAULT_FILM_TEXTURE,
    grainEnabled: c.grain.enabled,
    grain: c.grain.amount,
    grainStock: c.grain.format as FilmGrainFormat,
    grainSize: c.grain.size,
    grainIso: c.grain.iso,
    grainRoughness: c.grain.roughness,
    grainSeed: c.grain.seed,
    grainChroma: c.grain.chroma,
    halationEnabled: c.halation.enabled,
    halation: c.halation.amount,
    halationThreshold: c.halation.threshold,
    halationRadius: Math.max(0.3, c.halation.radius * 2),
    halationHue: c.halation.hue,
    bloomEnabled: c.bloom.enabled,
    bloom: c.bloom.amount,
    bloomThreshold: c.bloom.threshold,
    bloomRadius: Math.max(0.3, c.bloom.radius * 2),
    bloomWarmth: c.bloom.warmth,
    vignetteEnabled: c.optics.vignetteEnabled,
    vignetteExposure: -(c.optics.vignetteAmount * 1.5),
    vignetteRadius: Math.max(0.35, Math.min(1.15, c.optics.vignetteMidpoint * 1.15)),
    chromaticAberration: c.optics.chromaticAberration,
    softFocus: c.optics.softFocus,
    damageEnabled: c.optics.gateWeave > 0.001,
    damageGateWeave: c.optics.gateWeave,
  };
}
