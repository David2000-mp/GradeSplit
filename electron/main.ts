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
  getPlatformResolveConfig,
} from './platformPaths';
import { registerRawAndSidecarIpc } from './ipc/rawDecoderIpc';
import { registerOnboardingAndLicenseIpc } from './ipc/onboardingLicenseIpc';
import { killActiveVideoProcs, registerVideoFfmpegIpc, resolveFfmpegBinary, VIDEO_MEDIA_RE } from './ipc/videoFfmpegIpc';
import { getPremierePaths, registerPremiereCepIpc, startPremiereCepBridgeServer, stopPremiereCepBridgeServer } from './ipc/premiereCepIpc';
import { registerLutScannerIpc, CUBE_FILE_RE, MAX_LUT_BYTES } from './ipc/lutScannerIpc';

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
const MAX_PROJECT_BYTES = 16 * 1024 * 1024;
const MAX_SIDECAR_BYTES = 2 * 1024 * 1024;
const MAX_WATCH_STILL_BYTES = 128 * 1024 * 1024;
const MAX_MEDIA_RANGE_BYTES = 4 * 1024 * 1024;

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
  killActiveVideoProcs();
  stopPremiereCepBridgeServer();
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

registerPremiereCepIpc({ isSafeLocalPath, stripDangerousJsonKeys, getMainWindow: () => mainWindow });
registerVideoFfmpegIpc({
  isSafeLocalPath,
  getMainWindow: () => mainWindow,
  getLastOpenDir: () => lastOpenDir,
  setLastOpenDir: (d) => { lastOpenDir = d; },
  getLastExportDir: () => lastExportDir,
  setLastExportDir: (d) => { lastExportDir = d; },
});
registerLutScannerIpc({ isSafeLocalPath, detectDaVinciLutDir, getPremierePaths });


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
// STAGE 5 & PACK A: MODULAR LIBRAW 16-BIT DECODER & PHOTO SIDECARS IPC
// ============================================================================
registerRawAndSidecarIpc({
  isSafeLocalPath,
  stripDangerousJsonKeys,
});

// ============================================================================
// ONBOARDING, REAL ENVIRONMENT PROBE & ED25519 OFFLINE LICENSING IPC
// ============================================================================
registerOnboardingAndLicenseIpc({
  stripDangerousJsonKeys,
  getDaVinciBridgeStatus: async () => {
    const st = await getDaVinciBridgeStatus();
    return {
      connected: Boolean(st.connected),
      bridgeState: st.processRunning ? 'RUNNING' : 'NOT_RUNNING',
      resolveVersion: st.version ?? null,
      hasTemplate: Boolean(st.hasTemplateDrx),
      templatePath: st.hasTemplateDrx ? path.join(app.getPath('userData'), 'davinci_bridge') : null,
      error: st.error || st.diagnostic,
    };
  },
  detectDaVinciLutDir,
  resolveFfmpegBinary,
  getInstalledOfxPluginInfo: () => {
    const info = getInstalledOfxPluginInfo();
    return {
      installed: info.installed,
      installedVersion: info.installedVersion,
      bundledVersion: info.bundledVersion,
      needsUpdate: info.needsUpdate,
      installPath: OFX_BUNDLE_DIR,
    };
  },
  getPremierePaths: () => {
    const p = getPremierePaths();
    return {
      supportedOnOs: p.supportedOnOs,
      installed: Boolean(p.adobeRootDir && fs.existsSync(p.adobeRootDir)),
      cepExtensionDir: p.cepInstallDir,
      cepInstalled: Boolean(p.cepInstallDir && fs.existsSync(p.cepInstallDir)),
    };
  },
});
