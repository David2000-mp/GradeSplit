/**
 * INTENZA Color — Modular Electron IPC Handler: Onboarding, Environment Probe & Ed25519 Licensing
 *
 * Handles:
 *  - `license:getStatus`, `license:activate`, `license:deactivate`
 *  - `onboarding:getPreferences`, `onboarding:savePreferences`
 *  - `onboarding:probeEnvironment` (strictly truthful runtime checks — zero mocked capabilities)
 */
import { app, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import {
  activateLicenseCode,
  deactivateStoredLicense,
  getStoredLicenseStatus,
} from '../licensing/licenseManager';
import { getPlatformRawBinaryName } from '../platformPaths';

export type EnvComponentStatus = 'ready' | 'needs_setup' | 'unavailable';

export interface EnvironmentCheckItem {
  id: 'resolve' | 'resolve_luts' | 'resolve_template' | 'libraw' | 'ffmpeg' | 'ofx' | 'premiere_cep';
  label: string;
  status: EnvComponentStatus;
  detail: string;
  path?: string | null;
}

export interface OnboardingEnvironmentProbe {
  platform: NodeJS.Platform;
  arch: string;
  checkedAt: string;
  items: EnvironmentCheckItem[];
}

export interface OnboardingIpcDeps {
  stripDangerousJsonKeys: <T>(value: T, depth?: number) => T;
  getDaVinciBridgeStatus: () => Promise<{
    connected: boolean;
    bridgeState?: string;
    resolveVersion?: string | null;
    hasTemplate?: boolean;
    templatePath?: string | null;
    error?: string;
  }>;
  detectDaVinciLutDir: () => string | null;
  resolveFfmpegBinary: (tool: 'ffmpeg' | 'ffprobe') => string;
  getInstalledOfxPluginInfo: () => {
    installed: boolean;
    installedVersion: string | null;
    bundledVersion: string;
    needsUpdate: boolean;
    installPath: string;
  };
  getPremierePaths: () => {
    supportedOnOs: boolean;
    installed: boolean;
    cepExtensionDir: string;
    cepInstalled: boolean;
  };
}

const PREFS_FILE_NAME = 'onboarding_prefs.json';

function findRawDecoderBinary(): string | null {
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

function getPrefsFilePath(): string {
  return path.join(app.getPath('userData'), PREFS_FILE_NAME);
}

export function registerOnboardingAndLicenseIpc(deps: OnboardingIpcDeps): void {
  // ── Ed25519 Offline Licensing IPC ──
  ipcMain.handle('license:getStatus', async () => {
    return getStoredLicenseStatus(app.getPath('userData'));
  });

  ipcMain.handle('license:activate', async (_event, code: string) => {
    return activateLicenseCode(app.getPath('userData'), String(code || ''));
  });

  ipcMain.handle('license:deactivate', async () => {
    return deactivateStoredLicense(app.getPath('userData'));
  });

  // ── Onboarding Preferences Persistence (atomic JSON in userData) ──
  ipcMain.handle('onboarding:getPreferences', async () => {
    const filePath = getPrefsFilePath();
    if (!fs.existsSync(filePath)) {
      return { ok: true, exists: false, preferences: null };
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (raw.length > 64 * 1024) {
        return { ok: false, exists: true, preferences: null, error: 'Archivo de preferencias demasiado grande.' };
      }
      const parsed = deps.stripDangerousJsonKeys(JSON.parse(raw));
      return { ok: true, exists: true, preferences: parsed };
    } catch {
      return { ok: false, exists: true, preferences: null, error: 'No se pudo leer onboarding_prefs.json.' };
    }
  });

  ipcMain.handle('onboarding:savePreferences', async (_event, rawPrefs: unknown) => {
    const target = getPrefsFilePath();
    const tmp = `${target}.tmp`;
    try {
      if (!rawPrefs || typeof rawPrefs !== 'object' || Array.isArray(rawPrefs)) {
        return { ok: false, error: 'Preferencias inválidas.' };
      }
      const sanitized = deps.stripDangerousJsonKeys(rawPrefs);
      const text = JSON.stringify(sanitized, null, 2);
      if (text.length > 64 * 1024) {
        return { ok: false, error: 'Preferencias exceden el tamaño permitido.' };
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, target);
      return { ok: true, filePath: target };
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
      return { ok: false, error: err instanceof Error ? err.message : 'Error guardando preferencias.' };
    }
  });

  // ── Real, Honest Local Environment Probe ──
  ipcMain.handle('onboarding:probeEnvironment', async (): Promise<OnboardingEnvironmentProbe> => {
    const items: EnvironmentCheckItem[] = [];

    // 1. DaVinci Resolve Bridge
    try {
      const resolveStatus = await deps.getDaVinciBridgeStatus();
      if (resolveStatus.connected) {
        items.push({
          id: 'resolve',
          label: 'DaVinci Resolve Studio Bridge',
          status: 'ready',
          detail: `Conectado en vivo (${resolveStatus.resolveVersion || 'Resolve Studio'}).`,
        });
      } else {
        items.push({
          id: 'resolve',
          label: 'DaVinci Resolve Studio Bridge',
          status: 'needs_setup',
          detail:
            resolveStatus.bridgeState === 'NOT_RUNNING'
              ? 'Resolve no está abierto ahora (requiere Resolve Studio + External Scripting = Local).'
              : resolveStatus.error || 'Requiere abrir DaVinci Resolve Studio con External Scripting = Local.',
        });
      }

      // 2. DaVinci 13-node .drx template
      if (resolveStatus.hasTemplate && resolveStatus.templatePath) {
        items.push({
          id: 'resolve_template',
          label: 'Plantilla PowerGrade 13 nodos (.drx)',
          status: 'ready',
          detail: 'Plantilla .drx verificada y lista para envío modular.',
          path: resolveStatus.templatePath,
        });
      } else {
        items.push({
          id: 'resolve_template',
          label: 'Plantilla PowerGrade 13 nodos (.drx)',
          status: 'needs_setup',
          detail: 'Aún no capturada; puedes capturarla en 1 clic desde PowerGrade Studio con Resolve abierto.',
        });
      }
    } catch {
      items.push({
        id: 'resolve',
        label: 'DaVinci Resolve Studio Bridge',
        status: 'needs_setup',
        detail: 'No se pudo consultar Resolve en este momento (funciona en modo independiente).',
      });
    }

    // 3. DaVinci LUT directory
    const lutDir = deps.detectDaVinciLutDir();
    if (lutDir && fs.existsSync(lutDir)) {
      items.push({
        id: 'resolve_luts',
        label: 'Biblioteca de LUTs (.cube)',
        status: 'ready',
        detail: 'Carpeta de LUTs detectada automáticamente.',
        path: lutDir,
      });
    } else {
      items.push({
        id: 'resolve_luts',
        label: 'Biblioteca de LUTs (.cube)',
        status: 'needs_setup',
        detail: 'No se encontró la carpeta estándar; puedes elegir cualquier carpeta de LUTs desde PowerGrade Studio.',
      });
    }

    // 4. Native LibRaw 16-bit RAW decoder
    const rawBin = findRawDecoderBinary();
    if (rawBin) {
      items.push({
        id: 'libraw',
        label: 'Decodificador RAW 16-bit (LibRaw)',
        status: 'ready',
        detail: 'Binario nativo disponible para CR2/CR3/NEF/ARW/DNG/RAF.',
        path: rawBin,
      });
    } else {
      items.push({
        id: 'libraw',
        label: 'Decodificador RAW 16-bit (LibRaw)',
        status: 'unavailable',
        detail: 'Binario LibRaw no incluido en esta instalación; Photo Studio sigue funcionando con PNG/JPEG/TIFF.',
      });
    }

    // 5. FFmpeg video engine
    const ffmpegBin = deps.resolveFfmpegBinary('ffmpeg');
    const ffmpegHasAbsolute = Boolean(ffmpegBin && ffmpegBin !== 'ffmpeg' && fs.existsSync(ffmpegBin));
    if (ffmpegHasAbsolute) {
      items.push({
        id: 'ffmpeg',
        label: 'Motor de Vídeo / Proxy (FFmpeg)',
        status: 'ready',
        detail: 'FFmpeg detectado para proxys 720p y exportación de vídeo.',
        path: ffmpegBin,
      });
    } else {
      items.push({
        id: 'ffmpeg',
        label: 'Motor de Vídeo / Proxy (FFmpeg)',
        status: 'needs_setup',
        detail: 'Usará ffmpeg del PATH del sistema si está instalado; recomendado instalar FFmpeg para exportación de vídeo.',
      });
    }

    // 6. OpenFX plugin
    const ofx = deps.getInstalledOfxPluginInfo();
    if (ofx.installed) {
      items.push({
        id: 'ofx',
        label: 'Plugin GradeSplitFilm OpenFX',
        status: ofx.needsUpdate ? 'needs_setup' : 'ready',
        detail: ofx.needsUpdate
          ? `Instalado (v${ofx.installedVersion ?? '?'}), actualización v${ofx.bundledVersion} disponible.`
          : `Instalado (v${ofx.installedVersion ?? ofx.bundledVersion}).`,
        path: ofx.installPath,
      });
    } else {
      items.push({
        id: 'ofx',
        label: 'Plugin GradeSplitFilm OpenFX',
        status: process.platform === 'win32' ? 'needs_setup' : 'unavailable',
        detail:
          process.platform === 'win32'
            ? 'Opcional para nodos GPU CUDA dentro de DaVinci Resolve (instalable desde el menú Resolve).'
            : 'El bundle OpenFX GPU nativo compilado actualmente es solo Windows CUDA (shaders Metal macOS en desarrollo).',
      });
    }

    // 7. Adobe Premiere Pro CEP extension
    try {
      const prem = deps.getPremierePaths();
      if (!prem.supportedOnOs) {
        items.push({
          id: 'premiere_cep',
          label: 'Puente Adobe Premiere Pro (CEP)',
          status: 'unavailable',
          detail: 'Extensión CEP compatible en Windows y macOS (no disponible en Linux).',
        });
      } else if (prem.cepInstalled) {
        items.push({
          id: 'premiere_cep',
          label: 'Puente Adobe Premiere Pro (CEP)',
          status: 'ready',
          detail: 'Extensión CEP instalada y puente local 127.0.0.1:47891 activo.',
          path: prem.cepExtensionDir,
        });
      } else if (prem.installed) {
        items.push({
          id: 'premiere_cep',
          label: 'Puente Adobe Premiere Pro (CEP)',
          status: 'needs_setup',
          detail: 'Premiere Pro detectado; puedes instalar la extensión CEP en 1 clic desde PowerGrade Studio.',
        });
      } else {
        items.push({
          id: 'premiere_cep',
          label: 'Puente Adobe Premiere Pro (CEP)',
          status: 'needs_setup',
          detail: 'Premiere Pro no detectado en este equipo (opcional).',
        });
      }
    } catch {
      items.push({
        id: 'premiere_cep',
        label: 'Puente Adobe Premiere Pro (CEP)',
        status: 'needs_setup',
        detail: 'Opcional; configurable desde el diálogo de Premiere Pro.',
      });
    }

    return {
      platform: process.platform,
      arch: process.arch,
      checkedAt: new Date().toISOString(),
      items,
    };
  });
}
