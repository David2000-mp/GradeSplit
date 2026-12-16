/**
 * INTENZA Color — Photographic Look Layer Engine (Stage D)
 *
 * Reuses INTENZA's existing engines with zero duplication:
 *  - 14 original Apache-2.0 `.gsfilm.json` profiles (`filmProfileRegistry.ts` + `filmResponseEngine.ts`)
 *  - Existing `.cube` 3D LUT parser (`lutGenerator.ts`) & Log/DWG LUT inspector (`lutInspector.ts`)
 *  - Tetrahedral 3D LUT interpolation (`colorSpaceEngine.ts`) for 16-bit CPU export
 *  - Native WebGL2 `TEXTURE_3D` upload for 60 FPS GPU preview
 *
 * Placed strictly AFTER tone/exposure/WB/contrast/curves/OKLCh and BEFORE Texture/Clarity/Sharpen,
 * with a non-destructive 0..100% Intensity blend.
 */
import type { CompiledLut3D } from './lutGenerator';
import { parseCubeLutText } from './lutGenerator';
import { inspectLut3D, type LutInspectionReport } from './lutInspector';
import {
  listGsFilmProfiles,
  listGsPrintProfiles,
  resolveGsFilmProfile,
  resolveGsPrintProfile,
} from './filmProfileRegistry';
import {
  evaluateNegativeDisplay709,
  evaluatePrintDisplay709,
} from './filmResponseEngine';

export type PhotoLookKind = 'none' | 'film' | 'cube';

export interface PhotoLookState {
  kind: PhotoLookKind;
  /** Canonical `.gsfilm.json` negative/slide/B&W profile ID */
  filmProfileId?: string;
  /** Optional `.gsfilm.json` Film Print profile ID (or 'none') */
  printProfileId?: string;
  /** Display title of loaded `.cube` LUT */
  cubeName?: string;
  /** Local filesystem path (for automatic sidecar `.intenza.json` recovery) */
  cubePath?: string;
  /** Look blend strength 0..100 */
  intensity: number;
}

export const DEFAULT_PHOTO_LOOK: PhotoLookState = {
  kind: 'none',
  intensity: 75,
};

export function isPhotoLookIdentity(look?: PhotoLookState | null): boolean {
  if (!look || look.kind === 'none') return true;
  if (look.intensity <= 0.2) return true;
  if (look.kind === 'film' && !look.filmProfileId && (!look.printProfileId || look.printProfileId === 'none')) {
    return true;
  }
  if (look.kind === 'cube' && !look.cubeName && !look.cubePath) {
    return true;
  }
  return false;
}

export function clonePhotoLook(look?: Partial<PhotoLookState> | null): PhotoLookState {
  if (!look) return { ...DEFAULT_PHOTO_LOOK };
  return {
    kind: look.kind === 'film' || look.kind === 'cube' ? look.kind : 'none',
    filmProfileId: look.filmProfileId,
    printProfileId: look.printProfileId,
    cubeName: look.cubeName,
    cubePath: look.cubePath,
    intensity:
      typeof look.intensity === 'number' && Number.isFinite(look.intensity)
        ? Math.max(0, Math.min(100, look.intensity))
        : DEFAULT_PHOTO_LOOK.intensity,
  };
}

export function isPhotoLookEqual(a?: PhotoLookState | null, b?: PhotoLookState | null): boolean {
  const ca = clonePhotoLook(a);
  const cb = clonePhotoLook(b);
  return (
    ca.kind === cb.kind &&
    (ca.filmProfileId ?? '') === (cb.filmProfileId ?? '') &&
    (ca.printProfileId ?? '') === (cb.printProfileId ?? '') &&
    (ca.cubeName ?? '') === (cb.cubeName ?? '') &&
    (ca.cubePath ?? '') === (cb.cubePath ?? '') &&
    Math.abs(ca.intensity - cb.intensity) < 0.05
  );
}

// Cache compiled 33^3 Film Engine / Film Print 3D LUTs so switching & exporting is instantaneous (~0ms hit)
const filmLookLutCache = new Map<string, CompiledLut3D>();

/**
 * Compiles any combination of GradeSplitFilm `.gsfilm.json` negative/slide/B&W profile
 * and optional Film Print profile into a display-referred 33^3 `CompiledLut3D`.
 * Runs in ~10–15 ms once per profile pair and caches for both GPU 3D texture & CPU tetrahedral export.
 */
export function compileFilmProfileLookLut3D(
  filmProfileId?: string,
  printProfileId?: string,
  size = 33
): CompiledLut3D {
  const fId = filmProfileId && filmProfileId !== 'none' ? filmProfileId : '';
  const pId = printProfileId && printProfileId !== 'none' ? printProfileId : '';
  const key = `${fId}|${pId}|${size}`;
  const cached = filmLookLutCache.get(key);
  if (cached) return cached;

  const filmProfile = fId ? resolveGsFilmProfile(fId) : null;
  const printProfile = pId ? resolveGsPrintProfile(pId) : null;

  const data = new Float32Array(size * size * size * 3);
  const inv = 1 / (size - 1);
  let idx = 0;

  // Standard .cube / CompiledLut3D ordering: B outer, G middle, R inner
  for (let bi = 0; bi < size; bi++) {
    const b0 = bi * inv;
    for (let gi = 0; gi < size; gi++) {
      const g0 = gi * inv;
      for (let ri = 0; ri < size; ri++) {
        const r0 = ri * inv;
        let r = r0;
        let g = g0;
        let b = b0;

        if (filmProfile) {
          [r, g, b] = evaluateNegativeDisplay709(r, g, b, filmProfile, {
            pushPullEv: 0,
            density: 0.5,
            dirCouplerStrength: 1.0,
          });
        }
        if (printProfile) {
          [r, g, b] = evaluatePrintDisplay709(r, g, b, printProfile, {
            exposureEv: 0,
            printerLightR: 0,
            printerLightG: 0,
            printerLightB: 0,
            contrast: 0,
            density: 0.5,
            saturation: 0,
            mix: 1.0,
          });
        }

        data[idx++] = r < 0 ? 0 : r > 1 ? 1 : r;
        data[idx++] = g < 0 ? 0 : g > 1 ? 1 : g;
        data[idx++] = b < 0 ? 0 : b > 1 ? 1 : b;
      }
    }
  }

  const lut: CompiledLut3D = { size, data };
  if (filmLookLutCache.size >= 24) {
    const first = filmLookLutCache.keys().next().value;
    if (first) filmLookLutCache.delete(first);
  }
  filmLookLutCache.set(key, lut);
  return lut;
}

export interface PhotoCubeLutAudit {
  title: string;
  lut: CompiledLut3D;
  report: LutInspectionReport;
  isLogOrDwgWarning: boolean;
  warningMessage: string | null;
}

/**
 * Parses a `.cube` LUT file and audits it via `inspectLut3D` to warn photographers
 * if the LUT is intended for Log/DWG video (S-Log3, D-Log, LogC, etc.) rather than display sRGB/Rec.709.
 */
export function parseAndAuditPhotoCubeLut(
  cubeText: string,
  meta?: { name?: string; relPath?: string }
): PhotoCubeLutAudit {
  const parsed = parseCubeLutText(cubeText, meta?.name ?? 'LUT .cube');
  const report = inspectLut3D(parsed.lut, {
    name: meta?.name ?? parsed.title,
    relPath: meta?.relPath,
  });

  const isLogOrDwg =
    report.looksLikeLogToRec709 ||
    report.detectedInputSpace === 'log' ||
    report.detectedInputSpace === 'dwg_intermediate';

  let warningMessage: string | null = null;
  if (report.hasInvalidNumbers) {
    warningMessage = 'Esta LUT contiene valores numéricos inválidos (NaN/Inf).';
  } else if (isLogOrDwg) {
    warningMessage =
      'Aviso: esta LUT parece diseñada para video Log/DWG (ej. S-Log3, D-Log, LogC) y no para fotografía sRGB/Rec.709. Puede generar sombras aplastadas o exceso de contraste; reduce la intensidad o usa una LUT creativa Rec.709.';
  } else if (report.hasStrongGreenYellowCast) {
    warningMessage =
      'Aviso: esta LUT introduce un tinte verde-amarillo pronunciado en tonos neutros.';
  }

  return {
    title: parsed.title || meta?.name || 'LUT .cube',
    lut: parsed.lut,
    report,
    isLogOrDwgWarning: isLogOrDwg,
    warningMessage,
  };
}

/**
 * Resolves the active `CompiledLut3D` + normalized blend intensity [0..1] for any `PhotoLookState`.
 * Returns null if Look is disabled or intensity is 0.
 */
export function resolvePhotoLookLut(
  look?: PhotoLookState | null,
  externalCubeLut?: CompiledLut3D | null
): { lut: CompiledLut3D; intensity: number; key: string } | null {
  if (!look || isPhotoLookIdentity(look)) return null;
  const intensity = Math.max(0, Math.min(1, look.intensity / 100));
  if (intensity <= 0.002) return null;

  if (look.kind === 'film') {
    const fId = look.filmProfileId && look.filmProfileId !== 'none' ? look.filmProfileId : '';
    const pId = look.printProfileId && look.printProfileId !== 'none' ? look.printProfileId : '';
    if (!fId && !pId) return null;
    const lut = compileFilmProfileLookLut3D(fId, pId, 33);
    return { lut, intensity, key: `film:${fId}|${pId}` };
  }

  if (look.kind === 'cube' && externalCubeLut && externalCubeLut.size >= 2) {
    return {
      lut: externalCubeLut,
      intensity,
      key: `cube:${look.cubePath || look.cubeName || 'custom'}:${externalCubeLut.size}`,
    };
  }

  return null;
}

export function getPhotoFilmCatalog() {
  return {
    films: listGsFilmProfiles(),
    prints: listGsPrintProfiles(),
  };
}
