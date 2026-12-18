/**
 * INTENZA Color — Modular Electron IPC Handler: Adobe Premiere Pro bridge
 *
 * Loopback CEP bridge (127.0.0.1:47891), CEP extension installer, Lumetri LUT/plugin installer,
 * `.prproj` clip reader and live status polling.
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as zlib from 'zlib';
import { getPlatformPremiereConfig } from '../platformPaths';

const APP_ROOT_DIR = path.resolve(__dirname, '..', '..');
const VIDEO_MEDIA_RE = /\.(mp4|mov|mxf|mkv|webm|m4v|avi|mts)$/i;

export interface PremiereCepIpcDeps {
  isSafeLocalPath: (p: unknown) => p is string;
  stripDangerousJsonKeys: <T>(value: T, depth?: number) => T;
  getMainWindow: () => BrowserWindow | null;
}
let deps: PremiereCepIpcDeps;
const { isSafeLocalPath, stripDangerousJsonKeys } = {
  isSafeLocalPath: (p: unknown): p is string => deps.isSafeLocalPath(p),
  stripDangerousJsonKeys: <T,>(v: T, d?: number): T => deps.stripDangerousJsonKeys(v, d),
};

// ---------------------------------------------------------------------------
// Stage G: Adobe Premiere Pro Bridge (Nivel 1 Lumetri LUT/.prfpset + Nivel 2 .aex MediaCore)
// ---------------------------------------------------------------------------
export function getPremierePaths() {
  const cfg = getPlatformPremiereConfig(process.platform);
  const sysCreative = cfg.commonCreativeLutDir;
  const sysTechnical = cfg.commonTechnicalLutDir;
  const usrCreative = cfg.userCreativeLutDir;
  const usrTechnical = cfg.userTechnicalLutDir;
  const usrInput = usrTechnical ? path.join(path.dirname(usrTechnical), 'Input') : '';
  const mediaCoreDir = cfg.mediaCorePluginDir;
  const nativeExt = process.platform === 'darwin' ? '.plugin' : '.aex';
  const nativeAexCandidates = mediaCoreDir
    ? [
        path.join(mediaCoreDir, `IntenzaColor${nativeExt}`),
        path.join(mediaCoreDir, `GradeSplitFilm${nativeExt}`),
      ]
    : [];
  const nativeAexPath = nativeAexCandidates.find((p) => p && fs.existsSync(p)) ?? nativeAexCandidates[0] ?? '';
  const installerCandidates =
    process.platform === 'win32'
      ? [
          path.join(process.resourcesPath || '', 'premiere_installer', 'INTENZA-Color-Premiere-1.1.0-Setup.exe'),
          path.join(APP_ROOT_DIR, 'premiere', 'build', 'INTENZA-Color-Premiere-1.1.0-Setup.exe'),
        ]
      : [];
  const bundledInstaller = installerCandidates.find((p) => p && fs.existsSync(p)) ?? null;
  const cepInstallDir = cfg.cepExtensionsDir
    ? path.join(cfg.cepExtensionsDir, 'com.intenza.color.bridge')
    : '';
  const cepSourceCandidates = [
    path.join(process.resourcesPath || '', 'premiere-cep', 'com.intenza.color.bridge'),
    path.join(APP_ROOT_DIR, 'premiere-cep', 'com.intenza.color.bridge'),
  ];
  const cepSourceDir = cepSourceCandidates.find((p) => p && fs.existsSync(p)) ?? null;
  return {
    supportedOnOs: cfg.supportedOnOs,
    adobeRootDir: cfg.adobeRootDir,
    sysCreative,
    sysTechnical,
    usrCreative,
    usrTechnical,
    usrInput,
    mediaCoreDir,
    nativeAexPath,
    bundledInstaller,
    cepInstallDir,
    cepSourceDir,
  };
}

// Loopback-only HTTP bridge (127.0.0.1:47891) for real-time communication with the Premiere Pro CEP panel
const PREMIERE_BRIDGE_PORT = 47891;
let premiereBridgeServer: http.Server | null = null;
let premiereLiveState: {
  lastSeenMs: number;
  projectName: string | null;
  projectPath: string | null;
  sequenceName: string | null;
  clipName: string | null;
  clipFilePath: string | null;
  playheadSec: number;
} = {
  lastSeenMs: 0,
  projectName: null,
  projectPath: null,
  sequenceName: null,
  clipName: null,
  clipFilePath: null,
  playheadSec: 0,
};
let pendingPremiereCepCommand: {
  type: 'apply_lut';
  lutPath: string;
  slot: 'creative' | 'technical';
  intensity: number;
  name: string;
  lumetriSliders?: {
    exposure?: number;
    contrast?: number;
    highlights?: number;
    shadows?: number;
    temperature?: number;
    tint?: number;
    saturation?: number;
  };
} | null = null;

export function startPremiereCepBridgeServer() {
  if (premiereBridgeServer) return;
  const server = http.createServer((req, res) => {
    // Strictly loopback only; allow CEP panel fetch calls
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'INTENZA Color', version: app.getVersion() }));
      return;
    }
    if (req.url === '/premiere/state' && req.method === 'POST') {
      let body = '';
      let oversize = false;
      req.on('data', (chunk: Buffer) => {
        if (body.length + chunk.length > 64 * 1024) {
          oversize = true;
          return;
        }
        body += chunk.toString('utf-8');
      });
      req.on('end', () => {
        if (oversize) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end('{"ok":false}');
          return;
        }
        try {
          const data = stripDangerousJsonKeys(JSON.parse(body || '{}')) as Record<string, unknown>;
          const clipFp = typeof data.clipFilePath === 'string' && isSafeLocalPath(data.clipFilePath) ? data.clipFilePath : null;
          premiereLiveState = {
            lastSeenMs: Date.now(),
            projectName: typeof data.projectName === 'string' && data.projectName ? data.projectName : null,
            projectPath: typeof data.projectPath === 'string' && data.projectPath ? data.projectPath : null,
            sequenceName: typeof data.sequenceName === 'string' && data.sequenceName ? data.sequenceName : null,
            clipName: typeof data.clipName === 'string' && data.clipName ? data.clipName : null,
            clipFilePath: clipFp,
            playheadSec: typeof data.playheadSec === 'number' && Number.isFinite(data.playheadSec) ? Math.max(0, data.playheadSec) : 0,
          };
          if (data.forcePull && clipFp && deps.getMainWindow() && !deps.getMainWindow()!.isDestroyed()) {
            deps.getMainWindow()!.webContents.send('premiere:livePullClip', {
              filePath: clipFp,
              clipName: premiereLiveState.clipName || path.basename(clipFp),
              playheadSec: premiereLiveState.playheadSec,
            });
          }
          const cmd = pendingPremiereCepCommand;
          pendingPremiereCepCommand = null;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, command: cmd }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"ok":false}');
        }
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
  });
  server.on('error', () => {
    // Non-fatal if port already occupied
  });
  server.listen(PREMIERE_BRIDGE_PORT, '127.0.0.1');
  premiereBridgeServer = server;
}

let premierePollInFlight: Promise<{
  running: boolean;
  projectName: string | null;
  projectPath: string | null;
}> | null = null;

function getRunningPremiereInfoAsync(): Promise<{
  running: boolean;
  projectName: string | null;
  projectPath: string | null;
}> {
  if (process.platform === 'darwin') {
    if (premierePollInFlight) return premierePollInFlight;
    premierePollInFlight = new Promise((resolve) => {
      execFile('pgrep', ['-fi', 'Adobe Premiere Pro'], { timeout: 3000 }, (err, stdout) => {
        premierePollInFlight = null;
        const running = !err && Boolean(stdout && stdout.trim());
        resolve({ running, projectName: null, projectPath: null });
      });
    });
    return premierePollInFlight;
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ running: false, projectName: null, projectPath: null });
  }
  if (premierePollInFlight) return premierePollInFlight;

  premierePollInFlight = new Promise((resolve) => {
    const psScript =
      "$p = Get-Process | Where-Object { $_.ProcessName -like '*Premiere*' } | Select-Object -First 1 ProcessName,MainWindowTitle; if ($p) { $p | ConvertTo-Json -Compress }";
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { encoding: 'utf-8', timeout: 4500, windowsHide: true },
      (err, stdout) => {
        premierePollInFlight = null;
        if (err || !stdout || !stdout.trim()) {
          resolve({ running: false, projectName: null, projectPath: null });
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as { ProcessName?: string; MainWindowTitle?: string };
          const title = (parsed.MainWindowTitle || '').trim();
          let projectPath: string | null = null;
          let projectName: string | null = null;
          const dashIdx = title.indexOf(' - ');
          if (dashIdx >= 0) {
            const rawProj = title.slice(dashIdx + 3).replace(/\s*\*\s*$/, '').trim();
            if (rawProj) {
              projectPath = rawProj;
              projectName = path.basename(rawProj).replace(/\.prproj$/i, '') || rawProj;
            }
          }
          resolve({ running: true, projectName, projectPath });
        } catch {
          resolve({ running: true, projectName: null, projectPath: null });
        }
      }
    );
  });
  return premierePollInFlight;
}

export function stopPremiereCepBridgeServer(): void {
  if (premiereBridgeServer) {
    try { premiereBridgeServer.close(); } catch { /* ignore */ }
    premiereBridgeServer = null;
  }
}

export function registerPremiereCepIpc(d: PremiereCepIpcDeps): void {
  deps = d;
ipcMain.handle('premiere:getStatus', async () => {
  const p = getPremierePaths();
  if (!p.supportedOnOs) {
    return {
      premiereInstalled: false,
      premiereRunning: false,
      activeProjectName: null,
      activeProjectPath: null,
      creativeLutDir: null,
      technicalLutDir: null,
      userCreativeLutDir: '',
      userTechnicalLutDir: '',
      mediaCorePluginDir: '',
      mediaCoreExists: false,
      nativePluginInstalled: false,
      nativePluginPath: null,
      nativeInstallerAvailable: false,
      cepInstalled: false,
      cepConnected: false,
      liveSequenceName: null,
      liveClipName: null,
      liveClipFilePath: null,
      livePlayheadSec: null,
    };
  }
  const proc = await getRunningPremiereInfoAsync();
  const mediaCoreExists = Boolean(p.mediaCoreDir) && fs.existsSync(p.mediaCoreDir);
  const sysCreativeExists = Boolean(p.sysCreative) && fs.existsSync(p.sysCreative);
  const sysTechnicalExists = Boolean(p.sysTechnical) && fs.existsSync(p.sysTechnical);
  const usrCreativeExists = Boolean(p.usrCreative) && fs.existsSync(p.usrCreative);
  const usrTechnicalExists = Boolean(p.usrTechnical) && fs.existsSync(p.usrTechnical);
  const adobeBaseExists = Boolean(p.adobeRootDir) && fs.existsSync(p.adobeRootDir);
  const cepInstalled = Boolean(p.cepInstallDir) && fs.existsSync(path.join(p.cepInstallDir, 'CSXS', 'manifest.xml'));
  const cepConnected = Date.now() - premiereLiveState.lastSeenMs < 6000;
  return {
    premiereInstalled: proc.running || mediaCoreExists || sysCreativeExists || usrCreativeExists || adobeBaseExists,
    premiereRunning: proc.running || cepConnected,
    activeProjectName: (cepConnected && premiereLiveState.projectName) || proc.projectName,
    activeProjectPath: (cepConnected && premiereLiveState.projectPath) || proc.projectPath,
    creativeLutDir: usrCreativeExists ? p.usrCreative : sysCreativeExists ? p.sysCreative : null,
    technicalLutDir: usrTechnicalExists ? p.usrTechnical : sysTechnicalExists ? p.sysTechnical : null,
    userCreativeLutDir: p.usrCreative,
    userTechnicalLutDir: p.usrTechnical,
    mediaCorePluginDir: p.mediaCoreDir,
    mediaCoreExists,
    nativePluginInstalled: fs.existsSync(p.nativeAexPath),
    nativePluginPath: fs.existsSync(p.nativeAexPath) ? p.nativeAexPath : null,
    nativeInstallerAvailable: Boolean(p.bundledInstaller),
    cepInstalled,
    cepConnected,
    liveSequenceName: cepConnected ? premiereLiveState.sequenceName : null,
    liveClipName: cepConnected ? premiereLiveState.clipName : null,
    liveClipFilePath: cepConnected ? premiereLiveState.clipFilePath : null,
    livePlayheadSec: cepConnected ? premiereLiveState.playheadSec : null,
  };
});

ipcMain.handle(
  'premiere:installLutToLumetri',
  async (
    _event,
    options: {
      slot: 'creative' | 'technical';
      fileName: string;
      content: string;
      intensity?: number;
      lumetriSliders?: {
        exposure?: number;
        contrast?: number;
        highlights?: number;
        shadows?: number;
        temperature?: number;
        tint?: number;
        saturation?: number;
      };
    }
  ) => {
    const p = getPremierePaths();
    const rawBase = (options.fileName || 'INTENZA_Look.cube')
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
      .replace(/\.cube$/i, '');
    const prefixedBase = /^intenza_/i.test(rawBase) ? rawBase : `INTENZA_${rawBase}`;
    const safeFile = `${prefixedBase}.cube`;
    const usrBase = options.slot === 'technical' ? p.usrTechnical : p.usrCreative;
    const sysBase = options.slot === 'technical' ? p.sysTechnical : p.sysCreative;

    // Premiere Pro's Lumetri dropdown reads .cube files placed DIRECTLY in Creative/ or Technical/Input/
    // (not nested subfolders!). Prefer user %APPDATA%\Adobe\Common\LUTs\ (always writable, zero UAC).
    const writeTargets: string[] = [usrBase];
    if (options.slot === 'technical') {
      // Premiere Pro 2024-2027 also scans %APPDATA%\Adobe\Common\LUTs\Input for Basic Correction Input LUTs
      writeTargets.push(p.usrInput);
    }
    if (fs.existsSync(sysBase)) {
      writeTargets.push(sysBase);
    }

    let primaryWritten: string | null = null;
    for (const dir of writeTargets) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        const fullPath = path.join(dir, safeFile);
        fs.writeFileSync(fullPath, options.content, 'utf-8');
        if (!primaryWritten) primaryWritten = fullPath;
      } catch {
        // system Program Files dir may need elevation; user AppData write already succeeded
      }
    }
    if (primaryWritten) {
      try {
        clipboard.writeText(primaryWritten);
      } catch {
        // non-fatal clipboard copy
      }
      const cepLive = Date.now() - premiereLiveState.lastSeenMs < 6000;
      if (cepLive) {
        pendingPremiereCepCommand = {
          type: 'apply_lut',
          lutPath: primaryWritten,
          slot: options.slot === 'technical' ? 'technical' : 'creative',
          intensity: typeof options.intensity === 'number' && Number.isFinite(options.intensity) ? options.intensity : 100,
          name: prefixedBase,
          lumetriSliders: options.lumetriSliders,
        };
      }
      return { ok: true, filePath: primaryWritten, appliedLiveViaCep: cepLive };
    }
    return { ok: false, error: 'No se pudo escribir la LUT en las carpetas de Adobe Lumetri.' };
  }
);

ipcMain.handle('premiere:installCepExtension', async () => {
  const p = getPremierePaths();
  if (!p.cepSourceDir || !fs.existsSync(p.cepSourceDir)) {
    return { ok: false, error: 'No se encontraron los archivos de la extensión CEP en esta instalación.' };
  }
  try {
    fs.mkdirSync(path.dirname(p.cepInstallDir), { recursive: true });
    fs.cpSync(p.cepSourceDir, p.cepInstallDir, { recursive: true, force: true });

    // Enable Adobe CSXS PlayerDebugMode so Premiere loads the unsigned CEP panel cleanly
    const csxsVersions = ['CSXS.10', 'CSXS.11', 'CSXS.12', 'CSXS.13', 'CSXS.14', 'CSXS.15', 'CSXS.16'];
    if (process.platform === 'win32') {
      await Promise.all(
        csxsVersions.map(
          (ver) =>
            new Promise<void>((resolve) => {
              execFile(
                'reg.exe',
                ['add', `HKCU\\Software\\Adobe\\${ver}`, '/v', 'PlayerDebugMode', '/t', 'REG_SZ', '/d', '1', '/f'],
                { windowsHide: true, timeout: 4000 },
                () => resolve()
              );
            })
        )
      );
    } else if (process.platform === 'darwin') {
      await Promise.all(
        csxsVersions.map(
          (ver) =>
            new Promise<void>((resolve) => {
              execFile(
                'defaults',
                ['write', `com.adobe.${ver}`, 'PlayerDebugMode', '1'],
                { timeout: 4000 },
                () => resolve()
              );
            })
        )
      );
    }

    return {
      ok: true,
      installDir: p.cepInstallDir,
      message:
        'Extensión "INTENZA Color" instalada en Adobe Premiere Pro. Reinicia Premiere una vez y ábrela en Ventana → Extensiones → INTENZA Color.',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo instalar la extensión CEP.',
    };
  }
});

ipcMain.handle(
  'premiere:exportPreset',
  async (_event, options: { defaultName: string; xmlContent: string }) => {
    const safeName = (options.defaultName || 'INTENZA_Look.prfpset').replace(/\.prfpset$/i, '') + '.prfpset';
    const adobeDocs = path.join(app.getPath('documents'), 'Adobe', 'Premiere Pro');
    const baseDir = fs.existsSync(adobeDocs) ? adobeDocs : app.getPath('documents');
    const res = await dialog.showSaveDialog({
      title: 'Exportar Preset de Lumetri para Adobe Premiere Pro (.prfpset)',
      defaultPath: path.join(baseDir, safeName),
      filters: [{ name: 'Adobe Premiere Pro Preset (*.prfpset)', extensions: ['prfpset'] }],
    });
    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true };
    }
    try {
      fs.writeFileSync(res.filePath, options.xmlContent, 'utf-8');
      return { ok: true, canceled: false, filePath: res.filePath };
    } catch (err) {
      return {
        ok: false,
        canceled: false,
        error: err instanceof Error ? err.message : 'No se pudo guardar el archivo .prfpset.',
      };
    }
  }
);

ipcMain.handle('premiere:openPluginInstaller', async () => {
  const p = getPremierePaths();
  if (p.bundledInstaller && fs.existsSync(p.bundledInstaller)) {
    const errMsg = await shell.openPath(p.bundledInstaller);
    if (errMsg) return { ok: false, error: errMsg };
    return { ok: true, message: 'Iniciado instalador de IntenzaColor.aex para Premiere Pro.' };
  }
  const readmePath = path.join(APP_ROOT_DIR, 'premiere', 'README.md');
  if (fs.existsSync(readmePath)) {
    await shell.openPath(readmePath);
    return { ok: true, message: 'Abierta guía premiere/README.md para compilar IntenzaColor.aex con el Adobe SDK.' };
  }
  if (fs.existsSync(p.mediaCoreDir)) {
    await shell.openPath(p.mediaCoreDir);
    return { ok: true, message: 'Abierta carpeta Adobe MediaCore Plug-ins.' };
  }
  return { ok: false, error: 'No se encontró el instalador de Premiere ni la carpeta MediaCore.' };
});

function extractVideoClipsFromPrproj(prprojPath: string): Array<{ name: string; filePath: string; size: number }> {
  if (!isSafeLocalPath(prprojPath) || !/\.prproj$/i.test(prprojPath) || !fs.existsSync(prprojPath)) {
    return [];
  }
  try {
    const stat = fs.statSync(prprojPath);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return [];
    const raw = fs.readFileSync(prprojPath);
    const isGz = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b;
    const xmlBuf = isGz ? zlib.gunzipSync(raw, { maxOutputLength: 48 * 1024 * 1024 }) : raw;
    const xml = xmlBuf.toString('utf-8');
    const seen = new Set<string>();
    const out: Array<{ name: string; filePath: string; size: number }> = [];
    const tagRe = /<(?:ActualMediaFilePath|FilePath)>([^<]{4,500})<\/(?:ActualMediaFilePath|FilePath)>/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(xml)) !== null) {
      let fp = m[1].trim()
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
      if (fp.startsWith('\\\\?\\')) fp = fp.slice(4);
      if (!isSafeLocalPath(fp) || !VIDEO_MEDIA_RE.test(fp)) continue;
      const key = fp.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (fs.existsSync(fp)) {
          const st = fs.statSync(fp);
          if (st.isFile() && st.size > 0) {
            out.push({ name: path.basename(fp), filePath: fp, size: st.size });
            if (out.length >= 40) break;
          }
        }
      } catch {
        // skip inaccessible clip
      }
    }
    return out;
  } catch {
    return [];
  }
}

ipcMain.handle('premiere:getProjectClips', async () => {
  const proc = await getRunningPremiereInfoAsync();
  if (!proc.running || !proc.projectPath) {
    return {
      ok: false,
      running: proc.running,
      projectName: proc.projectName,
      projectPath: proc.projectPath,
      clips: [],
    };
  }
  const rawPath = proc.projectPath.trim();
  const candidates: string[] = [];
  const mainPrproj = /\.prproj$/i.test(rawPath) ? rawPath : `${rawPath}.prproj`;
  if (fs.existsSync(mainPrproj)) candidates.push(mainPrproj);

  // Also check Adobe Premiere Pro Auto-Save for unsaved clips added to the open project
  const projDir = path.dirname(mainPrproj);
  const projBase = path.basename(mainPrproj, '.prproj').toLowerCase();
  const autoSaveDir = path.join(projDir, 'Adobe Premiere Pro Auto-Save');
  if (fs.existsSync(autoSaveDir)) {
    try {
      const autoFiles = fs
        .readdirSync(autoSaveDir)
        .filter((f) => /\.prproj$/i.test(f) && f.toLowerCase().startsWith(projBase))
        .map((f) => {
          const full = path.join(autoSaveDir, f);
          return { full, mtime: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      if (autoFiles[0]) candidates.unshift(autoFiles[0].full);
    } catch {
      // ignore
    }
  }

  let clips: Array<{ name: string; filePath: string; size: number }> = [];
  let sourceProject = proc.projectName || path.basename(mainPrproj, '.prproj');
  for (const cand of candidates) {
    clips = extractVideoClipsFromPrproj(cand);
    if (clips.length > 0) break;
  }

  // Also list sibling .prproj projects in the same folder in case user wants clips from a companion project
  let siblingProjects: Array<{ name: string; filePath: string }> = [];
  if (fs.existsSync(projDir)) {
    try {
      siblingProjects = fs
        .readdirSync(projDir)
        .filter((f) => /\.prproj$/i.test(f))
        .map((f) => {
          const full = path.join(projDir, f);
          return { name: path.basename(f, '.prproj'), filePath: full, mtime: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 12)
        .map(({ name, filePath }) => ({ name, filePath }));
    } catch {
      // ignore
    }
  }

  return {
    ok: true,
    running: true,
    projectName: sourceProject,
    projectPath: mainPrproj,
    clips,
    siblingProjects,
  };
});

ipcMain.handle('premiere:readPrprojClips', async (_event, prprojPath: string) => {
  if (!isSafeLocalPath(prprojPath) || !/\.prproj$/i.test(prprojPath) || !fs.existsSync(prprojPath)) {
    return { ok: false, clips: [] };
  }
  return {
    ok: true,
    projectName: path.basename(prprojPath, '.prproj'),
    projectPath: prprojPath,
    clips: extractVideoClipsFromPrproj(prprojPath),
  };
});
}
