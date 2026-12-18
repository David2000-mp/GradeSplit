/**
 * INTENZA Color — Modular Electron IPC Handler: Video, FFprobe & FFmpeg
 *
 * `dialog:openVideo`, `video:probeFfmpeg`, `video:openByPath`, frame extraction, `video:buildPreviewProxy`,
 * `video:cancelExport`, `video:exportGradedFfmpeg`, plus camera/Log detection and FFmpeg binary resolution.
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { execFile, spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { getPlatformFfmpegCandidates } from '../platformPaths';
import { MAX_LUT_BYTES } from './lutScannerIpc';
import { EXPORT_CODECS, rec709OutputFilters } from '../videoExportFilters';

export const VIDEO_MEDIA_RE = /\.(mp4|mov|mxf|mkv|webm|m4v|avi|mts)$/i;
const MAX_FFMPEG_FRAME_BYTES = 64 * 1024 * 1024;

export interface VideoFfmpegIpcDeps {
  isSafeLocalPath: (p: unknown) => p is string;
  getMainWindow: () => BrowserWindow | null;
  getLastOpenDir: () => string | undefined;
  setLastOpenDir: (d: string) => void;
  getLastExportDir: () => string | undefined;
  setLastExportDir: (d: string) => void;
}
let deps: VideoFfmpegIpcDeps;
const isSafeLocalPath = (p: unknown): p is string => deps.isSafeLocalPath(p);

let activeVideoExportProc: ReturnType<typeof spawn> | null = null;
let activeProxyBuildProc: ReturnType<typeof spawn> | null = null;

let activeExportCleanup: (() => void) | null = null;

function removeQuietly(...files: string[]): void {
  for (const f of files) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {
      // ignore
    }
  }
}

/** Kills any in-flight FFmpeg export/proxy process (called from main `before-quit`). */
export function killActiveVideoProcs(): void {
  // the 'close' handler may never run once the app is quitting: drop partial output + temp cube synchronously
  const cleanup = activeExportCleanup;
  activeExportCleanup = null;
  for (const proc of [activeVideoExportProc, activeProxyBuildProc]) {
    if (proc) {
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
    }
  }
  activeVideoExportProc = null;
  activeProxyBuildProc = null;
  cleanup?.();
}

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

export function resolveFfmpegBinary(tool: 'ffmpeg' | 'ffprobe'): string {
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

export function probeVideoWithFfprobe(filePath: string): Promise<{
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


export function registerVideoFfmpegIpc(d: VideoFfmpegIpcDeps): void {
  deps = d;
// Direct video file picker (MP4, MOV, ProRes, MXF, 10-bit XAVC/HEVC, MKV, WebM)
ipcMain.handle('dialog:openVideo', async () => {
  const mainWindow = deps.getMainWindow();
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Abrir clip de video (MP4, MOV, ProRes, MXF, 10-bit)',
    defaultPath: deps.getLastOpenDir() || app.getPath('videos'),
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
  deps.setLastOpenDir(path.dirname(fp));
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
      codec: 'h264' | 'hevc' | 'prores_422_hq' | 'dnxhr_hqx';
      container: 'mp4' | 'mov';
      quality: 'master' | 'high' | 'web';
      bitrateMbps?: number;
      keepAudio?: boolean;
      trimStartSec?: number;
      trimEndSec?: number;
    }
  ) => {
    const mainWindow = deps.getMainWindow();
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
    if (!EXPORT_CODECS.includes(options.codec)) {
      return { ok: false, error: 'Códec de exportación no soportado.' };
    }
    const safeBitrateMbps =
      typeof options.bitrateMbps === 'number' && Number.isFinite(options.bitrateMbps) && options.bitrateMbps > 0
        ? Math.max(1, Math.min(500, Math.round(options.bitrateMbps)))
        : 0;

    const isIntra = options.codec === 'prores_422_hq' || options.codec === 'dnxhr_hqx';
    const ext = isIntra ? 'mov' : options.container;
    const baseName = String(options.defaultName || 'INTENZA_Graded').replace(/[<>:"/\\|?*]+/g, '_');
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar video gradado Rec.709 (FFmpeg)',
      defaultPath: path.join(deps.getLastExportDir() || path.dirname(options.sourcePath), `${baseName}.${ext}`),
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
    deps.setLastExportDir(path.dirname(outputPath));

    const probe = await probeVideoWithFfprobe(options.sourcePath);
    if (options.codec === 'dnxhr_hqx' && ((probe.width ?? 0) < 256 || (probe.height ?? 0) < 120)) {
      return { ok: false, error: 'DNxHR requiere al menos 256×120 px de resolución.' };
    }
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
    // Explicit Rec.709 limited-range conversion (not left to the encoder's implicit swscale default) and frame-level
    // colour tags: with FFmpeg >= 7 the frame properties override -color_primaries/-color_trc, which were written as "unknown".
    vfParts.push(...rec709OutputFilters(isIntra));

    const args: string[] = ['-y'];
    if (hasTrim) {
      args.push('-ss', trimStart.toFixed(3), '-t', durationSec.toFixed(3));
    }
    args.push('-i', options.sourcePath, '-vf', vfParts.join(','));

    if (options.codec === 'dnxhr_hqx') {
      args.push('-c:v', 'dnxhd', '-profile:v', 'dnxhr_hqx', '-pix_fmt', 'yuv422p10le');
    } else if (options.codec === 'prores_422_hq') {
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
    args.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv');
    if (ext === 'mp4') args.push('-movflags', '+faststart');

    if (options.keepAudio !== false) {
      if (isIntra) {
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
      activeExportCleanup = () => removeQuietly(outputPath, tmpCube);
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
        activeExportCleanup = null;
        removeQuietly(tmpCube);
      };

      proc.on('error', () => {
        cleanupTmp();
        removeQuietly(outputPath); // no partial file left behind
        resolve({ ok: false, error: 'FFmpeg no está instalado o no se encuentra en PATH.' });
      });

      proc.on('close', (code, signal) => {
        cleanupTmp();
        if (signal === 'SIGTERM' || signal === 'SIGKILL') {
          removeQuietly(outputPath);
          resolve({ ok: false, canceled: true });
          return;
        }
        if (code === 0 && fs.existsSync(outputPath)) {
          sendProgress(100, 'done');
          resolve({ ok: true, filePath: outputPath });
        } else {
          removeQuietly(outputPath); // failed encode: never leave a truncated file that looks like a deliverable
          resolve({
            ok: false,
            error: `FFmpeg finalizó con código ${code}. ${stderrTail.split(/\r?\n/).filter(Boolean).slice(-2).join(' ')}`,
          });
        }
      });
    });
  }
);

}
