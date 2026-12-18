/**
 * INTENZA Color — Onboarding Preferences & First-Run Profile Logic
 *
 * Persists user workflow profile, default camera input space, LUT precision,
 * Wide-Gamut ICC normalization preference, and splash screen behavior.
 * Respects existing users (never ambushing upgrades) and automated E2E runs.
 */
import type { InputColorSpaceId } from './colorSpaceEngine';
import { safeJsonParse } from './safeJson';

export const ONBOARDING_PREFS_STORAGE_KEY = 'intenza_onboarding_prefs_v1';
export const ONBOARDING_SKIP_AUTOMATED_KEY = 'intenza_skip_onboarding_v1';

export type OnboardingProfileId =
  | 'resolve_colorist'
  | 'photo_raw'
  | 'premiere_hybrid'
  | 'full_studio';

export type OnboardingWorkspaceView = 'viewer' | 'batch' | 'powergrade' | 'photo';

export interface OnboardingPreferences {
  schemaVersion: 1;
  completed: boolean;
  skipped: boolean;
  profile: OnboardingProfileId;
  defaultWorkspaceView: OnboardingWorkspaceView;
  defaultCameraSpace: InputColorSpaceId;
  defaultLutSize: 33 | 65;
  autoNormalizeWideGamut: boolean;
  skipSplash: boolean;
  updatedAt: string;
}

export interface OnboardingProfilePreset {
  id: OnboardingProfileId;
  title: string;
  subtitle: string;
  defaultWorkspaceView: OnboardingWorkspaceView;
  recommendedLutSize: 33 | 65;
  recommendedWideGamut: boolean;
  highlights: string[];
}

export const ONBOARDING_PROFILE_PRESETS: Record<OnboardingProfileId, OnboardingProfilePreset> = {
  resolve_colorist: {
    id: 'resolve_colorist',
    title: 'Colorista DaVinci Resolve',
    subtitle: 'PowerGrade de 13 nodos, igualación por timeline y verificación ΔE₂₀₀₀ en vivo.',
    defaultWorkspaceView: 'powergrade',
    recommendedLutSize: 65,
    recommendedWideGamut: true,
    highlights: [
      'Arranca directo en PowerGrade Studio',
      'LUTs de máxima precisión 65³ por defecto',
      'Verificación de puente Resolve, carpeta LUTs y plantilla .drx',
    ],
  },
  photo_raw: {
    id: 'photo_raw',
    title: 'Fotógrafo RAW / Revelado',
    subtitle: 'Decodificación LibRaw 16-bit, WebGL2, máscaras locales y perfiles ICC Wide-Gamut.',
    defaultWorkspaceView: 'photo',
    recommendedLutSize: 33,
    recommendedWideGamut: true,
    highlights: [
      'Arranca directo en Photo Studio',
      'Normalización Display P3 / Adobe RGB → Rec.709 activada',
      'Comprueba decodificador nativo LibRaw 16-bit',
    ],
  },
  premiere_hybrid: {
    id: 'premiere_hybrid',
    title: 'Editor Premiere / Híbrido',
    subtitle: 'Igualación rápida por lote, proxy FFmpeg, exportación .cube y panel Premiere CEP.',
    defaultWorkspaceView: 'batch',
    recommendedLutSize: 33,
    recommendedWideGamut: false,
    highlights: [
      'Arranca en vista de Lote / Timeline',
      'LUTs 33³ rápidas listas para Lumetri Color',
      'Comprueba FFmpeg y extensión Premiere Pro CEP',
    ],
  },
  full_studio: {
    id: 'full_studio',
    title: 'Estudio Completo (Todo activo)',
    subtitle: 'Comparador científico ΔE₂₀₀₀, Lote, PowerGrade Studio y Photo Studio balanceados.',
    defaultWorkspaceView: 'viewer',
    recommendedLutSize: 65,
    recommendedWideGamut: true,
    highlights: [
      'Arranca en el Visor comparativo científico',
      'Todos los módulos desbloqueados en Acceso Abierto',
      'Configuración equilibrada para cine, vídeo y fotografía',
    ],
  },
};

export const CAMERA_ONBOARDING_OPTIONS: Array<{
  id: InputColorSpaceId;
  label: string;
  hint: string;
}> = [
  { id: 'rec709', label: 'Rec.709 / Mixto (Estándar)', hint: 'Clips ya revelados, entregas estándar o cámaras variadas.' },
  { id: 'slog3', label: 'Sony S-Log3 / S-Gamut3.Cine', hint: 'FX3, FX6, FX30, A7S III, A7 IV, Venice.' },
  { id: 'bmdfilm5', label: 'Blackmagic Film Gen 5', hint: 'BMPCC 4K/6K, URSA, Pyxis, BRAW.' },
  { id: 'dlog_m', label: 'DJI D-Log M', hint: 'Mavic 3, Air 3, Osmo Pocket 3, Action.' },
  { id: 'logc3', label: 'ARRI LogC3 (EI 800)', hint: 'Alexa Mini, Amira, Alexa LF.' },
  { id: 'logc4', label: 'ARRI LogC4', hint: 'ARRI Alexa 35.' },
  { id: 'clog3', label: 'Canon C-Log3', hint: 'C70, C300, R5 C, R6 II.' },
  { id: 'vlog', label: 'Panasonic V-Log', hint: 'Lumix S5II, GH6, S1H.' },
  { id: 'applelog', label: 'Apple Log (iPhone Pro)', hint: 'iPhone 15/16 Pro ProRes Log.' },
];

export function createDefaultOnboardingPreferences(
  profile: OnboardingProfileId = 'full_studio'
): OnboardingPreferences {
  const preset = ONBOARDING_PROFILE_PRESETS[profile] ?? ONBOARDING_PROFILE_PRESETS.full_studio;
  return {
    schemaVersion: 1,
    completed: false,
    skipped: false,
    profile: preset.id,
    defaultWorkspaceView: preset.defaultWorkspaceView,
    defaultCameraSpace: 'rec709',
    defaultLutSize: preset.recommendedLutSize,
    autoNormalizeWideGamut: preset.recommendedWideGamut,
    skipSplash: false,
    updatedAt: new Date().toISOString(),
  };
}

const VALID_PROFILES = new Set<OnboardingProfileId>([
  'resolve_colorist',
  'photo_raw',
  'premiere_hybrid',
  'full_studio',
]);

const VALID_VIEWS = new Set<OnboardingWorkspaceView>(['viewer', 'batch', 'powergrade', 'photo']);

const VALID_CAMERA_SPACES = new Set<InputColorSpaceId>([
  'rec709',
  'slog3',
  'bmdfilm5',
  'logc3',
  'logc4',
  'clog3',
  'vlog',
  'dlog_m',
  'dlog',
  'redlog3g10',
  'applelog',
  'davinci_intermediate',
  'generic_log',
  'custom_cst_lut',
]);

export function sanitizeOnboardingPreferences(raw: unknown): OnboardingPreferences | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const profile: OnboardingProfileId = VALID_PROFILES.has(obj.profile as OnboardingProfileId)
    ? (obj.profile as OnboardingProfileId)
    : 'full_studio';
  const preset = ONBOARDING_PROFILE_PRESETS[profile];
  const defaultWorkspaceView: OnboardingWorkspaceView = VALID_VIEWS.has(obj.defaultWorkspaceView as OnboardingWorkspaceView)
    ? (obj.defaultWorkspaceView as OnboardingWorkspaceView)
    : preset.defaultWorkspaceView;
  const defaultCameraSpace: InputColorSpaceId = VALID_CAMERA_SPACES.has(obj.defaultCameraSpace as InputColorSpaceId)
    ? (obj.defaultCameraSpace as InputColorSpaceId)
    : 'rec709';
  const defaultLutSize: 33 | 65 = obj.defaultLutSize === 33 || obj.defaultLutSize === 65
    ? obj.defaultLutSize
    : preset.recommendedLutSize;

  return {
    schemaVersion: 1,
    completed: Boolean(obj.completed),
    skipped: Boolean(obj.skipped),
    profile,
    defaultWorkspaceView,
    defaultCameraSpace,
    defaultLutSize,
    autoNormalizeWideGamut:
      typeof obj.autoNormalizeWideGamut === 'boolean'
        ? obj.autoNormalizeWideGamut
        : preset.recommendedWideGamut,
    skipSplash: Boolean(obj.skipSplash),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
  };
}

export function loadOnboardingPrefsLocal(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null
): OnboardingPreferences | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ONBOARDING_PREFS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse<unknown>(raw, 64 * 1024);
    return sanitizeOnboardingPreferences(parsed);
  } catch {
    return null;
  }
}

export function saveOnboardingPrefsLocal(
  prefs: OnboardingPreferences,
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null
): void {
  if (!storage) return;
  try {
    storage.setItem(ONBOARDING_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

const EXISTING_USER_KEYS = [
  'intenza_powergrades_v1',
  'gradesplit_powergrades_v1',
  'intenza_saved_pgs_v1',
  'gradesplit_saved_pgs_v1',
  'intenza_skip_splash_v1',
  'intenza_lut_compat_cache_v1',
  'intenza_photo_presets_v1',
  'gradesplit_photo_presets_v1',
  'intenza_presets_v1',
  'gradesplit_presets_v1',
  'intenza_davinci_lut_dir',
  'intenza_davinci_lut_dir_v1',
  'gradesplit_davinci_lut_dir',
  'gradesplit_davinci_lut_dir_v1',
];

/**
 * Returns true if the local storage already has artifacts from a returning INTENZA/GradeSplit user,
 * so upgrades NEVER ambush existing users with a first-run wizard.
 */
export function detectExistingUserSignals(
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null
): boolean {
  if (!storage) return false;
  for (const key of EXISTING_USER_KEYS) {
    try {
      if (storage.getItem(key) !== null) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

export function shouldAutoOpenOnboarding(params: {
  prefs: OnboardingPreferences | null;
  isExistingUser: boolean;
  isAutomated: boolean;
}): boolean {
  if (params.isAutomated) return false;
  if (params.prefs && (params.prefs.completed || params.prefs.skipped)) return false;
  if (params.isExistingUser) return false;
  return true;
}
