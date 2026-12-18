/**
 * INTENZA Color — Binary ICC Profile & Color Space Header Reader
 *
 * Parses real embedded color profile metadata from raw image bytes without external libraries:
 *  - JPEG: APP2 (0xFFE2) "ICC_PROFILE\0" multi-chunk assembly -> ICC 'desc'/'mluc' tag
 *  - PNG:  'iCCP' profile name, 'cICP' (CICP primaries), and 'sRGB' rendering intent chunks
 *  - TIFF: Classic IFD tag 34675 (0x8773) ICCProfile -> ICC 'desc'/'mluc' tag
 *
 * Detects Display P3, Adobe RGB (1998), ProPhoto RGB, Rec.2020, and sRGB, and flags
 * wide-gamut references so colorists get an honest warning before matching in Rec.709.
 */

export interface DetectedIccInfo {
  profileName: string;
  gamut: 'sRGB / Rec.709' | 'Display P3' | 'Adobe RGB (1998)' | 'ProPhoto RGB' | 'Rec.2020' | 'Custom ICC' | 'Untagged (sRGB)';
  embedded: boolean;
  wideGamutWarning: string | null;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i++) {
    const ch = bytes[i];
    if (ch === 0) break;
    if (ch >= 32 && ch <= 126) out += String.fromCharCode(ch);
  }
  return out.trim();
}

function readU32BE(b: Uint8Array, o: number): number {
  if (o + 4 > b.length) return 0;
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function readU16BE(b: Uint8Array, o: number): number {
  if (o + 2 > b.length) return 0;
  return (b[o] << 8) | b[o + 1];
}

function readU16LE(b: Uint8Array, o: number): number {
  if (o + 2 > b.length) return 0;
  return b[o] | (b[o + 1] << 8);
}

function readU32LE(b: Uint8Array, o: number): number {
  if (o + 4 > b.length) return 0;
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

/** Extracts the human-readable 'desc' tag from an ICC v2 or v4 binary profile */
export function parseIccDescription(icc: Uint8Array): string | null {
  if (icc.length < 132) return null;
  // ICC signature 'acsp' at offset 36
  if (readAscii(icc, 36, 4) !== 'acsp') return null;

  const tagCount = readU32BE(icc, 128);
  const safeCount = Math.min(tagCount, 128);
  for (let i = 0; i < safeCount; i++) {
    const entry = 132 + i * 12;
    if (entry + 12 > icc.length) break;
    const sig = readAscii(icc, entry, 4);
    if (sig !== 'desc') continue;
    const offset = readU32BE(icc, entry + 4);
    const size = readU32BE(icc, entry + 8);
    if (offset + 12 > icc.length || size < 12) continue;

    const tagType = readAscii(icc, offset, 4);
    if (tagType === 'desc') {
      // ICC v2 textDescriptionType: [4 type][4 reserved][4 asciiLen][ascii...]
      const asciiLen = readU32BE(icc, offset + 8);
      const str = readAscii(icc, offset + 12, Math.min(asciiLen, size - 12));
      if (str) return str;
    } else if (tagType === 'mluc') {
      // ICC v4 multiLocalizedUnicodeType: [4 type][4 res][4 count][4 recSize][records...]
      const count = readU32BE(icc, offset + 8);
      if (count >= 1 && offset + 28 <= icc.length) {
        const strLen = readU32BE(icc, offset + 20);
        const strOff = readU32BE(icc, offset + 24);
        const start = offset + strOff;
        if (start + strLen <= icc.length && strLen >= 2) {
          let utf16 = '';
          for (let j = 0; j + 1 < strLen; j += 2) {
            const code = (icc[start + j] << 8) | icc[start + j + 1];
            if (code >= 32 && code <= 126) utf16 += String.fromCharCode(code);
          }
          if (utf16.trim()) return utf16.trim();
        }
      }
    }
  }
  return null;
}

function classifyProfileName(rawName: string): DetectedIccInfo {
  const lower = rawName.toLowerCase();
  if (lower.includes('display p3') || lower.includes('dci-p3') || lower.includes('p3')) {
    return {
      profileName: rawName,
      gamut: 'Display P3',
      embedded: true,
      wideGamutWarning:
        'Referencia con perfil Display P3 (gama amplia): las métricas ΔE2000 se evalúan en sRGB/Rec.709 D65; confirma la gestión de color al igualar.',
    };
  }
  if (lower.includes('adobe rgb') || lower.includes('adobergb') || lower.includes('argb')) {
    return {
      profileName: rawName,
      gamut: 'Adobe RGB (1998)',
      embedded: true,
      wideGamutWarning:
        'Referencia en Adobe RGB (1998): verdes y cianes pueden exceder Rec.709; evita sobre-saturar al igualar hacia vídeo.',
    };
  }
  if (lower.includes('prophoto') || lower.includes('romm')) {
    return {
      profileName: rawName,
      gamut: 'ProPhoto RGB',
      embedded: true,
      wideGamutWarning:
        'Referencia en ProPhoto RGB (gama ultra-amplia): se recomienda revisar recorte de gamut al trabajar en Rec.709.',
    };
  }
  if (lower.includes('2020') || lower.includes('bt2020') || lower.includes('rec2020')) {
    return {
      profileName: rawName,
      gamut: 'Rec.2020',
      embedded: true,
      wideGamutWarning:
        'Referencia etiquetada como Rec.2020 (gama amplia HDR/UHD).',
    };
  }
  if (lower.includes('srgb') || lower.includes('709') || lower.includes('iec61966')) {
    return {
      profileName: rawName,
      gamut: 'sRGB / Rec.709',
      embedded: true,
      wideGamutWarning: null,
    };
  }
  return {
    profileName: rawName,
    gamut: 'Custom ICC',
    embedded: true,
    wideGamutWarning: `Perfil ICC personalizado detectado (${rawName}).`,
  };
}

function detectJpegIcc(bytes: Uint8Array): DetectedIccInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const chunks = new Map<number, Uint8Array>();
  let totalChunks = 0;
  let pos = 2;
  const maxScan = Math.min(bytes.length, 512 * 1024);

  while (pos + 4 < maxScan) {
    if (bytes[pos] !== 0xff) break;
    while (pos < maxScan && bytes[pos] === 0xff) pos++;
    if (pos >= maxScan) break;
    const marker = bytes[pos++];
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    if (pos + 2 > bytes.length) break;
    const segLen = readU16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.length) break;

    if (marker === 0xe2 && segLen > 16) {
      const sig = readAscii(bytes, pos + 2, 12);
      if (sig === 'ICC_PROFILE') {
        const seq = bytes[pos + 14];
        const count = bytes[pos + 15];
        if (seq >= 1 && count >= 1 && seq <= 64) {
          totalChunks = Math.max(totalChunks, count);
          chunks.set(seq, bytes.subarray(pos + 16, pos + segLen));
        }
      }
    }
    pos += segLen;
  }

  if (chunks.size === 0) return null;
  let totalLen = 0;
  for (let i = 1; i <= totalChunks; i++) {
    const part = chunks.get(i);
    if (!part) return null;
    totalLen += part.length;
  }
  const assembled = new Uint8Array(totalLen);
  let off = 0;
  for (let i = 1; i <= totalChunks; i++) {
    const part = chunks.get(i)!;
    assembled.set(part, off);
    off += part.length;
  }
  const desc = parseIccDescription(assembled);
  return desc ? classifyProfileName(desc) : classifyProfileName('ICC embebido (JPEG)');
}

function detectPngIcc(bytes: Uint8Array): DetectedIccInfo | null {
  if (
    bytes.length < 20 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    return null;
  }
  let pos = 8;
  let hasSrgb = false;
  const maxScan = Math.min(bytes.length, 512 * 1024);

  while (pos + 12 <= maxScan) {
    const len = readU32BE(bytes, pos);
    const type = readAscii(bytes, pos + 4, 4);
    const dataStart = pos + 8;
    if (type === 'IDAT' || type === 'IEND') break;
    if (dataStart + len > bytes.length) break;

    if (type === 'iCCP' && len > 2) {
      const name = readAscii(bytes, dataStart, Math.min(80, len));
      if (name) return classifyProfileName(name);
    } else if (type === 'cICP' && len >= 4) {
      const primaries = bytes[dataStart];
      if (primaries === 12) return classifyProfileName('Display P3 (PNG cICP)');
      if (primaries === 9) return classifyProfileName('Rec.2020 (PNG cICP)');
      if (primaries === 1) return classifyProfileName('sRGB / Rec.709 (PNG cICP)');
    } else if (type === 'sRGB') {
      hasSrgb = true;
    }

    pos = dataStart + len + 4; // skip CRC
  }

  if (hasSrgb) {
    return {
      profileName: 'sRGB IEC61966-2.1 (PNG sRGB)',
      gamut: 'sRGB / Rec.709',
      embedded: true,
      wideGamutWarning: null,
    };
  }
  return null;
}

function detectTiffIcc(bytes: Uint8Array): DetectedIccInfo | null {
  if (bytes.length < 16) return null;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  if (!le && !be) return null;

  const u16 = (o: number) => (le ? readU16LE(bytes, o) : readU16BE(bytes, o));
  const u32 = (o: number) => (le ? readU32LE(bytes, o) : readU32BE(bytes, o));

  const ifdOff = u32(4);
  if (ifdOff + 2 > bytes.length) return null;
  const entryCount = Math.min(u16(ifdOff), 256);

  for (let i = 0; i < entryCount; i++) {
    const e = ifdOff + 2 + i * 12;
    if (e + 12 > bytes.length) break;
    const tag = u16(e);
    if (tag === 34675) {
      const count = u32(e + 4);
      const valOff = u32(e + 8);
      if (count >= 132 && valOff + count <= bytes.length) {
        const desc = parseIccDescription(bytes.subarray(valOff, valOff + count));
        return desc ? classifyProfileName(desc) : classifyProfileName('ICC embebido (TIFF)');
      }
    }
  }
  return null;
}

/**
 * Inspects raw image file bytes (JPEG, PNG, TIFF) and returns its detected ICC color profile.
 */
export function detectIccProfileFromBytes(bytes: Uint8Array): DetectedIccInfo {
  const detected = detectJpegIcc(bytes) || detectPngIcc(bytes) || detectTiffIcc(bytes);
  if (detected) return detected;
  return {
    profileName: 'Sin perfil embebido (asumido sRGB / Rec.709 D65)',
    gamut: 'Untagged (sRGB)',
    embedded: false,
    wideGamutWarning: null,
  };
}
