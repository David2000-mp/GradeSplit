import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Ban,
  CheckCircle2,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  Film,
  FileText,
  FolderOutput,
  FolderPlus,
  LayoutGrid,
  Layers,
  Redo2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  XCircle,
} from 'lucide-react';
import { LoadedStill, TimelineFrameItem } from '../types';
import { BatchClipMatch, BatchMatchSummary } from '../engine/batchMatcher';
import type { BatchClosedLoopReport } from '../engine/batchClosedLoop';
import type { GradeAdjustmentPacket } from '../engine/gradeClipboard';
import { auditTimelineNodeConsistency } from '../engine/nodeStructureAudit';
import {
  TimelineOperationRun,
  summarizeTimelineRun,
} from '../engine/timelineOperationLog';
import { isConvertibleWideGamut } from '../engine/gamutConversion';

interface BatchMatchViewProps {
  clientRefs: LoadedStill[];
  clips: LoadedStill[];
  summary: BatchMatchSummary;
  progress?: number | null; // 0..1 while pairing runs in the background
  activeRefId?: string;
  activeFinalId?: string;
  isBatchExporting?: boolean;
  onAddClientRefs: (files: File[]) => void;
  onAddClips: (files: File[]) => void;
  onRemoveClientRef: (id: string) => void;
  onRemoveClip: (id: string) => void;
  onClearClientRefs: () => void;
  onClearClips: () => void;
  onInspectPair: (match: BatchClipMatch, enableLutPreview: boolean) => void;
  onExportClipLut: (match: BatchClipMatch) => void;
  onExportAllLutsToDaVinci: (onlyPriority: boolean) => void;
  onExportMasterLut: () => void;
  onExportBatchReport: () => void;
  onExportTimelineHtmlReport?: () => void;
  onExportContactSheet: () => void;
  onExportBatchComparisons: () => void;
  timelineInfo?: Record<string, TimelineFrameItem>;
  timelineProgress?: { done: number; total: number } | null;
  onReadTimeline?: () => void;
  powerGradeCount?: number;
  readingPowerGrades?: boolean;
  onReadPowerGrades?: () => void;
  /** by clip id */
  pgSuggestions?: Record<string, { label: string; album: string; score: number }>;
  onApplyPowerGrade?: (match: BatchClipMatch) => void;
  selectedClipId?: string | null;
  onSelectClip?: (clipId: string) => void;
  pastedGradesByClip?: Record<string, GradeAdjustmentPacket>;
  hasClipboard?: boolean;
  canUndoBatch?: boolean;
  canRedoBatch?: boolean;
  onUndoBatch?: () => void;
  onRedoBatch?: () => void;
  onCopyClipGrade?: (clipId: string) => void;
  onPasteToClip?: (clipId: string) => void;
  onPasteToAllClips?: () => void;
  /** Timeline Intelligence: per-clip exclusion & safe non-destructive multi-clip apply */
  excludedClipIds?: Record<string, boolean>;
  onToggleExcludeClip?: (clipId: string) => void;
  timelineRun?: TimelineOperationRun | null;
  isApplyingTimeline?: boolean;
  timelineApplyMode?: 'lut' | 'modular13';
  onTimelineApplyModeChange?: (mode: 'lut' | 'modular13') => void;
  onApplyTimelineSafe?: (resumeOnly?: boolean) => void;
  onCancelTimelineApply?: () => void;
  onClearTimelineRun?: () => void;
  batchVerify?: BatchClosedLoopReport | null;
  isVerifyingBatch?: boolean;
  onVerifyBatch?: () => void;
  convertBatchWideGamut?: boolean;
  onToggleConvertBatchWideGamut?: (enabled: boolean) => void;
}

type SortMode = 'worst-first' | 'best-first' | 'original';

function scoreColor(score: number): string {
  if (score >= 80) return '#5cb874';
  if (score >= 65) return '#FF6A00';
  return '#d9534f';
}

export const BatchMatchView: React.FC<BatchMatchViewProps> = ({
  clientRefs,
  clips,
  summary,
  progress = null,
  activeRefId,
  activeFinalId,
  isBatchExporting,
  onAddClientRefs,
  onAddClips,
  onRemoveClientRef,
  onRemoveClip,
  onClearClientRefs,
  onClearClips,
  onInspectPair,
  onExportClipLut,
  onExportAllLutsToDaVinci,
  onExportMasterLut,
  onExportBatchReport,
  onExportTimelineHtmlReport,
  onExportContactSheet,
  onExportBatchComparisons,
  timelineInfo = {},
  timelineProgress = null,
  onReadTimeline,
  powerGradeCount = 0,
  readingPowerGrades = false,
  onReadPowerGrades,
  pgSuggestions = {},
  onApplyPowerGrade,
  selectedClipId = null,
  onSelectClip,
  pastedGradesByClip = {},
  hasClipboard = false,
  canUndoBatch = false,
  canRedoBatch = false,
  onUndoBatch,
  onRedoBatch,
  onCopyClipGrade,
  onPasteToClip,
  onPasteToAllClips,
  excludedClipIds = {},
  onToggleExcludeClip,
  timelineRun = null,
  isApplyingTimeline = false,
  timelineApplyMode = 'lut',
  onTimelineApplyModeChange,
  onApplyTimelineSafe,
  onCancelTimelineApply,
  onClearTimelineRun,
  batchVerify = null,
  isVerifyingBatch = false,
  onVerifyBatch,
  convertBatchWideGamut = false,
  onToggleConvertBatchWideGamut,
}) => {
  const [sortMode, setSortMode] = useState<SortMode>('worst-first');
  const [dragRefOver, setDragRefOver] = useState(false);
  const [dragClipOver, setDragClipOver] = useState(false);

  const refsInputRef = useRef<HTMLInputElement>(null);
  const clipsInputRef = useRef<HTMLInputElement>(null);

  const timelineItemsList = useMemo(() => Object.values(timelineInfo), [timelineInfo]);
  const timelineAudit = useMemo(
    () => auditTimelineNodeConsistency(timelineItemsList),
    [timelineItemsList]
  );
  const excludedCount = useMemo(
    () => summary.items.filter((it) => Boolean(excludedClipIds[it.clip.id])).length,
    [summary.items, excludedClipIds]
  );
  const activeRunSummary = useMemo(
    () => (timelineRun ? summarizeTimelineRun(timelineRun) : null),
    [timelineRun]
  );

  const wideGamutRefCount = useMemo(
    () =>
      clientRefs.filter(
        (r) => isConvertibleWideGamut(r.iccGamut) || Boolean(r.iccGamutConvertedFrom)
      ).length,
    [clientRefs]
  );

  const sortedItems = useMemo(() => {
    const arr = [...summary.items];
    if (sortMode === 'worst-first') {
      arr.sort((a, b) => a.bestReport.overall - b.bestReport.overall);
    } else if (sortMode === 'best-first') {
      arr.sort((a, b) => b.bestReport.overall - a.bestReport.overall);
    }
    return arr;
  }, [summary.items, sortMode]);

  return (
    <div className="batch-stage">
      {/* Hidden unlimited multi-file pickers */}
      <input
        ref={refsInputRef}
        type="file"
        accept="image/*,.tif,.tiff"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length) onAddClientRefs(files);
          e.target.value = '';
        }}
      />
      <input
        ref={clipsInputRef}
        type="file"
        accept="image/*,.tif,.tiff"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length) onAddClips(files);
          e.target.value = '';
        }}
      />

      {/* Top Dual Batch Dropzones */}
      <div className="batch-loaders-grid">
        {/* Bucket 1: Client References */}
        <div
          className={`batch-bucket ${dragRefOver ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragRefOver(true);
          }}
          onDragLeave={() => setDragRefOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragRefOver(false);
            const files = Array.from(e.dataTransfer.files);
            if (files.length) onAddClientRefs(files);
          }}
        >
          <div className="batch-bucket-head">
            <div className="batch-bucket-title">
              <span className="still-dot ref" />
              <span>1. Referencias del Cliente</span>
              <span className="badge-format">{clientRefs.length}</span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="btn btn-sm"
                onClick={() => refsInputRef.current?.click()}
              >
                <FolderPlus size={12} />
                Cargar refs
              </button>
              {wideGamutRefCount > 0 && onToggleConvertBatchWideGamut && (
                <button
                  className={`btn btn-sm ${convertBatchWideGamut ? 'btn-active' : ''}`}
                  style={{
                    fontSize: 10.5,
                    borderColor: convertBatchWideGamut
                      ? 'rgba(125, 187, 145, 0.55)'
                      : 'rgba(255, 196, 0, 0.45)',
                  }}
                  onClick={() => onToggleConvertBatchWideGamut(!convertBatchWideGamut)}
                  title="Convierte referencias Wide-Gamut (Display P3 / Adobe RGB / Rec.2020) a sRGB / Rec.709 D65 antes de emparejar el lote"
                >
                  {convertBatchWideGamut
                    ? `Gamut → 709 (${wideGamutRefCount})`
                    : `Normalizar P3/Wide (${wideGamutRefCount})`}
                </button>
              )}
              {onReadPowerGrades && (
                <button
                  className="btn btn-sm"
                  onClick={onReadPowerGrades}
                  disabled={readingPowerGrades}
                  title="Lee los PowerGrades de la galería de Resolve y busca el más parecido a cada referencia"
                >
                  <Layers size={12} />
                  {readingPowerGrades ? 'Leyendo…' : powerGradeCount ? `PowerGrades · ${powerGradeCount}` : 'PowerGrades'}
                </button>
              )}
              {clientRefs.length > 0 && (
                <button
                  className="btn btn-ghost btn-icon"
                  onClick={onClearClientRefs}
                  title="Vaciar referencias del cliente"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </div>

          {clientRefs.length === 0 ? (
            <div
              className="batch-bucket-empty"
              onClick={() => refsInputRef.current?.click()}
            >
              <Upload size={18} />
              <span>Arrastra o selecciona las referencias del cliente (1 o varias)</span>
            </div>
          ) : (
            <div className="batch-strip">
              {clientRefs.map((ref) => (
                <div className="batch-mini-card" key={ref.id} title={ref.name}>
                  <img src={ref.thumbUrl} alt={ref.name} />
                  <span className="batch-mini-label">{ref.name.replace(/\.[^.]+$/, '')}</span>
                  <button
                    className="batch-mini-del"
                    onClick={() => onRemoveClientRef(ref.id)}
                    title="Quitar"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Bucket 2: User's Graded Clips / Stills */}
        <div
          className={`batch-bucket ${dragClipOver ? 'drag-over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragClipOver(true);
          }}
          onDragLeave={() => setDragClipOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragClipOver(false);
            const files = Array.from(e.dataTransfer.files);
            if (files.length) onAddClips(files);
          }}
        >
          <div className="batch-bucket-head">
            <div className="batch-bucket-title">
              <span className="still-dot final" />
              <span>2. Mis Stills / Versiones de Clips</span>
              <span className="badge-format">{clips.length}</span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {onVerifyBatch && Object.keys(timelineInfo).length > 0 && (
                <button
                  className="btn btn-sm"
                  onClick={onVerifyBatch}
                  disabled={isVerifyingBatch || Boolean(timelineProgress)}
                  title="Closed-Loop: vuelve a leer de Resolve cada clip ya gradeado y mide el ΔE₂₀₀₀ real contra su referencia (Antes → Después). Mueve el cabezal y lo devuelve."
                >
                  <Film size={12} />
                  {isVerifyingBatch ? 'Verificando…' : 'Verificar lote'}
                </button>
              )}
              {onReadTimeline && (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={onReadTimeline}
                  disabled={Boolean(timelineProgress)}
                  title="Trae un cuadro de cada clip de la línea de tiempo de Resolve, tal como se ve con su grade. Mueve el cabezal y lo devuelve a su sitio."
                >
                  <Film size={12} />
                  {timelineProgress
                    ? `Leyendo ${timelineProgress.done}/${timelineProgress.total || '…'}`
                    : 'Leer timeline'}
                </button>
              )}
              <button
                className="btn btn-sm"
                onClick={() => clipsInputRef.current?.click()}
              >
                <FolderPlus size={12} />
                Cargar clips
              </button>
              {clips.length > 0 && (
                <button
                  className="btn btn-ghost btn-icon"
                  onClick={onClearClips}
                  title="Vaciar mis clips"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </div>

          {clips.length === 0 ? (
            <div
              className="batch-bucket-empty"
              onClick={() => clipsInputRef.current?.click()}
            >
              <Upload size={18} />
              <span>Arrastra o selecciona todos tus stills de etalonaje (sin límite)</span>
            </div>
          ) : (
            <div className="batch-strip">
              {clips.map((cl) => (
                <div className="batch-mini-card" key={cl.id} title={cl.name}>
                  <img src={cl.thumbUrl} alt={cl.name} />
                  <span className="batch-mini-label">{cl.name.replace(/\.[^.]+$/, '')}</span>
                  <button
                    className="batch-mini-del"
                    onClick={() => onRemoveClip(cl.id)}
                    title="Quitar"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Summary KPI Bar & Batch Exports */}
      {summary.items.length > 0 ? (
        <>
          <div className="batch-kpi-bar">
            <div className="batch-kpis">
              <div className="batch-kpi">
                <span className="batch-kpi-label">Match Promedio</span>
                <strong
                  className="batch-kpi-val"
                  style={{ color: scoreColor(summary.avgBestMatch) }}
                >
                  {summary.avgBestMatch}%
                </strong>
              </div>
              <div className="batch-kpi">
                <span className="batch-kpi-label">Listos (≥80%)</span>
                <strong className="batch-kpi-val" style={{ color: '#5cb874' }}>
                  {summary.readyCount}
                </strong>
              </div>
              <div className="batch-kpi">
                <span className="batch-kpi-label">Por afinar (65–79%)</span>
                <strong className="batch-kpi-val" style={{ color: '#FF6A00' }}>
                  {summary.refineCount}
                </strong>
              </div>
              <div className="batch-kpi">
                <span className="batch-kpi-label">Prioritarios (&lt;65%)</span>
                <strong className="batch-kpi-val" style={{ color: '#d9534f' }}>
                  {summary.priorityCount}
                </strong>
              </div>
            </div>

            <div className="batch-actions">
              <select
                className="select-input"
                style={{ width: 'auto', fontSize: 11.5, padding: '5px 8px' }}
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as SortMode)}
              >
                <option value="worst-first">Prioritarios primero (menor %)</option>
                <option value="best-first">Mejor parecido primero</option>
                <option value="original">Orden de carga</option>
              </select>

              <button
                className="btn btn-sm"
                onClick={onExportContactSheet}
                disabled={isBatchExporting}
                title="Genera una lámina Lookbook / Contact Sheet (.png) con todas las tomas y sus % de Match"
              >
                <LayoutGrid size={13} />
                Lookbook
              </button>

              <button
                className="btn btn-sm"
                onClick={onExportBatchComparisons}
                disabled={isBatchExporting}
                title="Exporta en una carpeta todas las comparativas emparejadas junto a sus tarjetas *_Coincidencia.png"
              >
                <FolderOutput size={13} />
                {isBatchExporting ? 'Exportando...' : 'Exportar Lote'}
              </button>

              {onUndoBatch && (
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={!canUndoBatch}
                  onClick={onUndoBatch}
                  title="Deshacer en Lote (Ctrl+Z)"
                >
                  <Undo2 size={13} />
                </button>
              )}

              {onRedoBatch && (
                <button
                  className="btn btn-sm btn-ghost"
                  disabled={!canRedoBatch}
                  onClick={onRedoBatch}
                  title="Rehacer en Lote (Ctrl+Shift+Z)"
                >
                  <Redo2 size={13} />
                </button>
              )}

              {onPasteToAllClips && hasClipboard && (
                <button
                  className="btn btn-sm"
                  onClick={onPasteToAllClips}
                  title="Pegar los ajustes copiados a todos los clips del lote (Ctrl+V)"
                >
                  <ClipboardPaste size={13} />
                  Pegar a todo el lote
                </button>
              )}

              <button
                className="btn btn-sm"
                onClick={onExportBatchReport}
                title="Exporta una tabla completa (.txt) con todos los clips y receta para DaVinci"
              >
                <FileText size={13} />
                .txt
              </button>

              {onExportTimelineHtmlReport && (
                <button
                  className="btn btn-sm"
                  onClick={onExportTimelineHtmlReport}
                  title="Exportar Reporte Ejecutivo de Cliente de toda la timeline (.html imprimible a PDF)"
                >
                  <FileText size={13} style={{ color: '#FFC400' }} />
                  Reporte Cliente
                </button>
              )}

              <button
                className="btn btn-sm"
                onClick={() => onExportAllLutsToDaVinci(false)}
                disabled={isBatchExporting}
                title="Guarda de una sola vez las LUTs .cube de todos los clips directo en tu carpeta IGUALAR de DaVinci"
              >
                <Download size={13} />
                Todas LUTs → IGUALAR
              </button>

              <button
                className="btn btn-sm btn-primary"
                onClick={onExportMasterLut}
                disabled={isBatchExporting}
                title="Genera una LUT 3D Maestra (.cube) fusionando todos tus clips hacia todas las referencias del cliente"
              >
                <Layers size={13} />
                LUT Maestra
              </button>

              {onApplyTimelineSafe && timelineItemsList.length > 0 && (
                <>
                  {onTimelineApplyModeChange && !isApplyingTimeline && (
                    <select
                      className="select-input"
                      style={{ height: 28, fontSize: 11, padding: '0 8px', width: 'auto' }}
                      value={timelineApplyMode}
                      onChange={(e) => onTimelineApplyModeChange(e.target.value as 'lut' | 'modular13')}
                      title="Elige cómo aplicar en cada clip de la timeline (siempre en versión nueva)"
                    >
                      <option value="lut">LUT 3D rápida (1 nodo)</option>
                      <option value="modular13">Propuesta editable (13 nodos .drx)</option>
                    </select>
                  )}
                  {isApplyingTimeline ? (
                    <button
                      className="btn btn-sm"
                      style={{ borderColor: '#F04424', color: '#F04424' }}
                      onClick={onCancelTimelineApply}
                      title="Detener la aplicación en timeline tras el clip actual (puedes reanudar después)"
                    >
                      <XCircle size={13} />
                      Cancelar envío
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm"
                      style={{ borderColor: '#FFC400', color: '#FFC400' }}
                      onClick={() => onApplyTimelineSafe(false)}
                      disabled={isBatchExporting || summary.items.length - excludedCount <= 0}
                      title={
                        timelineApplyMode === 'modular13'
                          ? 'Aplica la estructura editable de 13 nodos (.drx) creando SIEMPRE una nueva versión por clip'
                          : 'Aplica LUT 3D en DaVinci Resolve creando SIEMPRE una nueva versión por clip (respeta clips excluidos y nunca sobrescribe originales)'
                      }
                    >
                      <Send size={13} />
                      Aplicar Timeline ({summary.items.length - excludedCount})
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Read-Only Timeline Node Consistency Audit & Operation Log Recovery Strip */}
          {(timelineAudit.totalClips > 0 || activeRunSummary) && (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '7px 12px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border)',
                fontSize: 11,
              }}
            >
              {timelineAudit.totalClips > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Activity
                    size={13}
                    style={{
                      color:
                        timelineAudit.consistencyScore >= 85
                          ? '#7DBB91'
                          : timelineAudit.consistencyScore >= 65
                            ? '#FFC400'
                            : '#F04424',
                    }}
                  />
                  <span>
                    <strong>Auditoría Timeline (solo lectura):</strong> {timelineAudit.gradedClips}/{timelineAudit.totalClips} con grade ·
                    nodos {timelineAudit.minNodes}–{timelineAudit.maxNodes} (mediana {timelineAudit.medianNodes}) ·
                    consistencia <strong>{timelineAudit.consistencyScore}%</strong>
                  </span>
                  {excludedCount > 0 && (
                    <span style={{ color: '#FFC400', fontWeight: 600 }}>
                      · {excludedCount} excluido{excludedCount > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              )}

              {activeRunSummary && timelineRun && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <CheckCircle2 size={12} style={{ color: '#7DBB91' }} />
                  <span>
                    Registro: <strong>{activeRunSummary.applied}</strong> aplicados ·{' '}
                    {activeRunSummary.excluded} excluidos · {activeRunSummary.failed} fallidos
                    {activeRunSummary.pending > 0 ? ` · ${activeRunSummary.pending} pendientes` : ''}
                  </span>
                  {activeRunSummary.canResume && onApplyTimelineSafe && !isApplyingTimeline && (
                    <button
                      className="btn btn-sm"
                      style={{ padding: '2px 8px', fontSize: 10.5, borderColor: '#FFC400', color: '#FFC400' }}
                      onClick={() => onApplyTimelineSafe(true)}
                      title="Reanuda únicamente los clips pendientes o fallidos sin tocar los ya aplicados"
                    >
                      <RotateCcw size={11} />
                      Reanudar ({activeRunSummary.pending + activeRunSummary.failed})
                    </button>
                  )}
                  {onClearTimelineRun && !isApplyingTimeline && (
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ padding: '2px 6px', fontSize: 10 }}
                      onClick={onClearTimelineRun}
                    >
                      Limpiar log
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Auto-Matched Results List */}
          <div className="batch-results-list">
            {sortedItems.map((item) => {
              const score = item.bestReport.overall;
              const tl = timelineInfo[item.clip.id];
              const pg = pgSuggestions[item.clip.id];
              // suggest a PowerGrade only when its look is clearly closer to the reference than the clip is now
              const showPg = pg && pg.score >= 65 && pg.score >= score + 5;
              const pasted = pastedGradesByClip[item.clip.id];
              const isSelected =
                selectedClipId === item.clip.id ||
                (!selectedClipId && activeFinalId === item.clip.id && activeRefId === item.bestRef.id);
              const isExcluded = Boolean(excludedClipIds[item.clip.id]);
              return (
                <div
                  key={item.clip.id}
                  className={`batch-match-row ${isSelected ? 'selected' : ''}`}
                  style={isExcluded ? { opacity: 0.48, filter: 'grayscale(0.45)' } : undefined}
                  onClick={() => onSelectClip?.(item.clip.id)}
                >
                  {/* Pair Preview: Clip -> Best Matching Ref */}
                  <div className="batch-pair-thumbs">
                    <div className="batch-pair-item">
                      <img src={item.clip.thumbUrl} alt={item.clip.name} />
                      <span className="batch-pair-tag fin">CLIP</span>
                    </div>
                    <ArrowRight size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                    <div className="batch-pair-item">
                      <img src={item.bestRef.thumbUrl} alt={item.bestRef.name} />
                      <span className="batch-pair-tag ref">MEJOR REF</span>
                    </div>
                  </div>

                  {/* Names + Colorist Guidance */}
                  <div className="batch-row-info">
                    <div className="batch-row-titles">
                      <strong className="batch-clip-name" title={item.clip.name}>
                        {item.clip.name}
                      </strong>
                      <span className="batch-ref-link">
                        emparejado con <strong>{item.bestRef.name}</strong> · luz {item.affinityPct}%
                        {tl && !tl.hasGrade ? ' · sin grade' : ''}
                      </span>
                      {onToggleExcludeClip && (
                        <button
                          type="button"
                          className={`btn btn-sm ${isExcluded ? 'btn-active' : 'btn-ghost'}`}
                          style={{
                            padding: '1px 6px',
                            fontSize: 10,
                            color: isExcluded ? '#F04424' : 'var(--text-muted)',
                            borderColor: isExcluded ? 'rgba(240, 68, 36, 0.45)' : undefined,
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleExcludeClip(item.clip.id);
                          }}
                          title={
                            isExcluded
                              ? 'Clip excluido de operaciones de lote/timeline — clic para incluir'
                              : 'Excluir este clip de envíos masivos a timeline y exportación de LUTs'
                          }
                        >
                          <Ban size={10} />
                          {isExcluded ? 'Excluido' : 'Excluir'}
                        </button>
                      )}
                      {pasted && (
                        <span className="batch-pasted-pill" title={`Ajustes pegados desde ${pasted.sourceLabel}`}>
                          Ajustes: {pasted.sourceLabel}
                        </span>
                      )}
                      {onCopyClipGrade && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-xs"
                          onClick={(e) => {
                            e.stopPropagation();
                            onCopyClipGrade(item.clip.id);
                          }}
                          title="Copiar ajustes de este clip (Ctrl+C)"
                        >
                          <ClipboardCopy size={11} />
                        </button>
                      )}
                      {onPasteToClip && hasClipboard && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon btn-xs"
                          onClick={(e) => {
                            e.stopPropagation();
                            onPasteToClip(item.clip.id);
                          }}
                          title="Pegar ajustes copiados en este clip (Ctrl+V)"
                        >
                          <ClipboardPaste size={11} />
                        </button>
                      )}
                    </div>
                    <div className="batch-row-sub">
                      ADN Look: {item.bestReport.gradingDnaScore}% · Split {item.bestReport.splitToneScore}% · Balance{' '}
                      {item.bestReport.colorBalanceScore}% · Sat {item.bestReport.saturationScore}% · ΔE{' '}
                      {item.bestReport.meanDeltaE}
                      {(() => {
                        const v = batchVerify?.rows.find((r) => r.clipId === item.clip.id);
                        return v && v.afterDeltaE2000 !== null ? (
                          <strong style={{ color: v.status === 'regressed' ? 'var(--orange)' : '#7DBB91' }}>
                            {' '}
                            · Resolve: ΔE {v.beforeDeltaE2000.toFixed(2)} → {v.afterDeltaE2000.toFixed(2)}
                          </strong>
                        ) : null;
                      })()}
                    </div>
                    {showPg ? (
                      <div className="batch-row-tip">
                        <Layers size={11} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }} />
                        <span>
                          PowerGrade <strong>{pg.label}</strong> ({pg.album}) · {pg.score}%
                        </span>
                        {tl?.uniqueId && onApplyPowerGrade && (
                          <button
                            className="btn btn-sm"
                            onClick={() => onApplyPowerGrade(item)}
                            title="Lo aplica a este clip en una versión nueva de Resolve; tu grade actual queda en su versión"
                          >
                            Aplicar
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="batch-row-tip">
                        <Sparkles size={11} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }} />
                        <span>{item.bestReport.suggestions[0]}</span>
                      </div>
                    )}
                  </div>

                  {/* Match Score Badge */}
                  <div className="batch-row-score">
                    <div
                      className="batch-score-num"
                      style={{ color: scoreColor(score) }}
                    >
                      {score}%
                    </div>
                    <div className="batch-score-verdict">{item.bestReport.verdict}</div>
                  </div>

                  {/* Quick Actions */}
                  <div className="batch-row-btns">
                    <button
                      className="btn btn-sm"
                      onClick={() => onInspectPair(item, false)}
                      title="Abrir en el Visor Wipe y Scopes con esta referencia emparejada"
                    >
                      <Eye size={12} />
                      Comparar
                    </button>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => onInspectPair(item, true)}
                      title="Abrir en el Visor con la LUT 3D de igualación previsualizada en vivo"
                    >
                      <Layers size={12} />
                      Ver + LUT
                    </button>
                    <button
                      className="btn btn-sm"
                      onClick={() => onExportClipLut(item)}
                      title={
                        tl?.hasGrade
                          ? `LUT de salida: va en un nodo al final de tu grade y lleva ${item.clip.name} hacia ${item.bestRef.name}`
                          : `LUT 3D (.cube) para igualar ${item.clip.name} hacia ${item.bestRef.name}`
                      }
                    >
                      <Download size={12} />
                      {tl?.hasGrade ? 'LUT salida' : '.cube'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : progress != null ? (
        <div className="batch-empty-hint" role="status" aria-live="polite">
          <h3>Emparejando tomas… {Math.round(progress * 100)}%</h3>
          <div className="batch-progress">
            <div className="batch-progress-fill" style={{ transform: `scaleX(${progress})` }} />
          </div>
        </div>
      ) : (
        <div className="batch-empty-hint">
          <Sparkles size={24} style={{ color: 'var(--accent)' }} />
          <h3>Auto-Emparejamiento Inteligente por Lote</h3>
          <p>
            Carga tus <strong>Referencias del Cliente</strong> arriba a la izquierda y tus{' '}
            <strong>Stills / Versiones de Clips</strong> a la derecha. INTENZA Color analizará cada
            clip automáticamente contra todas las referencias, encontrará el par más parecido,
            ordenará qué tomas necesitan más ajuste en DaVinci y dejará lista la LUT 3D para cada una.
          </p>
        </div>
      )}
    </div>
  );
};
