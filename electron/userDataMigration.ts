/**
 * INTENZA Color — Safe Electron userData Migration (`com.gradesplit.app` → `com.intenza.color`)
 *
 * Prepares a zero-data-loss upgrade path when transitioning Electron `productName` / `appId`
 * from `GradeSplit` (`%APPDATA%\GradeSplit`) to `INTENZA Color` (`%APPDATA%\INTENZA Color`).
 *
 * Safety guarantees:
 *  - Strictly non-destructive: NEVER deletes or mutates the legacy `GradeSplit` directory
 *  - Never overwrites existing files already created in the new `userData` directory
 *  - Idempotent: records `.intenza_migration_v1.json` sentinel so it runs once
 *  - Migrates DaVinci bridge templates (.drx) & history, autosave snapshots, and Chromium Local Storage
 */
import * as fs from 'fs';
import * as path from 'path';

export const USER_DATA_MIGRATION_MARKER = '.intenza_migration_v1.json';

export const DEFAULT_MIGRATABLE_ENTRIES = [
  'davinci_bridge',
  'autosave',
  'Local Storage',
  'Preferences',
  'license.intenza',
  'onboarding_prefs.json',
] as const;

export interface UserDataMigrationResult {
  ok: boolean;
  migratedFromLegacy: boolean;
  alreadyMigrated: boolean;
  legacyDir: string | null;
  currentDir: string;
  copiedItems: string[];
  error?: string;
}

function copyEntryNonDestructive(src: string, dest: string, relBase: string, copied: string[]): void {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    const entries = fs.readdirSync(src);
    for (const entry of entries) {
      // Never copy Chromium lockfiles or transient cache sockets
      if (entry === 'LOCK' || entry.endsWith('.tmp') || entry.endsWith('.lock')) continue;
      copyEntryNonDestructive(
        path.join(src, entry),
        path.join(dest, entry),
        relBase ? `${relBase}/${entry}` : entry,
        copied
      );
    }
  } else if (stat.isFile()) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      copied.push(relBase);
    }
  }
}

export function migrateLegacyUserData(params: {
  currentUserDataDir: string;
  appDataDir: string;
  legacyFolderNames?: string[];
}): UserDataMigrationResult {
  const currentDir = path.resolve(params.currentUserDataDir);
  const appDataDir = path.resolve(params.appDataDir);
  const markerPath = path.join(currentDir, USER_DATA_MIGRATION_MARKER);
  const legacyNames = params.legacyFolderNames ?? ['GradeSplit', 'gradesplit'];

  try {
    if (!fs.existsSync(currentDir)) {
      fs.mkdirSync(currentDir, { recursive: true });
    }

    if (fs.existsSync(markerPath)) {
      try {
        const prev = JSON.parse(fs.readFileSync(markerPath, 'utf-8')) as {
          legacyDir?: string | null;
          copiedItems?: string[];
        };
        return {
          ok: true,
          migratedFromLegacy: Boolean(prev.legacyDir && (prev.copiedItems?.length ?? 0) > 0),
          alreadyMigrated: true,
          legacyDir: prev.legacyDir ?? null,
          currentDir,
          copiedItems: Array.isArray(prev.copiedItems) ? prev.copiedItems : [],
        };
      } catch {
        // Fall through if marker was corrupted
      }
    }

    let legacyDir: string | null = null;
    for (const name of legacyNames) {
      const candidate = path.resolve(appDataDir, name);
      if (candidate.toLowerCase() === currentDir.toLowerCase()) continue;
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        legacyDir = candidate;
        break;
      }
    }

    const copiedItems: string[] = [];
    if (legacyDir) {
      for (const entry of DEFAULT_MIGRATABLE_ENTRIES) {
        const src = path.join(legacyDir, entry);
        const dest = path.join(currentDir, entry);
        if (fs.existsSync(src)) {
          copyEntryNonDestructive(src, dest, entry, copiedItems);
        }
      }
    }

    const markerPayload = {
      schema: 'intenza-userdata-migration-v1',
      migratedAt: new Date().toISOString(),
      legacyDir,
      currentDir,
      copiedItems,
    };
    fs.writeFileSync(markerPath, JSON.stringify(markerPayload, null, 2), 'utf-8');

    return {
      ok: true,
      migratedFromLegacy: Boolean(legacyDir && copiedItems.length > 0),
      alreadyMigrated: false,
      legacyDir,
      currentDir,
      copiedItems,
    };
  } catch (err) {
    return {
      ok: false,
      migratedFromLegacy: false,
      alreadyMigrated: false,
      legacyDir: null,
      currentDir,
      copiedItems: [],
      error: err instanceof Error ? err.message : 'Error durante la migración de userData.',
    };
  }
}
