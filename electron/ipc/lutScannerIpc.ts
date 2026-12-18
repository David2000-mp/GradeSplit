/**
 * INTENZA Color — Modular Electron IPC Handler: .cube LUT library scanner & safe reader
 *
 * Handles `lut:scanLibrary` (DaVinci Resolve + Premiere/Lumetri + extra dirs) and `lut:readText`.
 */
import { app, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

export const CUBE_FILE_RE = /\.cube$/i;
export const MAX_LUT_BYTES = 32 * 1024 * 1024;

export interface LutScannerIpcDeps {
  isSafeLocalPath: (p: unknown) => p is string;
  detectDaVinciLutDir: () => string | null;
  getPremierePaths: () => { sysCreative?: string; sysTechnical?: string; usrCreative?: string; usrTechnical?: string };
}

export function registerLutScannerIpc({ isSafeLocalPath, detectDaVinciLutDir, getPremierePaths }: LutScannerIpcDeps): void {
  type LutCategory = 'film' | 'creative' | 'conversion' | 'camera' | 'igualar';
  type LutSpaceTag = 'Rec.709' | 'Log' | 'Log → Rec.709' | 'Universal';

  function classifyLocalLut(relPath: string, fileName: string): {
    pack: string;
    category: LutCategory;
    spaceTag: LutSpaceTag;
  } {
    const norm = relPath.replace(/\\/g, '/');
    const parts = norm.split('/').filter(Boolean);
    const lowerFull = norm.toLowerCase();
    const lowerName = fileName.toLowerCase();

    // Clean pack name
    let pack = parts.length > 1 ? parts[0] : 'Raíz LUTs';
    if (parts.length >= 2 && /^film emulation pack$/i.test(parts[0])) {
      pack = parts[1];
    } else if (parts.length >= 2 && /^luts \(log & rec709\)$/i.test(parts[0])) {
      pack = parts[1];
    } else if (parts.length >= 2 && /^conversions luts/i.test(parts[0])) {
      pack = 'Conversiones Log → Rec.709';
    }

    let category: LutCategory = 'creative';
    if (
      /^igualar\//i.test(norm) ||
      parts[0]?.toLowerCase() === 'igualar' ||
      /^automatch\//i.test(norm) ||
      parts[0]?.toLowerCase() === 'automatch' ||
      /^intenza_timeline\//i.test(norm)
    ) {
      category = 'igualar';
      pack = parts[0]?.toLowerCase() === 'automatch' ? 'AUTOMATCH (Exportados)' : 'IGUALAR (Tus LUTs)';
    } else if (
      /(conversion|to overlay rec|to rec\.?709|to rec\.?2020|to 2020|to video|to extended|to hlg|to pq|to st2084|to srgb|to linear|to p3|film to |log to |linear to |log-c to|c-log to|s-log\d? to|v-log to|d-log to|redlog|vfx io|hdr st|st2084|\bhlg\b|hdr hybrid|\baces\b|davinci.?wide|davinci.?int|blackmagic.*(broadcast|gen ?[456]|pocket|ursa|cinema|4k|6k))/i.test(
        lowerFull
      )
    ) {
      category = 'conversion';
    } else if (
      /^(blackmagic|sony|red|dji|panasonic|leica|olympus|samsung|arri|canon|astrodesign|dci|monitoring|vfx io|hdr|aces)/i.test(
        parts[0] || ''
      )
    ) {
      category = 'camera';
    } else if (
      /(kodak|fuji|film|16mm|super16|analogica|filmy|cinematic|2383|eterna|classic film)/i.test(lowerFull)
    ) {
      category = 'film';
    }

    let spaceTag: LutSpaceTag = 'Universal';
    if (
      /(to rec\.?709|to rec\.?2020|to overlay rec|to hlg|to pq|to st2084|log.*to.*rec|film to |to video|to extended|log-c to|s-log\d? to|c-log to|v-log to|d-log to|bmdfilm.*to|blackmagic.*(broadcast|gen ?[456]|film to))/i.test(
        lowerFull
      )
    ) {
      spaceTag = 'Log → Rec.709';
    } else if (/(rec\.?709|r709|rec709)/i.test(lowerName) && !/log/i.test(lowerName)) {
      spaceTag = 'Rec.709';
    } else if (
      /(slog\d?|s-log\d?|clog\d?|c-log\d?|vlog|v-log|dlog|d-log|logc\d?|log-c|redlog|bmdfilm|dwg|davinci.?wide|davinci.?int|\bhlg\b|\bst2084\b|\blog\b)/i.test(
        lowerName
      )
    ) {
      spaceTag = 'Log';
    } else if (/(rec\.?709|r709)/i.test(lowerFull) && !/log/i.test(lowerFull)) {
      spaceTag = 'Rec.709';
    }

    return { pack, category, spaceTag };
  }

  ipcMain.handle('lut:scanLibrary', async (_event, extraDirs?: string[]) => {
    const davinciRoot = detectDaVinciLutDir();
    const roots: Array<{ dir: string; isDaVinciRoot: boolean }> = [];
    if (davinciRoot && fs.existsSync(davinciRoot)) {
      roots.push({ dir: davinciRoot, isDaVinciRoot: true });
    }
    const appDataLut = path.join(app.getPath('appData'), 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'LUT');
    if (appDataLut && appDataLut !== davinciRoot && fs.existsSync(appDataLut)) {
      roots.push({ dir: appDataLut, isDaVinciRoot: true });
    }
    // Stage G: Also discover Adobe Premiere Pro / Lumetri Common LUTs (System & User)
    const prPaths = getPremierePaths();
    for (const adobeDir of [prPaths.sysCreative, prPaths.sysTechnical, prPaths.usrCreative, prPaths.usrTechnical]) {
      if (adobeDir && fs.existsSync(adobeDir) && !roots.some((r) => r.dir.toLowerCase() === adobeDir.toLowerCase())) {
        roots.push({ dir: adobeDir, isDaVinciRoot: false });
      }
    }
    if (Array.isArray(extraDirs)) {
      for (const d of extraDirs) {
        if (d && fs.existsSync(d) && !roots.some((r) => r.dir.toLowerCase() === d.toLowerCase())) {
          roots.push({ dir: d, isDaVinciRoot: false });
        }
      }
    }

    let totalFiles = 0;
    const dedup = new Map<string, {
      id: string;
      name: string;
      fileName: string;
      filePath: string;
      relPath: string;
      pack: string;
      category: LutCategory;
      spaceTag: LutSpaceTag;
      size: number;
      depth: number;
    }>();

    const walk = (rootDir: string, currentDir: string, isDaVinciRoot: boolean, depth: number) => {
      if (depth > 6) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          walk(rootDir, fullPath, isDaVinciRoot, depth + 1);
        } else if (entry.isFile() && /\.cube$/i.test(entry.name)) {
          totalFiles++;
          try {
            const stat = fs.statSync(fullPath);
            if (stat.size < 128 || stat.size > 40 * 1024 * 1024) continue;
            const relPath = isDaVinciRoot
              ? path.relative(rootDir, fullPath).replace(/\\/g, '/')
              : `${path.basename(rootDir)}/${path.relative(rootDir, fullPath).replace(/\\/g, '/')}`;
            const { pack, category, spaceTag } = classifyLocalLut(relPath, entry.name);
            const cleanName = entry.name.replace(/\.cube$/i, '').replace(/[_]+/g, ' ').trim();
            const dedupKey = `${entry.name.toLowerCase()}::${stat.size}`;
            const existing = dedup.get(dedupKey);
            // Prefer shallower path (cleaner pack location in DaVinci root)
            if (!existing || depth < existing.depth) {
              dedup.set(dedupKey, {
                id: relPath,
                name: cleanName,
                fileName: entry.name,
                filePath: fullPath,
                relPath,
                pack,
                category,
                spaceTag,
                size: stat.size,
                depth,
              });
            }
          } catch {
            // skip unreadable file
          }
        }
      }
    };

    for (const r of roots) {
      walk(r.dir, r.dir, r.isDaVinciRoot, 0);
    }

    const items = Array.from(dedup.values())
      .map(({ depth: _d, ...item }) => item)
      .sort((a, b) => a.pack.localeCompare(b.pack) || a.name.localeCompare(b.name));

    const packMap = new Map<string, { name: string; category: LutCategory; count: number }>();
    for (const it of items) {
      const cur = packMap.get(it.pack);
      if (cur) cur.count++;
      else packMap.set(it.pack, { name: it.pack, category: it.category, count: 1 });
    }

    const catOrder: Record<LutCategory, number> = {
      film: 0,
      creative: 1,
      igualar: 2,
      conversion: 3,
      camera: 4,
    };
    const packs = Array.from(packMap.values()).sort(
      (a, b) => catOrder[a.category] - catOrder[b.category] || b.count - a.count
    );

    return {
      rootDir: davinciRoot,
      totalFiles,
      uniqueCount: items.length,
      packs,
      items,
    };
  });

  ipcMain.handle('lut:readText', async (_event, filePath: string) => {
    if (!isSafeLocalPath(filePath) || !CUBE_FILE_RE.test(filePath) || !fs.existsSync(filePath)) return null;
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size > MAX_LUT_BYTES) return null;
      const content = fs.readFileSync(filePath, 'utf-8');
      return { filePath, name: path.basename(filePath), content };
    } catch {
      return null;
    }
  });
}
