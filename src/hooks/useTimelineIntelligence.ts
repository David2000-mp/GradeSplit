import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LoadedStill, TimelineFrameItem } from '../types';
import { BatchClipMatch, BatchMatchSummary } from '../engine/batchMatcher';
import { computeColorSimilarity } from '../engine/colorSimilarity';
import {
  BatchBeforeSnapshot,
  BatchClosedLoopReport,
  buildBatchClosedLoopReport,
  snapshotBatchBefore,
} from '../engine/batchClosedLoop';
import { loadStillFromBytes } from '../engine/imageLoader';
import {
  LutMatchSettings,
} from '../engine/lutGenerator';
import {
  generateMatchCubeLutAsync,
  yieldToUiFrame,
} from '../engine/workers/batchLutAsync';
import {
  detectCameraFromFilename,
  InputColorSpaceId,
  WorkingColorSpaceId,
} from '../engine/colorSpaceEngine';
import {
  buildDaVinciLiveBridgeRequest,
  buildPowerGradeBlueprint,
  DEFAULT_PRIMARY_ADJUST,
  PowerGradeConfig,
} from '../engine/powerGradeEngine';
import { DEFAULT_TONE_CURVE } from '../components/ToneCurveEditor';
import { DEFAULT_SIX_COLOR_HUES } from '../components/HueVectorsMini';
import { DEFAULT_FILM_TEXTURE } from '../engine/webglLutRenderer';
import {
  clearTimelineOperationRun,
  createTimelineOperationRun,
  finalizeTimelineRun,
  getPendingEntries,
  loadTimelineOperationRun,
  saveTimelineOperationRun,
  summarizeTimelineRun,
  TimelineOperationRun,
  updateTimelineEntry,
} from '../engine/timelineOperationLog';

export type TimelineApplyMode = 'lut' | 'modular13';

export interface PgCandidate {
  label: string;
  album: string;
  score: number;
  drxPath: string;
}

interface ToastPayload {
  message: string;
  type: 'info' | 'success' | 'error';
  filePath?: string;
}

interface UseTimelineIntelligenceParams {
  batchRefs: LoadedStill[];
  batchSummary: BatchMatchSummary;
  lutSettings: LutMatchSettings;
  timelineNameFallback: string;
  timelineReadingRef: React.MutableRefObject<boolean>;
  setBatchClips: React.Dispatch<React.SetStateAction<LoadedStill[]>>;
  showToast: (toast: ToastPayload, durationMs?: number) => void;
}

export function resolveTimelineClipInputSpace(
  clipName: string,
  filePath?: string | null,
  hasExistingGrade = false
): { inputSpace: InputColorSpaceId; workingSpace: WorkingColorSpaceId; detectedCamera: string | null; detected: boolean } {
  // If the clip is already graded in Resolve, treat timeline frame as Rec.709 display to avoid double-CST!
  if (hasExistingGrade) {
    return { inputSpace: 'rec709', workingSpace: 'rec709', detectedCamera: null, detected: false };
  }
  const probe = `${filePath ?? ''} ${clipName}`.trim();
  const det = detectCameraFromFilename(probe);
  if (det && det.detectedInputSpace !== 'rec709') {
    return {
      inputSpace: det.detectedInputSpace,
      workingSpace: 'dwg',
      detectedCamera: det.detectedCamera,
      detected: true,
    };
  }
  return { inputSpace: 'rec709', workingSpace: 'rec709', detectedCamera: null, detected: false };
}

function cameraBrandOf(text: string): string | null {
  const s = text.toLowerCase();
  if (/\bdji|d-?log\b/.test(s)) return 'dji';
  if (/\bsony|s-?log|fx[369]|a7[sr]/.test(s)) return 'sony';
  if (/\barri|logc|alexa/.test(s)) return 'arri';
  if (/\bred|r3d|ipp2/.test(s)) return 'red';
  if (/\bcanon|c-?log/.test(s)) return 'canon';
  if (/\bblackmagic|braw|bmpcc|pocket/.test(s)) return 'bmd';
  if (/\bpanasonic|v-?log|gh[567]|s5/.test(s)) return 'panasonic';
  if (/\bfuji|f-?log/.test(s)) return 'fuji';
  if (/\biphone|apple\s*log/.test(s)) return 'apple';
  return null;
}

export function useTimelineIntelligence({
  batchRefs,
  batchSummary,
  lutSettings,
  timelineNameFallback,
  timelineReadingRef,
  setBatchClips,
  showToast,
}: UseTimelineIntelligenceParams) {
  const [timelineInfo, setTimelineInfo] = useState<Record<string, TimelineFrameItem>>({});
  const [timelineProgress, setTimelineProgress] = useState<{ done: number; total: number } | null>(null);
  const [excludedClipIds, setExcludedClipIds] = useState<Record<string, boolean>>({});
  const [timelineRun, setTimelineRun] = useState<TimelineOperationRun | null>(() =>
    loadTimelineOperationRun()
  );
  const [isApplyingTimeline, setIsApplyingTimeline] = useState(false);
  const [timelineApplyMode, setTimelineApplyMode] = useState<TimelineApplyMode>('lut');
  const cancelTimelineApplyRef = useRef(false);
  const [batchVerify, setBatchVerify] = useState<BatchClosedLoopReport | null>(null);
  const [isVerifyingBatch, setIsVerifyingBatch] = useState(false);
  // the "Antes" frozen when the grade is applied, so later changes to the reference set cannot move it
  const [beforeSnapshot, setBeforeSnapshot] = useState<BatchBeforeSnapshot | null>(null);

  const [powerGrades, setPowerGrades] = useState<
    Array<{ still: LoadedStill; label: string; album: string; drxPath: string | null }>
  >([]);
  const [readingPowerGrades, setReadingPowerGrades] = useState(false);
  const [pgRanking, setPgRanking] = useState<Record<string, PgCandidate[]>>({});

  const toggleExcludeClip = useCallback((clipId: string) => {
    setExcludedClipIds((prev) => {
      const next = { ...prev };
      if (next[clipId]) delete next[clipId];
      else next[clipId] = true;
      return next;
    });
  }, []);

  const handleReadTimeline = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.readTimelineFrames || timelineProgress) return;
    setTimelineProgress({ done: 0, total: 0 });
    timelineReadingRef.current = true;
    const loaded: LoadedStill[] = [];
    const info: Record<string, TimelineFrameItem> = {};
    let failed = 0;
    try {
      let total = Infinity;
      for (let start = 0; start < total; start += 6) {
        const res = await api.readTimelineFrames(start, 6);
        if (!res.ok) {
          showToast({
            message: res.connected
              ? res.error ?? 'Resolve no devolvió la línea de tiempo.'
              : 'DaVinci Resolve no está abierto o no responde.',
            type: 'error',
          });
          break;
        }
        total = res.total ?? 0;
        for (const it of res.items ?? []) {
          if (!it.bytes) {
            failed++;
            continue;
          }
          const still = {
            ...(await loadStillFromBytes({
              bytes: it.bytes,
              name: `${(it.name ?? 'Clip').replace(/\.[^.]+$/, '')} @ ${it.timecode ?? ''}.png`,
            })),
            format: 'RESOLVE_TIMELINE',
          };
          const { bytes: _b, ...meta } = it;
          info[still.id] = meta;
          loaded.push(still);
        }
        setTimelineProgress({ done: Math.min(total, start + 6), total });
      }
      if (loaded.length) {
        setTimelineInfo(info);
        setBatchVerify(null);
        setBeforeSnapshot(null); // clip ids are new after a read
        setBatchClips(loaded);
        showToast(
          {
            message: `${loaded.length} clips leídos de Resolve${failed ? ` (${failed} sin cuadro)` : ''}. El cabezal volvió a su sitio.`,
            type: failed ? 'info' : 'success',
          },
          4000
        );
      }
    } catch (err) {
      showToast({
        message: err instanceof Error ? err.message : 'No se pudo leer la línea de tiempo.',
        type: 'error',
      });
    } finally {
      timelineReadingRef.current = false;
      setTimelineProgress(null);
    }
  }, [timelineProgress, timelineReadingRef, setBatchClips, showToast]);

  const handleReadPowerGrades = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.listDaVinciPowerGrades) return;
    setReadingPowerGrades(true);
    try {
      const res = await api.listDaVinciPowerGrades();
      if (!res.ok) {
        showToast({
          message: res.connected
            ? res.error ?? 'Resolve no devolvió los PowerGrades.'
            : 'DaVinci Resolve no está abierto o no responde.',
          type: 'error',
        });
        return;
      }
      const list: Array<{ still: LoadedStill; label: string; album: string; drxPath: string | null }> = [];
      for (const pg of res.powergrades ?? []) {
        if (!pg.bytes || !pg.drxPath) continue;
        list.push({
          still: await loadStillFromBytes({ bytes: pg.bytes, name: `${pg.label}.png` }),
          label: pg.label,
          album: pg.album,
          drxPath: pg.drxPath,
        });
      }
      setPowerGrades(list);
      const skipped = (res.powergrades?.length ?? 0) - list.length;
      showToast(
        {
          message: `${list.length} PowerGrades leídos${skipped ? ` (${skipped} sin imagen, no se pueden comparar)` : ''}.`,
          type: 'success',
        },
        4000
      );
    } finally {
      setReadingPowerGrades(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!powerGrades.length || !batchRefs.length) {
      setPgRanking({});
      return;
    }
    let cancelled = false;
    const out: Record<string, PgCandidate[]> = {};
    const pairs = batchRefs.flatMap((r) => powerGrades.map((pg) => [r, pg] as const));
    let k = 0;
    const step = () => {
      if (cancelled) return;
      const t0 = performance.now();
      while (k < pairs.length && performance.now() - t0 < 12) {
        const [ref, pg] = pairs[k++];
        const score = computeColorSimilarity(ref, pg.still).overall;
        (out[ref.id] ??= []).push({ label: pg.label, album: pg.album, score, drxPath: pg.drxPath! });
      }
      if (k < pairs.length) window.setTimeout(step, 0);
      else {
        for (const id in out) out[id].sort((a, b) => b.score - a.score);
        setPgRanking(out);
      }
    };
    step();
    return () => {
      cancelled = true;
    };
  }, [powerGrades, batchRefs]);

  const pgSuggestions = useMemo(() => {
    const out: Record<string, PgCandidate> = {};
    for (const m of batchSummary.items) {
      const tl = timelineInfo[m.clip.id];
      const clipBrand = cameraBrandOf(`${tl?.filePath ?? ''} ${tl?.name ?? ''} ${m.clip.name}`);
      const pick = (pgRanking[m.bestRef.id] ?? []).find((c) => {
        const b = cameraBrandOf(`${c.album} ${c.label}`);
        return !b || !clipBrand || b === clipBrand;
      });
      if (pick) out[m.clip.id] = pick;
    }
    return out;
  }, [batchSummary.items, timelineInfo, pgRanking]);

  const handleApplyPowerGrade = useCallback(
    async (match: BatchClipMatch) => {
      const item = timelineInfo[match.clip.id];
      const pg = pgSuggestions[match.clip.id];
      if (!item?.uniqueId || !pg || !window.electronAPI?.applyPowerGradeToItem) return;
      const res = await window.electronAPI.applyPowerGradeToItem({
        itemId: item.uniqueId,
        drxPath: pg.drxPath,
        versionName: `GS_PG_${pg.label}`,
      });
      showToast(
        res.ok
          ? {
              message: `"${pg.label}" aplicado a ${res.clipName ?? 'el clip'} en la versión ${res.activeVersion}. Tu grade sigue en "${res.previousVersion ?? 'la versión anterior'}".`,
              type: 'success',
            }
          : { message: res.error ?? 'Resolve no aplicó el PowerGrade.', type: 'error' },
        6000
      );
    },
    [timelineInfo, pgSuggestions, showToast]
  );

  const handleApplyTimelineSafe = useCallback(
    async (resumeOnly = false, overrideMode?: TimelineApplyMode) => {
      if (isApplyingTimeline) return;
      const api = window.electronAPI;
      const mode = overrideMode ?? timelineApplyMode;
      if (
        !api?.applyPowerGradeToItem &&
        !api?.applyLutToTimelineItem &&
        !api?.applyModularGradeToTimelineItem
      ) {
        showToast({
          message: 'Conecta DaVinci Resolve Studio para aplicar correcciones a la línea de tiempo.',
          type: 'info',
        });
        return;
      }

      const matchByClipId = new Map(batchSummary.items.map((it) => [it.clip.id, it]));

      let run: TimelineOperationRun;
      if (resumeOnly && timelineRun) {
        run = timelineRun;
      } else {
        setBeforeSnapshot(snapshotBatchBefore(batchSummary.items));
        setBatchVerify(null);
        run = createTimelineOperationRun({
          timelineName: timelineNameFallback,
          clips: batchSummary.items.map((item) => ({
            clipId: item.clip.id,
            resolveItemId: timelineInfo[item.clip.id]?.uniqueId ?? null,
            clipName: item.clip.name,
            refName: item.bestRef.name,
            excluded: Boolean(excludedClipIds[item.clip.id]),
          })),
        });
      }

      const pending = getPendingEntries(run);
      if (pending.length === 0) {
        showToast({ message: 'No quedan clips pendientes en este registro de timeline.', type: 'info' });
        return;
      }

      cancelTimelineApplyRef.current = false;
      setIsApplyingTimeline(true);
      setTimelineRun(run);
      saveTimelineOperationRun(run);

      try {
        for (const entry of pending) {
          if (cancelTimelineApplyRef.current) break;
          if (excludedClipIds[entry.clipId]) {
            run = updateTimelineEntry(run, entry.clipId, { status: 'excluded' });
            setTimelineRun(run);
            saveTimelineOperationRun(run);
            continue;
          }
          if (!entry.resolveItemId) {
            run = updateTimelineEntry(run, entry.clipId, {
              status: 'failed',
              error: 'Clip no proviene de lectura de timeline de Resolve',
            });
            setTimelineRun(run);
            saveTimelineOperationRun(run);
            continue;
          }

          const pg = pgSuggestions[entry.clipId];
          const matchItem = matchByClipId.get(entry.clipId);
          let res: {
            ok: boolean;
            previousVersion?: string | null;
            activeVersion?: string;
            error?: string | null;
          };
          let targetVersion = 'INTENZA_Match';

          if (mode === 'modular13' && matchItem && api.applyModularGradeToTimelineItem) {
            await yieldToUiFrame();
            const tlMeta = timelineInfo[entry.clipId];
            const clipSpace = resolveTimelineClipInputSpace(
              tlMeta?.name || entry.clipName,
              tlMeta?.filePath,
              Boolean(tlMeta?.hasGrade)
            );
            const safeClip = entry.clipName
              .replace(/\.[^.]+$/, '')
              .replace(/[^a-zA-Z0-9_\-]+/g, '_')
              .slice(0, 20);
            const gradeName = `INTENZA_13N_${safeClip}`;
            targetVersion = `INTENZA_13N_${safeClip.slice(0, 12)}`;
            const pgConfig: PowerGradeConfig = {
              name: gradeName,
              sourceMode: 'reference',
              direction: 'match-final-to-ref',
              inputSpace: clipSpace.inputSpace,
              workingSpace: clipSpace.workingSpace,
              exportCubeSize: lutSettings.cubeSize === 65 ? 65 : 33,
              customCstLutItem: null,
              customCstLut: null,
              lookLutItem: null,
              lookLut: null,
              lookLutIntensity: 0,
              refMatchStrength: Math.min(1, Math.max(0.1, lutSettings.strength)),
              primary: { ...DEFAULT_PRIMARY_ADJUST },
              toneCurve: DEFAULT_TONE_CURVE,
              sixColorHues: DEFAULT_SIX_COLOR_HUES,
              filmTexture: DEFAULT_FILM_TEXTURE,
              disabledNodes: {},
            };
            const blueprint = buildPowerGradeBlueprint({
              config: pgConfig,
              clipStill: matchItem.clip,
              refStill: matchItem.bestRef,
            });
            const bridgeReq = buildDaVinciLiveBridgeRequest({
              blueprint,
              config: pgConfig,
              baseLutSettings: lutSettings,
              mode: 'send_modular',
              gradeName,
              versionName: targetVersion,
              albumName: 'INTENZA_TIMELINE',
              savePowerGrade: false,
            });

            res = await api.applyModularGradeToTimelineItem({
              itemId: entry.resolveItemId,
              gradeName,
              versionName: targetVersion,
              nodes: bridgeReq.nodes,
              filesToWrite: bridgeReq.filesToWrite,
            });
          } else if (pg?.drxPath && api.applyPowerGradeToItem) {
            targetVersion = `INTENZA_${pg.label.replace(/[^a-zA-Z0-9_\-]+/g, '_').slice(0, 20)}`;
            res = await api.applyPowerGradeToItem({
              itemId: entry.resolveItemId,
              drxPath: pg.drxPath,
              versionName: targetVersion,
            });
          } else if (matchItem && api.applyLutToTimelineItem) {
            const safeClip = entry.clipName
              .replace(/\.[^.]+$/, '')
              .replace(/[^a-zA-Z0-9_\-]+/g, '_')
              .slice(0, 24);
            const lutName = `INTENZA_${safeClip}_${lutSettings.cubeSize}c`;
            targetVersion = `INTENZA_LUT_${safeClip.slice(0, 12)}`;
            const cubeText = await generateMatchCubeLutAsync(
              matchItem.clip,
              [matchItem.bestRef],
              lutName,
              lutSettings
            );
            res = await api.applyLutToTimelineItem({
              itemId: entry.resolveItemId,
              lutName,
              cubeText,
              versionName: targetVersion,
              nodeLabel: 'INTENZA_MATCH',
            });
          } else {
            res = { ok: false, error: 'Sin clip emparejado o API de timeline no disponible.' };
          }

          run = updateTimelineEntry(run, entry.clipId, {
            status: res.ok ? 'applied' : 'failed',
            previousVersion: res.previousVersion ?? null,
            createdVersion: res.activeVersion ?? targetVersion,
            error: res.ok ? null : res.error ?? 'Error al aplicar en Resolve',
          });
          setTimelineRun(run);
          saveTimelineOperationRun(run);
        }

        const finalRun = finalizeTimelineRun(run, cancelTimelineApplyRef.current);
        setTimelineRun(finalRun);
        saveTimelineOperationRun(finalRun);
        const st = summarizeTimelineRun(finalRun);
        showToast(
          {
            message: cancelTimelineApplyRef.current
              ? `Envío pausado: ${st.applied} aplicados, ${st.pending + st.failed} pendientes (puedes reanudar).`
              : `Timeline actualizada (${mode === 'modular13' ? '13 nodos editables' : 'LUT 3D'}) sin sobrescribir originales: ${st.applied} aplicados, ${st.excluded} excluidos, ${st.failed} omitidos.`,
            type: st.applied > 0 ? 'success' : 'info',
          },
          7000
        );
      } finally {
        setIsApplyingTimeline(false);
      }
    },
    [
      isApplyingTimeline,
      timelineApplyMode,
      timelineRun,
      timelineNameFallback,
      batchSummary.items,
      timelineInfo,
      excludedClipIds,
      pgSuggestions,
      lutSettings,
      showToast,
    ]
  );

  const handleCancelTimelineApply = useCallback(() => {
    cancelTimelineApplyRef.current = true;
  }, []);

  const clearTimelineRun = useCallback(() => {
    clearTimelineOperationRun();
    setTimelineRun(null);
  }, []);

  /** Closed-Loop por lote: re-lee de Resolve el cuadro YA gradeado de cada clip y mide ΔE₂₀₀₀ real contra su referencia. */
  const handleVerifyBatchClosedLoop = useCallback(async () => {
    const api = window.electronAPI;
    if (!api?.readTimelineFrames || isVerifyingBatch || timelineProgress) return;
    const idByUnique = new Map<string, string>();
    for (const it of batchSummary.items) {
      const uid = timelineInfo[it.clip.id]?.uniqueId;
      if (uid) idByUnique.set(uid, it.clip.id);
    }
    if (idByUnique.size === 0) {
      showToast({ message: 'Primero pulsa "Leer timeline": sin los clips de Resolve no hay con qué verificar.', type: 'info' });
      return;
    }
    setIsVerifyingBatch(true);
    timelineReadingRef.current = true; // the playhead jumps clip to clip: "Seguir" must not capture these frames
    const afterByClipId = new Map<string, LoadedStill>();
    try {
      let total = Infinity;
      for (let start = 0; start < total; start += 6) {
        const res = await api.readTimelineFrames(start, 6);
        if (!res.ok) {
          showToast({ message: res.error ?? 'Resolve no devolvió la línea de tiempo.', type: 'error' });
          return;
        }
        total = res.total ?? 0;
        for (const it of res.items ?? []) {
          const clipId = it.uniqueId ? idByUnique.get(it.uniqueId) : undefined;
          if (!clipId || !it.bytes) continue;
          afterByClipId.set(clipId, await loadStillFromBytes({ bytes: it.bytes, name: `${it.name ?? 'Clip'}_after.png` }));
        }
      }
      const report = buildBatchClosedLoopReport({
        items: batchSummary.items,
        afterByClipId,
        excludedClipIds,
        beforeSnapshot,
        refs: batchRefs,
      });
      setBatchVerify(report);
      showToast(
        {
          message: report.measured
            ? `Lote verificado: ΔE₂₀₀₀ ${report.avgBeforeDeltaE2000} → ${report.avgAfterDeltaE2000} (${report.improved} mejoran, ${report.regressed} empeoran, ${report.unmeasured} sin medir)${report.frozenCount < report.rows.length ? ' · sin foto del Antes al aplicar: se usó el valor actual' : ''}`
            : 'Resolve no devolvió ningún cuadro de los clips leídos: nada que medir.',
          type: report.measured && report.regressed === 0 ? 'success' : 'info',
        },
        7000
      );
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'No se pudo verificar el lote.', type: 'error' });
    } finally {
      timelineReadingRef.current = false;
      setIsVerifyingBatch(false);
    }
  }, [isVerifyingBatch, timelineProgress, batchSummary.items, batchRefs, beforeSnapshot, timelineInfo, excludedClipIds, timelineReadingRef, showToast]);

  const resetTimelineInfo = useCallback(() => {
    setTimelineInfo({});
    setBatchVerify(null); // a new timeline read invalidates the old Before→After numbers
    setBeforeSnapshot(null);
  }, []);

  return {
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
    toggleExcludeClip,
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
  };
}
