import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, protocol, session, shell } from 'electron';
import { execFile, spawn } from 'child_process';
import * as crypto from 'crypto';
import { autoUpdater } from 'electron-updater';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { Readable } from 'stream';
import * as zlib from 'zlib';
import {
  captureDaVinci10NodeTemplate,
  DaVinciBridgeSendRequest,
  exportDaVinciCurrentFrameForParity,
  readTimelineFrames,
  listDaVinciPowerGrades,
  applyPowerGradeToItem,
  applyLutToTimelineItem,
  applyModularGradeToTimelineItem,
  getDaVinciBridgeStatus,
  readSyncHistory,
  restoreDaVinciVersion,
  sendGradeToDaVinci,
} from './davinciBridge';
import { migrateLegacyUserData, UserDataMigrationResult } from './userDataMigration';
import {
  getPlatformFfmpegCandidates,
  getPlatformOfxConfig,
  getPlatformPremiereConfig,
  getPlatformRawBinaryName,
  getPlatformResolveConfig,
} from './platformPaths';

// Register streaming-capable local media protocol for direct MP4/MOV video preview & frame scrubbing
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gradesplit-media',
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      bypassCSP: true,
    },
  },
]);

let activeWatcher: fs.FSWatcher | null = null;
const watchKnownFiles = new Set<string>();
const watchDebounceTimers = new Map<string, NodeJS.Timeout>();
let cachedMigrationResult: UserDataMigrationResult | null = null;

function getSessionAutosaveFilePath(): string {
  const dir = path.join(app.getPath('userData'), 'autosave');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'session_autosave.intenza');
}

const APP_ROOT_DIR = path.resolve(__dirname, '..');
const UPDATE_RELEASE_DIR = process.env.GRADESPLIT_RELEASE_DIR || path.join(APP_ROOT_DIR, 'release');
const GITHUB_OWNER = 'David2000-mp';
const GITHUB_REPO = 'GradeSplit';
const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
const BUNDLED_OFX_VERSION = '1.1.0';
const PLATFORM_OFX = getPlatformOfxConfig(process.platform);
const OFX_BUNDLE_DIR = PLATFORM_OFX.bundleDir;

// OWASP Hardening: strict allowlists, size bounds, and path/JSON sanitizers
const VIDEO_MEDIA_RE = /\.(mp4|mov|mxf|mkv|webm|m4v|avi|mts)$/i;
const CUBE_FILE_RE = /\.cube$/i;
const MAX_LUT_BYTES = 32 * 1024 * 1024;
const MAX_PROJECT_BYTES = 16 * 1024 * 1024;
const MAX_SIDECAR_BYTES = 2 * 1024 * 1024;
const MAX_WATCH_STILL_BYTES = 128 * 1024 * 1024;
const MAX_MEDIA_RANGE_BYTES = 4 * 1024 * 1024;
const MAX_FFMPEG_FRAME_BYTES = 64 * 1024 * 1024;

function isSafeLocalPath(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && p.length <= 4096 && !p.includes('\0');
}

function sanitizeSidecarSuffix(suffix: unknown): string | null {
  if (typeof suffix !== 'string') return null;
  const trimmed = suffix.trim();
  if (!trimmed || trimmed.length > 96) return null;
  if (/[\\/\0<>:"|?*\x00-\x1f]/.test(trimmed) || trimmed.includes('..')) return null;
  return trimmed;
}

function isAllowedExternalUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  return url.startsWith(`https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/`);
}

function stripDangerousJsonKeys<T>(value: T, depth = 0): T {
  if (depth > 24 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousJsonKeys(item, depth + 1)) as unknown as T;
  }
  const clean: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    clean[k] = stripDangerousJsonKeys(v, depth + 1);
  }
  return Object.assign({}, clean) as T;
}

type RemoteUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error';

interface UpdaterState {
  status: RemoteUpdateStatus;
  latestVersion: string;
  downloadPercent: number;
  releaseUrl: string | null;
  source: 'github' | 'local' | 'none';
  error: string | null;
}

const updaterState: UpdaterState = {
  status: 'idle',
  latestVersion: app.getVersion(),
  downloadPercent: 0,
  releaseUrl: null,
  source: 'none',
  error: null,
};

let autoUpdaterInitialized = false;

function appendUpdaterLog(level: 'INFO' | 'WARN' | 'ERROR', msg: string) {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'updater.log');
    // Keep log bounded (~256 KB)
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 262144) {
      fs.writeFileSync(logFile, '', 'utf-8');
    }
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] [${level}] ${msg}\n`, 'utf-8');
  } catch {
    // ignore logging failure
  }
}

function sha256FileHex(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex').toLowerCase();
  } catch {
    return null;
  }
}

function getBundledOfxExpectedSha256(): string | null {
  const candidates = [
    path.join(process.resourcesPath || '', 'ofx_installer', 'GradeSplitFilm-OFX.sha256'),
    path.join(APP_ROOT_DIR, 'ofx', 'build', 'GradeSplitFilm-OFX.sha256'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      try {
        const raw = fs.readFileSync(p, 'utf-8').trim().split(/\s+/)[0]?.toLowerCase();
        if (raw && /^[a-f0-9]{64}$/.test(raw)) return raw;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function broadcastOfxStatus() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('ofx:statusChanged', getInstalledOfxPluginInfo());
}

function broadcastUpdateState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('app:updateStatus', buildUpdateInfoPayload());
}

function getBundledOfxInstallerPath(): string | null {
  const candidates = [
    path.join(process.resourcesPath || '', 'ofx_installer', `GradeSplitFilm-OFX-${BUNDLED_OFX_VERSION}-Setup.exe`),
    path.join(APP_ROOT_DIR, 'ofx', 'build', `GradeSplitFilm-OFX-${BUNDLED_OFX_VERSION}-Setup.exe`),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function getInstalledOfxPluginInfo(): {
  installed: boolean;
  installedVersion: string | null;
  bundledVersion: string;
  installerAvailable: boolean;
  installerPath: string | null;
  needsUpdate: boolean;
  hashMismatch: boolean;
} {
  const ofxBin = path.join(OFX_BUNDLE_DIR, ...PLATFORM_OFX.binaryRelPath.split('/'));
  const plistPath = path.join(OFX_BUNDLE_DIR, 'Contents', 'Info.plist');
  const installed = fs.existsSync(ofxBin);
  let installedVersion: string | null = null;
  if (installed && fs.existsSync(plistPath)) {
    try {
      const plist = fs.readFileSync(plistPath, 'utf-8');
      const m = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/i);
      if (m) installedVersion = m[1].trim();
    } catch {
      // ignore
    }
  }
  const installerPath = getBundledOfxInstallerPath();
  const expectedSha = getBundledOfxExpectedSha256();
  const installedSha = installed ? sha256FileHex(ofxBin) : null;
  const hashMismatch = Boolean(installed && expectedSha && installedSha && expectedSha !== installedSha);
  const versionBehind =
    !installed ||
    installedVersion === null ||
    compareSemver(BUNDLED_OFX_VERSION, installedVersion) > 0;
  const needsUpdate = !installed || versionBehind || hashMismatch;
  return {
    installed,
    installedVersion,
    bundledVersion: BUNDLED_OFX_VERSION,
    installerAvailable: Boolean(installerPath),
    installerPath,
    needsUpdate,
    hashMismatch,
  };
}

async function checkGitHubReleaseApi(): Promise<void> {
  updaterState.status = 'checking';
  updaterState.error = null;
  broadcastUpdateState();
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `INTENZA-Color/${app.getVersion()}`,
      },
    });
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) {
        updaterState.status = 'idle';
        updaterState.error = 'Límite temporal de GitHub API; se reintentará luego.';
        appendUpdaterLog('WARN', `GitHub API rate-limited (HTTP ${res.status})`);
      } else {
        updaterState.status = res.status === 404 ? 'up-to-date' : 'error';
        updaterState.error = res.status === 404 ? null : `GitHub HTTP ${res.status}`;
        appendUpdaterLog('WARN', `GitHub release check HTTP ${res.status}`);
      }
      broadcastUpdateState();
      return;
    }
    const data = (await res.json()) as { tag_name?: string; html_url?: string };
    const remoteVer = String(data.tag_name || '').replace(/^v/i, '').trim();
    if (remoteVer && compareSemver(remoteVer, app.getVersion()) > 0) {
      updaterState.status = 'available';
      updaterState.latestVersion = remoteVer;
      updaterState.releaseUrl = data.html_url || `${GITHUB_RELEASES_URL}/latest`;
      updaterState.source = 'github';
      appendUpdaterLog('INFO', `New GitHub release detected: v${remoteVer}`);
    } else {
      updaterState.status = 'up-to-date';
      updaterState.latestVersion = app.getVersion();
      updaterState.releaseUrl = data.html_url || `${GITHUB_RELEASES_URL}/latest`;
      updaterState.source = 'github';
      appendUpdaterLog('INFO', `Up-to-date at v${app.getVersion()}`);
    }
  } catch (err) {
    updaterState.status = 'error';
    updaterState.error = err instanceof Error ? err.message : 'Sin conexión a GitHub';
    appendUpdaterLog('ERROR', `GitHub release check failed: ${updaterState.error}`);
  }
  broadcastUpdateState();
}

function setupGitHubAutoUpdater() {
  if (autoUpdaterInitialized) return;
  autoUpdaterInitialized = true;

  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
  if (!app.isPackaged || isPortable) {
    if (isPortable) {
      setTimeout(() => void checkGitHubReleaseApi(), 4500);
    }
    return;
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;

  autoUpdater.on('checking-for-update', () => {
    updaterState.status = 'checking';
    updaterState.error = null;
    updaterState.source = 'github';
    broadcastUpdateState();
  });

  autoUpdater.on('update-available', (info) => {
    updaterState.status = 'downloading';
    updaterState.latestVersion = info.version;
    updaterState.downloadPercent = 0;
    updaterState.releaseUrl = `${GITHUB_RELEASES_URL}/tag/v${info.version}`;
    updaterState.source = 'github';
    updaterState.error = null;
    appendUpdaterLog('INFO', `Update available: v${info.version} — downloading`);
    broadcastUpdateState();
  });

  autoUpdater.on('download-progress', (progress) => {
    updaterState.status = 'downloading';
    updaterState.downloadPercent = Math.max(0, Math.min(100, Math.round(progress.percent || 0)));
    updaterState.source = 'github';
    broadcastUpdateState();
  });

  autoUpdater.on('update-downloaded', (info) => {
    updaterState.status = 'downloaded';
    updaterState.latestVersion = info.version;
    updaterState.downloadPercent = 100;
    updaterState.releaseUrl = `${GITHUB_RELEASES_URL}/tag/v${info.version}`;
    updaterState.source = 'github';
    updaterState.error = null;
    appendUpdaterLog('INFO', `Update downloaded: v${info.version} (ready to install)`);
    broadcastUpdateState();
  });

  autoUpdater.on('update-not-available', () => {
    updaterState.status = 'up-to-date';
    updaterState.latestVersion = app.getVersion();
    updaterState.downloadPercent = 0;
    updaterState.source = 'github';
    updaterState.error = null;
    appendUpdaterLog('INFO', `autoUpdater confirmed up-to-date at v${app.getVersion()}`);
    broadcastUpdateState();
  });

  autoUpdater.on('error', (err) => {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isRateLimit = /403|429|rate limit/i.test(rawMsg);
    updaterState.status = isRateLimit ? 'idle' : 'error';
    updaterState.error = isRateLimit ? 'Límite temporal de GitHub; se reintentará automáticamente.' : rawMsg;
    appendUpdaterLog(isRateLimit ? 'WARN' : 'ERROR', `autoUpdater error: ${rawMsg}`);
    broadcastUpdateState();
  });

  setTimeout(() => {
    void autoUpdater.checkForUpdates().catch(() => {});
  }, 4000);

  setInterval(() => {
    void autoUpdater.checkForUpdates().catch(() => {});
  }, 4 * 60 * 60 * 1000);
}

function buildUpdateInfoPayload() {
  const currentVersion = app.getVersion();
  let hotUpdateAvailable = false;
  if (useLiveDist() && loadedDistMtime > 0) {
    try {
      const mtime = fs.statSync(LIVE_DIST_INDEX).mtimeMs;
      if (mtime > loadedDistMtime + 500) {
        hotUpdateAvailable = true;
      }
    } catch {
      // ignore
    }
  }
  const localUpdate = !app.isPackaged ? findLatestLocalUpdate() : null;
  const hasRemoteUpdate =
    updaterState.status === 'available' ||
    updaterState.status === 'downloading' ||
    updaterState.status === 'downloaded';

  return {
    currentVersion,
    hotUpdateAvailable,
    updateAvailable: hasRemoteUpdate || Boolean(localUpdate),
    latestVersion: hasRemoteUpdate
      ? updaterState.latestVersion
      : localUpdate?.version ?? currentVersion,
    installerPath: hasRemoteUpdate ? null : localUpdate?.installerPath ?? null,
    isPortable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    status: hasRemoteUpdate ? updaterState.status : localUpdate ? 'available' : updaterState.status,
    downloadPercent: updaterState.downloadPercent,
    releaseUrl: updaterState.releaseUrl,
    source: hasRemoteUpdate ? 'github' : localUpdate ? 'local' : updaterState.source,
    error: updaterState.error,
  };
}
// The installed app must run what its installer shipped. The dev workspace UI is only used for unpackaged
// runs: before, an installed app silently loaded whatever was last built in the workspace.
const LIVE_DIST_INDEX = path.join(APP_ROOT_DIR, 'dist', 'index.html');
const useLiveDist = () => !app.isPackaged && fs.existsSync(LIVE_DIST_INDEX);
const MAX_RENDERER_RECOVERIES = 3;
let rendererRecoveries = 0;

// Tests can run an isolated profile (own single-instance lock, preferences and caches): GRADESPLIT_PROFILE=<dir>
if (process.env.GRADESPLIT_PROFILE) app.setPath('userData', process.env.GRADESPLIT_PROFILE);
let loadedDistMtime = 0;

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function findLatestLocalUpdate(): { version: string; installerPath: string } | null {
  if (!fs.existsSync(UPDATE_RELEASE_DIR)) return null;
  const current = app.getVersion();
  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
  const files = fs.readdirSync(UPDATE_RELEASE_DIR);

  let best: { version: string; installerPath: string } | null = null;
  const pattern = isPortable
    ? /^GradeSplit (\d+\.\d+\.\d+)\.exe$/i
    : /^GradeSplit Setup (\d+\.\d+\.\d+)\.exe$/i;

  for (const name of files) {
    const m = name.match(pattern);
    if (!m) continue;
    const ver = m[1];
    if (compareSemver(ver, current) > 0) {
      if (!best || compareSemver(ver, best.version) > 0) {
        best = { version: ver, installerPath: path.join(UPDATE_RELEASE_DIR, name) };
      }
    }
  }
  return best;
}

let mainWindow: BrowserWindow | null = null;
let lastOpenDir: string | undefined;
let lastExportDir: string | undefined;
let lastLutDir: string | undefined;

function detectDaVinciLutDir(): string | null {
  const platformResolve = getPlatformResolveConfig(process.platform);
  const candidates = [
    ...platformResolve.lutDirCandidates,
    path.join(app.getPath('appData'), 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'LUT'),
    path.join(app.getPath('documents'), 'Blackmagic Design', 'DaVinci Resolve', 'LUT'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return null;
}

function createWindow() {
  const iconCandidates = [
    path.join(process.resourcesPath || '', 'build', 'icon.ico'),
    path.join(process.resourcesPath || '', 'build', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.png'),
  ];
  const appIconPath = iconCandidates.find((p) => p && fs.existsSync(p));
  const appIcon = appIconPath ? nativeImage.createFromPath(appIconPath) : undefined;
  const windowIcon = appIcon && !appIcon.isEmpty() ? appIcon : appIconPath;

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0F0F10',
    title: 'INTENZA Color',
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      sandbox: false,
    },
  });
  if (appIcon && !appIcon.isEmpty()) {
    mainWindow.setIcon(appIcon);
  }

  const isDev = process.argv.includes('--dev');
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else if (useLiveDist()) {
    // Development only: load the latest compiled UI from the workspace
    loadedDistMtime = fs.statSync(LIVE_DIST_INDEX).mtimeMs;
    mainWindow.loadFile(LIVE_DIST_INDEX);
  } else {
    const prodIndex = path.join(__dirname, '..', 'dist', 'index.html');
    if (fs.existsSync(prodIndex)) {
      loadedDistMtime = fs.statSync(prodIndex).mtimeMs;
      mainWindow.loadFile(prodIndex);
    } else {
      mainWindow.loadURL('http://localhost:5173');
    }
  }

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[GradeSplit] Renderer crashed:', details.reason);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    // bounded: a renderer that keeps crashing must not reload forever
    if (rendererRecoveries >= MAX_RENDERER_RECOVERIES) {
      dialog.showErrorBox('INTENZA Color', `La interfaz se cerró ${rendererRecoveries + 1} veces seguidas (${details.reason}). Reinicia INTENZA Color.`);
      return;
    }
    rendererRecoveries++;
    if (useLiveDist()) mainWindow.loadFile(LIVE_DIST_INDEX);
    else mainWindow.reload();
  });

  // Never open new windows or navigate away from the app's own UI
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://') && !url.startsWith('http://localhost:5173')) event.preventDefault();
  });

  // Re-check installed OpenFX bundle status whenever the user returns to the app window
  mainWindow.on('focus', () => {
    broadcastOfxStatus();
  });

  mainWindow.on('closed', () => {
    if (activeWatcher) {
      activeWatcher.close();
      activeWatcher = null;
    }
    mainWindow = null;
  });
}

process.on('uncaughtException', (err) => {
  console.error('[GradeSplit] Uncaught exception:', err);
});

if (process.platform === 'win32') {
  app.setAppUserModelId('com.intenza.color');
}

// Run safe, non-destructive GradeSplit -> INTENZA Color userData migration BEFORE Chromium initializes Local Storage
try {
  cachedMigrationResult = migrateLegacyUserData({
    currentUserDataDir: app.getPath('userData'),
    appDataDir: app.getPath('appData'),
  });
} catch {
  cachedMigrationResult = null;
}

// One GradeSplit at a time: several instances each polled Resolve and made it refuse scripting calls
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return; // second instance: the first one was focused, this one is quitting

  // OWASP Hardening: Enforce strict Content-Security-Policy on all renderer documents
  const isDevSession = process.argv.includes('--dev');
  const cspHeader = isDevSession
    ? "default-src 'self' http://localhost:5173 ws://localhost:5173; script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:5173; style-src 'self' 'unsafe-inline' http://localhost:5173; img-src 'self' data: blob:; media-src 'self' blob: gradesplit-media:; worker-src 'self' blob:; connect-src 'self' http://localhost:5173 ws://localhost:5173; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: gradesplit-media:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders || {}) };
    responseHeaders['Content-Security-Policy'] = [cspHeader];
    callback({ responseHeaders });
  });

  // Handle gradesplit-media://local?path=... with HTTP Range support & streaming (zero multi-GB RAM spikes)
  protocol.handle('gradesplit-media', async (request) => {
    try {
      const url = new URL(request.url);
      const filePath = url.searchParams.get('path');
      if (!isSafeLocalPath(filePath) || !VIDEO_MEDIA_RE.test(filePath) || !fs.existsSync(filePath)) {
        return new Response('Not found', { status: 404 });
      }
      const stat = fs.statSync(filePath);
      if (!stat.isFile() || stat.size <= 0) {
        return new Response('Not found', { status: 404 });
      }
      const fileSize = stat.size;
      const ext = path.extname(filePath).toLowerCase();
      const mime =
        ext === '.mov'
          ? 'video/quicktime'
          : ext === '.webm'
            ? 'video/webm'
            : ext === '.mkv'
              ? 'video/x-matroska'
              : 'video/mp4';

      const rangeHeader = request.headers.get('range');
      if (rangeHeader) {
        const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (!m) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${fileSize}` },
          });
        }
        const start = parseInt(m[1], 10);
        if (!Number.isFinite(start) || start < 0 || start >= fileSize) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${fileSize}` },
          });
        }
        const requestedEnd = m[2] ? parseInt(m[2], 10) : start + 2 * 1024 * 1024 - 1;
        if (!Number.isFinite(requestedEnd) || requestedEnd < start) {
          return new Response('Range Not Satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${fileSize}` },
          });
        }
        const end = Math.min(fileSize - 1, Math.min(requestedEnd, start + MAX_MEDIA_RANGE_BYTES - 1));
        const chunkSize = Math.max(1, end - start + 1);
        const buf = Buffer.allocUnsafe(chunkSize);
        const fd = fs.openSync(filePath, 'r');
        let bytesRead = 0;
        try {
          bytesRead = fs.readSync(fd, buf, 0, chunkSize, start);
        } finally {
          fs.closeSync(fd);
        }
        const slice = bytesRead < chunkSize ? buf.subarray(0, bytesRead) : buf;
        const actualEnd = start + slice.byteLength - 1;
        return new Response(slice, {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Range': `bytes ${start}-${actualEnd}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(slice.byteLength),
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          },
        });
      }

      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      return new Response(webStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(fileSize),
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
      });
    } catch {
      return new Response('Error reading media', { status: 500 });
    }
  });

  createWindow();
  setupGitHubAutoUpdater();
  startPremiereCepBridgeServer();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  if (activeWatcher) {
    try { activeWatcher.close(); } catch { /* ignore */ }
    activeWatcher = null;
  }
  for (const t of watchDebounceTimers.values()) clearTimeout(t);
  watchDebounceTimers.clear();
  if (activeVideoExportProc) {
    try { activeVideoExportProc.kill('SIGTERM'); } catch { /* ignore */ }
    activeVideoExportProc = null;
  }
  if (activeProxyBuildProc) {
    try { activeProxyBuildProc.kill('SIGTERM'); } catch { /* ignore */ }
    activeProxyBuildProc = null;
  }
  if (premiereBridgeServer) {
    try { premiereBridgeServer.close(); } catch { /* ignore */ }
    premiereBridgeServer = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

const RAW_EXTENSIONS = ['cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw', 'mrw', '3fr'];
const RAW_FILE_RE = /\.(cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw|mrw|3fr)$/i;

// Native IPC handlers
ipcMain.handle('dialog:openStill', async (_event, title: string) => {
  if (!mainWindow) return [];
  const res = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Seleccionar fotografía o RAW',
    defaultPath: lastOpenDir,
    properties: ['openFile', 'multiSelections'],
    filters: [
      {
        name: 'Imágenes y RAW (JPG, PNG, TIFF, CR2, CR3, NEF, ARW, DNG, RAF)',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', ...RAW_EXTENSIONS],
      },
      {
        name: 'Archivos RAW de cámara (CR2, CR3, NEF, ARW, DNG, RAF)',
        extensions: RAW_EXTENSIONS,
      },
      {
        name: 'Stills de imagen (PNG, JPG, WebP, TIFF)',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff'],
      },
      { name: 'Todos los archivos', extensions: ['*'] },
    ],
  });

  if (res.canceled || res.filePaths.length === 0) return [];
  lastOpenDir = path.dirname(res.filePaths[0]);

  const files = [];
  for (const fp of res.filePaths.slice(0, 40)) {
    try {
      const stat = fs.statSync(fp);
      // For RAW files, avoid copying 25-80 MB buffers over IPC: LibRaw reads directly from filePath!
      if (RAW_FILE_RE.test(fp)) {
        files.push({
          filePath: fp,
          name: path.basename(fp),
          buffer: new Uint8Array(0),
          size: stat.size,
        });
      } else {
        const data = fs.readFileSync(fp);
        files.push({
          filePath: fp,
          name: path.basename(fp),
          buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          size: stat.size,
        });
      }
    } catch {
      // Skip unreadable file instead of aborting the batch
    }
  }
  return files;
});

ipcMain.handle('dialog:openImageFolder', async (_event, title?: string) => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Seleccionar carpeta de referencias de color',
    defaultPath: lastOpenDir,
    properties: ['openDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const dir = res.filePaths[0];
  lastOpenDir = dir;

  try {
    const entries = fs
      .readdirSync(dir)
      .filter((f) => /\.(jpe?g|png|webp|tiff?)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
      .slice(0, 120);

    const files = [];
    for (const name of entries) {
      const fp = path.join(dir, name);
      try {
        const stat = fs.statSync(fp);
        if (!stat.isFile()) continue;
        const data = fs.readFileSync(fp);
        files.push({
          filePath: fp,
          name,
          buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          size: stat.size,
        });
      } catch {
        // Skip unreadable image
      }
    }
    return { folderPath: dir, files };
  } catch {
    return null;
  }
});

ipcMain.handle('dialog:openLogo', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Seleccionar logo o marca de agua',
    defaultPath: lastOpenDir,
    properties: ['openFile'],
    filters: [
      {
        name: 'Imágenes de logo (PNG, SVG, WebP, JPG)',
        extensions: ['png', 'svg', 'webp', 'jpg', 'jpeg'],
      },
    ],
  });

  if (res.canceled || res.filePaths.length === 0) return null;
  const fp = res.filePaths[0];
  const data = fs.readFileSync(fp);
  return {
    filePath: fp,
    name: path.basename(fp),
    buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  };
});

const READABLE_STILL = /\.(png|jpe?g|webp|tiff?|bmp|dpx|exr)$/i;
const MAX_STILL_BYTES = 768 * 1024 * 1024;
ipcMain.handle('fs:readFile', async (_event, filePath: string) => {
  // Only stills, and never a whole multi-GB video into memory (that can take the app down)
  if (!filePath || !READABLE_STILL.test(filePath) || !fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_STILL_BYTES) return null;
  const data = fs.readFileSync(filePath);
  return {
    filePath,
    name: path.basename(filePath),
    buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    size: stat.size,
  };
});

ipcMain.handle(
  'dialog:saveExport',
  async (
    _event,
    options: {
      defaultName: string;
      format: 'png' | 'jpeg';
      bytes: Uint8Array;
      sidecars?: Array<{ suffix: string; bytes?: Uint8Array; text?: string }>;
    }
  ) => {
    if (!mainWindow) return { canceled: true };
    const ext = options.format === 'jpeg' ? 'jpg' : 'png';
    const baseDir = lastExportDir || lastOpenDir || app.getPath('pictures');
    const defaultPath = path.join(baseDir, `${options.defaultName}.${ext}`);

    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar comparación',
      defaultPath,
      filters:
        options.format === 'jpeg'
          ? [{ name: 'Imagen JPEG (*.jpg)', extensions: ['jpg', 'jpeg'] }]
          : [{ name: 'Imagen PNG sin pérdida (*.png)', extensions: ['png'] }],
    });

    if (res.canceled || !res.filePath) {
      return { canceled: true };
    }

    try {
      lastExportDir = path.dirname(res.filePath);
      fs.writeFileSync(res.filePath, Buffer.from(options.bytes));

      const sidecarPaths: string[] = [];
      if (options.sidecars && options.sidecars.length > 0) {
        const parsed = path.parse(res.filePath);
        const resolvedDir = path.resolve(parsed.dir) + path.sep;
        for (const sc of options.sidecars) {
          const safeSuffix = sanitizeSidecarSuffix(sc.suffix);
          if (!safeSuffix) continue;
          const scPath = path.resolve(parsed.dir, `${parsed.name}${safeSuffix}`);
          if (!scPath.startsWith(resolvedDir)) continue;
          if (sc.bytes) {
            fs.writeFileSync(scPath, Buffer.from(sc.bytes));
            sidecarPaths.push(scPath);
          } else if (sc.text !== undefined) {
            fs.writeFileSync(scPath, sc.text, 'utf-8');
            sidecarPaths.push(scPath);
          }
        }
      }

      return { canceled: false, filePath: res.filePath, sidecarPaths };
    } catch (err) {
      return {
        canceled: false,
        error: err instanceof Error ? err.message : 'Error al guardar el archivo.',
      };
    }
  }
);

ipcMain.handle('davinci:detectLutDir', async () => {
  return detectDaVinciLutDir();
});

ipcMain.handle('dialog:pickFolder', async (_event, title?: string, defaultPath?: string) => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: title || 'Seleccionar carpeta de LUTs de DaVinci Resolve',
    defaultPath: defaultPath || detectDaVinciLutDir() || app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  lastLutDir = res.filePaths[0];
  return res.filePaths[0];
});

ipcMain.handle(
  'davinci:saveLutDirect',
  async (
    _event,
    options: { folderPath: string; fileName: string; content: string; createSubfolder?: boolean }
  ) => {
    try {
      const targetDir = options.createSubfolder
        ? path.join(options.folderPath, 'GradeSplit')
        : options.folderPath;
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const cleanName =
        path.basename(String(options.fileName || '')).replace(/\.cube$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim() ||
        'GradeSplit_LUT';
      // a Resolve grade may already use a LUT with this name: write a numbered copy instead of changing it
      let fullPath = path.join(targetDir, `${cleanName}.cube`);
      for (let n = 2; fs.existsSync(fullPath); n++) fullPath = path.join(targetDir, `${cleanName}_${n}.cube`);
      fs.writeFileSync(fullPath, options.content, 'utf-8');
      lastLutDir = targetDir;
      return { ok: true, filePath: fullPath };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Sin permisos para escribir en la carpeta de LUTs.',
      };
    }
  }
);

ipcMain.handle(
  'dialog:saveLut',
  async (
    _event,
    options: { defaultName: string; content: string; preferredDir?: string }
  ) => {
    if (!mainWindow) return { canceled: true };
    const baseDir =
      (options.preferredDir && fs.existsSync(options.preferredDir) ? options.preferredDir : undefined) ||
      lastLutDir ||
      detectDaVinciLutDir() ||
      lastExportDir ||
      lastOpenDir ||
      app.getPath('documents');
    const defaultPath = path.join(baseDir, `${options.defaultName}.cube`);

    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar LUT 3D para DaVinci Resolve (.cube)',
      defaultPath,
      filters: [{ name: 'DaVinci Resolve 3D LUT (*.cube)', extensions: ['cube'] }],
    });

    if (res.canceled || !res.filePath) {
      return { canceled: true };
    }

    try {
      lastLutDir = path.dirname(res.filePath);
      fs.writeFileSync(res.filePath, options.content, 'utf-8');
      return { canceled: false, filePath: res.filePath };
    } catch (err) {
      return {
        canceled: false,
        error: err instanceof Error ? err.message : 'Error al guardar la LUT .cube.',
      };
    }
  }
);

ipcMain.handle('shell:showInFolder', async (_event, filePath: string) => {
  if (isSafeLocalPath(filePath) && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
  }
});

ipcMain.handle('session:getPreloadedStills', async () => {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath || '', 'session_stills')]
    : [
        path.join(APP_ROOT_DIR, 'session_stills'),
        path.join(process.cwd(), 'session_stills'),
      ];
  const baseDir = candidates.find((p) => p && fs.existsSync(p));
  if (!baseDir) return { refs: [], shots: [] };

  const readFolder = (sub: string) => {
    const dir = path.join(baseDir, sub);
    if (!fs.existsSync(dir)) return [];
    const entries = fs
      .readdirSync(dir)
      .filter((f) => /\.(jpe?g|png|webp|tiff?)$/i.test(f))
      .sort();
    return entries.map((name) => {
      const fp = path.join(dir, name);
      const stat = fs.statSync(fp);
      const data = fs.readFileSync(fp);
      return {
        filePath: fp,
        name,
        buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        size: stat.size,
      };
    });
  };

  return {
    refs: readFolder('referencias'),
    shots: readFolder('tomas'),
  };
});

ipcMain.handle('app:getUpdateInfo', async () => {
  return buildUpdateInfoPayload();
});

ipcMain.handle('app:checkForUpdates', async () => {
  const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
  if (app.isPackaged && !isPortable) {
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      updaterState.status = 'error';
      updaterState.error = err instanceof Error ? err.message : 'No se pudo consultar GitHub Releases.';
      broadcastUpdateState();
    }
  } else {
    await checkGitHubReleaseApi();
  }
  return buildUpdateInfoPayload();
});

ipcMain.handle('app:reloadLiveUpdate', async () => {
  if (!mainWindow || !useLiveDist()) {
    return { ok: false };
  }
  loadedDistMtime = fs.statSync(LIVE_DIST_INDEX).mtimeMs;
  await mainWindow.loadFile(LIVE_DIST_INDEX);
  return { ok: true };
});

ipcMain.handle('app:applyUpdate', async () => {
  if (updaterState.status === 'downloaded' && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) {
    try {
      setTimeout(() => autoUpdater.quitAndInstall(false, true), 150);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo iniciar la actualización.',
      };
    }
  }
  if (updaterState.source === 'github' && isAllowedExternalUrl(updaterState.releaseUrl)) {
    await shell.openExternal(updaterState.releaseUrl);
    return { ok: true };
  }
  // Local dev fallback: only run installer found by the main process
  const update = findLatestLocalUpdate();
  const installerPath = update?.installerPath;
  if (!installerPath || !fs.existsSync(installerPath)) {
    return { ok: false, error: 'No se encontró el archivo de actualización.' };
  }
  try {
    const child = spawn(installerPath, [], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    setTimeout(() => {
      app.quit();
    }, 350);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo iniciar la actualización.',
    };
  }
});

ipcMain.handle('ofx:getPluginStatus', async () => {
  return getInstalledOfxPluginInfo();
});

ipcMain.handle('ofx:launchInstaller', async () => {
  const installerPath = getBundledOfxInstallerPath();
  if (!installerPath) {
    await shell.openExternal(`${GITHUB_RELEASES_URL}/latest`);
    return { ok: false, error: 'Instalador local no encontrado; se abrió GitHub Releases.' };
  }
  const errMsg = await shell.openPath(installerPath);
  if (errMsg) {
    return { ok: false, error: errMsg };
  }
  return { ok: true, installerPath };
});

// ---------------------------------------------------------------------------
// Stage G: Adobe Premiere Pro Bridge (Nivel 1 Lumetri LUT/.prfpset + Nivel 2 .aex MediaCore)
// ---------------------------------------------------------------------------
function getPremierePaths() {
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

function startPremiereCepBridgeServer() {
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
          if (data.forcePull && clipFp && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('premiere:livePullClip', {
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

ipcMain.handle('clipboard:writeText', async (_event, text: string) => {
  try {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Error copiando texto.' };
  }
});

// Copy PNG image directly to Windows clipboard (Ctrl + C)
ipcMain.handle('clipboard:writePng', async (_event, bytes: Uint8Array) => {
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (img.isEmpty()) return { ok: false, error: 'Imagen vacía.' };
    clipboard.writeImage(img);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo copiar al portapapeles.',
    };
  }
});

// Open external DaVinci .cube LUT file
ipcMain.handle('dialog:openCubeLut', async (_event, preferredDir?: string) => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Cargar LUT 3D externa (.cube)',
    defaultPath:
      (preferredDir && fs.existsSync(preferredDir) ? preferredDir : undefined) ||
      detectDaVinciLutDir() ||
      app.getPath('documents'),
    properties: ['openFile'],
    filters: [{ name: 'LUT 3D (.cube)', extensions: ['cube'] }],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const fp = res.filePaths[0];
  try {
    const content = fs.readFileSync(fp, 'utf-8');
    return { filePath: fp, name: path.basename(fp), content };
  } catch {
    return null;
  }
});

// Save generic binary file (Contact Sheet PNG, Animated Wipe WebM)
ipcMain.handle(
  'dialog:saveBinary',
  async (
    _event,
    options: {
      title: string;
      defaultName: string;
      ext: string;
      filterName: string;
      bytes: Uint8Array;
    }
  ) => {
    if (!mainWindow) return { canceled: true };
    const baseDir = lastExportDir || lastOpenDir || app.getPath('pictures');
    const res = await dialog.showSaveDialog(mainWindow, {
      title: options.title,
      defaultPath: path.join(baseDir, `${options.defaultName}.${options.ext}`),
      filters: [{ name: options.filterName, extensions: [options.ext] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    try {
      lastExportDir = path.dirname(res.filePath);
      fs.writeFileSync(res.filePath, Buffer.from(options.bytes));
      return { canceled: false, filePath: res.filePath };
    } catch (err) {
      return {
        canceled: false,
        error: err instanceof Error ? err.message : 'Error al guardar el archivo.',
      };
    }
  }
);

// Batch write multiple files into a single folder (for Batch LUTs or Batch Comparisons)
ipcMain.handle(
  'batch:writeFiles',
  async (
    _event,
    options: {
      folderPath?: string;
      dialogTitle?: string;
      files: Array<{ fileName: string; bytes?: Uint8Array; text?: string }>;
    }
  ) => {
    if (!mainWindow) return { canceled: true, savedCount: 0 };
    let targetDir = options.folderPath;
    if (!targetDir) {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: options.dialogTitle || 'Seleccionar carpeta de destino',
        defaultPath: lastExportDir || app.getPath('pictures'),
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || picked.filePaths.length === 0) {
        return { canceled: true, savedCount: 0 };
      }
      targetDir = picked.filePaths[0];
    }

    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      let savedCount = 0;
      let firstPath: string | undefined;
      for (const f of options.files) {
        const name = path.basename(String(f.fileName || '')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_');
        if (!name || name === '.' || name === '..') continue;
        const dest = path.join(targetDir, name);
        if (f.bytes) {
          fs.writeFileSync(dest, Buffer.from(f.bytes));
          savedCount++;
          if (!firstPath) firstPath = dest;
        } else if (f.text !== undefined) {
          fs.writeFileSync(dest, f.text, 'utf-8');
          savedCount++;
          if (!firstPath) firstPath = dest;
        }
      }
      return { canceled: false, savedCount, folderPath: targetDir, firstPath };
    } catch (err) {
      return {
        canceled: false,
        savedCount: 0,
        error: err instanceof Error ? err.message : 'Error escribiendo archivos en lote.',
      };
    }
  }
);

// DaVinci Resolve Watch Folder (auto-imports new exported stills)
ipcMain.handle('watch:start', async (_event, folderPath: string) => {
  if (activeWatcher) {
    activeWatcher.close();
    activeWatcher = null;
  }
  watchKnownFiles.clear();
  for (const t of watchDebounceTimers.values()) clearTimeout(t);
  watchDebounceTimers.clear();

  if (!isSafeLocalPath(folderPath) || !fs.existsSync(folderPath)) {
    return { ok: false, error: 'Carpeta no encontrada.' };
  }
  try {
    if (!fs.statSync(folderPath).isDirectory()) {
      return { ok: false, error: 'La ruta indicada no es una carpeta.' };
    }
  } catch {
    return { ok: false, error: 'Carpeta no accesible.' };
  }

  try {
    for (const existing of fs.readdirSync(folderPath)) {
      watchKnownFiles.add(existing.toLowerCase());
    }

    activeWatcher = fs.watch(folderPath, (_eventType, filename) => {
      if (!filename || !/\.(png|jpe?g|webp|tiff?)$/i.test(filename)) return;
      const key = filename.toLowerCase();
      if (watchKnownFiles.has(key)) return;

      const prevTimer = watchDebounceTimers.get(key);
      if (prevTimer) clearTimeout(prevTimer);

      const timer = setTimeout(() => {
        watchDebounceTimers.delete(key);
        const fullPath = path.join(folderPath, filename);
        if (!fs.existsSync(fullPath) || !mainWindow || mainWindow.isDestroyed()) return;
        try {
          const stat = fs.statSync(fullPath);
          if (!stat.isFile() || stat.size < 64 || stat.size > MAX_WATCH_STILL_BYTES) return;
          const data = fs.readFileSync(fullPath);
          watchKnownFiles.add(key);
          mainWindow.webContents.send('watch:newStill', {
            filePath: fullPath,
            name: path.basename(fullPath),
            buffer: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
            size: stat.size,
          });
        } catch {
          // File may still be writing; ignore transient lock
        }
      }, 450);

      watchDebounceTimers.set(key, timer);
    });

    return { ok: true, folderPath };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo vigilar la carpeta.',
    };
  }
});

ipcMain.handle('watch:stop', async () => {
  if (activeWatcher) {
    activeWatcher.close();
    activeWatcher = null;
  }
  for (const t of watchDebounceTimers.values()) clearTimeout(t);
  watchDebounceTimers.clear();
  return { ok: true };
});

// Save & Open `.intenza` (and legacy `.gradesplit`) project session files
ipcMain.handle(
  'project:save',
  async (_event, options: { defaultName: string; json: string }) => {
    if (!mainWindow) return { canceled: true };
    if (typeof options?.json !== 'string' || Buffer.byteLength(options.json, 'utf-8') > MAX_PROJECT_BYTES) {
      return { canceled: false, error: 'El proyecto excede el límite seguro de 16 MB.' };
    }
    const safeDefault = String(options.defaultName || 'Proyecto_INTENZA').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_');
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Guardar proyecto INTENZA Color',
      defaultPath: path.join(
        lastExportDir || app.getPath('documents'),
        `${safeDefault}.intenza`
      ),
      filters: [
        { name: 'Proyecto INTENZA Color (*.intenza)', extensions: ['intenza'] },
        { name: 'Proyecto GradeSplit clásico (*.gradesplit)', extensions: ['gradesplit'] },
      ],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    try {
      fs.writeFileSync(res.filePath, options.json, 'utf-8');
      return { canceled: false, filePath: res.filePath };
    } catch (err) {
      return {
        canceled: false,
        error: err instanceof Error ? err.message : 'Error guardando proyecto.',
      };
    }
  }
);

ipcMain.handle('project:open', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Abrir proyecto INTENZA Color',
    defaultPath: lastExportDir || app.getPath('documents'),
    properties: ['openFile'],
    filters: [
      { name: 'Proyectos INTENZA / GradeSplit (*.intenza, *.gradesplit)', extensions: ['intenza', 'gradesplit'] },
    ],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  try {
    const fp = res.filePaths[0];
    const stat = fs.statSync(fp);
    if (!stat.isFile() || stat.size > MAX_PROJECT_BYTES) return null;
    const json = fs.readFileSync(fp, 'utf-8');
    return { filePath: fp, name: path.basename(fp), json };
  } catch {
    return null;
  }
});

// Atomic periodic session autosave in userData/autosave/session_autosave.intenza
ipcMain.handle('session:writeAutosave', async (_event, json: string) => {
  if (typeof json !== 'string' || Buffer.byteLength(json, 'utf-8') > MAX_PROJECT_BYTES) {
    return { ok: false, error: 'Autosave excede el límite seguro de 16 MB.' };
  }
  try {
    const target = getSessionAutosaveFilePath();
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, json, 'utf-8');
    fs.renameSync(tmp, target);
    return { ok: true, savedAt: new Date().toISOString() };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Error escribiendo autosave.' };
  }
});

ipcMain.handle('session:readAutosave', async () => {
  try {
    const target = getSessionAutosaveFilePath();
    if (!fs.existsSync(target)) return { ok: true, json: null, savedAt: null };
    const stat = fs.statSync(target);
    if (!stat.isFile() || stat.size > MAX_PROJECT_BYTES) return { ok: true, json: null, savedAt: null };
    const json = fs.readFileSync(target, 'utf-8');
    return { ok: true, json, savedAt: stat.mtime.toISOString() };
  } catch (err) {
    return { ok: false, json: null, savedAt: null, error: err instanceof Error ? err.message : 'Error leyendo autosave.' };
  }
});

ipcMain.handle('session:clearAutosave', async () => {
  try {
    const target = getSessionAutosaveFilePath();
    if (fs.existsSync(target)) fs.unlinkSync(target);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('app:getMigrationStatus', async () => {
  return (
    cachedMigrationResult ?? {
      ok: true,
      migratedFromLegacy: false,
      legacyDir: null,
      currentDir: app.getPath('userData'),
      copiedItems: [],
    }
  );
});

// Scan installed .cube LUT library on this PC (DaVinci Resolve LUT root + optional extra dirs)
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

// Helper: Detect camera brand/model & exact Log color space from ffprobe metadata + filename
// Sony writes the real picture profile into a sidecar "<clip>M01.XML" (the MP4 itself only says "XAVC").
function readSonySidecar(filePath: string): { gamma?: string; primaries?: string; model?: string } | null {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  for (const name of [`${base}M01.XML`, `${base}M01.xml`]) {
    const p = path.join(dir, name);
    try {
      if (!fs.existsSync(p)) continue;
      const xml = fs.readFileSync(p, 'utf-8').slice(0, 64 * 1024);
      return {
        gamma: xml.match(/CaptureGammaEquation"\s+value="([^"]+)"/)?.[1],
        primaries: xml.match(/CaptureColorPrimaries"\s+value="([^"]+)"/)?.[1],
        model: xml.match(/modelName="([^"]+)"/)?.[1],
      };
    } catch {
      return null;
    }
  }
  return null;
}

function detectCameraFromProbe(
  filePath: string,
  parsed: any
): { detectedCamera?: string; detectedInputSpace?: string; cameraLutHint?: string } {
  const sony = readSonySidecar(filePath);
  if (sony?.gamma) {
    const model = sony.model ? `Sony ${sony.model}` : 'Sony';
    if (/s-?log3/i.test(sony.gamma)) {
      const gamut = /cine/i.test(sony.primaries || '') ? 'S-Gamut3.Cine' : sony.primaries || 'S-Gamut3';
      return { detectedCamera: `${model} (S-Log3 / ${gamut})`, detectedInputSpace: 'slog3', cameraLutHint: 'sony' };
    }
    if (/s-?log2/i.test(sony.gamma)) {
      return { detectedCamera: `${model} (S-Log2)`, detectedInputSpace: 'generic_log', cameraLutHint: 'sony' };
    }
    if (/hlg|bt2100|2100/i.test(sony.gamma)) {
      return { detectedCamera: `${model} (HLG)`, cameraLutHint: 'sony' }; // no HLG input profile: leave space to the user
    }
    // S-Cinetone / Rec.709 / Still: already display-referred, must NOT be treated as Log
    return { detectedCamera: `${model} (${sony.gamma})`, detectedInputSpace: 'rec709', cameraLutHint: 'sony' };
  }
  const fmtTags = parsed?.format?.tags ?? {};
  const stream = parsed?.streams?.[0] ?? {};
  const stTags = stream?.tags ?? {};
  const blob = [
    path.basename(filePath),
    fmtTags.make,
    fmtTags.model,
    fmtTags['com.apple.quicktime.make'],
    fmtTags['com.apple.quicktime.model'],
    fmtTags.encoder,
    fmtTags.comment,
    fmtTags.title,
    fmtTags.major_brand, // e.g. "XAVC" on Sony bodies whose files are just named C0001.MP4
    fmtTags.compatible_brands,
    stTags.handler_name,
    stTags.encoder,
    stream.color_primaries,
    stream.color_transfer,
    stream.pix_fmt,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const is10Bit = /10le|10be|12le|422|prores/i.test(String(stream.pix_fmt || ''));
  const isFlatTransfer = /log|arib-std-b67|smpte2084|bt2020/i.test(String(stream.color_transfer || ''));

  if (/\bdji\b|dji_|mavic|osmo|pocket|air\s?3|mini\s?4|inspire|ronin/i.test(blob)) {
    // Modern DJI consumer/prosumer (Pocket 3, Action, Mini 4, Air 3, Mavic 3) uses gentle D-Log M;
    // only Inspire / Ronin 4D explicitly use full 10-stop D-Log D-Gamut!
    const isFullCineDlog = /inspire|ronin|d-gamut|dgamut/i.test(blob);
    return {
      detectedCamera: isFullCineDlog ? 'DJI Cine (D-Log)' : 'DJI (D-Log M)',
      detectedInputSpace: isFullCineDlog ? 'dlog' : 'dlog_m',
      cameraLutHint: 'dji',
    };
  }
  if (/sony|ilce|ilme|fx3|fx6|fx30|a7s|a7iv|venice|xavc|s-log|slog/i.test(blob)) {
    return {
      detectedCamera: 'Sony Cinema / Alpha (S-Log3)',
      detectedInputSpace: is10Bit || isFlatTransfer || /slog/i.test(blob) ? 'slog3' : 'slog3',
      cameraLutHint: 'sony',
    };
  }
  if (/blackmagic|bmd|bmpcc|ursa|pyxis|pocket\s?[46]k|braw/i.test(blob)) {
    return {
      detectedCamera: 'Blackmagic Design (Film Gen 5)',
      detectedInputSpace: 'bmdfilm5',
      cameraLutHint: 'blackmagic',
    };
  }
  if (/arri|alexa|amira|logc/i.test(blob)) {
    const isLog4 = /alexa\s?35|logc4/i.test(blob);
    return {
      detectedCamera: isLog4 ? 'ARRI Alexa 35 (LogC4)' : 'ARRI Alexa (LogC3)',
      detectedInputSpace: isLog4 ? 'logc4' : 'logc3',
      cameraLutHint: 'alexa',
    };
  }
  if (/canon|eos|c70|c300|c500|r5\s?c|clog|c-log/i.test(blob)) {
    return {
      detectedCamera: 'Canon Cinema / EOS (C-Log3)',
      detectedInputSpace: 'clog3',
      cameraLutHint: 'canon',
    };
  }
  if (/panasonic|lumix|gh[567]|s5|s1h|varicam|v-log|vlog/i.test(blob)) {
    return {
      detectedCamera: 'Panasonic Lumix (V-Log)',
      detectedInputSpace: 'vlog',
      cameraLutHint: 'panasonic',
    };
  }
  if (/\bred\b|komodo|v-raptor|r3d|redlog/i.test(blob)) {
    return {
      detectedCamera: 'RED Cinema (Log3G10)',
      detectedInputSpace: 'redlog3g10',
      cameraLutHint: 'red',
    };
  }
  if (/apple|iphone|prores/i.test(blob) && (is10Bit || isFlatTransfer || /apple\s?log/i.test(blob))) {
    return {
      detectedCamera: 'Apple iPhone Pro (Apple Log)',
      detectedInputSpace: 'applelog',
      cameraLutHint: 'rec.709',
    };
  }
  return {};
}

// Helper: Probe cinema video via ffprobe (supports ProRes, MXF, 10-bit H.265/XAVC, MOV, MP4)
const videoColorMetaCache = new Map<string, { inMatrix: string; inRange?: 'tv' | 'pc' }>();
const ffmpegBinCache: Partial<Record<'ffmpeg' | 'ffprobe', string>> = {};

function resolveFfmpegBinary(tool: 'ffmpeg' | 'ffprobe'): string {
  if (ffmpegBinCache[tool]) return ffmpegBinCache[tool]!;
  const candidates: string[] = [...getPlatformFfmpegCandidates(tool, process.platform)];
  if (process.platform === 'win32') {
    const exeName = `${tool}.exe`;
    const localAppData = process.env.LOCALAPPDATA || '';
    // Scan WinGet Gyan.FFmpeg package dir if Links isn't present
    const wingetPkgs = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    if (localAppData && fs.existsSync(wingetPkgs)) {
      try {
        for (const pkg of fs.readdirSync(wingetPkgs)) {
          if (!/ffmpeg/i.test(pkg)) continue;
          const pkgDir = path.join(wingetPkgs, pkg);
          const direct = path.join(pkgDir, 'bin', exeName);
          if (fs.existsSync(direct)) candidates.unshift(direct);
          for (const sub of fs.readdirSync(pkgDir)) {
            const nested = path.join(pkgDir, sub, 'bin', exeName);
            if (fs.existsSync(nested)) candidates.unshift(nested);
          }
        }
      } catch {
        // ignore scan errors
      }
    }
  }
  const found = candidates.find((c) => c && path.isAbsolute(c) && fs.existsSync(c));
  if (found) {
    ffmpegBinCache[tool] = found;
    return found;
  }
  ffmpegBinCache[tool] = tool;
  return tool;
}

function resolveFfmpegColorMeta(stream: Record<string, unknown>): { inMatrix: string; inRange?: 'tv' | 'pc' } {
  const cs = String(stream.color_space || '').toLowerCase();
  const cr = String(stream.color_range || '').toLowerCase();
  const w = Number(stream.width) || 0;
  const h = Number(stream.height) || 0;

  let inMatrix = 'bt709';
  if (cs.includes('2020')) inMatrix = 'bt2020';
  else if (cs.includes('470bg') || cs.includes('601') || cs.includes('170m')) inMatrix = 'bt601';
  else if (cs.includes('709')) inMatrix = 'bt709';
  else if (w > 0 && h > 0 && w < 1000 && h < 600) inMatrix = 'bt601';

  const inRange: 'tv' | 'pc' | undefined =
    cr === 'pc' || cr === 'jpeg' || cr === 'full'
      ? 'pc'
      : cr === 'tv' || cr === 'mpeg' || cr === 'limited'
        ? 'tv'
        : undefined;

  return { inMatrix, inRange };
}

function probeVideoWithFfprobe(filePath: string): Promise<{
  ok: boolean;
  duration?: number;
  width?: number;
  height?: number;
  codec?: string;
  pixFmt?: string;
  colorSpace?: string;
  colorRange?: string;
  isProFormat?: boolean;
  detectedCamera?: string;
  detectedInputSpace?: string;
  cameraLutHint?: string;
}> {
  return new Promise((resolve) => {
    execFile(
      resolveFfmpegBinary('ffprobe'),
      [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        '-select_streams', 'v:0',
        filePath,
      ],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({ ok: false });
          return;
        }
        try {
          const parsed = JSON.parse(stdout);
          const stream = parsed.streams?.[0] ?? {};
          const format = parsed.format ?? {};
          const codec = String(stream.codec_name || '').toLowerCase();
          const pixFmt = String(stream.pix_fmt || '').toLowerCase();
          const profile = String(stream.profile || '').toLowerCase();
          const bitsRaw = Number(stream.bits_per_raw_sample) || 8;
          const ext = path.extname(filePath).toLowerCase();
          const duration = parseFloat(stream.duration || format.duration || '0') || 0;
          const is10BitOrPro =
            bitsRaw >= 10 ||
            /prores|dnxhd|dnxhr|hevc|h265|mxf|raw|cfhd|v210|r210/i.test(codec) ||
            /10le|10be|12le|12be|16le|422|444|p010/i.test(pixFmt) ||
            /10|4:2:2|4:4:4/i.test(profile) ||
            ext === '.mxf' ||
            ext === '.mkv' ||
            ext === '.avi' ||
            ext === '.mts';
          const cam = detectCameraFromProbe(filePath, parsed);
          videoColorMetaCache.set(filePath, resolveFfmpegColorMeta(stream));
          resolve({
            ok: true,
            duration,
            width: Number(stream.width) || undefined,
            height: Number(stream.height) || undefined,
            codec: codec || undefined,
            pixFmt: pixFmt || undefined,
            colorSpace: stream.color_space ? String(stream.color_space) : undefined,
            colorRange: stream.color_range ? String(stream.color_range) : undefined,
            isProFormat: is10BitOrPro,
            ...cam,
          });
        } catch {
          resolve({ ok: false });
        }
      }
    );
  });
}

// Direct video file picker (MP4, MOV, ProRes, MXF, 10-bit XAVC/HEVC, MKV, WebM)
ipcMain.handle('dialog:openVideo', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Abrir clip de video (MP4, MOV, ProRes, MXF, 10-bit)',
    defaultPath: lastOpenDir || app.getPath('videos'),
    properties: ['openFile'],
    filters: [
      {
        name: 'Videos Pro y Estándar (MP4, MOV, MXF, MKV, WebM)',
        extensions: ['mp4', 'mov', 'mxf', 'mkv', 'webm', 'm4v', 'avi', 'mts'],
      },
      { name: 'Todos los archivos', extensions: ['*'] },
    ],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const fp = res.filePaths[0];
  lastOpenDir = path.dirname(fp);
  try {
    const stat = fs.statSync(fp);
    const probe = await probeVideoWithFfprobe(fp);
    return {
      filePath: fp,
      name: path.basename(fp),
      mediaUrl: `gradesplit-media://local?path=${encodeURIComponent(fp)}`,
      size: stat.size,
      duration: probe.duration,
      codec: probe.codec,
      pixFmt: probe.pixFmt,
      isProFormat: probe.isProFormat,
      detectedCamera: probe.detectedCamera,
      detectedInputSpace: probe.detectedInputSpace,
      cameraLutHint: probe.cameraLutHint,
    };
  } catch {
    return null;
  }
});

ipcMain.handle('video:probeFfmpeg', async (_event, filePath: string) => {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false };
  return probeVideoWithFfprobe(filePath);
});

// Direct video loader by exact disk path (used by GradeSplit Live Bridge to auto-load the active DaVinci clip!)
ipcMain.handle('video:openByPath', async (_event, filePath: string) => {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    const probe = await probeVideoWithFfprobe(filePath);
    return {
      filePath,
      name: path.basename(filePath),
      mediaUrl: `gradesplit-media://local?path=${encodeURIComponent(filePath)}`,
      size: stat.size,
      duration: probe.duration,
      codec: probe.codec,
      pixFmt: probe.pixFmt,
      isProFormat: probe.isProFormat,
      detectedCamera: probe.detectedCamera,
      detectedInputSpace: probe.detectedInputSpace,
      cameraLutHint: probe.cameraLutHint,
    };
  } catch {
    return null;
  }
});

// Extract lossless PNG frame from ANY ProRes / MXF / 10-bit H.265 / MOV clip via FFmpeg pipe
ipcMain.handle(
  'video:extractFrameFfmpeg',
  async (_event, options: { filePath: string; timeSec: number; maxWidth?: number }) => {
    const { filePath, timeSec } = options || {};
    const safeMaxWidth = Math.max(160, Math.min(8192, Math.round(Number(options?.maxWidth) || 1600)));
    if (!isSafeLocalPath(filePath) || !VIDEO_MEDIA_RE.test(filePath) || !fs.existsSync(filePath)) {
      return { ok: false, error: 'Archivo de video no encontrado.' };
    }
    try {
      if (!fs.statSync(filePath).isFile()) {
        return { ok: false, error: 'Ruta de video no válida.' };
      }
    } catch {
      return { ok: false, error: 'Archivo de video inaccesible.' };
    }
    let colorMeta = videoColorMetaCache.get(filePath);
    if (!colorMeta) {
      await probeVideoWithFfprobe(filePath);
      colorMeta = videoColorMetaCache.get(filePath) ?? { inMatrix: 'bt709' };
    }
    const rangeClause = colorMeta.inRange ? `:in_range=${colorMeta.inRange}` : '';
    return new Promise((resolve) => {
      const t = Math.max(0, Number(timeSec) || 0).toFixed(3);
      const args = [
        '-ss', t,
        '-i', filePath,
        '-frames:v', '1',
        // accurate_rnd + full-res chroma + explicit YUV->RGB matrix/range (matches DaVinci Resolve BT.709 decoder!)
        '-vf', `scale='min(${safeMaxWidth},iw)':-2:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp:in_color_matrix=${colorMeta.inMatrix}:out_color_matrix=bt709${rangeClause}:out_range=full`,
        '-f', 'image2pipe',
        '-vcodec', 'png',
        'pipe:1',
      ];
      const proc = spawn(resolveFfmpegBinary('ffmpeg'), args, { windowsHide: true });
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let errMsg = '';
      let settled = false;
      const finish = (res: { ok: boolean; bytes?: Uint8Array; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => {
        try { proc.kill(); } catch { /* ignore */ }
        finish({ ok: false, error: 'Tiempo de espera agotado extrayendo cuadro.' });
      }, 15000);

      proc.stdout.on('data', (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_FFMPEG_FRAME_BYTES) {
          try { proc.kill(); } catch { /* ignore */ }
          finish({ ok: false, error: 'Cuadro excedió el límite de memoria seguro.' });
          return;
        }
        chunks.push(chunk);
      });
      proc.stderr.on('data', (d: Buffer) => {
        if (errMsg.length < 400) errMsg += d.toString();
      });
      proc.on('error', () => {
        finish({ ok: false, error: 'FFmpeg no disponible en este equipo.' });
      });
      proc.on('close', (code) => {
        if (settled) return;
        const buf = Buffer.concat(chunks);
        if (code === 0 && buf.length > 64) {
          finish({
            ok: true,
            bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          });
        } else {
          finish({ ok: false, error: 'No se pudo decodificar este cuadro con FFmpeg.' });
        }
      });
    });
  }
);

// Stage 3: Export graded Rec.709 video directly via FFmpeg using the exact 65^3 tetrahedral .cube LUT
let activeVideoExportProc: ReturnType<typeof spawn> | null = null;
let activeProxyBuildProc: ReturnType<typeof spawn> | null = null;

// Fast cached 8-bit H.264 preview proxy for smooth 30/60 FPS playback of 10-bit / ProRes / C-Log3 / XAVC clips!
ipcMain.handle('video:buildPreviewProxy', async (_event, filePath: string) => {
  if (!isSafeLocalPath(filePath) || !VIDEO_MEDIA_RE.test(filePath) || !fs.existsSync(filePath)) {
    return { ok: false, error: 'Archivo de video no encontrado.' };
  }
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { ok: false, error: 'Ruta de video no válida.' };

    const proxyDir = path.join(app.getPath('temp'), 'intenza_video_proxies');
    fs.mkdirSync(proxyDir, { recursive: true });
    const hash = crypto
      .createHash('sha1')
      .update(`${filePath}|${stat.size}|${Math.round(stat.mtimeMs)}|av2`)
      .digest('hex')
      .slice(0, 16);
    const proxyPath = path.join(proxyDir, `proxy_${hash}.mp4`);

    if (fs.existsSync(proxyPath) && fs.statSync(proxyPath).size > 2048) {
      return {
        ok: true,
        proxyPath,
        mediaUrl: `gradesplit-media://local?path=${encodeURIComponent(proxyPath)}`,
        cached: true,
      };
    }

    if (activeProxyBuildProc) {
      try { activeProxyBuildProc.kill('SIGTERM'); } catch { /* ignore */ }
      activeProxyBuildProc = null;
    }

    let colorMeta = videoColorMetaCache.get(filePath);
    if (!colorMeta) {
      await probeVideoWithFfprobe(filePath);
      colorMeta = videoColorMetaCache.get(filePath) ?? { inMatrix: 'bt709' };
    }
    const rangeClause = colorMeta.inRange ? `:in_range=${colorMeta.inRange}` : '';
    const tmpProxy = `${proxyPath}.part.mp4`;
    const args = [
      '-y',
      '-i', filePath,
      '-vf', `scale='min(1280,iw)':-2:flags=fast_bilinear:in_color_matrix=${colorMeta.inMatrix}:out_color_matrix=bt709${rangeClause}:out_range=tv,format=yuv420p`,
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '23',
      '-g', '24',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      tmpProxy,
    ];

    return await new Promise((resolve) => {
      const proc = spawn(resolveFfmpegBinary('ffmpeg'), args, { windowsHide: true });
      activeProxyBuildProc = proc;
      let settled = false;
      const done = (res: { ok: boolean; proxyPath?: string; mediaUrl?: string; cached?: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (activeProxyBuildProc === proc) activeProxyBuildProc = null;
        resolve(res);
      };
      const timer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch { /* ignore */ }
        try { if (fs.existsSync(tmpProxy)) fs.unlinkSync(tmpProxy); } catch { /* ignore */ }
        done({ ok: false, error: 'El proxy excedió el tiempo de generación.' });
      }, 60000);

      proc.on('error', () => {
        done({ ok: false, error: 'FFmpeg no disponible para generar proxy de reproducción.' });
      });
      proc.on('close', (code) => {
        if (code === 0 && fs.existsSync(tmpProxy) && fs.statSync(tmpProxy).size > 1024) {
          try {
            fs.renameSync(tmpProxy, proxyPath);
            done({
              ok: true,
              proxyPath,
              mediaUrl: `gradesplit-media://local?path=${encodeURIComponent(proxyPath)}`,
              cached: false,
            });
            return;
          } catch {
            // fallback
          }
        }
        try { if (fs.existsSync(tmpProxy)) fs.unlinkSync(tmpProxy); } catch { /* ignore */ }
        done({ ok: false, error: 'No se pudo generar el proxy de reproducción.' });
      });
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Error creando proxy.' };
  }
});

function escapeFfmpegFilterPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

ipcMain.handle('video:cancelExport', async () => {
  if (activeVideoExportProc) {
    try {
      activeVideoExportProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    activeVideoExportProc = null;
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle(
  'video:exportGradedFfmpeg',
  async (
    _event,
    options: {
      sourcePath: string;
      cubeText: string;
      defaultName: string;
      codec: 'h264' | 'hevc' | 'prores_422_hq';
      container: 'mp4' | 'mov';
      quality: 'master' | 'high' | 'web';
      bitrateMbps?: number;
      keepAudio?: boolean;
      trimStartSec?: number;
      trimEndSec?: number;
    }
  ) => {
    if (!mainWindow) return { ok: false, canceled: true };
    if (!isSafeLocalPath(options?.sourcePath) || !VIDEO_MEDIA_RE.test(options.sourcePath) || !fs.existsSync(options.sourcePath)) {
      return { ok: false, error: 'El archivo de video original no se encontró en disco.' };
    }
    if (typeof options.cubeText !== 'string' || Buffer.byteLength(options.cubeText, 'utf-8') > MAX_LUT_BYTES) {
      return { ok: false, error: 'LUT .cube inválida o excede el tamaño máximo permitido.' };
    }
    if (activeVideoExportProc) {
      return { ok: false, error: 'Ya hay una exportación de video en curso.' };
    }
    const safeBitrateMbps =
      typeof options.bitrateMbps === 'number' && Number.isFinite(options.bitrateMbps) && options.bitrateMbps > 0
        ? Math.max(1, Math.min(500, Math.round(options.bitrateMbps)))
        : 0;

    const ext = options.codec === 'prores_422_hq' ? 'mov' : options.container;
    const baseName = String(options.defaultName || 'INTENZA_Graded').replace(/[<>:"/\\|?*]+/g, '_');
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar video gradado Rec.709 (FFmpeg)',
      defaultPath: path.join(lastExportDir || path.dirname(options.sourcePath), `${baseName}.${ext}`),
      filters: [
        ext === 'mov'
          ? { name: 'QuickTime Video (.mov)', extensions: ['mov'] }
          : { name: 'MPEG-4 Video (.mp4)', extensions: ['mp4'] },
      ],
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, canceled: true };
    }
    const outputPath = saveRes.filePath;
    lastExportDir = path.dirname(outputPath);

    const probe = await probeVideoWithFfprobe(options.sourcePath);
    const fullDuration = Math.max(0.1, probe.duration || 0.1);
    const trimStart =
      typeof options.trimStartSec === 'number' && Number.isFinite(options.trimStartSec) && options.trimStartSec > 0
        ? Math.min(fullDuration - 0.1, options.trimStartSec)
        : 0;
    const trimEnd =
      typeof options.trimEndSec === 'number' && Number.isFinite(options.trimEndSec) && options.trimEndSec > trimStart + 0.08
        ? Math.min(fullDuration, options.trimEndSec)
        : fullDuration;
    const hasTrim = trimStart > 0.02 || trimEnd < fullDuration - 0.05;
    const durationSec = Math.max(0.1, trimEnd - trimStart);
    const meta = videoColorMetaCache.get(options.sourcePath);

    const tmpCube = path.join(
      app.getPath('temp'),
      `intenza_export_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.cube`
    );
    fs.writeFileSync(tmpCube, options.cubeText, 'utf-8');

    const escapedCube = escapeFfmpegFilterPath(tmpCube);
    const vfParts: string[] = [];
    if (meta?.inMatrix) {
      const rangeStr = meta.inRange ? `:in_range=${meta.inRange}` : '';
      vfParts.push(`scale=in_color_matrix=${meta.inMatrix}${rangeStr}:out_color_matrix=bt709:out_range=pc:flags=accurate_rnd+full_chroma_int`);
    }
    vfParts.push(`format=rgb48le`, `lut3d=file='${escapedCube}':interp=tetrahedral`);

    const args: string[] = ['-y'];
    if (hasTrim) {
      args.push('-ss', trimStart.toFixed(3), '-t', durationSec.toFixed(3));
    }
    args.push('-i', options.sourcePath, '-vf', vfParts.join(','));

    if (options.codec === 'prores_422_hq') {
      args.push('-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le');
    } else if (options.codec === 'hevc') {
      const crf = options.quality === 'master' ? '16' : options.quality === 'high' ? '20' : '24';
      args.push('-c:v', 'libx265', '-preset', 'medium', '-pix_fmt', 'yuv420p');
      if (safeBitrateMbps > 0) {
        args.push('-b:v', `${safeBitrateMbps}M`, '-maxrate', `${Math.round(safeBitrateMbps * 1.3)}M`, '-bufsize', `${safeBitrateMbps * 2}M`);
      } else {
        args.push('-crf', crf);
      }
      if (ext === 'mp4') args.push('-tag:v', 'hvc1');
    } else {
      const crf = options.quality === 'master' ? '14' : options.quality === 'high' ? '18' : '22';
      args.push('-c:v', 'libx264', '-preset', 'medium', '-profile:v', 'high', '-pix_fmt', 'yuv420p');
      if (safeBitrateMbps > 0) {
        args.push('-b:v', `${safeBitrateMbps}M`, '-maxrate', `${Math.round(safeBitrateMbps * 1.3)}M`, '-bufsize', `${safeBitrateMbps * 2}M`);
      } else {
        args.push('-crf', crf);
      }
    }

    // Tag Rec.709 colorimetry cleanly so players & NLEs interpret gamma/primaries accurately
    args.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709');
    if (ext === 'mp4') args.push('-movflags', '+faststart');

    if (options.keepAudio !== false) {
      if (options.codec === 'prores_422_hq') {
        args.push('-c:a', 'pcm_s16le');
      } else {
        args.push('-c:a', 'aac', '-b:a', '256k');
      }
    } else {
      args.push('-an');
    }

    args.push('-progress', 'pipe:1', '-nostats', outputPath);

    return new Promise((resolve) => {
      const proc = spawn(resolveFfmpegBinary('ffmpeg'), args, { windowsHide: true });
      activeVideoExportProc = proc;
      let stderrTail = '';
      let progressBuf = '';

      const sendProgress = (pct: number, speed?: string) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('video:exportProgress', {
            percent: Math.max(0, Math.min(100, pct)),
            speed: speed || '',
          });
        }
      };

      proc.stdout.on('data', (chunk: Buffer) => {
        progressBuf += chunk.toString('utf-8');
        const lines = progressBuf.split(/\r?\n/);
        progressBuf = lines.pop() ?? '';
        let outTimeUs: number | null = null;
        let speedStr = '';
        for (const line of lines) {
          if (line.startsWith('out_time_us=')) {
            const v = parseInt(line.slice('out_time_us='.length), 10);
            if (Number.isFinite(v) && v >= 0) outTimeUs = v;
          } else if (line.startsWith('speed=')) {
            speedStr = line.slice('speed='.length).trim();
          }
        }
        if (outTimeUs !== null) {
          const pct = Math.min(99, Math.round(((outTimeUs / 1e6) / durationSec) * 100));
          sendProgress(pct, speedStr);
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-900);
      });

      const cleanupTmp = () => {
        activeVideoExportProc = null;
        try {
          if (fs.existsSync(tmpCube)) fs.unlinkSync(tmpCube);
        } catch {
          // ignore
        }
      };

      proc.on('error', () => {
        cleanupTmp();
        resolve({ ok: false, error: 'FFmpeg no está instalado o no se encuentra en PATH.' });
      });

      proc.on('close', (code, signal) => {
        cleanupTmp();
        if (signal === 'SIGTERM' || signal === 'SIGKILL') {
          try {
            if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
          } catch {
            // ignore
          }
          resolve({ ok: false, canceled: true });
          return;
        }
        if (code === 0 && fs.existsSync(outputPath)) {
          sendProgress(100, 'done');
          resolve({ ok: true, filePath: outputPath });
        } else {
          resolve({
            ok: false,
            error: `FFmpeg finalizó con código ${code}. ${stderrTail.split(/\r?\n/).filter(Boolean).slice(-2).join(' ')}`,
          });
        }
      });
    });
  }
);

// 1-Click Auto-Install PowerGrade script into DaVinci Resolve's native Workspace -> Scripts -> Utility menu!
ipcMain.handle(
  'davinci:installScript',
  async (_event, options: { fileName: string; scriptContent: string }) => {
    try {
      const utilCandidates = getPlatformResolveConfig(process.platform).utilityScriptsDirCandidates;
      const scriptsDir =
        utilCandidates[utilCandidates.length - 1] ||
        path.join(
          app.getPath('appData'),
          'Blackmagic Design',
          'DaVinci Resolve',
          'Support',
          'Fusion',
          'Scripts',
          'Utility'
        );
      if (!fs.existsSync(scriptsDir)) {
        fs.mkdirSync(scriptsDir, { recursive: true });
      }
      const safeName = path.basename(String(options.fileName || '')).replace(/[<>:"/\\|?*]+/g, '_');
      const finalName = safeName.toLowerCase().endsWith('.py') ? safeName : `${safeName}.py`;
      // shortcut: the script text still comes from the renderer (generator lives in src/engine); we only accept
      // GradeSplit's own PowerGrade scripts in its own name space. Move the generator to main if the UI ever loads remote content.
      if (!/^GradeSplit_[A-Za-z0-9_\-]+\.py$/.test(finalName) || !String(options.scriptContent || '').includes('GradeSplit -> DaVinci Resolve PowerGrade Studio')) {
        return { ok: false, error: 'Script no reconocido como paquete de GradeSplit.' };
      }
      const fullPath = path.join(scriptsDir, finalName);
      fs.writeFileSync(fullPath, options.scriptContent, 'utf-8');
      return { ok: true, scriptPath: fullPath };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo instalar el script en DaVinci Resolve.',
      };
    }
  }
);

// GradeSplit Live Bridge IPC (bidirectional DaVinci Resolve 21.x integration)
ipcMain.handle('davinci:bridgeStatus', async () => {
  return getDaVinciBridgeStatus();
});

ipcMain.handle('davinci:bridgeSendGrade', async (_event, req: DaVinciBridgeSendRequest) => {
  return sendGradeToDaVinci(req);
});

ipcMain.handle(
  'davinci:bridgeRestoreVersion',
  async (_event, options: { versionName?: string; resetAll?: boolean }) => {
    return restoreDaVinciVersion(options);
  }
);

ipcMain.handle('davinci:bridgeCaptureTemplate', async () => {
  return captureDaVinci10NodeTemplate();
});

ipcMain.handle('davinci:bridgeExportCurrentFrame', async () => {
  return exportDaVinciCurrentFrameForParity();
});

ipcMain.handle('davinci:timelineFrames', async (_event, start: number, count: number) => readTimelineFrames(start, count));
ipcMain.handle('davinci:listPowerGrades', async () => listDaVinciPowerGrades());
ipcMain.handle('davinci:applyPowerGradeToItem', async (_event, options: { itemId: string; drxPath: string; versionName: string }) =>
  applyPowerGradeToItem(options)
);
ipcMain.handle(
  'davinci:applyLutToItem',
  async (
    _event,
    options: { itemId: string; lutName: string; cubeText: string; versionName: string; nodeLabel?: string }
  ) => applyLutToTimelineItem(options)
);
ipcMain.handle(
  'davinci:applyModularToItem',
  async (
    _event,
    options: {
      itemId: string;
      gradeName: string;
      versionName: string;
      nodes: DaVinciBridgeSendRequest['nodes'];
      filesToWrite: Array<{ fileName: string; text: string }>;
    }
  ) => applyModularGradeToTimelineItem(options)
);

ipcMain.handle('davinci:bridgeHistory', async () => {
  return readSyncHistory();
});

// ============================================================================
// STAGE 5: NATIVE OFFLINE 16-BIT LIBRAW DECODER & PREVIEW CACHE IPC
// ============================================================================

function findRawDecoderExe(): string | null {
  const binName = getPlatformRawBinaryName(process.platform);
  const candidates = [
    path.join(process.resourcesPath || '', 'raw', binName),
    path.join(app.getAppPath(), 'raw', 'build', binName),
    path.resolve(__dirname, '..', 'raw', 'build', binName),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function getRawPreviewCacheDir(): string {
  const dir = path.join(app.getPath('userData'), 'raw_preview_cache');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    // ignore
  }
  return dir;
}

function makeRawCacheKey(filePath: string, stat: fs.Stats): string {
  return crypto
    .createHash('sha1')
    .update(`${filePath}|${stat.size}|${Math.round(stat.mtimeMs)}`)
    .digest('hex');
}

function execRawDecoderJson(exePath: string, args: string[], timeoutMs = 45000): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    execFile(
      exePath,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const text = String(stdout || '').trim();
        if (text) {
          try {
            const parsed = JSON.parse(text.split(/\r?\n/).pop() || text) as Record<string, unknown>;
            resolve(parsed);
            return;
          } catch {
            // fall through to error
          }
        }
        resolve({
          ok: false,
          error: (stderr || err?.message || 'Error ejecutando decodificador LibRaw.').trim(),
        });
      }
    );
  });
}

ipcMain.handle('raw:info', async () => {
  const exe = findRawDecoderExe();
  if (!exe) {
    return {
      ok: false,
      available: false,
      error: `Binario ${getPlatformRawBinaryName(process.platform)} no encontrado.`,
    };
  }
  const res = await execRawDecoderJson(exe, ['version'], 6000);
  return {
    ok: Boolean(res.ok),
    available: Boolean(res.ok),
    librawVersion: typeof res.librawVersion === 'string' ? res.librawVersion : undefined,
    supportedCameras: typeof res.supportedCameras === 'number' ? res.supportedCameras : undefined,
    error: typeof res.error === 'string' ? res.error : undefined,
  };
});

ipcMain.handle('raw:probe', async (_event, filePath: string) => {
  if (!isSafeLocalPath(filePath) || !RAW_FILE_RE.test(filePath) || !fs.existsSync(filePath)) {
    return { ok: false, error: 'Archivo RAW no encontrado en disco.' };
  }
  const exe = findRawDecoderExe();
  if (!exe) {
    return { ok: false, error: 'Decodificador LibRaw no disponible en esta instalación.' };
  }
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { ok: false, error: 'La ruta RAW no corresponde a un archivo.' };
    }
    const cacheDir = getRawPreviewCacheDir();
    const key = makeRawCacheKey(filePath, stat);
    const metaCachePath = path.join(cacheDir, `${key}.json`);
    const thumbCachePath = path.join(cacheDir, `${key}.thumb`);

    if (fs.existsSync(metaCachePath)) {
      try {
        const cachedMeta = JSON.parse(fs.readFileSync(metaCachePath, 'utf-8'));
        const thumbBuf = fs.existsSync(thumbCachePath) ? fs.readFileSync(thumbCachePath) : null;
        return {
          ok: true,
          meta: cachedMeta.meta,
          thumbFormat: cachedMeta.thumbFormat || 'none',
          thumbBytes: thumbBuf
            ? new Uint8Array(thumbBuf.buffer, thumbBuf.byteOffset, thumbBuf.byteLength)
            : undefined,
          probeMs: 1,
          cached: true,
        };
      } catch {
        // cache corrupted -> regenerate cleanly
      }
    }

    const res = await execRawDecoderJson(exe, ['probe', filePath, '--thumb-out', thumbCachePath], 15000);
    if (!res.ok) {
      return { ok: false, error: String(res.error || 'No se pudo leer el archivo RAW.') };
    }

    const thumbFormat = (res.thumbFormat as 'jpeg' | 'bitmap' | 'none') || 'none';
    let thumbBytes: Uint8Array | undefined;
    if (thumbFormat !== 'none' && fs.existsSync(thumbCachePath)) {
      const tb = fs.readFileSync(thumbCachePath);
      thumbBytes = new Uint8Array(tb.buffer, tb.byteOffset, tb.byteLength);
    }

    const meta = {
      librawVersion: res.librawVersion,
      cameraMake: res.cameraMake || '',
      cameraModel: res.cameraModel || '',
      lensModel: res.lensModel || '',
      iso: Number(res.iso) || 0,
      shutterSec: Number(res.shutterSec) || 0,
      aperture: Number(res.aperture) || 0,
      focalLengthMm: Number(res.focalLengthMm) || 0,
      timestamp: Number(res.timestamp) || 0,
      width: Number(res.width) || 0,
      height: Number(res.height) || 0,
      rawWidth: Number(res.rawWidth) || 0,
      rawHeight: Number(res.rawHeight) || 0,
      cameraCropWidth: Number(res.cameraCropWidth) || 0,
      cameraCropHeight: Number(res.cameraCropHeight) || 0,
      flip: Number(res.flip) || 0,
      colors: Number(res.colors) || 3,
      cdesc: String(res.cdesc || 'RGBG'),
      isXTrans: Boolean(res.isXTrans),
      isDng: Boolean(res.isDng),
      bitDepth: Number(res.bitDepth) || 14,
      blackLevel: Number(res.blackLevel) || 0,
      whiteLevel: Number(res.whiteLevel) || 16383,
      clippedAnyChannelPct: Number(res.clippedAnyChannelPct) || 0,
      clippedAllChannelsPct: Number(res.clippedAllChannelsPct) || 0,
      recoverableHighlightsPct: Number(res.recoverableHighlightsPct) || 0,
      camMul: Array.isArray(res.camMul) ? res.camMul : [1, 1, 1, 1],
      preMul: Array.isArray(res.preMul) ? res.preMul : [1, 1, 1, 1],
    };

    try {
      fs.writeFileSync(metaCachePath, JSON.stringify({ meta, thumbFormat }), 'utf-8');
    } catch {
      // non-fatal cache write error
    }

    return {
      ok: true,
      meta,
      thumbFormat,
      thumbBytes,
      probeMs: Number(res.probeMs) || 0,
      cached: false,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Error analizando RAW.' };
  }
});

ipcMain.handle(
  'raw:develop',
  async (
    _event,
    options: {
      filePath: string;
      params: {
        wbMode: 'camera' | 'auto' | 'daylight' | 'custom';
        wbTemp: number;
        wbTint: number;
        exposureEv: number;
        highlightMode: 0 | 1 | 2 | 5;
        demosaic: 'linear' | 'ppg' | 'ahd' | 'dht' | 'aahd' | 'dcb';
        colorMatrix: 0 | 1 | 3;
        outputSpace: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
        denoiseThreshold: number;
        cropMode?: 'camera' | 'full';
        qualityMode: 'fast' | 'full';
        linearOutput?: boolean;
      };
    }
  ) => {
    const { filePath, params } = options || {};
    if (!isSafeLocalPath(filePath) || !RAW_FILE_RE.test(filePath) || !fs.existsSync(filePath)) {
      return { ok: false, error: 'Archivo RAW no encontrado en disco.' };
    }
    try {
      if (!fs.statSync(filePath).isFile()) {
        return { ok: false, error: 'La ruta RAW no corresponde a un archivo.' };
      }
    } catch {
      return { ok: false, error: 'Archivo RAW inaccesible.' };
    }
    const exe = findRawDecoderExe();
    if (!exe) {
      return { ok: false, error: 'Decodificador LibRaw no disponible en esta instalación.' };
    }

    const tmpOut = path.join(
      app.getPath('temp'),
      `intenza_raw_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.bin`
    );

    const args: string[] = [
      'develop',
      filePath,
      '--out',
      tmpOut,
      params.qualityMode === 'full' ? '--full' : '--half',
      '--bps',
      '16',
      '--wb',
      params.wbMode || 'camera',
      '--wb-temp',
      String(params.wbTemp ?? 0),
      '--wb-tint',
      String(params.wbTint ?? 0),
      '--exp',
      String(params.exposureEv ?? 0),
      '--highlight',
      String(params.highlightMode ?? 2),
      '--demosaic',
      params.demosaic || 'dht',
      '--color-matrix',
      String(params.colorMatrix ?? 1),
      '--output-space',
      params.outputSpace || 'srgb',
      '--gamma',
      params.linearOutput ? 'linear' : 'srgb',
      '--denoise',
      String(params.denoiseThreshold ?? 0),
      '--crop-mode',
      params.cropMode === 'full' ? 'full' : 'camera',
    ];

    try {
      const res = await execRawDecoderJson(exe, args, 60000);
      if (!res.ok || !fs.existsSync(tmpOut)) {
        return { ok: false, error: String(res.error || 'Error revelando datos RAW 16-bit.') };
      }

      const rawBuf = fs.readFileSync(tmpOut);
      if (rawBuf.byteLength < 24 || rawBuf.subarray(0, 8).toString('ascii') !== 'INTZRAW1') {
        return { ok: false, error: 'Buffer binario RAW inválido.' };
      }
      const width = rawBuf.readUInt32LE(8);
      const height = rawBuf.readUInt32LE(12);
      const bps = rawBuf.readUInt32LE(16);
      const pixelSlice = rawBuf.subarray(24);
      if (width <= 0 || height <= 0 || width * height > 120_000_000 || pixelSlice.byteLength < width * height * 6) {
        return { ok: false, error: 'Dimensiones o tamaño del buffer RAW 16-bit inválidos.' };
      }
      // Zero-copy Uint8Array view over the decoded buffer (avoids doubling ~145 MB RAM on 24 MP RAWs!)
      const rgb16Bytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset + 24, pixelSlice.byteLength);

      const meta = {
        librawVersion: res.librawVersion,
        cameraMake: res.cameraMake || '',
        cameraModel: res.cameraModel || '',
        lensModel: res.lensModel || '',
        iso: Number(res.iso) || 0,
        shutterSec: Number(res.shutterSec) || 0,
        aperture: Number(res.aperture) || 0,
        focalLengthMm: Number(res.focalLengthMm) || 0,
        timestamp: Number(res.timestamp) || 0,
        width: Number(res.width) || width,
        height: Number(res.height) || height,
        rawWidth: Number(res.rawWidth) || width,
        rawHeight: Number(res.rawHeight) || height,
        cameraCropWidth: Number(res.cameraCropWidth) || 0,
        cameraCropHeight: Number(res.cameraCropHeight) || 0,
        flip: Number(res.flip) || 0,
        colors: Number(res.colors) || 3,
        cdesc: String(res.cdesc || 'RGBG'),
        isXTrans: Boolean(res.isXTrans),
        isDng: Boolean(res.isDng),
        bitDepth: Number(res.bitDepth) || 14,
        blackLevel: Number(res.blackLevel) || 0,
        whiteLevel: Number(res.whiteLevel) || 16383,
        clippedAnyChannelPct: Number(res.clippedAnyChannelPct) || 0,
        clippedAllChannelsPct: Number(res.clippedAllChannelsPct) || 0,
        recoverableHighlightsPct: Number(res.recoverableHighlightsPct) || 0,
        camMul: Array.isArray(res.camMul) ? res.camMul : [1, 1, 1, 1],
        preMul: Array.isArray(res.preMul) ? res.preMul : [1, 1, 1, 1],
      };

      return {
        ok: true,
        meta,
        width,
        height,
        bps,
        rgb16Bytes,
        inputColorSpace: params.outputSpace || 'srgb',
        inputLinear: Boolean(params.linearOutput),
        decodeMs: Number(res.decodeMs) || 0,
        halfSize: Boolean(res.halfSize),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Error leyendo buffer RAW 16-bit.' };
    } finally {
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {
        // ignore cleanup error
      }
    }
  }
);

// ============================================================================
// PACK A (FASE A4): NON-DESTRUCTIVE `.intenza.json` PHOTO / RAW SIDECARS
// ============================================================================

const SIDECAR_ALLOWED_RE = /\.(png|jpe?g|webp|tiff?|cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw|mrw|3fr)$/i;

ipcMain.handle('photo:readSidecar', async (_event, photoPath: string) => {
  if (!isSafeLocalPath(photoPath) || !SIDECAR_ALLOWED_RE.test(photoPath)) {
    return { ok: false, found: false, error: 'Ruta de fotografía no válida.' };
  }
  const sidecarPath = `${photoPath}.intenza.json`;
  try {
    if (!fs.existsSync(sidecarPath)) {
      return { ok: true, found: false, sidecarPath };
    }
    const stat = fs.statSync(sidecarPath);
    if (!stat.isFile() || stat.size > MAX_SIDECAR_BYTES) {
      return { ok: false, found: false, sidecarPath, error: 'Sidecar inválido o excede 2 MB.' };
    }
    const raw = fs.readFileSync(sidecarPath, 'utf-8');
    const parsed = stripDangerousJsonKeys(JSON.parse(raw));
    return { ok: true, found: true, sidecarPath, data: parsed };
  } catch (err) {
    return {
      ok: false,
      found: false,
      sidecarPath,
      error: err instanceof Error ? err.message : 'Error leyendo sidecar .intenza.json.',
    };
  }
});

ipcMain.handle(
  'photo:writeSidecar',
  async (_event, options: { photoPath: string; data: unknown }) => {
    const { photoPath, data } = options || {};
    if (!isSafeLocalPath(photoPath) || !SIDECAR_ALLOWED_RE.test(photoPath) || !fs.existsSync(photoPath)) {
      return { ok: false, error: 'La fotografía origen no existe en disco.' };
    }
    try {
      if (!fs.statSync(photoPath).isFile()) {
        return { ok: false, error: 'La ruta de fotografía no es un archivo.' };
      }
    } catch {
      return { ok: false, error: 'La fotografía origen no es accesible.' };
    }
    const sidecarPath = `${photoPath}.intenza.json`;
    try {
      const payload = {
        schema: 'intenza-photo-sidecar-v1',
        updatedAt: new Date().toISOString(),
        sourceFile: path.basename(photoPath),
        develop: data,
      };
      const serialized = JSON.stringify(payload, null, 2);
      if (Buffer.byteLength(serialized, 'utf-8') > MAX_SIDECAR_BYTES) {
        return { ok: false, sidecarPath, error: 'El sidecar excede el límite seguro de 2 MB.' };
      }
      fs.writeFileSync(sidecarPath, serialized, 'utf-8');
      return { ok: true, sidecarPath };
    } catch (err) {
      return {
        ok: false,
        sidecarPath,
        error: err instanceof Error ? err.message : 'No se pudo escribir sidecar .intenza.json.',
      };
    }
  }
);
