import React from 'react';
import { SemanticMaskOverlayMode } from '../../engine/webglLutRenderer';
import {
  ChromaticSeparationConfig,
  DEFAULT_CHROMATIC_SEPARATION,
} from '../../engine/semanticColorEngine';
import { StudioSectionHeader } from './StudioSwitch';

export interface MasksSectionProps {
  overlayMode: SemanticMaskOverlayMode;
  onOverlayModeChange: (mode: SemanticMaskOverlayMode) => void;
  skinProtection: number;
  onSkinProtectionChange?: (v: number) => void;
  chromaticSeparation: ChromaticSeparationConfig;
  onChromaticSeparationChange?: (patch: Partial<ChromaticSeparationConfig>) => void;
}

const MASK_MODES: Array<{ id: SemanticMaskOverlayMode; label: string; dot?: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'all', label: 'Todas' },
  { id: 'skin', label: 'Piel', dot: '#f59e0b' },
  { id: 'vegetation', label: 'Vegetación', dot: '#22c55e' },
  { id: 'earth', label: 'Tierra', dot: '#d97706' },
  { id: 'shadows', label: 'Sombras', dot: '#3b82f6' },
];

export const MasksSection: React.FC<MasksSectionProps> = ({
  overlayMode,
  onOverlayModeChange,
  skinProtection,
  onSkinProtectionChange,
  chromaticSeparation,
  onChromaticSeparationChange,
}) => {
  const cs = { ...DEFAULT_CHROMATIC_SEPARATION, ...chromaticSeparation };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="pg-section">
        <StudioSectionHeader
          title="Máscaras Semánticas OKLCh"
          badge="60 FPS GPU"
          onReset={() => {
            onOverlayModeChange('off');
            onSkinProtectionChange?.(0.72);
            onChromaticSeparationChange?.(DEFAULT_CHROMATIC_SEPARATION);
          }}
          resetTitle="Restablecer Máscaras OKLCh"
        />

        <div className="field-row">
          <span className="field-label-row">Overlay QC en Visor WebGL2</span>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
            {MASK_MODES.map((m) => (
              <button
                key={m.id}
                className={`seg-btn ${overlayMode === m.id ? 'active' : ''}`}
                style={{
                  fontSize: 10,
                  padding: '5px 4px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                }}
                onClick={() => onOverlayModeChange(m.id)}
              >
                {m.dot && (
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: m.dot,
                      display: 'inline-block',
                    }}
                  />
                )}
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {onSkinProtectionChange && (
          <div className="slider-row" style={{ marginTop: 6 }}>
            <div className="slider-head">
              <span>Protección de Piel OKLCh</span>
              <span className="slider-val">{Math.round(skinProtection * 100)}%</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round(skinProtection * 100)}
              onChange={(e) => onSkinProtectionChange(Number(e.target.value) / 100)}
            />
          </div>
        )}

        {onChromaticSeparationChange && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Densidad Sustractiva (Follaje/Color)</span>
                <span className="slider-val">{Math.round(cs.subtractiveDensity * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(cs.subtractiveDensity * 100)}
                onChange={(e) =>
                  onChromaticSeparationChange({ subtractiveDensity: Number(e.target.value) / 100 })
                }
              />
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <span>Tierra &amp; Suelo (Anti-Magenta)</span>
                <span className="slider-val">{Math.round((cs.earthRichness ?? 0.5) * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round((cs.earthRichness ?? 0.5) * 100)}
                onChange={(e) =>
                  onChromaticSeparationChange({ earthRichness: Number(e.target.value) / 100 })
                }
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
};
