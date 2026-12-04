import React from 'react';
import { Camera, RotateCcw, Sliders, Sparkles } from 'lucide-react';
import { LocalLutItem } from '../types';
import { ReferenceForensicsReport } from '../engine/referenceForensics';
import { InputColorSpaceId } from '../engine/colorSpaceEngine';
import {
  ChromaticSeparationConfig,
  DEFAULT_CHROMATIC_SEPARATION,
} from '../engine/semanticColorEngine';

interface LiveScorecardData {
  before: number;
  after: number;
  delta: number;
  verdict: string;
  toneScore: number;
  colorScore: number;
  splitScore: number;
  hueScore: number;
  tip: string;
}

interface DetectedCameraInfo {
  detectedCamera: string;
  detectedInputSpace: InputColorSpaceId;
  cameraLutHint: string;
}

export const MatchForensicsPanel: React.FC<{
  scorecard: LiveScorecardData | null;
  forensics: ReferenceForensicsReport | null;
  detectedCamera: DetectedCameraInfo | null;
  cameraSuggestedLuts: LocalLutItem[];
  currentInputSpace: InputColorSpaceId;
  isOptimizing: boolean;
  optimizeStatus?: string | null;
  chromaticSeparation?: ChromaticSeparationConfig;
  skinProtection?: number;
  onChangeChromaticSeparation?: (patch: Partial<ChromaticSeparationConfig>) => void;
  onChangeSkinProtection?: (val: number) => void;
  onResetChromaticSeparation?: () => void;
  onResetAllLayers: () => void;
  onApplyDetectedEffects: () => void;
  onApplyDetectedCamera: (space: InputColorSpaceId) => void;
  onPickCameraCstLut: (item: LocalLutItem) => void;
}> = ({
  scorecard,
  forensics,
  detectedCamera,
  cameraSuggestedLuts,
  currentInputSpace,
  isOptimizing,
  optimizeStatus,
  chromaticSeparation = DEFAULT_CHROMATIC_SEPARATION,
  skinProtection = 0.72,
  onChangeChromaticSeparation,
  onChangeSkinProtection,
  onResetChromaticSeparation,
  onResetAllLayers,
  onApplyDetectedEffects,
  onApplyDetectedCamera,
  onPickCameraCstLut,
}) => {
  const sep = { ...DEFAULT_CHROMATIC_SEPARATION, ...chromaticSeparation };
  const earthRichPct = Math.round((sep.earthRichness ?? 0.22) * 100);
  const shadowWarmLabel =
    sep.maxShadowWarmB <= 0.006
      ? 'Frías / Limpias'
      : sep.maxShadowWarmB <= 0.014
        ? 'Equilibradas'
        : 'Cálidas cine';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 1. AUTO-DETECTED CAMERA & SUGGESTED PROFILES */}
      {detectedCamera && currentInputSpace !== detectedCamera.detectedInputSpace && (
        <div className="pg-section">
          <div className="pg-sec-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--accent)' }}>
              <Camera size={11} /> Cámara detectada
            </span>
            {currentInputSpace !== detectedCamera.detectedInputSpace && (
              <button
                className="text-link active-accent"
                onClick={() => onApplyDetectedCamera(detectedCamera.detectedInputSpace)}
              >
                Aplicar perfil
              </button>
            )}
          </div>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)' }}>
            {detectedCamera.detectedCamera}
          </div>
          {cameraSuggestedLuts.length > 0 && (
            <details className="pg-disclosure">
              <summary>LUTs de conversión ({Math.min(4, cameraSuggestedLuts.length)})</summary>
              <div className="pg-cat-pills">
                {cameraSuggestedLuts.slice(0, 4).map((l) => (
                  <button
                    key={l.id}
                    className="pg-cat-pill"
                    onClick={() => onPickCameraCstLut(l)}
                    title={`Aplicar ${l.name} como Nodo 01 CST`}
                  >
                    {l.name.slice(0, 22)}
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* 2. LIVE REFERENCE SIMILARITY SCORECARD + AUTO-OPTIMIZER >80% */}
      {scorecard ? (
        <div className="pg-section pg-scorecard">
          <div className="pg-sec-head">
            <span>Parecido con referencia</span>
          </div>

          <div className="pg-score-hero">
            <span
              className="pg-score-num"
              style={{
                color:
                  scorecard.after >= 80
                    ? 'var(--success)'
                    : scorecard.after >= 65
                      ? 'var(--accent)'
                      : 'var(--text-primary)',
              }}
            >
              {scorecard.after}%
            </span>
            <div className="pg-score-verdict">
              <strong>{scorecard.verdict}</strong>
              <span>{scorecard.tip}</span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn btn-sm"
              disabled={isOptimizing}
              onClick={onResetAllLayers}
              title="Restaurar todas las capas, ruedas, curvas, fotoquímica y LUT"
            >
              <RotateCcw size={12} />
              Restaurar
            </button>
          </div>

          <details className="pg-disclosure">
          <summary>Detalle</summary>
          <div className="pg-score-bars">
            {[
              ['Luz / Contraste', scorecard.toneScore],
              ['Color / Tono', scorecard.colorScore],
              ['Split-Toning', scorecard.splitScore],
              ['Matices / Piel', scorecard.hueScore],
            ].map(([lbl, val]) => (
              <div className="pg-score-bar-row" key={String(lbl)}>
                <span>{lbl}</span>
                <div className="pg-score-track">
                  <div
                    className="pg-score-fill"
                    style={{
                      width: `${val}%`,
                      background:
                        Number(val) >= 80
                          ? 'var(--success)'
                          : Number(val) >= 65
                            ? 'var(--accent)'
                            : '#888',
                    }}
                  />
                </div>
                <strong>{val}%</strong>
              </div>
            ))}
          </div>
          </details>
        </div>
      ) : (
        <div className="pg-section">
          <div className="pg-hint-text">Elige una referencia a la izquierda.</div>
        </div>
      )}

      <details className="pg-disclosure pg-advanced">
      <summary>Ajustes avanzados</summary>
      {/* 2B. CHROMATIC SEPARATION CONTROLS (OKLCh Semantic Colorist Controls) */}
      {onChangeChromaticSeparation && (
        <div className="pg-section">
          <div className="pg-sec-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Sliders size={11} style={{ color: 'var(--accent)' }} />
              Separación Cromática (OKLCh)
            </span>
            {onResetChromaticSeparation && (
              <button className="text-link" onClick={onResetChromaticSeparation}>
                <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
              </button>
            )}
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>Sombras (límite calidez)</span>
              <span className="slider-val">{shadowWarmLabel}</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={2}
              max={22}
              step={1}
              value={Math.round(sep.maxShadowWarmB * 1000)}
              onChange={(e) =>
                onChangeChromaticSeparation({ maxShadowWarmB: Number(e.target.value) / 1000 })
              }
            />
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>Preservación de verdes</span>
              <span className="slider-val">±{Math.round(sep.maxVegetationHueShiftDeg)}°</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={4}
              max={24}
              step={1}
              value={Math.round(sep.maxVegetationHueShiftDeg)}
              onChange={(e) =>
                onChangeChromaticSeparation({ maxVegetationHueShiftDeg: Number(e.target.value) })
              }
            />
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>Riqueza tierra / madera</span>
              <span className="slider-val">{earthRichPct}%</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              step={5}
              value={earthRichPct}
              onChange={(e) => {
                const v = Number(e.target.value) / 100;
                onChangeChromaticSeparation({
                  earthRichness: v,
                  subtractiveDensity: +(0.20 + v * 0.40).toFixed(2),
                });
              }}
            />
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>Protección de piel</span>
              <span className="slider-val">
                {Math.round(skinProtection * 100)}% (±{sep.maxSkinHueShiftDeg.toFixed(1)}°)
              </span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              step={5}
              value={Math.round(skinProtection * 100)}
              onChange={(e) => {
                const pct = Number(e.target.value) / 100;
                onChangeSkinProtection?.(pct);
                onChangeChromaticSeparation({
                  maxSkinHueShiftDeg: +(10 - pct * 6.0).toFixed(1),
                  maxSkinChromaGain: +(1.20 - pct * 0.14).toFixed(2),
                });
              }}
            />
          </div>
        </div>
      )}

      {/* 3. FORENSIC DETECTOR: GLOW, HALATION, POWER WINDOW & COLOR-SEPARATED NODES */}
      {forensics && (
        <div className="pg-section">
          <div className="pg-sec-head">
            <span>Efectos y Nodos Detectados</span>
            <button
              className="text-link active-accent"
              onClick={onApplyDetectedEffects}
              title="Aplica automáticamente el Glow/Halation/Viñeta y separación de colores detectados en la referencia"
            >
              <Sparkles size={10} style={{ verticalAlign: -1 }} /> Aplicar
            </button>
          </div>

          {/* Detected optical effects pills */}
          <div className="pg-cat-pills">
            {forensics.summaryBadges.map((b) => (
              <span key={b} className="pg-cat-pill active" style={{ cursor: 'default' }}>
                {b}
              </span>
            ))}
          </div>

          {/* Power Window Analysis */}
          <div className="pg-forensic-card">
            <div className="pg-forensic-title">Power Window / Iluminación espacial</div>
            <div className="pg-forensic-val">{forensics.powerWindow.label}</div>
            <div className="pg-hint-text">{forensics.powerWindow.description}</div>
          </div>

          {/* Color-Separated Nodes (HSL Qualifiers) */}
          <div className="pg-forensic-card">
            <div className="pg-forensic-title">Separación de Nodos por Color (Qualifiers)</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 }}>
              {forensics.colorNodes.map((cn) => (
                <div
                  key={cn.key}
                  className="pg-detail-row"
                  style={{ opacity: cn.needsDedicatedNode ? 1 : 0.45 }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        backgroundColor: cn.swatchHex,
                        display: 'inline-block',
                      }}
                    />
                    {cn.label}
                  </span>
                  <strong>
                    {cn.needsDedicatedNode
                      ? `${cn.hueShiftDeg >= 0 ? '+' : ''}${cn.hueShiftDeg}° · Sat ${cn.satDiffPct >= 0 ? '+' : ''}${cn.satDiffPct}%`
                      : 'OK'}
                  </strong>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      </details>
    </div>
  );
};
