import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  openStillDialog: (title: string) => ipcRenderer.invoke('dialog:openStill', title),
  openRefFolderDialog: (title?: string) => ipcRenderer.invoke('dialog:openImageFolder', title),
  openLogoDialog: () => ipcRenderer.invoke('dialog:openLogo'),
  readFileByPath: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
  saveExportDialog: (options: {
    defaultName: string;
    format: 'png' | 'jpeg';
    bytes: Uint8Array;
    sidecars?: Array<{ suffix: string; bytes?: Uint8Array; text?: string }>;
  }) => ipcRenderer.invoke('dialog:saveExport', options),
  saveLutDialog: (options: {
    defaultName: string;
    content: string;
    preferredDir?: string;
  }) => ipcRenderer.invoke('dialog:saveLut', options),
  detectDaVinciLutDir: () => ipcRenderer.invoke('davinci:detectLutDir'),
  pickFolder: (title?: string, defaultPath?: string) =>
    ipcRenderer.invoke('dialog:pickFolder', title, defaultPath),
  saveLutDirect: (options: {
    folderPath: string;
    fileName: string;
    content: string;
    createSubfolder?: boolean;
  }) => ipcRenderer.invoke('davinci:saveLutDirect', options),
  showInFolder: (filePath: string) => ipcRenderer.invoke('shell:showInFolder', filePath),
  getPreloadedStills: () => ipcRenderer.invoke('session:getPreloadedStills'),
  getUpdateInfo: () => ipcRenderer.invoke('app:getUpdateInfo'),
  checkForUpdates: () => ipcRenderer.invoke('app:checkForUpdates'),
  onUpdateStatus: (callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
    ipcRenderer.on('app:updateStatus', listener);
    return () => ipcRenderer.removeListener('app:updateStatus', listener);
  },
  reloadLiveUpdate: () => ipcRenderer.invoke('app:reloadLiveUpdate'),
  applyUpdate: () => ipcRenderer.invoke('app:applyUpdate'),
  getOfxPluginStatus: () => ipcRenderer.invoke('ofx:getPluginStatus'),
  onOfxStatusChanged: (callback: (payload: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
    ipcRenderer.on('ofx:statusChanged', listener);
    return () => ipcRenderer.removeListener('ofx:statusChanged', listener);
  },
  launchOfxInstaller: () => ipcRenderer.invoke('ofx:launchInstaller'),
  writeClipboardPng: (bytes: Uint8Array) => ipcRenderer.invoke('clipboard:writePng', bytes),
  writeClipboardText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
  openCubeLutDialog: (preferredDir?: string) => ipcRenderer.invoke('dialog:openCubeLut', preferredDir),
  saveBinaryDialog: (options: {
    title: string;
    defaultName: string;
    ext: string;
    filterName: string;
    bytes: Uint8Array;
  }) => ipcRenderer.invoke('dialog:saveBinary', options),
  batchWriteFiles: (options: {
    folderPath?: string;
    dialogTitle?: string;
    files: Array<{ fileName: string; bytes?: Uint8Array; text?: string }>;
  }) => ipcRenderer.invoke('batch:writeFiles', options),
  startWatchFolder: (folderPath: string) => ipcRenderer.invoke('watch:start', folderPath),
  stopWatchFolder: () => ipcRenderer.invoke('watch:stop'),
  onWatchNewStill: (
    callback: (file: { filePath: string; name: string; buffer: Uint8Array; size: number }) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { filePath: string; name: string; buffer: Uint8Array; size: number }
    ) => callback(payload);
    ipcRenderer.on('watch:newStill', listener);
    return () => ipcRenderer.removeListener('watch:newStill', listener);
  },
  saveProjectDialog: (options: { defaultName: string; json: string }) =>
    ipcRenderer.invoke('project:save', options),
  openProjectDialog: () => ipcRenderer.invoke('project:open'),
  writeSessionAutosave: (json: string) => ipcRenderer.invoke('session:writeAutosave', json),
  readSessionAutosave: () => ipcRenderer.invoke('session:readAutosave'),
  clearSessionAutosave: () => ipcRenderer.invoke('session:clearAutosave'),
  getMigrationStatus: () => ipcRenderer.invoke('app:getMigrationStatus'),
  scanLocalLuts: (extraDirs?: string[]) => ipcRenderer.invoke('lut:scanLibrary', extraDirs),
  readLutTextByPath: (filePath: string) => ipcRenderer.invoke('lut:readText', filePath),
  openVideoDialog: () => ipcRenderer.invoke('dialog:openVideo'),
  openVideoByPath: (filePath: string) => ipcRenderer.invoke('video:openByPath', filePath),
  extractVideoFrameFfmpeg: (options: { filePath: string; timeSec: number; maxWidth?: number }) =>
    ipcRenderer.invoke('video:extractFrameFfmpeg', options),
  buildVideoPreviewProxy: (filePath: string) => ipcRenderer.invoke('video:buildPreviewProxy', filePath),
  probeVideoFfmpeg: (filePath: string) => ipcRenderer.invoke('video:probeFfmpeg', filePath),
  exportGradedVideoFfmpeg: (options: {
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
  }) => ipcRenderer.invoke('video:exportGradedFfmpeg', options),
  cancelVideoExportFfmpeg: () => ipcRenderer.invoke('video:cancelExport'),
  onVideoExportProgress: (callback: (payload: { percent: number; speed: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { percent: number; speed: string }) =>
      callback(payload);
    ipcRenderer.on('video:exportProgress', listener);
    return () => ipcRenderer.removeListener('video:exportProgress', listener);
  },
  rawGetDecoderInfo: () => ipcRenderer.invoke('raw:info'),
  rawProbeFile: (filePath: string) => ipcRenderer.invoke('raw:probe', filePath),
  rawDevelopFile: (options: { filePath: string; params: unknown }) => ipcRenderer.invoke('raw:develop', options),
  photoReadSidecar: (photoPath: string) => ipcRenderer.invoke('photo:readSidecar', photoPath),
  photoWriteSidecar: (options: { photoPath: string; data: unknown }) =>
    ipcRenderer.invoke('photo:writeSidecar', options),
  installDaVinciScript: (options: { fileName: string; scriptContent: string }) =>
    ipcRenderer.invoke('davinci:installScript', options),
  getDaVinciBridgeStatus: () => ipcRenderer.invoke('davinci:bridgeStatus'),
  sendGradeToDaVinci: (req: unknown) => ipcRenderer.invoke('davinci:bridgeSendGrade', req),
  restoreDaVinciVersion: (options: { versionName?: string; resetAll?: boolean }) =>
    ipcRenderer.invoke('davinci:bridgeRestoreVersion', options),
  captureDaVinciTemplate: () => ipcRenderer.invoke('davinci:bridgeCaptureTemplate'),
  exportDaVinciCurrentFrame: () => ipcRenderer.invoke('davinci:bridgeExportCurrentFrame'),
  getDaVinciSyncHistory: () => ipcRenderer.invoke('davinci:bridgeHistory'),
  readTimelineFrames: (start: number, count: number) => ipcRenderer.invoke('davinci:timelineFrames', start, count),
  listDaVinciPowerGrades: () => ipcRenderer.invoke('davinci:listPowerGrades'),
  applyPowerGradeToItem: (options: { itemId: string; drxPath: string; versionName: string }) =>
    ipcRenderer.invoke('davinci:applyPowerGradeToItem', options),
  applyLutToTimelineItem: (options: {
    itemId: string;
    lutName: string;
    cubeText: string;
    versionName: string;
    nodeLabel?: string;
  }) => ipcRenderer.invoke('davinci:applyLutToItem', options),
  applyModularGradeToTimelineItem: (options: {
    itemId: string;
    gradeName: string;
    versionName: string;
    nodes: unknown[];
    filesToWrite: Array<{ fileName: string; text: string }>;
  }) => ipcRenderer.invoke('davinci:applyModularToItem', options),
  getPremiereStatus: () => ipcRenderer.invoke('premiere:getStatus'),
  getPremiereProjectClips: () => ipcRenderer.invoke('premiere:getProjectClips'),
  readPremierePrprojClips: (prprojPath: string) => ipcRenderer.invoke('premiere:readPrprojClips', prprojPath),
  installPremiereCepExtension: () => ipcRenderer.invoke('premiere:installCepExtension'),
  onPremiereLivePullClip: (
    callback: (payload: { filePath: string; clipName: string; playheadSec: number }) => void
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { filePath: string; clipName: string; playheadSec: number }
    ) => callback(payload);
    ipcRenderer.on('premiere:livePullClip', listener);
    return () => ipcRenderer.removeListener('premiere:livePullClip', listener);
  },
  installLutToPremiereLumetri: (options: {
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
  }) => ipcRenderer.invoke('premiere:installLutToLumetri', options),
  exportPremierePreset: (options: { defaultName: string; xmlContent: string }) =>
    ipcRenderer.invoke('premiere:exportPreset', options),
  openPremierePluginInstaller: () => ipcRenderer.invoke('premiere:openPluginInstaller'),
  getLicenseStatus: () => ipcRenderer.invoke('license:getStatus'),
  activateLicense: (code: string) => ipcRenderer.invoke('license:activate', code),
  deactivateLicense: () => ipcRenderer.invoke('license:deactivate'),
  getOnboardingPreferences: () => ipcRenderer.invoke('onboarding:getPreferences'),
  saveOnboardingPreferences: (prefs: unknown) => ipcRenderer.invoke('onboarding:savePreferences', prefs),
  probeOnboardingEnvironment: () => ipcRenderer.invoke('onboarding:probeEnvironment'),
});
