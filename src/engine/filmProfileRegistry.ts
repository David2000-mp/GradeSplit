/**
 * GradeSplitFilm — Original .gsfilm.json Profile Registry & Validator (Apache-2.0)
 *
 * Loads built-in original sensitometric film & print profiles from profiles/*.gsfilm.json,
 * validates schema + physical constraints (H&D dMin < dMax, gamma > 0, DIR row-sum = 1.0),
 * supports runtime loading of custom community .gsfilm.json files,
 * and resolves legacy v2.7 profile IDs seamlessly for 100% backward compatibility.
 */

import type {
  GsFilmProfileV2,
  GsPrintProfileV2,
  HDChannelCurve,
} from './filmResponseEngine';

import gsDaylight50d from '../../profiles/negative/gs-daylight-50d.gsfilm.json';
import gsDaylight250d from '../../profiles/negative/gs-daylight-250d.gsfilm.json';
import gsTungsten500t from '../../profiles/negative/gs-tungsten-500t.gsfilm.json';
import gsAurelia200 from '../../profiles/negative/gs-aurelia-200.gsfilm.json';
import gsLumenSoft250 from '../../profiles/negative/gs-lumen-soft-250.gsfilm.json';
import gsNocturne800t from '../../profiles/negative/gs-nocturne-800t.gsfilm.json';
import gsChromaSlide100 from '../../profiles/slide/gs-chromaslide-100.gsfilm.json';
import gsVelvetSlide50 from '../../profiles/slide/gs-velvet-slide-50.gsfilm.json';
import gsArgentum400 from '../../profiles/bw/gs-argentum-400.gsfilm.json';
import gsOrtho80 from '../../profiles/bw/gs-ortho-80.gsfilm.json';

import gsPrintCinemaD65 from '../../profiles/print/gs-print-cinema-d65.gsfilm.json';
import gsPrintWarmD55 from '../../profiles/print/gs-print-warm-d55.gsfilm.json';
import gsPrintModernCool from '../../profiles/print/gs-print-modern-cool.gsfilm.json';
import gsPrintMatteEditorial from '../../profiles/print/gs-print-matte-editorial.gsfilm.json';

export interface ProfileValidationResult {
  valid: boolean;
  errors: string[];
  kind?: 'film' | 'print';
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function validateHDCurve(label: string, curve: unknown, errors: string[]): void {
  if (!curve || typeof curve !== 'object') {
    errors.push(`hdCurves.${label} must be an object`);
    return;
  }
  const c = curve as Partial<HDChannelCurve>;
  if (!isFiniteNum(c.dMin) || c.dMin < 0.01 || c.dMin > 0.6) {
    errors.push(`hdCurves.${label}.dMin out of bounds [0.01, 0.6]`);
  }
  if (!isFiniteNum(c.dMax) || c.dMax < 1.0 || c.dMax > 4.0) {
    errors.push(`hdCurves.${label}.dMax out of bounds [1.0, 4.0]`);
  }
  if (isFiniteNum(c.dMin) && isFiniteNum(c.dMax) && c.dMax - c.dMin < 0.4) {
    errors.push(`hdCurves.${label} must satisfy dMax - dMin >= 0.4`);
  }
  if (!isFiniteNum(c.gamma) || c.gamma < 0.3 || c.gamma > 3.5) {
    errors.push(`hdCurves.${label}.gamma out of bounds [0.3, 3.5]`);
  }
  if (!isFiniteNum(c.logEOffset) || c.logEOffset < -0.5 || c.logEOffset > 0.5) {
    errors.push(`hdCurves.${label}.logEOffset out of bounds [-0.5, 0.5]`);
  }
  if (!isFiniteNum(c.toeSoftness) || c.toeSoftness < 0.02 || c.toeSoftness > 0.95) {
    errors.push(`hdCurves.${label}.toeSoftness out of bounds [0.02, 0.95]`);
  }
  if (!isFiniteNum(c.shoulderSoftness) || c.shoulderSoftness < 0.02 || c.shoulderSoftness > 0.95) {
    errors.push(`hdCurves.${label}.shoulderSoftness out of bounds [0.02, 0.95]`);
  }
}

function validateDirMatrix(mat: unknown, errors: string[]): void {
  if (!Array.isArray(mat) || mat.length !== 9) {
    errors.push('dirMatrix must be a 9-element numeric array');
    return;
  }
  for (let i = 0; i < 9; i++) {
    if (!isFiniteNum(mat[i]) || mat[i] < -0.5 || mat[i] > 1.6) {
      errors.push(`dirMatrix[${i}] out of bounds [-0.5, 1.6]`);
    }
  }
  for (let row = 0; row < 3; row++) {
    const sum = Number(mat[row * 3]) + Number(mat[row * 3 + 1]) + Number(mat[row * 3 + 2]);
    if (Math.abs(sum - 1.0) > 0.015) {
      errors.push(
        `dirMatrix row ${row} sum (${sum.toFixed(4)}) must equal 1.0 (±0.015) to guarantee neutral gray invariance`
      );
    }
  }
}

/**
 * Validates any parsed JSON object against the GradeSplitFilm v2 (.gsfilm.json) specification.
 */
export function validateGsFilmProfileJson(raw: unknown): ProfileValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['Profile root must be a JSON object'] };
  }
  const obj = raw as Record<string, unknown>;

  if (obj.schemaVersion !== '2.0.0') {
    errors.push(`Unsupported schemaVersion "${String(obj.schemaVersion)}" (expected "2.0.0")`);
  }
  if (typeof obj.id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(obj.id)) {
    errors.push(`Invalid profile id "${String(obj.id)}"`);
  }
  if (typeof obj.name !== 'string' || obj.name.trim().length < 3) {
    errors.push('Profile name must be at least 3 characters');
  }
  if (typeof obj.shortName !== 'string' || obj.shortName.trim().length < 2) {
    errors.push('Profile shortName must be at least 2 characters');
  }
  if (obj.license !== 'Apache-2.0') {
    errors.push(`Profile license must be "Apache-2.0" (got "${String(obj.license)}")`);
  }

  const category = obj.category;
  const isFilm =
    category === 'negative-color' || category === 'negative-bw' || category === 'slide';
  const isPrint = category === 'print';
  if (!isFilm && !isPrint) {
    errors.push(`Invalid category "${String(category)}"`);
  }

  const curves = obj.hdCurves as Record<string, unknown> | undefined;
  if (!curves || typeof curves !== 'object') {
    errors.push('Missing hdCurves object');
  } else {
    validateHDCurve('r', curves.r, errors);
    validateHDCurve('g', curves.g, errors);
    validateHDCurve('b', curves.b, errors);
  }

  validateDirMatrix(obj.dirMatrix, errors);

  if (!isFiniteNum(obj.subtractiveDensity) || obj.subtractiveDensity < 0 || obj.subtractiveDensity > 0.6) {
    errors.push('subtractiveDensity out of bounds [0, 0.6]');
  }
  if (!isFiniteNum(obj.saturation) || obj.saturation < 0 || obj.saturation > 1.5) {
    errors.push('saturation out of bounds [0, 1.5]');
  }

  if (isFilm) {
    if (!isFiniteNum(obj.iso) || obj.iso < 12 || obj.iso > 6400) {
      errors.push('Film profile iso out of bounds [12, 6400]');
    }
    if (category === 'negative-bw') {
      const ss = obj.spectralSensitivity;
      if (!Array.isArray(ss) || ss.length !== 3 || !ss.every(isFiniteNum)) {
        errors.push('B&W profile requires 3-element spectralSensitivity array');
      } else {
        const sSum = ss[0] + ss[1] + ss[2];
        if (Math.abs(sSum - 1.0) > 0.02) {
          errors.push(`spectralSensitivity must sum to 1.0 (got ${sSum.toFixed(4)})`);
        }
      }
    }
  }

  if (isPrint) {
    if (!isFiniteNum(obj.blackFloor) || obj.blackFloor < 0 || obj.blackFloor > 0.12) {
      errors.push('Print blackFloor out of bounds [0, 0.12]');
    }
    if (!isFiniteNum(obj.whiteClip) || obj.whiteClip < 0.85 || obj.whiteClip > 1.0) {
      errors.push('Print whiteClip out of bounds [0.85, 1.0]');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    kind: isPrint ? 'print' : isFilm ? 'film' : undefined,
  };
}

export const BUILTIN_GSFILM_PROFILES: readonly GsFilmProfileV2[] = [
  gsDaylight50d as unknown as GsFilmProfileV2,
  gsDaylight250d as unknown as GsFilmProfileV2,
  gsTungsten500t as unknown as GsFilmProfileV2,
  gsAurelia200 as unknown as GsFilmProfileV2,
  gsLumenSoft250 as unknown as GsFilmProfileV2,
  gsNocturne800t as unknown as GsFilmProfileV2,
  gsChromaSlide100 as unknown as GsFilmProfileV2,
  gsVelvetSlide50 as unknown as GsFilmProfileV2,
  gsArgentum400 as unknown as GsFilmProfileV2,
  gsOrtho80 as unknown as GsFilmProfileV2,
];

export const BUILTIN_GSPRINT_PROFILES: readonly GsPrintProfileV2[] = [
  gsPrintCinemaD65 as unknown as GsPrintProfileV2,
  gsPrintWarmD55 as unknown as GsPrintProfileV2,
  gsPrintModernCool as unknown as GsPrintProfileV2,
  gsPrintMatteEditorial as unknown as GsPrintProfileV2,
];

const customFilmProfiles = new Map<string, GsFilmProfileV2>();
const customPrintProfiles = new Map<string, GsPrintProfileV2>();

/** Returns all built-in + user-loaded .gsfilm.json negative/slide/B&W profiles */
export function listGsFilmProfiles(): GsFilmProfileV2[] {
  return [...BUILTIN_GSFILM_PROFILES, ...customFilmProfiles.values()];
}

/** Returns all built-in + user-loaded .gsfilm.json print profiles */
export function listGsPrintProfiles(): GsPrintProfileV2[] {
  return [...BUILTIN_GSPRINT_PROFILES, ...customPrintProfiles.values()];
}

/**
 * Resolves a film profile by canonical v2 ID OR legacy v2.7 alias (e.g. 'neutral-250d' -> 'gs-daylight-250d').
 */
export function resolveGsFilmProfile(id: string): GsFilmProfileV2 {
  const custom = customFilmProfiles.get(id);
  if (custom) return custom;
  const exact = BUILTIN_GSFILM_PROFILES.find((p) => p.id === id);
  if (exact) return exact;
  const aliased = BUILTIN_GSFILM_PROFILES.find((p) => p.legacyAlias === id);
  if (aliased) return aliased;
  return BUILTIN_GSFILM_PROFILES[1]; // gs-daylight-250d fallback
}

/**
 * Resolves a print profile by canonical v2 ID OR legacy v2.7 alias (e.g. 'cine-print-d65' -> 'gs-print-cinema-d65').
 * Returns null if the ID is a Resolve built-in LUT profile (e.g. 'resolve-2383-d65').
 */
export function resolveGsPrintProfile(id: string): GsPrintProfileV2 | null {
  if (id.startsWith('resolve-')) return null;
  const custom = customPrintProfiles.get(id);
  if (custom) return custom;
  const exact = BUILTIN_GSPRINT_PROFILES.find((p) => p.id === id);
  if (exact) return exact;
  const aliased = BUILTIN_GSPRINT_PROFILES.find((p) => p.legacyAlias === id);
  if (aliased) return aliased;
  return BUILTIN_GSPRINT_PROFILES[0]; // gs-print-cinema-d65 fallback
}

/**
 * Parses, validates, and registers a community .gsfilm.json string at runtime.
 */
export function registerGsFilmProfileFromJson(jsonText: string): {
  ok: boolean;
  errors: string[];
  profile?: GsFilmProfileV2 | GsPrintProfileV2;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    return {
      ok: false,
      errors: [`JSON parse error: ${e instanceof Error ? e.message : String(e)}`],
    };
  }
  const check = validateGsFilmProfileJson(parsed);
  if (!check.valid) {
    return { ok: false, errors: check.errors };
  }
  if (check.kind === 'print') {
    const prof = parsed as GsPrintProfileV2;
    customPrintProfiles.set(prof.id, prof);
    return { ok: true, errors: [], profile: prof };
  }
  const prof = parsed as GsFilmProfileV2;
  customFilmProfiles.set(prof.id, prof);
  return { ok: true, errors: [], profile: prof };
}

/** Clears runtime custom profiles (useful for unit tests) */
export function clearCustomGsFilmProfiles(): void {
  customFilmProfiles.clear();
  customPrintProfiles.clear();
}
