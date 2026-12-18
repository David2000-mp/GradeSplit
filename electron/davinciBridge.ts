import { app } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getPlatformResolveConfig } from './platformPaths';

export type DaVinciSendMode =
  | 'send_modular'
  | 'update_modular'
  | 'new_version_modular'
  | 'apply_master_lut'
  | 'apply_powergrade';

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

function getBridgeDataDir(): string {
  const dir = path.join(app.getPath('userData'), 'davinci_bridge');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getTemplateDir(): string {
  const dir = path.join(getBridgeDataDir(), 'templates');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getTemplateDrxPath(): string {
  return path.join(getTemplateDir(), 'gradesplit_13nodes_template.drx');
}

function getHistoryPath(): string {
  return path.join(getBridgeDataDir(), 'sync_history.json');
}

export function readSyncHistory(): DaVinciSyncRecord[] {
  const hp = getHistoryPath();
  if (!fs.existsSync(hp)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(hp, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendSyncHistory(rec: DaVinciSyncRecord): void {
  const list = readSyncHistory();
  list.unshift(rec);
  try {
    fs.writeFileSync(getHistoryPath(), JSON.stringify(list.slice(0, 40), null, 2), 'utf-8');
  } catch {
    // non-fatal
  }
}

function findResolvePython(): string | null {
  const cfg = getPlatformResolveConfig(process.platform);
  for (const c of cfg.pythonCandidates) {
    if (!c) continue;
    // Absolute path candidates must exist on disk; bare binary names ('python', 'python3') fall back via PATH
    if (path.isAbsolute(c)) {
      if (fs.existsSync(c)) return c;
    } else {
      return c;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function findBridgeScriptPath(): string {
  // Packaged apps always use their bundled app.asar.unpacked bridge; dev runs use dist-electron/ or electron/
  const candidates = [
    path.join(__dirname.replace(/app\.asar/i, 'app.asar.unpacked'), 'resolve_bridge.py'),
    path.join(__dirname, 'resolve_bridge.py'),
    path.join(__dirname, '..', 'dist-electron', 'resolve_bridge.py'),
    path.join(__dirname, '..', 'electron', 'resolve_bridge.py'),
    path.join(process.resourcesPath || '', 'app.asar.unpacked', 'dist-electron', 'resolve_bridge.py'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return path.join(__dirname, 'resolve_bridge.py');
}

function isResolveProcessRunning(): Promise<boolean> {
  const { bin, args, matchRe } = getPlatformResolveConfig(process.platform).processCheck;
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(false);
          return;
        }
        resolve(matchRe.test(stdout));
      }
    );
  });
}

function detectDaVinciLutRoot(): string | null {
  const cfg = getPlatformResolveConfig(process.platform);
  const candidates = [
    ...cfg.lutDirCandidates,
    path.join(app.getPath('appData'), 'Blackmagic Design', 'DaVinci Resolve', 'Support', 'LUT'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return null;
}

function runBridgeCli(cmd: string, payload: Record<string, unknown>, timeoutMs = 15000): Promise<any> {
  return new Promise((resolve) => {
    const pyExe = findResolvePython();
    const scriptPath = findBridgeScriptPath();
    if (!pyExe) {
      resolve({ ok: false, connected: false, error: 'No se encontró ResolvePython.exe ni Python en el sistema.' });
      return;
    }
    if (!fs.existsSync(scriptPath)) {
      resolve({ ok: false, connected: false, error: `No se encontró el script puente: ${scriptPath}` });
      return;
    }

    const payloadPath = path.join(
      getBridgeDataDir(),
      `req_${cmd}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.json`
    );
    try {
      fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf-8');
    } catch (err) {
      resolve({ ok: false, connected: false, error: `Error escribiendo payload: ${String(err)}` });
      return;
    }

    const platformResolve = getPlatformResolveConfig(process.platform);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      RESOLVE_SCRIPT_API: process.env.RESOLVE_SCRIPT_API || platformResolve.scriptApiDir,
      RESOLVE_SCRIPT_LIB: process.env.RESOLVE_SCRIPT_LIB || platformResolve.scriptLibPath,
    };

    execFile(
      pyExe,
      [scriptPath, '--cmd', cmd, '--payload', payloadPath],
      { timeout: timeoutMs, windowsHide: true, env, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          if (fs.existsSync(payloadPath)) fs.unlinkSync(payloadPath);
        } catch {
          // ignore
        }

        const out = String(stdout || '');
        const match = out.match(/__GS_JSON_BEGIN__\s*([\s\S]*?)\s*__GS_JSON_END__/);
        if (match && match[1]) {
          try {
            resolve(JSON.parse(match[1]));
            return;
          } catch (parseErr) {
            resolve({
              ok: false,
              connected: false,
              error: `Error parseando JSON del bridge: ${String(parseErr)}`,
            });
            return;
          }
        }

        resolve({
          ok: false,
          connected: false,
          error:
            (stderr && stderr.trim().slice(0, 300)) ||
            (err ? err.message : 'Sin respuesta del intérprete ResolvePython.'),
        });
      }
    );
  });
}

export async function getDaVinciBridgeStatus(): Promise<DaVinciBridgeStatus> {
  const pyExe = findResolvePython();
  const processRunning = await isResolveProcessRunning();
  const templateDrxPath = getTemplateDrxPath();
  const hasTemplateDrx = fs.existsSync(templateDrxPath);

  if (!processRunning) {
    return {
      ok: false,
      connected: false,
      processRunning: false,
      pythonRuntime: pyExe,
      hasTemplateDrx,
      diagnostic: 'DaVinci Resolve no está abierto. Abre Resolve y selecciona un clip en la página Color.',
    };
  }

  const res = await runBridgeCli('status', { templateDrxPath }, 8000);
  if (!res || !res.connected) {
    return {
      ok: false,
      connected: false,
      processRunning: true,
      pythonRuntime: pyExe,
      hasTemplateDrx,
      diagnostic:
        'DaVinci Resolve está abierto pero no respondió al scripting externo. En Resolve Studio activa: Preferences → System → General → External scripting using = Local y reinicia Resolve.',
      error: res?.error,
    };
  }

  return {
    ...res,
    processRunning: true,
    pythonRuntime: pyExe,
    hasTemplateDrx,
  };
}

export async function sendGradeToDaVinci(req: DaVinciBridgeSendRequest): Promise<DaVinciBridgeApplyResult> {
  const lutRoot = detectDaVinciLutRoot();
  if (!lutRoot) {
    return {
      ok: false,
      connected: false,
      error: 'No se encontró la carpeta de LUTs de DaVinci Resolve (Support\\LUT).',
    };
  }

  const albumName = (req.albumName || 'AUTOMATCH').trim() || 'AUTOMATCH';
  const safeAlbum = albumName.replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'AUTOMATCH';
  // The LUTs go exactly where the node paths point (<album>/<grade>_<tag>), so renderer and bridge can't diverge
  const relDir = (req.masterLutRel || '').split('/').slice(0, -1);
  const safeSeg = (s: string) => s.replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '');
  const safeFolder =
    relDir.length === 2 && safeSeg(relDir[1])
      ? safeSeg(relDir[1])
      : safeSeg(req.gradeName) || 'GradeSplit_Look';
  const exportDir = path.join(lutRoot, relDir.length === 2 && safeSeg(relDir[0]) ? safeSeg(relDir[0]) : safeAlbum, safeFolder);

  // 1. Write all modular node LUTs, Master LUT, CDL, and manifest.json to DaVinci LUT root
  try {
    fs.mkdirSync(exportDir, { recursive: true });
    const resolvedExportDir = path.resolve(exportDir) + path.sep;
    for (const f of req.filesToWrite) {
      const safeName = path.basename(String(f.fileName || '')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_');
      if (!safeName || safeName === '.' || safeName === '..') continue;
      const destPath = path.resolve(exportDir, safeName);
      if (!destPath.startsWith(resolvedExportDir)) continue;
      fs.writeFileSync(destPath, f.text, 'utf-8');
    }
    fs.writeFileSync(
      path.join(exportDir, 'gradesplit_manifest.json'),
      JSON.stringify(
        {
          gradeName: req.gradeName,
          albumName,
          mode: req.mode,
          timestamp: new Date().toISOString(),
          gradeHash: req.gradeHash,
          masterLutRel: req.masterLutRel,
          nodes: req.nodes,
          ofxEffectsNote: req.ofxEffectsNote || [],
        },
        null,
        2
      ),
      'utf-8'
    );
  } catch (err) {
    return {
      ok: false,
      connected: false,
      error: `No se pudieron escribir los archivos LUT en ${exportDir}: ${String(err)}`,
    };
  }

  // 2. Invoke live DaVinci Resolve bridge via ResolvePython.exe
  const templateDrxPath = getTemplateDrxPath();
  const res = await runBridgeCli(
    'apply_grade',
    {
      mode: req.mode,
      gradeName: req.gradeName,
      versionName: req.versionName || req.gradeName,
      albumName,
      masterLutRel: req.masterLutRel,
      nodes: req.nodes,
      templateDrxPath,
      exportDir,
      savePowerGrade: Boolean(req.savePowerGrade || req.mode === 'apply_powergrade'),
    },
    22000
  );

  if (!res || !res.ok) {
    return {
      ok: false,
      connected: Boolean(res?.connected),
      bridgeState: res?.bridgeState || (res?.needsTemplate ? 'TEMPLATE_REQUIRED' : 'APPLY_FAILED'),
      needsTemplate: Boolean(res?.needsTemplate),
      numNodes: res?.numNodes,
      requiredNodes: res?.requiredNodes,
      clipName: res?.clipName,
      exportDir,
      warnings: res?.warnings || [],
      error: res?.error || 'DaVinci Resolve no pudo aplicar el grade.',
    };
  }

  const record: DaVinciSyncRecord = {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    mode: req.mode,
    gradeName: req.gradeName,
    albumName,
    projectName: res.projectName,
    timelineName: res.timelineName,
    clipName: res.clipName,
    clipUniqueId: res.clipUniqueId,
    previousVersion: res.previousVersion,
    activeVersion: res.activeVersion,
    appliedNodeCount: Array.isArray(res.appliedNodes) ? res.appliedNodes.filter((n: any) => n.ok).length : 0,
    powerGradeSaved: Boolean(res.powerGradeSaved),
    exportDir,
    gradeHash: req.gradeHash,
    warnings: res.warnings || [],
  };
  appendSyncHistory(record);

  return {
    ...res,
    exportDir,
    record,
  };
}

export async function restoreDaVinciVersion(options: {
  versionName?: string;
  resetAll?: boolean;
}): Promise<{ ok: boolean; connected: boolean; clipName?: string; activeVersion?: string; error?: string }> {
  return runBridgeCli('restore_version', options, 12000);
}

export async function captureDaVinci10NodeTemplate(clearExisting = false): Promise<{
  ok: boolean;
  connected: boolean;
  templateDrxPath?: string;
  numNodes?: number;
  templateMeta?: DaVinciTemplateMeta;
  error?: string;
}> {
  return runBridgeCli(
    'capture_template_drx',
    { templateDir: getTemplateDir(), clearExisting },
    15000
  );
}

/**
 * Exports the live rendered frame from DaVinci Resolve (ExportCurrentFrameAsStill)
 * and returns its PNG bytes + live Color Management / NodeGraph readback for parity validation!
 */
export async function exportDaVinciCurrentFrameForParity(): Promise<{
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
}> {
  const outDir = path.join(getBridgeDataDir(), 'parity_captures');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, `resolve_live_${Date.now()}.png`);
  let res = await runBridgeCli('export_current_frame', { outPath }, 15000);
  if (!res?.ok && !res?.connected) {
    // Resolve intermittently refuses scriptapp() (e.g. another client polling it): one short retry
    await new Promise((r) => setTimeout(r, 800));
    res = await runBridgeCli('export_current_frame', { outPath }, 15000);
  }
  if (!res || !res.ok || !res.stillPath || !fs.existsSync(res.stillPath)) {
    return {
      ok: false,
      connected: Boolean(res?.connected),
      error: res?.error || 'No se pudo exportar el cuadro actual desde DaVinci Resolve.',
    };
  }
  try {
    const raw = fs.readFileSync(res.stillPath);
    try { fs.unlinkSync(res.stillPath); } catch { /* ignore */ }
    return {
      ok: true,
      connected: true,
      bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      clipName: res.clipName,
      clipFilePath: res.clipFilePath,
      clipPlayheadSec: res.clipPlayheadSec,
      timecode: res.timecode,
      currentVersion: res.currentVersion,
      colorManagement: res.colorManagement,
      clipColorMeta: res.clipColorMeta,
      nodeDetails: res.nodeDetails,
      conflicts: res.conflicts,
      apiLimitations: res.apiLimitations,
    };
  } catch (err) {
    return {
      ok: false,
      connected: true,
      error: `Error leyendo captura de Resolve: ${String(err)}`,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Timeline scan + PowerGrade library (Lote ↔ Resolve)
// ---------------------------------------------------------------------------------------------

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

const readAndDelete = (p: string | null | undefined): Uint8Array | undefined => {
  if (!p || !fs.existsSync(p)) return undefined;
  const raw = fs.readFileSync(p);
  try { fs.unlinkSync(p); } catch { /* ignore */ }
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
};

/** Graded frames (as Resolve renders them) at the middle of timeline clips [start, start+count). Restores the playhead. */
export async function readTimelineFrames(start: number, count: number): Promise<{
  ok: boolean;
  connected: boolean;
  total?: number;
  timelineName?: string;
  items?: TimelineFrameItem[];
  error?: string;
}> {
  const outDir = path.join(getBridgeDataDir(), 'timeline_frames');
  fs.mkdirSync(outDir, { recursive: true });
  const n = Math.max(1, Math.min(12, Math.floor(count) || 6));
  const res = await runBridgeCli('timeline_frames', { outDir, start: Math.max(0, Math.floor(start) || 0), count: n }, 15000 + n * 6000);
  if (!res?.ok) return { ok: false, connected: Boolean(res?.connected), error: res?.error || 'Resolve no devolvió la línea de tiempo.' };
  const items: TimelineFrameItem[] = (res.items || []).map((it: TimelineFrameItem & { stillPath?: string }) => {
    const { stillPath, ...rest } = it;
    return { ...rest, bytes: readAndDelete(stillPath) };
  });
  return { ok: true, connected: true, total: res.total, timelineName: res.timelineName, items };
}

const powerGradeDir = () => path.join(getBridgeDataDir(), 'powergrades');

/** Every PowerGrade in the project's gallery, with its still image (if Resolve has one) and its .drx. */
export async function listDaVinciPowerGrades(): Promise<{
  ok: boolean;
  connected: boolean;
  powergrades?: Array<{ album: string; label: string; drxPath: string | null; bytes?: Uint8Array }>;
  error?: string;
}> {
  const outDir = powerGradeDir();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const res = await runBridgeCli('list_powergrades', { outDir, limit: 200 }, 120000);
  if (!res?.ok) return { ok: false, connected: Boolean(res?.connected), error: res?.error || 'Resolve no devolvió los PowerGrades.' };
  return {
    ok: true,
    connected: true,
    powergrades: (res.powergrades || []).map((p: { album: string; label: string; png?: string; drx?: string }) => ({
      album: p.album,
      label: p.label,
      drxPath: p.drx || null,
      bytes: readAndDelete(p.png),
    })),
  };
}

/** Applies a listed PowerGrade to one timeline clip, always in a new version. */
export async function applyPowerGradeToItem(options: { itemId: string; drxPath: string; versionName: string }) {
  // only .drx files this app exported from the gallery (the path comes from the renderer)
  const dir = path.resolve(powerGradeDir()) + path.sep;
  const drx = path.resolve(String(options.drxPath || ''));
  if (!drx.startsWith(dir) || !/\.drx$/i.test(drx) || !fs.existsSync(drx)) {
    return { ok: false, connected: true, error: 'PowerGrade no válido: vuelve a leer los PowerGrades.' };
  }
  return runBridgeCli('apply_drx_item', { itemId: options.itemId, drxPath: drx, versionName: options.versionName }, 30000);
}

/** Writes a 3D .cube LUT into Resolve's LUT root and applies it to a single timeline clip inside a new version. */
export async function applyLutToTimelineItem(options: {
  itemId: string;
  lutName: string;
  cubeText: string;
  versionName: string;
  nodeLabel?: string;
}) {
  const lutRoot = detectDaVinciLutRoot();
  if (!lutRoot) {
    return {
      ok: false,
      connected: true,
      error: 'No se encontró la carpeta de LUTs de DaVinci Resolve en este equipo.',
    };
  }
  const text = String(options.cubeText || '');
  if (!text || text.length > 8 * 1024 * 1024 || !text.includes('LUT_3D_SIZE')) {
    return { ok: false, connected: true, error: 'Contenido de LUT .cube inválido o demasiado grande.' };
  }
  const safeBase =
    String(options.lutName || 'INTENZA_Match')
      .replace(/[^a-zA-Z0-9_\-]+/g, '_')
      .slice(0, 48) || 'INTENZA_Match';
  const subDir = path.join(lutRoot, 'INTENZA_Timeline');
  fs.mkdirSync(subDir, { recursive: true });
  const fileName = `${safeBase}.cube`;
  const absPath = path.resolve(subDir, fileName);
  if (!absPath.startsWith(path.resolve(subDir) + path.sep)) {
    return { ok: false, connected: true, error: 'Nombre de LUT bloqueado por seguridad.' };
  }
  fs.writeFileSync(absPath, text, 'utf8');
  const lutRelPath = `INTENZA_Timeline/${fileName}`;
  return runBridgeCli(
    'apply_lut_item',
    {
      itemId: options.itemId,
      lutRelPath,
      versionName: options.versionName,
      nodeLabel: options.nodeLabel || 'INTENZA_MATCH',
    },
    30000
  );
}

/**
 * Applies a full 13-node editable modular INTENZA grade to a single timeline clip
 * inside a brand-new local version (using the verified 13-node .drx template).
 */
export async function applyModularGradeToTimelineItem(options: {
  itemId: string;
  gradeName: string;
  versionName: string;
  nodes: DaVinciBridgeNodePayload[];
  filesToWrite: Array<{ fileName: string; text: string }>;
}) {
  const templateDrxPath = getTemplateDrxPath();
  if (!fs.existsSync(templateDrxPath)) {
    return {
      ok: false,
      connected: true,
      needsTemplate: true,
      error:
        'Se requiere la plantilla modular de 13 nodos (.drx). Captúrala una vez desde PowerGrade Studio → Resolve.',
    };
  }
  const lutRoot = detectDaVinciLutRoot();
  if (!lutRoot) {
    return {
      ok: false,
      connected: true,
      error: 'No se encontró la carpeta de LUTs de DaVinci Resolve en este equipo.',
    };
  }
  const safeFolder =
    String(options.gradeName || 'INTENZA_13N')
      .replace(/[^a-zA-Z0-9_\-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'INTENZA_13N';
  const targetDir = path.join(lutRoot, 'INTENZA_TIMELINE', safeFolder);
  fs.mkdirSync(targetDir, { recursive: true });
  const resolvedTargetDir = path.resolve(targetDir) + path.sep;

  for (const f of options.filesToWrite || []) {
    const safeFile = path.basename(String(f.fileName || '')).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_');
    if (!safeFile || !/\.cube$/i.test(safeFile)) continue;
    const text = String(f.text || '');
    if (!text || text.length > 8 * 1024 * 1024) continue;
    const destPath = path.resolve(targetDir, safeFile);
    if (!destPath.startsWith(resolvedTargetDir)) continue;
    fs.writeFileSync(destPath, text, 'utf8');
  }

  return runBridgeCli(
    'apply_modular_item',
    {
      itemId: options.itemId,
      templateDrxPath,
      versionName: options.versionName,
      nodes: options.nodes || [],
    },
    45000
  );
}
