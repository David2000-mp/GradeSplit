import React from 'react';
import { DEFAULT_FILM_TEXTURE, FilmTextureSettings } from '../../engine/webglLutRenderer';
import { StudioSectionHeader } from './StudioSwitch';

export const HalationSection: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => (
  <div className="pg-section">
    <StudioSectionHeader
      title="Halation (Fotoquímica)"
      enabled={ft.halationEnabled}
      onToggle={(halationEnabled) => onChange({ ...ft, halationEnabled })}
      onReset={() =>
        onChange({
          ...ft,
          halationEnabled: DEFAULT_FILM_TEXTURE.halationEnabled,
          halation: DEFAULT_FILM_TEXTURE.halation,
          halationThreshold: DEFAULT_FILM_TEXTURE.halationThreshold,
          halationRadius: DEFAULT_FILM_TEXTURE.halationRadius,
          halationHue: DEFAULT_FILM_TEXTURE.halationHue,
          halationAmplification: DEFAULT_FILM_TEXTURE.halationAmplification,
        })
      }
      resetTitle="Restablecer Halation"
    />
    {ft.halationEnabled && (
      <>
        <div className="slider-row">
          <div className="slider-head">
            <span>Impacto</span>
            <span className="slider-val">{Math.round(ft.halation * 100)}%</span>
          </div>
          <input
            type="range"
            className="range-input"
            min={0}
            max={100}
            value={Math.round(ft.halation * 100)}
            onChange={(e) => onChange({ ...ft, halation: Number(e.target.value) / 100 })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>Umbral · Radio</span>
            <span className="slider-val">
              {Math.round(ft.halationThreshold * 100)}% · {ft.halationRadius.toFixed(1)}×
            </span>
          </div>
          <div className="field-grid-2">
            <input
              type="range"
              className="range-input"
              min={45}
              max={95}
              value={Math.round(ft.halationThreshold * 100)}
              onChange={(e) => onChange({ ...ft, halationThreshold: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={30}
              max={200}
              value={Math.round(ft.halationRadius * 100)}
              onChange={(e) => onChange({ ...ft, halationRadius: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>Matiz Rojo↔Naranja · Amplificación</span>
            <span className="slider-val">{ft.halationAmplification.toFixed(1)}×</span>
          </div>
          <div className="field-grid-2">
            <input
              type="range"
              className="range-input"
              min={-30}
              max={30}
              value={Math.round(ft.halationHue * 100)}
              onChange={(e) => onChange({ ...ft, halationHue: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={50}
              max={200}
              value={Math.round(ft.halationAmplification * 100)}
              onChange={(e) =>
                onChange({ ...ft, halationAmplification: Number(e.target.value) / 100 })
              }
            />
          </div>
        </div>
      </>
    )}
  </div>
);
