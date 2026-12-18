import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Crop,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  Palette,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { ColorSimilarityReport } from '../engine/colorSimilarity';
import { LutMatchSettings } from '../engine/lutGenerator';
import {
  ReferenceComparisonSummary,
  ReferenceIntelligenceProfile,
} from '../engine/referenceIntelligence';
import type { ConvertibleWideGamut } from '../engine/gamutConversion';
import type { ResolveClosedLoopReport } from '../engine/closedLoopVerify';
import { DEFAULT_CHROMATIC_SEPARATION } from '../engine/semanticColorEngine';

interface SimilarityPanelProps {
  report: ColorSimilarityReport | null;
  refIntelligence?: ReferenceIntelligenceProfile | null;
  refComparison?: ReferenceComparisonSummary | null;
  postLutScore: number | null;
  lutSettings: LutMatchSettings;
  previewLutActive: boolean;
  lutCompareMode: 'ref-vs-lut' | 'orig-vs-lut';
  externalLutName: string | null;
  externalLutStrength: number;
  hasRoi: boolean;
  galleryRefCount: number;
  davinciLutDir: string | null;
  showInExport: boolean;
  onToggleExport: (val: boolean) => void;
  onLutSettingsChange: (patch: Partial<LutMatchSettings>) => void;
  onTogglePreviewLut: (val: boolean) => void;
  onLutCompareModeChange: (mode: 'ref-vs-lut' | 'orig-vs-lut') => void;
  onLoadExternalLut: () => void;
  onClearExternalLut: () => void;
  onExternalLutStrengthChange: (val: number) => void;
  onClearRoi: () => void;
  onPickDaVinciLutDir: () => void;
  onExportLut: (directToDaVinci?: boolean) => void;
  onOpenPowerGrade: () => void;
  onExportClientReport?: () => void;
  onExportReferenceJson?: () => void;
  wideGamutSource?: ConvertibleWideGamut | null;
  wideGamutConvertActive?: boolean;
  wideGamutOutOfGamutPct?: number | null;
  onToggleWideGamutConvert?: (enabled: boolean) => void;
  resolveConnected?: boolean;
  isVerifyingResolve?: boolean;
  closedLoopReport?: ResolveClosedLoopReport | null;
  onVerifyInResolve?: () => void;
}

function scoreColor(score: number): string {
  if (score >= 82) return '#7DBB91';
  if (score >= 66) return '#FDC500';
  return '#F04424';
}

/** Eases the displayed score toward `target` so changes read as motion, not a jump. */
function useCountUp(target: number, ms = 600): number {
  const [v, setV] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target) return;
    const t0 = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const k = Math.min(1, (now - t0) / ms);
      const cur = start + (target - start) * (1 - Math.pow(1 - k, 3));
      from.current = cur;
      setV(cur);
      if (k < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return Math.round(v);
}

function buildAreaPath(bins: number[], w: number, h: number, maxVal: number): string {
  if (bins.length === 0) return '';
  const step = w / (bins.length - 1);
  let d = `M 0 ${h}`;
  for (let i = 0; i < bins.length; i++) {
    d += ` L ${(i * step).toFixed(1)} ${(h - (bins[i] / maxVal) * (h - 4)).toFixed(1)}`;
  }
  return `${d} L ${w} ${h} Z`;
}

function buildLinePath(bins: number[], w: number, h: number, maxVal: number): string {
  if (bins.length === 0) return '';
  const step = w / (bins.length - 1);
  return bins
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * step).toFixed(1)} ${(h - (v / maxVal) * (h - 4)).toFixed(1)}`)
    .join(' ');
}

export const SimilarityPanel: React.FC<SimilarityPanelProps> = ({
  report,
  refIntelligence,
  refComparison,
  postLutScore,
  lutSettings,
  previewLutActive,
  lutCompareMode,
  externalLutName,
  externalLutStrength,
  hasRoi,
  galleryRefCount,
  davinciLutDir,
  showInExport,
  onToggleExport,
  onLutSettingsChange,
  onTogglePreviewLut,
  onLutCompareModeChange,
  onLoadExternalLut,
  onClearExternalLut,
  onExternalLutStrengthChange,
  onClearRoi,
  onPickDaVinciLutDir,
  onExportLut,
  onOpenPowerGrade,
  onExportClientReport,
  onExportReferenceJson,
  wideGamutSource = null,
  wideGamutConvertActive = false,
  wideGamutOutOfGamutPct = null,
  onToggleWideGamutConvert,
  resolveConnected = false,
  isVerifyingResolve = false,
  closedLoopReport = null,
  onVerifyInResolve,
}) => {
  const [showAdvancedLut, setShowAdvancedLut] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [showRefIntel, setShowRefIntel] = useState(false);
  const shownScore = useCountUp(report?.overall ?? 0);

  if (!report) {
    return (
      <ol className="similarity-empty-steps">
        <li data-n="01"><span><strong>Referencia</strong> — importa la imagen objetivo para analizar su ADN cromático.</span></li>
        <li data-n="02"><span><strong>Conectar Resolve / Clip</strong> — carga tu toma o conecta DaVinci Resolve Studio.</span></li>
        <li data-n="03"><span><strong>Grade & Métricas</strong> — genera el LUT/PowerGrade, aplica en timeline y mide ΔE₂₀₀₀.</span></li>
      </ol>
    );
  }

  const histW = 256;
  const histH = 52;
  const maxHist = Math.max(0.001, ...report.refLumaHist, ...report.finalLumaHist);

  const metrics = [
    { label: 'Split-Toning', score: report.splitToneScore, hint: 'Neutros' },
    { label: 'Curva', score: report.toneCurveScore, hint: `N ${report.blackPointDelta >= 0 ? '+' : ''}${report.blackPointDelta}` },
    { label: 'Balance', score: report.colorBalanceScore, hint: Math.abs(report.tempDeltaB) < 2.5 ? 'Igual' : report.tempDeltaB > 0 ? 'Cálida' : 'Fría' },
    { label: 'Saturación', score: report.saturationScore, hint: `${report.saturationDeltaPct >= 0 ? '+' : ''}${report.saturationDeltaPct}%` },
    { label: 'Exposición', score: Math.round((report.exposureScore + report.contrastScore) / 2), hint: `${report.exposureDeltaL >= 0 ? '+' : ''}${report.exposureDeltaL}` },
  ];

  const zoneList = [report.zones.shadows, report.zones.midtones, report.zones.highlights];
  const sharedHues = report.hueVectors.filter((h) => h.shared);

  return (
    <>
      {/* Pure Swiss Typographic Score */}
      <div className="control-group">
        <div className="match-hero-minimal">
          <div>
            <div className="match-big-score">
              {shownScore}
              <span>%</span>
            </div>
            <div className="match-sub-meta">
              {hasRoi && (
                <button
                  className="text-link-btn"
                  style={{ marginLeft: 8, color: 'var(--accent)', fontSize: 10 }}
                  onClick={onClearRoi}
                >
                  <Crop size={9} /> ROI ×
                </button>
              )}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="match-verdict-clean">{report.verdict}</div>
          </div>
        </div>

        <div className="match-meter" aria-hidden="true">
          <i style={{ width: `${Math.max(0, Math.min(100, report.overall))}%` }} />
        </div>

        {/* Strictly separated Scientific Metrics: Chromatic ΔE2000 | Tonal | Visual */}
        {report.scientificMetrics && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 6,
              marginTop: 8,
            }}
          >
            <div
              title={`CIEDE2000 (ISO 11664-6) · Mediana: ${report.scientificMetrics.chromaticDifference.medianDeltaE2000} · P95: ${report.scientificMetrics.chromaticDifference.p95DeltaE2000} · <2 JND: ${report.scientificMetrics.chromaticDifference.pctBelowJnd2}%`}
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '5px 6px',
              }}
            >
              <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                ΔE₂₀₀₀ Color
              </div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  color:
                    report.scientificMetrics.chromaticDifference.meanDeltaE2000 <= 2.5
                      ? '#7DBB91'
                      : report.scientificMetrics.chromaticDifference.meanDeltaE2000 <= 6
                        ? '#FFC400'
                        : '#F04424',
                }}
              >
                {report.scientificMetrics.chromaticDifference.meanDeltaE2000.toFixed(2)}
              </div>
              <div style={{ fontSize: 9, color: 'var(--text-muted)' }}>
                {report.scientificMetrics.chromaticDifference.pctBelowJnd2}% &lt;2 JND
              </div>
            </div>

            <div
              title={`Similitud Tonal CIE L* · ΔL*: ${report.scientificMetrics.tonalSimilarity.meanDeltaL >= 0 ? '+' : ''}${report.scientificMetrics.tonalSimilarity.meanDeltaL} · ΔContraste: ${report.scientificMetrics.tonalSimilarity.contrastDeltaL}`}
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '5px 6px',
              }}
            >
              <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Sim. Tonal
              </div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  color: scoreColor(report.scientificMetrics.tonalSimilarity.score),
                }}
              >
                {report.scientificMetrics.tonalSimilarity.score}%
              </div>
              <div style={{ fontSize: 9, color: 'var(--text-muted)' }}>
                ΔL* {report.scientificMetrics.tonalSimilarity.meanDeltaL >= 0 ? '+' : ''}
                {report.scientificMetrics.tonalSimilarity.meanDeltaL}
              </div>
            </div>

            <div
              title={`Similitud Visual (ADN Look: ${report.gradingDnaScore}% · Correlación estructural: ${report.scientificMetrics.visualSimilarity.structuralCorrelation}%)`}
              style={{
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: '5px 6px',
              }}
            >
              <div style={{ fontSize: 9, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                Sim. Visual
              </div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  fontFamily: 'var(--font-mono)',
                  color: scoreColor(report.scientificMetrics.visualSimilarity.score),
                }}
              >
                {report.scientificMetrics.visualSimilarity.score}%
              </div>
              <div style={{ fontSize: 9, color: 'var(--text-muted)' }}>
                {report.scientificMetrics.measurementBasis === 'pixel-paired' ? 'Mismo plano' : 'Entre planos'}
              </div>
            </div>
          </div>
        )}

        {report.scientificMetrics?.skinMetrics?.detected &&
          report.scientificMetrics.skinMetrics.meanDeltaE2000 !== null && (
            <div
              data-testid="skin-deltae-strip"
              title={`Tonos de piel detectados (${report.scientificMetrics.skinMetrics.coveragePct}% del cuadro) · Δa* Verde/Magenta: ${report.scientificMetrics.skinMetrics.deltaA >= 0 ? '+' : ''}${report.scientificMetrics.skinMetrics.deltaA} · Δb* Frío/Cálido: ${report.scientificMetrics.skinMetrics.deltaB >= 0 ? '+' : ''}${report.scientificMetrics.skinMetrics.deltaB}`}
              style={{
                marginTop: 6,
                padding: '5px 8px',
                borderRadius: 6,
                border: `1px solid ${
                  report.scientificMetrics.skinMetrics.castWarning
                    ? 'rgba(240, 68, 36, 0.45)'
                    : 'rgba(125, 187, 145, 0.3)'
                }`,
                background: report.scientificMetrics.skinMetrics.castWarning
                  ? 'rgba(240, 68, 36, 0.08)'
                  : 'rgba(125, 187, 145, 0.06)',
                fontSize: 10.5,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
                  Piel ΔE₂₀₀₀ ({report.scientificMetrics.skinMetrics.coveragePct}%)
                </span>
                <strong
                  style={{
                    fontFamily: 'var(--font-mono)',
                    color:
                      report.scientificMetrics.skinMetrics.meanDeltaE2000 <= 2.5
                        ? '#7dbb91'
                        : report.scientificMetrics.skinMetrics.meanDeltaE2000 <= 4.5
                          ? '#FFC400'
                          : '#F04424',
                  }}
                >
                  {report.scientificMetrics.skinMetrics.meanDeltaE2000.toFixed(2)} · Δa*{' '}
                  {report.scientificMetrics.skinMetrics.deltaA >= 0 ? '+' : ''}
                  {report.scientificMetrics.skinMetrics.deltaA}
                </strong>
              </div>
              {report.scientificMetrics.skinMetrics.castWarning && (
                <div style={{ fontSize: 10, color: '#ffb49e' }}>
                  {report.scientificMetrics.skinMetrics.castWarning}
                </div>
              )}
            </div>
          )}

        {report.suggestions[0] && (
          <div className="match-tip-quiet">{report.suggestions[0]}</div>
        )}
      </div>

      {/* LUT 3D & PowerGrade — Clean Action Area */}
      <div className="control-group">
        <div className="field-label-row">
          <span style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
            {externalLutName ? 'LUT externa activa' : 'Previsualizar LUT 3D'}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {postLutScore !== null && (
              <span className="lut-gain-inline">
                <strong style={{ color: scoreColor(postLutScore) }}>{postLutScore}%</strong>
                {postLutScore > report.overall && (
                  <span className="lut-gain-pill">+{postLutScore - report.overall}</span>
                )}
              </span>
            )}
            <label className="switch">
              <input
                type="checkbox"
                checked={previewLutActive}
                onChange={(e) => onTogglePreviewLut(e.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>
        </div>

        {previewLutActive && (
          <div className="field-grid-2">
            <button
              className={`btn btn-sm ${lutCompareMode === 'ref-vs-lut' ? 'btn-active' : ''}`}
              onClick={() => onLutCompareModeChange('ref-vs-lut')}
            >
              Ref | +LUT
            </button>
            <button
              className={`btn btn-sm ${lutCompareMode === 'orig-vs-lut' ? 'btn-active' : ''}`}
              onClick={() => onLutCompareModeChange('orig-vs-lut')}
            >
              Clip | +LUT
            </button>
          </div>
        )}

        {externalLutName ? (
          <div className="field-row">
            <div className="field-label-row">
              <span className="still-filename" style={{ color: 'var(--accent)' }}>
                {externalLutName}
              </span>
              <button className="btn btn-ghost btn-icon" onClick={onClearExternalLut}>
                <X size={12} />
              </button>
            </div>
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={externalLutStrength}
              onChange={(e) => onExternalLutStrengthChange(parseFloat(e.target.value))}
            />
          </div>
        ) : (
          <>

            <button
              className="btn btn-primary"
              style={{ width: '100%', padding: '8px 12px' }}
              onClick={() => onExportLut(Boolean(davinciLutDir))}
            >
              <Download size={13} />
              Guardar LUT en IGUALAR
            </button>

            <button className="btn" style={{ width: '100%' }} onClick={onOpenPowerGrade}>
              <GitBranch size={13} style={{ color: 'var(--accent)' }} />
              Crear PowerGrade (DaVinci)
            </button>

            {onExportClientReport && (
              <button
                className="btn"
                style={{ width: '100%' }}
                onClick={onExportClientReport}
                title="Exportar informe comercial con imágenes, ΔE2000, similitud tonal/visual y parámetros (HTML imprimible a PDF)"
              >
                <FileText size={13} style={{ color: '#FFC400' }} />
                Reporte Cliente (.html / PDF)
              </button>
            )}

            {onVerifyInResolve && (
              <button
                className="btn"
                style={{
                  width: '100%',
                  borderColor: resolveConnected ? 'rgba(125, 187, 145, 0.4)' : undefined,
                }}
                disabled={isVerifyingResolve}
                onClick={onVerifyInResolve}
                title="Re-captura el fotograma real renderizado por DaVinci Resolve y mide ΔE2000 Antes vs. Después (Closed-Loop Verify)"
              >
                <Sparkles size={13} style={{ color: resolveConnected ? '#7DBB91' : 'var(--text-muted)' }} />
                {isVerifyingResolve ? 'Verificando en Resolve…' : 'Verificar en Resolve (ΔE₂₀₀₀ real)'}
              </button>
            )}

            {closedLoopReport && (
              <div
                style={{
                  padding: '8px 9px',
                  borderRadius: 7,
                  border: `1px solid ${closedLoopReport.improved ? 'rgba(125, 187, 145, 0.42)' : 'rgba(240, 68, 36, 0.42)'}`,
                  background: closedLoopReport.improved
                    ? 'rgba(125, 187, 145, 0.08)'
                    : 'rgba(240, 68, 36, 0.08)',
                  fontSize: 10.5,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ color: closedLoopReport.improved ? '#7DBB91' : '#ffb4a2' }}>
                    Closed-Loop Resolve
                  </strong>
                  <span style={{ fontSize: 9.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                    {closedLoopReport.resolveVersion || 'Versión activa'}
                  </span>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr auto 1fr',
                    gap: 4,
                    alignItems: 'center',
                    fontFamily: 'var(--font-mono)',
                    fontSize: 10.5,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 8.5, color: 'var(--text-muted)' }}>ANTES</div>
                    <div>ΔE {closedLoopReport.beforeDeltaE2000.toFixed(2)}</div>
                    <div style={{ fontSize: 9.5, color: 'var(--text-muted)' }}>{closedLoopReport.beforeVisualScore}%</div>
                  </div>
                  <div style={{ color: '#FFC400', fontWeight: 700 }}>→</div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 8.5, color: 'var(--text-muted)' }}>RESOLVE REAL</div>
                    <div style={{ color: closedLoopReport.afterDeltaE2000 <= 2.5 ? '#7DBB91' : '#FFC400', fontWeight: 700 }}>
                      ΔE {closedLoopReport.afterDeltaE2000.toFixed(2)}
                    </div>
                    <div style={{ fontSize: 9.5, color: '#7DBB91' }}>
                      {closedLoopReport.afterVisualScore}% (
                      {closedLoopReport.deltaEImprovement >= 0 ? '−' : '+'}
                      {Math.abs(closedLoopReport.deltaEImprovement).toFixed(2)} ΔE)
                    </div>
                  </div>
                </div>
                <div style={{ fontSize: 9.5, color: 'var(--text-secondary)', lineHeight: 1.3 }}>
                  {closedLoopReport.verdict}
                </div>
              </div>
            )}


            <button className="accordion-toggle" onClick={() => setShowAdvancedLut((v) => !v)}>
              {showAdvancedLut ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <span>Ajuste fino ({lutSettings.cubeSize}³)</span>
            </button>

            {showAdvancedLut && (
              <div className="accordion-body">
            <div className="field-grid-3">
              <button
                className="btn btn-sm"
                onClick={() =>
                  onLutSettingsChange({
                    strength: 0.9,
                    lumaWeight: 0.12,
                    colorMatrixWeight: 0.95,
                    splitToneWeight: 0.9,
                    hueTrimWeight: 0.75,
                    skinProtection: 0.75,
                  })
                }
              >
                Solo Color
              </button>
              <button
                className="btn btn-sm"
                onClick={() =>
                  onLutSettingsChange({
                    strength: 0.85,
                    lumaWeight: 0.6,
                    colorMatrixWeight: 0.9,
                    splitToneWeight: 0.85,
                    hueTrimWeight: 0.65,
                    skinProtection: 0.7,
                  })
                }
              >
                Equilibrado
              </button>
              <button
                className="btn btn-sm"
                onClick={() =>
                  onLutSettingsChange({
                    strength: 0.65,
                    lumaWeight: 0.3,
                    colorMatrixWeight: 0.8,
                    splitToneWeight: 0.8,
                    hueTrimWeight: 0.5,
                    skinProtection: 0.85,
                  })
                }
              >
                Sutil
              </button>
            </div>
            <div className="text-action-row">
              <button className="text-link-btn" onClick={onLoadExternalLut}>
                <FileCode2 size={12} /> Probar .cube
              </button>
              <button className="text-link-btn" onClick={onPickDaVinciLutDir}>
                <FolderOpen size={12} /> Carpeta LUT
              </button>
            </div>
                {galleryRefCount > 1 && (
                  <div className="field-grid-2">
                    <button
                      className={`btn btn-sm ${!lutSettings.useAllGalleryRefs ? 'btn-active' : ''}`}
                      onClick={() => onLutSettingsChange({ useAllGalleryRefs: false })}
                    >
                      Ref activa
                    </button>
                    <button
                      className={`btn btn-sm ${lutSettings.useAllGalleryRefs ? 'btn-active' : ''}`}
                      onClick={() => onLutSettingsChange({ useAllGalleryRefs: true })}
                    >
                      <Sparkles size={11} /> Maestro ({galleryRefCount})
                    </button>
                  </div>
                )}

                {[
                  { k: 'strength' as const, l: 'Intensidad', min: 0.15 },
                  { k: 'lumaWeight' as const, l: 'Curva / Luma', min: 0 },
                  { k: 'colorMatrixWeight' as const, l: 'Matriz Color', min: 0 },
                  { k: 'splitToneWeight' as const, l: 'Split-Toning', min: 0 },
                  { k: 'hueTrimWeight' as const, l: '6 Matices', min: 0 },
                  { k: 'skinProtection' as const, l: 'Protección Piel', min: 0 },
                ].map((s) => (
                  <div className="field-row" key={s.k}>
                    <div className="field-label-row">
                      <span>{s.l}</span>
                      <span className="field-val">{Math.round(lutSettings[s.k] * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={s.min}
                      max={1}
                      step={0.05}
                      value={lutSettings[s.k]}
                      onChange={(e) => onLutSettingsChange({ [s.k]: parseFloat(e.target.value) })}
                    />
                  </div>
                ))}

                {(() => {
                  const sep = { ...DEFAULT_CHROMATIC_SEPARATION, ...(lutSettings.chromaticSeparation ?? {}) };
                  return (
                    <>
                      <div className="field-row">
                        <div className="field-label-row">
                          <span>Sombras limpias (calidez máx.)</span>
                          <span className="field-val">{Math.round(sep.maxShadowWarmB * 1000)}</span>
                        </div>
                        <input
                          type="range"
                          min={2}
                          max={22}
                          step={1}
                          value={Math.round(sep.maxShadowWarmB * 1000)}
                          onChange={(e) =>
                            onLutSettingsChange({
                              chromaticSeparation: { ...sep, maxShadowWarmB: Number(e.target.value) / 1000 },
                            })
                          }
                        />
                      </div>
                      <div className="field-row">
                        <div className="field-label-row">
                          <span>Límite giro verdes</span>
                          <span className="field-val">±{Math.round(sep.maxVegetationHueShiftDeg)}°</span>
                        </div>
                        <input
                          type="range"
                          min={4}
                          max={24}
                          step={1}
                          value={Math.round(sep.maxVegetationHueShiftDeg)}
                          onChange={(e) =>
                            onLutSettingsChange({
                              chromaticSeparation: { ...sep, maxVegetationHueShiftDeg: Number(e.target.value) },
                            })
                          }
                        />
                      </div>
                      <div className="field-row">
                        <div className="field-label-row">
                          <span>Riqueza tierra / madera</span>
                          <span className="field-val">{Math.round((sep.earthRichness ?? 0.22) * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round((sep.earthRichness ?? 0.22) * 100)}
                          onChange={(e) => {
                            const v = Number(e.target.value) / 100;
                            onLutSettingsChange({
                              chromaticSeparation: {
                                ...sep,
                                earthRichness: v,
                                subtractiveDensity: +(0.20 + v * 0.40).toFixed(2),
                              },
                            });
                          }}
                        />
                      </div>
                    </>
                  );
                })()}

                <div className="field-grid-2">
                  <select
                    className="select-input"
                    value={lutSettings.cubeSize}
                    onChange={(e) =>
                      onLutSettingsChange({ cubeSize: parseInt(e.target.value, 10) as 33 | 65 })
                    }
                  >
                    <option value={33}>33³ Estándar</option>
                    <option value={65}>65³ Mastering</option>
                  </select>
                  <select
                    className="select-input"
                    value={lutSettings.smoothPasses}
                    onChange={(e) =>
                      onLutSettingsChange({ smoothPasses: parseInt(e.target.value, 10) })
                    }
                  >
                    <option value={0}>Suavizado Off</option>
                    <option value={1}>Suavizado 1x</option>
                    <option value={2}>Suavizado 2x</option>
                  </select>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Reference Intelligence — Deterministic Color Forensics & Palette */}
      {refIntelligence && (
        <div className="control-group">
          <button className="accordion-toggle" onClick={() => setShowRefIntel((v) => !v)}>
            {showRefIntel ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Palette size={11} style={{ color: '#FFC400' }} />
            <span>
              Reference Intelligence · {refIntelligence.temperature.estimatedKelvin}K
            </span>
          </button>

          {/* Always-visible compact 6-color palette strip */}
          <div
            style={{
              display: 'flex',
              height: 12,
              borderRadius: 4,
              overflow: 'hidden',
              border: '1px solid var(--border)',
              marginTop: 4,
            }}
            title="Paleta perceptual determinista (CIE Lab k-means++)"
          >
            {refIntelligence.palette.map((sw) => (
              <div
                key={sw.hex + sw.role}
                style={{
                  flex: Math.max(8, sw.coveragePct),
                  backgroundColor: sw.hex,
                }}
                title={`${sw.hex.toUpperCase()} · ${sw.role} (${sw.coveragePct}%)`}
              />
            ))}
          </div>

          {showRefIntel && (
            <div className="accordion-body" style={{ gap: 8 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 6,
                  fontSize: 10,
                  color: 'var(--text-secondary)',
                }}
              >
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>CCT / Tinte: </span>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {refIntelligence.temperature.estimatedKelvin}K
                  </strong>{' '}
                  ({refIntelligence.temperature.warmthLabel})
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>Clave tonal: </span>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {refIntelligence.tonal.keyLabel}
                  </strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>Rango L*: </span>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {refIntelligence.tonal.p2L}–{refIntelligence.tonal.p98L} ({refIntelligence.tonal.dynamicRangeL})
                  </strong>
                </div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>Saturación: </span>
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {refIntelligence.saturation.styleLabel}
                  </strong>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {refIntelligence.palette.map((sw) => (
                  <span
                    key={sw.hex + sw.coveragePct}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 5px',
                      borderRadius: 4,
                      border: '1px solid var(--border)',
                      fontSize: 9.5,
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 2,
                        backgroundColor: sw.hex,
                        display: 'inline-block',
                      }}
                    />
                    {sw.hex.toUpperCase()} · {sw.coveragePct}%
                  </span>
                ))}
              </div>

              <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.4 }}>
                <div>
                  <strong>Sombras:</strong> {refIntelligence.zones.shadows.castLabel} ·{' '}
                  <strong>Medios:</strong> {refIntelligence.zones.midtones.castLabel} ·{' '}
                  <strong>Altas:</strong> {refIntelligence.zones.highlights.castLabel}
                </div>
                <div>
                  <strong>Perfil ICC / Espacio:</strong> {refIntelligence.iccProfileLabel}
                </div>
                {refIntelligence.iccGamutWarning && (
                  <div
                    style={{
                      marginTop: 4,
                      padding: '5px 7px',
                      borderRadius: 5,
                      background: 'rgba(240, 68, 36, 0.12)',
                      border: '1px solid rgba(240, 68, 36, 0.35)',
                      color: '#ffb4a2',
                    }}
                  >
                    <div>{refIntelligence.iccGamutWarning}</div>
                  </div>
                )}
                {wideGamutSource && onToggleWideGamutConvert && (
                  <div
                    style={{
                      marginTop: 6,
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: `1px solid ${wideGamutConvertActive ? 'rgba(125, 187, 145, 0.45)' : 'rgba(255, 196, 0, 0.32)'}`,
                      background: wideGamutConvertActive
                        ? 'rgba(125, 187, 145, 0.08)'
                        : 'rgba(255, 196, 0, 0.06)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div className="field-label-row" style={{ margin: 0 }}>
                      <span style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: 10 }}>
                        Convertir {wideGamutSource} → sRGB/Rec.709 D65
                      </span>
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={wideGamutConvertActive}
                          onChange={(e) => onToggleWideGamutConvert(e.target.checked)}
                        />
                        <span className="switch-track" />
                      </label>
                    </div>
                    <div style={{ fontSize: 9.5, color: 'var(--text-muted)', lineHeight: 1.3 }}>
                      {wideGamutConvertActive
                        ? `Matriz CIE/Bradford D65 activa${wideGamutOutOfGamutPct !== null ? ` · ${wideGamutOutOfGamutPct}% píxeles fuera de gamut mapeados preservando luminancia.` : '.'}`
                        : 'Activa esta conversión matricial para evitar sobre-saturación al igualar referencias de iPhone/MacBook en gama amplia.'}
                    </div>
                  </div>
                )}
              </div>

              {refComparison && (
                <div
                  style={{
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid rgba(255, 196, 0, 0.25)',
                    background: 'rgba(255, 196, 0, 0.05)',
                    fontSize: 10,
                  }}
                >
                  <div style={{ fontWeight: 600, color: '#FFC400', marginBottom: 2 }}>
                    Comparación entre referencias ({refComparison.compatibilityScore}% compat.)
                  </div>
                  <div style={{ color: 'var(--text-secondary)' }}>
                    ΔCCT: {refComparison.kelvinDelta >= 0 ? '+' : ''}{refComparison.kelvinDelta}K ·
                    ΔContraste: {refComparison.contrastDeltaL >= 0 ? '+' : ''}{refComparison.contrastDeltaL} L* ·
                    ΔE₂₀₀₀ Paleta: {refComparison.paletteMeanDeltaE2000}
                  </div>
                </div>
              )}

              {onExportReferenceJson && (
                <button
                  className="btn btn-sm"
                  style={{ width: '100%' }}
                  onClick={onExportReferenceJson}
                >
                  <Download size={11} />
                  Guardar análisis Reference Intelligence (.json)
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Collapsible Full Technical Telemetry */}
      <div className="control-group">
        <button className="accordion-toggle" onClick={() => setShowDetails((v) => !v)}>
          {showDetails ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <span>Detalles técnicos</span>
        </button>

        {showDetails && (
          <div className="accordion-body">
            <div className="metric-list">
              {metrics.map((m) => (
                <div className="metric-item" key={m.label}>
                  <div className="metric-top">
                    <span className="metric-label">{m.label}</span>
                    <span className="metric-right">
                      <span className="metric-hint">{m.hint}</span>
                      <strong className="metric-pct" style={{ color: scoreColor(m.score) }}>
                        {m.score}%
                      </strong>
                    </span>
                  </div>
                  <div className="metric-bar-bg">
                    <div
                      className="metric-bar-fill"
                      style={{ width: `${m.score}%`, backgroundColor: scoreColor(m.score) }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="dna-grid">
              <div className="dna-row">
                <span className="dna-tag">REFERENCIA</span>
                <span>{report.refLook.splitToneLabel} · {report.refLook.contrastStyle}</span>
              </div>
              <div className="dna-row">
                <span className="dna-tag final">FINAL</span>
                <span>{report.finalLook.splitToneLabel} · {report.finalLook.contrastStyle}</span>
              </div>
            </div>

            {report.skinToneMatch.detected && (
              <div className="zone-row">
                <div className="zone-swatches">
                  <span className="zone-swatch" style={{ backgroundColor: report.skinToneMatch.refHex }} />
                  <span className="zone-swatch" style={{ backgroundColor: report.skinToneMatch.finalHex }} />
                </div>
                <div className="zone-info">
                  <div className="zone-name">
                    <User size={10} style={{ marginRight: 4 }} />
                    Piel ({report.skinToneMatch.similarity}%)
                  </div>
                  <div className="zone-sub" style={{ fontFamily: 'var(--font-sans)' }}>
                    {report.skinToneMatch.note}
                  </div>
                </div>
              </div>
            )}

            <div className="zone-list">
              {zoneList.map((z) => (
                <div className="zone-row" key={z.label}>
                  <div className="zone-swatches">
                    <span className="zone-swatch" style={{ backgroundColor: z.refHex }} />
                    <span className="zone-swatch" style={{ backgroundColor: z.finalHex }} />
                  </div>
                  <div className="zone-info">
                    <div className="zone-name">{z.label}</div>
                    <div className="zone-sub">{z.tintNote} · ΔE {z.deltaE}</div>
                  </div>
                  <div className="zone-pct" style={{ color: scoreColor(z.similarity) }}>
                    {z.similarity}%
                  </div>
                </div>
              ))}
            </div>

            {sharedHues.length > 0 && (
              <div className="hue-grid">
                {sharedHues.map((hv) => (
                  <div className="hue-chip" key={hv.id}>
                    <div className="hue-chip-top">
                      <span className="hue-dot" style={{ backgroundColor: hv.swatchHex }} />
                      <span className="hue-label">{hv.label}</span>
                      <strong className="metric-pct" style={{ color: scoreColor(hv.similarity) }}>
                        {hv.similarity}%
                      </strong>
                    </div>
                    <div className="hue-chip-sub">
                      {hv.hueShiftDeg >= 0 ? `+${hv.hueShiftDeg}°` : `${hv.hueShiftDeg}°`} ·{' '}
                      {hv.satDiffPct >= 0 ? `+${hv.satDiffPct}%` : `${hv.satDiffPct}%`}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="hist-box">
              <svg width="100%" viewBox={`0 0 ${histW} ${histH}`} preserveAspectRatio="none">
                <path d={buildAreaPath(report.finalLumaHist, histW, histH, maxHist)} fill="rgba(255, 196, 0, 0.2)" />
                <path d={buildLinePath(report.finalLumaHist, histW, histH, maxHist)} fill="none" stroke="#FFC400" strokeWidth="1.4" />
                <path d={buildLinePath(report.refLumaHist, histW, histH, maxHist)} fill="none" stroke="#888" strokeWidth="1.3" strokeDasharray="3 2" />
              </svg>
            </div>

            {report.scientificMetrics && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 10, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between' }}>
                  <span>Mapa regional 3×3 (ΔE₂₀₀₀)</span>
                  <span>P95: {report.scientificMetrics.chromaticDifference.p95DeltaE2000} · Máx: {report.scientificMetrics.chromaticDifference.maxDeltaE2000}</span>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 4,
                  }}
                >
                  {report.scientificMetrics.regionalGrid3x3.map((cell) => {
                    const cellCol =
                      cell.meanDeltaE2000 <= 2.0
                        ? 'rgba(125, 187, 145, 0.16)'
                        : cell.meanDeltaE2000 <= 5.0
                          ? 'rgba(255, 196, 0, 0.16)'
                          : 'rgba(240, 68, 36, 0.18)';
                    return (
                      <div
                        key={cell.label}
                        title={`${cell.label}: ΔE2000 = ${cell.meanDeltaE2000}, ΔL* = ${cell.deltaL >= 0 ? '+' : ''}${cell.deltaL}`}
                        style={{
                          background: cellCol,
                          border: '1px solid var(--border)',
                          borderRadius: 4,
                          padding: '4px 5px',
                          textAlign: 'center',
                          fontSize: 9.5,
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        <div style={{ color: 'var(--text-muted)', fontSize: 8 }}>{cell.label}</div>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                          {cell.meanDeltaE2000.toFixed(1)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div style={{ fontSize: 9.5, color: 'var(--text-muted)', lineHeight: 1.35 }}>
                  {report.scientificMetrics.visualSimilarity.note}
                </div>
              </div>
            )}

            <div className="field-label-row">
              <span>Mostrar % en imagen exportada</span>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={showInExport}
                  onChange={(e) => onToggleExport(e.target.checked)}
                />
                <span className="switch-track" />
              </label>
            </div>
          </div>
        )}
      </div>
    </>
  );
};
