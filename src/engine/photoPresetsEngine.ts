/**
 * INTENZA Color — Photographic Presets & Collections Engine (Stage 4)
 *
 * Full non-destructive Lightroom/Photoshop-style develop preset manager:
 * - Built-in curated collections (Retrato, Paisaje, Blanco y Negro, Urbano)
 * - Custom user presets & custom categories/collections
 * - Non-destructive application (deep clone so post-apply edits never mutate the original preset)
 * - Import / Export `.json` preset packs
 * - Photo Clipboard (`Ctrl+C`/`Ctrl+V`/`Ctrl+Shift+V`) with selective attribute paste
 */
import {
  clonePhotoDevelop,
  DEFAULT_PHOTO_DEVELOP,
  normalizePhotoDevelop,
  PhotoDevelopState,
} from './photoDevelopEngine';

export interface PhotoPreset {
  id: string;
  name: string;
  category: string;
  description?: string;
  builtIn?: boolean;
  createdAt: string;
  develop: PhotoDevelopState;
}

export interface PhotoPresetExportPack {
  schema: 'intenza-photo-presets-v1';
  exportedAt: string;
  categories: string[];
  presets: PhotoPreset[];
}

export interface PhotoAttributeSelection {
  raw?: boolean; // LibRaw sensor pre-conversion settings
  light: boolean; // exposure, contrast, highlights, shadows, whites, blacks
  color: boolean; // temp, tint, vibrance, saturation
  presence: boolean; // texture, clarity, dehaze
  look?: boolean; // Film Engine / .cube LUT look
  curves: boolean; // rgbCurves
  hsl: boolean; // 6-color HSL
  colorGrading?: boolean; // 3-way Shadows/Midtones/Highlights color grading
  masks?: boolean; // Local non-destructive masks
  detail: boolean; // sharpen + denoise
  optics?: boolean; // Grain, Halation, Vignette & Lens CA
}

export const DEFAULT_PHOTO_ATTR_SELECTION: PhotoAttributeSelection = {
  raw: true,
  light: true,
  color: true,
  presence: true,
  look: true,
  curves: true,
  hsl: true,
  colorGrading: true,
  masks: true,
  detail: true,
  optics: true,
};

export interface PhotoClipboardPacket {
  schema: 'intenza-photo-clipboard-v1';
  copiedAt: number;
  sourceLabel: string;
  develop: PhotoDevelopState;
}

const PHOTO_PRESETS_KEY = 'intenza_photo_presets_v1';
const PHOTO_CATEGORIES_KEY = 'intenza_photo_categories_v1';
const PHOTO_CLIPBOARD_KEY = 'intenza_photo_clipboard_v1';
export const PHOTO_CLIPBOARD_EVENT = 'intenza:photo-clipboard-changed';

export const DEFAULT_PHOTO_CATEGORIES = [
  'Retrato & Editorial',
  'Paisaje & Viaje',
  'Blanco y Negro',
  'Urbano & Nocturno',
  'Mis Estilos',
];

function makePreset(
  id: string,
  name: string,
  category: string,
  description: string,
  patch: Partial<PhotoDevelopState>
): PhotoPreset {
  return {
    id,
    name,
    category,
    description,
    builtIn: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    develop: normalizePhotoDevelop(patch),
  };
}

export const BUILTIN_PHOTO_PRESETS: PhotoPreset[] = [
  // Retrato & Editorial
  makePreset(
    'builtin-portrait-natural',
    'Retrato Natural',
    'Retrato & Editorial',
    'Piel limpia, altas luces suaves y micro-contraste contenido.',
    {
      exposure: 0.1,
      contrast: 12,
      highlights: -26,
      shadows: 24,
      whites: 8,
      blacks: -6,
      temp: 6,
      tint: 2,
      vibrance: 14,
      saturation: -4,
      texture: -10,
      clarity: -6,
      sharpenAmount: 22,
      sharpenMasking: 65,
      denoiseLuma: 12,
      denoiseChroma: 18,
    }
  ),
  makePreset(
    'builtin-portrait-warm-editorial',
    'Editorial Piel Cálida',
    'Retrato & Editorial',
    'Contraste editorial suave con dorados cálidos y negros ligeramente elevados.',
    {
      exposure: 0.05,
      contrast: 18,
      highlights: -32,
      shadows: 18,
      whites: 6,
      blacks: 8,
      temp: 14,
      tint: 4,
      vibrance: 18,
      saturation: -8,
      clarity: 6,
      rgbCurves: {
        y: [0.03, 0.24, 0.51, 0.77, 0.98],
        r: [0, 0.25, 0.51, 0.76, 1],
        g: [0, 0.25, 0.5, 0.75, 1],
        b: [0.02, 0.24, 0.48, 0.73, 0.96],
      },
      sharpenAmount: 26,
      sharpenMasking: 60,
    }
  ),
  makePreset(
    'builtin-portrait-studio-soft',
    'Estudio Contraste Suave',
    'Retrato & Editorial',
    'Rango tonal equilibrado para retratos con luz controlada.',
    {
      contrast: 14,
      highlights: -20,
      shadows: 28,
      whites: 12,
      blacks: -10,
      vibrance: 10,
      texture: -6,
      sharpenAmount: 28,
      sharpenMasking: 55,
    }
  ),

  // Paisaje & Viaje
  makePreset(
    'builtin-landscape-crisp',
    'Paisaje Nítido',
    'Paisaje & Viaje',
    'Recuperación de cielo, claridad en medios tonos y verdes naturales.',
    {
      contrast: 18,
      highlights: -42,
      shadows: 34,
      whites: 16,
      blacks: -14,
      temp: 4,
      vibrance: 26,
      saturation: 4,
      texture: 16,
      clarity: 22,
      dehaze: 18,
      sharpenAmount: 38,
      sharpenRadius: 1.3,
      sharpenMasking: 35,
    }
  ),
  makePreset(
    'builtin-landscape-golden',
    'Hora Dorada',
    'Paisaje & Viaje',
    'Atmósfera cálida de atardecer preservando detalle en altas luces.',
    {
      exposure: 0.12,
      contrast: 16,
      highlights: -38,
      shadows: 26,
      whites: 10,
      blacks: -8,
      temp: 26,
      tint: 6,
      vibrance: 24,
      saturation: 6,
      clarity: 12,
      dehaze: 10,
      sharpenAmount: 28,
      sharpenMasking: 40,
    }
  ),
  makePreset(
    'builtin-landscape-dehaze',
    'Despejar Neblina Pro',
    'Paisaje & Viaje',
    'Elimina bruma atmosférica y restaura profundidad y contraste lejano.',
    {
      contrast: 14,
      highlights: -34,
      shadows: 22,
      whites: 14,
      blacks: -12,
      vibrance: 16,
      texture: 12,
      clarity: 18,
      dehaze: 42,
      sharpenAmount: 34,
      sharpenMasking: 40,
    }
  ),

  // Blanco y Negro
  makePreset(
    'builtin-bw-classic',
    'B&N Clásico Contraste',
    'Blanco y Negro',
    'Monocromo nítido con negros profundos y medios tonos esculpidos.',
    {
      contrast: 34,
      highlights: -24,
      shadows: 18,
      whites: 24,
      blacks: -22,
      saturation: -100,
      texture: 14,
      clarity: 26,
      sharpenAmount: 36,
      sharpenMasking: 30,
    }
  ),
  makePreset(
    'builtin-bw-silver-soft',
    'B&N Tono Plata Suave',
    'Blanco y Negro',
    'Grises amplios y delicados inspirados en papel fotográfico mate.',
    {
      contrast: 14,
      highlights: -18,
      shadows: 32,
      whites: 10,
      blacks: 8,
      saturation: -100,
      clarity: 10,
      rgbCurves: {
        y: [0.04, 0.26, 0.52, 0.76, 0.96],
        r: [0, 0.25, 0.5, 0.75, 1],
        g: [0, 0.25, 0.5, 0.75, 1],
        b: [0, 0.25, 0.5, 0.75, 1],
      },
      sharpenAmount: 22,
      sharpenMasking: 45,
    }
  ),

  // Urbano & Nocturno
  makePreset(
    'builtin-urban-night-clean',
    'Nocturno Limpio',
    'Urbano & Nocturno',
    'Reduce ruido de color/luminancia nocturno, protege luces urbanas y enfría sombras.',
    {
      exposure: 0.15,
      contrast: 22,
      highlights: -48,
      shadows: 32,
      whites: 10,
      blacks: -12,
      temp: -12,
      tint: 4,
      vibrance: 20,
      clarity: 14,
      dehaze: 12,
      sharpenAmount: 24,
      sharpenMasking: 65,
      denoiseLuma: 38,
      denoiseChroma: 48,
    }
  ),
  makePreset(
    'builtin-urban-architecture',
    'Arquitectura Claridad',
    'Urbano & Nocturno',
    'Micro-contraste geométrico, detalle fino y neutralidad cromática.',
    {
      contrast: 24,
      highlights: -30,
      shadows: 26,
      whites: 18,
      blacks: -16,
      temp: -4,
      vibrance: 10,
      saturation: -8,
      texture: 24,
      clarity: 32,
      dehaze: 16,
      sharpenAmount: 44,
      sharpenRadius: 1.1,
      sharpenMasking: 25,
    }
  ),
];

export function loadUserPhotoPresets(): PhotoPreset[] {
  try {
    const raw = localStorage.getItem(PHOTO_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PhotoPreset[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
      .map((p) => ({
        ...p,
        builtIn: false,
        category: p.category || 'Mis Estilos',
        develop: normalizePhotoDevelop(p.develop),
      }));
  } catch {
    return [];
  }
}

export function saveUserPhotoPresets(presets: PhotoPreset[]) {
  try {
    const onlyUser = presets.filter((p) => !p.builtIn);
    localStorage.setItem(PHOTO_PRESETS_KEY, JSON.stringify(onlyUser));
  } catch {
    // ignore storage quota errors
  }
}

export function loadPhotoCategories(): string[] {
  try {
    const raw = localStorage.getItem(PHOTO_CATEGORIES_KEY);
    if (!raw) return [...DEFAULT_PHOTO_CATEGORIES];
    const parsed = JSON.parse(raw) as string[];
    if (!Array.isArray(parsed)) return [...DEFAULT_PHOTO_CATEGORIES];
    const merged = [...DEFAULT_PHOTO_CATEGORIES];
    for (const c of parsed) {
      const clean = String(c || '').trim();
      if (clean && !merged.includes(clean)) merged.push(clean);
    }
    return merged;
  } catch {
    return [...DEFAULT_PHOTO_CATEGORIES];
  }
}

export function savePhotoCategories(categories: string[]) {
  try {
    localStorage.setItem(PHOTO_CATEGORIES_KEY, JSON.stringify(categories));
  } catch {
    // ignore
  }
}

export function createUserPhotoPreset(params: {
  name: string;
  category: string;
  description?: string;
  develop: PhotoDevelopState;
}): PhotoPreset {
  return {
    id: `photo-preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: params.name.trim() || 'Estilo Fotográfico',
    category: params.category.trim() || 'Mis Estilos',
    description: params.description?.trim() || undefined,
    builtIn: false,
    createdAt: new Date().toISOString(),
    develop: clonePhotoDevelop(params.develop),
  };
}

/**
 * Applies a preset non-destructively (returns a fresh deep clone of the preset's develop state
 * so any subsequent edits by the user NEVER mutate the stored preset).
 */
export function applyPhotoPresetNonDestructive(preset: PhotoPreset): PhotoDevelopState {
  return clonePhotoDevelop(preset.develop);
}

/** Checks if the active develop state has been modified after applying a preset. */
export function isDevelopModifiedFromPreset(current: PhotoDevelopState, preset?: PhotoPreset | null): boolean {
  if (!preset) return false;
  return JSON.stringify(normalizePhotoDevelop(current)) !== JSON.stringify(normalizePhotoDevelop(preset.develop));
}

export function serializePhotoPresetsPack(presets: PhotoPreset[], categories: string[]): string {
  const pack: PhotoPresetExportPack = {
    schema: 'intenza-photo-presets-v1',
    exportedAt: new Date().toISOString(),
    categories,
    presets: presets.map((p) => ({
      ...p,
      builtIn: false,
      develop: clonePhotoDevelop(p.develop),
    })),
  };
  return JSON.stringify(pack, null, 2);
}

export function parseImportedPhotoPresets(jsonText: string): {
  presets: PhotoPreset[];
  categories: string[];
} {
  const parsed = JSON.parse(jsonText) as Partial<PhotoPresetExportPack> | PhotoPreset[];
  const rawList: PhotoPreset[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.presets)
      ? parsed.presets
      : [];

  const presets: PhotoPreset[] = rawList
    .filter((p) => p && typeof p.name === 'string' && p.develop)
    .map((p, idx) => ({
      id: `imported-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
      name: p.name.trim() || `Preset importado ${idx + 1}`,
      category: String(p.category || 'Mis Estilos').trim() || 'Mis Estilos',
      description: p.description,
      builtIn: false,
      createdAt: p.createdAt || new Date().toISOString(),
      develop: normalizePhotoDevelop(p.develop),
    }));

  const catSet = new Set<string>(
    Array.isArray(!Array.isArray(parsed) ? parsed?.categories : null)
      ? ((parsed as PhotoPresetExportPack).categories || [])
      : []
  );
  for (const p of presets) catSet.add(p.category);

  return { presets, categories: Array.from(catSet).filter(Boolean) };
}

export function applyPhotoClipboardSelective(
  packet: PhotoClipboardPacket,
  target: PhotoDevelopState,
  selection: Partial<PhotoAttributeSelection> = DEFAULT_PHOTO_ATTR_SELECTION
): PhotoDevelopState {
  const sel: PhotoAttributeSelection = { ...DEFAULT_PHOTO_ATTR_SELECTION, ...selection };
  const src = normalizePhotoDevelop(packet.develop);
  const next = clonePhotoDevelop(target);

  if (sel.raw !== false && src.raw) {
    next.raw = clonePhotoDevelop(src).raw;
  }
  if (sel.light) {
    next.exposure = src.exposure;
    next.contrast = src.contrast;
    next.highlights = src.highlights;
    next.shadows = src.shadows;
    next.whites = src.whites;
    next.blacks = src.blacks;
  }
  if (sel.color) {
    next.temp = src.temp;
    next.tint = src.tint;
    next.vibrance = src.vibrance;
    next.saturation = src.saturation;
  }
  if (sel.presence) {
    next.texture = src.texture;
    next.clarity = src.clarity;
    next.dehaze = src.dehaze;
  }
  if (sel.look !== false) {
    next.look = clonePhotoDevelop(src).look;
  }
  if (sel.curves) {
    next.rgbCurves = clonePhotoDevelop(src).rgbCurves;
  }
  if (sel.hsl) {
    next.hsl = clonePhotoDevelop(src).hsl;
  }
  if (sel.colorGrading !== false) {
    next.colorGrading = clonePhotoDevelop(src).colorGrading;
  }
  if (sel.masks !== false) {
    next.masks = clonePhotoDevelop(src).masks;
  }
  if (sel.detail) {
    next.sharpenAmount = src.sharpenAmount;
    next.sharpenRadius = src.sharpenRadius;
    next.sharpenMasking = src.sharpenMasking;
    next.denoiseLuma = src.denoiseLuma;
    next.denoiseChroma = src.denoiseChroma;
  }
  if (sel.optics !== false) {
    next.optics = clonePhotoDevelop(src).optics;
  }
  return next;
}

export function savePhotoClipboardPacket(packet: PhotoClipboardPacket) {
  try {
    localStorage.setItem(PHOTO_CLIPBOARD_KEY, JSON.stringify(packet));
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PHOTO_CLIPBOARD_EVENT, { detail: packet }));
  }
}

export function readPhotoClipboardPacket(): PhotoClipboardPacket | null {
  try {
    const raw = localStorage.getItem(PHOTO_CLIPBOARD_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PhotoClipboardPacket;
    if (parsed?.schema !== 'intenza-photo-clipboard-v1' || !parsed.develop) return null;
    return {
      ...parsed,
      develop: normalizePhotoDevelop(parsed.develop),
    };
  } catch {
    return null;
  }
}

export function createNeutralPhotoDevelop(): PhotoDevelopState {
  return clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP);
}
