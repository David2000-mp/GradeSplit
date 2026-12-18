import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { extractStillSceneProfiles, rankReferencesForClip } from './engine/referenceMatcher';
import { runBatchMatchAsync, terminateBatchMatchWorker } from './engine/workers/batchMatchAsync';
import { useSceneProfilesReady } from './components/useSceneProfilesReady';
import { usePrintFilmLut } from './components/usePrintFilmLut';
import { VisorLightMatchBox } from './components/VisorLightMatchBox';
import { ResolveIndicator } from './components/ResolveIndicator';
import { PremiereIndicator } from './components/PremiereIndicator';
import type { PremiereEnvironmentStatus } from './engine/premiereBridgeEngine';
import { IntenzaMark } from './components/IntenzaMark';
import { AppMenuBar, AppMenuGroup } from './components/AppMenuBar';
import { ShortcutsModal } from './components/ShortcutsModal';
import type { PowerGradeToolCategory, StudioEditBridge } from './components/PowerGradeStudio';
import type { PhotoEditBridge } from './components/PhotoStudio';
import { normalizePhotoDevelop, type PhotoDevelopState } from './engine/photoDevelopEngine';
import { PasteAttributesModal } from './components/PasteAttributesModal';
import {
  canRedo as canRedoHistory,
  canUndo as canUndoHistory,
  createHistoryStore,
  deepCloneState,
  ensureTimeline,
  HistoryStore,
  pushHistoryState,
  redoHistory,
  undoHistory,
} from './engine/editHistoryEngine';
import {
  adaptGradePacketForViewerLut,
  GRADE_CLIPBOARD_EVENT,
  GradeAdjustmentPacket,
  GradeAttributeSelection,
  readGradeClipboardPacket,
  saveGradeClipboardPacket,
} from './engine/gradeClipboard';
import {
  Copy,
  Download,
  FolderOpen,
  GitBranch,
  Maximize,
  Minimize,
  PanelLeft,
  PanelRight,
} from 'lucide-react';
import {
  ComparisonConfig,
  ComparisonMode,
  DEFAULT_CONFIG,
  LoadedStill,
  LoadedWatermark,
  NormalizedROI,
  ProjectFileData,
  SavedPreset,
  DaVinciBridgeStatus,
  TimelineFrameItem,
} from './types';
import {
  createDemoStillPair,
  loadStillFromBytes,
  loadStillFromFile,
  loadStillsInChunks,
  loadWatermarkFromBytes,
  loadWatermarkFromDataUrl,
  loadWatermarkFromFile,
} from './engine/imageLoader';
import {
  computeOutputLayout,
  exportComparisonBytes,
} from './engine/renderComparison';
import { safeJsonParse } from './engine/safeJson';
import { LeftSidebar } from './components/LeftSidebar';
import { CanvasStage } from './components/CanvasStage';
import { InspectorTab, RightInspector } from './components/RightInspector';
import {
  computeColorSimilarity,
  warmImageStats,
} from './engine/colorSimilarity';
import { GuideOverlay, QCViewMode } from './engine/qcViewEffects';
import {
  buildCommercialClientReportHtml,
  buildMatchReportJson,
  buildMatchReportText,
  buildTimelineClientReportHtml,
  renderMatchReportPngBytes,
} from './engine/reportExporter';
import { auditTimelineNodeConsistency } from './engine/nodeStructureAudit';
import { buildSupportDiagnosticsBundle } from './engine/diagnosticsBundle';
import {
  BRAND_VIDEO_URLS,
  BrandIntroPreset,
  IntenzaBrandLoader,
  IntenzaSplashOverlay,
  isSplashDisabled,
  setSplashDisabled,
} from './components/IntenzaBrandOverlays';
import { useI18n } from './i18n';
import { OnboardingWizardModal } from './components/OnboardingWizardModal';
import { LicenseModal } from './components/LicenseModal';
import {
  detectExistingUserSignals,
  loadOnboardingPrefsLocal,
  ONBOARDING_SKIP_AUTOMATED_KEY,
  OnboardingPreferences,
  sanitizeOnboardingPreferences,
  saveOnboardingPrefsLocal,
  shouldAutoOpenOnboarding,
} from './engine/onboardingPrefs';
import {
  analyzeReferenceStill,
  compareReferenceProfiles,
} from './engine/referenceIntelligence';
import {
  convertWideGamutStillToSrgb,
  isConvertibleWideGamut,
} from './engine/gamutConversion';
import {
  buildClosedLoopVerifyReport,
  ResolveClosedLoopReport,
} from './engine/closedLoopVerify';
import {
  buildIntenzaSessionData,
  hasRecoverableSessionContent,
  IntenzaSessionData,
  parseIntenzaSession,
  serializeIntenzaSession,
} from './engine/sessionManager';
import {
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from './engine/storageMigration';
import {
  summarizeTimelineRun,
} from './engine/timelineOperationLog';
import { useTimelineIntelligence } from './hooks/useTimelineIntelligence';
import { useAppShortcuts } from './hooks/useAppShortcuts';
import {
  BatchClipMatch,
  buildBatchReportText,
  generateProjectMasterCubeLut,
  summarizeBatch,
  BatchMatchSummary,
} from './engine/batchMatcher';
const BatchMatchView = lazy(() =>
  import('./components/BatchMatchView').then((m) => ({ default: m.BatchMatchView }))
);
import {
  applyExternalLutToStill,
  applyLut3DToStill,
  CompiledLut3D,
  compileMatchLut3D,
  DEFAULT_LUT_SETTINGS,
  generateMatchCubeLut,
  LutMatchSettings,
  parseCubeLutText,
} from './engine/lutGenerator';
import { generateMatchCubeLutAsync } from './engine/workers/batchLutAsync';
import { renderProjectContactSheetBytes } from './engine/contactSheet';
import { exportAnimatedWipeWebm } from './engine/videoExporter';
import {
  generatePowerGradePackageFiles,
  PowerGradeBlueprint,
  PowerGradeConfig,
} from './engine/powerGradeEngine';
const PowerGradeStudio = lazy(() =>
  import('./components/PowerGradeStudio').then((m) => ({ default: m.PowerGradeStudio }))
);
const PhotoStudio = lazy(() =>
  import('./components/PhotoStudio').then((m) => ({ default: m.PhotoStudio }))
);

const PRESETS_STORAGE_KEY = 'gradesplit_presets_v1';
const DAVINCI_LUT_DIR_KEY = 'gradesplit_davinci_lut_dir_v1';
const DEFAULT_DAVINCI_LUT_DIR =
  'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT\\IGUALAR';

const MODE_ITEMS: Array<{ mode: ComparisonMode; label: string }> = [
  { mode: 'wipe-vertical', label: 'Vertical' },
  { mode: 'wipe-horizontal', label: 'Horizontal' },
  { mode: 'wipe-diagonal', label: 'Diagonal' },
  { mode: 'side-by-side-h', label: 'Lado a lado' },
  { mode: 'side-by-side-v', label: 'Apilado' },
];

interface ToastState {
  message: string;
  type: 'success' | 'error' | 'info';
  filePath?: string;
}

export default function App() {
  const { lang, t, setLang } = useI18n();
  const [refStill, setRefStill] = useState<LoadedStill | null>(null);
  const [finalStill, setFinalStill] = useState<LoadedStill | null>(null);
  const [gallery, setGallery] = useState<LoadedStill[]>([]);
  const [batchRefs, setBatchRefs] = useState<LoadedStill[]>([]);
  const [batchClips, setBatchClips] = useState<LoadedStill[]>([]);
  const [workspaceView, setWorkspaceView] = useState<'viewer' | 'batch' | 'powergrade' | 'photo'>('viewer');
  const [watermark, setWatermark] = useState<LoadedWatermark | null>(null);
  const [config, setConfig] = useState<ComparisonConfig>(DEFAULT_CONFIG);

  // Minimalist Layout & Cinema Mode
  const [showLeftPanel, setShowLeftPanel] = useState<boolean>(true);
  const [showRightPanel, setShowRightPanel] = useState<boolean>(true);
  const [zenMode, setZenMode] = useState<boolean>(false);

  // Viewer & QC
  const [surroundColor, setSurroundColor] = useState<string>('#0c0c0c');
  const [zoom, setZoom] = useState<number>(1);
  const [quickPeek, setQuickPeek] = useState<'none' | 'ref' | 'final'>('none');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('match');
  const [showScopes, setShowScopes] = useState<boolean>(false);
  const [qcViewMode, setQcViewMode] = useState<QCViewMode>('normal');
  const [showClipping, setShowClipping] = useState<boolean>(false);
  const [probeEnabled, setProbeEnabled] = useState<boolean>(false);
  const [guideOverlay, setGuideOverlay] = useState<GuideOverlay>('none');
  const [roi, setRoi] = useState<NormalizedROI | null>(null);

  // LUT 3D Studio + External .cube Tester
  const [lutSettings, setLutSettings] = useState<LutMatchSettings>(DEFAULT_LUT_SETTINGS);
  const [debouncedLutSettings, setDebouncedLutSettings] = useState<LutMatchSettings>(DEFAULT_LUT_SETTINGS);
  const [previewLutActive, setPreviewLutActive] = useState<boolean>(false);
  const [lutCompareMode, setLutCompareMode] = useState<'ref-vs-lut' | 'orig-vs-lut'>('ref-vs-lut');
  const [externalLut, setExternalLut] = useState<{ name: string; lut: CompiledLut3D } | null>(null);
  const [externalLutStrength, setExternalLutStrength] = useState<number>(1.0);
  const [debouncedExtStrength, setDebouncedExtStrength] = useState<number>(1.0);

  // DaVinci Folder, Watch Folder, Export & Updates
  const [davinciLutDir, setDavinciLutDir] = useState<string | null>(() => {
    return (
      readMigratedStorageItem('intenza_davinci_lut_dir_v1', DAVINCI_LUT_DIR_KEY) ||
      DEFAULT_DAVINCI_LUT_DIR
    );
  });
  const [autosaveRecovery, setAutosaveRecovery] = useState<{
    data: IntenzaSessionData;
    savedAt: string | null;
  } | null>(null);
  const [watchFolderPath, setWatchFolderPath] = useState<string | null>(null);
  const [pendingLutSave, setPendingLutSave] = useState<{
    fileName: string;
    content: string;
    label: string;
  } | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isBatchExporting, setIsBatchExporting] = useState(false);
  const [showPowerGradeModal, setShowPowerGradeModal] = useState(false);
  const [isPowerGradeExporting, setIsPowerGradeExporting] = useState(false);
  const [videoProgress, setVideoProgress] = useState<number | null>(null);
  const [appVersion, setAppVersion] = useState<string>('4.5.0');
  const [showSplash, setShowSplash] = useState<boolean>(() => !isSplashDisabled());
  const [onboardingPrefs, setOnboardingPrefs] = useState<OnboardingPreferences | null>(() =>
    loadOnboardingPrefsLocal()
  );
  const [showOnboardingModal, setShowOnboardingModal] = useState<boolean>(false);
  const [showLicenseModal, setShowLicenseModal] = useState<boolean>(false);
  const [licenseStatus, setLicenseStatus] = useState<import('./types').LicenseStatusSnapshot | null>(null);
  const onboardingInitializedRef = useRef<boolean>(false);
  const [videoBrandIntro, setVideoBrandIntro] = useState<BrandIntroPreset>('none');
  const [premiereStatus, setPremiereStatus] = useState<PremiereEnvironmentStatus | null>(null);
  const [followPremiere, setFollowPremiere] = useState<boolean>(true);
  const lastFollowedPremiereKeyRef = useRef<string>('');
  const [premiereModalNonce, setPremiereModalNonce] = useState(0);
  const [pendingVideoDrop, setPendingVideoDrop] = useState<{ file: File; nonce: number } | null>(null);
  const [pendingPremiereClip, setPendingPremiereClip] = useState<{
    filePath: string;
    playheadSec?: number;
    nonce: number;
  } | null>(null);
  // Poll Premiere Pro status
  useEffect(() => {
    if (!window.electronAPI?.getPremiereStatus) return;
    let cancelled = false;
    const poll = () => {
      void window.electronAPI?.getPremiereStatus?.().then((st) => {
        if (!cancelled && st) setPremiereStatus(st);
      });
    };
    poll();
    const id = window.setInterval(poll, 3500);
    const unsubPull = window.electronAPI?.onPremiereLivePullClip?.((payload) => {
      if (!payload?.filePath) return;
      setWorkspaceView('powergrade');
      setPendingPremiereClip((prev) => ({
        filePath: payload.filePath,
        playheadSec: payload.playheadSec,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    });
    return () => {
      cancelled = true;
      window.clearInterval(id);
      unsubPull?.();
    };
  }, []);

  // Auto-Follow active clip in Adobe Premiere Pro when CEP panel is live & Siguiendo is enabled
  useEffect(() => {
    if (!followPremiere || !premiereStatus?.cepConnected || !premiereStatus.liveClipFilePath) return;
    const key = `${premiereStatus.liveClipName || ''}::${premiereStatus.liveClipFilePath}`;
    if (key === lastFollowedPremiereKeyRef.current) return;
    lastFollowedPremiereKeyRef.current = key;
    if (workspaceView === 'powergrade') {
      setPendingPremiereClip((prev) => ({
        filePath: premiereStatus.liveClipFilePath!,
        playheadSec: premiereStatus.livePlayheadSec ?? 0,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    }
  }, [followPremiere, premiereStatus, workspaceView]);
  const [showShortcutsModal, setShowShortcutsModal] = useState<boolean>(false);
  const [studioCategoryReq, setStudioCategoryReq] = useState<{ tab: PowerGradeToolCategory; nonce: number } | null>(null);
  const [studioEditBridge, setStudioEditBridge] = useState<StudioEditBridge | null>(null);
  const studioEditBridgeRef = useRef<StudioEditBridge | null>(null);
  studioEditBridgeRef.current = studioEditBridge;
  const [photoEditBridge, setPhotoEditBridge] = useState<PhotoEditBridge | null>(null);
  const photoEditBridgeRef = useRef<PhotoEditBridge | null>(null);
  photoEditBridgeRef.current = photoEditBridge;

  // Stage 2: Shared Grade Clipboard + Independent Undo/Redo for Visor & Lote
  const [sharedClipboard, setSharedClipboard] = useState<GradeAdjustmentPacket | null>(() =>
    readGradeClipboardPacket()
  );
  const [selectedBatchClipId, setSelectedBatchClipId] = useState<string | null>(null);
  const [batchPastedGrades, setBatchPastedGrades] = useState<Record<string, GradeAdjustmentPacket>>({});
  const [batchHistoryStore, setBatchHistoryStore] = useState<
    HistoryStore<Record<string, GradeAdjustmentPacket>>
  >(() =>
    ensureTimeline(
      createHistoryStore<Record<string, GradeAdjustmentPacket>>({ maxEntries: 60, maxMedia: 4 }),
      'batch:workspace',
      {},
      'Lote inicial'
    )
  );
  const [showBatchSelectivePaste, setShowBatchSelectivePaste] = useState(false);
  // Pack A (Fase A4): Persisted PhotoStudio develop map for .gradesplit project files
  const [photoEditsMap, setPhotoEditsMap] = useState<Record<string, PhotoDevelopState>>({});

  interface ViewerEditableState {
    lutSettings: LutMatchSettings;
    externalLutStrength: number;
    previewLutActive: boolean;
    config: ComparisonConfig;
  }
  const viewerMediaKey = `viewer:${refStill?.id ?? 'none'}:${finalStill?.id ?? 'none'}`;
  const [viewerHistoryStore, setViewerHistoryStore] = useState<HistoryStore<ViewerEditableState>>(() =>
    createHistoryStore<ViewerEditableState>({ maxEntries: 80, maxMedia: 24 })
  );
  const viewerApplyingHistoryRef = useRef(false);
  const viewerPrevKeyRef = useRef('');
  const viewerPrevStateRef = useRef<ViewerEditableState | null>(null);
  const [hotUpdateReady, setHotUpdateReady] = useState<boolean>(false);
  const [updateInfo, setUpdateInfo] = useState<{
    latestVersion: string;
    installerPath: string | null;
    status?: string;
    downloadPercent?: number;
    source?: string;
  } | null>(null);
  const [ofxStatus, setOfxStatus] = useState<{
    installed: boolean;
    installedVersion: string | null;
    bundledVersion: string;
    installerAvailable: boolean;
    needsUpdate: boolean;
  } | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const [presets, setPresets] = useState<SavedPreset[]>(() => {
    try {
      const raw = localStorage.getItem(PRESETS_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as SavedPreset[]) : [];
    } catch {
      return [];
    }
  });

  const refInputRef = useRef<HTMLInputElement>(null);
  const finalInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const cubeInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((next: ToastState, durationMs = 4500) => {
    setToast(next);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs);
  }, []);

  const updateConfig = useCallback((patch: Partial<ComparisonConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const addToGallery = useCallback((stills: LoadedStill[]) => {
    setGallery((prev) => {
      const next = [...prev];
      for (const s of stills) {
        if (!next.some((item) => item.name === s.name && item.width === s.width && item.height === s.height)) {
          next.push(s);
        }
      }
      return next.slice(0, 200);
    });
  }, []);

  // Debounce LUT settings for silky 60fps slider feel
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedLutSettings(lutSettings), 85);
    return () => window.clearTimeout(id);
  }, [lutSettings]);

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedExtStrength(externalLutStrength), 65);
    return () => window.clearTimeout(id);
  }, [externalLutStrength]);

  useEffect(() => {
    if ((!refStill || !finalStill) && previewLutActive && !externalLut) {
      setPreviewLutActive(false);
    }
  }, [refStill, finalStill, previewLutActive, externalLut]);

  const [convertBatchWideGamut, setConvertBatchWideGamut] = useState(false);

  const effectiveBatchRefs = useMemo(() => {
    if (!convertBatchWideGamut) return batchRefs;
    return batchRefs.map((ref) => {
      if (!isConvertibleWideGamut(ref.iccGamut)) return ref;
      try {
        return convertWideGamutStillToSrgb(ref, ref.iccGamut).still;
      } catch {
        return ref;
      }
    });
  }, [batchRefs, convertBatchWideGamut]);

  useEffect(() => {
    return () => {
      if (!convertBatchWideGamut) return;
      for (const r of effectiveBatchRefs) {
        if (r.iccGamutConvertedFrom && r.source instanceof HTMLCanvasElement) {
          r.source.width = 0;
          r.source.height = 0;
        }
      }
    };
  }, [effectiveBatchRefs, convertBatchWideGamut]);

  const galleryRefs = useMemo(() => {
    if (effectiveBatchRefs.length > 0) return effectiveBatchRefs;
    return gallery.filter((s) => /^REF_/i.test(s.name));
  }, [effectiveBatchRefs, gallery]);

  // Batch pairing (clips × refs colour comparisons) is heavy: it ran synchronously at startup and froze the UI
  // ~3 s with 15 × 42 stills. Now it runs only when the Lote view is open, one clip per tick, with progress.
  const [batchSummary, setBatchSummary] = useState<BatchMatchSummary>(() => summarizeBatch([]));
  const [batchProgress, setBatchProgress] = useState<number | null>(null);
  const batchKeyRef = useRef('');
  useEffect(() => {
    if (workspaceView !== 'batch') return;
    const key = `${effectiveBatchRefs.map((r) => r.id).join(',')}|${batchClips.map((c) => c.id).join(',')}`;
    if (key === batchKeyRef.current) return;
    if (effectiveBatchRefs.length === 0 || batchClips.length === 0) {
      setBatchSummary(summarizeBatch([]));
      batchKeyRef.current = key;
      return;
    }
    let cancelled = false;
    // phase 1 (main thread, DOM-bound): colour stats + scene profiles of every still in ~12 ms slices
    const toWarm = [...effectiveBatchRefs, ...batchClips];
    let w = 0;
    let t = 0;
    setBatchProgress(0);
    const step = () => {
      if (cancelled) return;
      if (w < toWarm.length) {
        const t0 = performance.now();
        while (w < toWarm.length && performance.now() - t0 < 12) {
          warmImageStats(toWarm[w]);
          extractStillSceneProfiles(toWarm[w]);
          w++;
        }
        setBatchProgress((0.4 * w) / toWarm.length);
        t = window.setTimeout(step, 0);
        return;
      }
      // phase 2: pairing maths in the dedicated Web Worker (UI thread stays free)
      runBatchMatchAsync(effectiveBatchRefs, batchClips, (f) => {
        if (!cancelled) setBatchProgress(0.4 + 0.6 * f);
      })
        .then((items) => {
          if (cancelled) return;
          setBatchSummary(summarizeBatch(items));
          setBatchProgress(null);
          batchKeyRef.current = key;
        })
        .catch(() => {
          if (!cancelled) setBatchProgress(null);
        });
    };
    t = window.setTimeout(step, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
      terminateBatchMatchWorker();
      setBatchProgress(null);
    };
  }, [workspaceView, effectiveBatchRefs, batchClips]);

  // Visor: real print LUT (Resolve Film Looks) + references ranked by light for the Final image
  const visorPrintLutStatus = usePrintFilmLut(lutSettings.printFilm?.profileId ?? null, null, () =>
    setLutSettings((s) => ({ ...s }))
  );
  const visorRefPool = useMemo(
    () => (finalStill ? (galleryRefs.length > 0 ? galleryRefs : gallery).filter((s) => s.id !== finalStill.id) : []),
    [finalStill, galleryRefs, gallery]
  );
  const visorProfilesReady = useSceneProfilesReady(useMemo(() => (finalStill ? [finalStill, ...visorRefPool] : []), [finalStill, visorRefPool]));
  const visorRefRanking = useMemo(() => {
    if (!finalStill || !visorProfilesReady || visorRefPool.length === 0) return [];
    return rankReferencesForClip(finalStill, visorRefPool, 5).matches;
  }, [finalStill, visorRefPool, visorProfilesReady]);
  const [visorPredicted, setVisorPredicted] = useState<Record<string, number>>({});
  useEffect(() => {
    setVisorPredicted({});
    if (!finalStill || visorRefRanking.length === 0) return;
    let cancelled = false;
    let i = 0;
    let t = 0;
    const step = () => {
      if (cancelled || i >= visorRefRanking.length) return;
      const m = visorRefRanking[i++];
      try {
        // predicted likeness to the ref: real fast match, without the optional print stage
        const lut = compileMatchLut3D(finalStill, [m.still], { ...debouncedLutSettings, printFilm: null }, 17);
        const pct = computeColorSimilarity(m.still, applyLut3DToStill(finalStill, lut, 200)).overall;
        setVisorPredicted((p) => ({ ...p, [m.still.id]: pct }));
      } catch {
        // advisory only
      }
      t = window.setTimeout(step, 30);
    };
    t = window.setTimeout(step, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // settings read once per Final/ranking on purpose (sliders must not re-run 5 matches)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finalStill, visorRefRanking]);

  const [convertWideGamutRef, setConvertWideGamutRef] = useState(false);
  const [closedLoopReport, setClosedLoopReport] = useState<ResolveClosedLoopReport | null>(null);
  const [isVerifyingResolve, setIsVerifyingResolve] = useState(false);

  const convertedRefBundle = useMemo(() => {
    if (!convertWideGamutRef || !refStill || !isConvertibleWideGamut(refStill.iccGamut)) {
      return null;
    }
    try {
      return convertWideGamutStillToSrgb(refStill, refStill.iccGamut);
    } catch {
      return null;
    }
  }, [convertWideGamutRef, refStill]);

  useEffect(() => {
    return () => {
      if (convertedRefBundle && convertedRefBundle.still.source instanceof HTMLCanvasElement) {
        convertedRefBundle.still.source.width = 0;
        convertedRefBundle.still.source.height = 0;
      }
    };
  }, [convertedRefBundle]);

  const effectiveRefStill = convertedRefBundle?.still ?? refStill;

  // Reset closed-loop report when the active pair changes
  useEffect(() => {
    setClosedLoopReport(null);
  }, [refStill?.id, finalStill?.id]);

  const applyOnboardingPrefsToState = useCallback(
    (prefs: OnboardingPreferences, switchWorkspace: boolean) => {
      setLutSettings((prev) => ({ ...prev, size: prefs.defaultLutSize }));
      setConvertWideGamutRef(prefs.autoNormalizeWideGamut);
      setConvertBatchWideGamut(prefs.autoNormalizeWideGamut);
      setSplashDisabled(prefs.skipSplash);
      if (switchWorkspace) {
        setWorkspaceView(prefs.defaultWorkspaceView);
      }
    },
    []
  );

  // Sync Ed25519 offline license status + userData onboarding preferences once on boot
  useEffect(() => {
    let cancelled = false;
    const api = window.electronAPI;
    void api?.getLicenseStatus?.().then((st) => {
      if (!cancelled && st) setLicenseStatus(st);
    });

    if (onboardingInitializedRef.current) return;
    onboardingInitializedRef.current = true;

    const isAutomated = (() => {
      try {
        if (typeof navigator !== 'undefined' && navigator.webdriver) return true;
        if (localStorage.getItem(ONBOARDING_SKIP_AUTOMATED_KEY) === '1') return true;
      } catch {
        // ignore
      }
      return false;
    })();
    const isExistingUser = detectExistingUserSignals();

    const finishInit = (resolved: OnboardingPreferences | null) => {
      if (cancelled) return;
      if (resolved) {
        setOnboardingPrefs(resolved);
        saveOnboardingPrefsLocal(resolved);
        if (resolved.completed) {
          applyOnboardingPrefsToState(resolved, true);
        }
      }
      if (shouldAutoOpenOnboarding({ prefs: resolved, isExistingUser, isAutomated })) {
        setShowOnboardingModal(true);
      }
    };

    const localPrefs = loadOnboardingPrefsLocal();
    if (api?.getOnboardingPreferences) {
      void api
        .getOnboardingPreferences()
        .then((res) => {
          const fromDisk = res?.ok && res.exists ? sanitizeOnboardingPreferences(res.preferences) : null;
          finishInit(fromDisk ?? localPrefs);
        })
        .catch(() => finishInit(localPrefs));
    } else {
      finishInit(localPrefs);
    }

    return () => {
      cancelled = true;
    };
  }, [applyOnboardingPrefsToState]);

  const handleActivateLicenseCode = useCallback(async (code: string) => {
    const api = window.electronAPI;
    if (!api?.activateLicense) {
      return {
        ok: false,
        status: licenseStatus ?? {
          mode: 'open_access' as const,
          enforcementEnabled: false,
          allFeaturesUnlocked: true,
          active: false,
          expired: false,
          keyId: 'k1',
          plan: null,
          planLabel: 'Acceso Abierto',
          license: null,
          codePreview: null,
          activatedAt: null,
        },
        error: 'La activación de licencia requiere la app de escritorio Electron.',
      };
    }
    const res = await api.activateLicense(code);
    if (res?.status) setLicenseStatus(res.status);
    return res;
  }, [licenseStatus]);

  const handleDeactivateLicenseCode = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.deactivateLicense) return;
    const res = await api.deactivateLicense();
    if (res?.status) setLicenseStatus(res.status);
  }, []);

  const handleCompleteOnboarding = useCallback(
    (prefs: OnboardingPreferences) => {
      setOnboardingPrefs(prefs);
      saveOnboardingPrefsLocal(prefs);
      void window.electronAPI?.saveOnboardingPreferences?.(prefs);
      applyOnboardingPrefsToState(prefs, true);
      setShowOnboardingModal(false);
      showToast(
        {
          message: 'Preferencias iniciales guardadas. Puedes cambiarlas cuando quieras desde Ayuda.',
          type: 'success',
        },
        3200
      );
    },
    [applyOnboardingPrefsToState, showToast]
  );

  const handleSkipOnboarding = useCallback((prefs: OnboardingPreferences) => {
    setOnboardingPrefs(prefs);
    saveOnboardingPrefsLocal(prefs);
    void window.electronAPI?.saveOnboardingPreferences?.(prefs);
    setShowOnboardingModal(false);
  }, []);

  const lutTargetStills = useMemo(() => {
    if (lutSettings.useAllGalleryRefs && galleryRefs.length > 0) return galleryRefs;
    return effectiveRefStill ? [effectiveRefStill] : [];
  }, [lutSettings.useAllGalleryRefs, galleryRefs, effectiveRefStill]);

  // Live LUT preview (either external .cube OR generated 5-stage Match LUT)
  const lutPreviewStill = useMemo(() => {
    if (!previewLutActive || !finalStill) return null;
    try {
      if (externalLut) {
        return applyExternalLutToStill(finalStill, externalLut.lut, debouncedExtStrength, 1120);
      }
      if (lutTargetStills.length === 0) return null;
      const fastLut = compileMatchLut3D(finalStill, lutTargetStills, debouncedLutSettings, 17, roi);
      return applyLut3DToStill(finalStill, fastLut, 1120);
    } catch {
      return null;
    }
  }, [previewLutActive, finalStill, externalLut, debouncedExtStrength, lutTargetStills, debouncedLutSettings, roi]);

  // Free offscreen LUT preview texture on cleanup
  useEffect(() => {
    return () => {
      if (lutPreviewStill && lutPreviewStill.source instanceof HTMLCanvasElement) {
        lutPreviewStill.source.width = 0;
        lutPreviewStill.source.height = 0;
      }
    };
  }, [lutPreviewStill]);

  const similarityReport = useMemo(() => {
    if (!effectiveRefStill || !finalStill) return null;
    try {
      return computeColorSimilarity(effectiveRefStill, finalStill, roi);
    } catch {
      return null;
    }
  }, [effectiveRefStill, finalStill, roi]);

  const postLutScore = useMemo(() => {
    if (!effectiveRefStill || !lutPreviewStill) return null;
    try {
      return computeColorSimilarity(effectiveRefStill, lutPreviewStill, roi).overall;
    } catch {
      return null;
    }
  }, [effectiveRefStill, lutPreviewStill, roi]);

  // Commercial Pillar A: Deterministic Reference Intelligence & Reference-to-Reference Comparison
  const refIntelligence = useMemo(() => {
    if (!effectiveRefStill) return null;
    try {
      return analyzeReferenceStill(effectiveRefStill, roi);
    } catch {
      return null;
    }
  }, [effectiveRefStill, roi]);

  const refComparison = useMemo(() => {
    if (!refIntelligence || galleryRefs.length < 2) return null;
    const peer = galleryRefs.find((r) => r.id !== refStill?.id);
    if (!peer) return null;
    try {
      return compareReferenceProfiles(refIntelligence, analyzeReferenceStill(peer));
    } catch {
      return null;
    }
  }, [refIntelligence, galleryRefs, refStill?.id]);

  // (Timeline Intelligence hook is initialized below once resolveStatus & timelineReadingRef exist)

  // Stage stills: either Ref | Final(+LUT) OR Clip Original | Clip + LUT!
  const displayedRefStill =
    previewLutActive && lutPreviewStill && lutCompareMode === 'orig-vs-lut'
      ? finalStill
      : effectiveRefStill;
  const displayedFinalStill = lutPreviewStill ?? finalStill;

  const exportLayout = useMemo(
    () =>
      computeOutputLayout(
        displayedRefStill,
        displayedFinalStill,
        config,
        undefined,
        postLutScore ?? similarityReport?.overall ?? null
      ),
    [displayedRefStill, displayedFinalStill, config, similarityReport, postLutScore]
  );

  // Check for live hot-updates, GitHub Releases auto-updates & OFX plugin status
  useEffect(() => {
    const applyPayload = (info: Awaited<ReturnType<NonNullable<typeof window.electronAPI>['getUpdateInfo']>>) => {
      setAppVersion(info.currentVersion);
      setHotUpdateReady(Boolean(info.hotUpdateAvailable));
      if (info.updateAvailable || info.status === 'downloading' || info.status === 'downloaded') {
        setUpdateInfo({
          latestVersion: info.latestVersion,
          installerPath: info.installerPath,
          status: info.status,
          downloadPercent: info.downloadPercent,
          source: info.source,
        });
      } else {
        setUpdateInfo(null);
      }
    };

    const checkUpdates = async () => {
      if (!window.electronAPI?.getUpdateInfo) return;
      try {
        const info = await window.electronAPI.getUpdateInfo();
        applyPayload(info);
      } catch {
        // ignore
      }
    };

    const checkOfx = async () => {
      if (!window.electronAPI?.getOfxPluginStatus) return;
      try {
        const st = await window.electronAPI.getOfxPluginStatus();
        setOfxStatus(st);
      } catch {
        // ignore
      }
    };

    checkUpdates();
    checkOfx();
    const unsub = window.electronAPI?.onUpdateStatus?.((payload) => applyPayload(payload));
    const unsubOfx = window.electronAPI?.onOfxStatusChanged?.((payload) => setOfxStatus(payload));
    const timer = window.setInterval(checkUpdates, 15000);
    return () => {
      window.clearInterval(timer);
      unsub?.();
      unsubOfx?.();
    };
  }, []);

  // Auto-load preloaded session stills on startup
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!window.electronAPI?.getPreloadedStills) return;
      try {
        const preloaded = await window.electronAPI.getPreloadedStills();
        if (cancelled) return;
        const loadedRefs = await Promise.all(
          preloaded.refs.map((f) =>
            loadStillFromBytes({ bytes: f.buffer, name: f.name, filePath: f.filePath, size: f.size })
          )
        );
        const loadedShots = await Promise.all(
          preloaded.shots.map((f) =>
            loadStillFromBytes({ bytes: f.buffer, name: f.name, filePath: f.filePath, size: f.size })
          )
        );
        if (cancelled) return;
        const combined = [...loadedRefs, ...loadedShots];
        if (combined.length > 0) {
          setGallery(combined);
          setBatchRefs(loadedRefs);
          setBatchClips(loadedShots);
          if (loadedRefs[0]) setRefStill(loadedRefs[0]);
          if (loadedShots[0]) setFinalStill(loadedShots[0]);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Visor: pull the frame currently on DaVinci Resolve's viewer (rendered with its grade) into Ref or Final
  const [pullingResolveSlot, setPullingResolveSlot] = useState<'ref' | 'final' | null>(null);
  const handlePullResolveFrame = useCallback(
    async (slot: 'ref' | 'final', following = false): Promise<boolean> => {
      const api = window.electronAPI;
      if (!api?.exportDaVinciCurrentFrame) return false;
      setPullingResolveSlot(slot);
      try {
        const cap = await api.exportDaVinciCurrentFrame();
        if (!cap.ok || !cap.bytes) {
          if (following) return false; // follow mode retries on the next poll; no toast storm
          showToast({
            message: cap.connected
              ? `Resolve no devolvió el cuadro${cap.error ? `: ${cap.error}` : '.'} Abre la página Color y vuelve a intentarlo.`
              : 'DaVinci Resolve no está abierto o no responde.',
            type: 'error',
          });
          return false;
        }
        const loaded = {
          ...(await loadStillFromBytes({
            bytes: cap.bytes,
            name: `${(cap.clipName ?? 'Resolve').replace(/\.[^.]+$/, '')} @ ${cap.timecode ?? 'cuadro'}.png`,
          })),
          format: 'RESOLVE', // lets "Seguir" tell Resolve frames from stills the user loaded
        };
        if (!following) addToGallery([loaded]); // followed frames replace Final without filling the gallery
        if (slot === 'final') setFinalStill(loaded);
        else setRefStill(loaded);
        if (!following) {
          showToast({ message: `Cuadro de Resolve cargado${cap.timecode ? ` (${cap.timecode})` : ''}.`, type: 'success' }, 2500);
        }
        return true;
      } catch (err) {
        if (!following) showToast({ message: err instanceof Error ? err.message : 'No se pudo traer el cuadro de Resolve.', type: 'error' });
        return false;
      } finally {
        setPullingResolveSlot(null);
      }
    },
    [addToGallery, showToast]
  );

  // One Resolve link for the whole app (top-bar indicator + follow toggle, remembered between sessions).
  // PowerGrade polls the bridge itself and reports its status up; elsewhere the app polls here: every 1.5 s
  // while the Visor follows Resolve, every 4 s otherwise. Followed frames replace Final once the playhead
  // has stayed put for two polls (playback must not trigger a capture storm).
  const [followResolve, setFollowResolve] = useState<boolean>(
    () => readMigratedStorageItem('intenza.followResolve', 'gs.followResolve') !== '0'
  );
  useEffect(
    () => writeMigratedStorageItem('intenza.followResolve', 'gs.followResolve', followResolve ? '1' : '0'),
    [followResolve]
  );
  const [resolveStatus, setResolveStatus] = useState<DaVinciBridgeStatus | null>(null);
  const followKeyRef = useRef('');
  const followPendingRef = useRef('');
  const followBusyRef = useRef(false);
  // while the Lote reads the timeline the playhead jumps clip to clip: "Seguir" must not capture those frames
  const timelineReadingRef = useRef(false);

  // ---- Lote ↔ Resolve: modular Timeline Intelligence hook ----
  const {
    timelineInfo,
    timelineProgress,
    excludedClipIds,
    setExcludedClipIds,
    timelineRun,
    isApplyingTimeline,
    timelineApplyMode,
    setTimelineApplyMode,
    powerGrades,
    readingPowerGrades,
    pgSuggestions,
    toggleExcludeClip: handleToggleExcludeClip,
    handleReadTimeline,
    handleReadPowerGrades,
    handleApplyPowerGrade,
    handleApplyTimelineSafe,
    handleCancelTimelineApply,
    clearTimelineRun,
    resetTimelineInfo,
    batchVerify,
    isVerifyingBatch,
    handleVerifyBatchClosedLoop,
  } = useTimelineIntelligence({
    batchRefs,
    batchSummary,
    lutSettings,
    timelineNameFallback: resolveStatus?.timelineName || config.metaProject || 'Timeline activa',
    timelineReadingRef,
    setBatchClips,
    showToast,
  });
  const finalStillRef = useRef(finalStill);
  finalStillRef.current = finalStill;
  useEffect(() => {
    if (workspaceView === 'powergrade' || !window.electronAPI?.getDaVinciBridgeStatus) return;
    const visorFollow = followResolve && workspaceView === 'viewer';
    let stopped = false;
    followKeyRef.current = '';
    followPendingRef.current = '';
    const tick = async () => {
      if (stopped || document.hidden || followBusyRef.current || timelineReadingRef.current) return;
      followBusyRef.current = true;
      try {
        const st = await window.electronAPI!.getDaVinciBridgeStatus();
        if (stopped) return;
        setResolveStatus(st);
        if (!visorFollow || !st.connected || !(st.clipUniqueId || st.clipName)) return;
        // never replace a Final the user loaded by hand; only an empty slot or a previous Resolve frame
        const fin = finalStillRef.current;
        if (fin && fin.format !== 'RESOLVE') return;
        const key = `${st.clipUniqueId ?? st.clipName}@${st.timecode ?? ''}`;
        if (key === followKeyRef.current) return;
        if (key !== followPendingRef.current) {
          followPendingRef.current = key;
          return;
        }
        // only remember the frame once it really arrived: a refused export must be retried next poll
        if (await handlePullResolveFrame('final', true)) followKeyRef.current = key;
      } catch {
        // bridge hiccup: try again on the next poll
      } finally {
        followBusyRef.current = false;
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), visorFollow ? 1500 : 4000);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, [followResolve, workspaceView, handlePullResolveFrame]);

  // DaVinci Watch Folder listener
  useEffect(() => {
    if (!window.electronAPI?.onWatchNewStill) return;
    const unsub = window.electronAPI.onWatchNewStill(async (file) => {
      try {
        const loaded = await loadStillFromBytes({
          bytes: file.buffer,
          name: file.name,
          filePath: file.filePath,
          size: file.size,
        });
        addToGallery([loaded]);
        setFinalStill(loaded);
        setBatchClips((prev) => [loaded, ...prev]);
        showToast({ message: `Watch Folder: "${loaded.name}" importado como Final.`, type: 'success' }, 3500);
      } catch {
        // ignore unreadable partial file
      }
    });
    return unsub;
  }, [addToGallery, showToast]);

  // Copy comparison to clipboard (Ctrl + C)
  const handleCopyClipboard = useCallback(async () => {
    if (!displayedRefStill && !displayedFinalStill) return;
    try {
      const result = await exportComparisonBytes({
        refStill: displayedRefStill,
        finalStill: displayedFinalStill,
        watermark,
        config: { ...config, exportFormat: 'png' },
        similarityPct: postLutScore ?? similarityReport?.overall ?? null,
      });

      if (window.electronAPI?.writeClipboardPng) {
        const res = await window.electronAPI.writeClipboardPng(result.bytes);
        if (res.ok) {
          showToast({ message: 'Comparativa copiada al portapapeles (lista para pegar).', type: 'success' }, 3000);
          return;
        }
      }
      if (navigator.clipboard && 'write' in navigator.clipboard) {
        const blob = new Blob(
          [result.bytes.buffer.slice(result.bytes.byteOffset, result.bytes.byteOffset + result.bytes.byteLength) as ArrayBuffer],
          { type: 'image/png' }
        );
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast({ message: 'Comparativa copiada al portapapeles.', type: 'success' }, 3000);
      }
    } catch {
      showToast({ message: 'No se pudo copiar al portapapeles.', type: 'error' });
    }
  }, [displayedRefStill, displayedFinalStill, watermark, config, postLutScore, similarityReport, showToast]);

  // Sync shared grade clipboard across Visor / PowerGrade / Lote
  useEffect(() => {
    const onClip = (ev: Event) => {
      const detail = (ev as CustomEvent<GradeAdjustmentPacket>).detail;
      setSharedClipboard(detail ?? readGradeClipboardPacket());
    };
    window.addEventListener(GRADE_CLIPBOARD_EVENT, onClip);
    return () => window.removeEventListener(GRADE_CLIPBOARD_EVENT, onClip);
  }, []);

  // Track Visor Undo/Redo history independently per (Ref, Final) pair
  useEffect(() => {
    const snapshot: ViewerEditableState = {
      lutSettings,
      externalLutStrength,
      previewLutActive,
      config,
    };
    if (viewerPrevKeyRef.current !== viewerMediaKey) {
      viewerPrevKeyRef.current = viewerMediaKey;
      viewerPrevStateRef.current = deepCloneState(snapshot);
      setViewerHistoryStore((prev) =>
        ensureTimeline(prev, viewerMediaKey, snapshot, 'Estado inicial (Visor)')
      );
      return;
    }
    if (viewerApplyingHistoryRef.current) {
      viewerApplyingHistoryRef.current = false;
      viewerPrevStateRef.current = deepCloneState(snapshot);
      return;
    }
    const prevSt = viewerPrevStateRef.current;
    const isLutChange = prevSt && JSON.stringify(prevSt.lutSettings) !== JSON.stringify(lutSettings);
    const label = isLutChange ? 'Ajuste de LUT / Match (Visor)' : 'Ajuste de comparativa (Visor)';
    const groupKey = isLutChange ? 'viewer.lut' : 'viewer.config';
    viewerPrevStateRef.current = deepCloneState(snapshot);
    setViewerHistoryStore((prev) =>
      pushHistoryState(prev, viewerMediaKey, snapshot, label, {
        groupKey,
        coalesceMs: 550,
        baselineState: prevSt ?? snapshot,
      })
    );
  }, [viewerMediaKey, lutSettings, externalLutStrength, previewLutActive, config]);

  const viewerCanUndo = useMemo(
    () => canUndoHistory(viewerHistoryStore, viewerMediaKey),
    [viewerHistoryStore, viewerMediaKey]
  );
  const viewerCanRedo = useMemo(
    () => canRedoHistory(viewerHistoryStore, viewerMediaKey),
    [viewerHistoryStore, viewerMediaKey]
  );
  const batchCanUndo = useMemo(
    () => canUndoHistory(batchHistoryStore, 'batch:workspace'),
    [batchHistoryStore]
  );
  const batchCanRedo = useMemo(
    () => canRedoHistory(batchHistoryStore, 'batch:workspace'),
    [batchHistoryStore]
  );

  const handleViewerUndo = useCallback(() => {
    setViewerHistoryStore((prev) => {
      const res = undoHistory(prev, viewerMediaKey);
      if (res.entry) {
        viewerApplyingHistoryRef.current = true;
        setLutSettings(deepCloneState(res.entry.state.lutSettings));
        setExternalLutStrength(res.entry.state.externalLutStrength);
        setPreviewLutActive(res.entry.state.previewLutActive);
        setConfig(deepCloneState(res.entry.state.config));
        showToast({ message: `Deshacer: ${res.entry.label}`, type: 'info' }, 2200);
      }
      return res.store;
    });
  }, [showToast, viewerMediaKey]);

  const handleViewerRedo = useCallback(() => {
    setViewerHistoryStore((prev) => {
      const res = redoHistory(prev, viewerMediaKey);
      if (res.entry) {
        viewerApplyingHistoryRef.current = true;
        setLutSettings(deepCloneState(res.entry.state.lutSettings));
        setExternalLutStrength(res.entry.state.externalLutStrength);
        setPreviewLutActive(res.entry.state.previewLutActive);
        setConfig(deepCloneState(res.entry.state.config));
        showToast({ message: `Rehacer: ${res.entry.label}`, type: 'info' }, 2200);
      }
      return res.store;
    });
  }, [showToast, viewerMediaKey]);

  const handleViewerCopyAdjustments = useCallback(() => {
    const packet: GradeAdjustmentPacket = {
      schema: 'intenza-grade-clipboard-v1',
      copiedAt: Date.now(),
      sourceLabel: finalStill?.name ?? 'Visor',
      sourceMediaType: 'viewer',
      sourceInputSpace: 'rec709',
      workingSpace: 'dwg',
      lutSettings: deepCloneState(lutSettings),
    };
    saveGradeClipboardPacket(packet);
    setSharedClipboard(packet);
    showToast({ message: 'Ajustes de color del Visor copiados (Ctrl+Shift+C).', type: 'success' }, 2800);
  }, [finalStill?.name, lutSettings, showToast]);

  const handleViewerPasteAdjustments = useCallback(() => {
    const pkt = sharedClipboard ?? readGradeClipboardPacket();
    if (!pkt) {
      showToast({ message: 'No hay ajustes copiados en el portapapeles.', type: 'info' }, 2600);
      return;
    }
    const { nextLut, adaptations } = adaptGradePacketForViewerLut(pkt, lutSettings);
    setLutSettings(nextLut);
    if (refStill && finalStill) setPreviewLutActive(true);
    const msg =
      adaptations.length > 0
        ? adaptations[0]
        : `Ajustes pegados en el Visor desde "${pkt.sourceLabel}".`;
    showToast({ message: msg, type: 'success' }, 3200);
  }, [finalStill, lutSettings, refStill, sharedClipboard, showToast]);

  const commitBatchGrades = useCallback(
    (nextMap: Record<string, GradeAdjustmentPacket>, label: string) => {
      setBatchPastedGrades(nextMap);
      setBatchHistoryStore((prev) =>
        pushHistoryState(prev, 'batch:workspace', nextMap, label, {
          baselineState: batchPastedGrades,
        })
      );
    },
    [batchPastedGrades]
  );

  const handleBatchUndo = useCallback(() => {
    setBatchHistoryStore((prev) => {
      const res = undoHistory(prev, 'batch:workspace');
      if (res.entry) {
        setBatchPastedGrades(deepCloneState(res.entry.state));
        showToast({ message: `Deshacer en Lote: ${res.entry.label}`, type: 'info' }, 2200);
      }
      return res.store;
    });
  }, [showToast]);

  const handleBatchRedo = useCallback(() => {
    setBatchHistoryStore((prev) => {
      const res = redoHistory(prev, 'batch:workspace');
      if (res.entry) {
        setBatchPastedGrades(deepCloneState(res.entry.state));
        showToast({ message: `Rehacer en Lote: ${res.entry.label}`, type: 'info' }, 2200);
      }
      return res.store;
    });
  }, [showToast]);

  const handleBatchCopyGrade = useCallback(
    (explicitClipId?: string) => {
      const cid = explicitClipId ?? selectedBatchClipId ?? batchClips[0]?.id ?? null;
      const existing = cid ? batchPastedGrades[cid] : null;
      if (existing) {
        saveGradeClipboardPacket(existing);
        setSharedClipboard(existing);
        showToast({ message: `Ajustes del clip copiados (${existing.sourceLabel}).`, type: 'success' }, 2600);
        return;
      }
      const clipName = batchClips.find((c) => c.id === cid)?.name ?? 'Lote';
      const pkt: GradeAdjustmentPacket = {
        schema: 'intenza-grade-clipboard-v1',
        copiedAt: Date.now(),
        sourceLabel: clipName,
        sourceMediaType: 'batch',
        sourceInputSpace: 'rec709',
        workingSpace: 'dwg',
        lutSettings: deepCloneState(lutSettings),
      };
      saveGradeClipboardPacket(pkt);
      setSharedClipboard(pkt);
      showToast({ message: `Ajustes copiados desde "${clipName}".`, type: 'success' }, 2600);
    },
    [batchClips, batchPastedGrades, lutSettings, selectedBatchClipId, showToast]
  );

  const handleBatchPasteToTargets = useCallback(
    (clipIds: string[], selection?: Partial<GradeAttributeSelection>) => {
      const pkt = sharedClipboard ?? readGradeClipboardPacket();
      if (!pkt) {
        showToast({ message: 'No hay ajustes copiados en el portapapeles.', type: 'info' }, 2600);
        return;
      }
      if (clipIds.length === 0) {
        showToast({ message: 'Carga o selecciona al menos un clip en el Lote.', type: 'info' }, 2600);
        return;
      }
      const filteredPacket: GradeAdjustmentPacket = deepCloneState(pkt);
      if (selection && filteredPacket.grade && !selection.colorSpace) {
        filteredPacket.sourceInputSpace = 'rec709';
      }
      const next = { ...batchPastedGrades };
      for (const id of clipIds) {
        next[id] = filteredPacket;
      }
      if (pkt.lutSettings && (!selection || selection.matchAndLut !== false)) {
        setLutSettings(deepCloneState(pkt.lutSettings));
      }
      const label =
        clipIds.length === 1
          ? `Pegar ajustes en clip (${pkt.sourceLabel})`
          : `Pegar ajustes en ${clipIds.length} clips (${pkt.sourceLabel})`;
      commitBatchGrades(next, label);
      showToast({ message: `${label}.`, type: 'success' }, 3000);
    },
    [batchPastedGrades, commitBatchGrades, sharedClipboard, showToast]
  );

  // Context-aware global keyboard shortcuts (Visor · PowerGrade · Lote)
  // Modular global & workspace-aware keyboard shortcuts
  useAppShortcuts({
    workspaceView,
    studioEditBridgeRef,
    photoEditBridgeRef,
    batchClips,
    selectedBatchClipId,
    sharedClipboard,
    handleBatchUndo,
    handleBatchRedo,
    handleViewerUndo,
    handleViewerRedo,
    handleBatchCopyGrade,
    handleViewerCopyAdjustments,
    handleCopyClipboard,
    handleBatchPasteToTargets,
    handleViewerPasteAdjustments,
    setShowBatchSelectivePaste,
    setZenMode,
    setQuickPeek,
    setShowScopes,
    setQcViewMode,
    setProbeEnabled,
    setZoom,
    setConfig,
    updateConfig,
    showToast,
  });

  // DaVinci LUT folder picker & smart saver
  const handlePickDaVinciLutDir = useCallback(async () => {
    if (!window.electronAPI?.pickFolder) return;
    const picked = await window.electronAPI.pickFolder(
      'Seleccionar carpeta de LUTs de DaVinci Resolve',
      davinciLutDir || undefined
    );
    if (picked) {
      setDavinciLutDir(picked);
      try {
        writeMigratedStorageItem('intenza_davinci_lut_dir_v1', DAVINCI_LUT_DIR_KEY, picked);
      } catch {
        // ignore
      }
      showToast({ message: 'Carpeta LUTs de DaVinci actualizada.', type: 'success' }, 2800);
    }
  }, [davinciLutDir, showToast]);

  const executeSaveCubeLut = useCallback(
    async (rawName: string, cubeContent: string, directToDaVinci: boolean, successLabel: string) => {
      const cleanTitle =
        rawName
          .trim()
          .replace(/\.cube$/i, '')
          .replace(/[<>:"/\\|?*]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'INTENZA_LUT';
      const syncedContent = cubeContent.replace(/^TITLE\s+".*"$/m, `TITLE "${cleanTitle}"`);

      if (window.electronAPI) {
        if (directToDaVinci && davinciLutDir && window.electronAPI.saveLutDirect) {
          const direct = await window.electronAPI.saveLutDirect({
            folderPath: davinciLutDir,
            fileName: cleanTitle,
            content: syncedContent,
            createSubfolder: false,
          });
          if (direct.ok && direct.filePath) {
            showToast(
              {
                message: `"${direct.filePath.split(/[\\/]/).pop()}" guardada en IGUALAR (pulsa Update Lists en DaVinci)`,
                type: 'success',
                filePath: direct.filePath,
              },
              7000
            );
            return;
          }
        }
        const saved = await window.electronAPI.saveLutDialog({
          defaultName: cleanTitle,
          content: syncedContent,
          preferredDir: davinciLutDir || undefined,
        });
        if (saved.error) showToast({ message: saved.error, type: 'error' });
        else if (!saved.canceled && saved.filePath) {
          showToast({ message: `${successLabel} guardada (.cube)`, type: 'success', filePath: saved.filePath }, 6000);
        }
      } else {
        const blob = new Blob([syncedContent], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${cleanTitle}.cube`;
        a.click();
        URL.revokeObjectURL(url);
      }
    },
    [davinciLutDir, showToast]
  );

  const saveCubeLutSmart = useCallback(
    async (cleanTitle: string, cubeContent: string, directToDaVinci: boolean, successLabel: string) => {
      if (directToDaVinci && davinciLutDir && window.electronAPI?.saveLutDirect) {
        setPendingLutSave({ fileName: cleanTitle, content: cubeContent, label: successLabel });
        return;
      }
      await executeSaveCubeLut(cleanTitle, cubeContent, false, successLabel);
    },
    [davinciLutDir, executeSaveCubeLut]
  );

  // External .cube LUT loader
  const handleLoadExternalLut = useCallback(async () => {
    try {
      if (window.electronAPI?.openCubeLutDialog) {
        const picked = await window.electronAPI.openCubeLutDialog(davinciLutDir || undefined);
        if (!picked) return;
        const parsed = parseCubeLutText(picked.content, picked.name);
        setExternalLut({ name: picked.name, lut: parsed.lut });
        setExternalLutStrength(1.0);
        setPreviewLutActive(true);
        showToast({ message: `LUT externa "${picked.name}" cargada (${parsed.lut.size}³).`, type: 'success' }, 3500);
      } else {
        cubeInputRef.current?.click();
      }
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Error leyendo archivo .cube.', type: 'error' });
    }
  }, [davinciLutDir, showToast]);

  // Watch Folder toggle
  const handleToggleWatchFolder = useCallback(async () => {
    if (!window.electronAPI?.startWatchFolder || !window.electronAPI?.pickFolder) {
      showToast({ message: 'Watch Folder requiere la app de escritorio Electron.', type: 'info' });
      return;
    }
    if (watchFolderPath) {
      await window.electronAPI.stopWatchFolder();
      setWatchFolderPath(null);
      showToast({ message: 'Watch Folder detenido.', type: 'info' }, 2500);
      return;
    }
    const picked = await window.electronAPI.pickFolder('Elegir carpeta de exportación de stills de DaVinci Resolve');
    if (!picked) return;
    const res = await window.electronAPI.startWatchFolder(picked);
    if (res.ok) {
      setWatchFolderPath(picked);
      showToast({ message: `Vigilando carpeta: cada still nuevo de DaVinci se cargará solo.`, type: 'success' }, 5000);
    } else {
      showToast({ message: res.error || 'No se pudo vigilar la carpeta.', type: 'error' });
    }
  }, [watchFolderPath, showToast]);

  // Shared helper to hydrate an `.intenza` or legacy `.gradesplit` session payload
  const hydrateSessionData = useCallback(
    async (data: IntenzaSessionData, sourceLabel: string) => {
      if (data.config) setConfig({ ...DEFAULT_CONFIG, ...data.config });
      if (data.davinciLutDir) setDavinciLutDir(data.davinciLutDir);
      if (data.lutSettings) setLutSettings((prev) => ({ ...prev, ...data.lutSettings }));
      if (typeof data.convertWideGamutRef === 'boolean') {
        setConvertWideGamutRef(data.convertWideGamutRef);
      }
      if (data.workspaceView) setWorkspaceView(data.workspaceView);
      if (data.watermarkDataUrl && data.watermarkName) {
        const wm = await loadWatermarkFromDataUrl(data.watermarkDataUrl, data.watermarkName);
        setWatermark(wm);
      }
      if (data.photoDevelopByKey && typeof data.photoDevelopByKey === 'object') {
        const restored: Record<string, PhotoDevelopState> = {};
        for (const [k, v] of Object.entries(data.photoDevelopByKey)) {
          if (v && typeof v === 'object') {
            restored[k] = normalizePhotoDevelop(v as Partial<PhotoDevelopState>);
          }
        }
        setPhotoEditsMap(restored);
      } else {
        setPhotoEditsMap({});
      }

      const loadByPath = async (fp?: string): Promise<LoadedStill | null> => {
        if (!fp || !window.electronAPI?.readFileByPath) return null;
        const f = await window.electronAPI.readFileByPath(fp);
        if (!f) return null;
        return loadStillFromBytes({ bytes: f.buffer, name: f.name, filePath: f.filePath, size: f.size });
      };

      const [r, fn] = await Promise.all([loadByPath(data.refPath), loadByPath(data.finalPath)]);
      const loadedBRefs = (await Promise.all((data.batchRefPaths || []).map(loadByPath))).filter(
        (x): x is LoadedStill => Boolean(x)
      );
      const loadedBClips = (await Promise.all((data.batchClipPaths || []).map(loadByPath))).filter(
        (x): x is LoadedStill => Boolean(x)
      );

      if (r) setRefStill(r);
      if (fn) setFinalStill(fn);
      if (loadedBRefs.length) setBatchRefs(loadedBRefs);
      if (loadedBClips.length) {
        setBatchClips(loadedBClips);
        if (data.excludedClipPaths && data.excludedClipPaths.length > 0) {
          const exSet = new Set(data.excludedClipPaths.map((p) => p.toLowerCase()));
          const restoredEx: Record<string, boolean> = {};
          for (const clip of loadedBClips) {
            if (clip.filePath && exSet.has(clip.filePath.toLowerCase())) {
              restoredEx[clip.id] = true;
            }
          }
          setExcludedClipIds(restoredEx);
        }
      }
      const all = [r, fn, ...loadedBRefs, ...loadedBClips].filter((x): x is LoadedStill => Boolean(x));
      if (all.length) setGallery(all);
      showToast({ message: `Sesión "${sourceLabel}" cargada.`, type: 'success' }, 3500);
    },
    [setExcludedClipIds, showToast]
  );

  // Build current INTENZA session snapshot (for both manual Save and periodic Autosave)
  const buildCurrentSessionSnapshot = useCallback(
    (autosaveReason: 'periodic' | 'manual' = 'manual'): IntenzaSessionData => {
      const excludedClipPaths = batchClips
        .filter((c) => Boolean(excludedClipIds[c.id]) && Boolean(c.filePath))
        .map((c) => c.filePath as string);
      return buildIntenzaSessionData({
        config,
        davinciLutDir,
        refPath: refStill?.filePath,
        finalPath: finalStill?.filePath,
        batchRefPaths: batchRefs.map((s) => s.filePath).filter((p): p is string => Boolean(p)),
        batchClipPaths: batchClips.map((s) => s.filePath).filter((p): p is string => Boolean(p)),
        excludedClipPaths,
        lutSettings,
        workspaceView,
        convertWideGamutRef,
        watermarkDataUrl: watermark?.dataUrl,
        watermarkName: watermark?.name,
        photoDevelopByKey: Object.keys(photoEditsMap).length > 0 ? photoEditsMap : undefined,
        autosaveReason,
      });
    },
    [
      config,
      davinciLutDir,
      refStill,
      finalStill,
      batchRefs,
      batchClips,
      excludedClipIds,
      lutSettings,
      workspaceView,
      convertWideGamutRef,
      watermark,
      photoEditsMap,
    ]
  );

  // Check for recoverable autosave on startup
  useEffect(() => {
    let active = true;
    const checkAutosave = async () => {
      try {
        const res = await window.electronAPI?.readSessionAutosave?.();
        if (!active || !res?.ok || !res.json) return;
        const parsed = parseIntenzaSession(res.json);
        if (hasRecoverableSessionContent(parsed)) {
          setAutosaveRecovery({ data: parsed, savedAt: res.savedAt ?? parsed.savedAt ?? null });
        }
      } catch {
        // Ignore corrupted or unavailable autosave
      }
    };
    void checkAutosave();
    return () => {
      active = false;
    };
  }, []);

  // Periodic autosave every 30s when workspace contains active session content
  useEffect(() => {
    const timer = window.setInterval(() => {
      const snap = buildCurrentSessionSnapshot('periodic');
      if (!hasRecoverableSessionContent(snap)) return;
      const json = serializeIntenzaSession(snap);
      void window.electronAPI?.writeSessionAutosave?.(json);
    }, 30000);
    return () => window.clearInterval(timer);
  }, [buildCurrentSessionSnapshot]);

  // Save & Open `.intenza` (with `.gradesplit` backward compatibility) project files
  const handleSaveProject = useCallback(async () => {
    if (!window.electronAPI?.saveProjectDialog) return;
    const data = buildCurrentSessionSnapshot('manual');
    const json = serializeIntenzaSession(data);
    const defaultName =
      (config.metaProject.trim() || 'MiProyecto_INTENZA').replace(/[^a-zA-Z0-9_\-]+/g, '_');
    const saved = await window.electronAPI.saveProjectDialog({
      defaultName,
      json,
    });
    if (saved.error) showToast({ message: saved.error, type: 'error' });
    else if (!saved.canceled && saved.filePath) {
      void window.electronAPI?.clearSessionAutosave?.();
      setAutosaveRecovery(null);
      showToast({ message: 'Proyecto .intenza guardado.', type: 'success', filePath: saved.filePath }, 5000);
    }
  }, [buildCurrentSessionSnapshot, config.metaProject, showToast]);

  const handleOpenProject = useCallback(async () => {
    if (!window.electronAPI?.openProjectDialog || !window.electronAPI?.readFileByPath) return;
    const picked = await window.electronAPI.openProjectDialog();
    if (!picked) return;
    try {
      const data = parseIntenzaSession(picked.json);
      await hydrateSessionData(data, picked.name);
      setAutosaveRecovery(null);
    } catch {
      showToast({ message: 'No se pudo leer el archivo .intenza / .gradesplit.', type: 'error' });
    }
  }, [hydrateSessionData, showToast]);

  // Still & Video file loading
  const handleLoadFilesForSlot = useCallback(
    async (slot: 'ref' | 'final', files: File[]) => {
      try {
        const videoFile = files.find(
          (f) => /\.(mp4|mov|mxf|mkv|webm|m4v|avi|mts)$/i.test(f.name) || f.type.startsWith('video/')
        );
        if (videoFile) {
          setWorkspaceView('powergrade');
          setPendingVideoDrop((prev) => ({ file: videoFile, nonce: (prev?.nonce ?? 0) + 1 }));
          showToast({ message: `Abriendo video "${videoFile.name}" en PowerGrade Studio…`, type: 'info' }, 2600);
          return;
        }
        if (files.length >= 2) {
          const { loaded, failed } = await loadStillsInChunks(files.slice(0, 30), 4);
          if (slot === 'ref' && loaded.length > 0) {
            setRefStill(loaded[0]);
            setBatchRefs((prev) => {
              const next = [...loaded, ...prev];
              const seen = new Set<string>();
              return next.filter((item) => {
                const k = `${item.name}:${item.width}x${item.height}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
              });
            });
          } else if (loaded.length >= 2) {
            setRefStill(loaded[0]);
            setFinalStill(loaded[1]);
          } else if (loaded.length === 1) {
            setFinalStill(loaded[0]);
          }
          if (loaded.length > 0) addToGallery(loaded);
          showToast(
            {
              message:
                failed.length > 0
                  ? `${loaded.length} cargados (${failed.length} omitidos).`
                  : `${loaded.length} stills cargados.`,
              type: 'success',
            },
            3000
          );
        } else if (files.length === 1) {
          const loaded = await loadStillFromFile(files[0]);
          if (slot === 'ref') {
            setRefStill(loaded);
            setBatchRefs((prev) => [loaded, ...prev.filter((i) => i.name !== loaded.name)]);
          } else {
            setFinalStill(loaded);
          }
          addToGallery([loaded]);
        }
      } catch (err) {
        showToast({ message: err instanceof Error ? err.message : 'Error cargando archivo.', type: 'error' });
      }
    },
    [showToast, addToGallery]
  );

  const handleDropOnStage = useCallback(
    async (files: File[]) => {
      if (files.length >= 2) await handleLoadFilesForSlot('ref', files);
      else if (files.length === 1) await handleLoadFilesForSlot(!refStill ? 'ref' : 'final', files);
    },
    [handleLoadFilesForSlot, refStill]
  );

  const handleBrowseSlot = useCallback(
    async (slot: 'ref' | 'final') => {
      if (window.electronAPI) {
        try {
          const picked = await window.electronAPI.openStillDialog(
            slot === 'ref' ? 'Seleccionar still de Referencia' : 'Seleccionar still Final'
          );
          if (!picked || picked.length === 0) return;
          const loaded = await Promise.all(
            picked.map((f) =>
              loadStillFromBytes({ bytes: f.buffer, name: f.name, filePath: f.filePath, size: f.size })
            )
          );
          if (slot === 'ref') {
            setRefStill(loaded[0]);
            setBatchRefs((prev) => {
              const next = [...loaded, ...prev];
              const seen = new Set<string>();
              return next.filter((item) => {
                const k = `${item.name}:${item.width}x${item.height}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
              });
            });
          } else if (loaded.length >= 2) {
            setRefStill(loaded[0]);
            setFinalStill(loaded[1]);
          } else if (loaded.length === 1) {
            setFinalStill(loaded[0]);
          }
          addToGallery(loaded);
        } catch (err) {
          showToast({ message: err instanceof Error ? err.message : 'Error al abrir still.', type: 'error' });
        }
      } else {
        if (slot === 'ref') refInputRef.current?.click();
        else finalInputRef.current?.click();
      }
    },
    [showToast, addToGallery]
  );

  const handleLoadRefFolder = useCallback(async () => {
    if (!window.electronAPI?.openRefFolderDialog) {
      showToast({ message: 'Cargar carpeta completa requiere la app de escritorio Electron.', type: 'info' });
      return;
    }
    try {
      const picked = await window.electronAPI.openRefFolderDialog('Seleccionar carpeta de referencias de color');
      if (!picked || picked.files.length === 0) return;
      const loaded = await Promise.all(
        picked.files.map((f) =>
          loadStillFromBytes({ bytes: f.buffer, name: f.name, filePath: f.filePath, size: f.size })
        )
      );
      if (loaded.length === 0) return;
      setBatchRefs((prev) => {
        const next = [...loaded, ...prev];
        const seen = new Set<string>();
        return next.filter((item) => {
          const k = `${item.name}:${item.width}x${item.height}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
      });
      addToGallery(loaded);
      setRefStill(loaded[0]);
      showToast(
        { message: `${loaded.length} referencia(s) cargadas desde "${picked.folderPath.split(/[\\/]/).pop()}"`, type: 'success' },
        4000
      );
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Error cargando carpeta de referencias.', type: 'error' });
    }
  }, [addToGallery, showToast]);

  const handleBrowseWatermark = useCallback(async () => {
    if (window.electronAPI) {
      try {
        const picked = await window.electronAPI.openLogoDialog();
        if (!picked) return;
        const wm = await loadWatermarkFromBytes(picked.buffer, picked.name);
        setWatermark(wm);
        updateConfig({ showWatermark: true });
      } catch (err) {
        showToast({ message: err instanceof Error ? err.message : 'Error cargando logo.', type: 'error' });
      }
    } else {
      logoInputRef.current?.click();
    }
  }, [showToast, updateConfig]);

  const handleLoadDemo = useCallback(() => {
    const demo = createDemoStillPair();
    setRefStill(demo.ref);
    setFinalStill(demo.final);
    addToGallery([demo.ref, demo.final]);
    setConfig((prev) => ({
      ...prev,
      refLabel: 'LOG C4',
      finalLabel: 'GRADED',
      metaProject: prev.metaProject || 'Demo Cinematográfico',
      metaScene: prev.metaScene || 'SC04_A012',
    }));
  }, [addToGallery]);

  // Batch handlers
  const handleAddBatchClientRefs = useCallback(
    async (files: File[]) => {
      const { loaded } = await loadStillsInChunks(files, 4);
      if (loaded.length) {
        setBatchRefs((prev) => [...prev, ...loaded]);
        addToGallery(loaded);
        if (!refStill) setRefStill(loaded[0]);
        showToast({ message: `${loaded.length} referencia(s) agregadas.`, type: 'success' }, 2800);
      }
    },
    [addToGallery, refStill, showToast]
  );

  const handleAddBatchClips = useCallback(
    async (files: File[]) => {
      const { loaded } = await loadStillsInChunks(files, 4);
      if (loaded.length) {
        setBatchClips((prev) => [...prev, ...loaded]);
        addToGallery(loaded);
        if (!finalStill) setFinalStill(loaded[0]);
        showToast({ message: `${loaded.length} clip(s) emparejados automáticamente.`, type: 'success' }, 2800);
      }
    },
    [addToGallery, finalStill, showToast]
  );

  const handleInspectBatchPair = useCallback((match: BatchClipMatch, enableLutPreview: boolean) => {
    setRefStill(match.bestRef);
    setFinalStill(match.clip);
    setExternalLut(null);
    setPreviewLutActive(enableLutPreview);
    setLutCompareMode('ref-vs-lut');
    setInspectorTab('match');
    setWorkspaceView('viewer');
  }, []);


  // (Timeline Intelligence hook initialized above with resolveStatus & timelineReadingRef)

  const handleExportClipLut = useCallback(
    async (match: BatchClipMatch) => {
      const cleanTitle =
        `${match.clip.name.replace(/\.[^.]+$/, '')}_Match_${lutSettings.cubeSize}cube`
          .replace(/[^a-zA-Z0-9_\-]+/g, '_')
          .replace(/^_+|_+$/g, '');
      const cubeContent = generateMatchCubeLut(match.clip, [match.bestRef], cleanTitle, lutSettings);
      await saveCubeLutSmart(cleanTitle, cubeContent, Boolean(davinciLutDir), `LUT ${match.clip.name}`);
    },
    [lutSettings, davinciLutDir, saveCubeLutSmart]
  );

  const handleExportAllLutsToDaVinci = useCallback(
    async (onlyPriority: boolean) => {
      const included = batchSummary.items.filter((i) => !excludedClipIds[i.clip.id]);
      const targets = onlyPriority
        ? included.filter((i) => i.bestReport.overall < 75)
        : included;
      if (targets.length === 0) {
        showToast({ message: 'No hay clips activos (no excluidos) para exportar en este criterio.', type: 'info' });
        return;
      }
      if (!window.electronAPI?.batchWriteFiles) return;
      setIsBatchExporting(true);
      try {
        const files: Array<{ fileName: string; text: string }> = [];
        for (const item of targets) {
          const name =
            `${item.clip.name.replace(/\.[^.]+$/, '')}_Match_${lutSettings.cubeSize}cube`
              .replace(/[^a-zA-Z0-9_\-]+/g, '_');
          const content = await generateMatchCubeLutAsync(item.clip, [item.bestRef], name, lutSettings);
          files.push({ fileName: `${name}.cube`, text: content });
        }
        const res = await window.electronAPI.batchWriteFiles({
          folderPath: davinciLutDir || undefined,
          dialogTitle: 'Elegir carpeta LUTs de DaVinci Resolve',
          files,
        });
        if (res.error) showToast({ message: res.error, type: 'error' });
        else if (!res.canceled) {
          showToast(
            {
              message: `${res.savedCount} LUTs .cube guardadas en DaVinci (pulsa Update Lists)`,
              type: 'success',
              filePath: res.firstPath,
            },
            7000
          );
        }
      } finally {
        setIsBatchExporting(false);
      }
    },
    [batchSummary.items, excludedClipIds, lutSettings, davinciLutDir, showToast]
  );

  const handleExportTimelineHtmlReport = useCallback(async () => {
    if (batchSummary.items.length === 0) return;
    const tlList = Object.values(timelineInfo);
    const tlAudit = tlList.length > 0 ? auditTimelineNodeConsistency(tlList) : null;
    const runMap = new Map((timelineRun?.entries ?? []).map((e) => [e.clipId, e]));
    const excludedCount = batchSummary.items.filter((i) => Boolean(excludedClipIds[i.clip.id])).length;

    const html = buildTimelineClientReportHtml({
      softwareVersion: appVersion,
      projectName: config.metaProject.trim() || resolveStatus?.projectName || 'Proyecto INTENZA Color',
      timelineName: resolveStatus?.timelineName || 'Timeline Activa',
      avgMatchPct: batchSummary.avgBestMatch,
      readyCount: batchSummary.readyCount,
      refineCount: batchSummary.refineCount,
      priorityCount: batchSummary.priorityCount,
      excludedCount,
      consistencyScore: tlAudit ? tlAudit.consistencyScore : null,
      rows: batchSummary.items.map((it) => {
        const entry = runMap.get(it.clip.id);
        const tl = timelineInfo[it.clip.id];
        return {
          clipName: it.clip.name,
          refName: it.bestRef.name,
          clipThumbUrl: it.clip.thumbUrl,
          refThumbUrl: it.bestRef.thumbUrl,
          overallScore: it.bestReport.overall,
          tonalScore: it.bestReport.scientificMetrics?.tonalSimilarity.score ?? it.bestReport.toneCurveScore,
          // with a verification the "Antes" is the frozen one, so the column reads Antes → Después from the same reference
          meanDeltaE2000:
            batchVerify?.rows.find((r) => r.clipId === it.clip.id)?.beforeDeltaE2000 ??
            it.bestReport.scientificMetrics?.chromaticDifference.meanDeltaE2000 ??
            it.bestReport.meanDeltaE,
          verdict: it.bestReport.verdict,
          excluded: Boolean(excludedClipIds[it.clip.id]),
          createdVersion: entry?.createdVersion ?? null,
          previousVersion: entry?.previousVersion ?? tl?.version ?? null,
          nodeCount: tl?.numNodes ?? null,
          afterDeltaE2000: batchVerify?.rows.find((r) => r.clipId === it.clip.id)?.afterDeltaE2000 ?? null,
        };
      }),
    });

    const bytes = new TextEncoder().encode(html);
    const baseName = `${(config.metaProject.trim() || 'INTENZA').replace(/[^a-zA-Z0-9_\-]+/g, '_')}_TimelineReport`;
    if (window.electronAPI?.saveBinaryDialog) {
      const res = await window.electronAPI.saveBinaryDialog({
        title: 'Exportar Reporte Ejecutivo de Timeline (.html / PDF)',
        defaultName: baseName,
        ext: 'html',
        filterName: 'Reporte HTML / PDF (*.html)',
        bytes,
      });
      if (!res.canceled && res.filePath) {
        showToast({ message: 'Reporte Ejecutivo de Timeline (.html) exportado.', type: 'success', filePath: res.filePath }, 6000);
      }
    }
  }, [batchSummary, timelineInfo, timelineRun, batchVerify, excludedClipIds, appVersion, config.metaProject, resolveStatus, showToast]);

  const handleExportSupportDiagnostics = useCallback(async () => {
    const bundle = buildSupportDiagnosticsBundle({
      softwareVersion: appVersion,
      activeView: workspaceView,
      hasReference: Boolean(refStill),
      hasFinalClip: Boolean(finalStill),
      batchRefCount: batchRefs.length,
      batchClipCount: batchClips.length,
      excludedClipCount: Object.keys(excludedClipIds).length,
      resolveStatus,
      premiereInstalled: Boolean(premiereStatus?.premiereInstalled),
      premiereCepConnected: Boolean(premiereStatus?.cepConnected),
      timelineRun,
    });
    const bytes = new TextEncoder().encode(JSON.stringify(bundle, null, 2));
    if (window.electronAPI?.saveBinaryDialog) {
      const res = await window.electronAPI.saveBinaryDialog({
        title: 'Exportar Diagnóstico de Soporte INTENZA (.json)',
        defaultName: `INTENZA_Diagnostics_v${appVersion}`,
        ext: 'json',
        filterName: 'JSON (*.json)',
        bytes,
      });
      if (!res.canceled && res.filePath) {
        showToast({ message: 'Diagnóstico sanitizado exportado (sin rutas privadas).', type: 'success', filePath: res.filePath }, 5000);
      }
    }
  }, [appVersion, workspaceView, refStill, finalStill, batchRefs.length, batchClips.length, excludedClipIds, resolveStatus, premiereStatus, timelineRun, showToast]);

  const handleExportReferenceJson = useCallback(async () => {
    if (!refIntelligence) return;
    const json = JSON.stringify(refIntelligence, null, 2);
    const bytes = new TextEncoder().encode(json);
    const baseName = (refIntelligence.name || 'Referencia').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-]+/g, '_');
    if (window.electronAPI?.saveBinaryDialog) {
      const res = await window.electronAPI.saveBinaryDialog({
        title: 'Guardar análisis Reference Intelligence (.json)',
        defaultName: `${baseName}_ReferenceIntelligence`,
        ext: 'json',
        filterName: 'JSON (*.json)',
        bytes,
      });
      if (!res.canceled && res.filePath) {
        showToast({ message: 'Análisis Reference Intelligence (.json) guardado.', type: 'success', filePath: res.filePath }, 5000);
      }
    }
  }, [refIntelligence, showToast]);

  const handleVerifyInResolve = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.exportDaVinciCurrentFrame) {
      showToast({ message: 'La verificación Closed-Loop requiere DaVinci Resolve Studio en escritorio.', type: 'info' });
      return;
    }
    if (!effectiveRefStill || !similarityReport) {
      showToast({ message: 'Carga primero una Referencia y un Clip base para medir Antes vs. Después.', type: 'info' });
      return;
    }
    setIsVerifyingResolve(true);
    try {
      const cap = await api.exportDaVinciCurrentFrame();
      if (!cap.ok || !cap.bytes) {
        showToast({
          message: cap.error || 'No se pudo capturar el fotograma actual desde DaVinci Resolve (abre la página Color).',
          type: 'error',
        });
        return;
      }
      const afterStill = await loadStillFromBytes({
        bytes: cap.bytes,
        name: `${cap.clipName || finalStill?.name || 'Resolve_Frame'}_Verified.png`,
      });
      const verified = buildClosedLoopVerifyReport({
        refStill: effectiveRefStill,
        beforeReport: similarityReport,
        afterResolveStill: afterStill,
        roi,
        resolveVersion: cap.currentVersion ?? resolveStatus?.currentVersion ?? null,
        clipName: cap.clipName ?? resolveStatus?.clipName ?? finalStill?.name ?? null,
        timecode: cap.timecode ?? resolveStatus?.timecode ?? null,
      });
      setClosedLoopReport(verified);
      showToast(
        {
          message: `Resolve verificado: ΔE₂₀₀₀ ${verified.beforeDeltaE2000.toFixed(2)} → ${verified.afterDeltaE2000.toFixed(2)} (${verified.afterVisualScore}% visual)`,
          type: verified.improved ? 'success' : 'info',
        },
        6000
      );
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'Error al verificar fotograma en DaVinci Resolve.',
        type: 'error',
      });
    } finally {
      setIsVerifyingResolve(false);
    }
  }, [effectiveRefStill, finalStill?.name, similarityReport, roi, resolveStatus, showToast]);

  const handleExportClientReport = useCallback(async () => {
    if (!effectiveRefStill || !finalStill || !similarityReport) return;
    const encodePreview = (still: LoadedStill): string | null => {
      try {
        const maxW = 960;
        const sc = Math.min(1, maxW / Math.max(1, still.width));
        const c = document.createElement('canvas');
        c.width = Math.max(16, Math.round(still.width * sc));
        c.height = Math.max(16, Math.round(still.height * sc));
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(still.source, 0, 0, c.width, c.height);
        const url = c.toDataURL('image/jpeg', 0.86);
        c.width = 0;
        c.height = 0;
        return url;
      } catch {
        return null;
      }
    };

    const targetFinal = previewLutActive && lutPreviewStill ? lutPreviewStill : finalStill;
    const activeReport =
      previewLutActive && lutPreviewStill
        ? computeColorSimilarity(effectiveRefStill, lutPreviewStill, roi)
        : similarityReport;

    const html = buildCommercialClientReportHtml({
      softwareVersion: appVersion,
      projectName: config.metaProject.trim() || resolveStatus?.projectName || 'Proyecto INTENZA Color',
      timelineName: resolveStatus?.timelineName || '—',
      resolveVersion: resolveStatus?.currentVersion || '—',
      clipName: resolveStatus?.clipName || finalStill.name,
      refName: effectiveRefStill.name,
      finalName: previewLutActive ? `${finalStill.name} (+LUT)` : finalStill.name,
      refImageDataUrl: encodePreview(effectiveRefStill),
      finalImageDataUrl: encodePreview(targetFinal),
      report: activeReport,
      refIntelligence,
      closedLoopVerify: closedLoopReport,
      parameters: {
        'Modo LUT / Look': externalLut?.name || `Match Automático (${lutSettings.cubeSize}³)`,
        'Intensidad LUT': `${Math.round((externalLut ? externalLutStrength : lutSettings.strength) * 100)}%`,
        'Curva / Luma': `${Math.round(lutSettings.lumaWeight * 100)}%`,
        'Split-Toning': `${Math.round(lutSettings.splitToneWeight * 100)}%`,
        'Protección de Piel': `${Math.round(lutSettings.skinProtection * 100)}%`,
        'Gestión Gamut Ref': effectiveRefStill.iccGamutConvertedFrom
          ? `${effectiveRefStill.iccGamutConvertedFrom} → sRGB/Rec.709 D65`
          : effectiveRefStill.iccProfileLabel || 'sRGB / Rec.709 D65',
        'Cámara / Notas': config.metaCamera.trim() || '—',
      },
      notes: config.metaNotes.trim(),
    });

    const bytes = new TextEncoder().encode(html);
    const baseName = `${(config.metaProject.trim() || 'INTENZA').replace(/[^a-zA-Z0-9_\-]+/g, '_')}_ClientReport`;
    if (window.electronAPI?.saveBinaryDialog) {
      const res = await window.electronAPI.saveBinaryDialog({
        title: 'Exportar Reporte Comercial de Cliente (.html imprimible a PDF)',
        defaultName: baseName,
        ext: 'html',
        filterName: 'Reporte HTML / PDF (*.html)',
        bytes,
      });
      if (!res.canceled && res.filePath) {
        showToast(
          { message: 'Reporte Cliente (.html) exportado. Ábrelo en tu navegador e imprime a PDF.', type: 'success', filePath: res.filePath },
          7000
        );
      }
    }
  }, [
    effectiveRefStill,
    finalStill,
    lutPreviewStill,
    previewLutActive,
    similarityReport,
    roi,
    appVersion,
    config,
    resolveStatus,
    refIntelligence,
    closedLoopReport,
    externalLut,
    externalLutStrength,
    lutSettings,
    showToast,
  ]);

  const handleExportMasterProjectLut = useCallback(async () => {
    if (batchClips.length === 0 || batchRefs.length === 0) return;
    const cleanTitle =
      [config.metaProject.trim(), 'MasterLook', `${lutSettings.cubeSize}cube`]
        .filter(Boolean)
        .join('_')
        .replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'INTENZA_Master_LUT';
    const cubeContent = generateProjectMasterCubeLut(batchClips, batchRefs, lutSettings, cleanTitle);
    await saveCubeLutSmart(cleanTitle, cubeContent, Boolean(davinciLutDir), 'LUT Maestra');
  }, [batchClips, batchRefs, lutSettings, config.metaProject, davinciLutDir, saveCubeLutSmart]);

  const handleExportContactSheet = useCallback(async () => {
    if (batchSummary.items.length === 0) return;
    setIsBatchExporting(true);
    try {
      const bytes = await renderProjectContactSheetBytes({
        projectTitle: config.metaProject,
        clientRefs: batchRefs,
        summary: batchSummary,
      });
      const defaultName = `${(config.metaProject.trim() || 'INTENZA').replace(/[^a-zA-Z0-9_\-]+/g, '_')}_Lookbook`;
      if (window.electronAPI?.saveBinaryDialog) {
        const res = await window.electronAPI.saveBinaryDialog({
          title: 'Guardar Lookbook / Contact Sheet (.png)',
          defaultName,
          ext: 'png',
          filterName: 'Imagen PNG (*.png)',
          bytes,
        });
        if (!res.canceled && res.filePath) {
          showToast({ message: 'Lookbook (.png) exportado.', type: 'success', filePath: res.filePath }, 6000);
        }
      }
    } finally {
      setIsBatchExporting(false);
    }
  }, [batchSummary, batchRefs, config.metaProject, showToast]);

  const handleExportBatchComparisons = useCallback(async () => {
    if (batchSummary.items.length === 0 || !window.electronAPI?.batchWriteFiles) return;
    setIsBatchExporting(true);
    try {
      const files: Array<{ fileName: string; bytes?: Uint8Array; text?: string }> = [];
      for (const item of batchSummary.items) {
        const base = item.clip.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_\-]+/g, '_');
        const cmp = await exportComparisonBytes({
          refStill: item.bestRef,
          finalStill: item.clip,
          watermark,
          config,
          similarityPct: item.bestReport.overall,
        });
        const ext = config.exportFormat === 'jpeg' ? 'jpg' : 'png';
        files.push({ fileName: `${base}_Comparacion.${ext}`, bytes: cmp.bytes });
        if (config.exportMatchReportSeparately) {
          const repPng = await renderMatchReportPngBytes({
            refStill: item.bestRef,
            finalStill: item.clip,
            report: item.bestReport,
            config,
            lutApplied: false,
          });
          files.push({ fileName: `${base}_Coincidencia.png`, bytes: repPng });
        }
      }
      const res = await window.electronAPI.batchWriteFiles({
        dialogTitle: 'Elegir carpeta para exportar todas las comparativas del lote',
        files,
      });
      if (!res.canceled) {
        showToast(
          { message: `${res.savedCount} archivos exportados en lote.`, type: 'success', filePath: res.firstPath },
          7000
        );
      }
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Error exportando lote.', type: 'error' });
    } finally {
      setIsBatchExporting(false);
    }
  }, [batchSummary.items, watermark, config, showToast]);

  const handleExportBatchReport = useCallback(() => {
    if (batchSummary.items.length === 0) return;
    const txt = buildBatchReportText(batchRefs, batchSummary, config.metaProject, batchVerify);
    const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(config.metaProject.trim() || 'GradeSplit').replace(/[^a-zA-Z0-9_\-]+/g, '_')}_Reporte_Lote.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showToast({ message: 'Reporte del lote (.txt) descargado.', type: 'success' }, 3000);
  }, [batchRefs, batchSummary, config.metaProject, batchVerify, showToast]);

  // PowerGrade Builder exporter (.cdl + modular node .cube LUTs + Master LUT + Resolve .py script + visual node map PNG)
  const handleExportPowerGrade = useCallback(
    async (params: {
      blueprint: PowerGradeBlueprint;
      config: PowerGradeConfig;
      directToDaVinci: boolean;
      albumName?: string;
    }) => {
      if (!window.electronAPI?.batchWriteFiles) {
        showToast({ message: 'La exportación de PowerGrade requiere la app de escritorio.', type: 'info' });
        return;
      }
      setIsPowerGradeExporting(true);
      try {
        const albumName = (params.albumName || 'AUTOMATCH').trim() || 'AUTOMATCH';
        const safeAlbumFolder = albumName.replace(/[^a-zA-Z0-9_\-]+/g, '_') || 'AUTOMATCH';

        const { safeFolder, pythonScriptFileName, pythonScript, lutFiles, companionFiles } =
          await generatePowerGradePackageFiles({
            blueprint: params.blueprint,
            config: params.config,
            baseLutSettings: lutSettings,
            roi,
            powerGradeAlbumName: albumName,
            lutParentFolder: safeAlbumFolder,
          });

        const allFiles = [...lutFiles, ...companionFiles];
        // Save directly under DaVinci Resolve\Support\LUT\<AUTOMATCH>\<PowerGradeName>
        const lutRoot = davinciLutDir
          ? davinciLutDir.replace(/[\\\/](IGUALAR|AUTOMATCH)[\\\/]?$/i, '')
          : null;
        const targetFolder =
          params.directToDaVinci && lutRoot
            ? `${lutRoot}\\${safeAlbumFolder}\\${safeFolder}`
            : undefined;

        const res = await window.electronAPI.batchWriteFiles({
          folderPath: targetFolder,
          dialogTitle: 'Elegir carpeta para guardar el paquete PowerGrade',
          files: allFiles,
        });

        if (res.error) {
          showToast({ message: res.error, type: 'error' });
        } else if (!res.canceled) {
          // 1-Click Auto-Install into DaVinci Resolve's Workspace -> Scripts -> Utility menu!
          let installedToMenu = false;
          if (params.directToDaVinci && window.electronAPI.installDaVinciScript) {
            const inst = await window.electronAPI.installDaVinciScript({
              fileName: pythonScriptFileName,
              scriptContent: pythonScript,
            });
            installedToMenu = Boolean(inst.ok);
          }

          showToast(
            {
              message: installedToMenu
                ? `"${safeFolder}" guardado en LUT\\${safeAlbumFolder} + instalado en DaVinci (Scripts → Utility → PowerGrades/${albumName})`
                : `PowerGrade "${safeFolder}" generado (${res.savedCount} archivos: LUTs ${params.config.exportCubeSize}³, .cdl, .drx, .py y mapa)`,
              type: 'success',
              filePath: res.firstPath,
            },
            9500
          );
        }
      } catch (err) {
        showToast({
          message: err instanceof Error ? err.message : 'Error generando el PowerGrade.',
          type: 'error',
        });
      } finally {
        setIsPowerGradeExporting(false);
      }
    },
    [lutSettings, roi, davinciLutDir, showToast]
  );

  const handleSavePowerGradeMasterCube = useCallback(
    async (params: { name: string; cubeText: string; directToDaVinci: boolean }) => {
      await saveCubeLutSmart(params.name, params.cubeText, params.directToDaVinci, 'LUT Maestro PowerGrade');
    },
    [saveCubeLutSmart]
  );

  // Single LUT export
  const handleExportLut = useCallback(
    async (directToDaVinci = false) => {
      if (!finalStill || lutTargetStills.length === 0) return;
      const modeTag = lutSettings.useAllGalleryRefs ? 'MasterLook' : 'Match';
      const cleanTitle =
        [
          config.metaProject.trim(),
          finalStill.name.replace(/\.[^.]+$/, ''),
          modeTag,
          `${lutSettings.cubeSize}cube`,
        ]
          .filter(Boolean)
          .join('_')
          .replace(/[^a-zA-Z0-9_\-]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'INTENZA_Match';

      const cubeContent = generateMatchCubeLut(finalStill, lutTargetStills, cleanTitle, lutSettings, roi);
      await saveCubeLutSmart(cleanTitle, cubeContent, directToDaVinci, `LUT ${lutSettings.cubeSize}³`);
    },
    [finalStill, lutTargetStills, lutSettings, roi, config.metaProject, saveCubeLutSmart]
  );

  // Single comparison export (+ separate Match Report)
  const handleExport = useCallback(async () => {
    if (!displayedRefStill && !displayedFinalStill) return;
    setIsExporting(true);
    try {
      const effectiveCfg =
        previewLutActive && lutCompareMode === 'orig-vs-lut'
          ? { ...config, refLabel: 'CLIP ORIGINAL', finalLabel: 'CLIP + LUT' }
          : config;

      const result = await exportComparisonBytes({
        refStill: displayedRefStill,
        finalStill: displayedFinalStill,
        watermark,
        config: effectiveCfg,
        similarityPct: postLutScore ?? similarityReport?.overall ?? null,
      });

      const sidecars: Array<{ suffix: string; bytes?: Uint8Array; text?: string }> = [];
      if (config.exportMatchReportSeparately && refStill && displayedFinalStill) {
        const activeReport =
          previewLutActive && lutPreviewStill
            ? computeColorSimilarity(refStill, lutPreviewStill, roi)
            : similarityReport;

        if (activeReport) {
          const reportParams = {
            refStill,
            finalStill: displayedFinalStill,
            report: activeReport,
            config,
            lutApplied: Boolean(previewLutActive && lutPreviewStill),
            originalScore: similarityReport?.overall ?? null,
          };
          if (config.matchReportFormat === 'png+txt' || config.matchReportFormat === 'png') {
            sidecars.push({
              suffix: '_Coincidencia.png',
              bytes: await renderMatchReportPngBytes(reportParams),
            });
          }
          if (config.matchReportFormat === 'png+txt' || config.matchReportFormat === 'txt') {
            sidecars.push({ suffix: '_Coincidencia.txt', text: buildMatchReportText(reportParams) });
          }
          if (config.matchReportFormat === 'json') {
            sidecars.push({ suffix: '_Coincidencia.json', text: buildMatchReportJson(reportParams) });
          }
        }
      }

      const defaultName =
        [config.metaProject.trim(), config.metaScene.trim(), 'Comparacion']
          .filter(Boolean)
          .join('_')
          .replace(/[^a-zA-Z0-9_\-\u00C0-\u017F]+/g, '_') || 'GradeSplit_Comparacion';

      if (window.electronAPI) {
        const saved = await window.electronAPI.saveExportDialog({
          defaultName,
          format: config.exportFormat,
          bytes: result.bytes,
          sidecars,
        });
        if (saved.error) showToast({ message: saved.error, type: 'error' });
        else if (!saved.canceled && saved.filePath) {
          const extra = saved.sidecarPaths?.length ?? 0;
          showToast(
            {
              message:
                extra > 0
                  ? `Exportado (${result.width}×${result.height}) + ${extra} archivo(s) de coincidencia`
                  : `Exportado (${result.width}×${result.height})`,
              type: 'success',
              filePath: saved.filePath,
            },
            6500
          );
        }
      }
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Error al exportar.', type: 'error' });
    } finally {
      setIsExporting(false);
    }
  }, [
    displayedRefStill,
    displayedFinalStill,
    refStill,
    previewLutActive,
    lutCompareMode,
    lutPreviewStill,
    roi,
    watermark,
    config,
    similarityReport,
    postLutScore,
    showToast,
  ]);

  // Animated Wipe Video export (.webm)
  const handleExportVideoWipe = useCallback(async () => {
    if (!displayedRefStill || !displayedFinalStill) return;
    setVideoProgress(1);
    try {
      const bytes = await exportAnimatedWipeWebm({
        refStill: displayedRefStill,
        finalStill: displayedFinalStill,
        watermark,
        config,
        similarityPct: postLutScore ?? similarityReport?.overall ?? null,
        durationSec: 4,
        brandIntroUrl: videoBrandIntro !== 'none' ? BRAND_VIDEO_URLS[videoBrandIntro] : null,
        onProgress: setVideoProgress,
      });
      const defaultName = `${(config.metaProject.trim() || 'INTENZA').replace(/[^a-zA-Z0-9_\-]+/g, '_')}_Wipe`;
      if (window.electronAPI?.saveBinaryDialog) {
        const saved = await window.electronAPI.saveBinaryDialog({
          title: 'Guardar Video Wipe Animado (.webm)',
          defaultName,
          ext: 'webm',
          filterName: 'Video WebM (*.webm)',
          bytes,
        });
        if (!saved.canceled && saved.filePath) {
          showToast({ message: 'Video Wipe (.webm) exportado.', type: 'success', filePath: saved.filePath }, 6000);
        }
      }
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Error grabando Video Wipe.', type: 'error' });
    } finally {
      setVideoProgress(null);
    }
  }, [displayedRefStill, displayedFinalStill, watermark, config, postLutScore, similarityReport, videoBrandIntro, showToast]);

  // Presets
  const handleSavePreset = useCallback(
    (name: string) => {
      const updated = [
        { id: `${Date.now()}`, name, config, watermarkDataUrl: watermark?.dataUrl, watermarkName: watermark?.name },
        ...presets,
      ];
      setPresets(updated);
      try {
        localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(updated));
        showToast({ message: `Preset "${name}" guardado.`, type: 'success' }, 2500);
      } catch {
        showToast({ message: 'Preset demasiado grande para memoria local.', type: 'error' });
      }
    },
    [config, presets, watermark, showToast]
  );

  const handleApplyPreset = useCallback(
    async (preset: SavedPreset) => {
      setConfig({ ...DEFAULT_CONFIG, ...preset.config });
      if (preset.watermarkDataUrl && preset.watermarkName) {
        try {
          setWatermark(await loadWatermarkFromDataUrl(preset.watermarkDataUrl, preset.watermarkName));
        } catch {
          // ignore
        }
      }
      showToast({ message: `Preset "${preset.name}" aplicado.`, type: 'info' }, 2000);
    },
    [showToast]
  );

  const canExport = Boolean(refStill || finalStill);
  const openStudioCategory = useCallback((tab: PowerGradeToolCategory) => {
    setWorkspaceView('powergrade');
    setZenMode(false);
    setStudioCategoryReq((prev) => ({ tab, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const handleCheckUpdatesClick = useCallback(async () => {
    const res = await window.electronAPI?.checkForUpdates?.();
    if (!res) return;
    if (res.updateAvailable) {
      showToast({ message: `Nueva versión v${res.latestVersion} disponible.`, type: 'info' });
    } else if (res.status === 'error') {
      showToast({ message: `No se pudo comprobar GitHub: ${res.error || 'sin conexión'}`, type: 'error' });
    } else {
      showToast({ message: `INTENZA Color v${res.currentVersion} está actualizado.`, type: 'success' });
    }
  }, [showToast]);

  const handleLaunchOfxClick = useCallback(async () => {
    const res = await window.electronAPI?.launchOfxInstaller?.();
    if (res?.ok) {
      showToast({ message: 'Abriendo instalador de GradeSplitFilm OFX para DaVinci Resolve...', type: 'info' });
    } else if (res?.error) {
      showToast({ message: res.error, type: 'error' });
    }
  }, [showToast]);

  useEffect(() => {
    const onHelpKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setShowShortcutsModal((v) => !v);
      }
    };
    window.addEventListener('keydown', onHelpKey);
    return () => window.removeEventListener('keydown', onHelpKey);
  }, []);

  const appMenus: AppMenuGroup[] = useMemo(
    () => [
      {
        id: 'file',
        label: 'Archivo',
        items: [
          { id: 'load-ref', label: 'Cargar Referencia…', onSelect: () => handleBrowseSlot('ref') },
          { id: 'load-final', label: 'Cargar Final / Clip…', onSelect: () => handleBrowseSlot('final') },
          { id: 'load-ref-folder', label: 'Cargar carpeta de referencias…', onSelect: () => void handleLoadRefFolder() },
          { type: 'separator', id: 'sep-f1' },
          { id: 'open-proj', label: 'Abrir proyecto (.intenza / .gradesplit)…', onSelect: () => void handleOpenProject() },
          { id: 'save-proj', label: 'Guardar proyecto (.intenza)…', onSelect: () => void handleSaveProject() },
          { type: 'separator', id: 'sep-f2' },
          { id: 'load-lut', label: 'Cargar LUT externa (.cube)…', onSelect: () => void handleLoadExternalLut() },
          { id: 'pick-lut-dir', label: 'Configurar carpeta LUTs DaVinci…', onSelect: () => void handlePickDaVinciLutDir() },
          { type: 'separator', id: 'sep-f3' },
          {
            id: 'export-comp',
            label: 'Exportar comparativa',
            disabled: !canExport || isExporting,
            onSelect: () => void handleExport(),
          },
          {
            id: 'export-webm',
            label: 'Exportar video Wipe animado (.webm)',
            disabled: !canExport || videoProgress !== null,
            onSelect: () => void handleExportVideoWipe(),
          },
        ],
      },
      {
        id: 'edit',
        label: 'Edición',
        items: [
          {
            id: 'undo-active',
            label: 'Deshacer',
            shortcut: 'Ctrl+Z',
            disabled:
              workspaceView === 'powergrade'
                ? !studioEditBridge?.canUndo
                : workspaceView === 'photo'
                  ? !photoEditBridge?.canUndo
                  : workspaceView === 'batch'
                    ? !batchCanUndo
                    : !viewerCanUndo,
            onSelect: () => {
              if (workspaceView === 'powergrade') studioEditBridge?.undo();
              else if (workspaceView === 'photo') photoEditBridge?.undo();
              else if (workspaceView === 'batch') handleBatchUndo();
              else handleViewerUndo();
            },
          },
          {
            id: 'redo-active',
            label: 'Rehacer',
            shortcut: 'Ctrl+Shift+Z',
            disabled:
              workspaceView === 'powergrade'
                ? !studioEditBridge?.canRedo
                : workspaceView === 'photo'
                  ? !photoEditBridge?.canRedo
                  : workspaceView === 'batch'
                    ? !batchCanRedo
                    : !viewerCanRedo,
            onSelect: () => {
              if (workspaceView === 'powergrade') studioEditBridge?.redo();
              else if (workspaceView === 'photo') photoEditBridge?.redo();
              else if (workspaceView === 'batch') handleBatchRedo();
              else handleViewerRedo();
            },
          },
          { type: 'separator', id: 'sep-e0' },
          {
            id: 'copy-grade',
            label: workspaceView === 'photo' ? 'Copiar ajustes fotográficos' : 'Copiar ajustes de color',
            shortcut: workspaceView === 'viewer' ? 'Ctrl+Shift+C' : 'Ctrl+C',
            onSelect: () => {
              if (workspaceView === 'powergrade') studioEditBridge?.copyGrade();
              else if (workspaceView === 'photo') photoEditBridge?.copyAdjustments();
              else if (workspaceView === 'batch') handleBatchCopyGrade();
              else handleViewerCopyAdjustments();
            },
          },
          {
            id: 'paste-grade',
            label: workspaceView === 'photo' ? 'Pegar ajustes fotográficos' : 'Pegar ajustes de color',
            shortcut: 'Ctrl+V',
            disabled: workspaceView === 'photo' ? !photoEditBridge?.hasClipboard : !sharedClipboard,
            onSelect: () => {
              if (workspaceView === 'powergrade') studioEditBridge?.pasteGrade();
              else if (workspaceView === 'photo') photoEditBridge?.pasteAdjustments();
              else if (workspaceView === 'batch') {
                const ids = selectedBatchClipId
                  ? [selectedBatchClipId]
                  : batchClips.map((c) => c.id);
                handleBatchPasteToTargets(ids);
              } else {
                handleViewerPasteAdjustments();
              }
            },
          },
          {
            id: 'paste-selective',
            label: 'Pegado selectivo de ajustes…',
            shortcut: 'Ctrl+Shift+V',
            disabled:
              workspaceView === 'photo'
                ? !photoEditBridge?.hasClipboard
                : !sharedClipboard || workspaceView === 'viewer',
            onSelect: () => {
              if (workspaceView === 'powergrade') studioEditBridge?.openSelectivePaste();
              else if (workspaceView === 'photo') photoEditBridge?.openSelectivePaste();
              else if (workspaceView === 'batch') setShowBatchSelectivePaste(true);
            },
          },
          { type: 'separator', id: 'sep-e0b' },
          {
            id: 'save-snapshot',
            label: 'Guardar instantánea (Snapshot)',
            disabled: workspaceView !== 'powergrade' && workspaceView !== 'photo',
            onSelect: () => {
              if (workspaceView === 'photo') photoEditBridge?.saveQuickSnapshot();
              else studioEditBridge?.saveQuickSnapshot();
            },
          },
          {
            id: 'open-history',
            label: 'Abrir Historial e Instantáneas',
            onSelect: () => {
              if (workspaceView === 'photo') photoEditBridge?.openHistoryTab();
              else openStudioCategory('history');
            },
          },
          { type: 'separator', id: 'sep-e0c' },
          {
            id: 'copy-comp',
            label: 'Copiar comparativa PNG (Visor)',
            shortcut: workspaceView === 'viewer' ? 'Ctrl+C' : undefined,
            disabled: !canExport,
            onSelect: () => void handleCopyClipboard(),
          },
          {
            id: 'swap-slots',
            label: 'Intercambiar Referencia ↔ Final',
            disabled: !refStill && !finalStill,
            onSelect: () => {
              setRefStill(finalStill);
              setFinalStill(refStill);
            },
          },
          {
            id: 'clear-roi',
            label: 'Limpiar selección ROI',
            disabled: !roi,
            onSelect: () => setRoi(null),
          },
          { type: 'separator', id: 'sep-e1' },
          {
            id: 'clear-session',
            label: 'Vaciar galería y sesión',
            danger: true,
            disabled: gallery.length === 0 && !refStill && !finalStill,
            onSelect: () => {
              setGallery([]);
              setBatchRefs([]);
              setBatchClips([]);
              setRefStill(null);
              setFinalStill(null);
              setPreviewLutActive(false);
              setExternalLut(null);
              setRoi(null);
              showToast({ message: 'Galería y sesión vaciadas.', type: 'info' }, 2500);
            },
          },
        ],
      },
      {
        id: 'tools',
        label: 'Herramientas',
        items: [
          { type: 'label', id: 'lbl-spaces', label: 'Espacios de trabajo' },
          { id: 'ws-viewer', label: 'Visor de Comparativas', checked: workspaceView === 'viewer', onSelect: () => setWorkspaceView('viewer') },
          { id: 'ws-batch', label: 'Procesamiento por Lote', checked: workspaceView === 'batch', onSelect: () => setWorkspaceView('batch') },
          { id: 'ws-pg', label: 'Video & PowerGrade (Rec.709 / Log)', checked: workspaceView === 'powergrade', onSelect: () => setWorkspaceView('powergrade') },
          { id: 'ws-photo', label: 'Revelado Fotográfico (Foto Studio)', checked: workspaceView === 'photo', onSelect: () => setWorkspaceView('photo') },
          { type: 'separator', id: 'sep-t1' },
          { type: 'label', id: 'lbl-pg-cats', label: 'Categorías de Color (PowerGrade)' },
          { id: 'cat-match', label: 'Match & Forensics (OKLab)', onSelect: () => openStudioCategory('match') },
          { id: 'cat-color', label: 'Luz, Primarias y Ruedas HDR', onSelect: () => openStudioCategory('color') },
          { id: 'cat-curves', label: 'Curvas Tonales y 6 Colores HSL', onSelect: () => openStudioCategory('curves') },
          { id: 'cat-film', label: 'Film Engine (14 perfiles .gsfilm)', onSelect: () => openStudioCategory('film') },
          { id: 'cat-optics', label: 'Óptica GPU (Grano, Halation, Bloom)', onSelect: () => openStudioCategory('optics') },
          { id: 'cat-history', label: 'Historial e Instantáneas', onSelect: () => openStudioCategory('history') },
        ],
      },
      {
        id: 'view',
        label: 'Vista',
        items: [
          { id: 'v-left', label: 'Panel izquierdo (Stills)', checked: showLeftPanel && !zenMode, onSelect: () => { setZenMode(false); setShowLeftPanel((v) => !v); } },
          { id: 'v-right', label: 'Inspector derecho', checked: showRightPanel && !zenMode, onSelect: () => { setZenMode(false); setShowRightPanel((v) => !v); } },
          { id: 'v-zen', label: 'Modo Cine (sin paneles)', shortcut: 'Tab', checked: zenMode, onSelect: () => setZenMode((v) => !v) },
          { type: 'separator', id: 'sep-v1' },
          { type: 'label', id: 'lbl-qc', label: 'Control de calidad (Visor)' },
          { id: 'v-scopes', label: 'Scopes DaVinci (Parade / Waveform)', shortcut: 'S', checked: showScopes, onSelect: () => { setWorkspaceView('viewer'); setShowScopes((v) => !v); } },
          { id: 'v-false', label: 'False Color (IRE)', shortcut: 'F', checked: qcViewMode === 'false-color', onSelect: () => { setWorkspaceView('viewer'); setQcViewMode((m) => (m === 'false-color' ? 'normal' : 'false-color')); } },
          { id: 'v-mono', label: 'Monocromo (Luminancia)', shortcut: 'M', checked: qcViewMode === 'mono', onSelect: () => { setWorkspaceView('viewer'); setQcViewMode((m) => (m === 'mono' ? 'normal' : 'mono')); } },
          { id: 'v-clip', label: 'Avisos de Recorte (Clipping)', checked: showClipping, onSelect: () => { setWorkspaceView('viewer'); setShowClipping((v) => !v); } },
          { id: 'v-probe', label: 'Sonda de color (Cuentagotas)', checked: probeEnabled, onSelect: () => { setWorkspaceView('viewer'); setProbeEnabled((v) => !v); } },
          { type: 'separator', id: 'sep-v2' },
          { type: 'label', id: 'lbl-mode', label: 'Modo de comparación' },
          ...MODE_ITEMS.map((item) => ({
            id: `mode-${item.mode}`,
            label: item.label,
            checked: workspaceView === 'viewer' && config.mode === item.mode,
            onSelect: () => {
              setWorkspaceView('viewer');
              updateConfig({ mode: item.mode });
            },
          })),
        ],
      },
      {
        id: 'resolve',
        label: 'Resolve',
        items: [
          { id: 'r-follow', label: 'Seguir clip activo en DaVinci Resolve', checked: followResolve, onSelect: () => setFollowResolve((v) => !v) },
          { id: 'r-pull-ref', label: 'Capturar cuadro actual como Referencia', onSelect: () => void handlePullResolveFrame('ref') },
          { id: 'r-pull-final', label: 'Capturar cuadro actual como Final', onSelect: () => void handlePullResolveFrame('final') },
          { type: 'separator', id: 'sep-r1' },
          {
            id: 'r-ofx',
            label: ofxStatus?.installed
              ? `Instalar / Actualizar Plugin OFX (v${ofxStatus.bundledVersion})`
              : 'Instalar Plugin GradeSplitFilm OFX…',
            badge: ofxStatus?.needsUpdate ? 'Nuevo' : undefined,
            onSelect: () => void handleLaunchOfxClick(),
          },
        ],
      },
      {
        id: 'help',
        label: t('help.menu'),
        items: [
          {
            id: 'h-onboarding',
            label: t('help.setupWizard'),
            onSelect: () => setShowOnboardingModal(true),
          },
          {
            id: 'h-license',
            label: t('help.license'),
            badge: licenseStatus?.active ? licenseStatus.planLabel : t('help.licenseOpenBadge'),
            onSelect: () => setShowLicenseModal(true),
          },
          { type: 'separator', id: 'sep-h0' },
          { id: 'h-shortcuts', label: t('help.shortcuts'), shortcut: '?', onSelect: () => setShowShortcutsModal(true) },
          { id: 'h-demo', label: t('help.demo'), onSelect: () => handleLoadDemo() },
          { id: 'h-splash', label: t('help.splash'), onSelect: () => setShowSplash(true) },
          { id: 'h-diag', label: t('help.diag'), onSelect: () => void handleExportSupportDiagnostics() },
          { type: 'separator', id: 'sep-h1' },
          { id: 'h-lang', label: t('help.language'), onSelect: () => setLang(lang === 'es' ? 'en' : 'es') },
          { id: 'h-update', label: t('help.update', { version: appVersion }), onSelect: () => void handleCheckUpdatesClick() },
        ],
      },
    ],
    [
      lang,
      t,
      setLang,
      appVersion,
      batchCanRedo,
      batchCanUndo,
      batchClips,
      canExport,
      config.mode,
      finalStill,
      followResolve,
      gallery.length,
      handleBatchCopyGrade,
      handleBatchPasteToTargets,
      handleBatchRedo,
      handleBatchUndo,
      handleBrowseSlot,
      handleCheckUpdatesClick,
      handleCopyClipboard,
      handleExport,
      handleExportSupportDiagnostics,
      handleExportVideoWipe,
      handleLaunchOfxClick,
      handleLoadDemo,
      handleLoadExternalLut,
      handleLoadRefFolder,
      handleOpenProject,
      handlePickDaVinciLutDir,
      handlePullResolveFrame,
      handleSaveProject,
      handleViewerCopyAdjustments,
      handleViewerPasteAdjustments,
      handleViewerRedo,
      handleViewerUndo,
      isExporting,
      ofxStatus,
      openStudioCategory,
      probeEnabled,
      qcViewMode,
      refStill,
      roi,
      selectedBatchClipId,
      sharedClipboard,
      showClipping,
      showLeftPanel,
      showRightPanel,
      showScopes,
      showToast,
      studioEditBridge,
      photoEditBridge,
      updateConfig,
      videoProgress,
      viewerCanRedo,
      viewerCanUndo,
      workspaceView,
      zenMode,
      licenseStatus,
    ]
  );

  const leftVisible = showLeftPanel && !zenMode;
  const rightVisible = showRightPanel && !zenMode;

  return (
    <div className="app-shell">
      {/* Hidden web fallbacks */}
      <input
        ref={refInputRef}
        type="file"
        accept="image/*,.tif,.tiff,.cr2,.cr3,.nef,.arw,.dng,.raf,.orf,.rw2,.pef"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length) handleLoadFilesForSlot('ref', files);
          e.target.value = '';
        }}
      />
      <input
        ref={finalInputRef}
        type="file"
        accept="image/*,.tif,.tiff,.cr2,.cr3,.nef,.arw,.dng,.raf,.orf,.rw2,.pef"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length) handleLoadFilesForSlot('final', files);
          e.target.value = '';
        }}
      />
      <input
        ref={logoInputRef}
        type="file"
        accept="image/png,image/svg+xml,image/webp,image/jpeg"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) {
            try {
              setWatermark(await loadWatermarkFromFile(file));
              updateConfig({ showWatermark: true });
            } catch {
              // ignore
            }
          }
          e.target.value = '';
        }}
      />
      <input
        ref={cubeInputRef}
        type="file"
        accept=".cube"
        style={{ display: 'none' }}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) {
            try {
              const parsed = parseCubeLutText(await file.text(), file.name);
              setExternalLut({ name: file.name, lut: parsed.lut });
              setExternalLutStrength(1.0);
              setPreviewLutActive(true);
            } catch (err) {
              showToast({ message: err instanceof Error ? err.message : 'Error .cube', type: 'error' });
            }
          }
          e.target.value = '';
        }}
      />

      {/* Professional Top Categorized Menu Bar (hidden in Zen/Cinema mode) */}
      {!zenMode && <AppMenuBar menus={appMenus} />}

      {/* Ultra-Clean Topbar: Clear Modes + PowerGrade Front-and-Center */}
      <header className="topbar">
        <div className="topbar-left">
          <button
            className={`btn btn-ghost btn-icon ${leftVisible ? 'active-ghost' : ''}`}
            onClick={() => {
              if (zenMode) setZenMode(false);
              else setShowLeftPanel((v) => !v);
            }}
            title="Panel de stills"
          >
            <PanelLeft size={15} />
          </button>

          <span className="brand-title">
            <IntenzaMark size={13} mono />
            <b>INTENZA</b>
            <span>Color</span>
            <button
              type="button"
              className="brand-version"
              title="Buscar actualizaciones en GitHub Releases"
              onClick={async () => {
                const res = await window.electronAPI?.checkForUpdates?.();
                if (!res) return;
                if (res.updateAvailable) {
                  showToast({ message: `Nueva versión v${res.latestVersion} disponible.`, type: 'info' });
                } else if (res.status === 'error') {
                  showToast({ message: `No se pudo comprobar GitHub: ${res.error || 'sin conexión'}`, type: 'error' });
                } else {
                  showToast({ message: `INTENZA Color v${res.currentVersion} está actualizado.`, type: 'success' });
                }
              }}
            >
              v{appVersion}
            </button>
          </span>

          <nav className="nav-links" aria-label="Navegación principal">
            <button
              className={`nav-link ${workspaceView === 'viewer' ? 'active' : ''}`}
              onClick={() => setWorkspaceView('viewer')}
            >
              Visor
            </button>
            <button
              className={`nav-link ${workspaceView === 'batch' ? 'active' : ''}`}
              onClick={() => setWorkspaceView('batch')}
            >
              Lote
              {batchRefs.length > 0 && batchClips.length > 0 && (
                <span className="nav-count">{batchClips.length}</span>
              )}
            </button>
            <button
              className={`nav-link ${workspaceView === 'powergrade' ? 'active' : ''}`}
              onClick={() => setWorkspaceView('powergrade')}
              title="Estudio de Video y PowerGrades (Rec.709 / Log + Ruedas 4-Way + Scopes + FFmpeg)"
            >
              PowerGrade
            </button>
            <button
              className={`nav-link ${workspaceView === 'photo' ? 'active' : ''}`}
              onClick={() => setWorkspaceView('photo')}
              title="Estudio Fotográfico (Revelado no destructivo, Presets, Curvas RGB, Detalle y TIFF 16-bit)"
            >
              Foto
            </button>
          </nav>

          {hotUpdateReady ? (
            <button
              className="btn btn-primary btn-sm"
              style={{ borderRadius: 99, padding: '3px 10px' }}
              onClick={() => window.electronAPI?.reloadLiveUpdate()}
            >
              Actualizar
            </button>
          ) : updateInfo ? (
            <button
              className="btn btn-primary btn-sm"
              style={{ borderRadius: 99, padding: '3px 10px' }}
              disabled={updateInfo.status === 'downloading'}
              title={
                updateInfo.status === 'downloaded'
                  ? `Reiniciar para instalar INTENZA Color v${updateInfo.latestVersion}`
                  : updateInfo.status === 'downloading'
                    ? `Descargando INTENZA Color v${updateInfo.latestVersion} desde GitHub Releases`
                    : `Descargar actualización v${updateInfo.latestVersion}`
              }
              onClick={() => window.electronAPI?.applyUpdate()}
            >
              {updateInfo.status === 'downloading'
                ? `Descargando ${updateInfo.downloadPercent ?? 0}%`
                : updateInfo.status === 'downloaded'
                  ? `Instalar v${updateInfo.latestVersion}`
                  : `v${updateInfo.latestVersion}`}
            </button>
          ) : null}

          {ofxStatus?.installerAvailable && ofxStatus.needsUpdate && (
            <button
              className="btn btn-sm btn-ofx-pill"
              title="Instalar o actualizar el plugin nativo GradeSplitFilm.ofx en DaVinci Resolve"
              onClick={async () => {
                const res = await window.electronAPI?.launchOfxInstaller?.();
                if (res?.ok) {
                  showToast({ message: 'Abriendo instalador de GradeSplitFilm OFX para DaVinci Resolve...', type: 'info' });
                } else if (res?.error) {
                  showToast({ message: res.error, type: 'error' });
                }
              }}
            >
              {ofxStatus.installed ? `Actualizar OFX v${ofxStatus.bundledVersion}` : 'Instalar Plugin OFX'}
            </button>
          )}
        </div>

        {/* Center: Clear Readable Mode Switcher */}
        <div className="topbar-center">
          {workspaceView === 'viewer' && (
            <div className="seg-group" role="group" aria-label="Modo de comparación">
              {MODE_ITEMS.map((item) => (
                <button
                  key={item.mode}
                  className={`seg-btn ${config.mode === item.mode ? 'active' : ''}`}
                  onClick={() => updateConfig({ mode: item.mode })}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right: Match %, Export, Cinema Mode, Inspector Toggle */}
        <div className="topbar-right">
          <ResolveIndicator status={resolveStatus} follow={followResolve} onToggleFollow={() => setFollowResolve((v) => !v)} />
          <PremiereIndicator
            status={premiereStatus}
            follow={followPremiere}
            onToggleFollow={() => setFollowPremiere((v) => !v)}
            onClick={() => {
              setWorkspaceView('powergrade');
              setPremiereModalNonce((n) => n + 1);
            }}
          />
          {similarityReport && workspaceView === 'viewer' && !(showRightPanel && inspectorTab === 'match') && (
            <button
              className="match-pill-btn"
              onClick={() => {
                setWorkspaceView('viewer');
                setZenMode(false);
                setShowRightPanel(true);
                setInspectorTab('match');
              }}
              title="Abrir análisis de coincidencia y LUT 3D"
            >
              <span
                className="match-pill-dot"
                style={{
                  backgroundColor:
                    (postLutScore ?? similarityReport.overall) >= 82
                      ? '#5fb878'
                      : (postLutScore ?? similarityReport.overall) >= 66
                        ? '#FFC400'
                        : '#d65a56',
                }}
              />
              <span>{postLutScore ?? similarityReport.overall}%</span>
            </button>
          )}

          <button
            className="btn btn-ghost btn-icon"
            disabled={!canExport}
            onClick={handleCopyClipboard}
            title="Copiar comparativa (Ctrl + C)"
          >
            <Copy size={14} />
          </button>

          <button
            className="btn btn-outline"
            disabled={!canExport || isExporting}
            onClick={handleExport}
          >
            <span>{isExporting ? '...' : 'Exportar'}</span>
          </button>

          <button
            className={`btn btn-ghost btn-icon ${zenMode ? 'active-ghost' : ''}`}
            onClick={() => setZenMode((v) => !v)}
            title="Modo Cine (Tab)"
          >
            {zenMode ? <Minimize size={14} /> : <Maximize size={14} />}
          </button>

          <button
            className={`btn btn-ghost btn-icon ${rightVisible ? 'active-ghost' : ''}`}
            onClick={() => {
              if (zenMode) setZenMode(false);
              else setShowRightPanel((v) => !v);
            }}
            title="Inspector"
          >
            <PanelRight size={15} />
          </button>
        </div>
      </header>

      {/* Autosave Crash-Recovery Banner */}
      {autosaveRecovery && (
        <div
          role="status"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '6px 14px',
            background: 'rgba(255, 196, 0, 0.1)',
            borderBottom: '1px solid rgba(255, 196, 0, 0.35)',
            fontSize: 11.5,
          }}
        >
          <span>
            <strong style={{ color: '#FFC400' }}>Sesión autoguardada detectada</strong>
            {autosaveRecovery.savedAt
              ? ` (${new Date(autosaveRecovery.savedAt).toLocaleString('es-ES')})`
              : ''}
            {' — recupera tus referencias, clips de lote, exclusiones y ajustes de LUT.'}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn btn-primary btn-sm"
              onClick={async () => {
                const payload = autosaveRecovery.data;
                setAutosaveRecovery(null);
                await hydrateSessionData(payload, 'Autosave');
              }}
            >
              Recuperar sesión
            </button>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setAutosaveRecovery(null);
                void window.electronAPI?.clearSessionAutosave?.();
              }}
            >
              Descartar
            </button>
          </div>
        </div>
      )}

      {/* Commercial 5-Step Guided Workflow Strip (hidden in Zen/Photo mode for minimal focus) */}
      {!zenMode && (workspaceView === 'viewer' || workspaceView === 'batch') && (
        <nav
          aria-label="Flujo de trabajo INTENZA Color"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            height: 26,
            padding: '0 14px',
            background: '#171717',
            borderBottom: '1px solid var(--border)',
            fontSize: 10.5,
            color: 'var(--text-muted)',
            flexShrink: 0,
          }}
        >
          {[
            { n: '1', label: 'Referencia', done: Boolean(refStill || batchRefs.length > 0), onClick: () => handleBrowseSlot('ref') },
            { n: '2', label: 'Resolve', done: Boolean(resolveStatus?.connected), onClick: () => setWorkspaceView('batch') },
            { n: '3', label: 'Grade', done: Boolean(previewLutActive || externalLut), onClick: () => setWorkspaceView('powergrade') },
            { n: '4', label: 'Timeline', done: Boolean(Object.keys(timelineInfo).length > 0 || (timelineRun && summarizeTimelineRun(timelineRun).applied > 0)), onClick: () => setWorkspaceView('batch') },
            { n: '5', label: 'Métricas ΔE₀₀', done: Boolean(similarityReport?.scientificMetrics), onClick: () => { setWorkspaceView('viewer'); setShowRightPanel(true); setInspectorTab('match'); } },
          ].map((step, idx) => (
            <React.Fragment key={step.n}>
              {idx > 0 && <span style={{ opacity: 0.35 }}>→</span>}
              <button
                type="button"
                onClick={step.onClick}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  color: step.done ? '#f3f3f3' : 'var(--text-muted)',
                  fontSize: 10.5,
                }}
              >
                <span
                  style={{
                    width: 15,
                    height: 15,
                    borderRadius: '50%',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 9,
                    fontWeight: 700,
                    background: step.done ? '#FFC400' : 'rgba(255,255,255,0.08)',
                    color: step.done ? '#171717' : 'var(--text-muted)',
                  }}
                >
                  {step.n}
                </span>
                <span>{step.label}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
      )}

      {/* Main Workspace */}
      <main className="workspace">
        {workspaceView === 'photo' ? (
          <Suspense fallback={<div className="workspace-lazy-fallback">Cargando Estudio Fotográfico…</div>}>
            <PhotoStudio
              gallery={gallery}
              initialPhoto={finalStill ?? refStill ?? gallery[0] ?? null}
              projectPhotoEdits={photoEditsMap}
              onPhotoEditsMapChange={setPhotoEditsMap}
              onLoadPhotos={() => handleBrowseSlot('final')}
              onDropPhotos={(files) => handleLoadFilesForSlot('final', files)}
              onEditBridgeChange={setPhotoEditBridge}
              onNotify={(msg, type) => showToast({ message: msg, type: type ?? 'info' }, 3200)}
            />
          </Suspense>
        ) : workspaceView === 'powergrade' ? (
          <Suspense fallback={<div className="workspace-lazy-fallback">Cargando PowerGrade Studio…</div>}>
            <PowerGradeStudio
              followResolve={followResolve && !timelineProgress}
              onBridgeStatus={setResolveStatus}
              gallery={gallery}
              refLibrary={galleryRefs}
              initialClipStill={finalStill ?? gallery[0] ?? null}
              initialRefStill={refStill}
              roi={roi}
              baseLutSettings={lutSettings}
              defaultInputSpace={onboardingPrefs?.defaultCameraSpace}
              defaultExportCubeSize={onboardingPrefs?.defaultLutSize}
              onLutSettingsChange={(patch) => setLutSettings((prev) => ({ ...prev, ...patch }))}
              davinciLutDir={davinciLutDir}
              isExporting={isPowerGradeExporting}
              onLoadFileAsClip={() => handleBrowseSlot('final')}
              onLoadFileAsRef={() => handleBrowseSlot('ref')}
              onLoadRefFolder={handleLoadRefFolder}
              onDropFilesAsClip={(files) => handleLoadFilesForSlot('final', files)}
              onDropFilesAsRef={(files) => handleLoadFilesForSlot('ref', files)}
              onExportPowerGrade={handleExportPowerGrade}
              onSaveMasterCubeOnly={handleSavePowerGradeMasterCube}
              openPremiereNonce={premiereModalNonce}
              pendingVideoDrop={pendingVideoDrop}
              pendingPremiereClip={pendingPremiereClip}
              requestedCategory={studioCategoryReq}
              onEditBridgeChange={setStudioEditBridge}
              onNotify={(msg, type) => showToast({ message: msg, type: type ?? 'info' }, 3000)}
            />
          </Suspense>
        ) : (
          <>
            {leftVisible && (
              <LeftSidebar
                onPullFromResolve={handlePullResolveFrame}
                pullingSlot={pullingResolveSlot}
                refStill={refStill}
                finalStill={finalStill}
                gallery={gallery}
                presets={presets}
                watchFolderPath={watchFolderPath}
                onSelectSlot={handleBrowseSlot}
                onDropSlot={handleLoadFilesForSlot}
                onClearSlot={(slot) => (slot === 'ref' ? setRefStill(null) : setFinalStill(null))}
                onAssignFromGallery={(slot, still) =>
                  slot === 'ref' ? setRefStill(still) : setFinalStill(still)
                }
                onRemoveFromGallery={(id) => setGallery((prev) => prev.filter((item) => item.id !== id))}
                onClearGallery={() => {
                  setGallery([]);
                  setBatchRefs([]);
                  setBatchClips([]);
                  setRefStill(null);
                  setFinalStill(null);
                  setPreviewLutActive(false);
                  setExternalLut(null);
                  setRoi(null);
                  showToast({ message: 'Galería y sesión vaciadas.', type: 'info' }, 2500);
                }}
                onToggleWatchFolder={handleToggleWatchFolder}
                onSaveProject={handleSaveProject}
                onOpenProject={handleOpenProject}
                onSwap={() => {
                  setRefStill(finalStill);
                  setFinalStill(refStill);
                }}
                onLoadDemo={handleLoadDemo}
                onSavePreset={handleSavePreset}
                onApplyPreset={handleApplyPreset}
                onDeletePreset={(id) => {
                  const updated = presets.filter((p) => p.id !== id);
                  setPresets(updated);
                  localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(updated));
                }}
              />
            )}

            {workspaceView === 'batch' ? (
              <Suspense fallback={<div className="workspace-lazy-fallback">Cargando vista de lote…</div>}>
                <BatchMatchView
                  clientRefs={effectiveBatchRefs}
                  clips={batchClips}
                  convertBatchWideGamut={convertBatchWideGamut}
                  onToggleConvertBatchWideGamut={setConvertBatchWideGamut}
                  summary={batchSummary}
                  progress={batchProgress}
                  activeRefId={refStill?.id}
                  activeFinalId={finalStill?.id}
                  isBatchExporting={isBatchExporting}
                  onAddClientRefs={handleAddBatchClientRefs}
                  onAddClips={handleAddBatchClips}
                  onRemoveClientRef={(id) => setBatchRefs((prev) => prev.filter((item) => item.id !== id))}
                  onRemoveClip={(id) => setBatchClips((prev) => prev.filter((item) => item.id !== id))}
                  onClearClientRefs={() => setBatchRefs([])}
                  onClearClips={() => {
                    setBatchClips([]);
                    resetTimelineInfo();
                  }}
                  onInspectPair={handleInspectBatchPair}
                  onExportClipLut={handleExportClipLut}
                  onExportAllLutsToDaVinci={handleExportAllLutsToDaVinci}
                  onExportMasterLut={handleExportMasterProjectLut}
                  onExportBatchReport={handleExportBatchReport}
                  onExportTimelineHtmlReport={handleExportTimelineHtmlReport}
                  onExportContactSheet={handleExportContactSheet}
                  onExportBatchComparisons={handleExportBatchComparisons}
                  timelineInfo={timelineInfo}
                  timelineProgress={timelineProgress}
                  onReadTimeline={window.electronAPI?.readTimelineFrames ? handleReadTimeline : undefined}
                  powerGradeCount={powerGrades.length}
                  readingPowerGrades={readingPowerGrades}
                  onReadPowerGrades={window.electronAPI?.listDaVinciPowerGrades ? handleReadPowerGrades : undefined}
                  pgSuggestions={pgSuggestions}
                  onApplyPowerGrade={handleApplyPowerGrade}
                  selectedClipId={selectedBatchClipId}
                  onSelectClip={setSelectedBatchClipId}
                  pastedGradesByClip={batchPastedGrades}
                  hasClipboard={Boolean(sharedClipboard)}
                  canUndoBatch={batchCanUndo}
                  canRedoBatch={batchCanRedo}
                  onUndoBatch={handleBatchUndo}
                  onRedoBatch={handleBatchRedo}
                  onCopyClipGrade={(cid) => handleBatchCopyGrade(cid)}
                  onPasteToClip={(cid) => handleBatchPasteToTargets([cid])}
                  onPasteToAllClips={() =>
                    handleBatchPasteToTargets(
                      batchClips.filter((c) => !excludedClipIds[c.id]).map((c) => c.id)
                    )
                  }
                  excludedClipIds={excludedClipIds}
                  onToggleExcludeClip={handleToggleExcludeClip}
                  timelineRun={timelineRun}
                  isApplyingTimeline={isApplyingTimeline}
                  timelineApplyMode={timelineApplyMode}
                  onTimelineApplyModeChange={setTimelineApplyMode}
                  onApplyTimelineSafe={handleApplyTimelineSafe}
                  onCancelTimelineApply={handleCancelTimelineApply}
                  onClearTimelineRun={clearTimelineRun}
                  batchVerify={batchVerify}
                  isVerifyingBatch={isVerifyingBatch}
                  onVerifyBatch={window.electronAPI?.readTimelineFrames ? handleVerifyBatchClosedLoop : undefined}
                />
              </Suspense>
            ) : (
              <CanvasStage
                refStill={displayedRefStill}
                finalStill={displayedFinalStill}
                watermark={watermark}
                config={config}
                surroundColor={surroundColor}
                zoom={zoom}
                quickPeek={quickPeek}
                similarityPct={postLutScore ?? similarityReport?.overall ?? null}
                showScopes={showScopes}
                qcViewMode={qcViewMode}
                showClipping={showClipping}
                probeEnabled={probeEnabled}
                guideOverlay={guideOverlay}
                lutPreviewActive={Boolean(previewLutActive && lutPreviewStill)}
                lutCompareMode={lutCompareMode}
                roi={roi}
                zenMode={zenMode}
                onToggleScopes={() => setShowScopes((prev) => !prev)}
                onQcViewModeChange={setQcViewMode}
                onToggleClipping={() => setShowClipping((prev) => !prev)}
                onToggleProbe={() => setProbeEnabled((prev) => !prev)}
                onGuideChange={setGuideOverlay}
                onLutCompareModeChange={setLutCompareMode}
                onRoiChange={setRoi}
                onSplitChange={(splitPosition) => updateConfig({ splitPosition })}
                onZoomChange={setZoom}
                onDropFiles={handleDropOnStage}
                onBrowseBoth={() => handleBrowseSlot('ref')}
                onLoadDemo={handleLoadDemo}
              />
            )}

            {rightVisible && (
              <RightInspector
                matchTop={
                  <VisorLightMatchBox
                    finalLabel={finalStill?.name ?? null}
                    suggestions={visorRefRanking.map((m) => ({ ...m, predictedPct: visorPredicted[m.still.id] }))}
                    activeRefId={refStill?.id ?? null}
                    onUseRef={setRefStill}
                    lutSettings={lutSettings}
                    onLutSettingsChange={(patch) => setLutSettings((s) => ({ ...s, ...patch }))}
                    printLutStatus={visorPrintLutStatus}
                  />
                }
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                config={config}
                surroundColor={surroundColor}
                watermark={watermark}
                similarityReport={similarityReport}
                refIntelligence={refIntelligence}
                refComparison={refComparison}
                postLutScore={postLutScore}
                lutSettings={lutSettings}
                previewLutActive={previewLutActive}
                lutCompareMode={lutCompareMode}
                externalLutName={externalLut?.name ?? null}
                externalLutStrength={externalLutStrength}
                hasRoi={Boolean(roi)}
                galleryRefCount={galleryRefs.length}
                davinciLutDir={davinciLutDir}
                outputWidth={exportLayout.canvasW}
                outputHeight={exportLayout.canvasH}
                canExport={canExport}
                isExporting={isExporting}
                videoProgress={videoProgress}
                videoBrandIntro={videoBrandIntro}
                onVideoBrandIntroChange={setVideoBrandIntro}
                onChange={updateConfig}
                onSurroundChange={setSurroundColor}
                onLutSettingsChange={(patch) => setLutSettings((prev) => ({ ...prev, ...patch }))}
                onTogglePreviewLut={setPreviewLutActive}
                onLutCompareModeChange={setLutCompareMode}
                onLoadExternalLut={handleLoadExternalLut}
                onClearExternalLut={() => setExternalLut(null)}
                onExternalLutStrengthChange={setExternalLutStrength}
                onClearRoi={() => setRoi(null)}
                onPickDaVinciLutDir={handlePickDaVinciLutDir}
                onResetConfig={() => {
                  setConfig(DEFAULT_CONFIG);
                  showToast({ message: 'Ajustes restablecidos.', type: 'info' }, 2000);
                }}
                onBrowseWatermark={handleBrowseWatermark}
                onClearWatermark={() => setWatermark(null)}
                onExport={handleExport}
                onCopyClipboard={handleCopyClipboard}
                onExportVideoWipe={handleExportVideoWipe}
                onExportLut={handleExportLut}
                onOpenPowerGrade={() => setWorkspaceView('powergrade')}
                onExportClientReport={handleExportClientReport}
                onExportReferenceJson={handleExportReferenceJson}
                wideGamutSource={isConvertibleWideGamut(refStill?.iccGamut) ? refStill!.iccGamut : null}
                wideGamutConvertActive={convertWideGamutRef}
                wideGamutOutOfGamutPct={convertedRefBundle?.outOfGamutPct ?? null}
                onToggleWideGamutConvert={setConvertWideGamutRef}
                resolveConnected={Boolean(resolveStatus?.connected)}
                isVerifyingResolve={isVerifyingResolve}
                closedLoopReport={closedLoopReport}
                onVerifyInResolve={window.electronAPI?.exportDaVinciCurrentFrame ? handleVerifyInResolve : undefined}
              />
            )}
          </>
        )}
      </main>

      {/* INTENZA Brand Startup Splash (98 KB DarkFire reveal, skippable) */}
      {showSplash && <IntenzaSplashOverlay onFinish={() => setShowSplash(false)} />}

      {/* First-run / Re-openable Onboarding Configuration Wizard */}
      {!showSplash && showOnboardingModal && (
        <OnboardingWizardModal
          initialPrefs={onboardingPrefs}
          licenseStatus={licenseStatus}
          onActivateLicense={handleActivateLicenseCode}
          onDeactivateLicense={handleDeactivateLicenseCode}
          onComplete={handleCompleteOnboarding}
          onSkip={handleSkipOnboarding}
        />
      )}

      {/* Offline Ed25519 License & Activation Modal */}
      {showLicenseModal && (
        <LicenseModal
          licenseStatus={licenseStatus}
          onActivateLicense={handleActivateLicenseCode}
          onDeactivateLicense={handleDeactivateLicenseCode}
          onReopenOnboarding={() => setShowOnboardingModal(true)}
          onClose={() => setShowLicenseModal(false)}
        />
      )}

      {/* INTENZA Branded Progress Loader (49 KB Isotipo loop) for heavy async tasks */}
      {(timelineProgress || isApplyingTimeline || isBatchExporting || videoProgress !== null) && (
        <IntenzaBrandLoader
          label={
            isApplyingTimeline
              ? 'Aplicando correcciones a Timeline (nuevas versiones)…'
              : timelineProgress
                ? `Leyendo Timeline de Resolve (${timelineProgress.done}/${timelineProgress.total || '…'})`
                : videoProgress !== null
                  ? `Grabando Video Wipe (${videoProgress}%)`
                  : 'Procesando exportación de lote…'
          }
          sublabel="INTENZA Color · Flujo no destructivo"
          onCancel={isApplyingTimeline ? handleCancelTimelineApply : undefined}
        />
      )}

      {/* Quick Name Modal for saving LUT directly into DaVinci IGUALAR */}
      {pendingLutSave && (
        <div
          className="modal-backdrop"
          onClick={() => setPendingLutSave(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setPendingLutSave(null);
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <span>Guardar LUT 3D en DaVinci Resolve</span>
              <button className="btn btn-ghost btn-icon" onClick={() => setPendingLutSave(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="field-row">
                <span className="field-label-row">Nombre de la LUT</span>
                <div className="lut-name-input-wrap">
                  <input
                    type="text"
                    className="text-input"
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    value={pendingLutSave.fileName}
                    onChange={(e) => setPendingLutSave({ ...pendingLutSave, fileName: e.target.value })}
                    onKeyDown={async (e) => {
                      if (e.key === 'Enter' && pendingLutSave.fileName.trim()) {
                        const data = pendingLutSave;
                        setPendingLutSave(null);
                        await executeSaveCubeLut(data.fileName, data.content, true, data.label);
                      } else if (e.key === 'Escape') {
                        setPendingLutSave(null);
                      }
                    }}
                  />
                  <span className="lut-ext-pill">.cube</span>
                </div>
              </div>
              <div className="davinci-lut-dir-box">
                <div className="field-label-row">
                  <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>Carpeta destino</span>
                  <button
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '1px 6px', fontSize: 10 }}
                    onClick={handlePickDaVinciLutDir}
                  >
                    Cambiar
                  </button>
                </div>
                <div className="davinci-lut-dir-path" title={davinciLutDir || ''}>
                  {davinciLutDir}
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-sm"
                onClick={async () => {
                  const data = pendingLutSave;
                  setPendingLutSave(null);
                  await executeSaveCubeLut(data.fileName, data.content, false, data.label);
                }}
              >
                Otra carpeta...
              </button>
              <div style={{ display: 'flex', gap: 6 }}>
                <button className="btn btn-sm" onClick={() => setPendingLutSave(null)}>
                  Cancelar
                </button>
                <button
                  className="btn btn-primary btn-sm"
                  disabled={!pendingLutSave.fileName.trim()}
                  onClick={async () => {
                    const data = pendingLutSave;
                    setPendingLutSave(null);
                    await executeSaveCubeLut(data.fileName, data.content, true, data.label);
                  }}
                >
                  <Download size={13} />
                  Guardar LUT
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PasteAttributesModal
        open={showBatchSelectivePaste}
        packet={sharedClipboard}
        target={{ mediaType: 'batch', inputSpace: 'rec709' }}
        targetLabel={
          selectedBatchClipId
            ? batchClips.find((c) => c.id === selectedBatchClipId)?.name ?? 'Clip seleccionado'
            : `Todo el lote (${batchClips.length} clips)`
        }
        onClose={() => setShowBatchSelectivePaste(false)}
        onConfirm={(sel) => {
          const ids = selectedBatchClipId
            ? [selectedBatchClipId]
            : batchClips.map((c) => c.id);
          handleBatchPasteToTargets(ids, sel);
        }}
      />

      <ShortcutsModal open={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} />

      {toast && (
        <div className={`toast ${toast.type}`}>
          <span>{toast.message}</span>
          {toast.filePath && window.electronAPI && (
            <button
              className="btn btn-sm"
              onClick={() => window.electronAPI?.showInFolder(toast.filePath!)}
            >
              <FolderOpen size={12} />
              Mostrar
            </button>
          )}
        </div>
      )}
    </div>
  );
}
