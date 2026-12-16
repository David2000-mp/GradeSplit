/**
 * INTENZA Color — Native 16-bit RAW Engine Contracts & Helpers (Stage 5)
 *
 * Supports Canon (CR2, CR3), Nikon (NEF), Sony (ARW), Adobe (DNG), Fujifilm (RAF),
 * plus extensible manufacturer support via LibRaw 0.21.5 (1,181+ cameras offline).
 */
import { RawDevelopParams, RawMetadata } from '../types';

export const SUPPORTED_RAW_EXTENSIONS = [
  'cr2',
  'cr3',
  'nef',
  'arw',
  'dng',
  'raf',
  // Extensible LibRaw formats
  'orf',
  'rw2',
  'pef',
  'srw',
  'mrw',
  '3fr',
] as const;

const RAW_EXT_SET = new Set<string>(SUPPORTED_RAW_EXTENSIONS);

export function getFileExtLower(nameOrPath: string): string {
  const m = /\.([^.\\/]+)$/.exec(nameOrPath.trim());
  return m ? m[1].toLowerCase() : '';
}

export function isRawFileName(nameOrPath?: string | null): boolean {
  if (!nameOrPath) return false;
  return RAW_EXT_SET.has(getFileExtLower(nameOrPath));
}

export function getRawManufacturerLabel(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'cr2':
    case 'cr3':
      return 'Canon RAW';
    case 'nef':
      return 'Nikon RAW';
    case 'arw':
      return 'Sony RAW';
    case 'dng':
      return 'Adobe DNG';
    case 'raf':
      return 'Fujifilm RAW';
    case 'orf':
      return 'Olympus RAW';
    case 'rw2':
      return 'Panasonic RAW';
    case 'pef':
      return 'Pentax RAW';
    case 'srw':
      return 'Samsung RAW';
    default:
      return 'Camera RAW';
  }
}

export const DEFAULT_RAW_DEVELOP_PARAMS: RawDevelopParams = {
  wbMode: 'camera',
  wbTemp: 0,
  wbTint: 0,
  exposureEv: 0,
  highlightMode: 2, // Blend (balanced highlight recovery)
  demosaic: 'dht', // High-detail Bayer (auto Markesteijn on X-Trans RAF)
  colorMatrix: 1, // Embedded / LibRaw camera matrix
  outputSpace: 'srgb',
  denoiseThreshold: 0,
  cropMode: 'camera', // Respect camera aspect crop (e.g. Sony 6000x3376) with 1-click full sensor toggle
  qualityMode: 'fast', // Fast half-res 16-bit (~300ms) for interactive editing; 'full' for max quality
};

export function cloneRawDevelopParams(p?: Partial<RawDevelopParams> | null): RawDevelopParams {
  return {
    ...DEFAULT_RAW_DEVELOP_PARAMS,
    ...(p ?? {}),
  };
}

export function isRawDevelopParamsEqual(a?: RawDevelopParams | null, b?: RawDevelopParams | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.wbMode === b.wbMode &&
    Math.abs(a.wbTemp - b.wbTemp) < 0.2 &&
    Math.abs(a.wbTint - b.wbTint) < 0.2 &&
    Math.abs(a.exposureEv - b.exposureEv) < 0.005 &&
    a.highlightMode === b.highlightMode &&
    a.demosaic === b.demosaic &&
    a.colorMatrix === b.colorMatrix &&
    a.outputSpace === b.outputSpace &&
    Math.abs(a.denoiseThreshold - b.denoiseThreshold) < 0.5 &&
    a.cropMode === b.cropMode &&
    a.qualityMode === b.qualityMode
  );
}

export function formatShutterSpeed(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '';
  if (sec >= 0.5) return `${sec.toFixed(1)}s`;
  const denom = Math.round(1 / sec);
  return `1/${denom}s`;
}

export function formatRawCameraSummary(meta?: RawMetadata | null): string {
  if (!meta) return 'RAW 16-bit';
  const parts: string[] = [];
  const cam = [meta.cameraMake, meta.cameraModel].filter(Boolean).join(' ').trim();
  if (cam) parts.push(cam);
  if (meta.iso && meta.iso > 0) parts.push(`ISO ${Math.round(meta.iso)}`);
  const sh = formatShutterSpeed(meta.shutterSec);
  if (sh) parts.push(sh);
  if (meta.aperture && meta.aperture > 0) parts.push(`f/${meta.aperture.toFixed(1)}`);
  if (meta.focalLengthMm && meta.focalLengthMm > 0) parts.push(`${Math.round(meta.focalLengthMm)}mm`);
  parts.push(`${meta.bitDepth || 14}-bit RAW`);
  return parts.join(' · ');
}

/**
 * Converts a raw 16-bit interleaved RGB Uint16Array into a displayable HTMLCanvasElement
 * (used as fallback preview / thumbnail without touching the full 16-bit buffer).
 */
export function rgb16ToPreviewCanvas(
  rgb16: Uint16Array,
  width: number,
  height: number,
  maxEdge = 1800
): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(1, width, height));
  const dw = Math.max(16, Math.round(width * scale));
  const dh = Math.max(16, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  const rgba = new Uint8ClampedArray(dw * dh * 4);
  if (dw === width && dh === height) {
    const n = width * height;
    for (let i = 0; i < n; i++) {
      const p3 = i * 3;
      const p4 = i * 4;
      rgba[p4] = rgb16[p3] >> 8;
      rgba[p4 + 1] = rgb16[p3 + 1] >> 8;
      rgba[p4 + 2] = rgb16[p3 + 2] >> 8;
      rgba[p4 + 3] = 255;
    }
  } else {
    const xRatio = width / dw;
    const yRatio = height / dh;
    for (let y = 0; y < dh; y++) {
      const sy = Math.min(height - 1, Math.floor(y * yRatio));
      const rowOff = sy * width;
      for (let x = 0; x < dw; x++) {
        const sx = Math.min(width - 1, Math.floor(x * xRatio));
        const p3 = (rowOff + sx) * 3;
        const p4 = (y * dw + x) * 4;
        rgba[p4] = rgb16[p3] >> 8;
        rgba[p4 + 1] = rgb16[p3 + 1] >> 8;
        rgba[p4 + 2] = rgb16[p3 + 2] >> 8;
        rgba[p4 + 3] = 255;
      }
    }
  }
  ctx.putImageData(new ImageData(rgba, dw, dh), 0, 0);
  return canvas;
}

/**
 * Unpacks little-endian 16-bit RGB bytes received over Electron IPC into a Uint16Array.
 */
export function bytesToRgb16(bytes: Uint8Array): Uint16Array {
  if (bytes.byteOffset % 2 === 0) {
    return new Uint16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Uint16Array(copy.buffer, 0, Math.floor(copy.byteLength / 2));
}
