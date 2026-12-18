/**
 * INTENZA Color — Legacy localStorage Migration Engine (`gradesplit_*` → `intenza_*`)
 *
 * Ensures zero loss of user presets, favorite LUTs, saved PowerGrades, DaVinci LUT directory,
 * and Resolve/Premiere follow preferences when upgrading from GradeSplit (com.gradesplit.app)
 * to INTENZA Color (com.intenza.color).
 *
 * Strategy:
 *  - Idempotent one-time copy from legacy keys to canonical `intenza_*` keys if canonical is absent
 *  - Never deletes legacy keys so rollback/downgrade remains safe
 *  - Helper read/write functions transparently prefer canonical keys with legacy fallback
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STORAGE_MIGRATION_FLAG = 'intenza_storage_migrated_v1';

export const LEGACY_TO_INTENZA_STORAGE_MAP: ReadonlyArray<{
  legacy: string;
  canonical: string;
}> = [
  { legacy: 'gradesplit_presets_v1', canonical: 'intenza_presets_v1' },
  { legacy: 'gradesplit_davinci_lut_dir_v1', canonical: 'intenza_davinci_lut_dir_v1' },
  { legacy: 'gradesplit_fav_luts_v1', canonical: 'intenza_fav_luts_v1' },
  { legacy: 'gradesplit_saved_pgs_v1', canonical: 'intenza_saved_pgs_v1' },
  { legacy: 'gs.followResolve', canonical: 'intenza.followResolve' },
  { legacy: 'gs.followPremiere', canonical: 'intenza.followPremiere' },
];

export interface StorageMigrationSummary {
  alreadyMigrated: boolean;
  migratedKeys: string[];
  skippedKeys: string[];
}

export function migrateLocalStorageKeys(storage: StorageLike | null | undefined): StorageMigrationSummary {
  if (!storage) {
    return { alreadyMigrated: false, migratedKeys: [], skippedKeys: [] };
  }
  try {
    if (storage.getItem(STORAGE_MIGRATION_FLAG) === '1') {
      return { alreadyMigrated: true, migratedKeys: [], skippedKeys: [] };
    }
    const migratedKeys: string[] = [];
    const skippedKeys: string[] = [];

    for (const pair of LEGACY_TO_INTENZA_STORAGE_MAP) {
      const existingCanonical = storage.getItem(pair.canonical);
      const legacyVal = storage.getItem(pair.legacy);
      if (existingCanonical === null && legacyVal !== null) {
        storage.setItem(pair.canonical, legacyVal);
        migratedKeys.push(`${pair.legacy} -> ${pair.canonical}`);
      } else {
        skippedKeys.push(pair.canonical);
      }
    }

    storage.setItem(STORAGE_MIGRATION_FLAG, '1');
    return { alreadyMigrated: false, migratedKeys, skippedKeys };
  } catch {
    return { alreadyMigrated: false, migratedKeys: [], skippedKeys: [] };
  }
}

export function readMigratedStorageItem(
  canonicalKey: string,
  legacyKey: string,
  storage: StorageLike | null = typeof localStorage !== 'undefined' ? localStorage : null
): string | null {
  if (!storage) return null;
  try {
    const val = storage.getItem(canonicalKey);
    if (val !== null) return val;
    const legacy = storage.getItem(legacyKey);
    if (legacy !== null) {
      try {
        storage.setItem(canonicalKey, legacy);
      } catch {
        // non-fatal
      }
      return legacy;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeMigratedStorageItem(
  canonicalKey: string,
  legacyKey: string,
  value: string,
  storage: StorageLike | null = typeof localStorage !== 'undefined' ? localStorage : null
): void {
  if (!storage) return;
  try {
    storage.setItem(canonicalKey, value);
    // Keep legacy key mirrored for safe rollback across v4.2 <-> v4.3
    storage.setItem(legacyKey, value);
  } catch {
    // non-fatal
  }
}
