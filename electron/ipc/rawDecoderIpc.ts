/**
 * INTENZA Color — Modular Electron IPC Handler: Native 16-bit LibRaw Decoder & Photo Sidecars
 *
 * Handles:
 *  - `raw:info`, `raw:probe`, `raw:develop` (cross-platform `intenza_raw_decoder` binary)
 *  - `photo:readSidecar`, `photo:writeSidecar` (`.intenza.json` non-destructive sidecars)
 */
import { app, ipcMain } from 'electron';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { getPlatformRawBinaryName } from '../platformPaths';

const RAW_FILE_RE = /\.(cr2|cr3|nef|nrw|arw|srf|sr2|dng|raf|orf|rw2|pef|srw|mrw|3fr|iiq|rwl|erf|kdc|dcr)$/i;
const SIDECAR_ALLOWED_RE = /\.(png|jpe?g|webp|tiff?|cr2|cr3|nef|arw|dng|raf|orf|rw2|pef|srw|mrw|3fr)$/i;
const MAX_SIDECAR_BYTES = 2 * 1024 * 1024;

export interface RawIpcHelpers {
  isSafeLocalPath: (p: unknown) => p is string;
  stripDangerousJsonKeys: <T>(value: T, depth?: number) => T;
}

function findRawDecoderExe(): string | null {
  const binName = getPlatformRawBinaryName(process.platform);
  const candidates = [
    path.join(process.resourcesPath || '', 'raw', binName),
    path.join(app.getAppPath(), 'raw', 'build', binName),
    path.resolve(__dirname, '..', '..', 'raw', 'build', binName),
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

function execRawDecoderJson(
  exePath: string,
  args: string[],
  timeoutMs = 45000
): Promise<Record<string, unknown>> {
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

export function registerRawAndSidecarIpc(helpers: RawIpcHelpers): void {
  const { isSafeLocalPath, stripDangerousJsonKeys } = helpers;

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

      const res = await execRawDecoderJson(
        exe,
        ['probe', filePath, '--thumb-out', thumbCachePath],
        15000
      );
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
        if (
          width <= 0 ||
          height <= 0 ||
          width * height > 120_000_000 ||
          pixelSlice.byteLength < width * height * 6
        ) {
          return { ok: false, error: 'Dimensiones o tamaño del buffer RAW 16-bit inválidos.' };
        }
        const rgb16Bytes = new Uint8Array(
          rawBuf.buffer,
          rawBuf.byteOffset + 24,
          pixelSlice.byteLength
        );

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
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Error leyendo buffer RAW 16-bit.',
        };
      } finally {
        try {
          if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
        } catch {
          // ignore cleanup error
        }
      }
    }
  );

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
      if (
        !isSafeLocalPath(photoPath) ||
        !SIDECAR_ALLOWED_RE.test(photoPath) ||
        !fs.existsSync(photoPath)
      ) {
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
}
