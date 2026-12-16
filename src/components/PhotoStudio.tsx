import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FolderPlus,
  History,
  ImagePlus,
  Layers,
  PanelLeft,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
  ZoomIn,
} from 'lucide-react';
import { LoadedStill, RawDevelopParams } from '../types';
import {
  bytesToRgb16,
  cloneRawDevelopParams,
  DEFAULT_RAW_DEVELOP_PARAMS,
  formatRawCameraSummary,
  formatShutterSpeed,
} from '../engine/rawEngine';
import {
  clonePhotoDevelop,
  DEFAULT_PHOTO_DEVELOP,
  developPhotoBuffer,
  inferPhotoEditMeta,
  isPhotoDevelopIdentity,
  normalizePhotoDevelop,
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

export type PhotoStudioTab = 'develop' | 'curves' | 'detail' | 'history';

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
  onLoadPhotos: () => void;
  onDropPhotos: (files: File[]) => void;
  onEditBridgeChange?: (bridge: PhotoEditBridge | null) => void;
  onNotify?: (message: string, type?: 'success' | 'info' | 'error') => void;
}

const PHOTO_SNAPSHOTS_KEY = 'intenza_photo_snapshots_v1';

const PHOTO_ATTR_LABELS: Array<{ key: keyof PhotoAttributeSelection; title: string; desc: string }> = [
  { key: 'raw', title: 'Sensor RAW (LibRaw)', desc: 'Balance WB RAW, Exposición previa, Altas Luces, Demosaicing, Encuadre y Ruido RAW' },
  { key: 'light', title: 'Luz y Tono', desc: 'Exposición, Contraste, Altas Luces, Sombras, Blancos y Negros' },
  { key: 'color', title: 'Color y WB', desc: 'Temperatura, Matiz, Intensidad (Vibrance) y Saturación' },
  { key: 'presence', title: 'Presencia', desc: 'Textura, Claridad y Eliminación de neblina' },
  { key: 'curves', title: 'Curvas RGB', desc: 'Curvas tonales Y / R / G / B' },
  { key: 'hsl', title: 'Mezclador HSL', desc: 'Tono, Saturación y Luminancia en 6 bandas' },
  { key: 'detail', title: 'Detalle', desc: 'Enfoque (Cantidad/Radio/Máscara) y Reducción de ruido' },
];

export const PhotoStudio: React.FC<PhotoStudioProps> = ({
  gallery,
  initialPhoto,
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
    Map<string, { rgb16: Uint16Array; width: number; height: number; key: string; qualityMode: 'fast' | 'full' }>
  >(new Map());
  const rawReqSeqRef = useRef(0);

  // Workspace UI states
  const [rightTab, setRightTab] = useState<PhotoStudioTab>('develop');
  const [showLeftPresets, setShowLeftPresets] = useState(true);
  const [compareMode, setCompareMode] = useState<PhotoCompareMode>('after-only');
  const [splitPos, setSplitPos] = useState(0.5);
  const [zoomMode, setZoomMode] = useState<'fit' | '100' | '200'>('fit');
  const [holdOriginal, setHoldOriginal] = useState(false);
  const [showScopes, setShowScopes] = useState(false);
  const [stageDragOver, setStageDragOver] = useState(false);
  const [compareStateA, setCompareStateA] = useState<PhotoDevelopState | null>(null);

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
          const cache = rawBufferCacheRef.current;
          if (cache.size >= 6 && !cache.has(activePhoto.id)) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey) cache.delete(oldestKey);
          }
          cache.set(activePhoto.id, {
            rgb16,
            width: res.width,
            height: res.height,
            key: cacheKey,
            qualityMode: effectiveParams.qualityMode,
          });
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

  // Local PhotoStudio navigation shortcuts (←/→ filmstrip, \ quick original peek; Ctrl+Z/Y/C/V routed centrally from App)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activePhoto?.id, photos]);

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
        develop: activeDevelop,
        compareDevelopA: compareStateA,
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
        develop: holdOriginal ? DEFAULT_PHOTO_DEVELOP : activeDevelop,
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
    const out = developPhotoBuffer({ rgba: img.data, width: w, height: h, develop: activeDevelop });
    ctx.putImageData(new ImageData(new Uint8ClampedArray(out.rgba8), w, h), 0, 0);
  }, [activePhoto, activeDevelop, compareMode, splitPos, holdOriginal, compareStateA, rawViewMode, rawBufferVersion]);

  // Preset Handlers
  const handleApplyPresetToCurrent = useCallback(
    (preset: PhotoPreset) => {
      if (!activePhoto) return;
      nextHistoryLabelRef.current = { label: `Preset: ${preset.name}` };
      const cloned = applyPhotoPresetNonDestructive(preset);
      setActiveDevelop(cloned, false);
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
      setDevelopByPhotoId((prev) => {
        const next = { ...prev };
        for (const ph of batchTargetPhotos) {
          next[ph.id] = applyPhotoPresetNonDestructive(preset);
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
    URL.revokeObjectURL(url);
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
          let rawFullInput: { rgb16: Uint16Array; width: number; height: number } | null = null;
          if (activePhoto.isRaw && activePhoto.filePath && window.electronAPI?.rawDevelopFile) {
            const cached = rawBufferCacheRef.current.get(activePhoto.id);
            const fullParams: RawDevelopParams = {
              ...cloneRawDevelopParams(activeDevelop.raw),
              qualityMode: 'full',
            };
            const fullKey = `${activePhoto.id}|${JSON.stringify(fullParams)}`;
            if (cached && cached.key === fullKey && cached.qualityMode === 'full') {
              rawFullInput = { rgb16: cached.rgb16, width: cached.width, height: cached.height };
            } else {
              setExportProgressText(`Decodificando RAW 16-bit a resolución nativa (${activePhoto.name})…`);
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
              };
            }
          }

          setExportProgressText(`Revelando ${activePhoto.name} (${rawFullInput?.width ?? activePhoto.width}×${rawFullInput?.height ?? activePhoto.height})…`);
          let origBytes: Uint8Array | null = null;
          if (!activePhoto.isRaw && settings.preserveMetadata && settings.format === 'jpeg' && activePhoto.filePath && window.electronAPI?.readFileByPath) {
            const raw = await window.electronAPI.readFileByPath(activePhoto.filePath);
            if (raw?.buffer) origBytes = raw.buffer;
          }
          setExportPct(55);
          const result = await exportDevelopedPhotoBytes({
            still: activePhoto,
            develop: activeDevelop,
            settings,
            originalFileBytes: origBytes,
            rgb16Input: rawFullInput,
          });
          setExportPct(90);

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
            URL.revokeObjectURL(url);
            setExportModalMode(null);
            onNotify?.(`Fotografía descargada (${result.width}×${result.height}).`, 'success');
          }
        } else {
          // Batch Export
          const targets = batchTargetPhotos;
          if (targets.length === 0) return;
          const files: Array<{ fileName: string; bytes: Uint8Array }> = [];
          for (let i = 0; i < targets.length; i++) {
            const ph = targets[i];
            setExportProgressText(`Revelando ${i + 1}/${targets.length}: ${ph.name}…`);
            setExportPct(Math.round(((i + 0.5) / targets.length) * 90));
            const dev = developByPhotoId[ph.id] ?? DEFAULT_PHOTO_DEVELOP;
            let rawFullInput: { rgb16: Uint16Array; width: number; height: number } | null = null;
            if (ph.isRaw && ph.filePath && window.electronAPI?.rawDevelopFile) {
              const fullParams: RawDevelopParams = {
                ...cloneRawDevelopParams(dev.raw),
                qualityMode: 'full',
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
                };
              }
            }
            let origBytes: Uint8Array | null = null;
            if (!ph.isRaw && settings.preserveMetadata && settings.format === 'jpeg' && ph.filePath && window.electronAPI?.readFileByPath) {
              const raw = await window.electronAPI.readFileByPath(ph.filePath);
              if (raw?.buffer) origBytes = raw.buffer;
            }
            const res = await exportDevelopedPhotoBytes({
              still: ph,
              develop: dev,
              settings,
              originalFileBytes: origBytes,
              rgb16Input: rawFullInput,
            });
            const cleanBase = ph.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*]+/g, '_');
            files.push({
              fileName: `${cleanBase}${settings.suffix || ''}.${res.ext}`,
              bytes: res.bytes,
            });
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
    [activeDevelop, activePhoto, batchTargetPhotos, developByPhotoId, exportModalMode, onNotify]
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
  const curvesOrHslEdited = !isRgbCurvesIdentity(activeDevelop.rgbCurves) || !isSixColorIdentity(activeDevelop.hsl);
  const detailEdited =
    activeDevelop.sharpenAmount > 0.5 || activeDevelop.denoiseLuma > 0.5 || activeDevelop.denoiseChroma > 0.5;

  const selectedBatchCount = photos.filter((p) => selectedBatchIds[p.id]).length;

  return (
    <div className="photo-studio">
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
              className={`seg-btn ${compareMode === 'after-only' ? 'active' : ''}`}
              onClick={() => setCompareMode('after-only')}
            >
              Editada
            </button>
            <button
              type="button"
              className={`seg-btn ${compareMode === 'before-after' ? 'active' : ''}`}
              onClick={() => setCompareMode('before-after')}
            >
              Antes | Después
            </button>
            <button
              type="button"
              className={`seg-btn ${compareMode === 'split-side' ? 'active' : ''}`}
              onClick={() => setCompareMode('split-side')}
            >
              Dividida
            </button>
            <button
              type="button"
              className={`seg-btn ${compareMode === 'ab-wipe' ? 'active' : ''}`}
              onClick={() => {
                if (!compareStateA) setCompareStateA(clonePhotoDevelop(activeDevelop));
                setCompareMode('ab-wipe');
              }}
              title="Comparar Look A guardado contra tu edición actual (B)"
            >
              A / B
            </button>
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
              className={`btn btn-sm ${zoomMode !== 'fit' ? 'btn-active' : ''}`}
              onClick={() => setZoomMode((z) => (z === 'fit' ? '100' : z === '100' ? '200' : 'fit'))}
              title="Cambiar zoom (Ajustar / 100% / 200%)"
            >
              <ZoomIn size={12} /> {zoomMode === 'fit' ? 'Ajustar' : `${zoomMode}%`}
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
          className={`ps-canvas-wrap ${stageDragOver ? 'drag-over' : ''} ${zoomMode !== 'fit' ? 'zoomed' : ''}`}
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
            if (compareMode !== 'before-after' && compareMode !== 'ab-wipe') return;
            draggingSplitRef.current = true;
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            updateSplitFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (!draggingSplitRef.current) return;
            updateSplitFromClientX(e.clientX);
          }}
          onPointerUp={() => {
            draggingSplitRef.current = false;
          }}
        >
          {!activePhoto ? (
            <div className="ps-empty-stage">
              <ImagePlus size={28} style={{ color: 'var(--intenza-yellow)' }} />
              <strong>Estudio Fotográfico INTENZA</strong>
              <span>Arrastra fotografías JPG, PNG o TIFF aquí, o pulsa Cargar fotos para iniciar el revelado no destructivo.</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={onLoadPhotos}>
                <ImagePlus size={12} /> Cargar fotografías
              </button>
            </div>
          ) : (
            <>
              <canvas
                ref={canvasRef}
                className="ps-preview-canvas"
                style={
                  zoomMode === '100'
                    ? { maxWidth: 'none', maxHeight: 'none', width: activePhoto.width, height: activePhoto.height }
                    : zoomMode === '200'
                      ? { maxWidth: 'none', maxHeight: 'none', width: activePhoto.width * 2, height: activePhoto.height * 2 }
                      : undefined
                }
              />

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
              {photos.length} foto{photos.length === 1 ? '' : 's'}
            </span>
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
            {photos.map((ph) => {
              const isCurrent = ph.id === activePhoto?.id;
              const hasEdits = !isPhotoDevelopIdentity(developByPhotoId[ph.id]);
              const isChecked = Boolean(selectedBatchIds[ph.id]);
              return (
                <div
                  key={ph.id}
                  className={`ps-thumb-item ${isCurrent ? 'active' : ''}`}
                  onClick={() => setActivePhotoId(ph.id)}
                  title={`${ph.name} (${ph.width}×${ph.height})`}
                >
                  <img src={ph.thumbUrl} alt={ph.name} />
                  {hasEdits && <span className="ps-thumb-edited-dot" title="Revelado activo" />}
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
        <div className="pg-right-tabs" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }} role="tablist">
          {(
            [
              { id: 'develop', lbl: 'Revelado', Icon: SlidersHorizontal, dot: lightEdited || colorEdited || presenceEdited },
              { id: 'curves', lbl: 'Curvas/HSL', Icon: Activity, dot: curvesOrHslEdited },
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
              </>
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
        resolutionLabel={activePhoto ? `${activePhoto.width} × ${activePhoto.height} px` : '—'}
        batchCount={batchTargetPhotos.length}
        exporting={isExporting}
        progressText={exportProgressText}
        progressPct={exportPct}
        onClose={() => setExportModalMode(null)}
        onConfirm={(settings) => void handleRunPhotoExport(settings)}
      />
    </div>
  );
};
