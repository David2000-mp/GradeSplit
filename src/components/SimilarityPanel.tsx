import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Crop,
  Download,
  FileCode2,
  FolderOpen,
  GitBranch,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { ColorSimilarityReport } from '../engine/colorSimilarity';
import { LutMatchSettings } from '../engine/lutGenerator';
import { DEFAULT_CHROMATIC_SEPARATION } from '../engine/semanticColorEngine';

interface SimilarityPanelProps {
  report: ColorSimilarityReport | null;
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
}) => {
  const [showAdvancedLut, setShowAdvancedLut] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const shownScore = useCountUp(report?.overall ?? 0);

  if (!report) {
    return (
      <ol className="similarity-empty-steps">
        <li data-n="01"><span><strong>Referencia</strong> — el look que quieres alcanzar.</span></li>
        <li data-n="02"><span><strong>Final</strong> — tu imagen a corregir.</span></li>
        <li data-n="03"><span>Analiza el parecido y exporta un <strong>LUT</strong> o <strong>PowerGrade</strong>.</span></li>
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
