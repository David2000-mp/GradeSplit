/**
 * INTENZA Color — Binary ICC v2.1 Profile Generator & EXIF Metadata Writer (Pack A · Fase A2)
 *
 * Pure TypeScript, zero external dependencies, 100% standards-compliant:
 *  - Binary ICC v2.1 profiles for sRGB IEC61966-2.1 and Adobe RGB (1998)
 *    with exact D50 Bradford-adapted primaries (rXYZ/gXYZ/bXYZ) and TRC curves.
 *  - Binary EXIF 2.3 APP1 segment generator from LibRaw `RawMetadata` for RAW -> JPEG exports.
 *  - JPEG APP1 + APP2 (ICC_PROFILE) injector.
 *  - PNG `iCCP` chunk injector with valid zlib wrapper & IEEE CRC-32.
 */
import { RawMetadata } from '../types';
import { PhotoColorSpace } from './photoDevelopEngine';

function s15Fixed16(val: number): number {
  return Math.round(val * 65536);
}

function writeAscii(u8: Uint8Array, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    u8[offset + i] = text.charCodeAt(i) & 0x7f;
  }
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function buildXyzTag(x: number, y: number, z: number): Uint8Array {
  const b = new Uint8Array(20);
  const v = new DataView(b.buffer);
  writeAscii(b, 0, 'XYZ ');
  v.setInt32(8, s15Fixed16(x), false);
  v.setInt32(12, s15Fixed16(y), false);
  v.setInt32(16, s15Fixed16(z), false);
  return b;
}

function buildDescTag(name: string): Uint8Array {
  const asciiLen = name.length + 1;
  // ICC v2 'desc' type: sig(4) + res(4) + asciiLen(4) + ascii + unicodeLang(4) + unicodeCnt(4) + scriptCode(2) + macCnt(1) + macName(67)
  const total = pad4(12 + asciiLen + 4 + 4 + 2 + 1 + 67);
  const b = new Uint8Array(total);
  const v = new DataView(b.buffer);
  writeAscii(b, 0, 'desc');
  v.setUint32(8, asciiLen, false);
  writeAscii(b, 12, name);
  return b;
}

function buildTextTag(text: string): Uint8Array {
  const total = pad4(8 + text.length + 1);
  const b = new Uint8Array(total);
  writeAscii(b, 0, 'text');
  writeAscii(b, 8, text);
  return b;
}

function buildSrgbCurvTag(): Uint8Array {
  const count = 1024;
  const total = pad4(12 + count * 2);
  const b = new Uint8Array(total);
  const v = new DataView(b.buffer);
  writeAscii(b, 0, 'curv');
  v.setUint32(8, count, false);
  for (let i = 0; i < count; i++) {
    const x = i / (count - 1);
    const lin = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    v.setUint16(12 + i * 2, Math.max(0, Math.min(65535, Math.round(lin * 65535))), false);
  }
  return b;
}

function buildAdobeRgbCurvTag(): Uint8Array {
  // Exact Adobe RGB (1998) single-entry u8Fixed8 gamma = 563 / 256 (0x0233 = 2.19921875)
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  writeAscii(b, 0, 'curv');
  v.setUint32(8, 1, false);
  v.setUint16(12, 0x0233, false);
  return b;
}

const iccCache = new Map<PhotoColorSpace, Uint8Array>();

/**
 * Generates a valid binary ICC v2.1 profile for sRGB IEC61966-2.1 or Adobe RGB (1998).
 * Cached in memory so repeated single/batch exports allocate zero work.
 */
export function buildBinaryIccProfile(colorSpace: PhotoColorSpace): Uint8Array {
  const cached = iccCache.get(colorSpace);
  if (cached) return cached;

  const isAdobe = colorSpace === 'adobe_rgb';
  const desc = buildDescTag(isAdobe ? 'Adobe RGB (1998)' : 'sRGB IEC61966-2.1');
  const cprt = buildTextTag('Apache-2.0 INTENZA Color');
  const wtpt = buildXyzTag(0.96420288, 1.0, 0.8249054); // D50 PCS white point
  const bkpt = buildXyzTag(0.0, 0.0, 0.0);

  // Exact D65 -> D50 Bradford-adapted display primaries
  const rXYZ = isAdobe
    ? buildXyzTag(0.609741, 0.311111, 0.01947)
    : buildXyzTag(0.436066, 0.222488, 0.013916);
  const gXYZ = isAdobe
    ? buildXyzTag(0.205276, 0.625671, 0.060867)
    : buildXyzTag(0.385147, 0.716873, 0.097076);
  const bXYZ = isAdobe
    ? buildXyzTag(0.149185, 0.063217, 0.744568)
    : buildXyzTag(0.143066, 0.060608, 0.714096);

  const trc = isAdobe ? buildAdobeRgbCurvTag() : buildSrgbCurvTag();

  // 9 tags (rTRC/gTRC/bTRC share the exact same curve payload offset per ICC spec!)
  const uniqueBlocks: Array<{ sigs: string[]; data: Uint8Array }> = [
    { sigs: ['desc'], data: desc },
    { sigs: ['cprt'], data: cprt },
    { sigs: ['wtpt'], data: wtpt },
    { sigs: ['bkpt'], data: bkpt },
    { sigs: ['rXYZ'], data: rXYZ },
    { sigs: ['gXYZ'], data: gXYZ },
    { sigs: ['bXYZ'], data: bXYZ },
    { sigs: ['rTRC', 'gTRC', 'bTRC'], data: trc },
  ];

  const tagCount = 10; // desc, cprt, wtpt, bkpt, rXYZ, gXYZ, bXYZ, rTRC, gTRC, bTRC
  const headerSize = 128;
  const tagTableSize = 4 + tagCount * 12;
  let dataCursor = pad4(headerSize + tagTableSize);

  const tagEntries: Array<{ sig: string; offset: number; size: number }> = [];
  for (const blk of uniqueBlocks) {
    const off = dataCursor;
    for (const sig of blk.sigs) {
      tagEntries.push({ sig, offset: off, size: blk.data.byteLength });
    }
    dataCursor += pad4(blk.data.byteLength);
  }

  const totalSize = dataCursor;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // ICC v2.1 Header (128 bytes, Big-Endian)
  view.setUint32(0, totalSize, false); // Profile size
  writeAscii(out, 4, 'INTZ'); // Preferred CMM
  view.setUint32(8, 0x02100000, false); // Version 2.1.0
  writeAscii(out, 12, 'mntr'); // Display device profile
  writeAscii(out, 16, 'RGB '); // Data color space
  writeAscii(out, 20, 'XYZ '); // PCS
  // DateTime (2026-01-01 00:00:00)
  view.setUint16(24, 2026, false);
  view.setUint16(26, 1, false);
  view.setUint16(28, 1, false);
  writeAscii(out, 36, 'acsp'); // Mandatory ICC signature
  writeAscii(out, 40, 'MSFT'); // Primary platform
  writeAscii(out, 48, 'INTZ'); // Device manufacturer
  // Rendering intent = 0 (Perceptual) at offset 64
  // PCS illuminant D50 at offset 68
  view.setInt32(68, s15Fixed16(0.96420288), false);
  view.setInt32(72, s15Fixed16(1.0), false);
  view.setInt32(76, s15Fixed16(0.8249054), false);
  writeAscii(out, 80, 'INTZ'); // Creator

  // Tag Table
  view.setUint32(128, tagEntries.length, false);
  let tp = 132;
  for (const t of tagEntries) {
    writeAscii(out, tp, t.sig);
    view.setUint32(tp + 4, t.offset, false);
    view.setUint32(tp + 8, t.size, false);
    tp += 12;
  }

  // Write unique data blocks
  let dp = pad4(headerSize + tagTableSize);
  for (const blk of uniqueBlocks) {
    out.set(blk.data, dp);
    dp += pad4(blk.data.byteLength);
  }

  iccCache.set(colorSpace, out);
  return out;
}

/**
 * Builds a standards-compliant JPEG APP2 ICC_PROFILE segment (FF E2).
 */
export function buildJpegIccApp2Segment(colorSpace: PhotoColorSpace): Uint8Array {
  const icc = buildBinaryIccProfile(colorSpace);
  const header = new TextEncoder().encode('ICC_PROFILE\0');
  // Marker (2) + Length (2) + "ICC_PROFILE\0" (12) + seqNo (1) + numMarkers (1) + icc
  const segPayloadLen = 2 + header.length + 2 + icc.byteLength;
  const seg = new Uint8Array(2 + segPayloadLen);
  seg[0] = 0xff;
  seg[1] = 0xe2; // APP2
  seg[2] = (segPayloadLen >> 8) & 0xff;
  seg[3] = segPayloadLen & 0xff;
  seg.set(header, 4);
  seg[4 + header.length] = 1; // Chunk 1 of 1
  seg[5 + header.length] = 1;
  seg.set(icc, 6 + header.length);
  return seg;
}

/**
 * Builds a complete binary EXIF 2.3 APP1 segment (FF E1) directly from LibRaw `RawMetadata`
 * so RAW -> JPEG exports preserve Make, Model, LensModel, ISO, Shutter, Aperture, Focal Length,
 * DateTime, Software, and ColorSpace cleanly for Photoshop, Lightroom & Windows Photos!
 */
export function buildExifApp1FromRawMeta(
  meta: RawMetadata,
  colorSpace: PhotoColorSpace
): Uint8Array {
  const enc = new TextEncoder();
  const makeStr = `${(meta.cameraMake || 'Camera').trim()}\0`;
  const modelStr = `${(meta.cameraModel || 'RAW').trim()}\0`;
  const swStr = 'INTENZA Color Photo Studio\0';
  const lensStr = meta.lensModel ? `${meta.lensModel.trim()}\0` : '';

  const dt = meta.timestamp && meta.timestamp > 0 ? new Date(meta.timestamp * 1000) : new Date();
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${dt.getFullYear()}:${pad2(dt.getMonth() + 1)}:${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}\0`;

  // Little-endian TIFF payload inside EXIF APP1
  const buf = new ArrayBuffer(2048);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);

  // TIFF Header inside EXIF (starts at offset 0 of TIFF block)
  u8[0] = 0x49; // 'I'
  u8[1] = 0x49; // 'I'
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true); // IFD0 offset = 8

  interface ExifTagSpec {
    tag: number;
    type: number; // 2=ASCII, 3=SHORT, 4=LONG, 5=RATIONAL, 7=UNDEFINED
    count: number;
    inlineVal?: number;
    ascii?: Uint8Array;
    rational?: [number, number];
  }

  const ifd0Tags: ExifTagSpec[] = [
    { tag: 0x010f, type: 2, count: makeStr.length, ascii: enc.encode(makeStr) },
    { tag: 0x0110, type: 2, count: modelStr.length, ascii: enc.encode(modelStr) },
    { tag: 0x0112, type: 3, count: 1, inlineVal: 1 }, // Orientation = Normal (LibRaw already rotated)
    { tag: 0x0131, type: 2, count: swStr.length, ascii: enc.encode(swStr) },
    { tag: 0x0132, type: 2, count: dateStr.length, ascii: enc.encode(dateStr) },
    { tag: 0x8769, type: 4, count: 1, inlineVal: 0 }, // ExifIFD pointer (patched below)
  ];

  const exifTags: ExifTagSpec[] = [];
  if (meta.shutterSec > 0 && Number.isFinite(meta.shutterSec)) {
    const num = meta.shutterSec >= 1 ? Math.round(meta.shutterSec * 1000) : 1000;
    const den = meta.shutterSec >= 1 ? 1000 : Math.max(1, Math.round(1000 / meta.shutterSec));
    exifTags.push({ tag: 0x829a, type: 5, count: 1, rational: [num, den] });
  }
  if (meta.aperture > 0 && Number.isFinite(meta.aperture)) {
    exifTags.push({ tag: 0x829d, type: 5, count: 1, rational: [Math.round(meta.aperture * 100), 100] });
  }
  if (meta.iso > 0 && Number.isFinite(meta.iso)) {
    exifTags.push({ tag: 0x8827, type: 3, count: 1, inlineVal: Math.min(65535, Math.round(meta.iso)) });
  }
  // ExifVersion "0232" inline (4 bytes)
  exifTags.push({ tag: 0x9000, type: 7, count: 4, inlineVal: 0x32333230 });
  if (meta.focalLengthMm > 0 && Number.isFinite(meta.focalLengthMm)) {
    exifTags.push({ tag: 0x920a, type: 5, count: 1, rational: [Math.round(meta.focalLengthMm * 10), 10] });
  }
  // ColorSpace: 1 = sRGB, 0xFFFF = Uncalibrated (standard EXIF 2.3 for Adobe RGB with ICC profile)
  exifTags.push({ tag: 0xa001, type: 3, count: 1, inlineVal: colorSpace === 'srgb' ? 1 : 0xffff });
  if (lensStr) {
    exifTags.push({ tag: 0xa434, type: 2, count: lensStr.length, ascii: enc.encode(lensStr) });
  }

  ifd0Tags.sort((a, b) => a.tag - b.tag);
  exifTags.sort((a, b) => a.tag - b.tag);

  let cursor = 8 + 2 + ifd0Tags.length * 12 + 4;
  let exifPtrEntryOffset = 0;

  const writeIfd = (startOffset: number, tags: ExifTagSpec[]) => {
    let p = startOffset;
    view.setUint16(p, tags.length, true);
    p += 2;
    for (const t of tags) {
      view.setUint16(p, t.tag, true);
      view.setUint16(p + 2, t.type, true);
      view.setUint32(p + 4, t.count, true);
      if (t.tag === 0x8769) {
        exifPtrEntryOffset = p + 8;
        view.setUint32(p + 8, 0, true);
      } else if (t.ascii) {
        if (t.ascii.byteLength <= 4) {
          u8.set(t.ascii, p + 8);
        } else {
          view.setUint32(p + 8, cursor, true);
          u8.set(t.ascii, cursor);
          cursor += t.ascii.byteLength + (t.ascii.byteLength % 2);
        }
      } else if (t.rational) {
        view.setUint32(p + 8, cursor, true);
        view.setUint32(cursor, t.rational[0], true);
        view.setUint32(cursor + 4, t.rational[1], true);
        cursor += 8;
      } else {
        if (t.type === 3) view.setUint16(p + 8, t.inlineVal ?? 0, true);
        else view.setUint32(p + 8, t.inlineVal ?? 0, true);
      }
      p += 12;
    }
    view.setUint32(p, 0, true); // Next IFD = 0
  };

  writeIfd(8, ifd0Tags);
  const exifIfdOffset = cursor;
  view.setUint32(exifPtrEntryOffset, exifIfdOffset, true);
  cursor = exifIfdOffset + 2 + exifTags.length * 12 + 4;
  writeIfd(exifIfdOffset, exifTags);

  const tiffBytes = u8.subarray(0, cursor);
  const exifHdr = enc.encode('Exif\0\0');
  const segLen = 2 + exifHdr.byteLength + tiffBytes.byteLength;
  const app1 = new Uint8Array(2 + segLen);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1[2] = (segLen >> 8) & 0xff;
  app1[3] = segLen & 0xff;
  app1.set(exifHdr, 4);
  app1.set(tiffBytes, 4 + exifHdr.byteLength);
  return app1;
}

// IEEE 802.3 CRC-32 for PNG chunks
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * Wraps bytes in a 100% standards-compliant RFC 1950 zlib stream (stored uncompressed DEFLATE block).
 * Fast, synchronous, zero external dependencies, valid in every PNG reader (libpng, Photoshop, Chrome).
 */
function wrapZlibStored(data: Uint8Array): Uint8Array {
  const maxBlk = 65535;
  const numBlks = Math.max(1, Math.ceil(data.length / maxBlk));
  const out = new Uint8Array(2 + data.length + numBlks * 5 + 4);
  out[0] = 0x78; // CMF: DEFLATE, 32K window
  out[1] = 0x01; // FLG: no dict, check bits valid ((0x78*256+0x01)%31 === 0)
  let p = 2;
  let off = 0;
  for (let b = 0; b < numBlks; b++) {
    const len = Math.min(maxBlk, data.length - off);
    const isFinal = b === numBlks - 1 ? 1 : 0;
    out[p++] = isFinal; // BFINAL | BTYPE=00 (stored)
    out[p++] = len & 0xff;
    out[p++] = (len >> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[p++] = nlen & 0xff;
    out[p++] = (nlen >> 8) & 0xff;
    out.set(data.subarray(off, off + len), p);
    p += len;
    off += len;
  }
  const adler = adler32(data);
  out[p++] = (adler >>> 24) & 0xff;
  out[p++] = (adler >>> 16) & 0xff;
  out[p++] = (adler >>> 8) & 0xff;
  out[p++] = adler & 0xff;
  return out;
}

/**
 * Injects a standards-compliant PNG `iCCP` chunk with the real binary ICC profile
 * right after the `IHDR` chunk so Photoshop, Lightroom & browsers recognize sRGB / Adobe RGB.
 */
export function injectPngIccProfile(pngBytes: Uint8Array, colorSpace: PhotoColorSpace): Uint8Array {
  // Verify PNG signature (8 bytes) + IHDR chunk (4 len + 4 type + 13 data + 4 crc = 25 bytes)
  if (pngBytes.length < 33 || pngBytes[0] !== 0x89 || pngBytes[1] !== 0x50) {
    return pngBytes;
  }
  const ihdrLen =
    ((pngBytes[8] << 24) | (pngBytes[9] << 16) | (pngBytes[10] << 8) | pngBytes[11]) >>> 0;
  const insertAt = 8 + 4 + 4 + ihdrLen + 4;
  if (insertAt > pngBytes.length) return pngBytes;

  const profileName = new TextEncoder().encode(
    colorSpace === 'adobe_rgb' ? 'Adobe RGB (1998)\0' : 'sRGB IEC61966-2.1\0'
  );
  const iccRaw = buildBinaryIccProfile(colorSpace);
  const iccZlib = wrapZlibStored(iccRaw);

  // iCCP payload: profileName + \0 + compressionMethod(0) + compressedProfile
  const payloadLen = profileName.byteLength + 1 + iccZlib.byteLength;
  const chunk = new Uint8Array(4 + 4 + payloadLen + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payloadLen, false);
  writeAscii(chunk, 4, 'iCCP');
  chunk.set(profileName, 8);
  chunk[8 + profileName.byteLength] = 0; // Deflate method
  chunk.set(iccZlib, 9 + profileName.byteLength);
  const chunkCrc = crc32(chunk.subarray(4, 8 + payloadLen));
  view.setUint32(8 + payloadLen, chunkCrc, false);

  const out = new Uint8Array(pngBytes.byteLength + chunk.byteLength);
  out.set(pngBytes.subarray(0, insertAt), 0);
  out.set(chunk, insertAt);
  out.set(pngBytes.subarray(insertAt), insertAt + chunk.byteLength);
  return out;
}
