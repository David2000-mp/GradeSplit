import * as UTIF from 'utif2';
import { LoadedStill, LoadedWatermark } from '../types';
import { detectIccProfileFromBytes } from './iccProfileReader';
import {
  bytesToRgb16,
  DEFAULT_RAW_DEVELOP_PARAMS,
  getFileExtLower,
  isRawFileName,
  rgb16ToPreviewCanvas,
} from './rawEngine';

function detectFormat(name: string, bytes?: Uint8Array): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'tif' || ext === 'tiff') return 'TIFF';
  if (ext === 'png') return 'PNG';
  if (ext === 'jpg' || ext === 'jpeg') return 'JPG';
  if (ext === 'webp') return 'WEBP';
  if (bytes && bytes.length >= 4) {
    // TIFF magic: II*\0 or MM\0*
    if (
      (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
    ) {
      return 'TIFF';
    }
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'PNG';
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      return 'JPG';
    }
  }
  return ext ? ext.toUpperCase() : 'IMG';
}

function createThumb(source: HTMLCanvasElement | HTMLImageElement, width: number, height: number): string {
  const maxDim = 240;
  const scale = Math.min(1, maxDim / Math.max(1, width, height));
  const tw = Math.max(1, Math.round(width * scale));
  const th = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, tw, th);
  }
  const url = canvas.toDataURL('image/jpeg', 0.8);
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo decodificar la imagen.'));
    };
    img.src = url;
  });
}

function decodeTiffToCanvas(bytes: Uint8Array): { canvas: HTMLCanvasElement; width: number; height: number; bitDepth: number } {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  const ifds = UTIF.decode(ab);
  if (!ifds || ifds.length === 0) {
    throw new Error('Archivo TIFF vacío o corrupto.');
  }
  // Pick the largest IFD (some Resolve / Photoshop TIFFs embed a small thumbnail IFD)
  let bestIfd = ifds[0];
  for (const ifd of ifds) {
    const area = (ifd.width || 0) * (ifd.height || 0);
    const bestArea = (bestIfd.width || 0) * (bestIfd.height || 0);
    if (area > bestArea) {
      bestIfd = ifd;
    }
  }

  UTIF.decodeImage(ab, bestIfd);
  const rgba = UTIF.toRGBA8(bestIfd);
  const width = bestIfd.width;
  const height = bestIfd.height;
  if (!width || !height || width <= 0 || height <= 0) {
    throw new Error('Dimensiones TIFF inválidas.');
  }
  if (width * height > 68_000_000) {
    throw new Error(`El TIFF (${width}×${height}) excede el límite seguro de memoria (68 MP).`);
  }
  const bitsPerSample = Array.isArray(bestIfd.t258) && bestIfd.t258.length > 0 ? bestIfd.t258[0] : 8;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear el contexto de lienzo.');
  const clamped = new Uint8ClampedArray(rgba.byteLength);
  clamped.set(rgba);
  const imageData = new ImageData(clamped, width, height);
  ctx.putImageData(imageData, 0, 0);

  return { canvas, width, height, bitDepth: bitsPerSample };
}

/**
 * Loads an array of files in small sequential chunks (max 4 concurrent)
 * so dropping 30+ 4K stills never spikes RAM or freezes Electron.
 */
export async function loadStillsInChunks(files: File[], concurrency = 4): Promise<{
  loaded: LoadedStill[];
  failed: string[];
}> {
  const loaded: LoadedStill[] = [];
  const failed: string[] = [];
  for (let i = 0; i < files.length; i += concurrency) {
    const chunk = files.slice(i, i + concurrency);
    const results = await Promise.allSettled(chunk.map((f) => loadStillFromFile(f)));
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') {
        loaded.push(res.value);
      } else {
        failed.push(chunk[idx].name);
      }
    });
  }
  return { loaded, failed };
}

export async function loadStillFromBytes(params: {
  bytes: Uint8Array;
  name: string;
  filePath?: string;
  size?: number;
}): Promise<LoadedStill> {
  const { bytes, name, filePath, size } = params;

  // Stage 5: Native offline 16-bit RAW loader via bundled LibRaw 0.21.5
  if (isRawFileName(name)) {
    const ext = getFileExtLower(name);
    if (!filePath || typeof window === 'undefined' || !window.electronAPI?.rawProbeFile) {
      throw new Error(
        `El archivo RAW (.${ext.toUpperCase()}) requiere la aplicación de escritorio INTENZA con LibRaw integrado.`
      );
    }
    const probe = await window.electronAPI.rawProbeFile(filePath);
    if (!probe.ok || !probe.meta) {
      throw new Error(probe.error || `No se pudo leer el archivo RAW ${name}.`);
    }

    let previewSource: HTMLCanvasElement | HTMLImageElement | null = null;
    if (probe.thumbFormat === 'jpeg' && probe.thumbBytes && probe.thumbBytes.byteLength > 128) {
      try {
        const blob = new Blob(
          [
            probe.thumbBytes.buffer.slice(
              probe.thumbBytes.byteOffset,
              probe.thumbBytes.byteOffset + probe.thumbBytes.byteLength
            ) as ArrayBuffer,
          ],
          { type: 'image/jpeg' }
        );
        previewSource = await loadImageFromBlob(blob);
      } catch {
        previewSource = null;
      }
    }

    // If the RAW has no embedded JPEG preview, perform an immediate fast half-size 16-bit LibRaw decode
    let initialRgb16: Uint16Array | undefined;
    let bufW: number | undefined;
    let bufH: number | undefined;
    let qualityMode: 'preview' | 'fast' | 'full' = 'preview';
    if (!previewSource && window.electronAPI.rawDevelopFile) {
      const dev = await window.electronAPI.rawDevelopFile({
        filePath,
        params: { ...DEFAULT_RAW_DEVELOP_PARAMS, qualityMode: 'fast' },
      });
      if (dev.ok && dev.rgb16Bytes && dev.width && dev.height) {
        initialRgb16 = bytesToRgb16(dev.rgb16Bytes);
        bufW = dev.width;
        bufH = dev.height;
        qualityMode = 'fast';
        previewSource = rgb16ToPreviewCanvas(initialRgb16, dev.width, dev.height, 1600);
      }
    }
    if (!previewSource) {
      const fallback = document.createElement('canvas');
      fallback.width = 64;
      fallback.height = 64;
      previewSource = fallback;
    }

    const nativeW = probe.meta.width || bufW || 1600;
    const nativeH = probe.meta.height || bufH || 1066;

    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      filePath,
      width: nativeW,
      height: nativeH,
      format: `RAW (${ext.toUpperCase()})`,
      bitDepth: probe.meta.bitDepth || 14,
      fileSize: size ?? bytes.byteLength,
      source: previewSource,
      thumbUrl: createThumb(previewSource, nativeW, nativeH),
      isRaw: true,
      rawExt: ext,
      rawMeta: probe.meta,
      rawRgb16: initialRgb16,
      rawBufferWidth: bufW,
      rawBufferHeight: bufH,
      rawQualityMode: qualityMode,
    };
  }

  const format = detectFormat(name, bytes);

  if (format === 'TIFF') {
    const decoded = decodeTiffToCanvas(bytes);
    const tiffIcc = detectIccProfileFromBytes(bytes);
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      filePath,
      width: decoded.width,
      height: decoded.height,
      format: 'TIFF',
      bitDepth: decoded.bitDepth,
      fileSize: size ?? bytes.byteLength,
      iccProfileLabel: tiffIcc.embedded ? `${tiffIcc.gamut} (${tiffIcc.profileName})` : tiffIcc.profileName,
      iccGamut: tiffIcc.gamut,
      iccGamutWarning: tiffIcc.wideGamutWarning,
      source: decoded.canvas,
      thumbUrl: createThumb(decoded.canvas, decoded.width, decoded.height),
    };
  }

  const iccInfo = detectIccProfileFromBytes(bytes);
  const mimeMap: Record<string, string> = {
    PNG: 'image/png',
    JPG: 'image/jpeg',
    WEBP: 'image/webp',
  };
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: mimeMap[format] || 'application/octet-stream',
  });
  const img = await loadImageFromBlob(blob);
  const width = img.naturalWidth;
  const height = img.naturalHeight;

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    filePath,
    width,
    height,
    format,
    bitDepth: 8,
    fileSize: size ?? bytes.byteLength,
    iccProfileLabel: iccInfo.embedded ? `${iccInfo.gamut} (${iccInfo.profileName})` : iccInfo.profileName,
    iccGamut: iccInfo.gamut,
    iccGamutWarning: iccInfo.wideGamutWarning,
    source: img,
    thumbUrl: createThumb(img, width, height),
  };
}

export async function loadStillFromFile(file: File): Promise<LoadedStill> {
  // Electron 32+ removed File.prototype.path; use webUtils.getPathForFile via preload first!
  const filePath =
    (typeof window !== 'undefined' && window.electronAPI?.getPathForFile?.(file)) ||
    (file as File & { path?: string }).path ||
    undefined;
  // For RAW files, skip reading 25-80 MB into JS memory; LibRaw reads directly from disk via filePath
  if (isRawFileName(file.name) && filePath) {
    return loadStillFromBytes({
      bytes: new Uint8Array(0),
      name: file.name,
      filePath,
      size: file.size,
    });
  }
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  return loadStillFromBytes({
    bytes,
    name: file.name,
    filePath,
    size: file.size,
  });
}

export async function loadWatermarkFromBytes(bytes: Uint8Array, name: string): Promise<LoadedWatermark> {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const mime =
    ext === 'svg'
      ? 'image/svg+xml'
      : ext === 'png'
        ? 'image/png'
        : ext === 'webp'
          ? 'image/webp'
          : 'image/jpeg';

  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: mime,
  });

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Error leyendo el logo.'));
    reader.readAsDataURL(blob);
  });

  return loadWatermarkFromDataUrl(dataUrl, name);
}

export function loadWatermarkFromDataUrl(dataUrl: string, name: string): Promise<LoadedWatermark> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        name,
        source: img,
        dataUrl,
        width: img.naturalWidth || 200,
        height: img.naturalHeight || 200,
      });
    };
    img.onerror = () => reject(new Error('No se pudo cargar el logo.'));
    img.src = dataUrl;
  });
}

export async function loadWatermarkFromFile(file: File): Promise<LoadedWatermark> {
  const ab = await file.arrayBuffer();
  return loadWatermarkFromBytes(new Uint8Array(ab), file.name);
}

/**
 * Generates a realistic 1920x1080 Log vs Graded cinematic sample pair
 * so colorists can test every feature immediately.
 */
export function createDemoStillPair(): { ref: LoadedStill; final: LoadedStill } {
  const W = 1920;
  const H = 1080;

  const drawCinematicScene = (graded: boolean): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;

    // Sky gradient (Flat Log vs Filmic Sunset/Teal)
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.68);
    if (!graded) {
      sky.addColorStop(0, '#4f5761');
      sky.addColorStop(0.45, '#6b6d72');
      sky.addColorStop(0.82, '#8b837d');
      sky.addColorStop(1, '#9d938a');
    } else {
      sky.addColorStop(0, '#0b1d2e');
      sky.addColorStop(0.4, '#1b3b52');
      sky.addColorStop(0.75, '#a85232');
      sky.addColorStop(1, '#f2a25c');
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Sun glow on horizon
    const sunX = W * 0.64;
    const sunY = H * 0.56;
    const sunGlow = ctx.createRadialGradient(sunX, sunY, 12, sunX, sunY, 540);
    if (!graded) {
      sunGlow.addColorStop(0, 'rgba(210, 204, 195, 0.72)');
      sunGlow.addColorStop(0.35, 'rgba(175, 166, 158, 0.32)');
      sunGlow.addColorStop(1, 'rgba(130, 125, 120, 0)');
    } else {
      sunGlow.addColorStop(0, 'rgba(255, 240, 200, 0.96)');
      sunGlow.addColorStop(0.22, 'rgba(255, 158, 74, 0.62)');
      sunGlow.addColorStop(0.6, 'rgba(195, 76, 42, 0.18)');
      sunGlow.addColorStop(1, 'rgba(10, 25, 40, 0)');
    }
    ctx.fillStyle = sunGlow;
    ctx.fillRect(0, 0, W, H);

    // Distant mountain range
    ctx.beginPath();
    ctx.moveTo(0, H * 0.62);
    const peaks1 = [
      [0.08, 0.48], [0.18, 0.55], [0.31, 0.43], [0.44, 0.54],
      [0.57, 0.49], [0.71, 0.56], [0.84, 0.45], [0.94, 0.52], [1, 0.56],
    ];
    for (const [px, py] of peaks1) ctx.lineTo(W * px, H * py);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = graded ? '#152938' : '#5e6266';
    ctx.fill();

    // Closer mountain silhouette
    ctx.beginPath();
    ctx.moveTo(0, H * 0.68);
    const peaks2 = [
      [0.12, 0.56], [0.25, 0.63], [0.39, 0.52], [0.54, 0.64],
      [0.72, 0.58], [0.88, 0.53], [1, 0.62],
    ];
    for (const [px, py] of peaks2) ctx.lineTo(W * px, H * py);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = graded ? '#0c1821' : '#4f5255';
    ctx.fill();

    // Lake / Water surface
    const waterY = H * 0.65;
    const waterGrad = ctx.createLinearGradient(0, waterY, 0, H);
    if (!graded) {
      waterGrad.addColorStop(0, '#6a6d70');
      waterGrad.addColorStop(0.5, '#585c60');
      waterGrad.addColorStop(1, '#484c50');
    } else {
      waterGrad.addColorStop(0, '#183649');
      waterGrad.addColorStop(0.45, '#0e2230');
      waterGrad.addColorStop(1, '#060f17');
    }
    ctx.fillStyle = waterGrad;
    ctx.fillRect(0, waterY, W, H - waterY);

    // Water reflection streaks
    for (let i = 0; i < 42; i++) {
      const ry = waterY + 12 + i * 8.5;
      const rw = Math.max(24, 240 - i * 4.5 + Math.sin(i * 1.9) * 50);
      const rx = sunX - rw / 2 + Math.cos(i * 2.3) * 28;
      ctx.fillStyle = graded
        ? `rgba(255, 178, 92, ${Math.max(0.05, 0.45 - i * 0.009)})`
        : `rgba(195, 190, 184, ${Math.max(0.04, 0.22 - i * 0.004)})`;
      ctx.fillRect(rx, ry, rw, 3);
    }

    // Foreground architectural silhouette & subject (cinema composition)
    ctx.fillStyle = graded ? '#080e13' : '#424548';
    ctx.fillRect(0, H * 0.85, W * 0.42, H * 0.15);
    // Pier posts
    for (let p = 0; p < 5; p++) {
      const px = W * 0.07 + p * 145;
      ctx.fillRect(px, H * 0.77, 16, H * 0.12);
    }
    // Warm practical lantern light on pier
    const lampX = W * 0.36;
    const lampY = H * 0.75;
    const lampGlow = ctx.createRadialGradient(lampX, lampY, 4, lampX, lampY, 170);
    if (!graded) {
      lampGlow.addColorStop(0, 'rgba(215, 206, 190, 0.75)');
      lampGlow.addColorStop(0.4, 'rgba(180, 170, 155, 0.2)');
      lampGlow.addColorStop(1, 'rgba(120, 120, 120, 0)');
    } else {
      lampGlow.addColorStop(0, 'rgba(255, 232, 168, 0.98)');
      lampGlow.addColorStop(0.28, 'rgba(255, 148, 52, 0.55)');
      lampGlow.addColorStop(1, 'rgba(255, 110, 30, 0)');
    }
    ctx.fillStyle = lampGlow;
    ctx.beginPath();
    ctx.arc(lampX, lampY, 170, 0, Math.PI * 2);
    ctx.fill();

    // Subtle color checker strip tucked away? No, keep pure cinematic frame!
    // Subtle vignette on graded version
    if (graded) {
      const vig = ctx.createRadialGradient(W / 2, H / 2, W * 0.25, W / 2, H / 2, W * 0.68);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0, 6, 12, 0.42)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);
    }

    return canvas;
  };

  const refCanvas = drawCinematicScene(false);
  const finalCanvas = drawCinematicScene(true);

  return {
    ref: {
      id: 'demo-ref',
      name: 'SC04_A012_LogC4_Ref.tif',
      width: W,
      height: H,
      format: 'TIFF',
      bitDepth: 16,
      source: refCanvas,
      thumbUrl: createThumb(refCanvas, W, H),
    },
    final: {
      id: 'demo-final',
      name: 'SC04_A012_Rec709_Final.tif',
      width: W,
      height: H,
      format: 'TIFF',
      bitDepth: 16,
      source: finalCanvas,
      thumbUrl: createThumb(finalCanvas, W, H),
    },
  };
}
