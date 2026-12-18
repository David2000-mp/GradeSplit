import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AspectPreset,
  ComparisonConfig,
  LabelStyle,
  LoadedWatermark,
  MatchReportExportFormat,
  MetadataPosition,
  MetadataTheme,
  ResolutionPreset,
  WatermarkPosition,
} from '../types';
import { ColorSimilarityReport } from '../engine/colorSimilarity';
import { LutMatchSettings } from '../engine/lutGenerator';
import {
  ReferenceComparisonSummary,
  ReferenceIntelligenceProfile,
} from '../engine/referenceIntelligence';
import type { ConvertibleWideGamut } from '../engine/gamutConversion';
import type { ResolveClosedLoopReport } from '../engine/closedLoopVerify';
import type { BrandIntroPreset } from './IntenzaBrandOverlays';
import { SimilarityPanel } from './SimilarityPanel';

export type InspectorTab = 'match' | 'design' | 'export';

interface RightInspectorProps {
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  config: ComparisonConfig;
  surroundColor: string;
  watermark: LoadedWatermark | null;
  similarityReport: ColorSimilarityReport | null;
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
  outputWidth: number;
  outputHeight: number;
  canExport: boolean;
  isExporting: boolean;
  videoProgress: number | null;
  videoBrandIntro?: BrandIntroPreset;
  onVideoBrandIntroChange?: (preset: BrandIntroPreset) => void;
  onChange: (patch: Partial<ComparisonConfig>) => void;
  onSurroundChange: (color: string) => void;
  onLutSettingsChange: (patch: Partial<LutMatchSettings>) => void;
  onTogglePreviewLut: (val: boolean) => void;
  onLutCompareModeChange: (mode: 'ref-vs-lut' | 'orig-vs-lut') => void;
  onLoadExternalLut: () => void;
  onClearExternalLut: () => void;
  onExternalLutStrengthChange: (val: number) => void;
  onClearRoi: () => void;
  onPickDaVinciLutDir: () => void;
  onResetConfig: () => void;
  onBrowseWatermark: () => void;
  onClearWatermark: () => void;
  onExport: () => void;
  onCopyClipboard: () => void;
  onExportVideoWipe: () => void;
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
  matchTop?: React.ReactNode; // e.g. light-ranked references + real print, shown above the similarity panel
}

const ASPECT_OPTIONS: Array<{ value: AspectPreset; label: string }> = [
  { value: 'original', label: 'Original' },
  { value: '16:9', label: '16:9' },
  { value: '9:16', label: '9:16' },
  { value: '4:5', label: '4:5' },
  { value: '1:1', label: '1:1' },
  { value: '2.39:1', label: '2.39:1' },
];

const DIVIDER_SWATCHES = ['#ffffff', '#FFC400', '#141414', '#777777'];
const BG_SWATCHES = ['#000000', '#0e0e0e', '#1e1e1e', '#f2f2f2'];
const SURROUND_SWATCHES = [
  { color: '#0c0c0c', label: 'Negro' },
  { color: '#1b1b1b', label: 'Oscuro' },
  { color: '#2e2e2e', label: 'Gris 18%' },
];

const Toggle: React.FC<{ checked: boolean; onChange: (val: boolean) => void }> = ({
  checked,
  onChange,
}) => (
  <label className="switch">
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span className="switch-track" />
  </label>
);

export const RightInspector: React.FC<RightInspectorProps> = ({
  activeTab,
  onTabChange,
  config,
  surroundColor,
  watermark,
  similarityReport,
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
  outputWidth,
  outputHeight,
  canExport,
  isExporting,
  videoProgress,
  videoBrandIntro = 'none',
  onVideoBrandIntroChange,
  onChange,
  onSurroundChange,
  onLutSettingsChange,
  onTogglePreviewLut,
  onLutCompareModeChange,
  onLoadExternalLut,
  onClearExternalLut,
  onExternalLutStrengthChange,
  onClearRoi,
  onPickDaVinciLutDir,
  onResetConfig,
  onBrowseWatermark,
  onClearWatermark,
  onExport,
  onCopyClipboard,
  onExportVideoWipe,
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
  matchTop,
}) => {
  const [openDivider, setOpenDivider] = useState(false);
  const [openLabels, setOpenLabels] = useState(false);
  const [openSlate, setOpenSlate] = useState(false);

  const isWipeMode =
    config.mode === 'wipe-vertical' ||
    config.mode === 'wipe-horizontal' ||
    config.mode === 'wipe-diagonal';
  const isSideMode = !isWipeMode;

  return (
    <aside className="right-inspector">
      <div className="inspector-tabs">
        <button
          className={`inspector-tab ${activeTab === 'match' ? 'active' : ''}`}
          onClick={() => onTabChange('match')}
        >
          Match & LUT
        </button>
        <button
          className={`inspector-tab ${activeTab === 'design' ? 'active' : ''}`}
          onClick={() => onTabChange('design')}
        >
          Diseño
        </button>
        <button
          className={`inspector-tab ${activeTab === 'export' ? 'active' : ''}`}
          onClick={() => onTabChange('export')}
        >
          Exportar
        </button>
      </div>

      <div className="inspector-body">
        {activeTab === 'match' && matchTop}
        {activeTab === 'match' && (
          <SimilarityPanel
            report={similarityReport}
            refIntelligence={refIntelligence}
            refComparison={refComparison}
            postLutScore={postLutScore}
            lutSettings={lutSettings}
            previewLutActive={previewLutActive}
            lutCompareMode={lutCompareMode}
            externalLutName={externalLutName}
            externalLutStrength={externalLutStrength}
            hasRoi={hasRoi}
            galleryRefCount={galleryRefCount}
            davinciLutDir={davinciLutDir}
            showInExport={config.showSimilarityInExport}
            onToggleExport={(showSimilarityInExport) => onChange({ showSimilarityInExport })}
            onLutSettingsChange={onLutSettingsChange}
            onTogglePreviewLut={onTogglePreviewLut}
            onLutCompareModeChange={onLutCompareModeChange}
            onLoadExternalLut={onLoadExternalLut}
            onClearExternalLut={onClearExternalLut}
            onExternalLutStrengthChange={onExternalLutStrengthChange}
            onClearRoi={onClearRoi}
            onPickDaVinciLutDir={onPickDaVinciLutDir}
            onExportLut={onExportLut}
            onOpenPowerGrade={onOpenPowerGrade}
            onExportClientReport={onExportClientReport}
            onExportReferenceJson={onExportReferenceJson}
            wideGamutSource={wideGamutSource}
            wideGamutConvertActive={wideGamutConvertActive}
            wideGamutOutOfGamutPct={wideGamutOutOfGamutPct}
            onToggleWideGamutConvert={onToggleWideGamutConvert}
            resolveConnected={resolveConnected}
            isVerifyingResolve={isVerifyingResolve}
            closedLoopReport={closedLoopReport}
            onVerifyInResolve={onVerifyInResolve}
          />
        )}

        {activeTab === 'design' && (
          <>
            {/* Cut & Framing */}
            <div className="control-group">
              <div className="group-title-row">
                <span className="group-title">Encuadre y Corte</span>
                {isWipeMode && (
                  <button
                    className="text-link-btn"
                    style={{ fontSize: 10.5 }}
                    onClick={() => onChange({ splitPosition: 0.5 })}
                  >
                    50%
                  </button>
                )}
              </div>

              {isWipeMode && (
                <div className="field-row">
                  <div className="field-label-row">
                    <span>Posición</span>
                    <span className="field-val">{Math.round(config.splitPosition * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.005}
                    value={config.splitPosition}
                    onChange={(e) => onChange({ splitPosition: parseFloat(e.target.value) })}
                  />
                </div>
              )}

              {config.mode === 'wipe-diagonal' && (
                <div className="field-row">
                  <div className="field-label-row">
                    <span>Ángulo</span>
                    <span className="field-val">{config.diagonalAngle}°</span>
                  </div>
                  <input
                    type="range"
                    min={-65}
                    max={65}
                    step={1}
                    value={config.diagonalAngle}
                    onChange={(e) => onChange({ diagonalAngle: parseInt(e.target.value, 10) })}
                  />
                </div>
              )}

              {isSideMode && (
                <div className="field-row">
                  <div className="field-label-row">
                    <span>Separación</span>
                    <span className="field-val">{config.sideBySideGap} px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={48}
                    step={1}
                    value={config.sideBySideGap}
                    onChange={(e) => onChange({ sideBySideGap: parseInt(e.target.value, 10) })}
                  />
                </div>
              )}

              <div className="field-grid-3">
                {ASPECT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    className={`btn btn-sm ${config.aspectPreset === opt.value ? 'btn-active' : ''}`}
                    onClick={() => onChange({ aspectPreset: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="field-grid-2">
                <button
                  className={`btn btn-sm ${config.fitMode === 'cover' ? 'btn-active' : ''}`}
                  onClick={() => onChange({ fitMode: 'cover' })}
                >
                  Cubrir
                </button>
                <button
                  className={`btn btn-sm ${config.fitMode === 'contain' ? 'btn-active' : ''}`}
                  onClick={() => onChange({ fitMode: 'contain' })}
                >
                  Ajustar
                </button>
              </div>

              {config.fitMode === 'cover' && config.aspectPreset !== 'original' && (
                <div className="field-grid-2">
                  <div className="field-row">
                    <span className="field-label-row">Pan X</span>
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.02}
                      value={config.panX}
                      onChange={(e) => onChange({ panX: parseFloat(e.target.value) })}
                    />
                  </div>
                  <div className="field-row">
                    <span className="field-label-row">Pan Y</span>
                    <input
                      type="range"
                      min={-1}
                      max={1}
                      step={0.02}
                      value={config.panY}
                      onChange={(e) => onChange({ panY: parseFloat(e.target.value) })}
                    />
                  </div>
                </div>
              )}

              {(config.fitMode === 'contain' || isSideMode) && (
                <div className="field-label-row">
                  <span>Fondo</span>
                  <div className="color-row">
                    {config.fitMode === 'contain' && (
                      <button
                        className={`btn btn-sm ${config.bgMode === 'blur' ? 'btn-active' : ''}`}
                        style={{ padding: '2px 7px', fontSize: 10 }}
                        onClick={() =>
                          onChange({ bgMode: config.bgMode === 'blur' ? 'solid' : 'blur' })
                        }
                      >
                        Blur
                      </button>
                    )}
                    {BG_SWATCHES.map((c) => (
                      <button
                        key={c}
                        className={`color-swatch ${config.bgMode === 'solid' && config.bgColor === c ? 'active' : ''}`}
                        style={{ background: c }}
                        onClick={() => onChange({ bgMode: 'solid', bgColor: c })}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div className="field-label-row">
                <span>Fondo de sala</span>
                <div className="color-row">
                  {SURROUND_SWATCHES.map((s) => (
                    <button
                      key={s.color}
                      className={`color-swatch ${surroundColor === s.color ? 'active' : ''}`}
                      style={{ background: s.color }}
                      onClick={() => onSurroundChange(s.color)}
                      title={s.label}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Collapsible: Divider Line */}
            <div className="control-group">
              <div className="group-title-row">
                <button className="accordion-toggle" onClick={() => setOpenDivider((v) => !v)}>
                  {openDivider ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>Línea divisoria</span>
                </button>
                <Toggle
                  checked={config.showDivider}
                  onChange={(showDivider) => onChange({ showDivider })}
                />
              </div>

              {openDivider && config.showDivider && (
                <div className="accordion-body">
                  <div className="field-label-row">
                    <span>Color</span>
                    <div className="color-row">
                      {DIVIDER_SWATCHES.map((c) => (
                        <button
                          key={c}
                          className={`color-swatch ${config.dividerColor === c ? 'active' : ''}`}
                          style={{ background: c }}
                          onClick={() => onChange({ dividerColor: c })}
                        />
                      ))}
                      <input
                        type="color"
                        className="color-native"
                        value={config.dividerColor}
                        onChange={(e) => onChange({ dividerColor: e.target.value })}
                      />
                    </div>
                  </div>
                  <div className="field-row">
                    <div className="field-label-row">
                      <span>Grosor</span>
                      <span className="field-val">{config.dividerWidth} px</span>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      step={0.5}
                      value={config.dividerWidth}
                      onChange={(e) => onChange({ dividerWidth: parseFloat(e.target.value) })}
                    />
                  </div>
                  <div className="field-label-row">
                    <span>Exportar círculo divisor</span>
                    <Toggle
                      checked={config.exportHandleInImage}
                      onChange={(exportHandleInImage) => onChange({ exportHandleInImage })}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Collapsible: Labels */}
            <div className="control-group">
              <div className="group-title-row">
                <button className="accordion-toggle" onClick={() => setOpenLabels((v) => !v)}>
                  {openLabels ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>Etiquetas</span>
                </button>
                <Toggle
                  checked={config.showLabels}
                  onChange={(showLabels) => onChange({ showLabels })}
                />
              </div>

              {openLabels && config.showLabels && (
                <div className="accordion-body">
                  <div className="field-grid-2">
                    <input
                      type="text"
                      className="text-input"
                      value={config.refLabel}
                      onChange={(e) => onChange({ refLabel: e.target.value })}
                      placeholder="REFERENCIA"
                    />
                    <input
                      type="text"
                      className="text-input"
                      value={config.finalLabel}
                      onChange={(e) => onChange({ finalLabel: e.target.value })}
                      placeholder="FINAL"
                    />
                  </div>
                  <div className="field-grid-2">
                    <select
                      className="select-input"
                      value={config.labelStyle}
                      onChange={(e) => onChange({ labelStyle: e.target.value as LabelStyle })}
                    >
                      <option value="pill">Píldora</option>
                      <option value="tech">Técnica</option>
                      <option value="bar">Barra</option>
                      <option value="minimal">Minimal</option>
                    </select>
                    <select
                      className="select-input"
                      value={config.labelPosition}
                      onChange={(e) =>
                        onChange({ labelPosition: e.target.value as 'top' | 'bottom' })
                      }
                    >
                      <option value="top">Arriba</option>
                      <option value="bottom">Abajo</option>
                    </select>
                  </div>
                  <div className="field-row">
                    <div className="field-label-row">
                      <span>Tamaño</span>
                      <span className="field-val">{Math.round(config.labelScale * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.6}
                      max={1.8}
                      step={0.05}
                      value={config.labelScale}
                      onChange={(e) => onChange({ labelScale: parseFloat(e.target.value) })}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Collapsible: Metadata Bar (Slate) */}
            <div className="control-group">
              <div className="group-title-row">
                <button className="accordion-toggle" onClick={() => setOpenSlate((v) => !v)}>
                  {openSlate ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>Barra de metadatos (Slate)</span>
                </button>
                <Toggle
                  checked={config.showMetadata}
                  onChange={(showMetadata) => onChange({ showMetadata })}
                />
              </div>

              {openSlate && config.showMetadata && (
                <div className="accordion-body">
                  <div className="field-grid-2">
                    <select
                      className="select-input"
                      value={config.metadataPosition}
                      onChange={(e) =>
                        onChange({ metadataPosition: e.target.value as MetadataPosition })
                      }
                    >
                      <option value="bottom-bar">Inferior</option>
                      <option value="top-bar">Superior</option>
                      <option value="overlay-bottom">Superpuesta</option>
                    </select>
                    <select
                      className="select-input"
                      value={config.metadataTheme}
                      onChange={(e) =>
                        onChange({ metadataTheme: e.target.value as MetadataTheme })
                      }
                    >
                      <option value="dark">Oscuro</option>
                      <option value="neutral">Neutro</option>
                      <option value="light">Claro</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    className="text-input"
                    placeholder="Proyecto / Cliente"
                    value={config.metaProject}
                    onChange={(e) => onChange({ metaProject: e.target.value })}
                  />
                  <input
                    type="text"
                    className="text-input"
                    placeholder="Escena / Plano"
                    value={config.metaScene}
                    onChange={(e) => onChange({ metaScene: e.target.value })}
                  />
                  <input
                    type="text"
                    className="text-input"
                    placeholder="Cámara / Espacio de color"
                    value={config.metaCamera}
                    onChange={(e) => onChange({ metaCamera: e.target.value })}
                  />
                  <input
                    type="text"
                    className="text-input"
                    placeholder="LUT / Notas"
                    value={config.metaLut}
                    onChange={(e) => onChange({ metaLut: e.target.value })}
                  />
                </div>
              )}
            </div>
          </>
        )}

        {activeTab === 'export' && (
          <>
            {/* Watermark */}
            <div className="control-group">
              <div className="group-title-row">
                <span className="group-title">Logo / Marca de agua</span>
                <Toggle
                  checked={config.showWatermark}
                  onChange={(showWatermark) => onChange({ showWatermark })}
                />
              </div>

              {!watermark ? (
                <button className="btn btn-sm" onClick={onBrowseWatermark} style={{ width: '100%' }}>
                  <Upload size={12} /> Cargar logo (PNG / SVG)
                </button>
              ) : (
                <div className="logo-preview-card">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <img src={watermark.dataUrl} alt={watermark.name} className="logo-thumb" />
                    <span className="still-filename">{watermark.name}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <button className="btn btn-ghost btn-icon" onClick={onBrowseWatermark}>
                      <ImageIcon size={12} />
                    </button>
                    <button className="btn btn-ghost btn-icon" onClick={onClearWatermark}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              )}

              {watermark && config.showWatermark && (
                <>
                  <select
                    className="select-input"
                    value={config.watermarkPosition}
                    onChange={(e) =>
                      onChange({ watermarkPosition: e.target.value as WatermarkPosition })
                    }
                  >
                    <option value="bottom-right">Abajo derecha</option>
                    <option value="bottom-left">Abajo izquierda</option>
                    <option value="top-right">Arriba derecha</option>
                    <option value="top-left">Arriba izquierda</option>
                    <option value="center">Centro</option>
                    <option value="metadata-bar">En barra de metadatos</option>
                  </select>

                  <div className="field-grid-2">
                    <div className="field-row">
                      <span className="field-label-row">Tamaño</span>
                      <input
                        type="range"
                        min={0.04}
                        max={0.35}
                        step={0.01}
                        value={config.watermarkScale}
                        onChange={(e) => onChange({ watermarkScale: parseFloat(e.target.value) })}
                      />
                    </div>
                    <div className="field-row">
                      <span className="field-label-row">Opacidad</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={config.watermarkOpacity}
                        onChange={(e) => onChange({ watermarkOpacity: parseFloat(e.target.value) })}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Export Options */}
            <div className="control-group">
              <span className="group-title">Archivo de salida</span>

              <div className="field-grid-2">
                <button
                  className={`btn btn-sm ${config.exportFormat === 'png' ? 'btn-active' : ''}`}
                  onClick={() => onChange({ exportFormat: 'png' })}
                >
                  PNG
                </button>
                <button
                  className={`btn btn-sm ${config.exportFormat === 'jpeg' ? 'btn-active' : ''}`}
                  onClick={() => onChange({ exportFormat: 'jpeg' })}
                >
                  JPG
                </button>
              </div>

              {config.exportFormat === 'jpeg' && (
                <div className="field-row">
                  <div className="field-label-row">
                    <span>Calidad</span>
                    <span className="field-val">{Math.round(config.jpegQuality * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1}
                    step={0.01}
                    value={config.jpegQuality}
                    onChange={(e) => onChange({ jpegQuality: parseFloat(e.target.value) })}
                  />
                </div>
              )}

              <select
                className="select-input"
                value={config.resolutionPreset}
                onChange={(e) =>
                  onChange({ resolutionPreset: e.target.value as ResolutionPreset })
                }
              >
                <option value="original">Resolución original</option>
                <option value="4k">4K UHD (3840px)</option>
                <option value="2k">2K / QHD</option>
                <option value="1080">1080p Redes</option>
              </select>

              <div className="field-label-row">
                <span>Reporte de coincidencia separado</span>
                <Toggle
                  checked={config.exportMatchReportSeparately}
                  onChange={(exportMatchReportSeparately) =>
                    onChange({ exportMatchReportSeparately })
                  }
                />
              </div>

              {config.exportMatchReportSeparately && (
                <select
                  className="select-input"
                  value={config.matchReportFormat}
                  onChange={(e) =>
                    onChange({ matchReportFormat: e.target.value as MatchReportExportFormat })
                  }
                >
                  <option value="png+txt">Tarjeta PNG + Texto (.txt)</option>
                  <option value="png">Solo tarjeta PNG</option>
                  <option value="txt">Solo texto (.txt)</option>
                  <option value="json">Solo JSON (.json)</option>
                </select>
              )}

              <div className="export-meta-line">
                <span>Salida</span>
                <strong>
                  {outputWidth} × {outputHeight} px · {config.exportFormat.toUpperCase()}
                </strong>
              </div>

              <button
                className="btn btn-primary"
                style={{ width: '100%', padding: '9px 12px' }}
                disabled={!canExport || isExporting || videoProgress !== null}
                onClick={onExport}
              >
                <Download size={14} />
                {isExporting ? 'Exportando...' : 'Exportar comparativa'}
              </button>

              {onVideoBrandIntroChange && (
                <div className="field-row">
                  <div className="field-label-row">
                    <span>Intro marca (Video Wipe)</span>
                  </div>
                  <select
                    className="select-input"
                    value={videoBrandIntro}
                    onChange={(e) => onVideoBrandIntroChange(e.target.value as BrandIntroPreset)}
                  >
                    <option value="none">Sin intro (directo al Wipe)</option>
                    <option value="darkfire">INTENZA Reveal · DarkFire</option>
                    <option value="darkmono">INTENZA Reveal · DarkMono</option>
                    <option value="yellow">INTENZA Reveal · Yellow</option>
                    <option value="stinger">INTENZA Stinger · Transición</option>
                  </select>
                </div>
              )}

              <div className="field-grid-2">
                <button
                  className="btn btn-sm"
                  disabled={!canExport || isExporting}
                  onClick={onCopyClipboard}
                >
                  <Copy size={12} /> Copiar
                </button>
                <button
                  className="btn btn-sm"
                  disabled={!canExport || isExporting || videoProgress !== null}
                  onClick={onExportVideoWipe}
                >
                  <Film size={12} /> {videoProgress !== null ? `${videoProgress}%` : 'Video Wipe'}
                </button>
              </div>

              <button className="text-link-btn" style={{ justifyContent: 'center' }} onClick={onResetConfig}>
                <RotateCcw size={11} /> Restablecer ajustes
              </button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
