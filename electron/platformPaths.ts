/**
 * INTENZA Color — Cross-Platform OS Paths & Native Tool Resolution (Windows / macOS / Linux)
 *
 * Single source of truth for platform-specific paths across `win32`, `darwin`, and `linux`.
 * All functions accept explicit `(platform, env, homeDir)` parameters so they can be
 * exhaustively unit-tested on every OS without needing OS-specific hardware.
 */
import * as os from 'os';
import * as path from 'path';

export type SupportedPlatform = 'win32' | 'darwin' | 'linux';

export function normalizePlatform(platform: NodeJS.Platform = process.platform): SupportedPlatform {
  if (platform === 'darwin') return 'darwin';
  if (platform === 'linux') return 'linux';
  return 'win32';
}

export interface PlatformResolveConfig {
  pythonCandidates: string[];
  scriptApiDir: string;
  scriptLibPath: string;
  lutDirCandidates: string[];
  utilityScriptsDirCandidates: string[];
  processCheck: {
    bin: string;
    args: string[];
    matchRe: RegExp;
  };
}

export function getPlatformResolveConfig(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): PlatformResolveConfig {
  const p = normalizePlatform(platform);

  if (p === 'darwin') {
    const sysBase = '/Library/Application Support/Blackmagic Design/DaVinci Resolve';
    const userBase = path.posix.join(
      homeDir,
      'Library',
      'Application Support',
      'Blackmagic Design',
      'DaVinci Resolve'
    );
    return {
      pythonCandidates: [
        '/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/Python/bin/python3',
        '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
        '/opt/homebrew/bin/python3',
        '/usr/local/bin/python3',
        '/usr/bin/python3',
        'python3',
      ],
      scriptApiDir: `${sysBase}/Developer/Scripting`,
      scriptLibPath:
        '/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so',
      lutDirCandidates: [`${sysBase}/LUT`, `${userBase}/LUT`],
      utilityScriptsDirCandidates: [
        `${sysBase}/Fusion/Scripts/Utility`,
        `${userBase}/Fusion/Scripts/Utility`,
      ],
      processCheck: {
        bin: 'pgrep',
        args: ['-x', 'Resolve'],
        matchRe: /\d+/,
      },
    };
  }

  if (p === 'linux') {
    const userBase = path.posix.join(homeDir, '.local', 'share', 'DaVinciResolve');
    return {
      pythonCandidates: [
        '/opt/resolve/libs/Fusion/Python/bin/python3',
        '/usr/bin/python3',
        '/usr/local/bin/python3',
        'python3',
      ],
      scriptApiDir: '/opt/resolve/Developer/Scripting',
      scriptLibPath: '/opt/resolve/libs/Fusion/fusionscript.so',
      lutDirCandidates: ['/home/resolve/LUT', `${userBase}/LUT`, '/opt/resolve/LUT'],
      utilityScriptsDirCandidates: [
        '/opt/resolve/Fusion/Scripts/Utility',
        `${userBase}/Fusion/Scripts/Utility`,
      ],
      processCheck: {
        bin: 'pgrep',
        args: ['-x', 'resolve'],
        matchRe: /\d+/,
      },
    };
  }

  // Windows (win32)
  const progFiles = env.PROGRAMFILES || env.ProgramFiles || 'C:\\Program Files';
  const progData = env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData';
  const appData = env.APPDATA || path.win32.join(homeDir, 'AppData', 'Roaming');

  return {
    pythonCandidates: [
      path.win32.join(progFiles, 'Blackmagic Design', 'DaVinci Resolve', 'ResolvePython', 'ResolvePython.exe'),
      'C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\ResolvePython\\ResolvePython.exe',
      'python',
      'py',
    ],
    scriptApiDir: path.win32.join(
      progData,
      'Blackmagic Design',
      'DaVinci Resolve',
      'Support',
      'Developer',
      'Scripting'
    ),
    scriptLibPath: path.win32.join(progFiles, 'Blackmagic Design', 'DaVinci Resolve', 'fusionscript.dll'),
    lutDirCandidates: [
      path.win32.join(progData, 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'LUT'),
      'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT',
    ],
    utilityScriptsDirCandidates: [
      path.win32.join(progData, 'Blackmagic Design', 'DaVinci Resolve', 'Fusion', 'Scripts', 'Utility'),
      path.win32.join(
        appData,
        'Blackmagic Design',
        'DaVinci Resolve',
        'Support',
        'Fusion',
        'Scripts',
        'Utility'
      ),
    ],
    processCheck: {
      bin: 'tasklist',
      args: ['/FI', 'IMAGENAME eq Resolve.exe', '/FO', 'CSV', '/NH'],
      matchRe: /resolve\.exe/i,
    },
  };
}

export interface PlatformOfxConfig {
  bundleDir: string;
  binaryRelPath: string;
  installerExt: string;
}

export function getPlatformOfxConfig(
  platform: NodeJS.Platform = process.platform
): PlatformOfxConfig {
  const p = normalizePlatform(platform);
  if (p === 'darwin') {
    return {
      bundleDir: '/Library/OFX/Plugins/GradeSplitFilm.ofx.bundle',
      binaryRelPath: 'Contents/MacOS/GradeSplitFilm.ofx',
      installerExt: '.pkg',
    };
  }
  if (p === 'linux') {
    return {
      bundleDir: '/usr/OFX/Plugins/GradeSplitFilm.ofx.bundle',
      binaryRelPath: 'Contents/Linux-x86-64/GradeSplitFilm.ofx',
      installerExt: '.tar.gz',
    };
  }
  return {
    bundleDir: 'C:\\Program Files\\Common Files\\OFX\\Plugins\\GradeSplitFilm.ofx.bundle',
    binaryRelPath: 'Contents/Win64/GradeSplitFilm.ofx',
    installerExt: '.exe',
  };
}

export function getPlatformRawBinaryName(platform: NodeJS.Platform = process.platform): string {
  return normalizePlatform(platform) === 'win32'
    ? 'intenza_raw_decoder.exe'
    : 'intenza_raw_decoder';
}

export function getPlatformFfmpegCandidates(
  tool: 'ffmpeg' | 'ffprobe',
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): string[] {
  const p = normalizePlatform(platform);
  if (p === 'darwin') {
    return [
      `/opt/homebrew/bin/${tool}`,
      `/usr/local/bin/${tool}`,
      `/opt/local/bin/${tool}`,
      `/usr/bin/${tool}`,
      tool,
    ];
  }
  if (p === 'linux') {
    return [
      `/usr/bin/${tool}`,
      `/usr/local/bin/${tool}`,
      `/snap/bin/${tool}`,
      path.posix.join(homeDir, '.local', 'bin', tool),
      tool,
    ];
  }

  const exe = `${tool}.exe`;
  const localAppData = env.LOCALAPPDATA || path.win32.join(homeDir, 'AppData', 'Local');
  const progFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
  return [
    path.win32.join('C:\\ProgramData\\chocolatey\\bin', exe),
    path.win32.join(localAppData, 'Microsoft', 'WinGet', 'Links', exe),
    path.win32.join(progFiles, 'ffmpeg', 'bin', exe),
    path.win32.join('C:\\ffmpeg\\bin', exe),
    exe,
  ];
}

export interface PlatformPremiereConfig {
  supportedOnOs: boolean;
  adobeRootDir: string;
  cepExtensionsDir: string;
  commonCreativeLutDir: string;
  commonTechnicalLutDir: string;
  userCreativeLutDir: string;
  userTechnicalLutDir: string;
  mediaCorePluginDir: string;
  processCheck: {
    bin: string;
    args: string[];
    matchRe: RegExp;
  } | null;
}

export function getPlatformPremiereConfig(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir()
): PlatformPremiereConfig {
  const p = normalizePlatform(platform);

  if (p === 'darwin') {
    const userAdobe = path.posix.join(homeDir, 'Library', 'Application Support', 'Adobe');
    const sysAdobe = '/Library/Application Support/Adobe';
    return {
      supportedOnOs: true,
      adobeRootDir: '/Applications',
      cepExtensionsDir: `${userAdobe}/CEP/extensions`,
      commonCreativeLutDir: `${sysAdobe}/Common/LUTs/Creative`,
      commonTechnicalLutDir: `${sysAdobe}/Common/LUTs/Technical`,
      userCreativeLutDir: `${userAdobe}/Common/LUTs/Creative`,
      userTechnicalLutDir: `${userAdobe}/Common/LUTs/Technical`,
      mediaCorePluginDir: `${sysAdobe}/Common/Plug-ins/7.0/MediaCore`,
      processCheck: {
        bin: 'pgrep',
        args: ['-fi', 'Adobe Premiere Pro'],
        matchRe: /\d+/,
      },
    };
  }

  if (p === 'linux') {
    return {
      supportedOnOs: false,
      adobeRootDir: '',
      cepExtensionsDir: '',
      commonCreativeLutDir: '',
      commonTechnicalLutDir: '',
      userCreativeLutDir: '',
      userTechnicalLutDir: '',
      mediaCorePluginDir: '',
      processCheck: null,
    };
  }

  const progFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
  const appData = env.APPDATA || path.win32.join(homeDir, 'AppData', 'Roaming');
  return {
    supportedOnOs: true,
    adobeRootDir: path.win32.join(progFiles, 'Adobe'),
    cepExtensionsDir: path.win32.join(appData, 'Adobe', 'CEP', 'extensions'),
    commonCreativeLutDir: path.win32.join(progFiles, 'Adobe', 'Common', 'LUTs', 'Creative'),
    commonTechnicalLutDir: path.win32.join(progFiles, 'Adobe', 'Common', 'LUTs', 'Technical'),
    userCreativeLutDir: path.win32.join(appData, 'Adobe', 'Common', 'LUTs', 'Creative'),
    userTechnicalLutDir: path.win32.join(appData, 'Adobe', 'Common', 'LUTs', 'Technical'),
    mediaCorePluginDir: path.win32.join(progFiles, 'Adobe', 'Common', 'Plug-ins', '7.0', 'MediaCore'),
    processCheck: {
      bin: 'tasklist',
      args: ['/FI', 'IMAGENAME eq Adobe Premiere Pro.exe', '/FO', 'CSV', '/NH'],
      matchRe: /adobe premiere pro\.exe/i,
    },
  };
}
