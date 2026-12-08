import React from 'react';
import {
  DEFAULT_FILM_TEXTURE,
  FilmGrainFormat,
  FilmTextureSettings,
} from '../../engine/webglLutRenderer';
import { StudioSectionHeader } from './StudioSwitch';

export const GrainSection: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => (
  <div className="pg-section">
    <StudioSectionHeader
      title="Film Grain (Estocástico GPU)"
      badge={ft.grainStock}
      enabled={ft.grainEnabled}
      onToggle={(grainEnabled) => onChange({ ...ft, grainEnabled })}
      onReset={() =>
        onChange({
          ...ft,
          grainEnabled: DEFAULT_FILM_TEXTURE.grainEnabled,
          grain: DEFAULT_FILM_TEXTURE.grain,
          grainStock: DEFAULT_FILM_TEXTURE.grainStock,
          grainSize: DEFAULT_FILM_TEXTURE.grainSize,
          grainShadows: DEFAULT_FILM_TEXTURE.grainShadows,
          grainMidtones: DEFAULT_FILM_TEXTURE.grainMidtones,
          grainHighlights: DEFAULT_FILM_TEXTURE.grainHighlights,
          grainChroma: DEFAULT_FILM_TEXTURE.grainChroma,
        })
      }
      resetTitle="Restablecer Grano"
    />
    {ft.grainEnabled && (
      <>
        <div className="seg-group" style={{ width: '100%' }}>
          {(['8mm', '16mm', '35mm', '65mm'] as FilmGrainFormat[]).map((fmt) => (
            <button
              key={fmt}
              className={`seg-btn ${ft.grainStock === fmt ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 10 }}
              onClick={() => onChange({ ...ft, grainStock: fmt })}
            >
              {fmt}
            </button>
          ))}
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>Cantidad</span>
            <span className="slider-val">{Math.round(ft.grain * 100)}%</span>
          </div>
          <input
            type="range"
            className="range-input"
            min={0}
            max={100}
            value={Math.round(ft.grain * 100)}
            onChange={(e) => onChange({ ...ft, grain: Number(e.target.value) / 100 })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>Tamaño · Croma</span>
            <span className="slider-val">
              {ft.grainSize.toFixed(1)}× · {Math.round(ft.grainChroma * 100)}%
            </span>
          </div>
          <div className="field-grid-2">
            <input
              type="range"
              className="range-input"
              min={50}
              max={200}
              value={Math.round(ft.grainSize * 100)}
              onChange={(e) => onChange({ ...ft, grainSize: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round(ft.grainChroma * 100)}
              onChange={(e) => onChange({ ...ft, grainChroma: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>ISO Simulado · Agrupamiento (PCG32)</span>
            <span className="slider-val">
              ISO {ft.grainIso ?? 250} · {Math.round((ft.grainRoughness ?? 0.5) * 100)}%
            </span>
          </div>
          <div className="field-grid-2">
            <input
              type="range"
              className="range-input"
              min={50}
              max={3200}
              step={50}
              value={ft.grainIso ?? 250}
              onChange={(e) => onChange({ ...ft, grainIso: Number(e.target.value) })}
            />
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round((ft.grainRoughness ?? 0.5) * 100)}
              onChange={(e) => onChange({ ...ft, grainRoughness: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>Sombras / Medios / Altas</span>
            <span className="slider-val">
              {Math.round(ft.grainShadows * 100)}/{Math.round(ft.grainMidtones * 100)}/
              {Math.round(ft.grainHighlights * 100)}
            </span>
          </div>
          <div className="field-grid-3">
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round(ft.grainShadows * 100)}
              onChange={(e) => onChange({ ...ft, grainShadows: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round(ft.grainMidtones * 100)}
              onChange={(e) => onChange({ ...ft, grainMidtones: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round(ft.grainHighlights * 100)}
              onChange={(e) => onChange({ ...ft, grainHighlights: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
      </>
    )}
  </div>
);
