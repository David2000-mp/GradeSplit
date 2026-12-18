export type ComparisonMode =
  | 'wipe-vertical'
  | 'wipe-horizontal'
  | 'wipe-diagonal'
  | 'side-by-side-h'
  | 'side-by-side-v';

export type AspectPreset = 'original' | '16:9' | '9:16' | '4:5' | '1:1' | '2.39:1';
export type FitMode = 'cover' | 'contain';
export type BackgroundMode = 'solid' | 'blur';
export type LabelStyle = 'pill' | 'minimal' | 'tech' | 'bar';
export type LabelPosition = 'top' | 'bottom';
export type MetadataPosition = 'bottom-bar' | 'top-bar' | 'overlay-bottom';
export type MetadataTheme = 'dark' | 'neutral' | 'light';
export type WatermarkPosition =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'center'
  | 'metadata-bar';
export type ExportFormat = 'png' | 'jpeg';
export type ResolutionPreset = 'original' | '4k' | '2k' | '1080';
export type MatchReportExportFormat = 'png+txt' | 'png' | 'txt' | 'json';

export interface NormalizedROI {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface ProjectFileData {
  version: number;
  savedAt: string;
  config: ComparisonConfig;
  davinciLutDir: string | null;
  refPath?: string;
  finalPath?: string;
  batchRefPaths: string[];
  batchClipPaths: string[];
  watermarkDataUrl?: string;
  watermarkName?: string;
  /** Pack A (Fase A4): Non-destructive PhotoStudio develop edits keyed by filePath or name */
  photoDevelopByKey?: Record<string, unknown>;
}

export interface RawMetadata {
  librawVersion?: string;
  cameraMake: string;
  cameraModel: string;
  lensModel?: string;
  iso: number;
  shutterSec: number;
  aperture: number;
  focalLengthMm: number;
  timestamp?: number;
  width: number;
  height: number;
  rawWidth: number;
  rawHeight: number;
  cameraCropWidth?: number;
  cameraCropHeight?: number;
  flip: number;
  colors: number;
  cdesc: string;
  isXTrans: boolean;
  isDng: boolean;
  bitDepth: number;
  blackLevel: number;
  whiteLevel: number;
  clippedAnyChannelPct?: number;
  clippedAllChannelsPct?: number;
  recoverableHighlightsPct?: number;
  camMul: [number, number, number, number];
  preMul: [number, number, number, number];
}

export interface RawDevelopParams {
  wbMode: 'camera' | 'auto' | 'daylight' | 'custom';
  wbTemp: number; // -100 .. +100
  wbTint: number; // -100 .. +100
  exposureEv: number; // -3.0 .. +3.0 EV (pre-conversion linear sensor gain)
  highlightMode: 0 | 1 | 2 | 5; // 0=Clip, 1=Unclip, 2=Blend, 5=Rebuild
  demosaic: 'linear' | 'ppg' | 'ahd' | 'dht' | 'aahd' | 'dcb';
  colorMatrix: 0 | 1 | 3; // 0=None, 1=Camera Matrix, 3=Force Matrix
  outputSpace: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
  denoiseThreshold: number; // 0 .. 600 (raw-domain wavelet denoise)
  cropMode: 'camera' | 'full'; // camera=respect camera aspect crop (e.g. 6000x3376), full=full sensor
  qualityMode: 'fast' | 'full'; // fast=half-size 16-bit (~300ms), full=native sensor 16-bit
  linearOutput?: boolean; // Stage C: true = decode linear 16-bit from LibRaw (preserves highlight/wide-gamut headroom)
}

export interface LoadedStill {
  id: string;
  name: string;
  filePath?: string;
  width: number;
  height: number;
  format: string;
  bitDepth?: number;
  fileSize?: number;
  iccProfileLabel?: string;
  iccGamut?:
    | 'sRGB / Rec.709'
    | 'Display P3'
    | 'Adobe RGB (1998)'
    | 'ProPhoto RGB'
    | 'Rec.2020'
    | 'Custom ICC'
    | 'Untagged (sRGB)';
  iccGamutConvertedFrom?: string | null;
  iccGamutWarning?: string | null;
  source: HTMLCanvasElement | HTMLImageElement;
  thumbUrl: string;
  // Stage 5: Native LibRaw 16-bit RAW fields (present only on RAW files)
  isRaw?: boolean;
  rawExt?: string;
  rawMeta?: RawMetadata;
  rawRgb16?: Uint16Array;
  rawBufferWidth?: number;
  rawBufferHeight?: number;
  rawQualityMode?: 'preview' | 'fast' | 'full';
}

export interface LoadedWatermark {
  name: string;
  source: HTMLImageElement;
  dataUrl: string;
  width: number;
  height: number;
}

export interface ComparisonConfig {
  mode: ComparisonMode;
  splitPosition: number; // 0 to 1
  diagonalAngle: number; // -65 to 65 degrees
  sideBySideGap: number; // px at reference 1080p scale

  // Framing & Aspect
  aspectPreset: AspectPreset;
  fitMode: FitMode;
  bgMode: BackgroundMode;
  bgColor: string;
  panX: number; // -1 to 1 (used in cover mode)
  panY: number; // -1 to 1 (used in cover mode)

  // Divider line
  showDivider: boolean;
  dividerColor: string;
  dividerWidth: number; // 1 to 10
  dividerOpacity: number; // 0 to 1
  dividerShadow: boolean;
  exportHandleInImage: boolean;

  // Labels
  showLabels: boolean;
  refLabel: string;
  finalLabel: string;
  labelStyle: LabelStyle;
  labelPosition: LabelPosition;
  labelScale: number; // 0.6 to 1.8
  labelOpacity: number; // 0.2 to 1
  labelMargin: number; // 0.5 to 2.0 multiplier

  // Metadata bar
  showMetadata: boolean;
  metadataPosition: MetadataPosition;
  metadataTheme: MetadataTheme;
  metadataScale: number; // 0.7 to 1.5
  metaProject: string;
  metaScene: string;
  metaCamera: string;
  metaLut: string;
  metaNotes: string;

  // Watermark / Logo
  showWatermark: boolean;
  watermarkPosition: WatermarkPosition;
  watermarkScale: number; // 0.04 to 0.35 of canvas width
  watermarkOpacity: number; // 0.1 to 1
  watermarkMargin: number; // 0.5 to 2.0

  // Export
  exportFormat: ExportFormat;
  jpegQuality: number; // 0.7 to 1.0
  resolutionPreset: ResolutionPreset;
  showSimilarityInExport: boolean;
  exportMatchReportSeparately: boolean;
  matchReportFormat: MatchReportExportFormat;
}

export const DEFAULT_CONFIG: ComparisonConfig = {
  mode: 'wipe-vertical',
  splitPosition: 0.5,
  diagonalAngle: 25,
  sideBySideGap: 8,

  aspectPreset: 'original',
  fitMode: 'cover',
  bgMode: 'solid',
  bgColor: '#0e0e0e',
  panX: 0,
  panY: 0,

  showDivider: true,
  dividerColor: '#ffffff',
  dividerWidth: 2,
  dividerOpacity: 0.92,
  dividerShadow: true,
  exportHandleInImage: false,

  showLabels: true,
  refLabel: 'REFERENCIA',
  finalLabel: 'FINAL',
  labelStyle: 'pill',
  labelPosition: 'top',
  labelScale: 1.0,
  labelOpacity: 0.92,
  labelMargin: 1.0,

  showMetadata: true,
  metadataPosition: 'bottom-bar',
  metadataTheme: 'dark',
  metadataScale: 1.0,
  metaProject: '',
  metaScene: '',
  metaCamera: '',
  metaLut: '',
  metaNotes: '',

  showWatermark: true,
  watermarkPosition: 'bottom-right',
  watermarkScale: 0.12,
  watermarkOpacity: 0.85,
  watermarkMargin: 1.0,

  exportFormat: 'png',
  jpegQuality: 0.95,
  resolutionPreset: 'original',
  showSimilarityInExport: false,
  exportMatchReportSeparately: true,
  matchReportFormat: 'png+txt',
};

export interface SavedPreset {
  id: string;
  name: string;
  config: ComparisonConfig;
  watermarkDataUrl?: string;
  watermarkName?: string;
}

export interface LocalLutItem {
  id: string;
  name: string;
  fileName: string;
  filePath: string;
  relPath: string; // relative path inside DaVinci Resolve LUT dir (for native SetLUT)
  pack: string;
  category: 'film' | 'creative' | 'conversion' | 'camera' | 'igualar';
  spaceTag: 'Rec.709' | 'Log' | 'Log → Rec.709' | 'Universal';
  size: number;
}

export interface LocalLutLibrary {
  rootDir: string | null;
  totalFiles: number;
  uniqueCount: number;
  packs: Array<{ name: string; category: LocalLutItem['category']; count: number }>;
  items: LocalLutItem[];
}

export interface ElectronAPI {
  openStillDialog: (title: string) => Promise<Array<{ filePath: string; name: string; buffer: Uint8Array; size: number }>>;
  openRefFolderDialog?: (title?: string) => Promise<{
    folderPath: string;
    files: Array<{ filePath: string; name: string; buffer: Uint8Array; size: number }>;
  } | null>;
  openLogoDialog: () => Promise<{ filePath: string; name: string; buffer: Uint8Array } | null>;
  readFileByPath: (filePath: string) => Promise<{ filePath: string; name: string; buffer: Uint8Array; size: number } | null>;
  saveExportDialog: (options: {
    defaultName: string;
    format: ExportFormat;
    bytes: Uint8Array;
    sidecars?: Array<{ suffix: string; bytes?: Uint8Array; text?: string }>;
  }) => Promise<{ canceled: boolean; filePath?: string; sidecarPaths?: string[]; error?: string }>;
  saveLutDialog: (options: {
    defaultName: string;
    content: string;
    preferredDir?: string;
  }) => Promise<{ canceled: boolean; filePath?: string; error?: string }>;
  detectDaVinciLutDir: () => Promise<string | null>;
  pickFolder: (title?: string, defaultPath?: string) => Promise<string | null>;
  saveLutDirect: (options: {
    folderPath: string;
    fileName: string;
    content: string;
    createSubfolder?: boolean;
  }) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  showInFolder: (filePath: string) => Promise<void>;
  getPreloadedStills: () => Promise<{
    refs: Array<{ filePath: string; name: string; buffer: Uint8Array; size: number }>;
    shots: Array<{ filePath: string; name: string; buffer: Uint8Array; size: number }>;
  }>;
  getUpdateInfo: () => Promise<{
    currentVersion: string;
    hotUpdateAvailable: boolean;
    updateAvailable: boolean;
    latestVersion: string;
    installerPath: string | null;
    isPortable: boolean;
    status?: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
    downloadPercent?: number;
    releaseUrl?: string | null;
    source?: 'github' | 'local' | 'none';
    error?: string | null;
  }>;
  checkForUpdates?: () => Promise<{
    currentVersion: string;
    hotUpdateAvailable: boolean;
    updateAvailable: boolean;
    latestVersion: string;
    installerPath: string | null;
    isPortable: boolean;
    status?: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
    downloadPercent?: number;
    releaseUrl?: string | null;
    source?: 'github' | 'local' | 'none';
    error?: string | null;
  }>;
  onUpdateStatus?: (
    callback: (payload: {
      currentVersion: string;
      hotUpdateAvailable: boolean;
      updateAvailable: boolean;
      latestVersion: string;
      installerPath: string | null;
      isPortable: boolean;
      status?: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
      downloadPercent?: number;
      releaseUrl?: string | null;
      source?: 'github' | 'local' | 'none';
      error?: string | null;
    }) => void
  ) => () => void;
  reloadLiveUpdate: () => Promise<{ ok: boolean }>;
  applyUpdate: () => Promise<{ ok: boolean; error?: string }>;
  getOfxPluginStatus?: () => Promise<{
    installed: boolean;
    installedVersion: string | null;
    bundledVersion: string;
    installerAvailable: boolean;
    installerPath: string | null;
    needsUpdate: boolean;
    hashMismatch?: boolean;
  }>;
  onOfxStatusChanged?: (
    callback: (payload: {
      installed: boolean;
      installedVersion: string | null;
      bundledVersion: string;
      installerAvailable: boolean;
      installerPath: string | null;
      needsUpdate: boolean;
      hashMismatch?: boolean;
    }) => void
  ) => () => void;
  launchOfxInstaller?: () => Promise<{ ok: boolean; installerPath?: string; error?: string }>;
  writeClipboardPng: (bytes: Uint8Array) => Promise<{ ok: boolean; error?: string }>;
  writeClipboardText?: (text: string) => Promise<{ ok: boolean; error?: string }>;
  openCubeLutDialog: (
    preferredDir?: string
  ) => Promise<{ filePath: string; name: string; content: string } | null>;
  saveBinaryDialog: (options: {
    title: string;
    defaultName: string;
    ext: string;
    filterName: string;
    bytes: Uint8Array;
  }) => Promise<{ canceled: boolean; filePath?: string; error?: string }>;
  batchWriteFiles: (options: {
    folderPath?: string;
    dialogTitle?: string;
    files: Array<{ fileName: string; bytes?: Uint8Array; text?: string }>;
  }) => Promise<{
    canceled: boolean;
    savedCount: number;
    folderPath?: string;
    firstPath?: string;
    error?: string;
  }>;
  startWatchFolder: (folderPath: string) => Promise<{ ok: boolean; folderPath?: string; error?: string }>;
  stopWatchFolder: () => Promise<{ ok: boolean }>;
  onWatchNewStill: (
    callback: (file: { filePath: string; name: string; buffer: Uint8Array; size: number }) => void
  ) => () => void;
  saveProjectDialog: (options: {
    defaultName: string;
    json: string;
  }) => Promise<{ canceled: boolean; filePath?: string; error?: string }>;
  openProjectDialog: () => Promise<{ filePath: string; name: string; json: string } | null>;
  scanLocalLuts: (extraDirs?: string[]) => Promise<LocalLutLibrary>;
  readLutTextByPath: (filePath: string) => Promise<{ filePath: string; name: string; content: string } | null>;
  openVideoDialog: () => Promise<{
    filePath: string;
    name: string;
    mediaUrl: string;
    size: number;
    duration?: number;
    codec?: string;
    pixFmt?: string;
    isProFormat?: boolean;
    detectedCamera?: string;
    detectedInputSpace?: string;
    cameraLutHint?: string;
  } | null>;
  openVideoByPath: (filePath: string) => Promise<{
    filePath: string;
    name: string;
    mediaUrl: string;
    size: number;
    duration?: number;
    codec?: string;
    pixFmt?: string;
    isProFormat?: boolean;
    detectedCamera?: string;
    detectedInputSpace?: string;
    cameraLutHint?: string;
  } | null>;
  extractVideoFrameFfmpeg: (options: {
    filePath: string;
    timeSec: number;
    maxWidth?: number;
  }) => Promise<{ ok: boolean; bytes?: Uint8Array; error?: string }>;
  buildVideoPreviewProxy?: (filePath: string) => Promise<{
    ok: boolean;
    proxyPath?: string;
    mediaUrl?: string;
    cached?: boolean;
    error?: string;
  }>;
  probeVideoFfmpeg: (filePath: string) => Promise<{
    ok: boolean;
    duration?: number;
    width?: number;
    height?: number;
    codec?: string;
    pixFmt?: string;
    isProFormat?: boolean;
    detectedCamera?: string;
    detectedInputSpace?: string;
    cameraLutHint?: string;
  }>;
  exportGradedVideoFfmpeg?: (options: {
    sourcePath: string;
    cubeText: string;
    defaultName: string;
    codec: 'h264' | 'hevc' | 'prores_422_hq' | 'dnxhr_hqx';
    container: 'mp4' | 'mov';
    quality: 'master' | 'high' | 'web';
    bitrateMbps?: number;
    keepAudio?: boolean;
    trimStartSec?: number;
    trimEndSec?: number;
  }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    error?: string;
  }>;
  cancelVideoExportFfmpeg?: () => Promise<{ ok: boolean }>;
  onVideoExportProgress?: (
    callback: (payload: {
      percent: number;
      speed: string;
    }) => void
  ) => () => void;
  rawGetDecoderInfo?: () => Promise<{
    ok: boolean;
    available: boolean;
    librawVersion?: string;
    supportedCameras?: number;
    error?: string;
  }>;
  rawProbeFile?: (filePath: string) => Promise<{
    ok: boolean;
    meta?: RawMetadata;
    thumbFormat?: 'jpeg' | 'bitmap' | 'none';
    thumbBytes?: Uint8Array;
    probeMs?: number;
    cached?: boolean;
    error?: string;
  }>;
  rawDevelopFile?: (options: {
    filePath: string;
    params: RawDevelopParams;
  }) => Promise<{
    ok: boolean;
    meta?: RawMetadata;
    width?: number;
    height?: number;
    bps?: number;
    rgb16Bytes?: Uint8Array;
    inputColorSpace?: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
    inputLinear?: boolean;
    decodeMs?: number;
    halfSize?: boolean;
    error?: string;
  }>;
  photoReadSidecar?: (photoPath: string) => Promise<{
    ok: boolean;
    found: boolean;
    sidecarPath?: string;
    data?: unknown;
    error?: string;
  }>;
  photoWriteSidecar?: (options: {
    photoPath: string;
    data: unknown;
  }) => Promise<{
    ok: boolean;
    sidecarPath?: string;
    error?: string;
  }>;
  installDaVinciScript: (options: {
    fileName: string;
    scriptContent: string;
  }) => Promise<{ ok: boolean; scriptPath?: string; error?: string }>;
  getDaVinciBridgeStatus: () => Promise<DaVinciBridgeStatus>;
  sendGradeToDaVinci: (req: DaVinciBridgeSendRequest) => Promise<DaVinciBridgeApplyResult>;
  restoreDaVinciVersion: (options: {
    versionName?: string;
    resetAll?: boolean;
  }) => Promise<{ ok: boolean; connected: boolean; clipName?: string; activeVersion?: string; error?: string }>;
  captureDaVinciTemplate: () => Promise<{
    ok: boolean;
    connected: boolean;
    templateDrxPath?: string;
    numNodes?: number;
    error?: string;
  }>;
  exportDaVinciCurrentFrame: () => Promise<{
    ok: boolean;
    connected: boolean;
    bytes?: Uint8Array;
    clipName?: string | null;
    clipFilePath?: string | null;
    clipPlayheadSec?: number | null;
    timecode?: string | null;
    currentVersion?: string | null;
    colorManagement?: Record<string, string> | null;
    clipColorMeta?: DaVinciBridgeStatus['clipColorMeta'];
    nodeDetails?: DaVinciBridgeStatus['nodeDetails'];
    conflicts?: DaVinciBridgeStatus['conflicts'];
    apiLimitations?: string[];
    error?: string;
  }>;
  getDaVinciSyncHistory: () => Promise<DaVinciSyncRecord[]>;
  readTimelineFrames?: (start: number, count: number) => Promise<{
    ok: boolean;
    connected: boolean;
    total?: number;
    timelineName?: string;
    items?: TimelineFrameItem[];
    error?: string;
  }>;
  listDaVinciPowerGrades?: () => Promise<{
    ok: boolean;
    connected: boolean;
    powergrades?: Array<{ album: string; label: string; drxPath: string | null; bytes?: Uint8Array }>;
    error?: string;
  }>;
  applyPowerGradeToItem?: (options: { itemId: string; drxPath: string; versionName: string }) => Promise<{
    ok: boolean;
    connected: boolean;
    clipName?: string;
    previousVersion?: string | null;
    activeVersion?: string;
    error?: string | null;
  }>;
  applyLutToTimelineItem?: (options: {
    itemId: string;
    lutName: string;
    cubeText: string;
    versionName: string;
    nodeLabel?: string;
  }) => Promise<{
    ok: boolean;
    connected: boolean;
    clipName?: string;
    previousVersion?: string | null;
    activeVersion?: string;
    lutRelPath?: string;
    error?: string | null;
  }>;
  applyModularGradeToTimelineItem?: (options: {
    itemId: string;
    gradeName: string;
    versionName: string;
    nodes: DaVinciBridgeNodePayload[];
    filesToWrite: Array<{ fileName: string; text: string }>;
  }) => Promise<{
    ok: boolean;
    connected: boolean;
    clipName?: string;
    previousVersion?: string | null;
    activeVersion?: string;
    appliedNodeCount?: number;
    needsTemplate?: boolean;
    error?: string | null;
  }>;
  writeSessionAutosave?: (json: string) => Promise<{ ok: boolean; savedAt?: string; error?: string }>;
  readSessionAutosave?: () => Promise<{ ok: boolean; json?: string | null; savedAt?: string | null; error?: string }>;
  clearSessionAutosave?: () => Promise<{ ok: boolean }>;
  getMigrationStatus?: () => Promise<{
    ok: boolean;
    migratedFromLegacy: boolean;
    legacyDir?: string | null;
    currentDir?: string;
    copiedItems?: string[];
  }>;
  getPremiereStatus?: () => Promise<{
    premiereInstalled: boolean;
    premiereRunning: boolean;
    activeProjectName?: string | null;
    activeProjectPath?: string | null;
    creativeLutDir: string | null;
    technicalLutDir: string | null;
    userCreativeLutDir: string;
    userTechnicalLutDir: string;
    mediaCorePluginDir: string;
    mediaCoreExists: boolean;
    nativePluginInstalled: boolean;
    nativePluginPath: string | null;
    nativeInstallerAvailable: boolean;
    cepInstalled?: boolean;
    cepConnected?: boolean;
    liveSequenceName?: string | null;
    liveClipName?: string | null;
    liveClipFilePath?: string | null;
    livePlayheadSec?: number | null;
  }>;
  installPremiereCepExtension?: () => Promise<{ ok: boolean; installDir?: string; message?: string; error?: string }>;
  onPremiereLivePullClip?: (
    callback: (payload: { filePath: string; clipName: string; playheadSec: number }) => void
  ) => () => void;
  getPremiereProjectClips?: () => Promise<{
    ok: boolean;
    running: boolean;
    projectName?: string | null;
    projectPath?: string | null;
    clips: Array<{ name: string; filePath: string; size: number }>;
    siblingProjects?: Array<{ name: string; filePath: string }>;
  }>;
  readPremierePrprojClips?: (prprojPath: string) => Promise<{
    ok: boolean;
    projectName?: string;
    projectPath?: string;
    clips: Array<{ name: string; filePath: string; size: number }>;
  }>;
  installLutToPremiereLumetri?: (options: {
    slot: 'creative' | 'technical';
    fileName: string;
    content: string;
    intensity?: number;
    lumetriSliders?: {
      exposure?: number;
      contrast?: number;
      highlights?: number;
      shadows?: number;
      temperature?: number;
      tint?: number;
      saturation?: number;
    };
  }) => Promise<{ ok: boolean; filePath?: string; appliedLiveViaCep?: boolean; error?: string }>;
  exportPremierePreset?: (options: {
    defaultName: string;
    xmlContent: string;
  }) => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;
  openPremierePluginInstaller?: () => Promise<{ ok: boolean; message?: string; error?: string }>;
  /** Offline Ed25519 licensing IPC (Open Access mode: all features unlocked) */
  getLicenseStatus?: () => Promise<LicenseStatusSnapshot>;
  activateLicense?: (code: string) => Promise<{ ok: boolean; status: LicenseStatusSnapshot; error?: string }>;
  deactivateLicense?: () => Promise<{ ok: boolean; status: LicenseStatusSnapshot }>;
  /** First-run onboarding preferences & real local environment probe */
  getOnboardingPreferences?: () => Promise<{ ok: boolean; exists: boolean; preferences: unknown; error?: string }>;
  saveOnboardingPreferences?: (prefs: unknown) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  probeOnboardingEnvironment?: () => Promise<OnboardingEnvironmentProbe>;
  /** Electron 32+ official helper to resolve native disk path from a dropped File object */
  getPathForFile?: (file: File) => string;
}

export type LicensePlanId = 'personal' | 'studio' | 'perpetual' | 'founder';

export interface LicensePayload {
  v: 1;
  kid: string;
  id: string;
  plan: LicensePlanId;
  holder: string;
  email?: string;
  seats: number;
  issuedAt: string;
  expiresAt: string | null;
}

export interface LicenseStatusSnapshot {
  mode: 'open_access' | 'licensed';
  enforcementEnabled: boolean;
  allFeaturesUnlocked: boolean;
  active: boolean;
  expired: boolean;
  keyId: string;
  plan: LicensePlanId | null;
  planLabel: string;
  license: LicensePayload | null;
  codePreview: string | null;
  activatedAt: string | null;
  error?: string;
}

export type EnvComponentStatus = 'ready' | 'needs_setup' | 'unavailable';

export interface EnvironmentCheckItem {
  id: 'resolve' | 'resolve_luts' | 'resolve_template' | 'libraw' | 'ffmpeg' | 'ofx' | 'premiere_cep';
  label: string;
  status: EnvComponentStatus;
  detail: string;
  path?: string | null;
}

export interface OnboardingEnvironmentProbe {
  platform: string;
  arch: string;
  checkedAt: string;
  items: EnvironmentCheckItem[];
}

/** One clip of the Resolve timeline, as read by the bridge (frame = graded, as Resolve renders it). */
export interface TimelineFrameItem {
  index: number;
  track: number;
  name: string | null;
  uniqueId: string | null;
  filePath: string | null;
  timecode: string | null;
  numNodes: number;
  hasGrade: boolean;
  version: string | null;
  bytes?: Uint8Array;
  error?: string | null;
}

export type DaVinciSendMode =
  | 'send_modular'
  | 'update_modular'
  | 'new_version_modular'
  | 'apply_master_lut'
  | 'apply_powergrade';

export type DaVinciBridgeState =
  | 'VERIFIED'
  | 'TEMPLATE_REQUIRED'
  | 'TEMPLATE_INVALID'
  | 'APPLY_FAILED';

export interface DaVinciTemplateMeta {
  nodeCount: number;
  requiredNodes?: number;
  labels: string[];
  resolveVersion?: string | null;
  capturedAt?: string;
  fileSize?: number;
  verified?: boolean;
}

export interface DaVinciBridgeNodePayload {
  index: number;
  id: string;
  label: string;
  color: string;
  kind: 'cdl' | 'lut' | 'ofx_placeholder' | 'passthrough';
  enabled: boolean;
  lutRel?: string;
  cdl?: {
    slope: string;
    offset: string;
    power: string;
    saturation: string;
  };
}

export interface DaVinciBridgeSendRequest {
  mode: DaVinciSendMode;
  gradeName: string;
  versionName?: string;
  albumName?: string;
  masterLutRel: string;
  nodes: DaVinciBridgeNodePayload[];
  filesToWrite: Array<{ fileName: string; text: string }>;
  savePowerGrade?: boolean;
  ofxEffectsNote?: string[];
  gradeHash?: string;
}

export interface DaVinciBridgeStatus {
  ok: boolean;
  connected: boolean;
  processRunning: boolean;
  pythonRuntime: string | null;
  productName?: string | null;
  version?: string | null;
  page?: string | null;
  projectName?: string | null;
  timelineName?: string | null;
  timecode?: string | null;
  clipName?: string | null;
  clipUniqueId?: string | null;
  clipFilePath?: string | null;
  clipFps?: number | null;
  clipPlayheadSec?: number | null;
  currentVersion?: string | null;
  versions?: string[];
  numNodes?: number;
  nodeLabels?: string[];
  nodeLuts?: string[];
  nodeEnabled?: boolean[];
  nodeDetails?: Array<{
    index: number;
    label: string;
    enabled: boolean;
    lut: string;
    tools: string[] | 'API_UNAVAILABLE';
    cdl: Record<string, unknown> | 'API_UNAVAILABLE';
  }>;
  colorManagement?: Record<string, string> | null;
  clipColorMeta?: {
    inputLut: string;
    inputColorSpace: string;
    inputGamma: string;
    dataLevel: string;
    bitDepth: string;
    videoCodec: string;
  } | null;
  conflicts?: Array<{ code: string; severity: 'critical' | 'warning'; message: string }>;
  apiLimitations?: string[];
  isModularGraph?: boolean;
  hasTemplateDrx?: boolean;
  templateState?: 'TEMPLATE_VALID' | 'TEMPLATE_REQUIRED' | 'TEMPLATE_INVALID';
  templateMeta?: DaVinciTemplateMeta | null;
  diagnostic?: string;
  error?: string;
}

export interface DaVinciSyncRecord {
  id: string;
  timestamp: string;
  mode: DaVinciSendMode;
  gradeName: string;
  albumName: string;
  projectName?: string | null;
  timelineName?: string | null;
  clipName?: string | null;
  clipUniqueId?: string | null;
  previousVersion?: string | null;
  activeVersion?: string | null;
  appliedNodeCount: number;
  powerGradeSaved: boolean;
  exportDir: string;
  gradeHash?: string;
  warnings: string[];
}

export interface DaVinciBridgeApplyResult {
  ok: boolean;
  connected: boolean;
  mode?: DaVinciSendMode;
  bridgeState?: DaVinciBridgeState;
  gradeName?: string;
  projectName?: string | null;
  timelineName?: string | null;
  clipName?: string | null;
  clipUniqueId?: string | null;
  previousVersion?: string | null;
  activeVersion?: string | null;
  versions?: string[];
  numNodes?: number;
  requiredNodes?: number;
  needsTemplate?: boolean;
  templateApplied?: boolean;
  appliedNodes?: Array<{
    index: number;
    label: string;
    type: string;
    enabled?: boolean;
    ok: boolean;
    target: string;
    verifiedValue?: string;
    verifiedLut?: string;
  }>;
  powerGradeSaved?: boolean;
  albumName?: string;
  drxExportedDir?: string | null;
  exportDir?: string;
  record?: DaVinciSyncRecord;
  warnings?: string[];
  error?: string;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
