import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Download,
  Eye,
  Flag,
  FolderPlus,
  Hand,
  History,
  ImagePlus,
  Layers,
  PanelLeft,
  Pipette,
  RotateCcw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Upload,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import { LoadedStill, LocalLutItem, RawDevelopParams } from '../types';
import type { CompiledLut3D } from '../engine/lutGenerator';
import {
  DEFAULT_PHOTO_LOOK,
  isPhotoLookIdentity,
  parseAndAuditPhotoCubeLut,
  PhotoLookState,
} from '../engine/photoLookEngine';
import { isPhotoColorGradingIdentity } from '../engine/photoColorGradingEngine';
import { isPhotoMasksIdentity, PhotoLocalMask } from '../engine/photoMasksEngine';
import { isPhotoOpticsIdentity } from '../engine/photoOpticsEngine';
import { solveWhiteBalanceFromRgb } from '../engine/colorSpaceEngine';
import {
  bytesToRgb16,
  cloneRawDevelopParams,
  DEFAULT_RAW_DEVELOP_PARAMS,
  formatRawCameraSummary,
  formatShutterSpeed,
} from '../engine/rawEngine';
import {
  clonePhotoDevelop,
  computeCroppedDimensions,
  DEFAULT_PHOTO_CROP,
  DEFAULT_PHOTO_DEVELOP,
  developPhotoBuffer,
  inferPhotoEditMeta,
  isPhotoCropIdentity,
  isPhotoDevelopIdentity,
  normalizePhotoDevelop,
  PhotoAspectPreset,
  PhotoCropState,
  PhotoDevelopState,
} from '../engine/photoDevelopEngine';
import { PhotoCompareMode, PhotoWebGLRenderer } from '../engine/photoWebglRenderer';
import {
  applyPhotoClipboardSelective,
  applyPhotoPresetNonDestructive,
  BUILTIN_PHOTO_PRESETS,
  createUserPhotoPreset,
  DEFAULT_PHOTO_ATTR_SELECTION,
  isDevelopModifiedFromPreset,
  loadPhotoCategories,
  loadUserPhotoPresets,
  parseImportedPhotoPresets,
  PHOTO_CLIPBOARD_EVENT,
  PhotoAttributeSelection,
  PhotoClipboardPacket,
  PhotoPreset,
  readPhotoClipboardPacket,
  savePhotoCategories,
  savePhotoClipboardPacket,
  saveUserPhotoPresets,
  serializePhotoPresetsPack,
} from '../engine/photoPresetsEngine';
import {
  exportDevelopedPhotoBytes,
  PhotoExportSettings,
} from '../engine/photoExporter';
import { BoundedLruCache } from '../engine/boundedLruCache';
import { disposePhotoWorkerPool } from '../engine/photoWorkerPool';
import {
  canRedo as canRedoHistory,
  canUndo as canUndoHistory,
  createHistoryStore,
  createSnapshot as createHistorySnapshot,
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
  DEFAULT_RGB_CURVES,
  isRgbCurvesIdentity,
  ToneCurveEditor,
} from './ToneCurveEditor';
import {
  DEFAULT_SIX_COLOR_HUES,
  HueVectorsMini,
  isSixColorIdentity,
} from './HueVectorsMini';
import { ScopesDock } from './ScopesDock';
import { HistorySnapshotsPanel } from './HistorySnapshotsPanel';
import { PhotoExportModal } from './PhotoExportModal';
import { PhotoLookPanel } from './photo/PhotoLookPanel';
import { PhotoColorGradingPanel } from './photo/PhotoColorGradingPanel';
import { PhotoMasksPanel } from './photo/PhotoMasksPanel';
import { PhotoOpticsPanel } from './photo/PhotoOpticsPanel';
import { PhotoMaskCanvasOverlay } from './photo/PhotoMaskCanvasOverlay';
import { PhotoCropCanvasOverlay } from './photo/PhotoCropCanvasOverlay';
import { computeAutoPhotoDevelop } from '../engine/photoAutoToneEngine';

export type PhotoStudioTab = 'develop' | 'curves' | 'masks' | 'detail' | 'history';

export interface PhotoEditBridge {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  copyAdjustments: () => void;
  pasteAdjustments: () => void;
  openSelectivePaste: () => void;
  saveQuickSnapshot: () => void;
  openHistoryTab: () => void;
  hasClipboard: boolean;
}

interface PhotoStudioProps {
  gallery: LoadedStill[];
  initialPhoto: LoadedStill | null;
  projectPhotoEdits?: Record<string, PhotoDevelopState>;
  onPhotoEditsMapChange?: (map: Record<string, PhotoDevelopState>) => void;
  onLoadPhotos: () => void;
  onDropPhotos: (files: File[]) => void;
  onEditBridgeChange?: (bridge: PhotoEditBridge | null) => void;
  onNotify?: (message: string, type?: 'success' | 'info' | 'error') => void;
}

const PHOTO_SNAPSHOTS_KEY = 'intenza_photo_snapshots_v1';
const PHOTO_LOCAL_EDITS_KEY = 'intenza_photo_edits_v1';

const ASPECT_RATIO_VALUES: Record<Exclude<PhotoAspectPreset, 'original' | 'free'>, number> = {
  '16:9': 16 / 9,
  '3:2': 3 / 2,
  '4:5': 4 / 5,
  '1:1': 1,
  '9:16': 9 / 16,
};

const CROP_ASPECT_PRESETS: Array<{ id: PhotoAspectPreset; label: string }> = [
  { id: 'original', label: 'Original' },
  { id: 'free', label: 'Libre' },
  { id: '16:9', label: '16:9' },
  { id: '3:2', label: '3:2' },
  { id: '4:5', label: '4:5' },
  { id: '1:1', label: '1:1' },
  { id: '9:16', label: '9:16' },
];

function getPhotoStorageKey(photo: LoadedStill): string {
  return photo.filePath || photo.name;
}

function readLocalPhotoEditsMap(): Record<string, PhotoDevelopState> {
  try {
    const raw = localStorage.getItem(PHOTO_LOCAL_EDITS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, PhotoDevelopState> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object') {
        out[k] = normalizePhotoDevelop(v as Partial<PhotoDevelopState>);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeLocalPhotoEditsEntry(key: string, develop: PhotoDevelopState): void {
  try {
    const map = readLocalPhotoEditsMap();
    if (isPhotoDevelopIdentity(develop)) {
      delete map[key];
    } else {
      map[key] = develop;
    }
    const keys = Object.keys(map);
    if (keys.length > 200) {
      for (const oldKey of keys.slice(0, keys.length - 200)) {
        delete map[oldKey];
      }
    }
    localStorage.setItem(PHOTO_LOCAL_EDITS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function computeAspectCropRect(
  aspectPreset: PhotoAspectPreset,
  srcW: number,
  srcH: number,
  rotate90: 0 | 90 | 180 | 270
): { x: number; y: number; w: number; h: number } {
  if (aspectPreset === 'original' || aspectPreset === 'free') {
    return { x: 0, y: 0, w: 1, h: 1 };
  }
  const rotW = rotate90 === 90 || rotate90 === 270 ? srcH : srcW;
  const rotH = rotate90 === 90 || rotate90 === 270 ? srcW : srcH;
  const imgAspect = Math.max(0.05, rotW / Math.max(1, rotH));
  const target = ASPECT_RATIO_VALUES[aspectPreset];
  if (target > imgAspect) {
    const h = Math.max(0.08, Math.min(1, imgAspect / target));
    return { x: 0, y: (1 - h) * 0.5, w: 1, h };
  }
  const w = Math.max(0.08, Math.min(1, target / imgAspect));
  return { x: (1 - w) * 0.5, y: 0, w, h: 1 };
}

const PHOTO_ATTR_LABELS: Array<{ key: keyof PhotoAttributeSelection; title: string; desc: string }> = [
  { key: 'raw', title: 'Sensor RAW (LibRaw)', desc: 'Balance WB RAW, Exposición previa, Altas Luces, Demosaicing, Encuadre y Ruido RAW' },
  { key: 'light', title: 'Luz y Tono', desc: 'Exposición, Contraste, Altas Luces, Sombras, Blancos y Negros' },
  { key: 'color', title: 'Color y WB', desc: 'Temperatura, Matiz, Intensidad (Vibrance) y Saturación' },
  { key: 'presence', title: 'Presencia', desc: 'Textura, Claridad y Eliminación de neblina' },
  { key: 'look', title: 'Look (Film / LUT .cube)', desc: 'Emulsiones Film Engine, Film Print y LUTs .cube' },
  { key: 'curves', title: 'Curvas RGB', desc: 'Curvas tonales Y / R / G / B' },
  { key: 'hsl', title: 'Mezclador HSL', desc: 'Tono, Saturación y Luminancia en 6 bandas' },
  { key: 'colorGrading', title: 'Color Grading (3 vías)', desc: 'Ruedas de Sombras, Medios y Luces + Balance' },
  { key: 'masks', title: 'Máscaras Locales', desc: 'Gradientes lineales, radiales y rangos de luminancia' },
  { key: 'detail', title: 'Detalle', desc: 'Enfoque (Cantidad/Radio/Máscara) y Reducción de ruido' },
  { key: 'optics', title: 'Óptica y Fílmico', desc: 'Grano PCG32, Halación, Viñeta y Corrección AC/Defringe' },
];

export const PhotoStudio: React.FC<PhotoStudioProps> = ({
  gallery,
  initialPhoto,
  projectPhotoEdits,
  onPhotoEditsMapChange,
  onLoadPhotos,
  onDropPhotos,
  onEditBridgeChange,
  onNotify,
}) => {
  const photos = useMemo(() => {
    const map = new Map<string, LoadedStill>();
    if (initialPhoto) map.set(initialPhoto.id, initialPhoto);
    for (const s of gallery) map.set(s.id, s);
    return Array.from(map.values());
  }, [gallery, initialPhoto]);

  const [activePhotoId, setActivePhotoId] = useState<string>(initialPhoto?.id ?? photos[0]?.id ?? '');
  useEffect(() => {
    if (!activePhotoId && photos[0]) {
      setActivePhotoId(photos[0].id);
    } else if (activePhotoId && !photos.some((p) => p.id === activePhotoId) && photos[0]) {
      setActivePhotoId(photos[0].id);
    }
  }, [activePhotoId, photos]);

  const activePhoto = useMemo(
    () => photos.find((p) => p.id === activePhotoId) ?? photos[0] ?? null,
    [photos, activePhotoId]
  );

  // Per-photo non-destructive develop dictionary
  const [developByPhotoId, setDevelopByPhotoId] = useState<Record<string, PhotoDevelopState>>({});
  const [appliedPresetByPhotoId, setAppliedPresetByPhotoId] = useState<Record<string, string>>({});
  const [selectedBatchIds, setSelectedBatchIds] = useState<Record<string, boolean>>({});

  // Stage 5: Native 16-bit LibRaw decoded LRU buffer cache, live sensor telemetry & fast/full switcher
  const [rawMetaByPhotoId, setRawMetaByPhotoId] = useState<Record<string, NonNullable<LoadedStill['rawMeta']>>>({});
  const [rawViewMode, setRawViewMode] = useState<'preview' | 'fast' | 'full'>('fast');
  const [rawDecodingId, setRawDecodingId] = useState<string | null>(null);
  const [rawDecodeMsByPhotoId, setRawDecodeMsByPhotoId] = useState<Record<string, number>>({});
  const [rawBufferVersion, setRawBufferVersion] = useState(0);
  const rawBufferCacheRef = useRef<
    BoundedLruCache<
      string,
      {
        rgb16: Uint16Array;
        width: number;
        height: number;
        key: string;
        qualityMode: 'fast' | 'full';
        inputColorSpace: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
        inputLinear: boolean;
      }
    >
  >(new BoundedLruCache(5, 450 * 1024 * 1024));
  const rawReqSeqRef = useRef(0);

  // Prune decoded 16-bit RAW buffers for removed photos & free RAM + worker pool on unmount
  useEffect(() => {
    const validIds = new Set(photos.map((p) => p.id));
    rawBufferCacheRef.current.retainOnly(validIds);
  }, [photos]);

  useEffect(() => {
    const rawCache = rawBufferCacheRef.current;
    const cubeCache = cubeLutsByKeyRef.current;
    return () => {
      rawCache.clear();
      cubeCache.clear();
      disposePhotoWorkerPool();
    };
  }, []);

  // Workspace UI states
  const [rightTab, setRightTab] = useState<PhotoStudioTab>('develop');
  const [showLeftPresets, setShowLeftPresets] = useState(true);
  const [focusMode, setFocusMode] = useState(false);
  const [surveyMode, setSurveyMode] = useState(false);
  const [surveyPhotoAId, setSurveyPhotoAId] = useState<string | null>(null);
  const batchCancelRef = useRef(false);
  const [compareMode, setCompareMode] = useState<PhotoCompareMode>('after-only');
  const [splitPos, setSplitPos] = useState(0.5);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [spacePanMode, setSpacePanMode] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [wbPickMode, setWbPickMode] = useState(false);
  const [hoverPreset, setHoverPreset] = useState<PhotoPreset | null>(null);
  const [sidecarSavedByPhotoId, setSidecarSavedByPhotoId] = useState<Record<string, boolean>>({});
  // Stage D & E: Photographic Look Layer + Hover Look Preview + Local Masks Selection/Overlay
  const cubeLutsByKeyRef = useRef<Map<string, { lut: CompiledLut3D; warning: string | null }>>(new Map());
  const [cubeLutVersion, setCubeLutVersion] = useState(0);
  const [localPcLuts, setLocalPcLuts] = useState<LocalLutItem[]>([]);
  const [localLutSearch, setLocalLutSearch] = useState('');
  const [scanningLocalLuts, setScanningLocalLuts] = useState(false);
  const [hoverLook, setHoverLook] = useState<PhotoLookState | null>(null);
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [showMaskOverlay, setShowMaskOverlay] = useState(false);
  // Stage F: Interactive on-canvas Crop Box (C), Clipping Warning (J), Session Culling (1-5 stars, P/X/U)
  const [cropEditMode, setCropEditMode] = useState(false);
  const [showClipping, setShowClipping] = useState(false);
  const [cullByPhotoId, setCullByPhotoId] = useState<Record<string, { rating: number; flag: 'none' | 'pick' | 'reject' }>>({});
  const [filmstripFilter, setFilmstripFilter] = useState<'all' | 'pick' | 'rated3' | 'unrejected'>('all');
  const cubeFileInputRef = useRef<HTMLInputElement>(null);
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [showScopes, setShowScopes] = useState(false);
  const [stageDragOver, setStageDragOver] = useState(false);
  const [compareStateA, setCompareStateA] = useState<PhotoDevelopState | null>(null);

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const panDragStartRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number } | null>(null);
  const loadedSidecarIdsRef = useRef<Set<string>>(new Set());
  const writtenSidecarPathsRef = useRef<Set<string>>(new Set());
  const zoomScaleRef = useRef<number>(1);
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  useEffect(() => {
    zoomScaleRef.current = zoomScale;
  }, [zoomScale]);
  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  // Presets & Collections
  const [userPresets, setUserPresets] = useState<PhotoPreset[]>(() => loadUserPhotoPresets());
  const [categories, setCategories] = useState<string[]>(() => loadPhotoCategories());
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [presetSearch, setPresetSearch] = useState('');
  const [showNewPresetForm, setShowNewPresetForm] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetCategory, setNewPresetCategory] = useState('Mis Estilos');
  const [newPresetDesc, setNewPresetDesc] = useState('');
  const [showNewCatForm, setShowNewCatForm] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const presetImportRef = useRef<HTMLInputElement>(null);

  // History, Snapshots & Photo Clipboard (Stage 2 Engine reused cleanly per-photo!)
  const [historyStore, setHistoryStore] = useState<HistoryStore<PhotoDevelopState>>(() => {
    const base = createHistoryStore<PhotoDevelopState>({ maxEntries: 80, maxMedia: 32 });
    try {
      const raw = localStorage.getItem(PHOTO_SNAPSHOTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, SnapshotItem<PhotoDevelopState>[]>;
        if (parsed && typeof parsed === 'object') {
          return { ...base, snapshots: parsed };
        }
      }
    } catch {
      // ignore
    }
    return base;
  });
  const [clipboardPacket, setClipboardPacket] = useState<PhotoClipboardPacket | null>(() =>
    readPhotoClipboardPacket()
  );
  const [showSelectivePaste, setShowSelectivePaste] = useState(false);
  const [selectiveAttrs, setSelectiveAttrs] = useState<PhotoAttributeSelection>(DEFAULT_PHOTO_ATTR_SELECTION);
  const [comparingSnapshotId, setComparingSnapshotId] = useState<string | null>(null);
  const preCompareStateRef = useRef<PhotoDevelopState | null>(null);
  const isApplyingHistoryRef = useRef(false);
  const nextHistoryLabelRef = useRef<{ label: string; groupKey?: string } | null>(null);
  const prevRecordedRef = useRef<PhotoDevelopState | null>(null);
  const prevMediaKeyRef = useRef<string>('');

  // Export Modal State
  const [exportModalMode, setExportModalMode] = useState<'single' | 'batch' | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [exportProgressText, setExportProgressText] = useState('');

  // GPU Canvas refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<PhotoWebGLRenderer | null>(null);
  const draggingSplitRef = useRef(false);

  const activeMediaKey = activePhoto ? `photo-dev:${activePhoto.filePath || activePhoto.id}` : 'photo-dev:empty';
  const activeDevelop: PhotoDevelopState = useMemo(
    () => (activePhoto ? developByPhotoId[activePhoto.id] ?? DEFAULT_PHOTO_DEVELOP : DEFAULT_PHOTO_DEVELOP),
    [activePhoto, developByPhotoId]
  );
  const activeRawMeta = useMemo(
    () => (activePhoto ? rawMetaByPhotoId[activePhoto.id] ?? activePhoto.rawMeta ?? null : null),
    [activePhoto, rawMetaByPhotoId]
  );
  const activeRawParams: RawDevelopParams = useMemo(
    () => cloneRawDevelopParams(activeDevelop.raw),
    [activeDevelop.raw]
  );

  const updateRawParam = useCallback(
    <K extends keyof RawDevelopParams>(key: K, value: RawDevelopParams[K]) => {
      if (!activePhoto?.isRaw) return;
      setDevelopByPhotoId((prev) => {
        const cur = prev[activePhoto.id] ?? DEFAULT_PHOTO_DEVELOP;
        const nextRaw = {
          ...cloneRawDevelopParams(cur.raw),
          [key]: value,
        };
        return { ...prev, [activePhoto.id]: normalizePhotoDevelop({ ...cur, raw: nextRaw }) };
      });
      if (rawViewMode === 'preview') setRawViewMode('fast');
    },
    [activePhoto, rawViewMode]
  );

  // Stage 5: Asynchronous non-blocking 16-bit LibRaw decode when selecting a RAW or changing RAW sensor params
  useEffect(() => {
    if (!activePhoto?.isRaw || !activePhoto.filePath || !window.electronAPI?.rawDevelopFile) return;
    if (rawViewMode === 'preview') return;

    const effectiveParams: RawDevelopParams = {
      ...activeRawParams,
      qualityMode: rawViewMode === 'full' ? 'full' : 'fast',
      linearOutput: true,
    };
    const cacheKey = `${activePhoto.id}|${JSON.stringify(effectiveParams)}`;
    const existing = rawBufferCacheRef.current.get(activePhoto.id);
    if (existing && existing.key === cacheKey) return;

    let cancelled = false;
    const reqId = ++rawReqSeqRef.current;
    const timer = window.setTimeout(async () => {
      if (cancelled) return;
      setRawDecodingId(activePhoto.id);
      try {
        const res = await window.electronAPI!.rawDevelopFile!({
          filePath: activePhoto.filePath!,
          params: effectiveParams,
        });
        if (cancelled || reqId !== rawReqSeqRef.current) return;
        if (res.ok && res.rgb16Bytes && res.width && res.height) {
          const rgb16 = bytesToRgb16(res.rgb16Bytes);
          rawBufferCacheRef.current.set(
            activePhoto.id,
            {
              rgb16,
              width: res.width,
              height: res.height,
              key: cacheKey,
              qualityMode: effectiveParams.qualityMode,
              inputColorSpace: res.inputColorSpace ?? effectiveParams.outputSpace ?? 'srgb',
              inputLinear: res.inputLinear ?? true,
            },
            rgb16.byteLength,
            activePhoto.id
          );
          if (res.meta) {
            setRawMetaByPhotoId((prev) => ({ ...prev, [activePhoto.id]: res.meta! }));
          }
          setRawDecodeMsByPhotoId((prev) => ({ ...prev, [activePhoto.id]: res.decodeMs ?? 0 }));
          setRawBufferVersion((v) => v + 1);
        } else if (res.error) {
          onNotify?.(`LibRaw: ${res.error}`, 'error');
        }
      } catch (err) {
        if (!cancelled) {
          onNotify?.(err instanceof Error ? err.message : 'Error decodificando RAW 16-bit.', 'error');
        }
      } finally {
        if (!cancelled && reqId === rawReqSeqRef.current) {
          setRawDecodingId(null);
        }
      }
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activePhoto, activeRawParams, rawViewMode, onNotify]);

  // Pack A (Fase A1): Predictive RAW Filmstrip preloading (idx+1, idx-1) in fast 16-bit mode when idle
  useEffect(() => {
    if (!activePhoto || rawDecodingId !== null || rawViewMode === 'preview') return;
    if (!window.electronAPI?.rawDevelopFile || photos.length < 2) return;
    const idx = photos.findIndex((p) => p.id === activePhoto.id);
    if (idx < 0) return;

    const neighbors = [photos[idx + 1], photos[idx - 1]].filter(
      (p): p is LoadedStill => Boolean(p && p.isRaw && p.filePath)
    );
    if (neighbors.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      for (const nb of neighbors) {
        if (cancelled) return;
        const nbDev = developByPhotoId[nb.id] ?? DEFAULT_PHOTO_DEVELOP;
        const params: RawDevelopParams = {
          ...cloneRawDevelopParams(nbDev.raw),
          qualityMode: 'fast',
          linearOutput: true,
        };
        const cacheKey = `${nb.id}|${JSON.stringify(params)}`;
        const existing = rawBufferCacheRef.current.get(nb.id);
        if (existing && (existing.key === cacheKey || existing.qualityMode === 'full')) continue;

        try {
          const res = await window.electronAPI!.rawDevelopFile!({
            filePath: nb.filePath!,
            params,
          });
          if (cancelled) return;
          if (res.ok && res.rgb16Bytes && res.width && res.height) {
            const rgb16 = bytesToRgb16(res.rgb16Bytes);
            rawBufferCacheRef.current.set(
              nb.id,
              {
                rgb16,
                width: res.width,
                height: res.height,
                key: cacheKey,
                qualityMode: 'fast',
                inputColorSpace: res.inputColorSpace ?? params.outputSpace ?? 'srgb',
                inputLinear: res.inputLinear ?? true,
              },
              rgb16.byteLength,
              activePhoto.id
            );
            if (res.meta) {
              setRawMetaByPhotoId((prev) => ({ ...prev, [nb.id]: res.meta! }));
            }
            setRawDecodeMsByPhotoId((prev) => ({ ...prev, [nb.id]: res.decodeMs ?? 0 }));
          }
        } catch {
          // silent background preload
        }
      }
    }, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activePhoto, photos, rawDecodingId, rawViewMode, developByPhotoId]);

  // Pack A (Fase A4): Hydrate matching photos when a .gradesplit project loads photo edits
  useEffect(() => {
    if (!projectPhotoEdits || Object.keys(projectPhotoEdits).length === 0) return;
    setDevelopByPhotoId((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const ph of photos) {
        const key = getPhotoStorageKey(ph);
        const projDev = projectPhotoEdits[key];
        if (projDev && isPhotoDevelopIdentity(next[ph.id])) {
          next[ph.id] = normalizePhotoDevelop(projDev);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [projectPhotoEdits, photos]);

  // Pack A (Fase A4): Auto-recover sidecar (.intenza.json) or localStorage edits when selecting a photo
  useEffect(() => {
    if (!activePhoto) return;
    if (loadedSidecarIdsRef.current.has(activePhoto.id)) return;
    loadedSidecarIdsRef.current.add(activePhoto.id);

    // If photo already has non-identity edits in memory, do not overwrite
    if (!isPhotoDevelopIdentity(developByPhotoId[activePhoto.id])) return;

    const storageKey = getPhotoStorageKey(activePhoto);
    const applyRecovered = (recovered: PhotoDevelopState, fromSidecar: boolean) => {
      const normalized = normalizePhotoDevelop(recovered);
      if (isPhotoDevelopIdentity(normalized)) return;
      isApplyingHistoryRef.current = true;
      prevRecordedRef.current = clonePhotoDevelop(normalized);
      setDevelopByPhotoId((prev) => ({ ...prev, [activePhoto.id]: normalized }));
      setHistoryStore((prev) =>
        ensureTimeline(prev, `photo-dev:${activePhoto.filePath || activePhoto.id}`, normalized, `Recuperado · ${activePhoto.name}`)
      );
      if (fromSidecar) {
        setSidecarSavedByPhotoId((prev) => ({ ...prev, [activePhoto.id]: true }));
        if (activePhoto.filePath) writtenSidecarPathsRef.current.add(activePhoto.filePath);
      }
    };

    const projEdit = projectPhotoEdits?.[storageKey];
    if (projEdit && !isPhotoDevelopIdentity(projEdit)) {
      applyRecovered(projEdit, false);
      return;
    }

    let cancelled = false;
    (async () => {
      if (activePhoto.filePath && window.electronAPI?.photoReadSidecar) {
        try {
          const res = await window.electronAPI.photoReadSidecar(activePhoto.filePath);
          if (cancelled) return;
          if (res.ok && res.data && typeof res.data === 'object') {
            const payload = res.data as { develop?: Partial<PhotoDevelopState> } & Partial<PhotoDevelopState>;
            const rawDev = payload.develop ?? payload;
            applyRecovered(normalizePhotoDevelop(rawDev), true);
            return;
          }
        } catch {
          // fallback to localStorage
        }
      }
      if (cancelled) return;
      const localMap = readLocalPhotoEditsMap();
      if (localMap[storageKey]) {
        applyRecovered(localMap[storageKey], false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activePhoto, developByPhotoId, projectPhotoEdits]);

  // Pack A (Fase A4): Debounced auto-save to .intenza.json sidecar, localStorage, and .gradesplit project map
  useEffect(() => {
    if (!activePhoto) return;
    const storageKey = getPhotoStorageKey(activePhoto);
    const currentDev = developByPhotoId[activePhoto.id] ?? DEFAULT_PHOTO_DEVELOP;
    const isIdentity = isPhotoDevelopIdentity(currentDev);

    const timer = window.setTimeout(() => {
      writeLocalPhotoEditsEntry(storageKey, currentDev);

      if (onPhotoEditsMapChange) {
        const editsMap: Record<string, PhotoDevelopState> = {};
        for (const ph of photos) {
          const d = developByPhotoId[ph.id];
          if (d && !isPhotoDevelopIdentity(d)) {
            editsMap[getPhotoStorageKey(ph)] = d;
          }
        }
        onPhotoEditsMapChange(editsMap);
      }

      if (activePhoto.filePath && window.electronAPI?.photoWriteSidecar) {
        const alreadyHadSidecar = writtenSidecarPathsRef.current.has(activePhoto.filePath);
        if (!isIdentity || alreadyHadSidecar) {
          void window.electronAPI
            .photoWriteSidecar({
              photoPath: activePhoto.filePath,
              data: {
                schema: 'intenza-sidecar-v1',
                updatedAt: new Date().toISOString(),
                photoName: activePhoto.name,
                develop: currentDev,
              },
            })
            .then((res) => {
              if (res.ok) {
                writtenSidecarPathsRef.current.add(activePhoto.filePath!);
                setSidecarSavedByPhotoId((prev) => ({ ...prev, [activePhoto.id]: !isIdentity }));
              }
            });
        }
      }
    }, 650);

    return () => window.clearTimeout(timer);
  }, [activePhoto, developByPhotoId, onPhotoEditsMapChange, photos]);

  // Reset zoom/pan/eyedropper cleanly when switching photo
  useEffect(() => {
    setZoomScale(1);
    setPan({ x: 0, y: 0 });
    setWbPickMode(false);
    setHoverPreset(null);
  }, [activePhotoId]);

  const allPresets = useMemo(() => [...userPresets, ...BUILTIN_PHOTO_PRESETS], [userPresets]);
  const activePreset = useMemo(() => {
    if (!activePhoto) return null;
    const pid = appliedPresetByPhotoId[activePhoto.id];
    return pid ? allPresets.find((p) => p.id === pid) ?? null : null;
  }, [activePhoto, appliedPresetByPhotoId, allPresets]);
  const activePresetModified = useMemo(
    () => isDevelopModifiedFromPreset(activeDevelop, activePreset),
    [activeDevelop, activePreset]
  );

  const filteredPresets = useMemo(() => {
    const q = presetSearch.trim().toLowerCase();
    return allPresets.filter((p) => {
      if (selectedCategory !== 'ALL' && p.category !== selectedCategory) return false;
      if (q && !p.name.toLowerCase().includes(q) && !(p.description || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [allPresets, selectedCategory, presetSearch]);

  const setActiveDevelop = useCallback(
    (updater: PhotoDevelopState | ((prev: PhotoDevelopState) => PhotoDevelopState), silent = false) => {
      if (!activePhoto) return;
      if (silent) isApplyingHistoryRef.current = true;
      setDevelopByPhotoId((prev) => {
        const cur = prev[activePhoto.id] ?? DEFAULT_PHOTO_DEVELOP;
        const next = typeof updater === 'function' ? updater(cur) : updater;
        return { ...prev, [activePhoto.id]: normalizePhotoDevelop(next) };
      });
    },
    [activePhoto]
  );

  const updateField = useCallback(
    <K extends keyof PhotoDevelopState>(key: K, value: PhotoDevelopState[K]) => {
      setActiveDevelop((prev) => ({ ...prev, [key]: value }));
    },
    [setActiveDevelop]
  );

  // Sync clipboard events
  useEffect(() => {
    const onClip = (ev: Event) => {
      const detail = (ev as CustomEvent<PhotoClipboardPacket>).detail;
      setClipboardPacket(detail ?? readPhotoClipboardPacket());
    };
    window.addEventListener(PHOTO_CLIPBOARD_EVENT, onClip);
    return () => window.removeEventListener(PHOTO_CLIPBOARD_EVENT, onClip);
  }, []);

  // Persist snapshots
  useEffect(() => {
    try {
      localStorage.setItem(PHOTO_SNAPSHOTS_KEY, JSON.stringify(historyStore.snapshots));
    } catch {
      // ignore
    }
  }, [historyStore.snapshots]);

  // Per-photo History tracking
  useEffect(() => {
    if (!activePhoto) return;
    if (prevMediaKeyRef.current !== activeMediaKey) {
      prevMediaKeyRef.current = activeMediaKey;
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      prevRecordedRef.current = clonePhotoDevelop(activeDevelop);
      setHistoryStore((prev) =>
        ensureTimeline(prev, activeMediaKey, activeDevelop, `Inicio · ${activePhoto.name}`)
      );
      return;
    }
    if (isApplyingHistoryRef.current) {
      isApplyingHistoryRef.current = false;
      prevRecordedRef.current = clonePhotoDevelop(activeDevelop);
      return;
    }
    if (comparingSnapshotId) {
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
    }
    const meta = nextHistoryLabelRef.current ?? inferPhotoEditMeta(prevRecordedRef.current, activeDevelop);
    nextHistoryLabelRef.current = null;
    const baseline = prevRecordedRef.current ?? activeDevelop;
    prevRecordedRef.current = clonePhotoDevelop(activeDevelop);
    setHistoryStore((prev) =>
      pushHistoryState(prev, activeMediaKey, activeDevelop, meta.label, {
        groupKey: meta.groupKey,
        coalesceMs: 500,
        baselineState: baseline,
      })
    );
  }, [activeMediaKey, activePhoto, activeDevelop, comparingSnapshotId]);

  const activeTimeline = useMemo(
    () => getActiveTimeline(historyStore, activeMediaKey),
    [historyStore, activeMediaKey]
  );
  const activeSnapshots = useMemo(
    () => listSnapshots(historyStore, activeMediaKey),
    [historyStore, activeMediaKey]
  );
  const canUndo = useMemo(() => canUndoHistory(historyStore, activeMediaKey), [historyStore, activeMediaKey]);
  const canRedo = useMemo(() => canRedoHistory(historyStore, activeMediaKey), [historyStore, activeMediaKey]);

  const handleUndo = useCallback(() => {
    setComparingSnapshotId(null);
    preCompareStateRef.current = null;
    setHistoryStore((prev) => {
      const res = undoHistory(prev, activeMediaKey);
      if (res.entry) {
        setActiveDevelop(res.entry.state, true);
        onNotify?.(`Deshacer (Foto): ${res.entry.label}`, 'info');
      }
      return res.store;
    });
  }, [activeMediaKey, onNotify, setActiveDevelop]);

  const handleRedo = useCallback(() => {
    setComparingSnapshotId(null);
    preCompareStateRef.current = null;
    setHistoryStore((prev) => {
      const res = redoHistory(prev, activeMediaKey);
      if (res.entry) {
        setActiveDevelop(res.entry.state, true);
        onNotify?.(`Rehacer (Foto): ${res.entry.label}`, 'info');
      }
      return res.store;
    });
  }, [activeMediaKey, onNotify, setActiveDevelop]);

  const handleJumpHistory = useCallback(
    (index: number) => {
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      setHistoryStore((prev) => {
        const res = jumpToHistoryIndex(prev, activeMediaKey, index);
        if (res.entry) {
          setActiveDevelop(res.entry.state, true);
          onNotify?.(`Estado restaurado: ${res.entry.label}`, 'info');
        }
        return res.store;
      });
    },
    [activeMediaKey, onNotify, setActiveDevelop]
  );

  const handleSaveSnapshot = useCallback(
    (name: string) => {
      const stateToSave =
        comparingSnapshotId && preCompareStateRef.current ? preCompareStateRef.current : activeDevelop;
      setHistoryStore((prev) => {
        const { store, snapshot } = createHistorySnapshot(prev, activeMediaKey, name, stateToSave);
        onNotify?.(`Instantánea fotográfica guardada: ${snapshot.name}`, 'success');
        return store;
      });
    },
    [activeDevelop, activeMediaKey, comparingSnapshotId, onNotify]
  );

  const handleToggleCompareSnapshot = useCallback(
    (snap: SnapshotItem<PhotoDevelopState>) => {
      if (comparingSnapshotId === snap.id) {
        setComparingSnapshotId(null);
        if (preCompareStateRef.current) {
          setActiveDevelop(preCompareStateRef.current, true);
          preCompareStateRef.current = null;
        }
        return;
      }
      if (!comparingSnapshotId) {
        preCompareStateRef.current = clonePhotoDevelop(activeDevelop);
      }
      setComparingSnapshotId(snap.id);
      setActiveDevelop(snap.state, true);
    },
    [activeDevelop, comparingSnapshotId, setActiveDevelop]
  );

  const handleRestoreSnapshot = useCallback(
    (snap: SnapshotItem<PhotoDevelopState>) => {
      setComparingSnapshotId(null);
      preCompareStateRef.current = null;
      nextHistoryLabelRef.current = { label: `Instantánea: ${snap.name}` };
      setActiveDevelop(snap.state, false);
      onNotify?.(`Instantánea restaurada: ${snap.name}`, 'success');
    },
    [onNotify, setActiveDevelop]
  );

  const handleDeleteSnapshot = useCallback(
    (snapshotId: string) => {
      if (comparingSnapshotId === snapshotId) {
        setComparingSnapshotId(null);
        if (preCompareStateRef.current) {
          setActiveDevelop(preCompareStateRef.current, true);
          preCompareStateRef.current = null;
        }
      }
      setHistoryStore((prev) => deleteHistorySnapshot(prev, activeMediaKey, snapshotId));
    },
    [activeMediaKey, comparingSnapshotId, setActiveDevelop]
  );

  // Copy / Paste Photo Adjustments
  const handleCopyAdjustments = useCallback(() => {
    if (!activePhoto) return;
    const pkt: PhotoClipboardPacket = {
      schema: 'intenza-photo-clipboard-v1',
      copiedAt: Date.now(),
      sourceLabel: activePhoto.name,
      develop: clonePhotoDevelop(activeDevelop),
    };
    savePhotoClipboardPacket(pkt);
    setClipboardPacket(pkt);
    onNotify?.(`Ajustes fotográficos copiados de ${activePhoto.name}`, 'success');
  }, [activeDevelop, activePhoto, onNotify]);

  const handlePasteAdjustments = useCallback(
    (selection?: Partial<PhotoAttributeSelection>) => {
      const pkt = clipboardPacket ?? readPhotoClipboardPacket();
      if (!pkt) {
        onNotify?.('No hay ajustes fotográficos copiados (usa Ctrl+C primero).', 'info');
        return;
      }
      const next = applyPhotoClipboardSelective(pkt, activeDevelop, selection);
      nextHistoryLabelRef.current = { label: `Pegar ajustes (${pkt.sourceLabel})` };
      setActiveDevelop(next, false);
      onNotify?.(`Ajustes pegados desde ${pkt.sourceLabel}`, 'success');
    },
    [activeDevelop, clipboardPacket, onNotify, setActiveDevelop]
  );

  // Expose bridge to App.tsx menu bar & keyboard shortcuts
  useEffect(() => {
    if (!onEditBridgeChange) return;
    onEditBridgeChange({
      undo: handleUndo,
      redo: handleRedo,
      canUndo,
      canRedo,
      copyAdjustments: handleCopyAdjustments,
      pasteAdjustments: () => handlePasteAdjustments(),
      openSelectivePaste: () => {
        if (!clipboardPacket && !readPhotoClipboardPacket()) {
          onNotify?.('Primero copia ajustes fotográficos con Ctrl+C.', 'info');
          return;
        }
        setShowSelectivePaste(true);
      },
      saveQuickSnapshot: () => handleSaveSnapshot(`Snapshot ${activeSnapshots.length + 1}`),
      openHistoryTab: () => setRightTab('history'),
      hasClipboard: Boolean(clipboardPacket),
    });
    return () => onEditBridgeChange(null);
  }, [
    activeSnapshots.length,
    canRedo,
    canUndo,
    clipboardPacket,
    handleCopyAdjustments,
    handlePasteAdjustments,
    handleRedo,
    handleSaveSnapshot,
    handleUndo,
    onEditBridgeChange,
    onNotify,
  ]);

  // Local PhotoStudio navigation & Space-Pan shortcuts (←/→ filmstrip, \ quick original peek, Space pan, Esc cancel WB)
  useEffect(() => {
    const isInputTarget = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      return Boolean(
        el &&
          (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputTarget(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod && e.key === 'Tab') {
        e.preventDefault();
        setFocusMode((v) => !v);
        return;
      }
      if (!mod && e.code === 'Space') {
        e.preventDefault();
        setSpacePanMode(true);
        return;
      }
      if (e.key === 'Escape') {
        if (wbPickMode) {
          setWbPickMode(false);
          return;
        }
        if (cropEditMode) {
          setCropEditMode(false);
          return;
        }
      }
      if (!mod && e.key === 'Enter' && cropEditMode) {
        e.preventDefault();
        setCropEditMode(false);
        return;
      }
      if (!mod && (e.key === 'j' || e.key === 'J') && activePhoto) {
        e.preventDefault();
        setShowClipping((v) => !v);
        return;
      }
      if (!mod && (e.key === 'c' || e.key === 'C') && activePhoto) {
        e.preventDefault();
        setCropEditMode((v) => !v);
        return;
      }
      if (!mod && activePhoto && ['1', '2', '3', '4', '5'].includes(e.key)) {
        const star = Number(e.key);
        setCullByPhotoId((prev) => {
          const cur = prev[activePhoto.id] ?? { rating: 0, flag: 'none' as const };
          return { ...prev, [activePhoto.id]: { ...cur, rating: cur.rating === star ? 0 : star } };
        });
        return;
      }
      if (!mod && activePhoto && (e.key === 'p' || e.key === 'P')) {
        setCullByPhotoId((prev) => {
          const cur = prev[activePhoto.id] ?? { rating: 0, flag: 'none' as const };
          return { ...prev, [activePhoto.id]: { ...cur, flag: 'pick' } };
        });
        return;
      }
      if (!mod && activePhoto && (e.key === 'x' || e.key === 'X')) {
        setCullByPhotoId((prev) => {
          const cur = prev[activePhoto.id] ?? { rating: 0, flag: 'none' as const };
          return { ...prev, [activePhoto.id]: { ...cur, flag: 'reject' } };
        });
        return;
      }
      if (!mod && activePhoto && (e.key === 'u' || e.key === 'U')) {
        setCullByPhotoId((prev) => {
          const cur = prev[activePhoto.id] ?? { rating: 0, flag: 'none' as const };
          return { ...prev, [activePhoto.id]: { ...cur, flag: 'none' } };
        });
        return;
      }
      if (!mod && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && photos.length > 1) {
        const idx = photos.findIndex((p) => p.id === activePhoto?.id);
        if (idx >= 0) {
          e.preventDefault();
          const delta = e.key === 'ArrowRight' ? 1 : -1;
          const next = photos[(idx + delta + photos.length) % photos.length];
          setActivePhotoId(next.id);
        }
      } else if (!mod && e.key === '\\') {
        e.preventDefault();
        setHoldOriginal((v) => !v);
      } else if (!mod && e.key === '0') {
        setZoomScale(1);
        setPan({ x: 0, y: 0 });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePanMode(false);
        panDragStartRef.current = null;
        setIsPanning(false);
      }
    };
    const onBlur = () => {
      setSpacePanMode(false);
      panDragStartRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [activePhoto?.id, cropEditMode, photos, wbPickMode]);

  // Pack A (Fase A3): Continuous cursor-centered mouse wheel zoom (1.0x .. 6.0x)
  useEffect(() => {
    const wrap = stageWrapRef.current;
    if (!wrap) return;
    const onWheel = (e: WheelEvent) => {
      if (!activePhoto) return;
      e.preventDefault();
      const prevScale = zoomScaleRef.current;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextScale = Math.max(1, Math.min(6, +(prevScale * factor).toFixed(3)));
      if (Math.abs(nextScale - prevScale) < 0.001) return;

      if (nextScale <= 1.005) {
        setZoomScale(1);
        setPan({ x: 0, y: 0 });
        return;
      }

      const rect = wrap.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width * 0.5);
      const cy = e.clientY - (rect.top + rect.height * 0.5);
      const ratio = nextScale / prevScale;
      const prevPan = panRef.current;
      const nextX = cx - (cx - prevPan.x) * ratio;
      const nextY = cy - (cy - prevPan.y) * ratio;
      setZoomScale(nextScale);
      setPan({ x: nextX, y: nextY });
    };
    wrap.addEventListener('wheel', onWheel, { passive: false });
    return () => wrap.removeEventListener('wheel', onWheel);
  }, [activePhoto]);

  // Pack A (Fase A3): Direct White-Balance Eyedropper on photo/RAW (5x5 sample -> solveWhiteBalanceFromRgb)
  const handlePickWhiteBalanceAtClient = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas || !activePhoto) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const u = Math.max(0, Math.min(0.999, (clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(0.999, (clientY - rect.top) / rect.height));

      // Map preview UV through active crop (approximate inverse) so WB samples the clicked feature
      const crop = activeDevelop.crop ?? DEFAULT_PHOTO_CROP;
      const srcU = Math.max(0, Math.min(0.999, crop.x + u * crop.w));
      const srcV = Math.max(0, Math.min(0.999, crop.y + v * crop.h));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let count = 0;

      const rawOverride =
        activePhoto.isRaw && rawViewMode !== 'preview'
          ? rawBufferCacheRef.current.get(activePhoto.id) ?? null
          : null;

      if (rawOverride) {
        const cx = Math.floor(srcU * rawOverride.width);
        const cy = Math.floor(srcV * rawOverride.height);
        for (let dy = -2; dy <= 2; dy++) {
          const py = Math.max(0, Math.min(rawOverride.height - 1, cy + dy));
          for (let dx = -2; dx <= 2; dx++) {
            const px = Math.max(0, Math.min(rawOverride.width - 1, cx + dx));
            const idx = (py * rawOverride.width + px) * 3;
            sumR += rawOverride.rgb16[idx] / 65535;
            sumG += rawOverride.rgb16[idx + 1] / 65535;
            sumB += rawOverride.rgb16[idx + 2] / 65535;
            count++;
          }
        }
      } else {
        const sampleCanvas = document.createElement('canvas');
        const sw = Math.min(1024, activePhoto.width);
        const sh = Math.max(1, Math.round((sw / Math.max(1, activePhoto.width)) * activePhoto.height));
        sampleCanvas.width = sw;
        sampleCanvas.height = sh;
        const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(activePhoto.source, 0, 0, sw, sh);
          const cx = Math.floor(srcU * sw);
          const cy = Math.floor(srcV * sh);
          const x0 = Math.max(0, cx - 2);
          const y0 = Math.max(0, cy - 2);
          const pw = Math.min(sw - x0, 5);
          const ph = Math.min(sh - y0, 5);
          const data = ctx.getImageData(x0, y0, pw, ph).data;
          for (let i = 0; i < data.length; i += 4) {
            sumR += data[i] / 255;
            sumG += data[i + 1] / 255;
            sumB += data[i + 2] / 255;
            count++;
          }
        }
      }

      if (count === 0) return;
      const r = sumR / count;
      const g = sumG / count;
      const b = sumB / count;
      const solved = solveWhiteBalanceFromRgb(r, g, b);
      const nextTemp = Math.max(-100, Math.min(100, Math.round(solved.temp * 100)));
      const nextTint = Math.max(-100, Math.min(100, Math.round(solved.tint * 100)));

      nextHistoryLabelRef.current = { label: `Cuentagotas WB (${nextTemp >= 0 ? '+' : ''}${nextTemp} / ${nextTint >= 0 ? '+' : ''}${nextTint})` };
      setActiveDevelop((prev) => ({
        ...prev,
        temp: nextTemp,
        tint: nextTint,
      }));
      setWbPickMode(false);
      onNotify?.(
        `Balance de blancos calibrado · Temp ${nextTemp >= 0 ? '+' : ''}${nextTemp}, Matiz ${nextTint >= 0 ? '+' : ''}${nextTint}`,
        'success'
      );
    },
    [activeDevelop.crop, activePhoto, onNotify, rawViewMode, setActiveDevelop]
  );

  // Pack A (Fase A3): Non-destructive Crop, Straighten & 90-deg Rotation helpers
  const activeCrop: PhotoCropState = useMemo(
    () => ({ ...DEFAULT_PHOTO_CROP, ...(activeDevelop.crop ?? {}) }),
    [activeDevelop.crop]
  );

  const updateCrop = useCallback(
    (patch: Partial<PhotoCropState>, label?: string) => {
      if (label) nextHistoryLabelRef.current = { label };
      setActiveDevelop((prev) => {
        const cur: PhotoCropState = { ...DEFAULT_PHOTO_CROP, ...(prev.crop ?? {}) };
        const next: PhotoCropState = { ...cur, ...patch };
        next.w = Math.max(0.08, Math.min(1, next.w));
        next.h = Math.max(0.08, Math.min(1, next.h));
        next.x = Math.max(0, Math.min(1 - next.w, next.x));
        next.y = Math.max(0, Math.min(1 - next.h, next.y));
        return { ...prev, crop: next };
      });
    },
    [setActiveDevelop]
  );

  const handleApplyAspectPreset = useCallback(
    (preset: PhotoAspectPreset) => {
      if (!activePhoto) return;
      const rect = computeAspectCropRect(preset, activePhoto.width, activePhoto.height, activeCrop.rotate90);
      updateCrop({ ...rect, aspectPreset: preset }, `Recorte ${preset}`);
    },
    [activeCrop.rotate90, activePhoto, updateCrop]
  );

  const handleRotate90 = useCallback(
    (delta: 90 | -90) => {
      const nextRot = (((activeCrop.rotate90 + delta) % 360) + 360) % 360 as 0 | 90 | 180 | 270;
      const rect =
        activePhoto && activeCrop.aspectPreset !== 'original' && activeCrop.aspectPreset !== 'free'
          ? computeAspectCropRect(activeCrop.aspectPreset, activePhoto.width, activePhoto.height, nextRot)
          : { x: activeCrop.x, y: activeCrop.y, w: activeCrop.w, h: activeCrop.h };
      updateCrop({ rotate90: nextRot, ...rect }, `Rotar ${delta > 0 ? '+90°' : '-90°'}`);
    },
    [activeCrop, activePhoto, updateCrop]
  );

  // Stage D: Look Layer helpers (Film Engine 14 profiles + .cube LUTs with Log-LUT warning + sidecar auto-recovery)
  const activeLook: PhotoLookState = useMemo(
    () => ({ ...DEFAULT_PHOTO_LOOK, ...(activeDevelop.look ?? {}) }),
    [activeDevelop.look]
  );

  const activeCubeKey = activeLook.kind === 'cube' ? (activeLook.cubePath || activeLook.cubeName || '') : '';
  const activeCubeEntry = useMemo(() => {
    void cubeLutVersion;
    return activeCubeKey ? cubeLutsByKeyRef.current.get(activeCubeKey) ?? null : null;
  }, [activeCubeKey, cubeLutVersion]);

  // Stage E: Independent `.cube` LUT resolution for Snapshot A in A/B split comparison
  const compareCubeKeyA =
    compareStateA?.look?.kind === 'cube'
      ? (compareStateA.look.cubePath || compareStateA.look.cubeName || '')
      : '';
  const compareCubeEntryA = useMemo(() => {
    void cubeLutVersion;
    return compareCubeKeyA ? cubeLutsByKeyRef.current.get(compareCubeKeyA) ?? null : null;
  }, [compareCubeKeyA, cubeLutVersion]);

  useEffect(() => {
    const p = compareStateA?.look?.kind === 'cube' ? compareStateA.look.cubePath : undefined;
    if (!p || cubeLutsByKeyRef.current.has(p) || !window.electronAPI?.readLutTextByPath) return;
    let cancelled = false;
    void window.electronAPI.readLutTextByPath(p).then((res) => {
      if (cancelled || !res?.content) return;
      try {
        const audited = parseAndAuditPhotoCubeLut(res.content, { name: res.name, relPath: res.filePath });
        cubeLutsByKeyRef.current.set(p, { lut: audited.lut, warning: audited.warningMessage });
        setCubeLutVersion((v) => v + 1);
      } catch {
        // ignore
      }
    });
    return () => {
      cancelled = true;
    };
  }, [compareStateA?.look?.kind, compareStateA?.look?.cubePath]);

  // Auto-load saved .cube LUT from disk when reopening a photo via sidecar `.intenza.json` or `.gradesplit` project
  useEffect(() => {
    if (activeLook.kind !== 'cube' || !activeLook.cubePath) return;
    if (cubeLutsByKeyRef.current.has(activeLook.cubePath)) return;
    if (!window.electronAPI?.readLutTextByPath) return;
    let cancelled = false;
    void window.electronAPI.readLutTextByPath(activeLook.cubePath).then((res) => {
      if (cancelled || !res?.content) return;
      try {
        const audited = parseAndAuditPhotoCubeLut(res.content, { name: res.name, relPath: res.filePath });
        cubeLutsByKeyRef.current.set(activeLook.cubePath!, {
          lut: audited.lut,
          warning: audited.warningMessage,
        });
        setCubeLutVersion((v) => v + 1);
      } catch {
        // ignore missing/corrupt external LUT
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeLook.kind, activeLook.cubePath]);

  const ensureCubeLutLoaded = useCallback(async (look?: PhotoLookState | null): Promise<CompiledLut3D | null> => {
    if (!look || look.kind !== 'cube') return null;
    const key = look.cubePath || look.cubeName || '';
    if (!key) return null;
    const cached = cubeLutsByKeyRef.current.get(key);
    if (cached) return cached.lut;
    if (!look.cubePath || !window.electronAPI?.readLutTextByPath) return null;
    try {
      const res = await window.electronAPI.readLutTextByPath(look.cubePath);
      if (!res?.content) return null;
      const audited = parseAndAuditPhotoCubeLut(res.content, { name: res.name, relPath: res.filePath });
      cubeLutsByKeyRef.current.set(look.cubePath, {
        lut: audited.lut,
        warning: audited.warningMessage,
      });
      setCubeLutVersion((v) => v + 1);
      return audited.lut;
    } catch {
      return null;
    }
  }, []);

  const updateLook = useCallback(
    (patch: Partial<PhotoLookState>, label?: string) => {
      if (label) nextHistoryLabelRef.current = { label };
      setActiveDevelop((prev) => {
        const cur: PhotoLookState = { ...DEFAULT_PHOTO_LOOK, ...(prev.look ?? {}) };
        return { ...prev, look: { ...cur, ...patch } };
      });
    },
    [setActiveDevelop]
  );

  const applyParsedCubeLut = useCallback(
    (content: string, name: string, filePath?: string) => {
      try {
        const audited = parseAndAuditPhotoCubeLut(content, { name, relPath: filePath });
        const key = filePath || audited.title || name;
        cubeLutsByKeyRef.current.set(key, { lut: audited.lut, warning: audited.warningMessage });
        setCubeLutVersion((v) => v + 1);
        updateLook(
          {
            kind: 'cube',
            cubeName: audited.title || name,
            cubePath: filePath,
            intensity: activeLook.kind === 'cube' ? activeLook.intensity : 65,
          },
          `Look LUT: ${audited.title || name}`
        );
        if (audited.isLogOrDwgWarning) {
          onNotify?.(
            `LUT "${audited.title || name}" cargada con aviso: parece diseñada para video Log/DWG.`,
            'info'
          );
        } else {
          onNotify?.(`LUT "${audited.title || name}" (${audited.lut.size}³) aplicada como Look.`, 'success');
        }
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : 'No se pudo leer el archivo .cube.', 'error');
      }
    },
    [activeLook.intensity, activeLook.kind, onNotify, updateLook]
  );

  const handleBrowseCubeLut = useCallback(async () => {
    if (window.electronAPI?.openCubeLutDialog) {
      const picked = await window.electronAPI.openCubeLutDialog();
      if (picked?.content) {
        applyParsedCubeLut(picked.content, picked.name, picked.filePath);
      }
      return;
    }
    cubeFileInputRef.current?.click();
  }, [applyParsedCubeLut]);

  const handleScanLocalPcLuts = useCallback(async () => {
    if (!window.electronAPI?.scanLocalLuts || scanningLocalLuts) return;
    setScanningLocalLuts(true);
    try {
      const lib = await window.electronAPI.scanLocalLuts();
      setLocalPcLuts(lib?.items ?? []);
      if ((lib?.items?.length ?? 0) === 0) {
        onNotify?.('No se encontraron archivos .cube en las carpetas locales de LUTs.', 'info');
      }
    } catch {
      onNotify?.('No se pudieron escanear las LUTs locales de la PC.', 'error');
    } finally {
      setScanningLocalLuts(false);
    }
  }, [onNotify, scanningLocalLuts]);

  const handleSelectLocalPcLut = useCallback(
    async (entry: LocalLutItem) => {
      if (!window.electronAPI?.readLutTextByPath) return;
      const cached = cubeLutsByKeyRef.current.get(entry.filePath);
      if (cached) {
        updateLook(
          {
            kind: 'cube',
            cubeName: entry.name,
            cubePath: entry.filePath,
            intensity: activeLook.kind === 'cube' ? activeLook.intensity : 65,
          },
          `Look LUT: ${entry.name}`
        );
        return;
      }
      const res = await window.electronAPI.readLutTextByPath(entry.filePath);
      if (res?.content) {
        applyParsedCubeLut(res.content, entry.name, entry.filePath);
      }
    },
    [activeLook.intensity, activeLook.kind, applyParsedCubeLut, updateLook]
  );

  const handleAutoTone = useCallback(() => {
    if (!activePhoto) return;
    const rawBuf =
      activePhoto.isRaw && rawViewMode !== 'preview'
        ? rawBufferCacheRef.current.get(activePhoto.id) ?? null
        : null;
    let res: ReturnType<typeof computeAutoPhotoDevelop>;
    if (rawBuf) {
      res = computeAutoPhotoDevelop({
        rgb16: rawBuf.rgb16,
        width: rawBuf.width,
        height: rawBuf.height,
        inputLinear: rawBuf.inputLinear,
      });
    } else {
      const c = document.createElement('canvas');
      const w = Math.min(320, Math.max(32, activePhoto.width));
      const h = Math.max(32, Math.round((w * activePhoto.height) / Math.max(1, activePhoto.width)));
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(activePhoto.source, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      c.width = 0;
      c.height = 0;
      res = computeAutoPhotoDevelop({ rgba: data, width: w, height: h });
    }
    nextHistoryLabelRef.current = { label: 'Auto-revelado inteligente' };
    setActiveDevelop((prev) => ({ ...prev, ...res.patch }), false);
    onNotify?.(
      `Auto-revelado aplicado (Exp ${res.patch.exposure && res.patch.exposure >= 0 ? '+' : ''}${(res.patch.exposure ?? 0).toFixed(2)} EV · Contraste ${res.patch.contrast ?? 0}).`,
      'success'
    );
  }, [activePhoto, onNotify, rawViewMode, setActiveDevelop]);

  const visibleFilmstripPhotos = useMemo(() => {
    if (filmstripFilter === 'all') return photos;
    return photos.filter((p) => {
      const c = cullByPhotoId[p.id];
      if (filmstripFilter === 'pick') return c?.flag === 'pick';
      if (filmstripFilter === 'rated3') return (c?.rating ?? 0) >= 3;
      if (filmstripFilter === 'unrejected') return c?.flag !== 'reject';
      return true;
    });
  }, [cullByPhotoId, filmstripFilter, photos]);

  // Pack A + Stage E: Effective preview state supports Preset Hover & Live Film Look Hover without mutating Undo!
  const effectivePreviewDevelop = useMemo(() => {
    if (hoverPreset) {
      return normalizePhotoDevelop({
        ...hoverPreset.develop,
        raw: activeDevelop.raw,
        crop: activeDevelop.crop,
      });
    }
    if (hoverLook) {
      return normalizePhotoDevelop({
        ...activeDevelop,
        look: hoverLook,
      });
    }
    return activeDevelop;
  }, [hoverPreset, hoverLook, activeDevelop]);

  const activeMasksList: PhotoLocalMask[] = useMemo(() => activeDevelop.masks ?? [], [activeDevelop.masks]);
  const selectedMaskIndex = useMemo(() => {
    if (activeMasksList.length === 0) return -1;
    const idx = activeMasksList.findIndex((m) => m.id === selectedMaskId);
    return idx >= 0 ? idx : 0;
  }, [activeMasksList, selectedMaskId]);
  const selectedMask = selectedMaskIndex >= 0 ? activeMasksList[selectedMaskIndex] : null;
  const activeMaskOverlayIdx = rightTab === 'masks' && showMaskOverlay ? selectedMaskIndex : -1;

  // Init WebGL2 Photo Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new PhotoWebGLRenderer(canvas);
    if (renderer.isReady()) {
      rendererRef.current = renderer;
    }
    return () => {
      renderer.dispose();
      rendererRef.current = null;
    };
  }, []);

  // Render live 60 FPS GPU preview (with clean CPU fallback) — uses 16-bit LibRaw buffer when available!
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activePhoto) return;
    const rawOverride =
      activePhoto.isRaw && rawViewMode !== 'preview'
        ? rawBufferCacheRef.current.get(activePhoto.id) ?? null
        : null;

    const renderer = rendererRef.current;
    if (renderer && renderer.isReady()) {
      renderer.render({
        still: activePhoto,
        raw16Override: rawOverride,
        develop: effectivePreviewDevelop,
        compareDevelopA: compareStateA,
        lookLut: activeCubeEntry?.lut ?? null,
        lookLutA: compareCubeEntryA?.lut ?? null,
        maskOverlayIdx: activeMaskOverlayIdx,
        showClipping,
        suppressCropPreview: cropEditMode,
        compareMode,
        splitPos,
        bypassOriginal: holdOriginal,
      });
      return;
    }

    // CPU fallback if WebGL2 unavailable
    if (rawOverride) {
      const out = developPhotoBuffer({
        rgb16: rawOverride.rgb16,
        width: rawOverride.width,
        height: rawOverride.height,
        develop: holdOriginal ? DEFAULT_PHOTO_DEVELOP : effectivePreviewDevelop,
        inputColorSpace: rawOverride.inputColorSpace,
        inputLinear: rawOverride.inputLinear,
        lookLut: activeCubeEntry?.lut ?? null,
      });
      if (canvas.width !== rawOverride.width || canvas.height !== rawOverride.height) {
        canvas.width = rawOverride.width;
        canvas.height = rawOverride.height;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(out.rgba8), rawOverride.width, rawOverride.height), 0, 0);
      return;
    }

    const maxEdge = 1280;
    const scale = Math.min(1, maxEdge / Math.max(1, activePhoto.width, activePhoto.height));
    const w = Math.max(16, Math.round(activePhoto.width * scale));
    const h = Math.max(16, Math.round(activePhoto.height * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.drawImage(activePhoto.source, 0, 0, w, h);
    if (holdOriginal) return;
    const img = ctx.getImageData(0, 0, w, h);
    const out = developPhotoBuffer({
      rgba: img.data,
      width: w,
      height: h,
      develop: effectivePreviewDevelop,
      lookLut: activeCubeEntry?.lut ?? null,
    });
    ctx.putImageData(new ImageData(new Uint8ClampedArray(out.rgba8), w, h), 0, 0);
  }, [activePhoto, effectivePreviewDevelop, compareMode, splitPos, holdOriginal, compareStateA, rawViewMode, rawBufferVersion, activeCubeEntry, compareCubeEntryA, activeMaskOverlayIdx, showClipping, cropEditMode]);

  // Preset Handlers (preserves existing crop/rotation just like Lightroom!)
  const handleApplyPresetToCurrent = useCallback(
    (preset: PhotoPreset) => {
      if (!activePhoto) return;
      setHoverPreset(null);
      nextHistoryLabelRef.current = { label: `Preset: ${preset.name}` };
      const cloned = applyPhotoPresetNonDestructive(preset);
      setActiveDevelop((prev) => ({ ...cloned, crop: prev.crop }), false);
      setAppliedPresetByPhotoId((prev) => ({ ...prev, [activePhoto.id]: preset.id }));
      onNotify?.(`Preset "${preset.name}" aplicado (editable sin alterar el original).`, 'success');
    },
    [activePhoto, onNotify, setActiveDevelop]
  );

  const batchTargetPhotos = useMemo(() => {
    const checked = photos.filter((p) => selectedBatchIds[p.id]);
    return checked.length > 0 ? checked : photos;
  }, [photos, selectedBatchIds]);

  const handleApplyPresetToBatch = useCallback(
    (preset: PhotoPreset) => {
      if (batchTargetPhotos.length === 0) return;
      setHoverPreset(null);
      setDevelopByPhotoId((prev) => {
        const next = { ...prev };
        for (const ph of batchTargetPhotos) {
          const existingCrop = prev[ph.id]?.crop;
          next[ph.id] = { ...applyPhotoPresetNonDestructive(preset), crop: existingCrop };
        }
        return next;
      });
      setAppliedPresetByPhotoId((prev) => {
        const next = { ...prev };
        for (const ph of batchTargetPhotos) {
          next[ph.id] = preset.id;
        }
        return next;
      });
      onNotify?.(
        `Preset "${preset.name}" aplicado por lotes a ${batchTargetPhotos.length} fotografía(s).`,
        'success'
      );
    },
    [batchTargetPhotos, onNotify]
  );

  const handleCreatePreset = useCallback(() => {
    const name = newPresetName.trim();
    if (!name) return;
    const cat = newPresetCategory.trim() || 'Mis Estilos';
    const created = createUserPhotoPreset({
      name,
      category: cat,
      description: newPresetDesc,
      develop: activeDevelop,
    });
    const nextPresets = [created, ...userPresets];
    setUserPresets(nextPresets);
    saveUserPhotoPresets(nextPresets);
    if (!categories.includes(cat)) {
      const nextCats = [...categories, cat];
      setCategories(nextCats);
      savePhotoCategories(nextCats);
    }
    if (activePhoto) {
      setAppliedPresetByPhotoId((prev) => ({ ...prev, [activePhoto.id]: created.id }));
    }
    setNewPresetName('');
    setNewPresetDesc('');
    setShowNewPresetForm(false);
    onNotify?.(`Preset "${created.name}" guardado en "${cat}".`, 'success');
  }, [activeDevelop, activePhoto, categories, newPresetCategory, newPresetDesc, newPresetName, onNotify, userPresets]);

  const handleAddCategory = useCallback(() => {
    const clean = newCatName.trim();
    if (!clean) return;
    if (!categories.includes(clean)) {
      const next = [...categories, clean];
      setCategories(next);
      savePhotoCategories(next);
    }
    setSelectedCategory(clean);
    setNewPresetCategory(clean);
    setNewCatName('');
    setShowNewCatForm(false);
    onNotify?.(`Colección "${clean}" creada.`, 'success');
  }, [categories, newCatName, onNotify]);

  const handleDeleteUserPreset = useCallback(
    (preset: PhotoPreset) => {
      if (preset.builtIn) return;
      const next = userPresets.filter((p) => p.id !== preset.id);
      setUserPresets(next);
      saveUserPhotoPresets(next);
      onNotify?.(`Preset "${preset.name}" eliminado.`, 'info');
    },
    [onNotify, userPresets]
  );

  const handleExportPresetsJson = useCallback(() => {
    const list = userPresets.length > 0 ? userPresets : allPresets;
    const json = serializePhotoPresetsPack(list, categories);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'INTENZA_Photo_Presets.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify?.(`${list.length} presets fotográficos exportados (.json).`, 'success');
  }, [allPresets, categories, onNotify, userPresets]);

  const handleImportPresetsJson = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const imported = parseImportedPhotoPresets(text);
        if (imported.presets.length === 0) {
          onNotify?.('No se encontraron presets válidos en el archivo JSON.', 'error');
          return;
        }
        const nextPresets = [...imported.presets, ...userPresets];
        setUserPresets(nextPresets);
        saveUserPhotoPresets(nextPresets);
        const mergedCats = [...categories];
        for (const c of imported.categories) {
          if (!mergedCats.includes(c)) mergedCats.push(c);
        }
        setCategories(mergedCats);
        savePhotoCategories(mergedCats);
        onNotify?.(`${imported.presets.length} presets importados correctamente.`, 'success');
      } catch {
        onNotify?.('Error leyendo archivo JSON de presets.', 'error');
      }
    },
    [categories, onNotify, userPresets]
  );

  // Photo Export (Single & Batch)
  const handleRunPhotoExport = useCallback(
    async (settings: PhotoExportSettings) => {
      if (!exportModalMode) return;
      setIsExporting(true);
      setExportPct(5);

      try {
        if (exportModalMode === 'single') {
          if (!activePhoto) return;
          let rawFullInput: {
            rgb16: Uint16Array;
            width: number;
            height: number;
            inputColorSpace?: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
            inputLinear?: boolean;
          } | null = null;
          if (activePhoto.isRaw && activePhoto.filePath && window.electronAPI?.rawDevelopFile) {
            const cached = rawBufferCacheRef.current.get(activePhoto.id);
            const fullParams: RawDevelopParams = {
              ...cloneRawDevelopParams(activeDevelop.raw),
              qualityMode: 'full',
              linearOutput: true,
            };
            const fullKey = `${activePhoto.id}|${JSON.stringify(fullParams)}`;
            if (cached && cached.key === fullKey && cached.qualityMode === 'full') {
              rawFullInput = {
                rgb16: cached.rgb16,
                width: cached.width,
                height: cached.height,
                inputColorSpace: cached.inputColorSpace,
                inputLinear: cached.inputLinear,
              };
            } else {
              setExportProgressText(`Decodificando RAW 16-bit lineal a resolución nativa (${activePhoto.name})…`);
              setExportPct(20);
              const devRes = await window.electronAPI.rawDevelopFile({
                filePath: activePhoto.filePath,
                params: fullParams,
              });
              if (!devRes.ok || !devRes.rgb16Bytes || !devRes.width || !devRes.height) {
                throw new Error(devRes.error || 'No se pudo decodificar el RAW a resolución completa.');
              }
              rawFullInput = {
                rgb16: bytesToRgb16(devRes.rgb16Bytes),
                width: devRes.width,
                height: devRes.height,
                inputColorSpace: devRes.inputColorSpace ?? fullParams.outputSpace ?? 'srgb',
                inputLinear: devRes.inputLinear ?? true,
              };
            }
          }

          setExportProgressText(`Revelando ${activePhoto.name} (${rawFullInput?.width ?? activePhoto.width}×${rawFullInput?.height ?? activePhoto.height})…`);
          let origBytes: Uint8Array | null = null;
          if (!activePhoto.isRaw && settings.preserveMetadata && settings.format === 'jpeg' && activePhoto.filePath && window.electronAPI?.readFileByPath) {
            const raw = await window.electronAPI.readFileByPath(activePhoto.filePath);
            if (raw?.buffer) origBytes = raw.buffer;
          }
          setExportPct(35);
          const singleLookLut = activeCubeEntry?.lut ?? (await ensureCubeLutLoaded(activeDevelop.look));
          const result = await exportDevelopedPhotoBytes({
            still: activePhoto,
            develop: activeDevelop,
            settings,
            originalFileBytes: origBytes,
            rgb16Input: rawFullInput,
            lookLut: singleLookLut,
            onProgress: (p) => setExportPct(Math.round(35 + p * 0.55)),
          });
          setExportPct(92);

          const cleanBase = activePhoto.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*]+/g, '_');
          const defaultName = `${cleanBase}${settings.suffix || ''}`;
          const filterLabel =
            result.ext === 'tif'
              ? 'TIFF 16-bit (*.tif)'
              : result.ext === 'png'
                ? 'PNG Sin pérdida (*.png)'
                : 'JPEG (*.jpg)';

          if (window.electronAPI?.saveBinaryDialog) {
            const saved = await window.electronAPI.saveBinaryDialog({
              title: 'Exportar fotografía revelada',
              defaultName,
              ext: result.ext,
              filterName: filterLabel,
              bytes: result.bytes,
            });
            if (saved.error) {
              onNotify?.(saved.error, 'error');
            } else if (!saved.canceled && saved.filePath) {
              setExportModalMode(null);
              onNotify?.(
                `Fotografía exportada (${result.width}×${result.height} · ${result.bitDepth}-bit ${settings.colorSpace === 'adobe_rgb' ? 'Adobe RGB' : 'sRGB'})`,
                'success'
              );
            }
          } else {
            const blob = new Blob([result.bytes.buffer as ArrayBuffer]);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${defaultName}.${result.ext}`;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            setExportModalMode(null);
            onNotify?.(`Fotografía descargada (${result.width}×${result.height}).`, 'success');
          }
        } else {
          // Batch Export (cancelable cleanly between photos)
          const targets = batchTargetPhotos;
          if (targets.length === 0) return;
          batchCancelRef.current = false;
          const files: Array<{ fileName: string; bytes: Uint8Array }> = [];
          let wasCancelled = false;
          for (let i = 0; i < targets.length; i++) {
            if (batchCancelRef.current) {
              wasCancelled = true;
              break;
            }
            const ph = targets[i];
            setExportProgressText(`Revelando ${i + 1}/${targets.length}: ${ph.name}…`);
            setExportPct(Math.round(((i + 0.5) / targets.length) * 90));
            const dev = developByPhotoId[ph.id] ?? DEFAULT_PHOTO_DEVELOP;
            let rawFullInput: {
              rgb16: Uint16Array;
              width: number;
              height: number;
              inputColorSpace?: 'srgb' | 'adobe_rgb' | 'wide' | 'prophoto';
              inputLinear?: boolean;
            } | null = null;
            if (ph.isRaw && ph.filePath && window.electronAPI?.rawDevelopFile) {
              const fullParams: RawDevelopParams = {
                ...cloneRawDevelopParams(dev.raw),
                qualityMode: 'full',
                linearOutput: true,
              };
              const devRes = await window.electronAPI.rawDevelopFile({
                filePath: ph.filePath,
                params: fullParams,
              });
              if (devRes.ok && devRes.rgb16Bytes && devRes.width && devRes.height) {
                rawFullInput = {
                  rgb16: bytesToRgb16(devRes.rgb16Bytes),
                  width: devRes.width,
                  height: devRes.height,
                  inputColorSpace: devRes.inputColorSpace ?? fullParams.outputSpace ?? 'srgb',
                  inputLinear: devRes.inputLinear ?? true,
                };
              }
            }
            let origBytes: Uint8Array | null = null;
            if (!ph.isRaw && settings.preserveMetadata && settings.format === 'jpeg' && ph.filePath && window.electronAPI?.readFileByPath) {
              const raw = await window.electronAPI.readFileByPath(ph.filePath);
              if (raw?.buffer) origBytes = raw.buffer;
            }
            const batchLookLut = await ensureCubeLutLoaded(dev.look);
            const res = await exportDevelopedPhotoBytes({
              still: ph,
              develop: dev,
              settings,
              originalFileBytes: origBytes,
              rgb16Input: rawFullInput,
              lookLut: batchLookLut,
              onProgress: (p) =>
                setExportPct(Math.round(((i + p / 100) / targets.length) * 90)),
            });
            const cleanBase = ph.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*]+/g, '_');
            files.push({
              fileName: `${cleanBase}${settings.suffix || ''}.${res.ext}`,
              bytes: res.bytes,
            });
          }
          if (wasCancelled) {
            onNotify?.(`Exportación en lote cancelada (${files.length}/${targets.length} procesadas).`, 'info');
            return;
          }
          setExportPct(96);
          if (window.electronAPI?.batchWriteFiles) {
            const saved = await window.electronAPI.batchWriteFiles({
              dialogTitle: `Elegir carpeta para exportar ${files.length} fotografías`,
              files,
            });
            if (saved.error) {
              onNotify?.(saved.error, 'error');
            } else if (!saved.canceled) {
              setExportModalMode(null);
              onNotify?.(
                `Lote exportado: ${saved.savedCount} fotografías en ${saved.folderPath || 'carpeta seleccionada'}.`,
                'success'
              );
            }
          }
        }
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : 'Error exportando fotografía.', 'error');
      } finally {
        setIsExporting(false);
        setExportPct(0);
        setExportProgressText('');
      }
    },
    [activeCubeEntry, activeDevelop, activePhoto, batchTargetPhotos, developByPhotoId, ensureCubeLutLoaded, exportModalMode, onNotify]
  );

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = canvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplitPos(Math.max(0.03, Math.min(0.97, (clientX - rect.left) / rect.width)));
  }, []);

  const lightEdited =
    Math.abs(activeDevelop.exposure) > 0.005 ||
    Math.abs(activeDevelop.contrast) > 0.2 ||
    Math.abs(activeDevelop.highlights) > 0.2 ||
    Math.abs(activeDevelop.shadows) > 0.2 ||
    Math.abs(activeDevelop.whites) > 0.2 ||
    Math.abs(activeDevelop.blacks) > 0.2;
  const colorEdited =
    Math.abs(activeDevelop.temp) > 0.2 ||
    Math.abs(activeDevelop.tint) > 0.2 ||
    Math.abs(activeDevelop.vibrance) > 0.2 ||
    Math.abs(activeDevelop.saturation) > 0.2;
  const presenceEdited =
    Math.abs(activeDevelop.texture) > 0.2 ||
    Math.abs(activeDevelop.clarity) > 0.2 ||
    Math.abs(activeDevelop.dehaze) > 0.2;
  const cropEdited = !isPhotoCropIdentity(activeDevelop.crop);
  const lookEdited = !isPhotoLookIdentity(activeDevelop.look);
  const croppedDims = useMemo(
    () =>
      activePhoto
        ? computeCroppedDimensions(activePhoto.width, activePhoto.height, activeDevelop.crop)
        : { width: 0, height: 0 },
    [activePhoto, activeDevelop.crop]
  );
  const curvesOrHslEdited =
    !isRgbCurvesIdentity(activeDevelop.rgbCurves) ||
    !isSixColorIdentity(activeDevelop.hsl) ||
    !isPhotoColorGradingIdentity(activeDevelop.colorGrading);
  const masksEdited = !isPhotoMasksIdentity(activeDevelop.masks);
  const detailEdited =
    activeDevelop.sharpenAmount > 0.5 ||
    activeDevelop.denoiseLuma > 0.5 ||
    activeDevelop.denoiseChroma > 0.5 ||
    !isPhotoOpticsIdentity(activeDevelop.optics);

  const selectedBatchCount = photos.filter((p) => selectedBatchIds[p.id]).length;

  return (
    <div className={`photo-studio ${focusMode ? 'focus-mode' : ''}`}>
      <input
        ref={presetImportRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportPresetsJson(f);
          e.target.value = '';
        }}
      />
      <input
        ref={cubeFileInputRef}
        type="file"
        accept=".cube"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) applyParsedCubeLut(await f.text(), f.name);
          e.target.value = '';
        }}
      />

      {/* LEFT PANEL: Presets, Collections & Photo Metadata */}
      {showLeftPresets && (
        <aside className="ps-left">
          <div className="ps-panel-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Sparkles size={13} style={{ color: 'var(--intenza-yellow)' }} />
              <strong>Presets & Colecciones</strong>
            </span>
            <div style={{ display: 'flex', gap: 3 }}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title="Crear nuevo estilo con el revelado actual"
                onClick={() => setShowNewPresetForm((v) => !v)}
              >
                <BookmarkPlus size={12} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title="Nueva colección / categoría"
                onClick={() => setShowNewCatForm((v) => !v)}
              >
                <FolderPlus size={12} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title="Importar presets (.json)"
                onClick={() => presetImportRef.current?.click()}
              >
                <Upload size={12} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title="Exportar presets (.json)"
                onClick={handleExportPresetsJson}
              >
                <Download size={12} />
              </button>
            </div>
          </div>

          {/* Inline Create Category Form */}
          {showNewCatForm && (
            <div className="ps-inline-form">
              <input
                type="text"
                className="text-input"
                placeholder="Nombre de colección (ej. Bodas)…"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddCategory()}
              />
              <div style={{ display: 'flex', gap: 4 }}>
                <button type="button" className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={handleAddCategory}>
                  Crear colección
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setShowNewCatForm(false)}>
                  <X size={11} />
                </button>
              </div>
            </div>
          )}

          {/* Inline Create Preset Form */}
          {showNewPresetForm && (
            <div className="ps-inline-form">
              <input
                type="text"
                className="text-input"
                placeholder="Nombre del estilo…"
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleCreatePreset()}
              />
              <select
                className="select-input"
                value={newPresetCategory}
                onChange={(e) => setNewPresetCategory(e.target.value)}
              >
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="text-input"
                placeholder="Descripción breve (opcional)…"
                value={newPresetDesc}
                onChange={(e) => setNewPresetDesc(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ flex: 1 }}
                  disabled={!newPresetName.trim()}
                  onClick={handleCreatePreset}
                >
                  Guardar estilo
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setShowNewPresetForm(false)}>
                  <X size={11} />
                </button>
              </div>
            </div>
          )}

          {/* Category filter + search */}
          <div className="ps-preset-filters">
            <select
              className="select-input"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
            >
              <option value="ALL">Todas las colecciones ({allPresets.length})</option>
              {categories.map((cat) => {
                const cnt = allPresets.filter((p) => p.category === cat).length;
                return (
                  <option key={cat} value={cat}>
                    {cat} ({cnt})
                  </option>
                );
              })}
            </select>
            <div className="pg-search-wrap">
              <Search size={12} className="pg-search-icon" />
              <input
                type="text"
                className="text-input pg-search-input"
                placeholder="Buscar estilo…"
                value={presetSearch}
                onChange={(e) => setPresetSearch(e.target.value)}
              />
              {presetSearch && (
                <button type="button" className="pg-search-clear" onClick={() => setPresetSearch('')}>
                  <X size={11} />
                </button>
              )}
            </div>
          </div>

          {/* Active Preset Modified Pill */}
          {activePreset && (
            <div className="ps-active-preset-bar">
              <div style={{ minWidth: 0 }}>
                <div className="ps-active-preset-title">
                  <span>{activePreset.name}</span>
                  {activePresetModified && <em className="ps-mod-badge">Editado</em>}
                </div>
                <span className="ps-active-preset-sub">Original intacto · No destructivo</span>
              </div>
              {activePresetModified && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => handleApplyPresetToCurrent(activePreset)}
                  title="Volver al preset original sin tus modificaciones"
                >
                  Restaurar
                </button>
              )}
            </div>
          )}

          {/* Presets List */}
          <div className="ps-preset-list">
            {filteredPresets.length === 0 ? (
              <div className="pg-lut-empty">No hay estilos en esta colección.</div>
            ) : (
              filteredPresets.map((preset) => {
                const isActive = activePreset?.id === preset.id;
                return (
                  <div
                    key={preset.id}
                    className={`ps-preset-card ${isActive ? 'active' : ''}`}
                    onClick={() => handleApplyPresetToCurrent(preset)}
                    onMouseEnter={() => {
                      if (activePhoto) setHoverPreset(preset);
                    }}
                    onMouseLeave={() => {
                      setHoverPreset((cur) => (cur?.id === preset.id ? null : cur));
                    }}
                  >
                    <div className="ps-preset-card-top">
                      <span className="ps-preset-name">{preset.name}</span>
                      <span className="ps-preset-cat">{preset.category}</span>
                    </div>
                    {preset.description && <p className="ps-preset-desc">{preset.description}</p>}
                    <div className="ps-preset-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1, fontSize: 10, padding: '2px 6px' }}
                        disabled={!activePhoto}
                        onClick={() => handleApplyPresetToCurrent(preset)}
                      >
                        Aplicar
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ fontSize: 10, padding: '2px 6px' }}
                        disabled={photos.length < 2}
                        onClick={() => handleApplyPresetToBatch(preset)}
                        title={`Aplicar a ${selectedBatchCount > 0 ? `${selectedBatchCount} seleccionadas` : `todas (${photos.length})`}`}
                      >
                        <Layers size={10} /> Lote ({batchTargetPhotos.length})
                      </button>
                      {!preset.builtIn && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          style={{ padding: 3 }}
                          onClick={() => handleDeleteUserPreset(preset)}
                          title="Eliminar estilo"
                        >
                          <Trash2 size={10} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Photo Technical Info & EXIF Card */}
          {activePhoto && (
            <div className="ps-meta-card">
              <div className="ps-meta-name" title={activePhoto.name}>
                {activePhoto.name}
                {activePhoto.isRaw && (
                  <span className="ps-raw-badge">
                    RAW {activeRawMeta?.bitDepth ?? activePhoto.bitDepth ?? 14}b → 16b
                  </span>
                )}
              </div>
              {activeRawMeta && (
                <div className="ps-raw-exif-summary">
                  {formatRawCameraSummary(activeRawMeta)}
                </div>
              )}
              <div className="ps-meta-grid">
                <span>{activePhoto.width} × {activePhoto.height}</span>
                <span>{((activePhoto.width * activePhoto.height) / 1e6).toFixed(1)} MP</span>
                <span>{activePhoto.format}</span>
                <span>{activeRawMeta?.bitDepth ?? activePhoto.bitDepth ?? 8}-bit captura</span>
                {activeRawMeta?.isXTrans && <span>X-Trans</span>}
                {activeRawMeta && activeRawMeta.shutterSec > 0 && (
                  <span>{formatShutterSpeed(activeRawMeta.shutterSec)}</span>
                )}
                {activePhoto.isRaw && rawDecodeMsByPhotoId[activePhoto.id] ? (
                  <span>LibRaw {rawDecodeMsByPhotoId[activePhoto.id]} ms</span>
                ) : null}
              </div>
              {activeRawMeta?.lensModel && (
                <div className="ps-raw-lens" title={activeRawMeta.lensModel}>
                  {activeRawMeta.lensModel}
                </div>
              )}
              {sidecarSavedByPhotoId[activePhoto.id] && (
                <div className="ps-sidecar-badge" title="Edición guardada automáticamente junto al archivo original (.intenza.json)">
                  <Check size={9} /> Sidecar .intenza.json guardado
                </div>
              )}
            </div>
          )}
        </aside>
      )}

      {/* CENTER: Photo Stage + Comparison Modes + Live Scopes + Filmstrip */}
      <section className="ps-center">
        <div className="ps-stage-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${showLeftPresets ? 'btn-active' : ''}`}
              onClick={() => setShowLeftPresets((v) => !v)}
              title="Mostrar / ocultar panel de Presets"
            >
              <PanelLeft size={12} />
            </button>
            <button type="button" className="btn btn-sm" onClick={onLoadPhotos}>
              <ImagePlus size={12} /> Cargar fotos / RAW
            </button>
            {activePhoto?.isRaw && (
              <div className="seg-group" role="group" aria-label="Calidad de decodificación RAW">
                <button
                  type="button"
                  className={`seg-btn ${rawViewMode === 'preview' ? 'active' : ''}`}
                  onClick={() => setRawViewMode('preview')}
                  title="Previsualización instantánea incrustada en el archivo RAW"
                >
                  Previa
                </button>
                <button
                  type="button"
                  className={`seg-btn ${rawViewMode === 'fast' ? 'active' : ''}`}
                  onClick={() => setRawViewMode('fast')}
                  title="Revelado RAW 16-bit rápido (½ resolución · ~350 ms)"
                >
                  RAW 16b ½
                </button>
                <button
                  type="button"
                  className={`seg-btn ${rawViewMode === 'full' ? 'active' : ''}`}
                  onClick={() => setRawViewMode('full')}
                  title="Revelado RAW 16-bit a resolución nativa completa del sensor"
                >
                  RAW 16b Máx.
                </button>
              </div>
            )}
          </div>

          <div className="seg-group" role="group" aria-label="Vista de comparación fotográfica">
            <button
              type="button"
              className={`seg-btn ${compareMode === 'after-only' && !surveyMode ? 'active' : ''}`}
              onClick={() => {
                setSurveyMode(false);
                setCompareMode('after-only');
              }}
            >
              Editada
            </button>
            <button
              type="button"
              className={`seg-btn ${compareMode === 'before-after' && !surveyMode ? 'active' : ''}`}
              onClick={() => {
                setSurveyMode(false);
                setCompareMode('before-after');
              }}
            >
              Antes | Después
            </button>
            <button
              type="button"
              className={`seg-btn ${compareMode === 'split-side' && !surveyMode ? 'active' : ''}`}
              onClick={() => {
                setSurveyMode(false);
                setCompareMode('split-side');
              }}
            >
              Dividida
            </button>
            <button
              type="button"
              className={`seg-btn ${compareMode === 'ab-wipe' && !surveyMode ? 'active' : ''}`}
              onClick={() => {
                setSurveyMode(false);
                if (!compareStateA) setCompareStateA(clonePhotoDevelop(activeDevelop));
                setCompareMode('ab-wipe');
              }}
              title="Comparar Look A guardado contra tu edición actual (B)"
            >
              A / B
            </button>
            {photos.length >= 2 && (
              <button
                type="button"
                className={`seg-btn ${surveyMode ? 'active' : ''}`}
                onClick={() => {
                  if (!surveyMode) {
                    const candidateA = activePhoto?.id ?? photos[0]?.id ?? null;
                    setSurveyPhotoAId(candidateA);
                    const nextB = photos.find((p) => p.id !== candidateA);
                    if (nextB) setActivePhotoId(nextB.id);
                    setSurveyMode(true);
                  } else {
                    setSurveyMode(false);
                  }
                }}
                title="Comparar 2 fotografías distintas lado a lado para selección rápida (Survey / Culling)"
              >
                2 Fotos
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {compareMode === 'ab-wipe' && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setCompareStateA(clonePhotoDevelop(activeDevelop));
                  onNotify?.('Estado A fijado con los ajustes actuales.', 'info');
                }}
                title="Guardar la edición actual como referencia A"
              >
                Fijar A
              </button>
            )}

            <button
              type="button"
              className="btn btn-sm"
              disabled={!activePhoto}
              onClick={handleAutoTone}
              title="Auto-revelado inteligente basado en histograma (Exposición, Contraste, Altas Luces, Sombras y WB)"
            >
              <Sparkles size={12} /> Auto
            </button>

            <button
              type="button"
              className={`btn btn-sm ${cropEditMode ? 'btn-active' : ''}`}
              disabled={!activePhoto}
              onClick={() => setCropEditMode((v) => !v)}
              title="Recorte interactivo sobre el visor (tecla C · Enter para confirmar)"
            >
              <Crop size={12} />
            </button>

            <button
              type="button"
              className={`btn btn-sm ${showClipping ? 'btn-active' : ''}`}
              disabled={!activePhoto}
              onClick={() => setShowClipping((v) => !v)}
              title="Avisos de recorte: azul en negros aplastados, rojo en altas luces quemadas (tecla J)"
            >
              <Sun size={12} />
            </button>

            <button
              type="button"
              className={`btn btn-sm ${wbPickMode ? 'btn-active' : ''}`}
              disabled={!activePhoto}
              onClick={() => setWbPickMode((v) => !v)}
              title="Cuentagotas de Balance de Blancos: haz clic sobre un tono blanco o gris neutro en la foto"
            >
              <Pipette size={12} /> WB
            </button>

            <button
              type="button"
              className={`btn btn-sm ${zoomScale > 1.02 ? 'btn-active' : ''}`}
              onClick={() => {
                if (zoomScale > 1.02) {
                  setZoomScale(1);
                  setPan({ x: 0, y: 0 });
                } else {
                  setZoomScale(2);
                  setPan({ x: 0, y: 0 });
                }
              }}
              title="Rueda del ratón: zoom continuo centrado en cursor (100%–600%). Barra espaciadora + arrastrar: panorámica. Tecla 0: ajustar."
            >
              <ZoomIn size={12} /> {zoomScale <= 1.02 ? 'Ajustar' : `${Math.round(zoomScale * 100)}%`}
            </button>

            <button
              type="button"
              className={`btn btn-sm ${showScopes ? 'btn-active' : ''}`}
              onClick={() => setShowScopes((v) => !v)}
              title="Histograma y Scopes en vivo"
            >
              <Activity size={12} />
            </button>

            <button
              type="button"
              className={`btn btn-sm ${holdOriginal ? 'btn-active' : ''}`}
              onMouseDown={() => setHoldOriginal(true)}
              onMouseUp={() => setHoldOriginal(false)}
              onMouseLeave={() => setHoldOriginal(false)}
              title="Mantén presionado (o pulsa \) para ver original sin editar"
            >
              <Eye size={12} />
            </button>

            <button
              type="button"
              className="btn btn-sm"
              disabled={!activePhoto || isPhotoDevelopIdentity(activeDevelop)}
              onClick={() => {
                nextHistoryLabelRef.current = { label: 'Restablecer revelado' };
                setActiveDevelop(clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP), false);
                if (activePhoto) {
                  setAppliedPresetByPhotoId((prev) => {
                    const n = { ...prev };
                    delete n[activePhoto.id];
                    return n;
                  });
                }
              }}
              title="Restablecer todos los ajustes de esta fotografía"
            >
              <RotateCcw size={12} />
            </button>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!activePhoto}
              onClick={() => setExportModalMode('single')}
              title="Exportar fotografía (JPEG / PNG / TIFF 16-bit · sRGB / Adobe RGB)"
            >
              <Download size={12} /> Exportar
            </button>
            {photos.length > 1 && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setExportModalMode('batch')}
                title="Exportar lote de fotografías"
              >
                <Layers size={12} /> Lote ({batchTargetPhotos.length})
              </button>
            )}
          </div>
        </div>

        {/* GPU Canvas Viewport */}
        <div
          ref={stageWrapRef}
          className={`ps-canvas-wrap ${stageDragOver ? 'drag-over' : ''} ${zoomScale > 1.02 ? 'zoomed' : ''} ${wbPickMode ? 'wb-cursor' : ''} ${spacePanMode ? 'pan-ready' : ''} ${isPanning ? 'panning' : ''}`}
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
            if (files.length > 0) onDropPhotos(files);
          }}
          onPointerDown={(e) => {
            if (!activePhoto) return;
            if (wbPickMode) {
              e.preventDefault();
              handlePickWhiteBalanceAtClient(e.clientX, e.clientY);
              return;
            }
            const shouldPan =
              spacePanMode ||
              e.button === 1 ||
              (zoomScale > 1.02 && compareMode !== 'before-after' && compareMode !== 'ab-wipe');
            if (shouldPan) {
              e.preventDefault();
              panDragStartRef.current = {
                clientX: e.clientX,
                clientY: e.clientY,
                startX: panRef.current.x,
                startY: panRef.current.y,
              };
              setIsPanning(true);
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              return;
            }
            if (compareMode !== 'before-after' && compareMode !== 'ab-wipe') return;
            draggingSplitRef.current = true;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            updateSplitFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (panDragStartRef.current) {
              const dx = e.clientX - panDragStartRef.current.clientX;
              const dy = e.clientY - panDragStartRef.current.clientY;
              setPan({
                x: panDragStartRef.current.startX + dx,
                y: panDragStartRef.current.startY + dy,
              });
              return;
            }
            if (!draggingSplitRef.current) return;
            updateSplitFromClientX(e.clientX);
          }}
          onPointerUp={() => {
            draggingSplitRef.current = false;
            if (panDragStartRef.current) {
              panDragStartRef.current = null;
              setIsPanning(false);
            }
          }}
          onDoubleClick={() => {
            if (wbPickMode) return;
            if (zoomScale > 1.02) {
              setZoomScale(1);
              setPan({ x: 0, y: 0 });
            }
          }}
        >
          {!activePhoto ? (
            <div className="ps-empty-stage">
              <ImagePlus size={28} style={{ color: 'var(--intenza-yellow)' }} />
              <strong>Estudio Fotográfico INTENZA</strong>
              <span>Arrastra fotografías JPG, PNG, TIFF o RAW aquí, o pulsa Cargar fotos para iniciar el revelado no destructivo.</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={onLoadPhotos}>
                <ImagePlus size={12} /> Cargar fotografías
              </button>
            </div>
          ) : (
            <>
              {surveyMode && photos.length >= 2 && (() => {
                const photoA = photos.find((p) => p.id === surveyPhotoAId) ?? photos[0];
                const photoB = activePhoto.id !== photoA.id ? activePhoto : photos.find((p) => p.id !== photoA.id) ?? activePhoto;
                const getSrc = (ph: LoadedStill) =>
                  ph.source instanceof HTMLImageElement && ph.source.src ? ph.source.src : ph.thumbUrl;
                const setFlagFor = (id: string, flag: 'none' | 'pick' | 'reject') =>
                  setCullByPhotoId((prev) => ({
                    ...prev,
                    [id]: { rating: prev[id]?.rating ?? 0, flag: prev[id]?.flag === flag ? 'none' : flag },
                  }));
                return (
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      zIndex: 18,
                      background: '#0d0e11',
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: 8,
                      padding: 10,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {[
                      { label: 'Candidata A (Fija)', ph: photoA, isA: true },
                      { label: 'Candidata B (Activa en tira)', ph: photoB, isA: false },
                    ].map(({ label, ph, isA }) => {
                      const c = cullByPhotoId[ph.id];
                      return (
                        <div
                          key={`${isA ? 'A' : 'B'}-${ph.id}`}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            background: '#14151a',
                            border: `1px solid ${c?.flag === 'pick' ? 'rgba(54,211,124,0.65)' : c?.flag === 'reject' ? 'rgba(239,68,68,0.55)' : 'rgba(255,255,255,0.08)'}`,
                            borderRadius: 8,
                            overflow: 'hidden',
                            minHeight: 0,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 9px', borderBottom: '1px solid rgba(255,255,255,0.07)', fontSize: 11 }}>
                            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {label}: {ph.name}
                            </span>
                            <span style={{ color: 'var(--text-muted)', fontSize: 10, flexShrink: 0 }}>
                              {ph.width}×{ph.height}
                            </span>
                          </div>
                          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', padding: 6, minHeight: 0 }}>
                            <img
                              src={getSrc(ph)}
                              alt={ph.name}
                              style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }}
                            />
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, padding: '6px 9px', borderTop: '1px solid rgba(255,255,255,0.07)' }}>
                            <div style={{ display: 'flex', gap: 4 }}>
                              <button
                                type="button"
                                className={`btn btn-sm ${c?.flag === 'pick' ? 'btn-active' : ''}`}
                                style={{ fontSize: 10, padding: '2px 7px' }}
                                onClick={() => setFlagFor(ph.id, 'pick')}
                              >
                                <Flag size={10} /> Pick
                              </button>
                              <button
                                type="button"
                                className={`btn btn-sm ${c?.flag === 'reject' ? 'btn-active' : ''}`}
                                style={{ fontSize: 10, padding: '2px 7px' }}
                                onClick={() => setFlagFor(ph.id, 'reject')}
                              >
                                <X size={10} /> Rechazar
                              </button>
                            </div>
                            <div style={{ display: 'flex', gap: 4 }}>
                              {!isA && (
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  style={{ fontSize: 10, padding: '2px 7px' }}
                                  onClick={() => setSurveyPhotoAId(ph.id)}
                                >
                                  Fijar como A
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                style={{ fontSize: 10, padding: '2px 8px' }}
                                onClick={() => {
                                  setActivePhotoId(ph.id);
                                  setSurveyMode(false);
                                }}
                              >
                                Revelar esta
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              <div
                className="ps-canvas-stage-inner"
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoomScale})`,
                  transformOrigin: 'center center',
                }}
              >
                <canvas ref={canvasRef} className="ps-preview-canvas" />
                {cropEditMode && !holdOriginal && (
                  <PhotoCropCanvasOverlay
                    crop={activeCrop}
                    imageWidth={activePhoto.width}
                    imageHeight={activePhoto.height}
                    canvasRef={canvasRef}
                    onChangeCrop={(nextCrop) => updateCrop(nextCrop)}
                    onDone={() => setCropEditMode(false)}
                  />
                )}
                {!cropEditMode && rightTab === 'masks' && selectedMask && selectedMask.enabled && !holdOriginal && (
                  <PhotoMaskCanvasOverlay
                    mask={selectedMask}
                    canvasRef={canvasRef}
                    onUpdateMask={(patch) =>
                      setActiveDevelop((prev) => ({
                        ...prev,
                        masks: (prev.masks ?? []).map((m) => (m.id === selectedMask.id ? { ...m, ...patch } : m)),
                      }))
                    }
                  />
                )}
              </div>

              {hoverPreset && (
                <div className="ps-hover-preview-pill">
                  <Sparkles size={11} /> Vista previa: <strong>{hoverPreset.name}</strong>
                </div>
              )}
              {wbPickMode && (
                <div className="ps-hover-preview-pill wb">
                  <Pipette size={11} /> Haz clic en un gris/blanco neutro para calibrar WB (Esc para cancelar)
                </div>
              )}
              {spacePanMode && !wbPickMode && (
                <div className="ps-hover-preview-pill">
                  <Hand size={11} /> Arrastra para desplazar la fotografía
                </div>
              )}
              {rawDecodingId === activePhoto.id && (
                <div className="ps-raw-busy-pill">
                  Decodificando sensor RAW 16-bit ({rawViewMode === 'full' ? 'Máxima calidad' : 'Rápido ½'})…
                </div>
              )}
              {holdOriginal && <span className="pg-corner-badge left">ORIGINAL SIN REVELAR</span>}
              {!holdOriginal && (compareMode === 'before-after' || compareMode === 'split-side') && (
                <>
                  <span className="pg-corner-badge left">Original</span>
                  <span className="pg-corner-badge right">Editada</span>
                </>
              )}
              {!holdOriginal && compareMode === 'ab-wipe' && (
                <>
                  <span className="pg-corner-badge left">Look A</span>
                  <span className="pg-corner-badge right">Edición B</span>
                </>
              )}
            </>
          )}
        </div>

        {/* Live Calibrated Histogram & Scopes Dock */}
        {showScopes && activePhoto && (
          <ScopesDock
            refStill={activePhoto}
            finalStill={activePhoto}
            liveCanvasRef={canvasRef}
            onClose={() => setShowScopes(false)}
          />
        )}

        {/* Bottom Lightroom-style Filmstrip */}
        <div className="ps-filmstrip">
          <div className="ps-filmstrip-controls">
            <span className="ps-filmstrip-count">
              {visibleFilmstripPhotos.length}/{photos.length} foto{photos.length === 1 ? '' : 's'}
            </span>
            {photos.length > 0 && (
              <div className="ps-cull-filters" title="Atajos de selección: 1–5 estrellas · P Pick · X Rechazar · U Limpiar">
                {(
                  [
                    ['all', 'Todas'],
                    ['pick', 'Pick'],
                    ['rated3', '≥3★'],
                    ['unrejected', 'Sin X'],
                  ] as const
                ).map(([fid, flbl]) => (
                  <button
                    key={fid}
                    type="button"
                    className={`ps-cull-pill ${filmstripFilter === fid ? 'active' : ''}`}
                    onClick={() => setFilmstripFilter(fid)}
                  >
                    {flbl}
                  </button>
                ))}
              </div>
            )}
            {photos.length > 1 && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title="Foto anterior (←)"
                  onClick={() => {
                    const idx = photos.findIndex((p) => p.id === activePhoto?.id);
                    if (idx >= 0) setActivePhotoId(photos[(idx - 1 + photos.length) % photos.length].id);
                  }}
                >
                  <ChevronLeft size={13} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title="Foto siguiente (→)"
                  onClick={() => {
                    const idx = photos.findIndex((p) => p.id === activePhoto?.id);
                    if (idx >= 0) setActivePhotoId(photos[(idx + 1) % photos.length].id);
                  }}
                >
                  <ChevronRight size={13} />
                </button>
                <button
                  type="button"
                  className="text-link"
                  style={{ fontSize: 10 }}
                  onClick={() => {
                    if (selectedBatchCount === photos.length) {
                      setSelectedBatchIds({});
                    } else {
                      const all: Record<string, boolean> = {};
                      for (const p of photos) all[p.id] = true;
                      setSelectedBatchIds(all);
                    }
                  }}
                >
                  {selectedBatchCount === photos.length ? 'Desmarcar' : 'Selec. todas'}
                </button>
              </>
            )}
          </div>

          <div className="ps-filmstrip-scroll">
            {visibleFilmstripPhotos.map((ph) => {
              const isCurrent = ph.id === activePhoto?.id;
              const hasEdits = !isPhotoDevelopIdentity(developByPhotoId[ph.id]);
              const isChecked = Boolean(selectedBatchIds[ph.id]);
              const cull = cullByPhotoId[ph.id];
              return (
                <div
                  key={ph.id}
                  className={`ps-thumb-item ${isCurrent ? 'active' : ''} ${cull?.flag === 'reject' ? 'rejected' : ''}`}
                  onClick={() => setActivePhotoId(ph.id)}
                  title={`${ph.name} (${ph.width}×${ph.height}) · 1-5★ · P Pick · X Rechazar`}
                >
                  <img src={ph.thumbUrl} alt={ph.name} />
                  {hasEdits && <span className="ps-thumb-edited-dot" title="Revelado activo" />}
                  {cull?.flag && cull.flag !== 'none' && (
                    <span className={`ps-thumb-flag ${cull.flag}`} title={cull.flag === 'pick' ? 'Pick (P)' : 'Rechazada (X)'}>
                      <Flag size={8} />
                    </span>
                  )}
                  {(cull?.rating ?? 0) > 0 && (
                    <span className="ps-thumb-stars" title={`${cull?.rating} estrellas`}>
                      {cull?.rating}
                      <Star size={7} fill="currentColor" />
                    </span>
                  )}
                  <button
                    type="button"
                    className={`ps-thumb-check ${isChecked ? 'on' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedBatchIds((prev) => ({ ...prev, [ph.id]: !prev[ph.id] }));
                    }}
                    title="Incluir en lote (presets / exportación)"
                  >
                    {isChecked && <Check size={9} />}
                  </button>
                  <span className="ps-thumb-name">{ph.name}</span>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* RIGHT PANEL: Categorized Photographic Controls */}
      <aside className="pg-right ps-right">
        <div className="pg-right-tabs" style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }} role="tablist">
          {(
            [
              { id: 'develop', lbl: 'Revelado', Icon: SlidersHorizontal, dot: lightEdited || colorEdited || presenceEdited || cropEdited || lookEdited },
              { id: 'curves', lbl: 'Color', Icon: Activity, dot: curvesOrHslEdited },
              { id: 'masks', lbl: 'Máscaras', Icon: Layers, dot: masksEdited },
              { id: 'detail', lbl: 'Detalle', Icon: Wand2, dot: detailEdited },
              { id: 'history', lbl: 'Historial', Icon: History, dot: activeSnapshots.length > 0 || canUndo },
            ] as const
          ).map(({ id, lbl, Icon, dot }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={rightTab === id}
              className={`pg-right-tab ${rightTab === id ? 'active' : ''}`}
              onClick={() => setRightTab(id)}
            >
              <Icon size={12} />
              <span>{lbl}</span>
              {dot && <span className="pg-tab-dot" aria-hidden="true" />}
            </button>
          ))}
        </div>

        <div className="pg-right-scroll">
          <div key={rightTab} className="pg-tab-panel-anim">
            {rightTab === 'develop' && (
              <>
                {/* Stage 5 Accordion 0: Native 16-bit RAW Sensor Develop (LibRaw) */}
                {activePhoto?.isRaw && (
                  <details className="ps-accordion ps-raw-accordion" open>
                    <summary className="ps-accordion-head">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span className="ps-raw-badge">RAW {activeRawMeta?.bitDepth ?? 14}b</span>
                        Sensor LibRaw {activeRawMeta?.isXTrans ? '(X-Trans)' : ''}
                      </span>
                      <ChevronDown size={12} className="ps-acc-chev" />
                    </summary>
                    <div className="ps-accordion-body">
                      {/* Honest Sensor Bit-Depth & Highlight Clipping Telemetry */}
                      {activeRawMeta && (
                        <div className="ps-raw-telemetry-box">
                          <div className="ps-raw-telemetry-row">
                            <span>Sensor real: <strong>{activeRawMeta.bitDepth}-bit</strong></span>
                            <span>Salida motor: <strong>16-bit/canal</strong></span>
                          </div>
                          {typeof activeRawMeta.clippedAnyChannelPct === 'number' && (
                            <div className="ps-raw-telemetry-row">
                              <span>
                                Recuperable (1–2 ch):{' '}
                                <strong style={{ color: '#7ef2a6' }}>
                                  {(activeRawMeta.recoverableHighlightsPct ?? 0).toFixed(2)}%
                                </strong>
                              </span>
                              <span>
                                Saturado 3 ch:{' '}
                                <strong
                                  style={{
                                    color: (activeRawMeta.clippedAllChannelsPct ?? 0) > 0.1 ? '#ff8b92' : 'var(--text-secondary)',
                                  }}
                                >
                                  {(activeRawMeta.clippedAllChannelsPct ?? 0).toFixed(2)}%
                                </strong>
                              </span>
                            </div>
                          )}
                          {(activeRawMeta.clippedAllChannelsPct ?? 0) > 0.1 && (
                            <span className="ps-raw-telemetry-note">
                              Las zonas saturadas en los 3 canales del sensor no contienen detalle recuperable.
                            </span>
                          )}
                        </div>
                      )}

                      {/* Camera Aspect Crop vs Full Sensor Selector (e.g. Sony ZV-E10 16:9 6000x3376 vs 3:2 6024x4024) */}
                      {activeRawMeta &&
                        activeRawMeta.cameraCropWidth &&
                        activeRawMeta.cameraCropHeight &&
                        (activeRawMeta.cameraCropWidth < activeRawMeta.width ||
                          activeRawMeta.cameraCropHeight < activeRawMeta.height) && (
                          <div className="field-row">
                            <span className="field-label-row">Encuadre del sensor</span>
                            <div className="seg-group" style={{ width: '100%' }}>
                              <button
                                type="button"
                                className={`seg-btn ${activeRawParams.cropMode === 'camera' ? 'active' : ''}`}
                                style={{ flex: 1, fontSize: 10 }}
                                onClick={() => updateRawParam('cropMode', 'camera')}
                              >
                                Cámara ({activeRawMeta.cameraCropWidth}×{activeRawMeta.cameraCropHeight})
                              </button>
                              <button
                                type="button"
                                className={`seg-btn ${activeRawParams.cropMode === 'full' ? 'active' : ''}`}
                                style={{ flex: 1, fontSize: 10 }}
                                onClick={() => updateRawParam('cropMode', 'full')}
                              >
                                Sensor 3:2 ({activeRawMeta.width}×{activeRawMeta.height})
                              </button>
                            </div>
                          </div>
                        )}
                      <div className="field-row">
                        <span className="field-label-row">Balance de blancos (Sensor)</span>
                        <div className="seg-group" style={{ width: '100%' }}>
                          {(
                            [
                              ['camera', 'Cámara'],
                              ['auto', 'Auto'],
                              ['daylight', 'Día'],
                              ['custom', 'Manual'],
                            ] as const
                          ).map(([id, lbl]) => (
                            <button
                              key={id}
                              type="button"
                              className={`seg-btn ${activeRawParams.wbMode === id ? 'active' : ''}`}
                              style={{ flex: 1, fontSize: 10 }}
                              onClick={() => updateRawParam('wbMode', id)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>

                      {activeRawParams.wbMode === 'custom' && (
                        <>
                          <div className="slider-row">
                            <div className="slider-head">
                              <span>Temp. RAW</span>
                              <span className="slider-val">{activeRawParams.wbTemp >= 0 ? '+' : ''}{Math.round(activeRawParams.wbTemp)}</span>
                            </div>
                            <input
                              type="range"
                              className="range-input"
                              min={-100}
                              max={100}
                              value={Math.round(activeRawParams.wbTemp)}
                              onChange={(e) => updateRawParam('wbTemp', Number(e.target.value))}
                              onDoubleClick={() => updateRawParam('wbTemp', 0)}
                            />
                          </div>
                          <div className="slider-row">
                            <div className="slider-head">
                              <span>Matiz RAW</span>
                              <span className="slider-val">{activeRawParams.wbTint >= 0 ? '+' : ''}{Math.round(activeRawParams.wbTint)}</span>
                            </div>
                            <input
                              type="range"
                              className="range-input"
                              min={-100}
                              max={100}
                              value={Math.round(activeRawParams.wbTint)}
                              onChange={(e) => updateRawParam('wbTint', Number(e.target.value))}
                              onDoubleClick={() => updateRawParam('wbTint', 0)}
                            />
                          </div>
                        </>
                      )}

                      <div className="slider-row">
                        <div className="slider-head">
                          <span>Exposición RAW (Pre-conversión)</span>
                          <span className="slider-val">
                            {activeRawParams.exposureEv >= 0 ? '+' : ''}{activeRawParams.exposureEv.toFixed(2)} EV
                          </span>
                        </div>
                        <input
                          type="range"
                          className="range-input"
                          min={-300}
                          max={300}
                          value={Math.round(activeRawParams.exposureEv * 100)}
                          onChange={(e) => updateRawParam('exposureEv', Number(e.target.value) / 100)}
                          onDoubleClick={() => updateRawParam('exposureEv', 0)}
                        />
                      </div>

                      <div className="field-row">
                        <span className="field-label-row">Recuperación de altas luces</span>
                        <select
                          className="select-input"
                          value={activeRawParams.highlightMode}
                          onChange={(e) => updateRawParam('highlightMode', Number(e.target.value) as 0 | 1 | 2 | 5)}
                        >
                          <option value={0}>0 · Recortar (Estándar)</option>
                          <option value={1}>1 · Sin recorte (Rango completo)</option>
                          <option value={2}>2 · Mezclar (Suave / Recomendado)</option>
                          <option value={5}>5 · Reconstruir canales del sensor</option>
                        </select>
                      </div>

                      <div className="field-row">
                        <span className="field-label-row">Demosaicing</span>
                        <select
                          className="select-input"
                          value={activeRawParams.demosaic}
                          onChange={(e) => updateRawParam('demosaic', e.target.value as RawDevelopParams['demosaic'])}
                        >
                          <option value="dht">DHT (Alta nitidez Bayer)</option>
                          <option value="aahd">AAHD (Antialiasing detalle)</option>
                          <option value="ahd">AHD (Clásico equilibrado)</option>
                          <option value="dcb">DCB (Bordes limpios)</option>
                          <option value="ppg">PPG (Rápido)</option>
                          <option value="linear">Lineal (Borrador)</option>
                        </select>
                      </div>

                      <div className="field-row">
                        <span className="field-label-row">Matriz de cámara / Espacio</span>
                        <div style={{ display: 'flex', gap: 5 }}>
                          <select
                            className="select-input"
                            style={{ flex: 1 }}
                            value={activeRawParams.colorMatrix}
                            onChange={(e) => updateRawParam('colorMatrix', Number(e.target.value) as 0 | 1 | 3)}
                          >
                            <option value={1}>Perfil cámara</option>
                            <option value={3}>Forzar matriz</option>
                            <option value={0}>Sin matriz</option>
                          </select>
                          <select
                            className="select-input"
                            style={{ flex: 1 }}
                            value={activeRawParams.outputSpace}
                            onChange={(e) =>
                              updateRawParam('outputSpace', e.target.value as RawDevelopParams['outputSpace'])
                            }
                          >
                            <option value="srgb">sRGB</option>
                            <option value="adobe_rgb">Adobe RGB</option>
                            <option value="wide">Wide Gamut</option>
                            <option value="prophoto">ProPhoto</option>
                          </select>
                        </div>
                      </div>

                      <div className="slider-row">
                        <div className="slider-head">
                          <span>Ruido Wavelet RAW (Sensor)</span>
                          <span className="slider-val">{Math.round(activeRawParams.denoiseThreshold)}</span>
                        </div>
                        <input
                          type="range"
                          className="range-input"
                          min={0}
                          max={600}
                          step={10}
                          value={Math.round(activeRawParams.denoiseThreshold)}
                          onChange={(e) => updateRawParam('denoiseThreshold', Number(e.target.value))}
                          onDoubleClick={() => updateRawParam('denoiseThreshold', 0)}
                        />
                      </div>

                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ width: '100%' }}
                        onClick={() =>
                          setActiveDevelop((prev) => ({
                            ...prev,
                            raw: cloneRawDevelopParams(DEFAULT_RAW_DEVELOP_PARAMS),
                          }))
                        }
                      >
                        <RotateCcw size={10} /> Restablecer revelado RAW
                      </button>
                    </div>
                  </details>
                )}

                {/* Accordion 1: Luz / Tono */}
                <details className="ps-accordion" open>
                  <summary className="ps-accordion-head">
                    <span>Luz y Tono {lightEdited && <em className="pg-dot-ind">●</em>}</span>
                    <ChevronDown size={12} className="ps-acc-chev" />
                  </summary>
                  <div className="ps-accordion-body">
                    {(
                      [
                        ['exposure', 'Exposición', -400, 400, 100, `${activeDevelop.exposure >= 0 ? '+' : ''}${activeDevelop.exposure.toFixed(2)} EV`],
                        ['contrast', 'Contraste', -100, 100, 1, `${activeDevelop.contrast >= 0 ? '+' : ''}${Math.round(activeDevelop.contrast)}`],
                        ['highlights', 'Altas Luces', -100, 100, 1, `${activeDevelop.highlights >= 0 ? '+' : ''}${Math.round(activeDevelop.highlights)}`],
                        ['shadows', 'Sombras', -100, 100, 1, `${activeDevelop.shadows >= 0 ? '+' : ''}${Math.round(activeDevelop.shadows)}`],
                        ['whites', 'Blancos', -100, 100, 1, `${activeDevelop.whites >= 0 ? '+' : ''}${Math.round(activeDevelop.whites)}`],
                        ['blacks', 'Negros', -100, 100, 1, `${activeDevelop.blacks >= 0 ? '+' : ''}${Math.round(activeDevelop.blacks)}`],
                      ] as const
                    ).map(([k, lbl, min, max, div, txt]) => (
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
                          value={Math.round(activeDevelop[k] * div)}
                          onChange={(e) => updateField(k, Number(e.target.value) / div)}
                          onDoubleClick={() => updateField(k, 0)}
                          title="Doble clic para restablecer a 0"
                        />
                      </div>
                    ))}
                  </div>
                </details>

                {/* Accordion 2: Color & WB */}
                <details className="ps-accordion" open>
                  <summary className="ps-accordion-head">
                    <span>Color y Balance {colorEdited && <em className="pg-dot-ind">●</em>}</span>
                    <ChevronDown size={12} className="ps-acc-chev" />
                  </summary>
                  <div className="ps-accordion-body">
                    {(
                      [
                        ['temp', 'Temperatura', -100, 100, `${activeDevelop.temp >= 0 ? '+' : ''}${Math.round(activeDevelop.temp)}`],
                        ['tint', 'Matiz', -100, 100, `${activeDevelop.tint >= 0 ? '+' : ''}${Math.round(activeDevelop.tint)}`],
                        ['vibrance', 'Intensidad (Vibrance)', -100, 100, `${activeDevelop.vibrance >= 0 ? '+' : ''}${Math.round(activeDevelop.vibrance)}`],
                        ['saturation', 'Saturación', -100, 100, `${activeDevelop.saturation >= 0 ? '+' : ''}${Math.round(activeDevelop.saturation)}`],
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
                          value={Math.round(activeDevelop[k])}
                          onChange={(e) => updateField(k, Number(e.target.value))}
                          onDoubleClick={() => updateField(k, 0)}
                          title="Doble clic para restablecer a 0"
                        />
                      </div>
                    ))}
                  </div>
                </details>

                {/* Accordion 3: Presencia */}
                <details className="ps-accordion" open>
                  <summary className="ps-accordion-head">
                    <span>Presencia {presenceEdited && <em className="pg-dot-ind">●</em>}</span>
                    <ChevronDown size={12} className="ps-acc-chev" />
                  </summary>
                  <div className="ps-accordion-body">
                    {(
                      [
                        ['texture', 'Textura', -100, 100, `${activeDevelop.texture >= 0 ? '+' : ''}${Math.round(activeDevelop.texture)}`],
                        ['clarity', 'Claridad', -100, 100, `${activeDevelop.clarity >= 0 ? '+' : ''}${Math.round(activeDevelop.clarity)}`],
                        ['dehaze', 'Eliminar neblina', -100, 100, `${activeDevelop.dehaze >= 0 ? '+' : ''}${Math.round(activeDevelop.dehaze)}`],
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
                          value={Math.round(activeDevelop[k])}
                          onChange={(e) => updateField(k, Number(e.target.value))}
                          onDoubleClick={() => updateField(k, 0)}
                          title="Doble clic para restablecer a 0"
                        />
                      </div>
                    ))}
                  </div>
                </details>

                {/* Stage D + E Modular Look Panel with Live 14-Profile Film Thumbnails & .cube LUTs */}
                <PhotoLookPanel
                  activePhoto={activePhoto}
                  activeLook={activeLook}
                  lookEdited={lookEdited}
                  activeCubeWarning={activeCubeEntry?.warning ?? null}
                  localPcLuts={localPcLuts}
                  localLutSearch={localLutSearch}
                  scanningLocalLuts={scanningLocalLuts}
                  onLocalLutSearchChange={setLocalLutSearch}
                  onUpdateLook={updateLook}
                  onHoverLook={setHoverLook}
                  onBrowseCubeLut={() => void handleBrowseCubeLut()}
                  onScanLocalPcLuts={() => void handleScanLocalPcLuts()}
                  onSelectLocalPcLut={(entry) => void handleSelectLocalPcLut(entry)}
                />

                {/* Pack A (Fase A3) Accordion 4: Recorte, Enderezamiento y Rotación no destructiva */}
                <details className="ps-accordion" open={cropEdited}>
                  <summary className="ps-accordion-head">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Crop size={11} /> Recorte y Rotación {cropEdited && <em className="pg-dot-ind">●</em>}
                    </span>
                    <ChevronDown size={12} className="ps-acc-chev" />
                  </summary>
                  <div className="ps-accordion-body">
                    <div className="field-row">
                      <span className="field-label-row">
                        Relación de aspecto
                        {activePhoto && (
                          <em style={{ fontStyle: 'normal', color: 'var(--text-muted)', fontSize: 10 }}>
                            {croppedDims.width} × {croppedDims.height}
                          </em>
                        )}
                      </span>
                      <div className="ps-crop-presets">
                        {CROP_ASPECT_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={`btn btn-sm ${activeCrop.aspectPreset === p.id ? 'btn-active' : ''}`}
                            style={{ fontSize: 10, padding: '3px 6px' }}
                            disabled={!activePhoto}
                            onClick={() => handleApplyAspectPreset(p.id)}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1, fontSize: 10.5 }}
                        disabled={!activePhoto}
                        onClick={() => handleRotate90(-90)}
                        title="Rotar 90° a la izquierda (no destructivo)"
                      >
                        <RotateCcw size={11} /> -90°
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1, fontSize: 10.5 }}
                        disabled={!activePhoto}
                        onClick={() => handleRotate90(90)}
                        title="Rotar 90° a la derecha (no destructivo)"
                      >
                        <RotateCw size={11} /> +90°
                      </button>
                    </div>

                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Enderezar (Auto-encuadre)</span>
                        <span className="slider-val">
                          {activeCrop.straightenDeg >= 0 ? '+' : ''}{activeCrop.straightenDeg.toFixed(1)}°
                        </span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={-450}
                        max={450}
                        value={Math.round(activeCrop.straightenDeg * 10)}
                        onChange={(e) => updateCrop({ straightenDeg: Number(e.target.value) / 10 })}
                        onDoubleClick={() => updateCrop({ straightenDeg: 0 })}
                      />
                    </div>

                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Reencuadre (Escala)</span>
                        <span className="slider-val">{Math.round(Math.max(activeCrop.w, activeCrop.h) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={25}
                        max={100}
                        value={Math.round(Math.max(activeCrop.w, activeCrop.h) * 100)}
                        onChange={(e) => {
                          const targetMax = Number(e.target.value) / 100;
                          const curMax = Math.max(0.08, Math.max(activeCrop.w, activeCrop.h));
                          const scale = targetMax / curMax;
                          const nw = Math.max(0.1, Math.min(1, activeCrop.w * scale));
                          const nh = Math.max(0.1, Math.min(1, activeCrop.h * scale));
                          const cx = activeCrop.x + activeCrop.w * 0.5;
                          const cy = activeCrop.y + activeCrop.h * 0.5;
                          updateCrop({
                            w: nw,
                            h: nh,
                            x: Math.max(0, Math.min(1 - nw, cx - nw * 0.5)),
                            y: Math.max(0, Math.min(1 - nh, cy - nh * 0.5)),
                          });
                        }}
                        onDoubleClick={() => handleApplyAspectPreset(activeCrop.aspectPreset)}
                      />
                    </div>

                    {activeCrop.w < 0.995 && (
                      <div className="slider-row">
                        <div className="slider-head">
                          <span>Desplazar X</span>
                          <span className="slider-val">{Math.round((activeCrop.x / Math.max(0.001, 1 - activeCrop.w)) * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          className="range-input"
                          min={0}
                          max={100}
                          value={Math.round((activeCrop.x / Math.max(0.001, 1 - activeCrop.w)) * 100)}
                          onChange={(e) => updateCrop({ x: (Number(e.target.value) / 100) * (1 - activeCrop.w) })}
                          onDoubleClick={() => updateCrop({ x: (1 - activeCrop.w) * 0.5 })}
                        />
                      </div>
                    )}

                    {activeCrop.h < 0.995 && (
                      <div className="slider-row">
                        <div className="slider-head">
                          <span>Desplazar Y</span>
                          <span className="slider-val">{Math.round((activeCrop.y / Math.max(0.001, 1 - activeCrop.h)) * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          className="range-input"
                          min={0}
                          max={100}
                          value={Math.round((activeCrop.y / Math.max(0.001, 1 - activeCrop.h)) * 100)}
                          onChange={(e) => updateCrop({ y: (Number(e.target.value) / 100) * (1 - activeCrop.h) })}
                          onDoubleClick={() => updateCrop({ y: (1 - activeCrop.h) * 0.5 })}
                        />
                      </div>
                    )}

                    {cropEdited && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ width: '100%' }}
                        onClick={() => updateCrop({ ...DEFAULT_PHOTO_CROP }, 'Restablecer recorte')}
                      >
                        <RotateCcw size={10} /> Restablecer recorte y rotación
                      </button>
                    )}
                  </div>
                </details>
              </>
            )}

            {rightTab === 'curves' && (
              <>
                <div className="pg-section">
                  <div className="pg-sec-head">
                    <span>Curvas RGB (Y / R / G / B) {!isRgbCurvesIdentity(activeDevelop.rgbCurves) && <em className="pg-dot-ind">●</em>}</span>
                    {!isRgbCurvesIdentity(activeDevelop.rgbCurves) && (
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => updateField('rgbCurves', clonePhotoDevelop(DEFAULT_PHOTO_DEVELOP).rgbCurves)}
                      >
                        <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
                      </button>
                    )}
                  </div>
                  <ToneCurveEditor
                    value={activeDevelop.rgbCurves.y}
                    rgbCurves={activeDevelop.rgbCurves}
                    onChange={(y) => updateField('rgbCurves', { ...activeDevelop.rgbCurves, y })}
                    onChangeRgb={(rgb) => updateField('rgbCurves', rgb)}
                  />
                </div>

                <div className="pg-section">
                  <div className="pg-sec-head">
                    <span>HSL (Tono / Sat / Lum) {!isSixColorIdentity(activeDevelop.hsl) && <em className="pg-dot-ind">●</em>}</span>
                    {!isSixColorIdentity(activeDevelop.hsl) && (
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => updateField('hsl', JSON.parse(JSON.stringify(DEFAULT_SIX_COLOR_HUES)))}
                      >
                        <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
                      </button>
                    )}
                  </div>
                  <HueVectorsMini
                    value={activeDevelop.hsl}
                    onChange={(nextHsl) => updateField('hsl', nextHsl)}
                  />
                </div>

                {/* Stage E: 3-Way Photographic Color Grading (Shadows / Midtones / Highlights) */}
                <PhotoColorGradingPanel
                  value={activeDevelop.colorGrading}
                  disabled={!activePhoto}
                  onChange={(nextCg) => updateField('colorGrading', nextCg)}
                />
              </>
            )}

            {rightTab === 'masks' && (
              <PhotoMasksPanel
                masks={activeMasksList}
                selectedMaskId={selectedMask?.id ?? null}
                showOverlay={showMaskOverlay}
                disabled={!activePhoto}
                onSelectMask={setSelectedMaskId}
                onToggleOverlay={() => setShowMaskOverlay((v) => !v)}
                onChangeMasks={(nextMasks, label) => {
                  if (label) nextHistoryLabelRef.current = { label };
                  setActiveDevelop((prev) => ({
                    ...prev,
                    masks: nextMasks.length > 0 ? nextMasks : undefined,
                  }));
                }}
              />
            )}

            {rightTab === 'detail' && (
              <>
                <details className="ps-accordion" open>
                  <summary className="ps-accordion-head">
                    <span>Enfoque (Unsharp Mask) {activeDevelop.sharpenAmount > 0.5 && <em className="pg-dot-ind">●</em>}</span>
                    <ChevronDown size={12} className="ps-acc-chev" />
                  </summary>
                  <div className="ps-accordion-body">
                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Cantidad</span>
                        <span className="slider-val">{Math.round(activeDevelop.sharpenAmount)}</span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={0}
                        max={100}
                        value={Math.round(activeDevelop.sharpenAmount)}
                        onChange={(e) => updateField('sharpenAmount', Number(e.target.value))}
                        onDoubleClick={() => updateField('sharpenAmount', 0)}
                      />
                    </div>
                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Radio</span>
                        <span className="slider-val">{activeDevelop.sharpenRadius.toFixed(1)} px</span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={5}
                        max={30}
                        value={Math.round(activeDevelop.sharpenRadius * 10)}
                        onChange={(e) => updateField('sharpenRadius', Number(e.target.value) / 10)}
                        onDoubleClick={() => updateField('sharpenRadius', 1.2)}
                      />
                    </div>
                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Máscara de bordes</span>
                        <span className="slider-val">{Math.round(activeDevelop.sharpenMasking)}%</span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={0}
                        max={100}
                        value={Math.round(activeDevelop.sharpenMasking)}
                        onChange={(e) => updateField('sharpenMasking', Number(e.target.value))}
                        onDoubleClick={() => updateField('sharpenMasking', 25)}
                        title="Protege cielos y tonos de piel para enfocar solo bordes reales"
                      />
                    </div>
                  </div>
                </details>

                <details className="ps-accordion" open>
                  <summary className="ps-accordion-head">
                    <span>Reducción de Ruido {(activeDevelop.denoiseLuma > 0.5 || activeDevelop.denoiseChroma > 0.5) && <em className="pg-dot-ind">●</em>}</span>
                    <ChevronDown size={12} className="ps-acc-chev" />
                  </summary>
                  <div className="ps-accordion-body">
                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Luminancia (preserva bordes)</span>
                        <span className="slider-val">{Math.round(activeDevelop.denoiseLuma)}</span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={0}
                        max={100}
                        value={Math.round(activeDevelop.denoiseLuma)}
                        onChange={(e) => updateField('denoiseLuma', Number(e.target.value))}
                        onDoubleClick={() => updateField('denoiseLuma', 0)}
                      />
                    </div>
                    <div className="slider-row">
                      <div className="slider-head">
                        <span>Color (ruido cromático)</span>
                        <span className="slider-val">{Math.round(activeDevelop.denoiseChroma)}</span>
                      </div>
                      <input
                        type="range"
                        className="range-input"
                        min={0}
                        max={100}
                        value={Math.round(activeDevelop.denoiseChroma)}
                        onChange={(e) => updateField('denoiseChroma', Number(e.target.value))}
                        onDoubleClick={() => updateField('denoiseChroma', 0)}
                      />
                    </div>
                  </div>
                </details>

                {/* Stage E: Film Grain (PCG32), Halation, Post-Crop Vignette & Lens Corrections (CA/Defringe) */}
                <PhotoOpticsPanel
                  value={activeDevelop.optics}
                  disabled={!activePhoto}
                  lensModel={activeRawMeta?.lensModel}
                  focalLengthMm={activeRawMeta?.focalLengthMm}
                  onChange={(nextOptics) => updateField('optics', nextOptics)}
                />
              </>
            )}

            {rightTab === 'history' && (
              <HistorySnapshotsPanel
                mediaLabel={activePhoto?.name ?? 'Sin fotografía'}
                entries={activeTimeline?.entries ?? []}
                currentIndex={activeTimeline?.index ?? 0}
                canUndo={canUndo}
                canRedo={canRedo}
                snapshots={activeSnapshots}
                comparingSnapshotId={comparingSnapshotId}
                hasClipboard={Boolean(clipboardPacket)}
                clipboardSourceLabel={clipboardPacket?.sourceLabel}
                onUndo={handleUndo}
                onRedo={handleRedo}
                onJumpToIndex={handleJumpHistory}
                onSaveSnapshot={handleSaveSnapshot}
                onToggleCompareSnapshot={handleToggleCompareSnapshot}
                onRestoreSnapshot={handleRestoreSnapshot}
                onDeleteSnapshot={handleDeleteSnapshot}
                onCopyGrade={handleCopyAdjustments}
                onPasteGrade={() => handlePasteAdjustments()}
                onOpenSelectivePaste={() => setShowSelectivePaste(true)}
              />
            )}
          </div>
        </div>

        {/* Sticky Quick Copy / Paste Footer */}
        <div className="pg-export-footer">
          <div style={{ display: 'flex', gap: 5 }}>
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              disabled={!activePhoto}
              onClick={handleCopyAdjustments}
              title="Copiar ajustes fotográficos (Ctrl+C)"
            >
              <Copy size={11} /> Copiar
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ flex: 1 }}
              disabled={!activePhoto || !clipboardPacket}
              onClick={() => handlePasteAdjustments()}
              title="Pegar ajustes fotográficos (Ctrl+V)"
            >
              Pegar
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!activePhoto || !clipboardPacket}
              onClick={() => setShowSelectivePaste(true)}
              title="Elegir qué categorías pegar (Ctrl+Shift+V)"
            >
              Selectivo…
            </button>
          </div>
        </div>
      </aside>

      {/* Selective Paste Modal (Photo Attributes) */}
      {showSelectivePaste && clipboardPacket && (
        <div className="intenza-modal-backdrop" onMouseDown={() => setShowSelectivePaste(false)}>
          <div className="intenza-modal-card" onMouseDown={(e) => e.stopPropagation()}>
            <div className="intenza-modal-header">
              <div className="intenza-modal-title">
                <Copy size={13} style={{ color: 'var(--intenza-yellow)' }} />
                <span>Pegado Selectivo Fotográfico</span>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" onClick={() => setShowSelectivePaste(false)}>
                <X size={14} />
              </button>
            </div>
            <div className="intenza-modal-body">
              <div className="paste-attr-grid">
                {PHOTO_ATTR_LABELS.map((item) => (
                  <label key={item.key} className="paste-attr-row">
                    <input
                      type="checkbox"
                      checked={selectiveAttrs[item.key]}
                      onChange={(e) =>
                        setSelectiveAttrs((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                    />
                    <span className="paste-attr-info">
                      <strong>{item.title}</strong>
                      <span>{item.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="intenza-modal-footer">
              <button type="button" className="btn btn-sm" onClick={() => setShowSelectivePaste(false)}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  handlePasteAdjustments(selectiveAttrs);
                  setShowSelectivePaste(false);
                }}
              >
                Aplicar seleccionados
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Single / Batch Photo Export Modal */}
      <PhotoExportModal
        open={exportModalMode !== null}
        mode={exportModalMode ?? 'single'}
        photoName={activePhoto?.name ?? 'Foto'}
        resolutionLabel={activePhoto ? `${croppedDims.width} × ${croppedDims.height} px` : '—'}
        batchCount={batchTargetPhotos.length}
        exporting={isExporting}
        progressText={exportProgressText}
        progressPct={exportPct}
        onClose={() => setExportModalMode(null)}
        onCancelExport={() => {
          batchCancelRef.current = true;
        }}
        onConfirm={(settings) => void handleRunPhotoExport(settings)}
      />
    </div>
  );
};
