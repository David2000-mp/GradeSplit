/**
 * INTENZA Color — Persistent .cube Mathematical Compatibility Cache
 *
 * Persists deep `validateLutForSlot(..., 'rec709_look')` audit verdicts keyed by
 * `filePath|size` in `localStorage` (bounded to 2,000 entries, parsed via `safeJsonParse`),
 * so LUTs whose 3D transfer curve was mathematically proven incompatible (e.g. hidden Log->709
 * curves with creative filenames) remain filtered out instantly across sessions without
 * re-reading `.cube` files from disk.
 */
import { safeJsonParse } from './safeJson';
import type { LutCompatibilityResult } from './lutInspector';

export const LUT_COMPAT_CACHE_KEY = 'intenza_lut_compat_cache_v1';
const MAX_CACHE_ENTRIES = 2000;

export interface CachedLutCompatEntry {
  compatible: boolean;
  detectedInputSpace: string;
  hasStrongGreenYellowCast: boolean;
  midtoneSlope: number;
  reason: string;
  auditedAt: number;
}

export type LutCompatCacheMap = Record<string, CachedLutCompatEntry>;

export function makeLutCompatCacheKey(filePath: string, size?: number): string {
  return `${filePath.replace(/\\/g, '/').toLowerCase()}|${size ?? 0}`;
}

export function loadLutCompatCache(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null
): LutCompatCacheMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(LUT_COMPAT_CACHE_KEY);
    if (!raw) return {};
    const parsed = safeJsonParse<LutCompatCacheMap>(raw, 2 * 1024 * 1024);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function recordLutCompatResult(
  filePath: string,
  size: number | undefined,
  result: LutCompatibilityResult,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null
): LutCompatCacheMap {
  const map = loadLutCompatCache(storage);
  const key = makeLutCompatCacheKey(filePath, size);
  map[key] = {
    compatible: result.compatible,
    detectedInputSpace: result.report.detectedInputSpace,
    hasStrongGreenYellowCast: result.report.hasStrongGreenYellowCast,
    midtoneSlope: result.report.midtoneSlope,
    reason: result.reason,
    auditedAt: Date.now(),
  };

  // Enforce bounded LRU-style eviction by auditedAt if cache exceeds limit
  const keys = Object.keys(map);
  if (keys.length > MAX_CACHE_ENTRIES) {
    keys
      .sort((a, b) => (map[a]?.auditedAt ?? 0) - (map[b]?.auditedAt ?? 0))
      .slice(0, keys.length - MAX_CACHE_ENTRIES)
      .forEach((k) => {
        delete map[k];
      });
  }

  if (storage) {
    try {
      storage.setItem(LUT_COMPAT_CACHE_KEY, JSON.stringify(map));
    } catch {
      // ignore quota errors
    }
  }
  return map;
}

export function extractIncompatibleLutIdsFromCache(
  items: Array<{ id: string; filePath: string; size?: number }>,
  cache: LutCompatCacheMap
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const it of items) {
    const entry = cache[makeLutCompatCacheKey(it.filePath, it.size)];
    if (entry && entry.compatible === false) {
      out[it.id] = true;
    }
  }
  return out;
}
