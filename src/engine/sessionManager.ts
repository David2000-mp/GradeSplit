/**
 * INTENZA Color — Session & Project Manager (`.intenza` + `.gradesplit` backward compat)
 *
 * Handles:
 *  - Versioned `.intenza` session serialization (schema `intenza-session-v4`)
 *  - Seamless backward-compatible parsing of legacy `.gradesplit` (v1–v3) files via safeJsonParse
 *  - Periodic autosave snapshot validation & crash-recovery detection
 */
import type { ComparisonConfig, ProjectFileData } from '../types';
import type { LutMatchSettings } from './lutGenerator';
import { safeJsonParse } from './safeJson';

export const INTENZA_SESSION_SCHEMA = 'intenza-session-v4';
export const INTENZA_SESSION_VERSION = 4;
export const MAX_SESSION_BYTES = 16 * 1024 * 1024;

export interface IntenzaSessionData extends ProjectFileData {
  schema?: string;
  lutSettings?: Partial<LutMatchSettings>;
  excludedClipPaths?: string[];
  workspaceView?: 'viewer' | 'batch' | 'powergrade' | 'photo';
  convertWideGamutRef?: boolean;
  autosaveReason?: 'periodic' | 'manual';
}

export function buildIntenzaSessionData(params: {
  config: ComparisonConfig;
  davinciLutDir: string | null;
  refPath?: string;
  finalPath?: string;
  batchRefPaths: string[];
  batchClipPaths: string[];
  excludedClipPaths?: string[];
  lutSettings?: LutMatchSettings;
  workspaceView?: 'viewer' | 'batch' | 'powergrade' | 'photo';
  convertWideGamutRef?: boolean;
  watermarkDataUrl?: string;
  watermarkName?: string;
  photoDevelopByKey?: Record<string, unknown>;
  autosaveReason?: 'periodic' | 'manual';
}): IntenzaSessionData {
  return {
    schema: INTENZA_SESSION_SCHEMA,
    version: INTENZA_SESSION_VERSION,
    savedAt: new Date().toISOString(),
    config: params.config,
    davinciLutDir: params.davinciLutDir,
    refPath: params.refPath,
    finalPath: params.finalPath,
    batchRefPaths: params.batchRefPaths,
    batchClipPaths: params.batchClipPaths,
    excludedClipPaths: params.excludedClipPaths && params.excludedClipPaths.length > 0 ? params.excludedClipPaths : undefined,
    lutSettings: params.lutSettings,
    workspaceView: params.workspaceView,
    convertWideGamutRef: params.convertWideGamutRef || undefined,
    watermarkDataUrl: params.watermarkDataUrl,
    watermarkName: params.watermarkName,
    photoDevelopByKey:
      params.photoDevelopByKey && Object.keys(params.photoDevelopByKey).length > 0
        ? params.photoDevelopByKey
        : undefined,
    autosaveReason: params.autosaveReason,
  };
}

export function serializeIntenzaSession(data: IntenzaSessionData): string {
  const normalized: IntenzaSessionData = {
    ...data,
    schema: INTENZA_SESSION_SCHEMA,
    version: INTENZA_SESSION_VERSION,
    savedAt: data.savedAt || new Date().toISOString(),
  };
  return JSON.stringify(normalized, null, 2);
}

/**
 * Parses either a modern `.intenza` (v4) or legacy `.gradesplit` (v1–v3) project JSON safely,
 * stripping prototype-pollution keys and validating structural invariants.
 */
export function parseIntenzaSession(json: string): IntenzaSessionData {
  const raw = safeJsonParse<Partial<IntenzaSessionData>>(json, MAX_SESSION_BYTES);
  if (!raw || typeof raw !== 'object') {
    throw new Error('Archivo de sesión inválido o corrupto.');
  }
  const version = typeof raw.version === 'number' && Number.isFinite(raw.version) ? raw.version : 1;
  if (version < 1 || version > 99) {
    throw new Error(`Versión de sesión no soportada (${version}).`);
  }
  const batchRefPaths = Array.isArray(raw.batchRefPaths)
    ? raw.batchRefPaths.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  const batchClipPaths = Array.isArray(raw.batchClipPaths)
    ? raw.batchClipPaths.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
  const excludedClipPaths = Array.isArray(raw.excludedClipPaths)
    ? raw.excludedClipPaths.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];

  return {
    schema: typeof raw.schema === 'string' ? raw.schema : 'gradesplit-legacy',
    version,
    savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
    config: (raw.config && typeof raw.config === 'object' ? raw.config : {}) as ComparisonConfig,
    davinciLutDir: typeof raw.davinciLutDir === 'string' ? raw.davinciLutDir : null,
    refPath: typeof raw.refPath === 'string' ? raw.refPath : undefined,
    finalPath: typeof raw.finalPath === 'string' ? raw.finalPath : undefined,
    batchRefPaths,
    batchClipPaths,
    excludedClipPaths,
    lutSettings: raw.lutSettings && typeof raw.lutSettings === 'object' ? raw.lutSettings : undefined,
    workspaceView:
      raw.workspaceView === 'viewer' ||
      raw.workspaceView === 'batch' ||
      raw.workspaceView === 'powergrade' ||
      raw.workspaceView === 'photo'
        ? raw.workspaceView
        : undefined,
    convertWideGamutRef: Boolean(raw.convertWideGamutRef),
    watermarkDataUrl: typeof raw.watermarkDataUrl === 'string' ? raw.watermarkDataUrl : undefined,
    watermarkName: typeof raw.watermarkName === 'string' ? raw.watermarkName : undefined,
    photoDevelopByKey:
      raw.photoDevelopByKey && typeof raw.photoDevelopByKey === 'object'
        ? raw.photoDevelopByKey
        : undefined,
    autosaveReason: raw.autosaveReason === 'periodic' || raw.autosaveReason === 'manual' ? raw.autosaveReason : undefined,
  };
}

/**
 * Returns true only if the autosaved session contains meaningful user work worth offering to recover.
 */
export function hasRecoverableSessionContent(data: IntenzaSessionData | null | undefined): boolean {
  if (!data) return false;
  if (data.refPath || data.finalPath) return true;
  if (data.batchRefPaths.length > 0 || data.batchClipPaths.length > 0) return true;
  if (data.photoDevelopByKey && Object.keys(data.photoDevelopByKey).length > 0) return true;
  if (data.config && (data.config.metaProject?.trim() || data.config.metaScene?.trim())) return true;
  return false;
}
