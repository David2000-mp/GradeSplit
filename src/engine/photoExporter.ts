/**
 * INTENZA Color — High-Precision Photographic Exporter (Stage 4)
 *
 * Exports developed photographs at full native resolution with:
 *  - JPEG (configurable quality 60..100%, EXIF/APP1 metadata preservation + color space tag)
 *  - PNG (lossless 8-bit RGB/RGBA)
 *  - TIFF 16-bit (true 16-bit/channel uncompressed RGB TIFF 6.0 binary with BitsPerSample=[16,16,16],
 *    Software="INTENZA Color", DateTime, Resolution, and Color Space metadata!)
 *  - sRGB and Adobe RGB (1998) color-space encoding
 *  - Individual and batch export support
 */
import { LoadedStill } from '../types';
import type { CompiledLut3D } from './lutGenerator';
import {
  applyPhotoCropToOutput,
  PhotoColorSpace,
  PhotoDevelopState,
} from './photoDevelopEngine';
import { developPhotoTiledParallel } from './photoWorkerPool';
import {
  buildBinaryIccProfile,
  buildExifApp1FromRawMeta,
  buildJpegIccApp2Segment,
  injectPngIccProfile,
} from './photoMetadataIcc';

export type PhotoExportFormat = 'jpeg' | 'png' | 'tiff16';

export interface PhotoExportSettings {
  format: PhotoExportFormat;
  jpegQuality: number; // 60 .. 100
  colorSpace: PhotoColorSpace; // 'srgb' | 'adobe_rgb'
  preserveMetadata: boolean;
  suffix: string;
}

export const DEFAULT_PHOTO_EXPORT_SETTINGS: PhotoExportSettings = {
  format: 'jpeg',
  jpegQuality: 94,
  colorSpace: 'srgb',
  preserveMetadata: true,
  suffix: '_INTENZA',
};

/**
 * Encodes a true 16-bit/channel RGB TIFF 6.0 file (Little-Endian "II", 42).
 * Completely standards-compliant — opens natively in Photoshop, Lightroom, DaVinci Resolve,
 * Windows Photos, and parses cleanly with `UTIF.decode()`.
 */
export function encodeRgb16Tiff(params: {
  rgb16: Uint16Array;
  width: number;
  height: number;
  colorSpace: PhotoColorSpace;
  software?: string;
  description?: string;
  cameraMake?: string;
  cameraModel?: string;
}): Uint8Array {
  const { rgb16, width, height, colorSpace } = params;
  const softwareStr = `${params.software ?? 'INTENZA Color Photo Studio'}\0`;
  const descStr = `${params.description ?? (colorSpace === 'adobe_rgb' ? 'ColorSpace: Adobe RGB (1998) 16-bit' : 'ColorSpace: sRGB IEC61966-2.1 16-bit')}\0`;
  const makeStr = params.cameraMake ? `${params.cameraMake.trim()}\0` : null;
  const modelStr = params.cameraModel ? `${params.cameraModel.trim()}\0` : null;
  const now = new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${now.getFullYear()}:${pad2(now.getMonth() + 1)}:${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}\0`;

  const enc = new TextEncoder();
  const swBytes = enc.encode(softwareStr);
  const descBytes = enc.encode(descStr);
  const makeBytes = makeStr ? enc.encode(makeStr) : null;
  const modelBytes = modelStr ? enc.encode(modelStr) : null;
  const dateBytes = enc.encode(dateStr);
  const iccBytes = buildBinaryIccProfile(colorSpace);

  const pixelByteLength = width * height * 3 * 2; // 3 channels * 2 bytes (uint16)

  // IFD layout: strictly ascending TIFF 6.0 tags (+ optional Tag 271 Make & Tag 272 Model)
  const tagCount = 15 + (makeBytes ? 1 : 0) + (modelBytes ? 1 : 0);
  const ifdOffset = 8;
  const ifdSize = 2 + tagCount * 12 + 4;
  let cursor = ifdOffset + ifdSize;

  const bitsPerSampleOffset = cursor;
  cursor += 6; // 3 * uint16
  const xResOffset = cursor;
  cursor += 8; // rational (2 * uint32)
  const yResOffset = cursor;
  cursor += 8;
  const swOffset = cursor;
  cursor += swBytes.byteLength + (swBytes.byteLength % 2);
  const descOffset = cursor;
  cursor += descBytes.byteLength + (descBytes.byteLength % 2);
  let makeOffset = 0;
  if (makeBytes) {
    makeOffset = cursor;
    cursor += makeBytes.byteLength + (makeBytes.byteLength % 2);
  }
  let modelOffset = 0;
  if (modelBytes) {
    modelOffset = cursor;
    cursor += modelBytes.byteLength + (modelBytes.byteLength % 2);
  }
  const dateOffset = cursor;
  cursor += dateBytes.byteLength + (dateBytes.byteLength % 2);
  const iccOffset = cursor;
  cursor += iccBytes.byteLength + (iccBytes.byteLength % 2);

  // Align pixel strip to 4-byte boundary
  if (cursor % 4 !== 0) cursor += 4 - (cursor % 4);
  const stripOffset = cursor;
  const totalBytes = stripOffset + pixelByteLength;

  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // TIFF Header: Little Endian ("II"), magic 42, first IFD offset
  u8[0] = 0x49;
  u8[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let p = ifdOffset;
  view.setUint16(p, tagCount, true);
  p += 2;

  const writeTag = (tag: number, type: number, count: number, valueOrOffset: number) => {
    view.setUint16(p, tag, true);
    view.setUint16(p + 2, type, true);
    view.setUint32(p + 4, count, true);
    view.setUint32(p + 8, valueOrOffset, true);
    p += 12;
  };

  // TIFF 6.0 requires tags sorted in strictly ascending numerical order!
  // Type codes: 2=ASCII, 3=SHORT, 4=LONG, 5=RATIONAL
  writeTag(256, 4, 1, width); // ImageWidth
  writeTag(257, 4, 1, height); // ImageLength
  writeTag(258, 3, 3, bitsPerSampleOffset); // BitsPerSample = [16, 16, 16]
  writeTag(259, 3, 1, 1); // Compression = 1 (None / Uncompressed)
  writeTag(262, 3, 1, 2); // PhotometricInterpretation = 2 (RGB)
  writeTag(270, 2, descBytes.byteLength, descOffset); // ImageDescription
  if (makeBytes) writeTag(271, 2, makeBytes.byteLength, makeOffset); // Make
  if (modelBytes) writeTag(272, 2, modelBytes.byteLength, modelOffset); // Model
  writeTag(273, 4, 1, stripOffset); // StripOffsets
  writeTag(277, 3, 1, 3); // SamplesPerPixel = 3 (RGB)
  writeTag(278, 4, 1, height); // RowsPerStrip = height (single contiguous strip)
  writeTag(279, 4, 1, pixelByteLength); // StripByteCounts
  writeTag(282, 5, 1, xResOffset); // XResolution = 300/1 DPI
  writeTag(283, 5, 1, yResOffset); // YResolution = 300/1 DPI
  writeTag(305, 2, swBytes.byteLength, swOffset); // Software
  writeTag(306, 2, dateBytes.byteLength, dateOffset); // DateTime
  writeTag(34675, 7, iccBytes.byteLength, iccOffset); // ICCProfile (binary ICC v2.1!)
  // Next IFD offset = 0
  view.setUint32(p, 0, true);

  // Extra data block
  view.setUint16(bitsPerSampleOffset, 16, true);
  view.setUint16(bitsPerSampleOffset + 2, 16, true);
  view.setUint16(bitsPerSampleOffset + 4, 16, true);

  view.setUint32(xResOffset, 300, true);
  view.setUint32(xResOffset + 4, 1, true);
  view.setUint32(yResOffset, 300, true);
  view.setUint32(yResOffset + 4, 1, true);

  u8.set(swBytes, swOffset);
  u8.set(descBytes, descOffset);
  if (makeBytes) u8.set(makeBytes, makeOffset);
  if (modelBytes) u8.set(modelBytes, modelOffset);
  u8.set(dateBytes, dateOffset);
  u8.set(iccBytes, iccOffset);

  // Write 16-bit RGB pixels (little-endian uint16)
  let pxOff = stripOffset;
  const len = width * height * 3;
  for (let i = 0; i < len; i++) {
    view.setUint16(pxOff, rgb16[i], true);
    pxOff += 2;
  }

  return u8;
}

/**
 * Extracts APP1 (EXIF / XMP) and APP2 (ICC) metadata segments from a source JPEG file,
 * so exported JPEGs can preserve camera EXIF metadata without re-encoding loss!
 */
export function extractJpegExifSegments(sourceJpegBytes: Uint8Array): Uint8Array[] {
  const segments: Uint8Array[] = [];
  if (sourceJpegBytes.length < 4 || sourceJpegBytes[0] !== 0xff || sourceJpegBytes[1] !== 0xd8) {
    return segments;
  }
  let pos = 2;
  while (pos + 4 <= sourceJpegBytes.length) {
    if (sourceJpegBytes[pos] !== 0xff) break;
    const marker = sourceJpegBytes[pos + 1];
    // Start of Scan (0xDA) or End of Image (0xD9) -> stop scanning headers
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8)) {
      pos += 2;
      continue;
    }
    const segLen = (sourceJpegBytes[pos + 2] << 8) | sourceJpegBytes[pos + 3];
    if (segLen < 2 || pos + 2 + segLen > sourceJpegBytes.length) break;
    // Preserve APP1 (0xE1: EXIF / XMP)
    if (marker === 0xe1) {
      segments.push(sourceJpegBytes.slice(pos, pos + 2 + segLen));
    }
    pos += 2 + segLen;
  }
  return segments;
}

/**
 * Injects preserved APP1 (EXIF/XMP) and an INTENZA COM comment segment into a freshly encoded JPEG.
 */
export function injectJpegMetadataSegments(
  encodedJpeg: Uint8Array,
  app1Segments: Uint8Array[],
  colorSpace: PhotoColorSpace
): Uint8Array {
  if (encodedJpeg.length < 4 || encodedJpeg[0] !== 0xff || encodedJpeg[1] !== 0xd8) {
    return encodedJpeg;
  }
  const enc = new TextEncoder();
  const commentText = enc.encode(
    `INTENZA Color Photo Studio | ColorSpace=${colorSpace === 'adobe_rgb' ? 'Adobe RGB (1998)' : 'sRGB'}`
  );
  const comSeg = new Uint8Array(4 + commentText.length);
  comSeg[0] = 0xff;
  comSeg[1] = 0xfe; // COM marker
  const comLen = commentText.length + 2;
  comSeg[2] = (comLen >> 8) & 0xff;
  comSeg[3] = comLen & 0xff;
  comSeg.set(commentText, 4);

  const iccApp2 = buildJpegIccApp2Segment(colorSpace);
  const extras = [...app1Segments, iccApp2, comSeg];
  let extraLen = 0;
  for (const s of extras) extraLen += s.byteLength;

  // Insert right after SOI (FF D8) and existing APP0 JFIF (if present)
  let insertAt = 2;
  if (encodedJpeg.length > 6 && encodedJpeg[2] === 0xff && encodedJpeg[3] === 0xe0) {
    const app0Len = (encodedJpeg[4] << 8) | encodedJpeg[5];
    if (2 + 2 + app0Len < encodedJpeg.length) {
      insertAt = 2 + 2 + app0Len;
    }
  }

  const out = new Uint8Array(encodedJpeg.byteLength + extraLen);
  out.set(encodedJpeg.subarray(0, insertAt), 0);
  let offset = insertAt;
  for (const s of extras) {
    out.set(s, offset);
    offset += s.byteLength;
  }
  out.set(encodedJpeg.subarray(insertAt), offset);
  return out;
}

async function canvasToBytes(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('No se pudo codificar la fotografía.'));
          return;
        }
        blob
          .arrayBuffer()
          .then((ab) => resolve(new Uint8Array(ab)))
          .catch(reject);
      },
      mime,
      quality
    );
  });
}

/**
 * Renders a loaded photograph at full native resolution through the non-destructive
 * PhotoDevelopState and encodes it to JPEG, PNG, or 16-bit TIFF.
 */
export async function exportDevelopedPhotoBytes(params: {
  still: LoadedStill;
  develop: PhotoDevelopState;
  settings: PhotoExportSettings;
  originalFileBytes?: Uint8Array | null;
  rgb16Input?: {
    rgb16: Uint16Array;
    width: number;
    height: number;
    inputColorSpace?: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
    inputLinear?: boolean;
  } | null;
  lookLut?: CompiledLut3D | null;
  onProgress?: (pct: number) => void;
}): Promise<{
  bytes: Uint8Array;
  ext: 'jpg' | 'png' | 'tif';
  width: number;
  height: number;
  bitDepth: 8 | 16;
}> {
  const { still, develop, settings, originalFileBytes, rgb16Input, lookLut = null, onProgress } = params;

  // Stage 5 + Pack A: True 16-bit sensor -> Multi-Core Overlapped Tile Worker -> Crop/Rotate -> ICC/EXIF Export!
  const activeRgb16 =
    rgb16Input ??
    (still.rawRgb16 && still.rawBufferWidth && still.rawBufferHeight
      ? { rgb16: still.rawRgb16, width: still.rawBufferWidth, height: still.rawBufferHeight }
      : null);

  const srcW = activeRgb16 ? activeRgb16.width : still.width;
  const srcH = activeRgb16 ? activeRgb16.height : still.height;

  const srcCanvas = document.createElement('canvas');
  let rawDeveloped;

  if (activeRgb16) {
    const inSpace =
      ('inputColorSpace' in activeRgb16 && activeRgb16.inputColorSpace) ||
      develop.raw?.outputSpace ||
      'srgb';
    const inLin = 'inputLinear' in activeRgb16 ? Boolean(activeRgb16.inputLinear) : false;
    rawDeveloped = await developPhotoTiledParallel({
      rgb16: activeRgb16.rgb16,
      width: srcW,
      height: srcH,
      develop,
      colorSpace: settings.colorSpace,
      inputColorSpace: inSpace,
      inputLinear: inLin,
      include16BitRgb: settings.format === 'tiff16',
      lookLut,
      onTileProgress: onProgress,
    });
  } else {
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('No se pudo crear el contexto de exportación.');
    ctx.drawImage(still.source, 0, 0, srcW, srcH);
    const imgData = ctx.getImageData(0, 0, srcW, srcH);
    rawDeveloped = await developPhotoTiledParallel({
      rgba: imgData.data,
      width: srcW,
      height: srcH,
      develop,
      colorSpace: settings.colorSpace,
      include16BitRgb: settings.format === 'tiff16',
      lookLut,
      onTileProgress: onProgress,
    });
  }

  // Apply non-destructive Crop, Straighten & 90-degree Rotation (preserves 16-bit RGB!)
  const developed = applyPhotoCropToOutput(rawDeveloped, develop.crop);
  const w = developed.width;
  const h = developed.height;

  if (settings.format === 'tiff16' && developed.rgb16) {
    srcCanvas.width = 0;
    srcCanvas.height = 0;
    const camTag = still.rawMeta
      ? `${still.rawMeta.cameraMake} ${still.rawMeta.cameraModel} | ISO ${Math.round(still.rawMeta.iso)} | ${still.rawMeta.bitDepth}-bit RAW | `
      : '';
    const tiffBytes = encodeRgb16Tiff({
      rgb16: developed.rgb16,
      width: w,
      height: h,
      colorSpace: settings.colorSpace,
      cameraMake: settings.preserveMetadata ? still.rawMeta?.cameraMake : undefined,
      cameraModel: settings.preserveMetadata ? still.rawMeta?.cameraModel : undefined,
      description: `${camTag}ColorSpace: ${settings.colorSpace === 'adobe_rgb' ? 'Adobe RGB (1998)' : 'sRGB IEC61966-2.1'} 16-bit`,
    });
    return { bytes: tiffBytes, ext: 'tif', width: w, height: h, bitDepth: 16 };
  }

  srcCanvas.width = w;
  srcCanvas.height = h;
  const ctx = srcCanvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo crear el contexto de exportación.');
  const outData = new ImageData(new Uint8ClampedArray(developed.rgba8), w, h);
  ctx.putImageData(outData, 0, 0);

  if (settings.format === 'png') {
    let bytes = await canvasToBytes(srcCanvas, 'image/png');
    srcCanvas.width = 0;
    srcCanvas.height = 0;
    // Embed real binary ICC profile chunk (`iCCP`) for Photoshop / Lightroom / Browsers
    bytes = injectPngIccProfile(bytes, settings.colorSpace);
    return { bytes, ext: 'png', width: w, height: h, bitDepth: 8 };
  }

  const q = Math.max(0.6, Math.min(1, settings.jpegQuality / 100));
  let jpgBytes = await canvasToBytes(srcCanvas, 'image/jpeg', q);
  srcCanvas.width = 0;
  srcCanvas.height = 0;

  // Always embed binary ICC APP2 profile matching the actual color space + EXIF APP1 (from source JPEG or LibRaw RawMetadata!)
  const exifSegs: Uint8Array[] = [];
  if (settings.preserveMetadata) {
    if (originalFileBytes) {
      exifSegs.push(...extractJpegExifSegments(originalFileBytes));
    } else if (still.rawMeta) {
      exifSegs.push(buildExifApp1FromRawMeta(still.rawMeta, settings.colorSpace));
    }
  }
  jpgBytes = injectJpegMetadataSegments(jpgBytes, exifSegs, settings.colorSpace);

  return { bytes: jpgBytes, ext: 'jpg', width: w, height: h, bitDepth: 8 };
}
