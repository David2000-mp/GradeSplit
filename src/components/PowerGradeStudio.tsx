import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Aperture,
  Bookmark,
  BookmarkPlus,
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  Film,
  FlaskConical,
  FolderOpen,
  FolderPlus,
  GitBranch,
  History,
  ImagePlus,
  Layers,
  Maximize2,
  Minimize2,
  Pause,
  Pipette,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  Wrench,
  X,
} from 'lucide-react';
import {
  DaVinciBridgeApplyResult,
  DaVinciBridgeStatus,
  DaVinciSendMode,
  DaVinciSyncRecord,
  LoadedStill,
  LocalLutItem,
  LocalLutLibrary,
  NormalizedROI,
} from '../types';
import {
  buildSmallPreviewBaseCanvas,
  compileInputCstLut3D,
  detectCameraFromFilename,
  detectLogProfileHint,
  getColorSpaceSpec,
  INPUT_COLOR_SPACES,
  InputColorSpaceId,
  renderLutPreviewThumbDataUrl,
  solveWhiteBalanceFromRgb,
  WorkingColorSpaceId,
} from '../engine/colorSpaceEngine';
import { analyzeReferenceStill } from '../engine/referenceIntelligence';
import {
  analyzePowerGrade,
  comparePowerGrades,
  rankPowerGradesForReference,
} from '../engine/powerGradeIntelligence';
import {
  applyLut3DToStill,
  CompiledLut3D,
  LutMatchSettings,
  parseCubeLutText,
  serializeLut3DToCube,
} from '../engine/lutGenerator';
import { loadStillFromBytes } from '../engine/imageLoader';
import { computeColorSimilarity } from '../engine/colorSimilarity';
import {
  buildDaVinciLiveBridgeRequest,
  buildPowerGradeBlueprint,
  compileComposedPowerGradeLut,
  compileReferenceNodeLuts,
  computePowerGradeHash,
  DEFAULT_PRIMARY_ADJUST,
  PowerGradeBlueprint,
  PowerGradeConfig,
  PowerGradeNodeId,
  PowerGradePrimaryAdjust,
  PowerGradeSourceMode,
} from '../engine/powerGradeEngine';
import {
  DEFAULT_PHOTOCHEMICAL_LAB,
  isPhotochemicalLabActive,
  PhotochemicalLabState,
} from '../engine/photochemicalEngine';
import {
  DEFAULT_FILM_TEXTURE,
  FilmTextureSettings,
  isFilmTextureActive,
  SemanticMaskOverlayMode,
  WebGLLutStageRenderer,
} from '../engine/webglLutRenderer';
import {
  findTopMatchingLocalLuts,
  RecommendedLutResult,
} from '../engine/lutRecommender';
import {
  analyzeReferenceForensics,
  autoOptimizeMatchAbove80,
  estimateAchievableMatch,
} from '../engine/referenceForensics';
import {
  RankedReferenceMatch,
  rankReferencesForClip,
} from '../engine/referenceMatcher';
import { usePrintFilmLut } from './usePrintFilmLut';
import { NodeOrderPanel } from './NodeOrderPanel';
import { useSceneProfilesReady } from './useSceneProfilesReady';
import {
  ChromaticSeparationConfig,
  DEFAULT_CHROMATIC_SEPARATION,
} from '../engine/semanticColorEngine';
import {
  runScientificValidationSuite,
  ScientificValidationReport,
} from '../engine/scientificValidation';
import { validateLutForSlot } from '../engine/lutInspector';
import {
  runStageByStageDiagnostics,
  StageDiagnosticOutput,
} from '../engine/pipelineDiagnostics';
import {
  compareGradeSplitVsResolveFrames,
  ResolveValidationSuiteReport,
  runCameraLogAndCubePrecisionValidation,
  VisorVsResolveParityReport,
} from '../engine/resolveValidationEngine';
import {
  ColorWheelsMini,
  DEFAULT_HDR_ZONES,
  DEFAULT_THREE_WAY_WHEELS,
  HdrZoneWheelsState,
  isHdrZonesIdentity,
  isThreeWayWheelsIdentity,
} from './ColorWheelsMini';
import {
  DEFAULT_RGB_CURVES,
  DEFAULT_TONE_CURVE,
  isRgbCurvesIdentity,
  normalizeRgbCurves,
  RgbCurvesState,
  ToneCurveEditor,
  ToneCurvePoints,
} from './ToneCurveEditor';
import { VideoExportModal, VideoExportOptions } from './VideoExportModal';
import {
  DEFAULT_SIX_COLOR_HUES,
  HueVectorsMini,
  isSixColorIdentity,
  SixColorHueMap,
} from './HueVectorsMini';
import { OpticalEffectsTab } from './PhotochemicalLabPanel';
import { FilmStudioDeck } from './studio/FilmStudioDeck';
import { MatchForensicsPanel } from './MatchForensicsPanel';
import { ScopesDock } from './ScopesDock';
import { DaVinciBridgeBar } from './DaVinciBridgeBar';
import { PremiereExportModal } from './PremiereExportModal';
import { HistorySnapshotsPanel } from './HistorySnapshotsPanel';
import { PasteAttributesModal } from './PasteAttributesModal';
import { SelectiveCurvesPanel } from './SelectiveCurvesPanel';
import {
  cloneSelectiveCurves,
  DEFAULT_SELECTIVE_CURVES,
  isSelectiveCurvesIdentity,
  SelectiveCurvesState,
} from '../engine/selectiveCurvesEngine';
import { safeJsonParse } from '../engine/safeJson';
import {
  canRedo as canRedoHistory,
  canUndo as canUndoHistory,
  createHistoryStore,
  createSnapshot as createHistorySnapshot,
  deepCloneState,
  deleteSnapshot as deleteHistorySnapshot,
  ensureTimeline,
  getActiveTimeline,
  HistoryStore,
  jumpToHistoryIndex,
  listSnapshots,
  pushHistoryState,
  redoHistory,
  SnapshotItem,
  undoHistory,
} from '../engine/editHistoryEngine';
import {
  adaptGradePacketForTarget,
  FullGradeEditableState,
  GRADE_CLIPBOARD_EVENT,
  GradeAdjustmentPacket,
  GradeAttributeSelection,
  readGradeClipboardPacket,
  saveGradeClipboardPacket,
} from '../engine/gradeClipboard';

interface PowerGradeStudioProps {
  gallery: LoadedStill[];
  refLibrary?: LoadedStill[];
  initialClipStill: LoadedStill | null;
  initialRefStill: LoadedStill | null;
  roi: NormalizedROI | null;
  baseLutSettings: LutMatchSettings;
  onLutSettingsChange?: (patch: Partial<LutMatchSettings>) => void;
  davinciLutDir: string | null;
  isExporting: boolean;
  onLoadFileAsClip: () => void;
  onLoadFileAsRef: () => void;
  onLoadRefFolder?: () => void;
  /** App-wide "follow Resolve" toggle (top bar) */
  followResolve?: boolean;
  /** Reports each bridge status read so the top-bar indicator stays live without a second poller */
  onBridgeStatus?: (st: DaVinciBridgeStatus) => void;
  onDropFilesAsClip: (files: File[]) => void;
  onDropFilesAsRef: (files: File[]) => void;
  onExportPowerGrade: (params: {
    blueprint: PowerGradeBlueprint;
    config: PowerGradeConfig;
    directToDaVinci: boolean;
    albumName?: string;
  }) => void;
  onSaveMasterCubeOnly: (params: {
    name: string;
    cubeText: string;
    directToDaVinci: boolean;
  }) => void;
  requestedCategory?: { tab: PowerGradeToolCategory; nonce: number } | null;
  openPremiereNonce?: number;
  pendingVideoDrop?: { file: File; nonce: number } | null;
  pendingPremiereClip?: { filePath: string; playheadSec?: number; nonce: number } | null;
  onEditBridgeChange?: (bridge: StudioEditBridge | null) => void;
  onNotify?: (message: string, type?: 'success' | 'info' | 'error') => void;
}

export type PowerGradeToolCategory = 'match' | 'color' | 'curves' | 'film' | 'optics' | 'history';

export interface StudioEditBridge {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  copyGrade: () => void;
  pasteGrade: () => void;
  openSelectivePaste: () => void;
  saveQuickSnapshot: () => void;
  openHistoryTab: () => void;
  hasClipboard: boolean;
  historyCount: number;
  snapshotCount: number;
}

type StageCompareView = 'before-after' | 'ref-after' | 'after-only';
type LutCategoryFilter = 'favs' | 'film' | 'creative' | 'igualar' | 'conversion' | 'all';
type LookSlotKey = 'A' | 'B' | 'C';
type RightLabTab = PowerGradeToolCategory;

interface LookSnapshot {
  sourceMode: PowerGradeSourceMode;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  lookLutItem: LocalLutItem | null;
  lookLut: CompiledLut3D | null;
  lookLutIntensity: number;
  refMatchStrength: number;
  primary: PowerGradePrimaryAdjust;
  hdrZones: HdrZoneWheelsState;
  toneCurve: ToneCurvePoints;
  rgbCurves?: RgbCurvesState;
  sixColorHues: SixColorHueMap;
  selectiveCurves?: SelectiveCurvesState;
  photochemicalLab: PhotochemicalLabState;
  filmTexture: FilmTextureSettings;
  disabledNodes: Partial<Record<PowerGradeNodeId, boolean>>;
}

interface SavedPowerGradePreset {
  id: string;
  name: string;
  savedAt: string;
  sourceMode: PowerGradeSourceMode;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  lookLutFilePath?: string;
  lookLutIntensity: number;
  refMatchStrength: number;
  primary: PowerGradePrimaryAdjust;
  hdrZones?: HdrZoneWheelsState;
  toneCurve: ToneCurvePoints;
  rgbCurves?: RgbCurvesState;
  sixColorHues: SixColorHueMap;
  photochemicalLab?: PhotochemicalLabState;
  filmTexture: FilmTextureSettings;
  disabledNodes: Partial<Record<PowerGradeNodeId, boolean>>;
}

interface LoadedVideoState {
  name: string;
  filePath?: string;
  src: string;
  isBlobUrl: boolean;
  duration: number;
  currentTime: number;
  playing: boolean;
  useFfmpeg: boolean;
  codecLabel?: string;
  extracting?: boolean;
  proxyBuilding?: boolean;
  isProxyPlayback?: boolean;
  detectedCamera?: string;
  detectedInputSpace?: InputColorSpaceId;
  cameraLutHint?: string;
}

const FAV_LUTS_KEY = 'gradesplit_fav_luts_v1';
const SAVED_PGS_KEY = 'gradesplit_saved_pgs_v1';
const STUDIO_SNAPSHOTS_KEY = 'intenza_snapshots_v1';
const parsedLutCache = new Map<string, CompiledLut3D>();

function inferGradeEditMeta(
  prev: FullGradeEditableState | null,
  next: FullGradeEditableState
): { label: string; groupKey?: string } {
  if (!prev) return { label: 'Estado inicial' };
  if (prev.inputSpace !== next.inputSpace || prev.workingSpace !== next.workingSpace) {
    return { label: `Espacio: ${next.inputSpace} → ${next.workingSpace}`, groupKey: 'colorSpace' };
  }
  if (prev.primary.exposure !== next.primary.exposure) {
    return {
      label: `Exposición ${next.primary.exposure >= 0 ? '+' : ''}${next.primary.exposure.toFixed(2)} EV`,
      groupKey: 'primary.exposure',
    };
  }
  if (prev.primary.contrast !== next.primary.contrast) {
    return {
      label: `Contraste ${next.primary.contrast >= 0 ? '+' : ''}${Math.round(next.primary.contrast * 100)}%`,
      groupKey: 'primary.contrast',
    };
  }
  if ((prev.primary.highlights ?? 0) !== (next.primary.highlights ?? 0)) {
    const v = next.primary.highlights ?? 0;
    return {
      label: `Altas Luces ${v >= 0 ? '+' : ''}${Math.round(v * 100)}`,
      groupKey: 'primary.highlights',
    };
  }
  if ((prev.primary.shadows ?? 0) !== (next.primary.shadows ?? 0)) {
    const v = next.primary.shadows ?? 0;
    return {
      label: `Sombras ${v >= 0 ? '+' : ''}${Math.round(v * 100)}`,
      groupKey: 'primary.shadows',
    };
  }
  if (prev.primary.temp !== next.primary.temp || prev.primary.tint !== next.primary.tint) {
    return {
      label: `Balance WB (${Math.round(next.primary.temp * 100)} / ${Math.round(next.primary.tint * 100)})`,
      groupKey: 'primary.wb',
    };
  }
  if (prev.primary.saturation !== next.primary.saturation) {
    return {
      label: `Saturación ${next.primary.saturation >= 0 ? '+' : ''}${Math.round(next.primary.saturation * 100)}%`,
      groupKey: 'primary.sat',
    };
  }
  if (JSON.stringify(prev.primary.wheels) !== JSON.stringify(next.primary.wheels)) {
    return { label: 'Ruedas 4-Way (Lift/Gamma/Gain/Offset)', groupKey: 'primary.wheels' };
  }
  if (JSON.stringify(prev.hdrZones) !== JSON.stringify(next.hdrZones)) {
    return { label: 'Ruedas HDR zonales', groupKey: 'hdrZones' };
  }
  if (
    JSON.stringify(prev.rgbCurves ?? null) !== JSON.stringify(next.rgbCurves ?? null) ||
    JSON.stringify(prev.toneCurve) !== JSON.stringify(next.toneCurve)
  ) {
    return { label: 'Curvas RGB (Y/R/G/B)', groupKey: 'toneCurve' };
  }
  if (JSON.stringify(prev.sixColorHues) !== JSON.stringify(next.sixColorHues)) {
    return { label: '6 Colores HSL', groupKey: 'sixColorHues' };
  }
  if (JSON.stringify(prev.photochemicalLab) !== JSON.stringify(next.photochemicalLab)) {
    return { label: 'Film Engine (H&D / CMY / Print)', groupKey: 'photochemicalLab' };
  }
  if (JSON.stringify(prev.filmTexture) !== JSON.stringify(next.filmTexture)) {
    return { label: 'Óptica y Grano GPU', groupKey: 'filmTexture' };
  }
  if (prev.refMatchStrength !== next.refMatchStrength || prev.lookLutIntensity !== next.lookLutIntensity) {
    return { label: 'Intensidad Match / LUT', groupKey: 'matchIntensity' };
  }
  if (JSON.stringify(prev.disabledNodes) !== JSON.stringify(next.disabledNodes)) {
    return { label: 'Activar / desactivar nodo', groupKey: 'disabledNodes' };
  }
  return { label: 'Ajuste de color', groupKey: 'grade' };
}

function fmtTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${d}`;
}

export const PowerGradeStudio: React.FC<PowerGradeStudioProps> = ({
  gallery,
  refLibrary,
  initialClipStill,
  initialRefStill,
  roi,
  baseLutSettings,
  onLutSettingsChange,
  davinciLutDir,
  isExporting,
  onLoadFileAsClip,
  onLoadFileAsRef,
  onLoadRefFolder,
  followResolve = true,
  onBridgeStatus,
  onDropFilesAsClip,
  onDropFilesAsRef,
  onExportPowerGrade,
  onSaveMasterCubeOnly,
  requestedCategory,
  openPremiereNonce,
  pendingVideoDrop,
  pendingPremiereClip,
  onEditBridgeChange,
  onNotify,
}) => {
  const [clipId, setClipId] = useState<string>(initialClipStill?.id ?? gallery[0]?.id ?? '');
  const [refId, setRefId] = useState<string>(initialRefStill?.id ?? '');
  const [rightTab, setRightTab] = useState<RightLabTab>(requestedCategory?.tab ?? 'match');

  useEffect(() => {
    if (requestedCategory?.tab) {
      setRightTab(requestedCategory.tab);
    }
  }, [requestedCategory]);
  const [refSortMode, setRefSortMode] = useState<'affinity' | 'name'>('affinity');
  const [achievableById, setAchievableById] = useState<Record<string, number>>({});
  const [showTools, setShowTools] = useState(false);
  const [showNodeOrder, setShowNodeOrder] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [panelWidths, setPanelWidths] = useState<{ left: number; right: number }>(() => {
    try {
      const raw = localStorage.getItem('intenza_pg_panel_widths_v1');
      if (raw) {
        const p = JSON.parse(raw) as { left?: number; right?: number };
        return {
          left: Math.max(210, Math.min(420, Number(p.left) || 268)),
          right: Math.max(230, Math.min(420, Number(p.right) || 262)),
        };
      }
    } catch {
      // ignore
    }
    return { left: 268, right: 262 };
  });
  const [resizingCol, setResizingCol] = useState<'left' | 'right' | null>(null);
  const pgShellRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
        return;
      }
      e.preventDefault();
      setFocusMode((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!resizingCol) return;
    const onMove = (e: PointerEvent) => {
      const box = pgShellRef.current?.getBoundingClientRect();
      if (!box) return;
      if (resizingCol === 'left') {
        const nextLeft = Math.max(210, Math.min(420, Math.round(e.clientX - box.left)));
        setPanelWidths((prev) => ({ ...prev, left: nextLeft }));
      } else {
        const nextRight = Math.max(230, Math.min(420, Math.round(box.right - e.clientX)));
        setPanelWidths((prev) => ({ ...prev, right: nextRight }));
      }
    };
    const onUp = () => {
      setResizingCol(null);
      setPanelWidths((cur) => {
        try {
          localStorage.setItem('intenza_pg_panel_widths_v1', JSON.stringify(cur));
        } catch {
          // ignore
        }
        return cur;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [resizingCol]);

  // Direct Video Clip Scrubber State (HTML5 + Pro FFmpeg)
  const [videoState, setVideoState] = useState<LoadedVideoState | null>(null);
  const [videoFrameStill, setVideoFrameStill] = useState<LoadedStill | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const videoFrameCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoFrameCounterRef = useRef(0);
  const ffmpegReqSeqRef = useRef(0);
  const videoBlobUrlRef = useRef<string | null>(null);
  const ffmpegSeekTimerRef = useRef<number | null>(null);
  const presetImportRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    videoBlobUrlRef.current = videoState?.isBlobUrl ? videoState.src : null;
  }, [videoState]);

  useEffect(() => {
    if (initialClipStill && !clipId) setClipId(initialClipStill.id);
  }, [initialClipStill, clipId]);

  useEffect(() => {
    if (initialRefStill && !refId) setRefId(initialRefStill.id);
  }, [initialRefStill, refId]);

  const prevInitClipRef = useRef<string | undefined>(initialClipStill?.id);
  useEffect(() => {
    if (initialClipStill && initialClipStill.id !== prevInitClipRef.current) {
      prevInitClipRef.current = initialClipStill.id;
      setClipId(initialClipStill.id);
      setVideoFrameStill(null);
      setVideoState((prev) => {
        if (prev?.isBlobUrl) URL.revokeObjectURL(prev.src);
        return null;
      });
    }
  }, [initialClipStill]);

  const prevInitRefRef = useRef<string | undefined>(initialRefStill?.id);
  useEffect(() => {
    if (initialRefStill && initialRefStill.id !== prevInitRefRef.current) {
      prevInitRefRef.current = initialRefStill.id;
      setRefId(initialRefStill.id);
    }
  }, [initialRefStill]);

  const clipStill = useMemo(() => {
    if (videoFrameStill) return videoFrameStill;
    if (initialClipStill && initialClipStill.id === clipId) return initialClipStill;
    return gallery.find((g) => g.id === clipId) ?? initialClipStill ?? gallery[0] ?? null;
  }, [videoFrameStill, gallery, clipId, initialClipStill]);

  const refStill = useMemo(() => {
    if (!refId) return null;
    if (initialRefStill && initialRefStill.id === refId) return initialRefStill;
    return (
      refLibrary?.find((g) => g.id === refId) ??
      gallery.find((g) => g.id === refId) ??
      initialRefStill ??
      null
    );
  }, [gallery, refLibrary, refId, initialRefStill]);

  // PowerGrade & Photochemical Lab State
  const [pgName, setPgName] = useState('PG_Look_Cine');
  const [pgAlbumName, setPgAlbumName] = useState('AUTOMATCH');
  const [showSavePgModal, setShowSavePgModal] = useState(false);
  const [saveDirectToDaVinci, setSaveDirectToDaVinci] = useState(true);
  const [showPremiereModal, setShowPremiereModal] = useState(false);
  useEffect(() => {
    if (openPremiereNonce && openPremiereNonce > 0) {
      setShowPremiereModal(true);
    }
  }, [openPremiereNonce]);
  const [nameTouched, setNameTouched] = useState(false);
  const [sourceMode, setSourceMode] = useState<PowerGradeSourceMode>(
    initialRefStill ? 'reference' : 'lut-pack'
  );
  const [direction] = useState<'match-final-to-ref' | 'clone-ref-to-final'>('match-final-to-ref');
  const [inputSpace, setInputSpace] = useState<InputColorSpaceId>('rec709');
  const [workingSpace, setWorkingSpace] = useState<WorkingColorSpaceId>('dwg');
  const [exportCubeSize, setExportCubeSize] = useState<33 | 65>(33);
  const [refDragOver, setRefDragOver] = useState(false);
  const [stageDragOver, setStageDragOver] = useState(false);
  const [customCstLutItem, setCustomCstLutItem] = useState<LocalLutItem | null>(null);
  const [customCstLut, setCustomCstLut] = useState<CompiledLut3D | null>(null);
  const [lookLutItem, setLookLutItem] = useState<LocalLutItem | null>(null);
  const [lookLut, setLookLut] = useState<CompiledLut3D | null>(null);
  const [lookLutIntensity, setLookLutIntensity] = useState<number>(0.55);
  const [refMatchStrength, setRefMatchStrength] = useState<number>(0.85);
  const [primary, setPrimary] = useState<PowerGradePrimaryAdjust>(DEFAULT_PRIMARY_ADJUST);
  const [hdrZones, setHdrZones] = useState<HdrZoneWheelsState>(DEFAULT_HDR_ZONES);
  const [rgbCurves, setRgbCurves] = useState<RgbCurvesState>(DEFAULT_RGB_CURVES);
  const toneCurve = rgbCurves.y;
  const setToneCurve = useCallback((pts: ToneCurvePoints) => {
    setRgbCurves((prev) => ({ ...prev, y: pts }));
  }, []);
  const [sixColorHues, setSixColorHues] = useState<SixColorHueMap>(DEFAULT_SIX_COLOR_HUES);
  const [selectiveCurves, setSelectiveCurves] = useState<SelectiveCurvesState>(() =>
    cloneSelectiveCurves(DEFAULT_SELECTIVE_CURVES)
  );
  const [videoMuted, setVideoMuted] = useState<boolean>(true);
  const [trimInSec, setTrimInSec] = useState<number | null>(null);
  const [trimOutSec, setTrimOutSec] = useState<number | null>(null);
  const [videoBin, setVideoBin] = useState<Array<{ filePath: string; name: string; duration?: number }>>([]);

  const registerVideoInBin = useCallback((filePath?: string, name?: string, duration?: number) => {
    if (!filePath || !name) return;
    setVideoBin((prev) => {
      const existing = prev.find((it) => it.filePath.toLowerCase() === filePath.toLowerCase());
      if (existing) {
        return prev.map((it) =>
          it.filePath.toLowerCase() === filePath.toLowerCase()
            ? { ...it, duration: duration ?? it.duration }
            : it
        );
      }
      return [{ filePath, name, duration }, ...prev].slice(0, 20);
    });
  }, []);

  // Stage 3: FFmpeg Direct Video Export State
  const [showVideoExportModal, setShowVideoExportModal] = useState(false);
  const [videoExporting, setVideoExporting] = useState(false);
  const [videoExportPct, setVideoExportPct] = useState(0);
  const [videoExportSpeed, setVideoExportSpeed] = useState('');
  const [photochemicalLab, setPhotochemicalLab] = useState<PhotochemicalLabState>(
    DEFAULT_PHOTOCHEMICAL_LAB
  );
  const [filmTexture, setFilmTexture] = useState<FilmTextureSettings>(DEFAULT_FILM_TEXTURE);
  const [disabledNodes, setDisabledNodes] = useState<Partial<Record<PowerGradeNodeId, boolean>>>({});
  const [selectedNodeId, setSelectedNodeId] = useState<PowerGradeNodeId>('balance');

  // Stage 2: Per-Media Undo/Redo History, Snapshots & Smart Clipboard
  const [historyStore, setHistoryStore] = useState<HistoryStore<FullGradeEditableState>>(() => {
    const base = createHistoryStore<FullGradeEditableState>({ maxEntries: 80, maxMedia: 24 });
    try {
      const raw = localStorage.getItem(STUDIO_SNAPSHOTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, SnapshotItem<FullGradeEditableState>[]>;
        if (parsed && typeof parsed === 'object') {
          return { ...base, snapshots: parsed };
        }
      }
    } catch {
      // ignore malformed localStorage
    }
    return base;
  });
  const [clipboardPacket, setClipboardPacket] = useState<GradeAdjustmentPacket | null>(() =>
    readGradeClipboardPacket()
  );
  const [showSelectivePasteModal, setShowSelectivePasteModal] = useState(false);
  const [comparingSnapshotId, setComparingSnapshotId] = useState<string | null>(null);
  const preCompareStateRef = useRef<FullGradeEditableState | null>(null);
  const isApplyingHistoryRef = useRef(false);
  const nextHistoryLabelRef = useRef<{ label: string; groupKey?: string } | null>(null);
  const prevRecordedStateRef = useRef<FullGradeEditableState | null>(null);
  const prevMediaKeyRef = useRef<string>('');

  const activeMediaKey = useMemo(() => {
    if (videoState) return `video:${videoState.filePath || videoState.name}`;
    if (clipStill) return `photo:${clipStill.filePath || clipStill.id}`;
    return 'studio:default';
  }, [videoState, clipStill]);

  const activeMediaType: 'photo' | 'video' = videoState ? 'video' : 'photo';
  const activeMediaLabel = videoState?.name ?? clipStill?.name ?? 'Sesión actual';

  const currentGradeState: FullGradeEditableState = useMemo(
    () => ({
      sourceMode,
      inputSpace,
      workingSpace,
      lookLutIntensity,
      refMatchStrength,
      primary,
      hdrZones,
      toneCurve,
      rgbCurves,
      sixColorHues,
      selectiveCurves,
      photochemicalLab,
      filmTexture,
      disabledNodes,
    }),
    [
      sourceMode,
      inputSpace,
      workingSpace,
      lookLutIntensity,
      refMatchStrength,
      primary,
      hdrZones,
      toneCurve,
      rgbCurves,
      sixColorHues,
      selectiveCurves,
      photochemicalLab,
      filmTexture,
      disabledNodes,
    ]
  );

  const applyFullGradeState = useCallback((st: FullGradeEditableState, silentFromHistory = true) => {
    if (silentFromHistory) {
      isApplyingHistoryRef.current = true;
    }
    setSourceMode(st.sourceMode);
    setInputSpace(st.inputSpace);
    setWorkingSpace(st.workingSpace);
    setLookLutIntensity(st.lookLutIntensity);
    setRefMatchStrength(st.refMatchStrength);
    setPrimary(deepCloneState({ ...DEFAULT_PRIMARY_ADJUST, ...st.primary }));
    setHdrZones(deepCloneState(st.hdrZones));
    setRgbCurves(deepCloneState(normalizeRgbCurves(st.toneCurve, st.rgbCurves)));
    setSixColorHues(deepCloneState(st.sixColorHues));
    setSelectiveCurves(cloneSelectiveCurves(st.selectiveCurves ?? DEFAULT_SELECTIVE_CURVES));
    setPhotochemicalLab(deepCloneState(st.photochemicalLab));
    setFilmTexture(deepCloneState(st.filmTexture));
    setDisabledNodes(deepCloneState(st.disabledNodes));
  }, []);

  // Sync shared clipboard updates across Visor / Lote / PowerGrade
  useEffect(() => {
    const onClipChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<GradeAdjustmentPacket>).detail;
      setClipboardPacket(detail ?? readGradeClipboardPacket());
    };
    window.addEventListener(GRADE_CLIPBOARD_EVENT, onClipChanged);
    return () => window.removeEventListener(GRADE_CLIPBOARD_EVENT, onClipChanged);
  }, []);

  // Persist snapshots whenever they change
  useEffect(() => {
    try {
      localStorage.setItem(STUDIO_SNAPSHOTS_KEY, JSON.stringify(historyStore.snapshots));
    } catch {
      // ignore quota errors
    }
  }, [historyStore.snapshots]);

  // Initialize timeline when switching photo/video & record every edit cleanly
  useEffect(() => {
    if (prevMediaKeyRef.current !== activeMediaKey) {
      prevMediaKeyRef.current = activeMediaKey;
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      prevRecordedStateRef.current = deepCloneState(currentGradeState);
      setHistoryStore((prev) =>
        ensureTimeline(prev, activeMediaKey, currentGradeState, `Inicio · ${activeMediaLabel}`)
      );
      return;
    }
    if (isApplyingHistoryRef.current) {
      isApplyingHistoryRef.current = false;
      prevRecordedStateRef.current = deepCloneState(currentGradeState);
      return;
    }
    if (comparingSnapshotId) {
      // User made an explicit edit while comparing -> exit compare mode and record the edit
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
    }
    const meta =
      nextHistoryLabelRef.current ?? inferGradeEditMeta(prevRecordedStateRef.current, currentGradeState);
    nextHistoryLabelRef.current = null;
    const baseline = prevRecordedStateRef.current ?? currentGradeState;
    prevRecordedStateRef.current = deepCloneState(currentGradeState);
    setHistoryStore((prev) =>
      pushHistoryState(prev, activeMediaKey, currentGradeState, meta.label, {
        groupKey: meta.groupKey,
        coalesceMs: 550,
        baselineState: baseline,
      })
    );
  }, [activeMediaKey, activeMediaLabel, currentGradeState, comparingSnapshotId]);

  const activeTimeline = useMemo(
    () => getActiveTimeline(historyStore, activeMediaKey),
    [historyStore, activeMediaKey]
  );
  const activeSnapshots = useMemo(
    () => listSnapshots(historyStore, activeMediaKey),
    [historyStore, activeMediaKey]
  );
  const studioCanUndo = useMemo(
    () => canUndoHistory(historyStore, activeMediaKey),
    [historyStore, activeMediaKey]
  );
  const studioCanRedo = useMemo(
    () => canRedoHistory(historyStore, activeMediaKey),
    [historyStore, activeMediaKey]
  );

  const handleStudioUndo = useCallback(() => {
    setComparingSnapshotId(null);
    preCompareStateRef.current = null;
    setHistoryStore((prev) => {
      const res = undoHistory(prev, activeMediaKey);
      if (res.entry) {
        applyFullGradeState(res.entry.state, true);
        onNotify?.(`Deshacer: ${res.entry.label}`, 'info');
      }
      return res.store;
    });
  }, [activeMediaKey, applyFullGradeState, onNotify]);

  const handleStudioRedo = useCallback(() => {
    setComparingSnapshotId(null);
    preCompareStateRef.current = null;
    setHistoryStore((prev) => {
      const res = redoHistory(prev, activeMediaKey);
      if (res.entry) {
        applyFullGradeState(res.entry.state, true);
        onNotify?.(`Rehacer: ${res.entry.label}`, 'info');
      }
      return res.store;
    });
  }, [activeMediaKey, applyFullGradeState, onNotify]);

  const handleJumpHistory = useCallback(
    (index: number) => {
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      setHistoryStore((prev) => {
        const res = jumpToHistoryIndex(prev, activeMediaKey, index);
        if (res.entry) {
          applyFullGradeState(res.entry.state, true);
          onNotify?.(`Estado restaurado: ${res.entry.label}`, 'info');
        }
        return res.store;
      });
    },
    [activeMediaKey, applyFullGradeState, onNotify]
  );

  const handleSaveSnapshot = useCallback(
    (name: string) => {
      const stateToSave =
        comparingSnapshotId && preCompareStateRef.current
          ? preCompareStateRef.current
          : currentGradeState;
      setHistoryStore((prev) => {
        const { store, snapshot } = createHistorySnapshot(prev, activeMediaKey, name, stateToSave);
        onNotify?.(`Instantánea guardada: ${snapshot.name}`, 'success');
        return store;
      });
    },
    [activeMediaKey, comparingSnapshotId, currentGradeState, onNotify]
  );

  const handleToggleCompareSnapshot = useCallback(
    (snap: SnapshotItem<FullGradeEditableState>) => {
      if (comparingSnapshotId === snap.id) {
        setComparingSnapshotId(null);
        if (preCompareStateRef.current) {
          applyFullGradeState(preCompareStateRef.current, true);
          preCompareStateRef.current = null;
        }
        return;
      }
      if (!comparingSnapshotId) {
        preCompareStateRef.current = deepCloneState(currentGradeState);
      }
      setComparingSnapshotId(snap.id);
      applyFullGradeState(snap.state, true);
    },
    [applyFullGradeState, comparingSnapshotId, currentGradeState]
  );

  const handleRestoreSnapshot = useCallback(
    (snap: SnapshotItem<FullGradeEditableState>) => {
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      nextHistoryLabelRef.current = { label: `Instantánea: ${snap.name}` };
      applyFullGradeState(snap.state, false);
      onNotify?.(`Instantánea restaurada: ${snap.name}`, 'success');
    },
    [applyFullGradeState, onNotify]
  );

  const handleDeleteSnapshot = useCallback(
    (snapshotId: string) => {
      if (comparingSnapshotId === snapshotId) {
        setComparingSnapshotId(null);
        if (preCompareStateRef.current) {
          applyFullGradeState(preCompareStateRef.current, true);
          preCompareStateRef.current = null;
        }
      }
      setHistoryStore((prev) => deleteHistorySnapshot(prev, activeMediaKey, snapshotId));
    },
    [activeMediaKey, applyFullGradeState, comparingSnapshotId]
  );

  const handleCopyGradeAdjustments = useCallback(() => {
    const packet: GradeAdjustmentPacket = {
      schema: 'intenza-grade-clipboard-v1',
      copiedAt: Date.now(),
      sourceLabel: activeMediaLabel,
      sourceMediaType: activeMediaType,
      sourceInputSpace: inputSpace,
      workingSpace,
      grade: deepCloneState(currentGradeState),
      lutSettings: deepCloneState(baseLutSettings),
    };
    saveGradeClipboardPacket(packet);
    setClipboardPacket(packet);
    onNotify?.(`Ajustes copiados (${activeMediaType === 'video' ? 'Video' : 'Foto'} · ${inputSpace})`, 'success');
  }, [activeMediaLabel, activeMediaType, baseLutSettings, currentGradeState, inputSpace, onNotify, workingSpace]);

  const applyPastedSelection = useCallback(
    (selection?: Partial<GradeAttributeSelection>) => {
      const pkt = clipboardPacket ?? readGradeClipboardPacket();
      if (!pkt) {
        onNotify?.('No hay ajustes copiados en el portapapeles (usa Ctrl+C primero).', 'info');
        return;
      }
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      const adapted = adaptGradePacketForTarget(
        pkt,
        currentGradeState,
        { mediaType: activeMediaType, inputSpace, workingSpace },
        selection
      );
      nextHistoryLabelRef.current = { label: `Pegar ajustes (${pkt.sourceLabel})` };
      applyFullGradeState(adapted.nextGrade, false);
      if (adapted.nextLutSettings && onLutSettingsChange) {
        onLutSettingsChange(adapted.nextLutSettings);
      }
      const note =
        adapted.adaptations.length > 0
          ? `Ajustes pegados · ${adapted.adaptations[0]}`
          : `Ajustes pegados desde "${pkt.sourceLabel}" (${adapted.appliedGroups.length} grupos).`;
      onNotify?.(note, 'success');
    },
    [
      activeMediaType,
      applyFullGradeState,
      clipboardPacket,
      currentGradeState,
      inputSpace,
      onLutSettingsChange,
      onNotify,
      workingSpace,
    ]
  );

  const handleOpenSelectivePaste = useCallback(() => {
    const pkt = clipboardPacket ?? readGradeClipboardPacket();
    if (!pkt) {
      onNotify?.('No hay ajustes copiados en el portapapeles (usa Ctrl+C primero).', 'info');
      return;
    }
    setClipboardPacket(pkt);
    setShowSelectivePasteModal(true);
  }, [clipboardPacket, onNotify]);

  // Publish live edit bridge to App.tsx so AppMenuBar & global Ctrl+Z/Y/C/V work seamlessly
  useEffect(() => {
    if (!onEditBridgeChange) return;
    onEditBridgeChange({
      undo: handleStudioUndo,
      redo: handleStudioRedo,
      canUndo: studioCanUndo,
      canRedo: studioCanRedo,
      copyGrade: handleCopyGradeAdjustments,
      pasteGrade: () => applyPastedSelection(),
      openSelectivePaste: handleOpenSelectivePaste,
      saveQuickSnapshot: () => handleSaveSnapshot(`Instantánea ${activeSnapshots.length + 1}`),
      openHistoryTab: () => setRightTab('history'),
      hasClipboard: Boolean(clipboardPacket),
      historyCount: activeTimeline?.entries.length ?? 0,
      snapshotCount: activeSnapshots.length,
    });
    return () => onEditBridgeChange(null);
  }, [
    activeSnapshots.length,
    activeTimeline?.entries.length,
    applyPastedSelection,
    clipboardPacket,
    handleCopyGradeAdjustments,
    handleOpenSelectivePaste,
    handleSaveSnapshot,
    handleStudioRedo,
    handleStudioUndo,
    onEditBridgeChange,
    studioCanRedo,
    studioCanUndo,
  ]);

  // WB Eyedropper, Auto-Log, Optimizer, Scientific Validation Modal
  const [wbPickMode, setWbPickMode] = useState(false);
  const [dismissedLogHintForId, setDismissedLogHintForId] = useState<string>('');
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [optimizeStatus, setOptimizeStatus] = useState<string | null>(null);
  const [validationReport, setValidationReport] = useState<ScientificValidationReport | null>(null);
  const [stageDiagResults, setStageDiagResults] = useState<
    Array<StageDiagnosticOutput & { previewUrl: string }> | null
  >(null);
  const [lutCompatNotice, setLutCompatNotice] = useState<{ kind: 'error' | 'warn'; text: string } | null>(null);
  const [showResolveValModal, setShowResolveValModal] = useState(false);
  const [resolveValTab, setResolveValTab] = useState<'state' | 'parity' | 'cameras'>('state');
  const [resolveSuiteReport, setResolveSuiteReport] = useState<ResolveValidationSuiteReport | null>(null);
  const [resolveParityLoading, setResolveParityLoading] = useState(false);
  const [resolveParityError, setResolveParityError] = useState<string | null>(null);
  const [resolveParityResult, setResolveParityResult] = useState<{
    report: VisorVsResolveParityReport;
    gsPreviewUrl: string;
    resolvePreviewUrl: string;
    timecode?: string | null;
    version?: string | null;
  } | null>(null);

  // Clean Accordions inside Color tab
  const [openCurve, setOpenCurve] = useState(false);
  const [openHues, setOpenHues] = useState(false);

  // Look A / B / C Snapshots & Live Scopes
  const [lookSlots, setLookSlots] = useState<Partial<Record<LookSlotKey, LookSnapshot>>>({});

  // GradeSplit Live Bridge state (DaVinci Resolve 21.x bidirectional sync — auto-detect clip, explicit send!)
  const [bridgeStatus, setBridgeStatus] = useState<DaVinciBridgeStatus | null>(null);
  const [bridgeChecking, setBridgeChecking] = useState(false);
  const [bridgeSending, setBridgeSending] = useState(false);
  const [bridgeLastResult, setBridgeLastResult] = useState<DaVinciBridgeApplyResult | null>(null);
  const [bridgeLastSyncedHash, setBridgeLastSyncedHash] = useState<string | null>(null);
  const [bridgeHistory, setBridgeHistory] = useState<DaVinciSyncRecord[]>([]);
  const autoFollowClip = followResolve;
  const bridgePollBusyRef = useRef(false);
  const lastFollowedClipKeyRef = useRef<string>('');
  // A clip the user opened by hand stays until they pull from Resolve, close it, or turn "Seguir" back on
  const manualClipRef = useRef(false);
  useEffect(() => {
    if (followResolve) manualClipRef.current = false;
  }, [followResolve]);
  const pendingSeekSecRef = useRef<number | null>(null);
  const [activeLookSlot, setActiveLookSlot] = useState<LookSlotKey | null>(null);
  const [showScopes, setShowScopes] = useState(false);

  // Favorites & Saved PowerGrades Library
  const [favLutIds, setFavLutIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(FAV_LUTS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [savedPgs, setSavedPgs] = useState<SavedPowerGradePreset[]>(() => {
    try {
      const raw = localStorage.getItem(SAVED_PGS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [showSavedPgs, setShowSavedPgs] = useState(false);
  const [comparePgAId, setComparePgAId] = useState<string>('');
  const [comparePgBId, setComparePgBId] = useState<string>('');
  const [showPgCompare, setShowPgCompare] = useState(false);

  const pgPairComparison = useMemo(() => {
    if (!showPgCompare || savedPgs.length < 2) return null;
    const a = savedPgs.find((p) => p.id === comparePgAId) ?? savedPgs[0];
    const b = savedPgs.find((p) => p.id === comparePgBId && p.id !== a.id) ?? savedPgs.find((p) => p.id !== a.id);
    if (!a || !b) return null;
    return comparePowerGrades(a, b);
  }, [showPgCompare, savedPgs, comparePgAId, comparePgBId]);

  // Commercial Pillar F: PowerGrade Intelligence — fingerprint & rank saved presets against active Reference
  const pgIntelligence = useMemo(() => {
    if (savedPgs.length === 0) return { ordered: savedPgs, byId: new Map<string, { score: number | null; traits: string[]; diff: string }>() };
    const byId = new Map<string, { score: number | null; traits: string[]; diff: string }>();
    if (refStill) {
      try {
        const refProf = analyzeReferenceStill(refStill);
        const ranked = rankPowerGradesForReference(refProf, savedPgs);
        const presetById = new Map(savedPgs.map((p) => [p.id, p]));
        const ordered: SavedPowerGradePreset[] = [];
        for (const r of ranked) {
          const pr = presetById.get(r.presetId);
          if (pr) ordered.push(pr);
          byId.set(r.presetId, {
            score: r.compatibilityScore,
            traits: r.fingerprint.traits,
            diff: r.chromaticDiffSummary,
          });
        }
        return { ordered, byId };
      } catch {
        // fallback below
      }
    }
    for (const p of savedPgs) {
      const fp = analyzePowerGrade(p);
      byId.set(p.id, { score: null, traits: fp.traits, diff: fp.traits.join(' · ') });
    }
    return { ordered: savedPgs, byId };
  }, [savedPgs, refStill]);

  // Interactive Stage Wipe & WebGL2 GPU Renderer
  const [compareView, setCompareView] = useState<StageCompareView>('before-after');
  const [splitPos, setSplitPos] = useState<number>(0.5);
  const [isBypassHeld, setIsBypassHeld] = useState(false);
  const [maskOverlay, setMaskOverlay] = useState<SemanticMaskOverlayMode>('off');
  const [gpuActive, setGpuActive] = useState(false);
  const [glEpoch, setGlEpoch] = useState(0); // bumps after a WebGL2 context restore to force a re-render
  const stageRef = useRef<HTMLDivElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const glRendererRef = useRef<WebGLLutStageRenderer | null>(null);
  const draggingRef = useRef(false);

  // Local PC LUT Library & Smart Top-5 Recommender
  const [library, setLibrary] = useState<LocalLutLibrary | null>(null);
  const [isScanningLuts, setIsScanningLuts] = useState(false);
  const [extraLutDirs, setExtraLutDirs] = useState<string[]>([]);
  const [catFilter, setCatFilter] = useState<LutCategoryFilter>('film');
  const [selectedPack, setSelectedPack] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(16);
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const [topMatches, setTopMatches] = useState<RecommendedLutResult[]>([]);
  const [recProgress, setRecProgress] = useState<{ done: number; total: number } | null>(null);
  const recCancelRef = useRef(false);

  // AUTO-DETECT CAMERA FROM VIDEO METADATA OR STILL FILENAME!
  const detectedCamera = useMemo(() => {
    if (videoState?.detectedCamera && videoState.detectedInputSpace) {
      return {
        detectedCamera: videoState.detectedCamera,
        detectedInputSpace: videoState.detectedInputSpace,
        cameraLutHint: videoState.cameraLutHint ?? '',
      };
    }
    if (clipStill) {
      return detectCameraFromFilename(clipStill.filePath || clipStill.name);
    }
    return null;
  }, [videoState, clipStill]);

  // Auto-apply detected camera space when a brand new video/still with camera signature loads
  const lastAutoCamClipRef = useRef<string>('');
  useEffect(() => {
    const key = videoState?.filePath || videoState?.name || clipStill?.id || '';
    if (!key || key === lastAutoCamClipRef.current) return;
    if (detectedCamera) {
      lastAutoCamClipRef.current = key;
      setInputSpace(detectedCamera.detectedInputSpace);
      setDisabledNodes((p) => ({ ...p, cst: false }));
    }
  }, [videoState, clipStill, detectedCamera]);

  // Auto-Log histogram detector (fallback when filename doesn't specify camera)
  const logHint = useMemo(() => {
    // a camera detected from metadata (Sony XML, DJI name...) is authoritative: no histogram guess on top
    if (!clipStill || inputSpace !== 'rec709' || dismissedLogHintForId === clipStill.id || detectedCamera) {
      return null;
    }
    const res = detectLogProfileHint(clipStill);
    return res.isLikelyLog ? res : null;
  }, [clipStill, inputSpace, dismissedLogHintForId, detectedCamera]);

  // Matching conversion LUTs on user's PC for the detected camera
  const cameraSuggestedLuts = useMemo(() => {
    if (!library || !detectedCamera?.cameraLutHint) return [];
    const kw = detectedCamera.cameraLutHint.toLowerCase();
    return library.items.filter(
      (it) =>
        (it.category === 'conversion' || it.category === 'camera' || it.spaceTag === 'Log → Rec.709') &&
        (it.name.toLowerCase().includes(kw) || it.pack.toLowerCase().includes(kw))
    );
  }, [library, detectedCamera]);

  // Pro FFmpeg Frame Extractor (sequence-guarded against out-of-order async scrub responses)
  const extractFfmpegFrame = useCallback(
    async (filePath: string, name: string, timeSec: number) => {
      if (!window.electronAPI?.extractVideoFrameFfmpeg) return;
      const reqId = ++ffmpegReqSeqRef.current;
      setVideoState((prev) => (prev ? { ...prev, extracting: true, currentTime: timeSec } : prev));
      try {
        const res = await window.electronAPI.extractVideoFrameFfmpeg({
          filePath,
          timeSec,
          maxWidth: 1600,
        });
        if (reqId !== ffmpegReqSeqRef.current) return;
        if (res.ok && res.bytes) {
          const loaded = await loadStillFromBytes({
            bytes: res.bytes,
            name: `${name} @ ${fmtTimecode(timeSec)}.png`,
            filePath,
          });
          if (reqId !== ffmpegReqSeqRef.current) return;
          videoFrameCounterRef.current += 1;
          setVideoFrameStill({
            ...loaded,
            id: `ffmpeg-frame-${videoFrameCounterRef.current}`,
            format: 'PRO VIDEO',
          });
          setFilmTexture((ft) => ({ ...ft, frameIndex: Math.max(1, Math.round(timeSec * 24)) }));
        } else if (res.error) {
          onNotify?.(res.error, 'error');
        }
      } finally {
        if (reqId === ffmpegReqSeqRef.current) {
          setVideoState((prev) => (prev ? { ...prev, extracting: false } : prev));
        }
      }
    },
    [onNotify]
  );

  const captureCurrentVideoFrame = useCallback(() => {
    const vid = videoElRef.current;
    if (!vid || vid.videoWidth < 16 || vid.videoHeight < 16) return;
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(vid.videoWidth, vid.videoHeight));
    const w = Math.max(16, Math.round(vid.videoWidth * scale));
    const h = Math.max(16, Math.round(vid.videoHeight * scale));

    let c = videoFrameCanvasRef.current;
    if (!c) {
      c = document.createElement('canvas');
      videoFrameCanvasRef.current = c;
    }
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    try {
      ctx.drawImage(vid, 0, 0, w, h);
    } catch {
      return;
    }

    // Black-frame guard: Chromium's HTML5 decoder can emit pure-black frames (0,0,0) on 10-bit/4:2:2
    // camera MP4s (Canon/Sony/HEVC) or unpresented surfaces. Detect in <0.05ms and switch to FFmpeg!
    if (videoState?.filePath && !videoState.useFfmpeg) {
      try {
        const probeW = Math.min(32, w);
        const probeH = Math.min(18, h);
        const stepX = Math.max(1, Math.floor(w / probeW));
        const stepY = Math.max(1, Math.floor(h / probeH));
        let maxRgb = 0;
        const rowStride = w * 4;
        const imgData = ctx.getImageData(0, 0, w, h).data;
        outer: for (let py = Math.floor(stepY * 0.5); py < h; py += stepY) {
          const rowOff = py * rowStride;
          for (let px = Math.floor(stepX * 0.5); px < w; px += stepX) {
            const o = rowOff + px * 4;
            const m = imgData[o] | imgData[o + 1] | imgData[o + 2];
            if (m > maxRgb) {
              maxRgb = m;
              if (maxRgb > 2) break outer;
            }
          }
        }
        if (maxRgb === 0) {
          const fp = videoState.filePath;
          const nm = videoState.name;
          const curT = Number.isFinite(vid.currentTime) ? vid.currentTime : videoState.currentTime;
          setVideoState((prev) => (prev && prev.filePath === fp ? { ...prev, useFfmpeg: true, playing: false } : prev));
          void extractFfmpegFrame(fp, nm, curT);
          return;
        }
      } catch {
        // ignore readback errors on tainted canvas
      }
    }

    let thumbUrl = '';
    try {
      thumbUrl = c.toDataURL('image/jpeg', 0.65);
    } catch {
      thumbUrl = '';
    }

    videoFrameCounterRef.current += 1;
    setVideoFrameStill({
      id: `video-frame-${videoFrameCounterRef.current}`,
      name: `${videoState?.name ?? 'Video'} @ ${fmtTimecode(vid.currentTime)}`,
      width: w,
      height: h,
      format: 'VIDEO',
      source: c,
      thumbUrl,
    });
    setFilmTexture((ft) => ({ ...ft, frameIndex: Math.max(1, Math.round(vid.currentTime * 24)) }));
  }, [videoState?.filePath, videoState?.name, videoState?.useFfmpeg, videoState?.currentTime, extractFfmpegFrame]);

  // Safety watchdog: if HTML5 <video> stalls or codec isn't supported by Chromium within 1.6s,
  // seamlessly switch to lossless FFmpeg frame extraction so ANY video loads reliably!
  useEffect(() => {
    if (!videoState || videoState.useFfmpeg || !videoState.filePath) return;
    if (videoFrameStill && videoFrameStill.name.startsWith(videoState.name)) return;
    const fp = videoState.filePath;
    const name = videoState.name;
    const t0 = videoState.currentTime || 0.2;
    const timer = window.setTimeout(() => {
      const vid = videoElRef.current;
      if (vid && vid.videoWidth >= 16 && vid.videoHeight >= 16 && vid.readyState >= 2) {
        captureCurrentVideoFrame();
        return;
      }
      setVideoState((prev) => (prev && prev.filePath === fp ? { ...prev, useFfmpeg: true, playing: false } : prev));
      void extractFfmpegFrame(fp, name, t0);
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [videoState, videoFrameStill, captureCurrentVideoFrame, extractFfmpegFrame]);

  const handleOpenVideoDialog = useCallback(async () => {
    if (!window.electronAPI?.openVideoDialog) return;
    const picked = await window.electronAPI.openVideoDialog();
    if (!picked) return;
    manualClipRef.current = true;
    setVideoFrameStill(null);
    setTrimInSec(null);
    setTrimOutSec(null);
    registerVideoInBin(picked.filePath, picked.name, picked.duration);

    const useFfmpeg = Boolean(picked.isProFormat);
    const codecLabel = [picked.codec?.toUpperCase(), picked.pixFmt].filter(Boolean).join(' · ');

    setVideoState((prev) => {
      if (prev?.isBlobUrl) URL.revokeObjectURL(prev.src);
      return {
        name: picked.name,
        filePath: picked.filePath,
        src: picked.mediaUrl,
        isBlobUrl: false,
        duration: picked.duration ?? 0,
        currentTime: Math.min(0.5, (picked.duration ?? 1) * 0.1),
        playing: false,
        useFfmpeg,
        codecLabel: codecLabel || undefined,
        detectedCamera: picked.detectedCamera,
        detectedInputSpace: picked.detectedInputSpace as InputColorSpaceId | undefined,
        cameraLutHint: picked.cameraLutHint,
      };
    });

    if (useFfmpeg) {
      const t0 = Math.min(0.5, (picked.duration ?? 1) * 0.1);
      await extractFfmpegFrame(picked.filePath, picked.name, t0);
    }
  }, [extractFfmpegFrame]);

  // Load exact clip & playhead timecode straight from DaVinci Resolve (used by Auto-Follow & Pull Clip!)
  const loadDaVinciClipByPath = useCallback(
    async (filePath: string, playheadSec?: number | null) => {
      if (!filePath || !window.electronAPI?.openVideoByPath) return;
      const isVideo = /\.(mp4|mov|mxf|mkv|webm|m4v|avi|mts)$/i.test(filePath);
      if (!isVideo) return;

      const picked = await window.electronAPI.openVideoByPath(filePath);
      if (!picked) return;
      setVideoFrameStill(null);
      setTrimInSec(null);
      setTrimOutSec(null);
      registerVideoInBin(picked.filePath, picked.name, picked.duration);

      const useFfmpeg = Boolean(picked.isProFormat);
      const codecLabel = [picked.codec?.toUpperCase(), picked.pixFmt].filter(Boolean).join(' · ');
      const dur = picked.duration ?? 0;
      const targetSec =
        typeof playheadSec === 'number' && Number.isFinite(playheadSec)
          ? Math.max(0, dur > 0 ? Math.min(dur - 0.05, playheadSec) : playheadSec)
          : Math.min(0.5, (dur || 1) * 0.1);

      pendingSeekSecRef.current = targetSec;

      setVideoState((prev) => {
        if (prev?.isBlobUrl) URL.revokeObjectURL(prev.src);
        return {
          name: picked.name,
          filePath: picked.filePath,
          src: picked.mediaUrl,
          isBlobUrl: false,
          duration: dur,
          currentTime: targetSec,
          playing: false,
          useFfmpeg,
          codecLabel: codecLabel || undefined,
          detectedCamera: picked.detectedCamera,
          detectedInputSpace: picked.detectedInputSpace as InputColorSpaceId | undefined,
          cameraLutHint: picked.cameraLutHint,
        };
      });

      if (useFfmpeg) {
        await extractFfmpegFrame(picked.filePath, picked.name, targetSec);
      } else {
        const vid = videoElRef.current;
        if (vid && vid.src === picked.mediaUrl && vid.readyState >= 1) {
          vid.currentTime = targetSec;
        }
      }
    },
    [extractFfmpegFrame]
  );

  const refreshBridgeStatus = useCallback(
    async (silent = false) => {
      if (!window.electronAPI?.getDaVinciBridgeStatus) return;
      if (bridgePollBusyRef.current) return;
      bridgePollBusyRef.current = true;
      if (!silent) setBridgeChecking(true);
      try {
        const st = await window.electronAPI.getDaVinciBridgeStatus();
        setBridgeStatus(st);
        onBridgeStatus?.(st);
        if (!silent && window.electronAPI.getDaVinciSyncHistory) {
          setBridgeHistory(await window.electronAPI.getDaVinciSyncHistory());
        }
        if (autoFollowClip && !manualClipRef.current && st.connected && st.clipFilePath) {
          const clipKey = `${st.clipUniqueId || st.clipName || ''}::${st.clipFilePath}`;
          if (clipKey !== lastFollowedClipKeyRef.current) {
            lastFollowedClipKeyRef.current = clipKey;
            await loadDaVinciClipByPath(st.clipFilePath, st.clipPlayheadSec);
          }
        }
      } finally {
        bridgePollBusyRef.current = false;
        if (!silent) setBridgeChecking(false);
      }
    },
    [autoFollowClip, loadDaVinciClipByPath, onBridgeStatus]
  );

  // Initial check + lightweight 2.5s read-only Live Bridge clip detector (never modifies DaVinci!)
  useEffect(() => {
    refreshBridgeStatus(false);
    const id = window.setInterval(() => {
      if (document.hidden || bridgeSending) return;
      refreshBridgeStatus(true);
    }, 2500);
    return () => window.clearInterval(id);
  }, [refreshBridgeStatus, bridgeSending]);

  const handlePullActiveDaVinciClip = useCallback(async () => {
    if (!bridgeStatus?.clipFilePath) {
      await refreshBridgeStatus(false);
      return;
    }
    manualClipRef.current = false;
    lastFollowedClipKeyRef.current = `${bridgeStatus.clipUniqueId || bridgeStatus.clipName || ''}::${bridgeStatus.clipFilePath}`;
    await loadDaVinciClipByPath(bridgeStatus.clipFilePath, bridgeStatus.clipPlayheadSec);
  }, [bridgeStatus, loadDaVinciClipByPath, refreshBridgeStatus]);

  const handleCloseVideo = useCallback(() => {
    manualClipRef.current = false;
    setVideoFrameStill(null);
    setVideoState((prev) => {
      if (prev?.isBlobUrl) URL.revokeObjectURL(prev.src);
      return null;
    });
  }, []);

  useEffect(() => {
    if (!videoState?.playing || videoState.useFfmpeg) return;
    let rafId = 0;
    const tick = () => {
      const vid = videoElRef.current;
      if (vid && !vid.paused) {
        setVideoState((prev) => (prev ? { ...prev, currentTime: vid.currentTime } : prev));
        captureCurrentVideoFrame();
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [videoState?.playing, videoState?.useFfmpeg, captureCurrentVideoFrame]);

  useEffect(() => {
    return () => {
      if (ffmpegSeekTimerRef.current !== null) {
        window.clearTimeout(ffmpegSeekTimerRef.current);
      }
      if (videoBlobUrlRef.current) {
        URL.revokeObjectURL(videoBlobUrlRef.current);
        videoBlobUrlRef.current = null;
      }
      if (videoFrameCanvasRef.current) {
        videoFrameCanvasRef.current.width = 0;
        videoFrameCanvasRef.current.height = 0;
        videoFrameCanvasRef.current = null;
      }
    };
  }, []);

  // Auto-suggest clean PowerGrade name
  useEffect(() => {
    if (nameTouched) return;
    const parts: string[] = ['PG'];
    if (inputSpace !== 'rec709') parts.push(getColorSpaceSpec(inputSpace).shortLabel.replace(/\s+/g, ''));
    if (lookLutItem && (sourceMode === 'lut-pack' || sourceMode === 'hybrid')) {
      parts.push(lookLutItem.name.slice(0, 22));
    } else if (refStill) {
      parts.push(refStill.name.replace(/\.[^.]+$/, '').slice(0, 22));
    }
    const clean = parts
      .join('_')
      .replace(/[^a-zA-Z0-9_\-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    if (clean) setPgName(clean);
  }, [inputSpace, lookLutItem, refStill, sourceMode, nameTouched]);

  // Scan local LUTs
  const scanLibrary = useCallback(async (dirs: string[]) => {
    if (!window.electronAPI?.scanLocalLuts) return;
    setIsScanningLuts(true);
    try {
      const res = await window.electronAPI.scanLocalLuts(dirs);
      setLibrary(res);
    } finally {
      setIsScanningLuts(false);
    }
  }, []);

  useEffect(() => {
    scanLibrary(extraLutDirs);
  }, [scanLibrary, extraLutDirs]);

  const handleAddExtraLutFolder = useCallback(async () => {
    if (!window.electronAPI?.pickFolder) return;
    const picked = await window.electronAPI.pickFolder('Agregar carpeta extra de LUTs (.cube)');
    if (picked && !extraLutDirs.includes(picked)) {
      setExtraLutDirs((prev) => [...prev, picked]);
    }
  }, [extraLutDirs]);

  const toggleFavoriteLut = useCallback((id: string) => {
    setFavLutIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      try {
        localStorage.setItem(FAV_LUTS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Real print profiles (Resolve "Film Looks"): load the official cube once, then recompile with the stage live
  const printLutStatus = usePrintFilmLut(
    photochemicalLab.print.enabled ? photochemicalLab.print.profileId : null,
    library?.rootDir,
    () => setPhotochemicalLab((p) => ({ ...p, print: { ...p.print } }))
  );

  const loadAndParseLut = useCallback(async (item: LocalLutItem): Promise<CompiledLut3D | null> => {
    const cached = parsedLutCache.get(item.filePath);
    if (cached) return cached;
    if (!window.electronAPI?.readLutTextByPath) return null;
    try {
      const file = await window.electronAPI.readLutTextByPath(item.filePath);
      if (!file?.content) return null;
      const parsed = parseCubeLutText(file.content, item.name);
      parsedLutCache.set(item.filePath, parsed.lut);
      return parsed.lut;
    } catch {
      return null;
    }
  }, []);

  const handleSelectLookLut = useCallback(
    async (item: LocalLutItem, overrideIntensity?: number) => {
      const lut = await loadAndParseLut(item);
      if (!lut) return;
      const compat = validateLutForSlot(lut, 'rec709_look', {
        name: item.name,
        relPath: item.relPath,
        pack: item.pack,
        spaceTag: item.spaceTag,
      });
      if (!compat.compatible) {
        setLutCompatNotice({ kind: 'error', text: compat.reason });
        return;
      }
      if (compat.report.hasStrongGreenYellowCast || compat.report.warnings.length > 0) {
        setLutCompatNotice({
          kind: 'warn',
          text: `${item.name}: ${compat.report.warnings[0]} — Mezcla acotada para evitar dominante.`,
        });
      } else {
        setLutCompatNotice(null);
      }
      setLookLutItem(item);
      setLookLut(lut);
      const safeCap = compat.report.hasStrongGreenYellowCast ? 0.35 : 0.85;
      if (overrideIntensity !== undefined) {
        setLookLutIntensity(Math.min(safeCap, overrideIntensity));
      } else if (sourceMode === 'hybrid' || sourceMode === 'reference') {
        setLookLutIntensity(Math.min(safeCap, 0.55));
      } else {
        setLookLutIntensity(Math.min(safeCap, 0.75));
      }
      setDisabledNodes((prev) => ({ ...prev, looklut: false }));
      if (sourceMode === 'reference') setSourceMode('hybrid');
      setSelectedNodeId('looklut');
    },
    [loadAndParseLut, sourceMode]
  );

  const handleSelectCustomCstLut = useCallback(
    async (item: LocalLutItem) => {
      const lut = await loadAndParseLut(item);
      if (!lut) return;
      setCustomCstLutItem(item);
      setCustomCstLut(lut);
      setInputSpace('custom_cst_lut');
      setDisabledNodes((prev) => ({ ...prev, cst: false }));
      setSelectedNodeId('cst');
    },
    [loadAndParseLut]
  );

  const handleBrowseExternalCube = useCallback(async () => {
    if (!window.electronAPI?.openCubeLutDialog) return;
    const res = await window.electronAPI.openCubeLutDialog(davinciLutDir ?? undefined);
    if (!res) return;
    try {
      const parsed = parseCubeLutText(res.content, res.name);
      const compat = validateLutForSlot(parsed.lut, 'rec709_look', {
        name: res.name.replace(/\.cube$/i, ''),
        relPath: res.name,
        pack: 'Archivo externo',
      });
      if (!compat.compatible) {
        setLutCompatNotice({ kind: 'error', text: compat.reason });
        return;
      }
      if (compat.report.hasStrongGreenYellowCast || compat.report.warnings.length > 0) {
        setLutCompatNotice({
          kind: 'warn',
          text: `${res.name}: ${compat.report.warnings[0]} — Mezcla acotada para evitar dominante.`,
        });
        setLookLutIntensity((prev) => Math.min(prev, 0.35));
      } else {
        setLutCompatNotice(null);
      }
      parsedLutCache.set(res.filePath, parsed.lut);
      const item: LocalLutItem = {
        id: res.filePath,
        name: res.name.replace(/\.cube$/i, ''),
        fileName: res.name,
        filePath: res.filePath,
        relPath: res.name,
        pack: 'Archivo externo',
        category: 'creative',
        spaceTag: 'Universal',
        size: res.content.length,
      };
      setLookLutItem(item);
      setLookLut(parsed.lut);
      setDisabledNodes((prev) => ({ ...prev, looklut: false }));
      if (sourceMode === 'reference') setSourceMode('hybrid');
      setSelectedNodeId('looklut');
    } catch {
      // ignore
    }
  }, [davinciLutDir, sourceMode]);

  // Saved PowerGrades Library (Create, Duplicate, Delete, Export JSON, Import JSON)
  const persistSavedPgs = (next: SavedPowerGradePreset[]) => {
    setSavedPgs(next);
    try {
      localStorage.setItem(SAVED_PGS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleSaveCurrentPgPreset = useCallback(() => {
    const preset: SavedPowerGradePreset = {
      id: `pg-${Date.now()}`,
      name: pgName.trim() || `PowerGrade ${savedPgs.length + 1}`,
      savedAt: new Date().toLocaleDateString(),
      sourceMode,
      inputSpace,
      workingSpace,
      lookLutFilePath: lookLutItem?.filePath,
      lookLutIntensity,
      refMatchStrength,
      primary,
      hdrZones,
      toneCurve,
      rgbCurves,
      sixColorHues,
      photochemicalLab,
      filmTexture,
      disabledNodes,
    };
    persistSavedPgs([preset, ...savedPgs.slice(0, 39)]);
    setShowSavedPgs(true);
  }, [
    pgName,
    savedPgs,
    sourceMode,
    inputSpace,
    workingSpace,
    lookLutItem,
    lookLutIntensity,
    refMatchStrength,
    primary,
    hdrZones,
    toneCurve,
    rgbCurves,
    sixColorHues,
    photochemicalLab,
    filmTexture,
    disabledNodes,
  ]);

  const handleLoadSavedPgPreset = useCallback(
    async (preset: SavedPowerGradePreset) => {
      setPgName(preset.name);
      setNameTouched(true);
      setSourceMode(preset.sourceMode);
      setInputSpace(preset.inputSpace);
      setWorkingSpace(preset.workingSpace);
      setLookLutIntensity(preset.lookLutIntensity);
      setRefMatchStrength(preset.refMatchStrength);
      setPrimary({ ...DEFAULT_PRIMARY_ADJUST, ...preset.primary });
      setHdrZones(preset.hdrZones ?? DEFAULT_HDR_ZONES);
      setRgbCurves(normalizeRgbCurves(preset.toneCurve ?? DEFAULT_TONE_CURVE, preset.rgbCurves));
      setSixColorHues(preset.sixColorHues ?? DEFAULT_SIX_COLOR_HUES);
      setPhotochemicalLab(preset.photochemicalLab ?? DEFAULT_PHOTOCHEMICAL_LAB);
      setFilmTexture({ ...DEFAULT_FILM_TEXTURE, ...(preset.filmTexture ?? {}) });
      setDisabledNodes(preset.disabledNodes ?? {});

      if (preset.lookLutFilePath && library) {
        const found = library.items.find((it) => it.filePath === preset.lookLutFilePath);
        if (found) {
          const parsed = await loadAndParseLut(found);
          if (parsed) {
            setLookLutItem(found);
            setLookLut(parsed);
          }
        }
      } else if (!preset.lookLutFilePath) {
        setLookLutItem(null);
        setLookLut(null);
      }
    },
    [library, loadAndParseLut]
  );

  const handleDuplicateSavedPg = (preset: SavedPowerGradePreset) => {
    const copy: SavedPowerGradePreset = {
      ...JSON.parse(JSON.stringify(preset)),
      id: `pg-${Date.now()}`,
      name: `${preset.name} (Copia)`,
    };
    persistSavedPgs([copy, ...savedPgs]);
  };

  const handleExportPresetsJson = () => {
    const blob = new Blob([JSON.stringify(savedPgs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'INTENZA_Color_PowerGrades_Presets.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const conversionLuts = useMemo(
    () => (library?.items ?? []).filter((it) => it.category === 'conversion' || it.spaceTag === 'Log → Rec.709'),
    [library]
  );

  const availablePacks = useMemo(() => {
    if (!library) return [];
    if (catFilter === 'all' || catFilter === 'favs') return library.packs;
    return library.packs.filter((p) => p.category === catFilter);
  }, [library, catFilter]);

  const filteredLuts = useMemo(() => {
    if (!library) return [];
    const q = searchQuery.trim().toLowerCase();
    const favSet = new Set(favLutIds);
    return library.items.filter((it) => {
      if (catFilter === 'favs') {
        if (!favSet.has(it.id)) return false;
      } else if (catFilter !== 'all' && it.category !== catFilter) {
        return false;
      }
      if (selectedPack !== 'ALL' && it.pack !== selectedPack) return false;
      if (q && !it.name.toLowerCase().includes(q) && !it.pack.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [library, catFilter, favLutIds, selectedPack, searchQuery]);

  const visibleLuts = useMemo(
    () => filteredLuts.slice(0, visibleCount),
    [filteredLuts, visibleCount]
  );

  const liveCstLut17 = useMemo(() => {
    if (inputSpace === 'rec709' || disabledNodes.cst) return null;
    return compileInputCstLut3D(inputSpace, 17, customCstLut, 'rec709');
  }, [inputSpace, customCstLut, disabledNodes.cst]);

  const smallThumbBaseCanvas = useMemo(() => {
    if (!clipStill) return null;
    return buildSmallPreviewBaseCanvas(clipStill, liveCstLut17, 148, 84);
  }, [clipStill, liveCstLut17]);

  useEffect(() => {
    setThumbUrls({});
    setTopMatches([]);
  }, [smallThumbBaseCanvas]);

  useEffect(() => {
    // The LUT grid is only shown in "LUTs PC" / "Híbrido": parsing hundreds of .cube files in "Imitar Ref" was wasted
    if (!smallThumbBaseCanvas || visibleLuts.length === 0 || sourceMode === 'reference') return;
    let cancelled = false;
    const runBatch = async () => {
      for (const item of visibleLuts) {
        if (cancelled) return;
        if (thumbUrls[item.id]) continue;
        const lut = await loadAndParseLut(item);
        if (cancelled || !lut) continue;
        const url = renderLutPreviewThumbDataUrl(smallThumbBaseCanvas, lut, 0.85);
        if (cancelled) return;
        setThumbUrls((prev) => (prev[item.id] ? prev : { ...prev, [item.id]: url }));
        await new Promise((r) => setTimeout(r, 6));
      }
    };
    const timer = setTimeout(runBatch, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [smallThumbBaseCanvas, visibleLuts, loadAndParseLut, sourceMode]);

  const cstNormalizedClip = useMemo(() => {
    if (!clipStill) return null;
    if (!liveCstLut17) return clipStill;
    return applyLut3DToStill(clipStill, liveCstLut17, 720);
  }, [clipStill, liveCstLut17]);

  const handleRunSmartLutRecommender = useCallback(async () => {
    if (!cstNormalizedClip || !refStill || !smallThumbBaseCanvas || !library) return;
    if (recProgress) {
      recCancelRef.current = true;
      setRecProgress(null);
      return;
    }
    recCancelRef.current = false;
    setTopMatches([]);
    const pool = selectedPack !== 'ALL' ? filteredLuts : library.items;
    setRecProgress({ done: 0, total: Math.min(180, pool.length) });
    try {
      const results = await findTopMatchingLocalLuts({
        clipStill: cstNormalizedClip,
        refStill,
        smallBaseCanvas: smallThumbBaseCanvas,
        candidates: pool,
        loadLut: loadAndParseLut,
        onProgress: (done, total) => setRecProgress({ done, total }),
        isCancelled: () => recCancelRef.current,
        maxToScan: 180,
      });
      if (!recCancelRef.current) setTopMatches(results);
    } finally {
      setRecProgress(null);
    }
  }, [
    cstNormalizedClip,
    refStill,
    smallThumbBaseCanvas,
    library,
    selectedPack,
    filteredLuts,
    loadAndParseLut,
    recProgress,
  ]);

  const pgConfig: PowerGradeConfig = useMemo(
    () => ({
      name: pgName,
      sourceMode,
      direction,
      inputSpace,
      workingSpace,
      exportCubeSize,
      customCstLutItem,
      customCstLut,
      lookLutItem,
      lookLut,
      lookLutIntensity,
      refMatchStrength,
      primary,
      hdrZones,
      toneCurve,
      rgbCurves,
      sixColorHues,
      selectiveCurves,
      photochemicalLab,
      filmTexture,
      disabledNodes,
    }),
    [
      pgName,
      sourceMode,
      direction,
      inputSpace,
      workingSpace,
      exportCubeSize,
      customCstLutItem,
      customCstLut,
      lookLutItem,
      lookLut,
      lookLutIntensity,
      refMatchStrength,
      primary,
      hdrZones,
      toneCurve,
      rgbCurves,
      sixColorHues,
      selectiveCurves,
      photochemicalLab,
      filmTexture,
      disabledNodes,
    ]
  );

  const blueprint = useMemo(() => {
    if (!clipStill) return null;
    return buildPowerGradeBlueprint({
      config: pgConfig,
      clipStill,
      refStill,
      cstNormalizedClip,
      roi,
    });
  }, [pgConfig, clipStill, refStill, cstNormalizedClip, roi]);

  const currentGradeHash = useMemo(() => computePowerGradeHash(pgConfig), [pgConfig]);

  // Explicit user-triggered SEND TO DAVINCI (never auto-modifies any clip without clicking!)
  const handleSendToDaVinci = useCallback(
    async (mode: DaVinciSendMode) => {
      if (!blueprint || !window.electronAPI?.sendGradeToDaVinci) return;
      setBridgeSending(true);
      try {
        const cleanName = pgName.trim() || 'INTENZA_Look';
        const cleanAlbum = pgAlbumName.trim() || 'AUTOMATCH';
        const req = buildDaVinciLiveBridgeRequest({
          blueprint: { ...blueprint, name: cleanName },
          config: { ...pgConfig, name: cleanName },
          baseLutSettings,
          roi,
          mode,
          gradeName: cleanName,
          versionName: `GS_${cleanName.replace(/[^a-zA-Z0-9_\-]+/g, '_').slice(0, 26)}`,
          albumName: cleanAlbum,
          savePowerGrade: mode === 'apply_powergrade',
        });
        const res = await window.electronAPI.sendGradeToDaVinci(req);
        setBridgeLastResult(res);
        if (res.ok) {
          setBridgeLastSyncedHash(req.gradeHash ?? currentGradeHash);
        }
        await refreshBridgeStatus();
      } catch (err) {
        setBridgeLastResult({
          ok: false,
          connected: false,
          error: err instanceof Error ? err.message : 'Error enviando grade a DaVinci Resolve.',
        });
      } finally {
        setBridgeSending(false);
      }
    },
    [blueprint, pgName, pgAlbumName, pgConfig, baseLutSettings, roi, currentGradeHash, refreshBridgeStatus]
  );

  const handleRestorePreviousInDaVinci = useCallback(async () => {
    if (!window.electronAPI?.restoreDaVinciVersion) return;
    // restore only within the clip that is active in Resolve now
    const sameClip = (r: { clipUniqueId?: string | null; clipName?: string | null } | null | undefined) =>
      Boolean(r && bridgeStatus && (r.clipUniqueId ? r.clipUniqueId === bridgeStatus.clipUniqueId : r.clipName === bridgeStatus.clipName));
    const prevVer =
      (sameClip(bridgeLastResult) ? bridgeLastResult?.previousVersion : null) ||
      bridgeHistory.find((h) => sameClip(h) && h.previousVersion)?.previousVersion;
    if (!prevVer) return;
    setBridgeSending(true);
    try {
      const res = await window.electronAPI.restoreDaVinciVersion({ versionName: prevVer });
      setBridgeLastResult({
        ok: res.ok,
        connected: res.connected,
        clipName: res.clipName,
        activeVersion: res.activeVersion,
        warnings: res.ok ? [`Versión anterior '${prevVer}' restaurada.`] : [],
        error: res.error,
      });
      if (res.ok) setBridgeLastSyncedHash(null);
      await refreshBridgeStatus();
    } finally {
      setBridgeSending(false);
    }
  }, [bridgeLastResult, bridgeHistory, bridgeStatus, refreshBridgeStatus]);

  const handleSwitchDaVinciVersion = useCallback(
    async (versionName: string) => {
      if (!window.electronAPI?.restoreDaVinciVersion || !versionName) return;
      setBridgeSending(true);
      try {
        const res = await window.electronAPI.restoreDaVinciVersion({ versionName });
        setBridgeLastResult({
          ok: res.ok,
          connected: res.connected,
          clipName: res.clipName,
          activeVersion: res.activeVersion,
          warnings: res.ok ? [`Versión activa cambiada a '${versionName}'.`] : [],
          error: res.error,
        });
        if (res.ok) setBridgeLastSyncedHash(null);
        await refreshBridgeStatus();
      } finally {
        setBridgeSending(false);
      }
    },
    [refreshBridgeStatus]
  );

  const handleCapture10NodeTemplate = useCallback(async () => {
    if (!window.electronAPI?.captureDaVinciTemplate) return;
    setBridgeSending(true);
    try {
      const res = await window.electronAPI.captureDaVinciTemplate();
      setBridgeLastResult({
        ok: res.ok,
        connected: res.connected,
        warnings: res.ok
          ? [`Plantilla nativa verificada de ${res.numNodes ?? 13} nodos capturada. Los próximos envíos crearán los 13 nodos modulares automáticamente.`]
          : [],
        error: res.error,
      });
      await refreshBridgeStatus();
    } finally {
      setBridgeSending(false);
    }
  }, [refreshBridgeStatus]);

  const refNodeLuts17 = useMemo(() => {
    if (!clipStill || !refStill || (sourceMode !== 'reference' && sourceMode !== 'hybrid')) {
      return { curveLut: null, splitLut: null, huesLut: null };
    }
    const baseClip = cstNormalizedClip ?? clipStill;
    return compileReferenceNodeLuts({
      sourceStill: baseClip,
      targetStill: refStill,
      strength: refMatchStrength,
      baseSettings: baseLutSettings,
      size: 17,
      roi,
      activeLookLut: sourceMode === 'hybrid' && !disabledNodes.looklut ? lookLut : null,
      activeLookLutIntensity: lookLutIntensity,
    });
  }, [
    clipStill,
    refStill,
    cstNormalizedClip,
    sourceMode,
    refMatchStrength,
    baseLutSettings,
    roi,
    lookLut,
    lookLutIntensity,
    disabledNodes.looklut,
  ]);

  const liveComposedLut17 = useMemo(() => {
    if (!blueprint) return null;
    return compileComposedPowerGradeLut({
      blueprint,
      config: pgConfig,
      refNodeLuts: refNodeLuts17,
      size: 33,
    });
  }, [blueprint, pgConfig, refNodeLuts17]);

  const gradedAnalysisStill = useMemo(() => {
    if (!clipStill || !liveComposedLut17) return null;
    // Live ScopesDock samples the GPU WebGL2 canvas directly at 15 Hz, so no CPU LUT pass is needed when GPU is active
    if (!refStill && gpuActive) return null;
    return applyLut3DToStill(clipStill, liveComposedLut17, showScopes && !gpuActive ? 720 : 380);
  }, [clipStill, liveComposedLut17, showScopes, refStill, gpuActive]);

  // Live Reference Scorecard & Forensics Detector (Glow, Halation, Power Windows, Color Nodes)
  const liveScorecard = useMemo(() => {
    if (!clipStill || !refStill || !gradedAnalysisStill) return null;
    const beforeRep = computeColorSimilarity(refStill, clipStill, roi);
    const afterRep = computeColorSimilarity(refStill, gradedAnalysisStill, roi);
    return {
      before: beforeRep.overall,
      after: afterRep.overall,
      delta: afterRep.overall - beforeRep.overall,
      verdict: afterRep.verdict,
      toneScore: afterRep.toneCurveScore,
      colorScore: afterRep.colorBalanceScore,
      splitScore: afterRep.splitToneScore,
      hueScore: afterRep.skinToneMatch.detected
        ? afterRep.skinToneMatch.similarity
        : afterRep.saturationScore,
      tip: afterRep.suggestions[0] ?? 'Parecido cromático equilibrado.',
    };
  }, [clipStill, refStill, gradedAnalysisStill, roi]);

  const refForensics = useMemo(() => {
    if (!cstNormalizedClip || !refStill) return null;
    return analyzeReferenceForensics(cstNormalizedClip, refStill, roi);
  }, [cstNormalizedClip, refStill, roi]);

  // 1-Click Global Reset of ALL PowerGrade layers (keeps loaded clip/ref & camera CST)
  const handleResetAllLayers = useCallback(() => {
    setPrimary(DEFAULT_PRIMARY_ADJUST);
    setHdrZones(DEFAULT_HDR_ZONES);
    setRgbCurves(DEFAULT_RGB_CURVES);
    setSixColorHues(DEFAULT_SIX_COLOR_HUES);
    setSelectiveCurves(cloneSelectiveCurves(DEFAULT_SELECTIVE_CURVES));
    setPhotochemicalLab(DEFAULT_PHOTOCHEMICAL_LAB);
    setFilmTexture((prev) => ({ ...DEFAULT_FILM_TEXTURE, frameIndex: prev.frameIndex }));
    setLookLutItem(null);
    setLookLut(null);
    setLookLutIntensity(0.55);
    setRefMatchStrength(0.8);
    setDisabledNodes({});
    setActiveLookSlot(null);
  }, []);

  // Full Automatic Layered Optimizer (supports optional overrideRefStill for 1-click Top-Reference Auto-Match!):
  // Step 0: Auto-finds the #1 best-matching COLOR Rec.709 LUT from your PC!
  // Steps 1-4: Optimizes 10 non-invasive layers (Film Lab Density, 5-pt Curve, HDR Zonal Wheels, 6-Color Hue/Sat/Depth) with Sky/Clip/Skin guards!
  const handleAutoOptimizeAbove80 = useCallback(async (overrideRefStill?: LoadedStill) => {
    const targetRef = overrideRefStill ?? refStill;
    if (!clipStill || !cstNormalizedClip || !targetRef) return;
    if (overrideRefStill) {
      setRefId(overrideRefStill.id);
      if (sourceMode === 'lut-pack') setSourceMode('reference');
    }
    setIsOptimizing(true);
    setOptimizeStatus('0/4 Buscando mejor LUT PC…');
    try {
      let chosenLutItem = lookLutItem;
      let chosenLut = lookLut;
      let chosenLutIntensity = lookLutIntensity;

      // Step 0: Automatically discover the #1 best color Rec.709 LUT from user's PC library!
      if (library && library.items.length > 0 && smallThumbBaseCanvas) {
        const pool = selectedPack !== 'ALL' ? filteredLuts : library.items;
        const top = await findTopMatchingLocalLuts({
          clipStill: cstNormalizedClip,
          refStill: targetRef,
          smallBaseCanvas: smallThumbBaseCanvas,
          candidates: pool,
          loadLut: loadAndParseLut,
          onProgress: (done, total) => setOptimizeStatus(`0/4 LUT PC (${done}/${total})`),
          maxToScan: 120,
        });
        if (top.length > 0) {
          setTopMatches(top);
          chosenLutItem = top[0].item;
          chosenLut = top[0].lut;
          // Non-invasive LUT mix (45-65%) so the other 9 layers can sculpt cleanly
          chosenLutIntensity = Math.min(0.65, top[0].recommendedIntensity);
          setLookLutItem(chosenLutItem);
          setLookLut(chosenLut);
          setLookLutIntensity(chosenLutIntensity);
        }
      }

      const nextSourceMode: PowerGradeSourceMode = chosenLut ? 'hybrid' : 'reference';
      setSourceMode(nextSourceMode);

      const startCfg: PowerGradeConfig = {
        ...pgConfig,
        sourceMode: nextSourceMode,
        lookLutItem: chosenLutItem,
        lookLut: chosenLut,
        lookLutIntensity: chosenLutIntensity,
        disabledNodes: {
          ...pgConfig.disabledNodes,
          balance: false,
          wb: false,
          hdr: false,
          film: false,
          curve: false,
          splittone: false,
          hues: false,
          looklut: !chosenLut,
        },
      };

      const optimized = await autoOptimizeMatchAbove80({
        clipStill,
        cstNormalizedClip,
        refStill: targetRef,
        currentConfig: startCfg,
        baseLutSettings,
        roi,
        onStep: (u) => {
          setOptimizeStatus(`${u.stageLabel} (${u.matchScore}%)`);
          setPrimary(u.primary);
          setHdrZones(u.hdrZones);
          setSixColorHues(u.sixColorHues);
          setToneCurve(u.toneCurve);
          setPhotochemicalLab(u.photochemicalLab);
          setRefMatchStrength(u.refMatchStrength);
        },
      });

      setPrimary(optimized.primary);
      setCompareView('ref-after');
      setHdrZones(optimized.hdrZones);
      setSixColorHues(optimized.sixColorHues);
      setToneCurve(optimized.toneCurve);
      setPhotochemicalLab(optimized.photochemicalLab);
      setRefMatchStrength(optimized.refMatchStrength);
      setDisabledNodes((prev) => ({
        ...prev,
        balance: false,
        wb: false,
        hdr: false,
        film: false,
        curve: false,
        splittone: false,
        hues: false,
        looklut: !chosenLut,
      }));
    } finally {
      setIsOptimizing(false);
      setOptimizeStatus(null);
    }
  }, [
    clipStill,
    cstNormalizedClip,
    refStill,
    lookLutItem,
    lookLut,
    lookLutIntensity,
    library,
    smallThumbBaseCanvas,
    selectedPack,
    filteredLuts,
    loadAndParseLut,
    pgConfig,
    baseLutSettings,
    roi,
  ]);

  // Apply Forensically Detected Glow / Halation / Power Window / Color Nodes in 1 Click!
  const handleApplyDetectedEffects = useCallback(() => {
    if (!refForensics) return;
    setFilmTexture((prev) => ({
      ...prev,
      bloomEnabled: refForensics.hasBloomGlow,
      bloom: refForensics.hasBloomGlow ? refForensics.suggestedBloom : prev.bloom,
      halationEnabled: refForensics.hasHalation,
      halation: refForensics.hasHalation ? refForensics.suggestedHalation : prev.halation,
      grainEnabled: refForensics.hasGrain,
      grain: refForensics.hasGrain ? refForensics.suggestedGrain : prev.grain,
      vignetteEnabled: refForensics.powerWindow.detected,
      vignetteExposure: refForensics.powerWindow.detected
        ? refForensics.powerWindow.recommendedVignetteExp
        : prev.vignetteExposure,
    }));

    // Also apply color-separated qualifier adjustments cleanly
    const nextHues: SixColorHueMap = { ...sixColorHues };
    for (const cn of refForensics.colorNodes) {
      if (cn.needsDedicatedNode) {
        nextHues[cn.key] = {
          hueDeg: Math.round(cn.hueShiftDeg * 0.65),
          satPct: Math.round(cn.satDiffPct * 0.55),
        };
      }
    }
    setSixColorHues(nextHues);
    setDisabledNodes((p) => ({ ...p, hues: false }));
  }, [refForensics, sixColorHues]);

  // Init WebGL2 GPU renderer (re-runs when stage canvas mounts after leaving empty studio!)
  const hasStageCanvas = Boolean(clipStill && blueprint);
  useEffect(() => {
    if (!hasStageCanvas) return;
    const canvas = glCanvasRef.current;
    if (!canvas) return;
    const renderer = new WebGLLutStageRenderer(canvas);
    if (renderer.isReady()) {
      glRendererRef.current = renderer;
      renderer.onContextRestored = () => setGlEpoch((n) => n + 1);
      setGpuActive(true);
      setGlEpoch((n) => n + 1);
    }
    return () => {
      renderer.dispose();
      glRendererRef.current = null;
    };
  }, [hasStageCanvas]);

  // Render live 60 FPS GPU Tetrahedral LUT + Full Optical/Film Modules
  useEffect(() => {
    const canvas = glCanvasRef.current;
    if (!canvas || !clipStill || !liveComposedLut17) return;

    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(clipStill.width, clipStill.height));
    const w = Math.max(16, Math.round(clipStill.width * scale));
    const h = Math.max(16, Math.round(clipStill.height * scale));

    const renderer = glRendererRef.current;
    if (renderer && renderer.isReady()) {
      renderer.uploadClip(clipStill, Boolean(videoFrameStill));
      if (refStill) renderer.uploadLeft(refStill);
      renderer.uploadLut3D(liveComposedLut17);
      const modeNum: 0 | 1 | 2 | 3 = isBypassHeld
        ? 3
        : compareView === 'after-only'
          ? 2
          : compareView === 'ref-after' && refStill
            ? 1
            : 0;
      renderer.render({
        width: w,
        height: h,
        splitPos,
        compareMode: modeNum,
        filmTexture,
        maskOverlay: isBypassHeld ? 'off' : maskOverlay,
      });
      return;
    }

    const gradedFallback = applyLut3DToStill(clipStill, liveComposedLut17, 1200);
    if (canvas.width !== gradedFallback.width || canvas.height !== gradedFallback.height) {
      canvas.width = gradedFallback.width;
      canvas.height = gradedFallback.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(isBypassHeld ? clipStill.source : gradedFallback.source, 0, 0, canvas.width, canvas.height);
  }, [
    clipStill,
    videoFrameStill,
    refStill,
    liveComposedLut17,
    compareView,
    splitPos,
    isBypassHeld,
    filmTexture,
    maskOverlay,
    glEpoch,
  ]);

  // White-Balance Eyedropper
  const sampleWhiteBalanceAtPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = glCanvasRef.current;
      const base = cstNormalizedClip ?? clipStill;
      if (!el || !base) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));

      const tmp = document.createElement('canvas');
      tmp.width = 160;
      tmp.height = 90;
      const ctx = tmp.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(base.source, 0, 0, 160, 90);
      const px = Math.min(157, Math.max(2, Math.round(nx * 159)));
      const py = Math.min(87, Math.max(2, Math.round(ny * 89)));
      const patch = ctx.getImageData(px - 2, py - 2, 5, 5).data;
      let r = 0, g = 0, b = 0;
      const n = patch.length / 4;
      for (let i = 0; i < patch.length; i += 4) {
        r += patch[i] / 255;
        g += patch[i + 1] / 255;
        b += patch[i + 2] / 255;
      }
      tmp.width = 0;
      tmp.height = 0;

      const solved = solveWhiteBalanceFromRgb(r / n, g / n, b / n);
      setPrimary((prev) => ({ ...prev, temp: solved.temp, tint: solved.tint }));
      setDisabledNodes((prev) => ({ ...prev, balance: false }));
      setWbPickMode(false);
    },
    [cstNormalizedClip, clipStill]
  );

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = glCanvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplitPos(Math.max(0.02, Math.min(0.98, (clientX - rect.left) / rect.width)));
  }, []);

  // Look A / B / C Snapshots
  const saveLookSlot = useCallback(
    (slot: LookSlotKey) => {
      setLookSlots((prev) => ({
        ...prev,
        [slot]: {
          sourceMode,
          inputSpace,
          workingSpace,
          lookLutItem,
          lookLut,
          lookLutIntensity,
          refMatchStrength,
          primary: JSON.parse(JSON.stringify(primary)),
          hdrZones: JSON.parse(JSON.stringify(hdrZones)),
          toneCurve: [...toneCurve] as ToneCurvePoints,
          rgbCurves: JSON.parse(JSON.stringify(rgbCurves)),
          sixColorHues: JSON.parse(JSON.stringify(sixColorHues)),
          photochemicalLab: JSON.parse(JSON.stringify(photochemicalLab)),
          filmTexture: { ...filmTexture },
          disabledNodes: { ...disabledNodes },
        },
      }));
      setActiveLookSlot(slot);
    },
    [
      sourceMode,
      inputSpace,
      workingSpace,
      lookLutItem,
      lookLut,
      lookLutIntensity,
      refMatchStrength,
      primary,
      hdrZones,
      toneCurve,
      rgbCurves,
      sixColorHues,
      photochemicalLab,
      filmTexture,
      disabledNodes,
    ]
  );

  const handleClickLookSlot = useCallback(
    (slot: LookSlotKey, forceSave = false) => {
      const existing = lookSlots[slot];
      if (!existing || forceSave) {
        saveLookSlot(slot);
        return;
      }
      setSourceMode(existing.sourceMode);
      setInputSpace(existing.inputSpace);
      setWorkingSpace(existing.workingSpace);
      setLookLutItem(existing.lookLutItem);
      setLookLut(existing.lookLut);
      setLookLutIntensity(existing.lookLutIntensity);
      setRefMatchStrength(existing.refMatchStrength);
      setPrimary({ ...DEFAULT_PRIMARY_ADJUST, ...existing.primary });
      setHdrZones(existing.hdrZones);
      setRgbCurves(normalizeRgbCurves(existing.toneCurve, existing.rgbCurves));
      setSixColorHues(existing.sixColorHues);
      setPhotochemicalLab(existing.photochemicalLab);
      setFilmTexture(existing.filmTexture);
      setDisabledNodes(existing.disabledNodes);
      setActiveLookSlot(slot);
    },
    [lookSlots, saveLookSlot]
  );

  const toggleNode = (id: PowerGradeNodeId) => {
    setDisabledNodes((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const updatePrimary = (key: Exclude<keyof PowerGradePrimaryAdjust, 'wheels'>, val: number) => {
    setPrimary((prev) => ({ ...prev, [key]: val }));
    setDisabledNodes((prev) => ({ ...prev, balance: false }));
  };

  const resetPrimary = () => {
    setPrimary(DEFAULT_PRIMARY_ADJUST);
    setHdrZones(DEFAULT_HDR_ZONES);
  };

  const enabledCount = useMemo(
    () => blueprint?.nodes.filter((n) => n.enabled).length ?? 0,
    [blueprint]
  );

  const spaceSpec = getColorSpaceSpec(inputSpace);
  const isLogMode = inputSpace !== 'rec709';
  const curveEdited = !isRgbCurvesIdentity(rgbCurves);
  const huesEdited = !isSixColorIdentity(sixColorHues);
  const filmLabActive = isPhotochemicalLabActive(photochemicalLab);
  const filmTexActive = isFilmTextureActive(filmTexture);

  // Stage 3: Subscribe to FFmpeg graded video export progress
  useEffect(() => {
    const unsub = window.electronAPI?.onVideoExportProgress?.((payload) => {
      setVideoExportPct(payload.percent);
      setVideoExportSpeed(payload.speed || '');
    });
    return () => {
      unsub?.();
    };
  }, []);

  const handleStartVideoExport = useCallback(
    async (opts: VideoExportOptions) => {
      if (!videoState?.filePath || !blueprint || !window.electronAPI?.exportGradedVideoFfmpeg) {
        onNotify?.('Carga un archivo de video local antes de exportar.', 'error');
        return;
      }
      setVideoExporting(true);
      setVideoExportPct(0);
      setVideoExportSpeed('');
      try {
        const masterLut65 = compileComposedPowerGradeLut({
          blueprint,
          config: pgConfig,
          refNodeLuts:
            refStill && (sourceMode === 'reference' || sourceMode === 'hybrid')
              ? compileReferenceNodeLuts({
                  sourceStill: cstNormalizedClip ?? blueprint.sourceStill,
                  targetStill: refStill,
                  strength: refMatchStrength,
                  baseSettings: baseLutSettings,
                  size: 65,
                  roi,
                  activeLookLut: sourceMode === 'hybrid' && !disabledNodes.looklut ? lookLut : null,
                  activeLookLutIntensity: lookLutIntensity,
                })
              : { curveLut: null, splitLut: null, huesLut: null },
          size: 65,
        });
        const baseVideoName = videoState.name.replace(/\.[^.]+$/, '');
        const safeName = `${baseVideoName}_INTENZA_Rec709`;
        const cubeText = serializeLut3DToCube(masterLut65, safeName, {
          ...baseLutSettings,
          cubeSize: 65,
        });
        const res = await window.electronAPI.exportGradedVideoFfmpeg({
          sourcePath: videoState.filePath,
          cubeText,
          defaultName: safeName,
          codec: opts.codec,
          container: opts.container,
          quality: opts.quality,
          bitrateMbps: opts.bitrateMbps,
          keepAudio: opts.keepAudio,
          trimStartSec: trimInSec ?? undefined,
          trimEndSec: trimOutSec ?? undefined,
        });
        if (res.canceled) {
          onNotify?.('Exportación de video cancelada.', 'info');
        } else if (res.ok && res.filePath) {
          setShowVideoExportModal(false);
          onNotify?.(`Video gradado exportado: ${res.filePath}`, 'success');
        } else {
          onNotify?.(res.error || 'No se pudo exportar el video.', 'error');
        }
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : 'Error exportando video.', 'error');
      } finally {
        setVideoExporting(false);
      }
    },
    [
      videoState,
      blueprint,
      pgConfig,
      refStill,
      sourceMode,
      cstNormalizedClip,
      refMatchStrength,
      baseLutSettings,
      roi,
      disabledNodes.looklut,
      lookLut,
      lookLutIntensity,
      onNotify,
    ]
  );

  const handleCancelVideoExport = useCallback(() => {
    void window.electronAPI?.cancelVideoExportFfmpeg?.();
  }, []);

  const handleOpenResolveValidation = useCallback(async () => {
    setShowResolveValModal(true);
    setResolveSuiteReport(runCameraLogAndCubePrecisionValidation());
    await refreshBridgeStatus();
  }, [refreshBridgeStatus]);

  const handleRunLiveResolveParity = useCallback(async () => {
    if (!clipStill || !liveComposedLut17 || !window.electronAPI?.exportDaVinciCurrentFrame) {
      setResolveParityError('No hay puente activo con DaVinci Resolve o falta clip cargado.');
      return;
    }
    setResolveParityLoading(true);
    setResolveParityError(null);
    try {
      const cap = await window.electronAPI.exportDaVinciCurrentFrame();
      if (!cap.ok || !cap.bytes) {
        setResolveParityError(cap.error || 'No se pudo capturar el fotograma actual de DaVinci Resolve.');
        return;
      }
      const resolveStill = await loadStillFromBytes({
        bytes: cap.bytes,
        name: 'DaVinci_Live_Frame.png',
        size: cap.bytes.byteLength,
      });

      // Render GradeSplit's own visor output on the exact same clip at matching 480px resolution
      const gsGraded = applyLut3DToStill(clipStill, liveComposedLut17, 480);
      const w = gsGraded.width;
      const h = gsGraded.height;

      const cGs = document.createElement('canvas');
      cGs.width = w;
      cGs.height = h;
      const ctxGs = cGs.getContext('2d', { willReadFrequently: true })!;
      ctxGs.drawImage(gsGraded.source, 0, 0, w, h);
      const gsData = ctxGs.getImageData(0, 0, w, h).data;

      const cRes = document.createElement('canvas');
      cRes.width = w;
      cRes.height = h;
      const ctxRes = cRes.getContext('2d', { willReadFrequently: true })!;
      ctxRes.drawImage(resolveStill.source, 0, 0, w, h);
      const resData = ctxRes.getImageData(0, 0, w, h).data;

      const report = compareGradeSplitVsResolveFrames(
        { data: gsData, width: w, height: h },
        { data: resData, width: w, height: h }
      );
      setResolveParityResult({
        report,
        gsPreviewUrl: cGs.toDataURL('image/jpeg', 0.9),
        resolvePreviewUrl: cRes.toDataURL('image/jpeg', 0.9),
        timecode: cap.timecode,
        version: cap.currentVersion,
      });
      setResolveValTab('parity');
      await refreshBridgeStatus();
    } catch (err) {
      setResolveParityError(err instanceof Error ? err.message : 'Error comparando visor vs Resolve.');
    } finally {
      setResolveParityLoading(false);
    }
  }, [clipStill, liveComposedLut17, refreshBridgeStatus]);

  const handleRunStageDiagnostics = useCallback(() => {
    if (!clipStill) return;
    const maxW = 320;
    const scale = Math.min(1, maxW / Math.max(1, clipStill.width));
    const w = Math.max(32, Math.round(clipStill.width * scale));
    const h = Math.max(24, Math.round(clipStill.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(clipStill.source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);

    const stages = runStageByStageDiagnostics({
      sourceRgba: { data: imgData.data, width: w, height: h },
      inputSpace,
      workingSpace,
      customCstLut,
      primary,
      photochemicalLab,
      hdrZones,
      toneCurve,
      sixColorHues,
      curveLut: !disabledNodes.curve ? refNodeLuts17.curveLut : null,
      splitLut: !disabledNodes.splittone ? refNodeLuts17.splitLut : null,
      huesLut: !disabledNodes.hues ? refNodeLuts17.huesLut : null,
      lookLut: !disabledNodes.looklut ? lookLut : null,
      lookLutIntensity,
      pipelineMode: 'clean_color_managed',
    });

    const outCanvas = document.createElement('canvas');
    outCanvas.width = w;
    outCanvas.height = h;
    const oCtx = outCanvas.getContext('2d')!;
    const enriched = stages.map((st) => {
      const id = new ImageData(new Uint8ClampedArray(st.displayRgba.data), w, h);
      oCtx.putImageData(id, 0, 0);
      return { ...st, previewUrl: outCanvas.toDataURL('image/jpeg', 0.88) };
    });
    setStageDiagResults(enriched);
  }, [
    clipStill,
    inputSpace,
    workingSpace,
    customCstLut,
    primary,
    photochemicalLab,
    hdrZones,
    toneCurve,
    sixColorHues,
    disabledNodes,
    refNodeLuts17,
    lookLut,
    lookLutIntensity,
  ]);

  const handleExportStageDiagPng = useCallback(() => {
    if (!stageDiagResults || stageDiagResults.length === 0) return;
    const w = stageDiagResults[0].displayRgba.width;
    const h = stageDiagResults[0].displayRgba.height;
    const cols = 5;
    const rows = 2;
    const padY = 34;
    const canvas = document.createElement('canvas');
    canvas.width = w * cols;
    canvas.height = (h + padY) * rows;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0e0e0e';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const tile = document.createElement('canvas');
    tile.width = w;
    tile.height = h;
    const tCtx = tile.getContext('2d')!;

    stageDiagResults.forEach((st, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = col * w;
      const y = row * (h + padY);
      tCtx.putImageData(new ImageData(new Uint8ClampedArray(st.displayRgba.data), w, h), 0, 0);
      ctx.drawImage(tile, x, y + padY);
      ctx.fillStyle = '#181818';
      ctx.fillRect(x, y, w, padY);
      ctx.fillStyle = st.metrics.fluorescentGreenYellowPct > 5 ? '#ff6b6b' : '#7ef2a6';
      ctx.font = '700 12px "JetBrains Mono", Consolas, monospace';
      ctx.fillText(st.label, x + 8, y + 14);
      ctx.fillStyle = '#b8b8b8';
      ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillText(
        `G/B:${st.metrics.gbRatio.toFixed(2)} · okB:${st.metrics.meanOkB.toFixed(3)} · Fluo:${st.metrics.fluorescentGreenYellowPct.toFixed(1)}% · Clip:${st.metrics.whiteClipPct.toFixed(1)}%`,
        x + 8,
        y + 28
      );
    });

    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `INTENZA_Color_Diagnostico_Etapas_AJ.png`;
    a.click();
  }, [stageDiagResults]);

  const handleExportMasterCube = useCallback(() => {
    if (!blueprint) return;
    const masterLut = compileComposedPowerGradeLut({
      blueprint,
      config: pgConfig,
      refNodeLuts:
        refStill && (sourceMode === 'reference' || sourceMode === 'hybrid')
          ? compileReferenceNodeLuts({
              sourceStill: cstNormalizedClip ?? blueprint.sourceStill,
              targetStill: refStill,
              strength: refMatchStrength,
              baseSettings: baseLutSettings,
              size: exportCubeSize,
              roi,
              activeLookLut: sourceMode === 'hybrid' && !disabledNodes.looklut ? lookLut : null,
              activeLookLutIntensity: lookLutIntensity,
            })
          : { curveLut: null, splitLut: null, huesLut: null },
      size: exportCubeSize,
    });
    const safeName =
      pgName.trim().replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_|_$/g, '') || 'PowerGrade_LUT';
    const cubeText = serializeLut3DToCube(masterLut, safeName, {
      ...baseLutSettings,
      cubeSize: exportCubeSize,
    });
    onSaveMasterCubeOnly({
      name: `${safeName}_${exportCubeSize}cube`,
      cubeText,
      directToDaVinci: Boolean(davinciLutDir),
    });
  }, [
    blueprint,
    pgConfig,
    refStill,
    sourceMode,
    cstNormalizedClip,
    refMatchStrength,
    baseLutSettings,
    exportCubeSize,
    roi,
    lookLut,
    lookLutIntensity,
    disabledNodes.looklut,
    pgName,
    davinciLutDir,
    onSaveMasterCubeOnly,
  ]);

  const compilePremiereCubeText = useCallback(
    (cubeSize: 33 | 65): string | null => {
      if (!blueprint) return null;
      const masterLut = compileComposedPowerGradeLut({
        blueprint,
        config: pgConfig,
        refNodeLuts:
          refStill && (sourceMode === 'reference' || sourceMode === 'hybrid')
            ? compileReferenceNodeLuts({
                sourceStill: cstNormalizedClip ?? blueprint.sourceStill,
                targetStill: refStill,
                strength: refMatchStrength,
                baseSettings: baseLutSettings,
                size: cubeSize,
                roi,
                activeLookLut: sourceMode === 'hybrid' && !disabledNodes.looklut ? lookLut : null,
                activeLookLutIntensity: lookLutIntensity,
              })
            : { curveLut: null, splitLut: null, huesLut: null },
        size: cubeSize,
      });
      const safeName =
        pgName.trim().replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_|_$/g, '') || 'INTENZA_Premiere_LUT';
      return serializeLut3DToCube(masterLut, safeName, {
        ...baseLutSettings,
        cubeSize,
      });
    },
    [
      blueprint,
      pgConfig,
      refStill,
      sourceMode,
      cstNormalizedClip,
      refMatchStrength,
      baseLutSettings,
      roi,
      lookLut,
      lookLutIntensity,
      disabledNodes.looklut,
      pgName,
    ]
  );

  const sortedRefCandidates = useMemo(() => {
    const merged: LoadedStill[] = [];
    const seen = new Set<string>();
    const addUnique = (list?: LoadedStill[]) => {
      if (!list) return;
      for (const s of list) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          merged.push(s);
        }
      }
    };
    addUnique(refLibrary);
    addUnique(gallery.filter((g) => /^REF_/i.test(g.name)));
    addUnique(gallery.filter((g) => !/^REF_/i.test(g.name)));
    return merged;
  }, [gallery, refLibrary]);

  // Semantic & Tonal Affinity Ranking across ALL 42+ references + user uploads!
  const refRankPool = useMemo(() => {
    // Prioritize actual reference library images (REF_* or user-loaded refs) over session shots if available
    const explicitRefs = sortedRefCandidates.filter(
      (s) => /^REF_/i.test(s.name) || Boolean(refLibrary?.some((r) => r.id === s.id))
    );
    return explicitRefs.length > 0 ? explicitRefs : sortedRefCandidates;
  }, [sortedRefCandidates, refLibrary]);
  const rankClip = cstNormalizedClip ?? clipStill;
  const rankProfilesReady = useSceneProfilesReady(
    useMemo(() => (rankClip ? [rankClip, ...refRankPool] : []), [rankClip, refRankPool])
  );
  const refAffinityRanking = useMemo(() => {
    if (!rankClip || refRankPool.length === 0 || !rankProfilesReady) return null;
    return rankReferencesForClip(rankClip, refRankPool);
  }, [rankClip, refRankPool, rankProfilesReady]);

  const refAffinityById = useMemo(() => {
    const map = new Map<string, RankedReferenceMatch>();
    if (refAffinityRanking) {
      for (const m of refAffinityRanking.matches) {
        map.set(m.still.id, m);
      }
    }
    return map;
  }, [refAffinityRanking]);

  // Honest "previsto" score: run the real quick reference match on the top 5, one per tick (non-blocking)
  useEffect(() => {
    setAchievableById({});
    const top = refAffinityRanking?.matches.slice(0, 5) ?? [];
    if (!clipStill || !cstNormalizedClip || top.length === 0) return;
    let cancelled = false;
    let i = 0;
    let t = 0;
    const step = () => {
      if (cancelled || i >= top.length) return;
      const m = top[i++];
      try {
        const pct = estimateAchievableMatch({ clipStill, cstNormalizedClip, refStill: m.still, baseConfig: pgConfig, baseLutSettings });
        setAchievableById((prev) => ({ ...prev, [m.still.id]: pct }));
      } catch {
        // estimate is advisory; a failure must not break the panel
      }
      t = window.setTimeout(step, 30);
    };
    t = window.setTimeout(step, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // pgConfig is read per clip/ranking on purpose: only its colour-space fields matter for the estimate
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refAffinityRanking, clipStill, cstNormalizedClip, inputSpace, workingSpace, customCstLut, baseLutSettings]);

  // Suggested reference = best predicted result among the top 5 (falls back to best affinity)
  const suggestedRef = useMemo(() => {
    const top = refAffinityRanking?.matches.slice(0, 5) ?? [];
    if (top.length === 0) return null;
    let best = top[0];
    for (const m of top) if ((achievableById[m.still.id] ?? -1) > (achievableById[best.still.id] ?? -1)) best = m;
    return best;
  }, [refAffinityRanking, achievableById]);

  const displayedRefGrid = useMemo(() => {
    if (refSortMode === 'affinity' && refAffinityRanking) {
      const rankedIds = new Set(refAffinityRanking.matches.map((m) => m.still.id));
      const extras = sortedRefCandidates.filter((s) => !rankedIds.has(s.id));
      return [...refAffinityRanking.matches.map((m) => m.still), ...extras];
    }
    return sortedRefCandidates;
  }, [refSortMode, refAffinityRanking, sortedRefCandidates]);

  // Official camera conversion LUT (Log -> Rec.709) for the active profile, linkable on Node 01 CST.
  // Used to be DJI-only, so Sony S-Log3 clips never offered "Sony S-Log3 to REC709 - S-Gamut3.Cine".
  const officialCameraLut = useMemo(() => {
    if (!library) return null;
    const patterns: Partial<Record<InputColorSpaceId, { brand: string; all: RegExp[]; not?: RegExp }>> = {
      dlog_m: { brand: 'DJI', all: [/dji/i, /d-?log\s*m/i, /709/i] },
      dlog: { brand: 'DJI', all: [/dji/i, /d-?log(?!\s*m)/i, /709/i] },
      // our slog3 is S-Gamut3.Cine: never pick plain S-Gamut3, nor SLog2-709 (not standard Rec.709 output)
      slog3: { brand: 'Sony', all: [/s-?log\s*3/i, /709/i], not: /(s-?gamut3(?![.\s_-]*cine)|slog2-709)/i },
      vlog: { brand: 'Panasonic', all: [/v-?log/i, /709/i] },
      clog3: { brand: 'Canon', all: [/c-?log\s*3/i, /709/i] },
      logc3: { brand: 'ARRI', all: [/log-?c(?!\s*4)/i, /709/i] },
      logc4: { brand: 'ARRI', all: [/log-?c\s*4/i, /709/i] },
      bmdfilm5: { brand: 'Blackmagic', all: [/(gen\s*5|film\s*gen5|bmdfilm)/i, /709/i] },
      applelog: { brand: 'Apple', all: [/apple\s*log/i, /709/i] },
      redlog3g10: { brand: 'RED', all: [/log3g10/i, /709/i] },
    };
    const pat = patterns[inputSpace];
    if (!pat) return null;
    // technical conversion only: skip creative overlays / looks / film emulations
    const creative = /(overlay|lbs|kodak|fuji|film|2383|3513|look|creative|teal|orange)/i;
    const hits = library.items.filter(
      (it) => pat.all.every((re) => re.test(it.name)) && !creative.test(it.name) && !(pat.not && pat.not.test(it.name))
    );
    if (hits.length === 0) return null;
    // prefer the plain brand conversion ("Sony S-Log3 to REC709 - Sony S-Gamut3.Cine") and shortest name
    hits.sort((a, b) => Number(!new RegExp(pat.brand, 'i').test(b.name)) - Number(!new RegExp(pat.brand, 'i').test(a.name)) || a.name.length - b.name.length);
    return { brand: pat.brand, item: hits[0] };
  }, [library, inputSpace]);

  const handleStageDrop = useCallback(
    async (files: File[]) => {
      const videoFile = files.find(
        (f) => /\.(mp4|mov|mxf|mkv|webm|m4v|avi|mts)$/i.test(f.name) || f.type.startsWith('video/')
      );
      if (videoFile) {
        manualClipRef.current = true;
        setVideoFrameStill(null);
        const nativePath =
          window.electronAPI?.getPathForFile?.(videoFile) ||
          (videoFile as File & { path?: string }).path;
        if (nativePath && window.electronAPI?.probeVideoFfmpeg) {
          const probe = await window.electronAPI.probeVideoFfmpeg(nativePath);
          setTrimInSec(null);
          setTrimOutSec(null);
          registerVideoInBin(nativePath, videoFile.name, probe.duration);
          const useFfmpeg = Boolean(probe.isProFormat || /\.(mxf|mkv|avi|mts)$/i.test(videoFile.name));
          const mediaUrl = `gradesplit-media://local?path=${encodeURIComponent(nativePath)}`;
          setVideoState((prev) => {
            if (prev?.isBlobUrl) URL.revokeObjectURL(prev.src);
            return {
              name: videoFile.name,
              filePath: nativePath,
              src: mediaUrl,
              isBlobUrl: false,
              duration: probe.duration ?? 0,
              currentTime: Math.min(0.5, (probe.duration ?? 1) * 0.1),
              playing: false,
              useFfmpeg,
              codecLabel: [probe.codec?.toUpperCase(), probe.pixFmt].filter(Boolean).join(' · ') || undefined,
              detectedCamera: probe.detectedCamera,
              detectedInputSpace: probe.detectedInputSpace as InputColorSpaceId | undefined,
              cameraLutHint: probe.cameraLutHint,
            };
          });
          if (useFfmpeg) {
            await extractFfmpegFrame(nativePath, videoFile.name, Math.min(0.5, (probe.duration ?? 1) * 0.1));
          }
          return;
        }
        const url = URL.createObjectURL(videoFile);
        const camFromName = detectCameraFromFilename(videoFile.name);
        setVideoState((prev) => {
          if (prev?.isBlobUrl) URL.revokeObjectURL(prev.src);
          return {
            name: videoFile.name,
            src: url,
            isBlobUrl: true,
            duration: 0,
            currentTime: 0,
            playing: false,
            useFfmpeg: false,
            detectedCamera: camFromName?.detectedCamera,
            detectedInputSpace: camFromName?.detectedInputSpace,
            cameraLutHint: camFromName?.cameraLutHint,
          };
        });
        return;
      }
      onDropFilesAsClip(files);
    },
    [extractFfmpegFrame, onDropFilesAsClip]
  );

  // Handle video dropped anywhere else in the app (redirected here from App.tsx)
  const lastPendingDropNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!pendingVideoDrop || pendingVideoDrop.nonce === lastPendingDropNonceRef.current) return;
    lastPendingDropNonceRef.current = pendingVideoDrop.nonce;
    void handleStageDrop([pendingVideoDrop.file]);
  }, [pendingVideoDrop, handleStageDrop]);

  // Handle clip pushed in real time from Adobe Premiere Pro CEP extension!
  const lastPendingPremiereNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!pendingPremiereClip || pendingPremiereClip.nonce === lastPendingPremiereNonceRef.current) return;
    lastPendingPremiereNonceRef.current = pendingPremiereClip.nonce;
    manualClipRef.current = true;
    void loadDaVinciClipByPath(pendingPremiereClip.filePath, pendingPremiereClip.playheadSec);
    onNotify?.(`Clip recibido desde Adobe Premiere Pro.`, 'success');
  }, [pendingPremiereClip, loadDaVinciClipByPath, onNotify]);

  // Fast 60 FPS preview proxy playback for 10-bit / ProRes / C-Log3 / XAVC clips in Pro FFmpeg mode!
  const autoPlayAfterProxyRef = useRef(false);
  const handlePlayProVideoProxy = useCallback(async () => {
    if (!videoState?.filePath || !window.electronAPI?.buildVideoPreviewProxy) return;
    if (videoState.proxyBuilding) return;
    const fp = videoState.filePath;
    const targetSec = videoState.currentTime || 0;
    setVideoState((prev) => (prev && prev.filePath === fp ? { ...prev, proxyBuilding: true } : prev));
    onNotify?.('Preparando proxy fluido 720p para reproducción en tiempo real…', 'info');
    try {
      const res = await window.electronAPI.buildVideoPreviewProxy(fp);
      if (!res.ok || !res.mediaUrl) {
        onNotify?.(res.error || 'No se pudo generar el proxy de reproducción.', 'error');
        setVideoState((prev) => (prev && prev.filePath === fp ? { ...prev, proxyBuilding: false } : prev));
        return;
      }
      pendingSeekSecRef.current = targetSec;
      autoPlayAfterProxyRef.current = true;
      setVideoState((prev) =>
        prev && prev.filePath === fp
          ? {
              ...prev,
              src: res.mediaUrl!,
              useFfmpeg: false,
              proxyBuilding: false,
              isProxyPlayback: true,
              playing: false,
            }
          : prev
      );
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Error generando proxy.', 'error');
      setVideoState((prev) => (prev && prev.filePath === fp ? { ...prev, proxyBuilding: false } : prev));
    }
  }, [videoState?.filePath, videoState?.currentTime, videoState?.proxyBuilding, onNotify]);

  const hiddenVideoElement =
    videoState && !videoState.useFfmpeg ? (
      <video
        key={videoState.src}
        ref={videoElRef}
        src={videoState.src}
        crossOrigin="anonymous"
        muted={videoMuted}
        playsInline
        preload="auto"
        style={{
          position: 'fixed',
          width: 2,
          height: 2,
          opacity: 0.001,
          pointerEvents: 'none',
          left: 0,
          top: 0,
          zIndex: -1,
        }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          const dur = v.duration || 0;
          setVideoState((prev) => (prev ? { ...prev, duration: dur || prev.duration } : prev));
          const target =
            pendingSeekSecRef.current !== null
              ? Math.max(0, dur > 0 ? Math.min(dur - 0.05, pendingSeekSecRef.current) : pendingSeekSecRef.current)
              : Math.min(0.5, (dur || 1) * 0.1);
          pendingSeekSecRef.current = null;
          if (Math.abs(v.currentTime - target) > 0.02) {
            v.currentTime = target;
          } else {
            captureCurrentVideoFrame();
          }
        }}
        onError={() => {
          if (videoState.filePath) {
            setVideoState((prev) => (prev ? { ...prev, useFfmpeg: true, playing: false } : prev));
            void extractFfmpegFrame(videoState.filePath, videoState.name, videoState.currentTime);
          } else {
            onNotify?.(`No se pudo reproducir "${videoState.name}". Ábrelo con el botón "Cargar video".`, 'error');
          }
        }}
        onSeeked={() => {
          captureCurrentVideoFrame();
          if (autoPlayAfterProxyRef.current && videoElRef.current) {
            autoPlayAfterProxyRef.current = false;
            videoElRef.current.play().then(() => {
              setVideoState((prev) => (prev ? { ...prev, playing: true } : prev));
            }).catch(() => {});
          }
        }}
        onLoadedData={() => {
          captureCurrentVideoFrame();
          if (autoPlayAfterProxyRef.current && videoElRef.current) {
            autoPlayAfterProxyRef.current = false;
            videoElRef.current.play().then(() => {
              setVideoState((prev) => (prev ? { ...prev, playing: true } : prev));
            }).catch(() => {});
          }
        }}
        onCanPlay={() => {
          if (!videoFrameStill) captureCurrentVideoFrame();
        }}
        onEnded={() => setVideoState((prev) => (prev ? { ...prev, playing: false } : prev))}
      />
    ) : null;

  const premiereModalElement = (
    <PremiereExportModal
      open={showPremiereModal}
      defaultName={pgName || 'INTENZA_Look'}
      hasActiveGrade={Boolean(clipStill && blueprint)}
      hasSpatialOptics={filmTexActive}
      lumetriSliders={{
        exposure: Number(primary.exposure.toFixed(2)),
        contrast: Math.round(primary.contrast * 100),
        highlights: Math.round((primary.highlights ?? 0) * 100),
        shadows: Math.round((primary.shadows ?? 0) * 100),
        temperature: Math.round(primary.temp * 100),
        tint: Math.round(primary.tint * 100),
        saturation: Math.round(100 + primary.saturation * 100),
      }}
      compileCubeText={compilePremiereCubeText}
      onLoadVideoByPath={(fp) => {
        manualClipRef.current = true;
        setShowPremiereModal(false);
        void loadDaVinciClipByPath(fp);
      }}
      onOpenVideoDialog={() => {
        setShowPremiereModal(false);
        void handleOpenVideoDialog();
      }}
      onClose={() => setShowPremiereModal(false)}
      onNotify={onNotify}
    />
  );

  if (!clipStill || !blueprint) {
    return (
      <div
        className="pg-studio-empty"
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDrop={(e) => {
          e.preventDefault();
          const files = Array.from(e.dataTransfer.files);
          if (files.length > 0) void handleStageDrop(files);
        }}
      >
        {hiddenVideoElement}
        {premiereModalElement}
        <GitBranch size={28} style={{ color: 'var(--accent)' }} />
        <h3>PowerGrade &amp; Photochemical Studio</h3>
        {videoState ? (
          <p style={{ color: 'var(--intenza-yellow)' }}>
            Decodificando video: <strong>{videoState.name}</strong>…
          </p>
        ) : (
          <p>Arrastra o carga una foto o video (MP4, MOV, ProRes, MXF, 10-bit), o jala un clip directamente desde Adobe Premiere Pro o DaVinci Resolve.</p>
        )}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button className="btn btn-primary" onClick={handleOpenVideoDialog}>
            <Film size={14} /> Cargar video Pro / MP4
          </button>
          <button className="btn" onClick={onLoadFileAsClip}>
            <ImagePlus size={14} /> Cargar imagen
          </button>
          <button
            className="btn"
            style={{ borderColor: 'rgba(167, 139, 250, 0.45)', color: '#d6c4ff' }}
            onClick={() => setShowPremiereModal(true)}
          >
            <Film size={14} /> Adobe Premiere Pro
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={pgShellRef}
      className={`pg-studio ${focusMode ? 'focus-mode' : ''}`}
      style={
        !focusMode
          ? ({
              '--pg-left-w': `${panelWidths.left}px`,
              '--pg-right-w': `${panelWidths.right}px`,
            } as React.CSSProperties)
          : undefined
      }
    >
      {!focusMode && (
        <>
          <div
            className={`pg-col-resizer ${resizingCol === 'left' ? 'dragging' : ''}`}
            style={{ left: panelWidths.left - 3 }}
            onPointerDown={(e) => {
              e.preventDefault();
              setResizingCol('left');
            }}
            title="Arrastra para ajustar el ancho del panel izquierdo"
          />
          <div
            className={`pg-col-resizer ${resizingCol === 'right' ? 'dragging' : ''}`}
            style={{ right: panelWidths.right - 3 }}
            onPointerDown={(e) => {
              e.preventDefault();
              setResizingCol('right');
            }}
            title="Arrastra para ajustar el ancho del panel derecho"
          />
        </>
      )}
      {/* Hidden JSON Preset Importer */}
      <input
        ref={presetImportRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) {
            try {
              const arr = safeJsonParse<SavedPowerGradePreset[]>(await f.text(), 4 * 1024 * 1024);
              if (Array.isArray(arr)) {
                persistSavedPgs([...arr, ...savedPgs].slice(0, 50));
                setShowSavedPgs(true);
              }
            } catch {
              // ignore invalid JSON
            }
          }
          e.target.value = '';
        }}
      />

      {/* Hidden HTML5 Video element */}
      {hiddenVideoElement}

      {/* LEFT COLUMN: Source Mode + Reference, Top-5 Recommender, Local PC LUTs & Presets */}
      <aside className="pg-left">
        <div className="pg-left-header">
          <div className="seg-group" style={{ width: '100%' }}>
            <button
              className={`seg-btn ${sourceMode === 'reference' ? 'active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setSourceMode('reference')}
            >
              Imitar Ref
            </button>
            <button
              className={`seg-btn ${sourceMode === 'lut-pack' ? 'active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setSourceMode('lut-pack')}
            >
              LUTs PC
            </button>
            <button
              className={`seg-btn ${sourceMode === 'hybrid' ? 'active' : ''}`}
              style={{ flex: 1 }}
              onClick={() => setSourceMode('hybrid')}
            >
              Híbrido
            </button>
          </div>
        </div>

        <div className="pg-left-scroll">
          {/* Ultra-Simple Drag & Drop Reference Picker + Intelligent Top References Matcher */}
          {(sourceMode === 'reference' || sourceMode === 'hybrid') && (
            <div className="pg-section">
              <div className="pg-sec-head">
                <span>Referencia</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {onLoadRefFolder && (
                    <button
                      className="text-link"
                      onClick={onLoadRefFolder}
                      title="Cargar o recargar una carpeta completa de imágenes de referencia"
                    >
                      <FolderOpen size={11} style={{ verticalAlign: -1 }} /> Carpeta
                    </button>
                  )}
                  <button className="text-link" onClick={onLoadFileAsRef}>
                    + Subir
                  </button>
                </div>
              </div>

              <div
                className={`pg-ref-drop ${refDragOver ? 'drag-over' : ''}`}
                onClick={onLoadFileAsRef}
                onDragOver={(e) => {
                  e.preventDefault();
                  setRefDragOver(true);
                }}
                onDragLeave={() => setRefDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setRefDragOver(false);
                  const files = Array.from(e.dataTransfer.files);
                  if (files.length > 0) onDropFilesAsRef(files);
                }}
              >
                {refStill ? (
                  <>
                    <img src={refStill.thumbUrl} alt={refStill.name} />
                    <div className="pg-ref-drop-overlay">
                      <ImagePlus size={13} />
                      <span>Cambiar referencia</span>
                    </div>
                  </>
                ) : (
                  <div className="pg-ref-drop-empty">
                    <ImagePlus size={18} />
                    <span>Arrastra o haz clic aquí</span>
                    <small>PNG, JPG, WebP o TIFF</small>
                  </div>
                )}
              </div>

              {/* 1-Click Auto-Match Actions (Best Detected Ref or Selected Ref) */}
              {refAffinityRanking && refAffinityRanking.matches.length > 0 && (
                <div className="pg-top5-box" style={{ marginTop: 6 }}>
                  <div className="pg-sec-head" style={{ marginBottom: 4 }}>
                    <span title={`Escena: ${refAffinityRanking.clipScene.sceneTag}`}>Sugeridas</span>
                  </div>

                  <button
                    className="btn btn-primary btn-sm"
                    style={{ width: '100%', fontSize: 11, padding: '6px 8px', marginBottom: 6 }}
                    disabled={isOptimizing}
                    onClick={() => handleAutoOptimizeAbove80(refStill ?? (suggestedRef ?? refAffinityRanking.matches[0]).still)}
                    title="Iguala el clip a la referencia activa. Sin referencia activa usa la sugerida (mejor parecido previsto)."
                  >
                    <Wand2 size={12} />
                    {isOptimizing ? optimizeStatus || 'Igualando…' : refStill ? 'Auto-Match con la referencia activa' : 'Auto-Match con la sugerida'}
                  </button>

                  <div className="pg-top5-list">
                    {refAffinityRanking.matches.slice(0, 3).map((m, idx) => (
                      <div
                        key={m.still.id}
                        className={`pg-top5-row ${refStill?.id === m.still.id ? 'active' : ''}`}
                        onClick={() => setRefId(m.still.id)}
                        style={{ cursor: 'pointer', ['--i' as string]: idx } as React.CSSProperties}
                        title={`${m.still.name}\n${m.lightLabel} · ${m.sceneTag} · ${m.moodTag}\nAfinidad ${m.affinityPct}% · ${m.matchReason}${m.limits.length ? `\n\nLímites:\n- ${m.limits.join('\n- ')}` : ''}\n\nEl % es el parecido previsto con el match rápido real; el Auto-Match completo suele sumar unos puntos.`}
                      >
                        <img src={m.still.thumbUrl} alt={m.still.name} className="pg-top5-thumb" />
                        <div className="pg-top5-info">
                          <span className="pg-top5-name">
                            #{idx + 1} {m.lightLabel}
                            {suggestedRef?.still.id === m.still.id && achievableById[m.still.id] != null ? ' · Sugerida' : ''}
                          </span>
                          <span className="pg-top5-sub" title={m.limits[0] ?? m.matchReason}>
                            {m.limits[0] && <AlertTriangle size={10} />}
                            {m.limits[0] && refStill?.id === m.still.id ? m.limits[0] : m.sceneTag}
                          </span>
                        </div>
                        <strong
                          className="pg-top5-score"
                          style={{
                            color:
                              (achievableById[m.still.id] ?? 0) >= 80
                                ? 'var(--success)'
                                : (achievableById[m.still.id] ?? 0) >= 68
                                  ? 'var(--accent)'
                                  : 'var(--text-secondary)',
                          }}
                        >
                          {achievableById[m.still.id] != null ? `${achievableById[m.still.id]}%` : '…'}
                        </strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {displayedRefGrid.length > 0 && (
                <details className="pg-disclosure">
                <summary>Todas ({displayedRefGrid.length})</summary>
                <div className="pg-ref-strip" style={{ maxHeight: 168, overflowY: 'auto', flexWrap: 'wrap', marginTop: 6 }}>
                  {displayedRefGrid.map((st) => {
                    const aff = refAffinityById.get(st.id);
                    return (
                      <button
                        key={st.id}
                        className={`pg-ref-mini ${refStill?.id === st.id ? 'active' : ''}`}
                        onClick={() => setRefId(st.id)}
                        title={
                          aff
                            ? `${st.name} · ${aff.affinityPct}% afinidad (${aff.sceneTag})\n${aff.matchReason}`
                            : st.name
                        }
                      >
                        <img src={st.thumbUrl} alt={st.name} />
                        {/* no % here: the rows above show the predicted %, a second number per ref confused */}
                        {!aff && /^REF_/i.test(st.name) && <span className="pg-ref-mini-tag">REF</span>}
                      </button>
                    );
                  })}
                </div>
                </details>
              )}

              {refStill && (
                <>
                  <details className="pg-disclosure">
                  <summary>Más</summary>
                  <div className="slider-row" style={{ marginTop: 4 }}>
                    <div className="slider-head">
                      <span>Fuerza de imitación</span>
                      <span className="slider-val">{Math.round(refMatchStrength * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      className="range-input"
                      min={10}
                      max={100}
                      value={Math.round(refMatchStrength * 100)}
                      onChange={(e) => setRefMatchStrength(Number(e.target.value) / 100)}
                    />
                  </div>

                  {library && library.uniqueCount > 0 && (
                    <button className="btn btn-sm pg-smart-btn" onClick={handleRunSmartLutRecommender}>
                      <Wand2 size={12} />
                      {recProgress
                        ? `Analizando LUTs (${recProgress.done}/${recProgress.total})…`
                        : 'Buscar Top 5 LUTs para esta Ref'}
                    </button>
                  )}
                  </details>

                  {topMatches.length > 0 && (
                    <div className="pg-top5-box">
                      <div className="pg-sec-head">
                        <span style={{ color: 'var(--accent)' }}>Top 5 LUTs de tu PC</span>
                        <button className="text-link" onClick={() => setTopMatches([])}>
                          Ocultar
                        </button>
                      </div>
                      <div className="pg-top5-list">
                        {topMatches.map((m, idx) => (
                          <button
                            key={m.item.id}
                            className={`pg-top5-row ${lookLutItem?.id === m.item.id ? 'active' : ''}`}
                            onClick={() => handleSelectLookLut(m.item, m.recommendedIntensity)}
                          >
                            <img src={m.thumbUrl} alt={m.item.name} className="pg-top5-thumb" />
                            <div className="pg-top5-info">
                              <span className="pg-top5-name">
                                #{idx + 1} {m.item.name}
                              </span>
                              <span className="pg-top5-sub">
                                {m.item.pack} · {Math.round(m.recommendedIntensity * 100)}%
                              </span>
                            </div>
                            <strong className="pg-top5-score">{m.score}%</strong>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Local PC LUT Packs Browser with ★ Favorites */}
          {(sourceMode === 'lut-pack' || sourceMode === 'hybrid') && (
            <div className="pg-section" style={{ flex: 1 }}>
              <div className="pg-sec-head">
                <span>
                  LUTs en tu PC {library ? `(${library.uniqueCount})` : isScanningLuts ? '…' : ''}
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="text-link" onClick={handleBrowseExternalCube}>
                    .cube
                  </button>
                  <button className="text-link" onClick={handleAddExtraLutFolder}>
                    <FolderPlus size={11} style={{ verticalAlign: -1 }} /> Carpeta
                  </button>
                </div>
              </div>

              <div className="pg-cat-pills">
                {(
                  [
                    ['favs', `★ ${favLutIds.length}`],
                    ['film', 'Film'],
                    ['creative', 'Creativos'],
                    ['igualar', 'IGUALAR'],
                    ['conversion', 'Log→709'],
                    ['all', 'Todos'],
                  ] as const
                ).map(([cat, lbl]) => (
                  <button
                    key={cat}
                    className={`pg-cat-pill ${catFilter === cat ? 'active' : ''}`}
                    onClick={() => {
                      setCatFilter(cat);
                      setSelectedPack('ALL');
                      setVisibleCount(16);
                    }}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {catFilter !== 'favs' && (
                <select
                  className="select-input"
                  value={selectedPack}
                  onChange={(e) => {
                    setSelectedPack(e.target.value);
                    setVisibleCount(16);
                  }}
                >
                  <option value="ALL">Todos los paquetes ({filteredLuts.length} LUTs)</option>
                  {availablePacks.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({p.count})
                    </option>
                  ))}
                </select>
              )}

              <div className="pg-search-wrap">
                <Search size={12} className="pg-search-icon" />
                <input
                  type="text"
                  className="text-input pg-search-input"
                  placeholder="Buscar Kodak, Fuji, 2383, DJI…"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setVisibleCount(16);
                  }}
                />
                {searchQuery && (
                  <button className="pg-search-clear" onClick={() => setSearchQuery('')}>
                    <X size={11} />
                  </button>
                )}
              </div>

              {isScanningLuts ? (
                <div className="pg-lut-empty">Buscando LUTs instalados…</div>
              ) : visibleLuts.length === 0 ? (
                <div className="pg-lut-empty">
                  {catFilter === 'favs'
                    ? 'Aún no marcas LUTs con ★.'
                    : 'No se encontraron LUTs con ese filtro.'}
                </div>
              ) : (
                <>
                  <div className="pg-lut-grid">
                    {visibleLuts.map((item) => {
                      const isActive = lookLutItem?.id === item.id;
                      const isFav = favLutIds.includes(item.id);
                      const thumb = thumbUrls[item.id];
                      return (
                        <div
                          key={item.id}
                          className={`pg-lut-card ${isActive ? 'active' : ''}`}
                          onClick={() => handleSelectLookLut(item)}
                          title={`${item.name}\nPaquete: ${item.pack}`}
                        >
                          <div className="pg-lut-thumb">
                            {thumb ? (
                              <img src={thumb} alt={item.name} />
                            ) : (
                              <img src={clipStill.thumbUrl} alt={item.name} style={{ opacity: 0.45 }} />
                            )}
                            <span className="pg-lut-space-tag">{item.spaceTag}</span>
                            <button
                              className={`pg-lut-star ${isFav ? 'on' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFavoriteLut(item.id);
                              }}
                            >
                              <Star size={10} fill={isFav ? 'currentColor' : 'none'} />
                            </button>
                            {isActive && (
                              <span className="pg-lut-active-badge">
                                <Check size={10} />
                              </span>
                            )}
                          </div>
                          <span className="pg-lut-name">{item.name}</span>
                        </div>
                      );
                    })}
                  </div>

                  {filteredLuts.length > visibleCount && (
                    <button
                      className="btn btn-sm"
                      style={{ width: '100%', marginTop: 8 }}
                      onClick={() => setVisibleCount((c) => c + 16)}
                    >
                      Ver más LUTs ({filteredLuts.length - visibleCount} restantes)
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Presets Manager Drawer (Save / Duplicate / Import / Export JSON) */}
        <div className="pg-saved-bar">
          <button className="pg-saved-toggle" onClick={() => setShowSavedPgs((v) => !v)}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Bookmark size={12} style={{ color: 'var(--accent)' }} />
              Mis Presets / PowerGrades ({savedPgs.length})
            </span>
            <ChevronDown size={12} style={{ transform: showSavedPgs ? 'rotate(180deg)' : 'none' }} />
          </button>

          {showSavedPgs && (
            <div className="pg-saved-list">
              <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={handleSaveCurrentPgPreset}>
                  <BookmarkPlus size={11} /> Guardar
                </button>
                <button
                  className="btn btn-sm btn-icon"
                  onClick={() => presetImportRef.current?.click()}
                  title="Importar presets (.json)"
                >
                  <Upload size={11} />
                </button>
                <button
                  className="btn btn-sm btn-icon"
                  disabled={savedPgs.length === 0}
                  onClick={handleExportPresetsJson}
                  title="Exportar presets (.json)"
                >
                  <Download size={11} />
                </button>
                {savedPgs.length >= 2 && (
                  <button
                    className={`btn btn-sm ${showPgCompare ? 'btn-active' : ''}`}
                    style={{ padding: '2px 6px', fontSize: 10 }}
                    onClick={() => setShowPgCompare((v) => !v)}
                    title="Comparar 2 PowerGrades guardados lado a lado"
                  >
                    Comparar
                  </button>
                )}
              </div>
              {showPgCompare && savedPgs.length >= 2 && (
                <div
                  style={{
                    padding: '6px 8px',
                    marginBottom: 6,
                    borderRadius: 6,
                    border: '1px solid rgba(255, 196, 0, 0.28)',
                    background: 'rgba(255, 196, 0, 0.05)',
                    fontSize: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5,
                  }}
                >
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                    <select
                      className="select-input"
                      style={{ fontSize: 10, padding: '2px 4px' }}
                      value={comparePgAId || savedPgs[0]?.id || ''}
                      onChange={(e) => setComparePgAId(e.target.value)}
                    >
                      {savedPgs.map((pg) => (
                        <option key={pg.id} value={pg.id}>
                          {pg.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="select-input"
                      style={{ fontSize: 10, padding: '2px 4px' }}
                      value={comparePgBId || savedPgs[1]?.id || ''}
                      onChange={(e) => setComparePgBId(e.target.value)}
                    >
                      {savedPgs.map((pg) => (
                        <option key={pg.id} value={pg.id}>
                          {pg.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {pgPairComparison && (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ color: 'var(--text-muted)' }}>Similitud PowerGrade:</span>
                        <strong style={{ color: '#FFC400', fontFamily: 'var(--font-mono)' }}>
                          {pgPairComparison.similarityScore}%
                        </strong>
                      </div>
                      <div style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: 9.5 }}>
                        ΔTemp {pgPairComparison.warmthDelta >= 0 ? '+' : ''}{pgPairComparison.warmthDelta} ·
                        ΔCon {pgPairComparison.contrastDelta >= 0 ? '+' : ''}{pgPairComparison.contrastDelta} ·
                        ΔSat {pgPairComparison.saturationDelta >= 0 ? '+' : ''}{pgPairComparison.saturationDelta} ·
                        ΔEV {pgPairComparison.exposureDelta >= 0 ? '+' : ''}{pgPairComparison.exposureDelta}
                      </div>
                      <div style={{ color: 'var(--text-muted)', lineHeight: 1.35 }}>
                        {pgPairComparison.differences[0]}
                      </div>
                    </>
                  )}
                </div>
              )}
              {pgIntelligence.ordered.map((p) => {
                const intel = pgIntelligence.byId.get(p.id);
                return (
                <div className="pg-saved-item" key={p.id} title={intel ? `${intel.traits.join(' · ')} — ${intel.diff}` : p.name}>
                  <button className="pg-saved-name" onClick={() => handleLoadSavedPgPreset(p)}>
                    <span>{p.name}</span>
                    {intel?.score !== null && intel?.score !== undefined && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 9.5,
                          fontFamily: 'var(--font-mono)',
                          color: intel.score >= 78 ? '#7DBB91' : intel.score >= 60 ? '#FFC400' : 'var(--text-muted)',
                        }}
                      >
                        {intel.score}%
                      </span>
                    )}
                  </button>
                  <button
                    className="btn btn-ghost btn-icon"
                    style={{ padding: 3 }}
                    onClick={() => handleDuplicateSavedPg(p)}
                    title="Duplicar"
                  >
                    <Copy size={10} />
                  </button>
                  <button
                    className="btn btn-ghost btn-icon"
                    style={{ padding: 3 }}
                    onClick={() => persistSavedPgs(savedPgs.filter((x) => x.id !== p.id))}
                    title="Eliminar"
                  >
                    <Trash2 size={10} />
                  </button>
                </div>
                );
              })}
            </div>
          )}
        </div>
      </aside>

      {/* CENTER STAGE */}
      <section className="pg-center">
        <div className="pg-stage-bar">
          <div className="pg-stage-file">
            <select
              className="select-input pg-file-select"
              value={videoState ? '__video__' : clipStill.id}
              onChange={(e) => {
                if (e.target.value !== '__video__') {
                  handleCloseVideo();
                  setClipId(e.target.value);
                }
              }}
            >
              {videoState && <option value="__video__">🎬 {videoState.name}</option>}
              {gallery.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <button className="btn btn-sm" onClick={onLoadFileAsClip} title="Cargar imagen">
              <ImagePlus size={12} />
            </button>
            <button
              className={`btn btn-sm ${videoState ? 'btn-active' : ''}`}
              onClick={handleOpenVideoDialog}
              title="Cargar video (MP4, MOV, ProRes, MXF, 10-bit)"
            >
              <Film size={12} /> Video
            </button>
          </div>

          <div className="seg-group">
            <button
              className={`seg-btn ${compareView === 'before-after' ? 'active' : ''}`}
              onClick={() => setCompareView('before-after')}
            >
              Antes | Después
            </button>
            {refStill && (
              <button
                className={`seg-btn ${compareView === 'ref-after' ? 'active' : ''}`}
                onClick={() => setCompareView('ref-after')}
              >
                Ref | Después
              </button>
            )}
            <button
              className={`seg-btn ${compareView === 'after-only' ? 'active' : ''}`}
              onClick={() => setCompareView('after-only')}
            >
              Resultado
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div className="pg-abc-group">
              {(['A', 'B', 'C'] as const).map((slot) => (
                <button
                  key={slot}
                  className={`pg-abc-btn ${lookSlots[slot] ? 'filled' : ''} ${activeLookSlot === slot ? 'active' : ''}`}
                  onClick={(e) => handleClickLookSlot(slot, e.shiftKey)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    saveLookSlot(slot);
                  }}
                  title={`Look ${slot} (Clic: guardar/cargar · Clic derecho: sobrescribir)`}
                >
                  {slot}
                </button>
              ))}
            </div>

            {liveScorecard && rightTab !== 'match' && (
              <button
                className="pg-live-match-btn"
                onClick={() => setRightTab('match')}
                title="Ver Forense de Referencia y Auto-Igualar >80%"
              >
                <strong style={{ color: liveScorecard.after >= 80 ? 'var(--success)' : 'var(--accent)' }}>
                  {liveScorecard.after}%
                </strong>
              </button>
            )}

            <button
              className={`btn btn-sm ${showTools ? 'btn-active' : ''}`}
              onClick={() => setShowTools((v) => !v)}
              title="Herramientas de diagnóstico (validar Resolve, etapas A–J, validación científica)"
              aria-pressed={showTools}
            >
              <Wrench size={12} />
            </button>

            {(showTools || (bridgeStatus?.conflicts?.length ?? 0) > 0) && (
            <button
              className="btn btn-sm"
              onClick={handleOpenResolveValidation}
              style={{
                borderColor: (bridgeStatus?.conflicts?.length ?? 0) > 0 ? '#e05a63' : undefined,
                color: (bridgeStatus?.conflicts?.length ?? 0) > 0 ? '#ff8b92' : undefined,
              }}
              title="Color Fidelity & Resolve Validation: lee Color Management, detecta doble CST y compara visor vs DaVinci"
            >
              Validar Resolve{(bridgeStatus?.conflicts?.length ?? 0) > 0 ? ` (${bridgeStatus?.conflicts?.length})` : ''}
            </button>
            )}

            {showTools && (
            <>
            <button
              className="btn btn-sm"
              onClick={handleRunStageDiagnostics}
              title="Diagnóstico por etapas A–J (aisla Input CST, CDL, Film, Look y Output)"
            >
              A–J
            </button>

            <button
              className="btn btn-sm"
              onClick={() => {
                if (liveComposedLut17) {
                  setValidationReport(
                    runScientificValidationSuite({
                      activeLut17: liveComposedLut17,
                      photochemicalLab,
                    })
                  );
                }
              }}
              title="Ejecutar Validación Científica (Roll-off, Grises, Piel, Banding)"
            >
              <FlaskConical size={12} />
            </button>
            </>
            )}

            <button
              className={`btn btn-sm ${maskOverlay !== 'off' ? 'btn-active' : ''}`}
              onClick={() => setMaskOverlay((m) => (m === 'off' ? 'all' : 'off'))}
              title="Vista de máscaras semánticas OKLCh (Piel, Vegetación, Tierra, Sombras)"
            >
              <Layers size={12} />
            </button>

            <button
              className={`btn btn-sm ${showScopes ? 'btn-active' : ''}`}
              onClick={() => setShowScopes((v) => !v)}
              title="Scopes en vivo"
            >
              <Activity size={12} />
            </button>

            <button
              className="btn btn-sm"
              onClick={handleResetAllLayers}
              title="Restaurar todas las capas y nodos a cero"
            >
              <RotateCcw size={12} />
            </button>

            <button
              className={`btn btn-sm ${focusMode ? 'btn-active' : ''}`}
              onClick={() => setFocusMode((v) => !v)}
              title="Modo Foco / Cine — oculta paneles laterales (Tab)"
            >
              {focusMode ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>

            <button
              className={`btn btn-sm ${isBypassHeld ? 'btn-active' : ''}`}
              onMouseDown={() => setIsBypassHeld(true)}
              onMouseUp={() => setIsBypassHeld(false)}
              onMouseLeave={() => setIsBypassHeld(false)}
              title="Mantén presionado para ver original"
            >
              <Eye size={12} />
            </button>
          </div>
        </div>

        {/* 60 FPS WebGL2 GPU Interactive Wipe Canvas */}
        <div
          ref={stageRef}
          className={`pg-canvas-wrap ${stageDragOver ? 'drag-over' : ''} ${wbPickMode ? 'wb-cursor' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setStageDragOver(true);
          }}
          onDragLeave={() => setStageDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setStageDragOver(false);
            const files = Array.from(e.dataTransfer.files);
            if (files.length > 0) handleStageDrop(files);
          }}
          onPointerDown={(e) => {
            if (wbPickMode) {
              sampleWhiteBalanceAtPointer(e.clientX, e.clientY);
              return;
            }
            if (compareView === 'after-only') return;
            draggingRef.current = true;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            updateSplitFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            updateSplitFromClientX(e.clientX);
          }}
          onPointerUp={() => {
            draggingRef.current = false;
          }}
        >
          <canvas ref={glCanvasRef} className="pg-preview-canvas" />

          {logHint && !wbPickMode && (
            <div className="pg-log-hint-pill" onClick={(e) => e.stopPropagation()}>
              <span title={logHint.reason}>Parece material Log</span>
              <button
                className="btn btn-primary btn-sm"
                style={{ padding: '2px 8px', fontSize: 10.5 }}
                onClick={() => {
                  setInputSpace(detectedCamera?.detectedInputSpace ?? 'dlog_m');
                  setWorkingSpace('dwg');
                  setDisabledNodes((p) => ({ ...p, cst: false }));
                }}
              >
                Tratar como Log
              </button>
              <button
                className="btn btn-ghost btn-icon"
                style={{ padding: 2 }}
                onClick={() => setDismissedLogHintForId(clipStill.id)}
              >
                <X size={11} />
              </button>
            </div>
          )}

          {wbPickMode && (
            <div className="pg-log-hint-pill" onClick={(e) => e.stopPropagation()}>
              <Pipette size={12} style={{ color: 'var(--accent)' }} />
              <span>Haz clic en un blanco/gris neutro para calibrar Temperatura y Tinte</span>
              <button className="btn btn-sm" style={{ padding: '2px 8px', fontSize: 10.5 }} onClick={() => setWbPickMode(false)}>
                Cancelar
              </button>
            </div>
          )}

          {maskOverlay !== 'off' && !isBypassHeld && (
            <div
              className="pg-log-hint-pill"
              style={{ bottom: 12, top: 'auto', gap: 6, flexWrap: 'wrap' }}
              onClick={(e) => e.stopPropagation()}
            >
              <span style={{ fontSize: 10.5, fontWeight: 600 }}>Máscaras OKLCh:</span>
              {(
                [
                  ['all', 'Todas', '#e2e2e2'],
                  ['skin', 'Piel', '#ff6170'],
                  ['vegetation', 'Verdes', '#2ee67a'],
                  ['earth', 'Tierra', '#f5ad3d'],
                  ['shadows', 'Sombras', '#428fff'],
                ] as const
              ).map(([id, lbl, dotCol]) => (
                <button
                  key={id}
                  className={`btn btn-sm ${maskOverlay === id ? 'btn-active' : ''}`}
                  style={{ padding: '2px 7px', fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  onClick={() => setMaskOverlay(id)}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: dotCol,
                      display: 'inline-block',
                    }}
                  />
                  {lbl}
                </button>
              ))}
              <button
                className="btn btn-ghost btn-icon"
                style={{ padding: 2 }}
                onClick={() => setMaskOverlay('off')}
                title="Cerrar vista de máscaras"
              >
                <X size={11} />
              </button>
            </div>
          )}

          {!isBypassHeld && compareView !== 'after-only' && (
            <>
              <span className="pg-corner-badge left">
                {compareView === 'ref-after' ? 'Ref' : 'Antes'}
              </span>
            </>
          )}
          {isBypassHeld && (
            <span className="pg-corner-badge left">ORIGINAL SIN CORREGIR ({spaceSpec.shortLabel})</span>
          )}
        </div>

        {/* Video Frame Scrubber Bar */}
        {videoState && (
          <div className="pg-video-bar">
            {!videoState.useFfmpeg ? (
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => {
                  const v = videoElRef.current;
                  if (!v) return;
                  if (v.paused) {
                    v.play();
                    setVideoState((prev) => (prev ? { ...prev, playing: true } : prev));
                  } else {
                    v.pause();
                    setVideoState((prev) => (prev ? { ...prev, playing: false } : prev));
                  }
                }}
              >
                {videoState.playing ? <Pause size={13} /> : <Play size={13} />}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  disabled={Boolean(videoState.proxyBuilding)}
                  onClick={() => void handlePlayProVideoProxy()}
                  title="Reproducir video 10-bit/Pro en tiempo real (genera proxy fluido 720p cacheado)"
                >
                  <Play size={13} />
                </button>
                <span className="pg-pro-badge">
                  {videoState.proxyBuilding ? 'PROXY…' : videoState.extracting ? 'DECOD…' : 'PRO FFMPEG'}
                </span>
              </>
            )}
            <span className="pg-video-tc">{fmtTimecode(videoState.currentTime)}</span>
            <input
              type="range"
              className="range-input"
              min={0}
              max={Math.max(0.1, videoState.duration)}
              step={videoState.useFfmpeg ? 0.1 : 0.04}
              value={videoState.currentTime}
              onChange={(e) => {
                const t = Number(e.target.value);
                if (videoState.useFfmpeg && videoState.filePath) {
                  setVideoState((prev) => (prev ? { ...prev, currentTime: t } : prev));
                  if (ffmpegSeekTimerRef.current) window.clearTimeout(ffmpegSeekTimerRef.current);
                  const fp = videoState.filePath;
                  const nm = videoState.name;
                  ffmpegSeekTimerRef.current = window.setTimeout(() => {
                    extractFfmpegFrame(fp, nm, t);
                  }, 180);
                } else {
                  const v = videoElRef.current;
                  if (v) {
                    v.pause();
                    v.currentTime = t;
                  }
                  setVideoState((prev) => (prev ? { ...prev, currentTime: t, playing: false } : prev));
                }
              }}
            />
            <span className="pg-video-tc">{fmtTimecode(videoState.duration)}</span>
            {!videoState.useFfmpeg && (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => {
                  setVideoMuted((m) => {
                    const next = !m;
                    if (videoElRef.current) videoElRef.current.muted = next;
                    return next;
                  });
                }}
                title={videoMuted ? 'Activar audio del video' : 'Silenciar audio'}
              >
                {videoMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
            )}
            {videoState.filePath && videoState.duration > 0.2 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${trimInSec !== null ? 'btn-active' : ''}`}
                  style={{ padding: '2px 5px', fontSize: 10 }}
                  title="Marcar punto IN de recorte para exportar este fragmento"
                  onClick={() => {
                    const t = videoState.currentTime;
                    setTrimInSec(t);
                    if (trimOutSec !== null && trimOutSec <= t + 0.1) setTrimOutSec(null);
                  }}
                >
                  In{trimInSec !== null ? ` ${fmtTimecode(trimInSec)}` : ''}
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${trimOutSec !== null ? 'btn-active' : ''}`}
                  style={{ padding: '2px 5px', fontSize: 10 }}
                  title="Marcar punto OUT de recorte para exportar este fragmento"
                  onClick={() => {
                    const t = videoState.currentTime;
                    if (trimInSec !== null && t <= trimInSec + 0.1) return;
                    setTrimOutSec(t);
                  }}
                >
                  Out{trimOutSec !== null ? ` ${fmtTimecode(trimOutSec)}` : ''}
                </button>
                {(trimInSec !== null || trimOutSec !== null) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ padding: 2 }}
                    title="Quitar recorte In/Out"
                    onClick={() => {
                      setTrimInSec(null);
                      setTrimOutSec(null);
                    }}
                  >
                    <RotateCcw size={10} />
                  </button>
                )}
              </div>
            )}
            {!videoState.useFfmpeg && videoState.filePath && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ padding: '2px 7px', fontSize: 10 }}
                title="Usar decodificador Pro FFmpeg (ideal para 10-bit / Log / cámaras Canon y Sony)"
                onClick={() => {
                  const fp = videoState.filePath!;
                  const nm = videoState.name;
                  const t = videoState.currentTime;
                  setVideoState((prev) => (prev ? { ...prev, useFfmpeg: true, playing: false } : prev));
                  void extractFfmpegFrame(fp, nm, t);
                }}
              >
                FFmpeg
              </button>
            )}
            {videoState.filePath && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ padding: '3px 9px', fontSize: 10.5 }}
                onClick={() => setShowVideoExportModal(true)}
                title="Exportar este video gradado en Rec.709 mediante FFmpeg (LUT 65³)"
              >
                <Download size={11} /> Exportar Video
              </button>
            )}
            <button className="btn btn-ghost btn-icon" onClick={handleCloseVideo}>
              <X size={13} />
            </button>
          </div>
        )}

        {/* Multi-Clip Shot Bin Strip (switch clips in 1 click keeping your active Look!) */}
        {videoBin.length > 1 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 10px',
              background: '#121317',
              borderTop: '1px solid rgba(255,255,255,0.06)',
              overflowX: 'auto',
            }}
          >
            <span style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0, fontWeight: 600 }}>
              Shot Bin ({videoBin.length}):
            </span>
            {videoBin.map((clip) => {
              const active = videoState?.filePath?.toLowerCase() === clip.filePath.toLowerCase();
              return (
                <button
                  key={clip.filePath}
                  type="button"
                  className={`btn btn-sm ${active ? 'btn-active' : ''}`}
                  style={{
                    padding: '2px 8px',
                    fontSize: 10.5,
                    flexShrink: 0,
                    maxWidth: 160,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={`${clip.name} — clic para cambiar de plano manteniendo el look actual`}
                  onClick={() => {
                    if (active) return;
                    manualClipRef.current = true;
                    void loadDaVinciClipByPath(clip.filePath, 0.2);
                  }}
                >
                  <Film size={10} /> {clip.name}
                </button>
              );
            })}
          </div>
        )}

        {showScopes && clipStill && (
          <ScopesDock
            refStill={refStill ?? clipStill}
            finalStill={gradedAnalysisStill ?? clipStill}
            liveCanvasRef={glCanvasRef}
            onClose={() => setShowScopes(false)}
          />
        )}

        {/* GradeSplit Live Bridge Bar (Bidirectional DaVinci Resolve 21.x Sync) */}
        <DaVinciBridgeBar
          status={bridgeStatus}
          isChecking={bridgeChecking}
          isSending={bridgeSending}
          currentGradeHash={currentGradeHash}
          lastSyncedHash={bridgeLastSyncedHash}
          lastResult={bridgeLastResult}
          history={bridgeHistory}
          albumName={pgAlbumName}
          onPullActiveClip={handlePullActiveDaVinciClip}
          onRefreshStatus={() => refreshBridgeStatus(false)}
          onSend={handleSendToDaVinci}
          onRestorePrevious={handleRestorePreviousInDaVinci}
          onSwitchVersion={handleSwitchDaVinciVersion}
          onCaptureTemplate={handleCapture10NodeTemplate}
        />

        {/* DaVinci Serial Node Graph */}
        <div className="pg-nodebar">
          <div className="pg-nodebar-head">
            <span title="Clic: editar nodo · Casilla: bypass">Nodos</span>
            <button
              className="text-link-btn"
              style={{ fontSize: 10.5 }}
              onClick={() => {
                setShowNodeOrder((v) => !v);
                void refreshBridgeStatus(false); // fresh read of the clip's nodes in Resolve
              }}
              aria-expanded={showNodeOrder}
              title="Recomienda el orden de los nodos de tu grade en Resolve según buenas prácticas (solo lectura)"
            >
              Revisar orden
            </button>
          </div>

          {showNodeOrder && (
            <NodeOrderPanel
              nodes={bridgeStatus?.nodeDetails}
              clipName={bridgeStatus?.clipName}
              version={bridgeStatus?.currentVersion}
              loading={bridgeChecking}
              onClose={() => setShowNodeOrder(false)}
            />
          )}

          <div className="pg-node-chain">
            <div className="pg-io-pill">CLIP</div>
            <span className="pg-wire-short" />
            {blueprint.nodes.map((node, idx) => (
              <React.Fragment key={node.id}>
                <div
                  className={`pg-node-tile ${selectedNodeId === node.id ? 'selected' : ''} ${!node.enabled ? 'off' : ''}`}
                  title={node.subtitle}
                  onClick={() => {
                    setSelectedNodeId(node.id);
                    if (node.id === 'film') {
                      setRightTab('film');
                    } else if (node.id === 'splittone' || node.id === 'looklut') {
                      setRightTab('match');
                    } else if (node.id === 'curve' || node.id === 'hues') {
                      setRightTab('curves');
                    } else {
                      setRightTab('color');
                    }
                  }}
                >
                  <div className="pg-node-tile-top">
                    <span
                      className="pg-node-code"
                      style={{ backgroundColor: node.enabled ? node.accent : '#333' }}
                    >
                      {node.code}
                    </span>
                    <button
                      className={`pg-node-toggle ${node.enabled ? 'on' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleNode(node.id);
                      }}
                    >
                      {node.enabled && <Check size={9} />}
                    </button>
                  </div>
                  <div className="pg-node-title">{node.label}</div>
                  {selectedNodeId === node.id && <div className="pg-node-sub">{node.subtitle}</div>}
                </div>
                {idx < blueprint.nodes.length - 1 && (
                  <div className="pg-connector">
                    <span className="pg-port" />
                    <span className="pg-wire" />
                    <span className="pg-port" />
                  </div>
                )}
              </React.Fragment>
            ))}
            <span className="pg-wire-short" />
            <div className="pg-io-pill out">OUT</div>
          </div>
        </div>
      </section>

      {/* RIGHT PANEL: Categorized 6-Tool Studio Rail (Match · Luz · Curvas · Film · Óptica · Historial) */}
      <aside className="pg-right">
        <div className="pg-right-tabs pg-right-tabs-6" role="tablist" aria-label="Categorías de herramientas">
          {(
            [
              { id: 'match', lbl: 'Match', Icon: Sparkles, activeDot: false },
              {
                id: 'color',
                lbl: 'Luz',
                Icon: SlidersHorizontal,
                activeDot:
                  !isHdrZonesIdentity(hdrZones) ||
                  !isThreeWayWheelsIdentity(primary.wheels) ||
                  primary.exposure !== 0 ||
                  primary.contrast !== 0 ||
                  (primary.highlights ?? 0) !== 0 ||
                  (primary.shadows ?? 0) !== 0 ||
                  primary.temp !== 0 ||
                  primary.tint !== 0 ||
                  primary.saturation !== 0,
              },
              { id: 'curves', lbl: 'Curvas', Icon: Activity, activeDot: curveEdited || huesEdited },
              { id: 'film', lbl: 'Film', Icon: Film, activeDot: filmLabActive },
              { id: 'optics', lbl: 'Óptica', Icon: Aperture, activeDot: filmTexActive },
              { id: 'history', lbl: 'Hist.', Icon: History, activeDot: activeSnapshots.length > 0 || studioCanUndo },
            ] as const
          ).map(({ id, lbl, Icon, activeDot }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={rightTab === id}
              className={`pg-right-tab ${rightTab === id ? 'active' : ''}`}
              onClick={() => setRightTab(id)}
              title={`Categoría: ${lbl}`}
            >
              <Icon size={12} />
              <span>{lbl}</span>
              {activeDot && <span className="pg-tab-dot" aria-hidden="true" />}
            </button>
          ))}
        </div>

        <div className="pg-right-scroll">
          <div key={rightTab} className="pg-tab-panel-anim">
          {rightTab === 'match' && (
            <MatchForensicsPanel
              scorecard={liveScorecard}
              forensics={refForensics}
              detectedCamera={detectedCamera}
              cameraSuggestedLuts={cameraSuggestedLuts}
              currentInputSpace={inputSpace}
              isOptimizing={isOptimizing}
              optimizeStatus={optimizeStatus}
              chromaticSeparation={{
                ...DEFAULT_CHROMATIC_SEPARATION,
                ...(baseLutSettings.chromaticSeparation ?? {}),
              }}
              skinProtection={baseLutSettings.skinProtection}
              onChangeChromaticSeparation={
                onLutSettingsChange
                  ? (patch: Partial<ChromaticSeparationConfig>) =>
                      onLutSettingsChange({
                        chromaticSeparation: {
                          ...DEFAULT_CHROMATIC_SEPARATION,
                          ...(baseLutSettings.chromaticSeparation ?? {}),
                          ...patch,
                        },
                      })
                  : undefined
              }
              onChangeSkinProtection={
                onLutSettingsChange
                  ? (val: number) => onLutSettingsChange({ skinProtection: val })
                  : undefined
              }
              onResetChromaticSeparation={
                onLutSettingsChange
                  ? () =>
                      onLutSettingsChange({
                        chromaticSeparation: { ...DEFAULT_CHROMATIC_SEPARATION },
                        skinProtection: 0.72,
                      })
                  : undefined
              }
              onResetAllLayers={handleResetAllLayers}
              onApplyDetectedEffects={handleApplyDetectedEffects}
              onApplyDetectedCamera={(space) => {
                setInputSpace(space);
                setDisabledNodes((p) => ({ ...p, cst: false }));
              }}
              onPickCameraCstLut={handleSelectCustomCstLut}
            />
          )}

          {rightTab === 'color' && (
            <>
              {/* Camera Space & Working Space */}
              <div className="pg-section">
                <div className="pg-sec-head">
                  <span>Espacio cromático</span>
                  <span className="pg-space-chip">
                    {spaceSpec.shortLabel} → {workingSpace === 'dwg' ? 'DWG' : '709'}
                  </span>
                </div>

                <div className="seg-group" style={{ width: '100%' }}>
                  <button
                    className={`seg-btn ${!isLogMode ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => setInputSpace('rec709')}
                  >
                    Rec.709
                  </button>
                  <button
                    className={`seg-btn ${isLogMode ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => {
                      if (!isLogMode) setInputSpace(detectedCamera?.detectedInputSpace ?? 'dlog_m');
                      setDisabledNodes((p) => ({ ...p, cst: false }));
                    }}
                  >
                    Log / Cine
                  </button>
                </div>

                {isLogMode && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
                    <select
                      className="select-input"
                      value={inputSpace}
                      onChange={(e) => {
                        setInputSpace(e.target.value as InputColorSpaceId);
                        setDisabledNodes((p) => ({ ...p, cst: false }));
                      }}
                    >
                      {INPUT_COLOR_SPACES.filter((s) => s.isLog).map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>

                    {officialCameraLut && (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          padding: '5px 8px',
                          borderRadius: 6,
                          background: 'rgba(122, 169, 214, 0.08)',
                          border: '1px solid rgba(122, 169, 214, 0.25)',
                          fontSize: 10.5,
                        }}
                      >
                        <span style={{ color: '#bcd6f0' }}>Curva {officialCameraLut.brand} calibrada activa</span>
                        <button
                          className="text-link active-accent"
                          style={{ fontSize: 10, whiteSpace: 'nowrap' }}
                          onClick={() => handleSelectCustomCstLut(officialCameraLut.item)}
                          title={`Enlazar ${officialCameraLut.item.name} directamente en Nodo 01 CST`}
                        >
                          Usar LUT oficial {officialCameraLut.brand}
                        </button>
                      </div>
                    )}

                    {inputSpace === 'custom_cst_lut' && (
                      <select
                        className="select-input"
                        value={customCstLutItem?.id ?? ''}
                        onChange={(e) => {
                          const found = conversionLuts.find((l) => l.id === e.target.value);
                          if (found) handleSelectCustomCstLut(found);
                        }}
                      >
                        <option value="">Elegir LUT Log → Rec.709 de tu PC…</option>
                        {conversionLuts.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.name} ({l.pack})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                <div className="seg-group" style={{ width: '100%', marginTop: 4 }}>
                  <button
                    className={`seg-btn ${workingSpace === 'dwg' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => setWorkingSpace('dwg')}
                  >
                    DWG Pro
                  </button>
                  <button
                    className={`seg-btn ${workingSpace === 'rec709' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    onClick={() => setWorkingSpace('rec709')}
                  >
                    Rec.709
                  </button>
                </div>
              </div>

              {/* Active Look LUT */}
              {lookLutItem && (
                <div className="pg-section">
                  <div className="pg-sec-head">
                    <span>LUT del PowerGrade</span>
                    <button
                      className="text-link"
                      onClick={() => {
                        setLookLutItem(null);
                        setLookLut(null);
                      }}
                    >
                      Quitar
                    </button>
                  </div>
                  <div className="pg-active-lut-row">
                    <Sparkles size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div className="pg-active-lut-name">{lookLutItem.name}</div>
                      <div className="pg-active-lut-pack">{lookLutItem.pack}</div>
                    </div>
                  </div>
                  <div className="slider-row" style={{ marginTop: 4 }}>
                    <div className="slider-head">
                      <span>Intensidad</span>
                      <span className="slider-val">{Math.round(lookLutIntensity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      className="range-input"
                      min={0}
                      max={100}
                      value={Math.round(lookLutIntensity * 100)}
                      onChange={(e) => setLookLutIntensity(Number(e.target.value) / 100)}
                    />
                  </div>
                </div>
              )}

              {/* HDR Zonal Wheels + Primary L/G/G + WB Eyedropper + Sliders */}
              <div className="pg-section">
                <div className="pg-sec-head">
                  <span>Ruedas HDR / Primarias</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <button
                      className={`text-link ${wbPickMode ? 'active-accent' : ''}`}
                      onClick={() => setWbPickMode((v) => !v)}
                    >
                      <Pipette size={11} style={{ verticalAlign: -1 }} /> WB
                    </button>
                    <button className="text-link" onClick={resetPrimary}>
                      <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
                    </button>
                  </div>
                </div>

                <ColorWheelsMini
                  value={primary.wheels ?? DEFAULT_THREE_WAY_WHEELS}
                  hdrZones={hdrZones}
                  onChange={(wheels) => {
                    setPrimary((prev) => ({ ...prev, wheels }));
                    setDisabledNodes((prev) => ({ ...prev, balance: false }));
                  }}
                  onChangeHdr={(nextHdr) => {
                    setHdrZones(nextHdr);
                    setDisabledNodes((prev) => ({ ...prev, balance: false }));
                  }}
                />

                {(
                  [
                    ['exposure', 'Exposición', -150, 150, `${primary.exposure >= 0 ? '+' : ''}${primary.exposure.toFixed(2)} EV`],
                    ['contrast', 'Contraste', -40, 60, `${primary.contrast >= 0 ? '+' : ''}${Math.round(primary.contrast * 100)}%`],
                    ['highlights', 'Altas Luces', -100, 100, `${(primary.highlights ?? 0) >= 0 ? '+' : ''}${Math.round((primary.highlights ?? 0) * 100)}`],
                    ['shadows', 'Sombras', -100, 100, `${(primary.shadows ?? 0) >= 0 ? '+' : ''}${Math.round((primary.shadows ?? 0) * 100)}`],
                    ['temp', 'Temperatura', -100, 100, `${primary.temp >= 0 ? '+' : ''}${Math.round(primary.temp * 100)}`],
                    ['tint', 'Tinte', -100, 100, `${primary.tint >= 0 ? '+' : ''}${Math.round(primary.tint * 100)}`],
                    ['saturation', 'Saturación', -60, 80, `${primary.saturation >= 0 ? '+' : ''}${Math.round(primary.saturation * 100)}%`],
                  ] as const
                ).map(([k, lbl, min, max, txt]) => (
                  <div className="slider-row" key={k}>
                    <div className="slider-head">
                      <span>{lbl}</span>
                      <span className="slider-val">{txt}</span>
                    </div>
                    <input
                      type="range"
                      className="range-input"
                      min={min}
                      max={max}
                      value={Math.round((primary[k] ?? 0) * 100)}
                      onChange={(e) => updatePrimary(k, Number(e.target.value) / 100)}
                      onDoubleClick={() => updatePrimary(k, 0)}
                      title="Doble clic para restablecer a 0"
                    />
                  </div>
                ))}
              </div>

              {/* Interactive Tone Curve & 6-Color HSL now live cleanly in the dedicated 'Curvas' category */}
            </>
          )}

          {rightTab === 'curves' && (
            <>
              <div className="pg-section">
                <div className="pg-sec-head">
                  <span>Curvas RGB (Y / R / G / B) {curveEdited && <em className="pg-dot-ind">●</em>}</span>
                  {curveEdited && (
                    <button className="text-link" onClick={() => setRgbCurves(DEFAULT_RGB_CURVES)}>
                      <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
                    </button>
                  )}
                </div>
                <ToneCurveEditor
                  value={toneCurve}
                  rgbCurves={rgbCurves}
                  onChange={(pts) => {
                    setToneCurve(pts);
                    setDisabledNodes((p) => ({ ...p, curve: false }));
                  }}
                  onChangeRgb={(next) => {
                    setRgbCurves(next);
                    setDisabledNodes((p) => ({ ...p, curve: false }));
                  }}
                />
              </div>

              <div className="pg-section">
                <div className="pg-sec-head">
                  <span>6 Colores HSL (Hue / Sat / Lum) {huesEdited && <em className="pg-dot-ind">●</em>}</span>
                  {huesEdited && (
                    <button className="text-link" onClick={() => setSixColorHues(DEFAULT_SIX_COLOR_HUES)}>
                      <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
                    </button>
                  )}
                </div>
                <HueVectorsMini
                  value={sixColorHues}
                  onChange={(h) => {
                    setSixColorHues(h);
                    setDisabledNodes((p) => ({ ...p, hues: false }));
                  }}
                />
              </div>

              <div className="pg-section">
                <SelectiveCurvesPanel
                  value={selectiveCurves}
                  onChange={(sc) => {
                    setSelectiveCurves(sc);
                    if (!isSelectiveCurvesIdentity(sc)) {
                      setDisabledNodes((p) => ({ ...p, hues: false }));
                    }
                  }}
                />
              </div>
            </>
          )}

          {rightTab === 'film' && (
            <FilmStudioDeck
              initialSection="film"
              inputSpace={inputSpace}
              workingSpace={workingSpace}
              primary={primary}
              onInputSpaceChange={setInputSpace}
              onWorkingSpaceChange={setWorkingSpace}
              onPrimaryChange={(patch) => setPrimary((p) => ({ ...p, ...patch }))}
              lab={photochemicalLab}
              onLabChange={setPhotochemicalLab}
              printLutStatus={printLutStatus}
              filmTexture={filmTexture}
              onFilmTextureChange={setFilmTexture}
              maskOverlay={maskOverlay}
              onMaskOverlayChange={setMaskOverlay}
              skinProtection={baseLutSettings.skinProtection}
              onSkinProtectionChange={
                onLutSettingsChange
                  ? (val: number) => onLutSettingsChange({ skinProtection: val })
                  : undefined
              }
              chromaticSeparation={{
                ...DEFAULT_CHROMATIC_SEPARATION,
                ...(baseLutSettings.chromaticSeparation ?? {}),
              }}
              onChromaticSeparationChange={
                onLutSettingsChange
                  ? (patch: Partial<ChromaticSeparationConfig>) =>
                      onLutSettingsChange({
                        chromaticSeparation: {
                          ...DEFAULT_CHROMATIC_SEPARATION,
                          ...(baseLutSettings.chromaticSeparation ?? {}),
                          ...patch,
                        },
                      })
                  : undefined
              }
            />
          )}

          {rightTab === 'optics' && (
            <OpticalEffectsTab ft={filmTexture} onChange={setFilmTexture} />
          )}

          {rightTab === 'history' && (
            <HistorySnapshotsPanel
              mediaLabel={activeMediaLabel}
              entries={activeTimeline?.entries ?? []}
              currentIndex={activeTimeline?.index ?? 0}
              canUndo={studioCanUndo}
              canRedo={studioCanRedo}
              snapshots={activeSnapshots}
              comparingSnapshotId={comparingSnapshotId}
              hasClipboard={Boolean(clipboardPacket)}
              clipboardSourceLabel={clipboardPacket?.sourceLabel}
              onUndo={handleStudioUndo}
              onRedo={handleStudioRedo}
              onJumpToIndex={handleJumpHistory}
              onSaveSnapshot={handleSaveSnapshot}
              onToggleCompareSnapshot={handleToggleCompareSnapshot}
              onRestoreSnapshot={handleRestoreSnapshot}
              onDeleteSnapshot={handleDeleteSnapshot}
              onCopyGrade={handleCopyGradeAdjustments}
              onPasteGrade={() => applyPastedSelection()}
              onOpenSelectivePaste={handleOpenSelectivePaste}
            />
          )}
          </div>
        </div>

        {/* Bottom Sticky Export Footer */}
        <div className="pg-export-footer">
          <details className="pg-disclosure pg-export-options">
          <summary>Opciones de guardado</summary>
          <div className="pg-export-top">
            <div className="field-row" style={{ flex: 1 }}>
              <span className="field-label-row">Nombre del PowerGrade y LUT</span>
              <input
                type="text"
                className="text-input"
                value={pgName}
                onChange={(e) => {
                  setPgName(e.target.value);
                  setNameTouched(true);
                }}
              />
            </div>

            <div className="field-row" style={{ width: 92, flexShrink: 0 }}>
              <span className="field-label-row">Precisión</span>
              <div className="seg-group" style={{ width: '100%' }}>
                <button
                  className={`seg-btn ${exportCubeSize === 33 ? 'active' : ''}`}
                  style={{ flex: 1, padding: '5px 0', fontSize: 10.5 }}
                  onClick={() => setExportCubeSize(33)}
                >
                  33³
                </button>
                <button
                  className={`seg-btn ${exportCubeSize === 65 ? 'active' : ''}`}
                  style={{ flex: 1, padding: '5px 0', fontSize: 10.5 }}
                  onClick={() => setExportCubeSize(65)}
                >
                  65³
                </button>
              </div>
            </div>
          </div>


          <div className="pg-export-sublinks">
            <button className="text-link" disabled={enabledCount === 0 || isExporting} onClick={handleExportMasterCube}>
              Solo LUT .cube
            </button>
            <span style={{ color: 'var(--text-muted)' }}>·</span>
            <button className="text-link" onClick={handleSaveCurrentPgPreset}>
              Guardar preset
            </button>
            <span style={{ color: 'var(--text-muted)' }}>·</span>
            <button
              className="text-link"
              disabled={enabledCount === 0 || isExporting}
              onClick={() => {
                setSaveDirectToDaVinci(false);
                setShowSavePgModal(true);
              }}
            >
              <FolderOpen size={11} style={{ verticalAlign: -1 }} /> Otra carpeta
            </button>
          </div>
          </details>
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              className="btn"
              style={{ flex: 1, minWidth: 0, padding: '6px 8px', fontSize: 11 }}
              disabled={enabledCount === 0 || isExporting}
              onClick={() => {
                setSaveDirectToDaVinci(Boolean(davinciLutDir));
                setShowSavePgModal(true);
              }}
            >
              <Download size={13} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {isExporting ? 'Guardando…' : 'DaVinci + LUT'}
              </span>
            </button>
            <button
              className="btn"
              style={{
                flex: 1,
                minWidth: 0,
                padding: '6px 8px',
                fontSize: 11,
                borderColor: 'rgba(167, 139, 250, 0.42)',
                color: '#d6c4ff',
              }}
              disabled={isExporting}
              onClick={() => setShowPremiereModal(true)}
              title="Enviar a Adobe Premiere Pro (Lumetri .cube / .prfpset + Plugin Nativo GPU .aex)"
            >
              <Film size={13} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Premiere</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Stage G: Adobe Premiere Pro Bridge (Nivel 1 Lumetri .cube/.prfpset + Nivel 2 Native .aex GPU Plugin) */}
      {premiereModalElement}

      {/* Stage 2: Selective Paste Attributes Modal (Ctrl+Shift+V) */}
      <PasteAttributesModal
        open={showSelectivePasteModal}
        packet={clipboardPacket}
        target={{ mediaType: activeMediaType, inputSpace, workingSpace }}
        targetLabel={activeMediaLabel}
        onClose={() => setShowSelectivePasteModal(false)}
        onConfirm={(sel) => applyPastedSelection(sel)}
      />

      {/* Stage 3: FFmpeg Direct Graded Video Export Modal */}
      <VideoExportModal
        open={showVideoExportModal}
        videoName={videoState?.name ?? 'Video'}
        hasSpatialOptics={filmTexActive}
        exporting={videoExporting}
        progressPct={videoExportPct}
        exportSpeed={videoExportSpeed}
        onClose={() => setShowVideoExportModal(false)}
        onCancelExport={handleCancelVideoExport}
        onStartExport={handleStartVideoExport}
      />

      {/* Guardar PowerGrade en DaVinci (AUTOMATCH) Modal */}
      {showSavePgModal && blueprint && (
        <div className="modal-backdrop" onClick={() => setShowSavePgModal(false)}>
          <div className="modal-card" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Download size={14} style={{ color: 'var(--accent)' }} />
                Guardar PowerGrade en DaVinci Resolve
              </span>
              <button className="btn btn-ghost btn-icon" onClick={() => setShowSavePgModal(false)}>
                <X size={14} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleanName = pgName.trim() || 'PowerGrade_AutoMatch';
                const cleanAlbum = pgAlbumName.trim() || 'AUTOMATCH';
                setPgName(cleanName);
                setPgAlbumName(cleanAlbum);
                setNameTouched(true);
                setShowSavePgModal(false);
                onExportPowerGrade({
                  blueprint: { ...blueprint, name: cleanName },
                  config: { ...pgConfig, name: cleanName },
                  directToDaVinci: saveDirectToDaVinci,
                  albumName: cleanAlbum,
                });
              }}
            >
              <div className="modal-body" style={{ gap: 11 }}>
                <div className="field-row">
                  <span className="field-label-row">Nombre del PowerGrade</span>
                  <input
                    type="text"
                    className="text-input"
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    value={pgName}
                    placeholder="Ej. Bosque_Fuji_C200"
                    onChange={(e) => {
                      setPgName(e.target.value);
                      setNameTouched(true);
                    }}
                  />
                </div>

                <div className="field-row">
                  <span className="field-label-row">Carpeta / Álbum PowerGrades en DaVinci</span>
                  <input
                    type="text"
                    className="text-input"
                    value={pgAlbumName}
                    placeholder="AUTOMATCH"
                    onChange={(e) => setPgAlbumName(e.target.value)}
                  />
                </div>

                <div className="pg-forensic-card" style={{ gap: 4 }}>
                  <span className="pg-forensic-title">Qué se guarda automáticamente</span>
                  <span className="pg-hint-text" style={{ fontSize: 10.5 }}>
                    • LUTs por nodo + LUT Maestro ({exportCubeSize}³) + `.cdl` + `.drx` en{' '}
                    <strong>DaVinci LUT\{pgAlbumName.trim() || 'AUTOMATCH'}\{pgName.trim() || 'PowerGrade'}</strong>
                  </span>
                  <span className="pg-hint-text" style={{ fontSize: 10.5 }}>
                    • Script 1-clic en <strong>Workspace → Scripts → Utility</strong> que aplica los {enabledCount} nodos en tu clip y guarda el PowerGrade nativo (`.drx` real) en tu álbum{' '}
                    <strong>{pgAlbumName.trim() || 'AUTOMATCH'}</strong>.
                  </span>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-sm" onClick={() => setShowSavePgModal(false)}>
                  Cancelar
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={!pgName.trim()}>
                  <Download size={12} /> Guardar en {pgAlbumName.trim() || 'AUTOMATCH'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LUT Space Compatibility Notice Banner */}
      {lutCompatNotice && (
        <div
          style={{
            position: 'fixed',
            bottom: 18,
            right: 18,
            zIndex: 9999,
            maxWidth: 420,
            padding: '10px 14px',
            borderRadius: 8,
            background: lutCompatNotice.kind === 'error' ? '#361618' : '#312612',
            border: `1px solid ${lutCompatNotice.kind === 'error' ? '#e05a63' : '#FF6A00'}`,
            color: '#f2f2f2',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          }}
        >
          <span style={{ flex: 1 }}>{lutCompatNotice.text}</span>
          <button className="btn btn-ghost btn-icon" onClick={() => setLutCompatNotice(null)}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* Color Fidelity & DaVinci Resolve Validation Modal */}
      {showResolveValModal && (
        <div className="modal-backdrop" onClick={() => setShowResolveValModal(false)}>
          <div className="modal-card" style={{ maxWidth: 960, width: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <FlaskConical size={14} style={{ color: 'var(--accent)' }} />
                Color Fidelity &amp; Resolve Validation (Visor 33³ · CST 65³)
              </span>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={resolveParityLoading || !bridgeStatus?.connected}
                  onClick={handleRunLiveResolveParity}
                >
                  {resolveParityLoading ? 'Comparando…' : 'Comparar Visor vs DaVinci (En vivo)'}
                </button>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowResolveValModal(false)}>
                  <X size={14} />
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 6, padding: '8px 16px 0' }}>
              {(
                [
                  ['state', `Estado Real Resolve (${bridgeStatus?.numNodes ?? 0} nodos)`],
                  ['parity', 'Paridad Visor vs DaVinci'],
                  ['cameras', '4 Perfiles Log & 33³ vs 65³'],
                ] as const
              ).map(([tabId, lbl]) => (
                <button
                  key={tabId}
                  className={`seg-btn ${resolveValTab === tabId ? 'active' : ''}`}
                  onClick={() => setResolveValTab(tabId)}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="modal-body" style={{ maxHeight: '72vh', overflowY: 'auto', gap: 10 }}>
              {resolveValTab === 'state' && (
                <>
                  {!bridgeStatus?.connected ? (
                    <div className="pg-forensic-card">
                      <strong>DaVinci Resolve no conectado.</strong>
                      <span className="pg-hint-text">Abre DaVinci Resolve Studio con un proyecto y clip activos y pulsa actualizar.</span>
                    </div>
                  ) : (
                    <>
                      {(bridgeStatus.conflicts?.length ?? 0) > 0 ? (
                        <div
                          className="pg-forensic-card"
                          style={{ borderColor: '#e05a63', background: 'rgba(224,90,99,0.12)' }}
                        >
                          <strong style={{ color: '#ff8b92' }}>Alertas de Doble CST / LUT Duplicada</strong>
                          {bridgeStatus.conflicts!.map((c, i) => (
                            <span key={i} style={{ fontSize: 11.5, color: '#ffd5d8' }}>
                              • [{c.code}] {c.message}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div
                          className="pg-forensic-card"
                          style={{ borderColor: '#4caf7d', background: 'rgba(76,175,125,0.10)' }}
                        >
                          <strong style={{ color: '#7ef2a6' }}>Sin conflictos de Doble CST ni LUTs duplicadas detectados.</strong>
                        </div>
                      )}

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <div className="pg-forensic-card" style={{ gap: 3 }}>
                          <strong style={{ fontSize: 11.5 }}>Project Color Management (Lectura API)</strong>
                          {bridgeStatus.colorManagement ? (
                            Object.entries(bridgeStatus.colorManagement).map(([k, v]) => (
                              <span key={k} style={{ fontSize: 10.5, fontFamily: 'monospace', color: v === 'API_UNAVAILABLE' ? '#888' : '#ddd' }}>
                                {k}: <strong>{v === 'API_UNAVAILABLE' ? 'API no expone' : v}</strong>
                              </span>
                            ))
                          ) : (
                            <span className="pg-hint-text">API no expone configuración de color.</span>
                          )}
                        </div>
                        <div className="pg-forensic-card" style={{ gap: 3 }}>
                          <strong style={{ fontSize: 11.5 }}>Clip Activo en Resolve</strong>
                          <span style={{ fontSize: 10.5, fontFamily: 'monospace' }}>Clip: {bridgeStatus.clipName || '—'}</span>
                          <span style={{ fontSize: 10.5, fontFamily: 'monospace' }}>Versión: {bridgeStatus.currentVersion || '—'}</span>
                          <span style={{ fontSize: 10.5, fontFamily: 'monospace' }}>Timecode: {bridgeStatus.timecode || '—'}</span>
                          {bridgeStatus.clipColorMeta && (
                            <>
                              <span style={{ fontSize: 10.5, fontFamily: 'monospace' }}>Input LUT: {bridgeStatus.clipColorMeta.inputLut || '(ninguna)'}</span>
                              <span style={{ fontSize: 10.5, fontFamily: 'monospace' }}>Input Color Space: {bridgeStatus.clipColorMeta.inputColorSpace}</span>
                              <span style={{ fontSize: 10.5, fontFamily: 'monospace' }}>Data Level / Bits: {bridgeStatus.clipColorMeta.dataLevel} · {bridgeStatus.clipColorMeta.bitDepth}-bit</span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="pg-forensic-card" style={{ gap: 4 }}>
                        <strong style={{ fontSize: 11.5 }}>Inspección de Nodos Existentes ({bridgeStatus.nodeDetails?.length ?? 0})</strong>
                        <div style={{ display: 'grid', gap: 3, fontFamily: 'monospace', fontSize: 10.5 }}>
                          {(bridgeStatus.nodeDetails ?? []).map((nd) => (
                            <div
                              key={nd.index}
                              style={{
                                display: 'grid',
                                gridTemplateColumns: '34px 175px 54px 1fr',
                                gap: 6,
                                padding: '3px 6px',
                                borderRadius: 4,
                                background: nd.enabled ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.01)',
                                opacity: nd.enabled ? 1 : 0.5,
                              }}
                            >
                              <span>#{String(nd.index).padStart(2, '0')}</span>
                              <strong>{nd.label || '(sin etiqueta)'}</strong>
                              <span style={{ color: nd.enabled ? '#7ef2a6' : '#888' }}>{nd.enabled ? 'ON' : 'OFF'}</span>
                              <span style={{ color: '#ccc', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {nd.lut
                                  ? `LUT: ${nd.lut}`
                                  : Array.isArray(nd.tools) && nd.tools.length > 0
                                    ? `Tools: ${nd.tools.join(', ')}`
                                    : nd.tools === 'API_UNAVAILABLE'
                                      ? 'Tools: API no expone'
                                      : 'Neutro / Sin LUT'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="pg-forensic-card" style={{ gap: 3, borderColor: '#3a3a3a' }}>
                        <strong style={{ fontSize: 11, color: '#FF6A00' }}>Limitaciones transparentes de la API de Resolve (no se asumen valores)</strong>
                        {(bridgeStatus.apiLimitations ?? []).map((lim, i) => (
                          <span key={i} style={{ fontSize: 10.5, color: '#b5b5b5' }}>• {lim}</span>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}

              {resolveValTab === 'parity' && (
                <>
                  {resolveParityError && (
                    <div className="pg-forensic-card" style={{ borderColor: '#e05a63', color: '#ff9ca3' }}>
                      {resolveParityError}
                    </div>
                  )}
                  {!resolveParityResult ? (
                    <div className="pg-forensic-card">
                      <span>Pulsa <strong>Comparar Visor vs DaVinci (En vivo)</strong> arriba para exportar el cuadro actual de Resolve y medir la diferencia real RGB / Luminancia / ΔE2000 contra el visor de GradeSplit.</span>
                    </div>
                  ) : (
                    <>
                      <div
                        className="pg-forensic-card"
                        style={{
                          borderColor:
                            resolveParityResult.report.verdict === 'MATCH_EXACT'
                              ? '#4caf7d'
                              : resolveParityResult.report.verdict === 'MATCH_CLOSE'
                                ? '#FF6A00'
                                : '#e05a63',
                        }}
                      >
                        <strong>{resolveParityResult.report.verdict} — {resolveParityResult.report.summary}</strong>
                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#ccc' }}>
                          MAE RGB: {resolveParityResult.report.maeRgb.join(' / ')} · ΔL: {resolveParityResult.report.maeLuma} · ΔE2000 medio: {resolveParityResult.report.meanDeltaE2000} · p95: {resolveParityResult.report.p95DeltaE2000}
                        </span>
                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#aaa' }}>
                          Clip Negros (GS vs Resolve): {resolveParityResult.report.gsClipBlackPct}% vs {resolveParityResult.report.resolveClipBlackPct}% · Clip Blancos: {resolveParityResult.report.gsClipWhitePct}% vs {resolveParityResult.report.resolveClipWhitePct}%
                        </span>
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4, color: '#7ef2a6' }}>VISOR GRADESPLIT (33³)</div>
                          <img src={resolveParityResult.gsPreviewUrl} alt="GradeSplit" style={{ width: '100%', borderRadius: 6 }} />
                        </div>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4, color: '#6ec6ff' }}>
                            DAVINCI RESOLVE LIVE ({resolveParityResult.version || 'activa'} · {resolveParityResult.timecode || ''})
                          </div>
                          <img src={resolveParityResult.resolvePreviewUrl} alt="DaVinci Resolve" style={{ width: '100%', borderRadius: 6 }} />
                        </div>
                      </div>

                      <div className="pg-forensic-card" style={{ gap: 3, fontFamily: 'monospace', fontSize: 10.5 }}>
                        <strong>Puntos de referencia RGB / Luminancia por región</strong>
                        {resolveParityResult.report.patches.map((p) => (
                          <div key={p.region} style={{ display: 'grid', gridTemplateColumns: '150px 1fr 1fr 75px 75px', gap: 6 }}>
                            <span>{p.region}</span>
                            <span>GS: {p.gsRgb.join('/')}</span>
                            <span>Resolve: {p.resolveRgb.join('/')}</span>
                            <span>ΔL: {p.deltaL}</span>
                            <span style={{ color: p.meanDeltaE2000 < 2.5 ? '#7ef2a6' : '#FF6A00' }}>ΔE: {p.meanDeltaE2000}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}

              {resolveValTab === 'cameras' && resolveSuiteReport && (
                <>
                  <div className="pg-forensic-card" style={{ borderColor: resolveSuiteReport.allPassed ? '#4caf7d' : '#e05a63' }}>
                    <strong>{resolveSuiteReport.allPassed ? '4/4 PERFILES LOG VERIFICADOS' : 'ATENCIÓN EN PERFILES LOG'}</strong>
                    <span style={{ fontSize: 11.5 }}>{resolveSuiteReport.lut33Vs65Summary}</span>
                  </div>
                  <div className="pg-forensic-card" style={{ gap: 4, fontFamily: 'monospace', fontSize: 10.5 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '185px 72px 72px 80px 80px 85px 55px', gap: 6, color: '#9a9a9a' }}>
                      <span>PERFIL LOG</span>
                      <span>RT ΔE</span>
                      <span>NEUTRO C</span>
                      <span>33³ ΔE</span>
                      <span>65³ ΔE</span>
                      <span>SOMBRAS 33→65</span>
                      <span>ESTADO</span>
                    </div>
                    {resolveSuiteReport.cameras.map((c) => (
                      <div key={c.spaceId} style={{ display: 'grid', gridTemplateColumns: '185px 72px 72px 80px 80px 85px 55px', gap: 6 }}>
                        <strong>{c.label}</strong>
                        <span>{c.directVsDwgRoundtripDe2000}</span>
                        <span>{c.neutralGrayMaxChroma}</span>
                        <span>{c.lut33VsExactDe2000}</span>
                        <span style={{ color: '#7ef2a6' }}>{c.lut65VsExactDe2000}</span>
                        <span>{c.lut33ShadowP95De2000} → {c.lut65ShadowP95De2000}</span>
                        <span style={{ color: c.passed ? '#7ef2a6' : '#ff7b7b' }}>{c.passed ? 'PASS' : 'FAIL'}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Stage-by-Stage Diagnostic Modal (Stages A through J) */}
      {stageDiagResults && (
        <div className="modal-backdrop" onClick={() => setStageDiagResults(null)}>
          <div className="modal-card" style={{ maxWidth: 1060, width: '94vw' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <FlaskConical size={14} style={{ color: 'var(--accent)' }} />
                Diagnóstico por Etapas A–J ({spaceSpec.shortLabel} → {workingSpace === 'dwg' ? 'DWG → Rec.709' : 'Rec.709'})
              </span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-primary btn-sm" onClick={handleExportStageDiagPng}>
                  <Download size={12} /> Exportar PNG A–J
                </button>
                <button className="btn btn-ghost btn-icon" onClick={() => setStageDiagResults(null)}>
                  <X size={14} />
                </button>
              </div>
            </div>
            <div
              className="modal-body"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
                gap: 8,
                maxHeight: '76vh',
                overflowY: 'auto',
              }}
            >
              {stageDiagResults.map((st) => (
                <div
                  key={st.stage}
                  style={{
                    background: '#141414',
                    border: `1px solid ${st.metrics.fluorescentGreenYellowPct > 5 ? '#e05a63' : '#2a2a2a'}`,
                    borderRadius: 6,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  <img src={st.previewUrl} alt={st.label} style={{ width: '100%', display: 'block' }} />
                  <div style={{ padding: '6px 7px', fontSize: 10, lineHeight: 1.4, fontFamily: 'monospace' }}>
                    <div style={{ fontWeight: 700, color: '#f0f0f0', marginBottom: 2 }}>{st.label}</div>
                    <div style={{ color: '#9a9a9a' }}>
                      RGB {st.metrics.meanRgb.map((v) => v.toFixed(2)).join('/')} · G/B {st.metrics.gbRatio.toFixed(2)}
                    </div>
                    <div style={{ color: st.metrics.fluorescentGreenYellowPct > 5 ? '#ff7b7b' : '#7ef2a6' }}>
                      okB {st.metrics.meanOkB.toFixed(3)} · C95 {st.metrics.p95Chroma.toFixed(3)} · Fluo {st.metrics.fluorescentGreenYellowPct.toFixed(1)}%
                    </div>
                    <div style={{ color: '#8e8e8e' }}>
                      Clip B:{st.metrics.blackClipPct.toFixed(1)}% W:{st.metrics.whiteClipPct.toFixed(1)}% C:{st.metrics.chromaClipPct.toFixed(1)}%
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Scientific Validation Modal */}
      {validationReport && (
        <div className="modal-backdrop" onClick={() => setValidationReport(null)}>
          <div className="modal-card" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <FlaskConical size={14} style={{ color: 'var(--accent)' }} />
                Validación Científica del Motor ({validationReport.passedCount}/{validationReport.totalCount})
              </span>
              <button className="btn btn-ghost btn-icon" onClick={() => setValidationReport(null)}>
                <X size={14} />
              </button>
            </div>
            <div className="modal-body" style={{ gap: 8 }}>
              {validationReport.tests.map((t) => (
                <div className="pg-val-row" key={t.id}>
                  <div className="pg-val-head">
                    <span className={`pg-val-dot ${t.passed ? 'ok' : 'warn'}`} />
                    <strong>{t.name}</strong>
                    <span className="pg-val-metric">{t.metric}</span>
                  </div>
                  <span className="pg-hint-text">{t.detail}</span>
                </div>
              ))}
            </div>
            <div className="modal-footer">
              <span className="pg-hint-text">Ejecutado a las {validationReport.timestamp}</span>
              <button className="btn btn-primary btn-sm" onClick={() => setValidationReport(null)}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
