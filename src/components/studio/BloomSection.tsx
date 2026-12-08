import React from 'react';
import { DEFAULT_FILM_TEXTURE, FilmTextureSettings } from '../../engine/webglLutRenderer';
import { StudioSectionHeader } from './StudioSwitch';

export const BloomSection: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => (
  <div className="pg-section">
    <StudioSectionHeader
      title="Bloom / Glow Óptico"
      enabled={ft.bloomEnabled}
      onToggle={(bloomEnabled) => onChange({ ...ft, bloomEnabled })}
      onReset={() =>
        onChange({
          ...ft,
          bloomEnabled: DEFAULT_FILM_TEXTURE.bloomEnabled,
          bloom: DEFAULT_FILM_TEXTURE.bloom,
          bloomThreshold: DEFAULT_FILM_TEXTURE.bloomThreshold,
          bloomRadius: DEFAULT_FILM_TEXTURE.bloomRadius,
          bloomWarmth: DEFAULT_FILM_TEXTURE.bloomWarmth,
        })
      }
      resetTitle="Restablecer Bloom"
    />
    {ft.bloomEnabled && (
      <>
        <div className="slider-row">
          <div className="slider-head">
            <span>Intensidad</span>
            <span className="slider-val">{Math.round(ft.bloom * 100)}%</span>
          </div>
          <input
            type="range"
            className="range-input"
            min={0}
            max={100}
            value={Math.round(ft.bloom * 100)}
            onChange={(e) => onChange({ ...ft, bloom: Number(e.target.value) / 100 })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span>Umbral · Radio · Calidez</span>
            <span className="slider-val">{Math.round(ft.bloomWarmth * 100)}%</span>
          </div>
          <div className="field-grid-3">
            <input
              type="range"
              className="range-input"
              min={40}
              max={92}
              value={Math.round(ft.bloomThreshold * 100)}
              onChange={(e) => onChange({ ...ft, bloomThreshold: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={30}
              max={200}
              value={Math.round(ft.bloomRadius * 100)}
              onChange={(e) => onChange({ ...ft, bloomRadius: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={-50}
              max={80}
              value={Math.round(ft.bloomWarmth * 100)}
              onChange={(e) => onChange({ ...ft, bloomWarmth: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
      </>
    )}
  </div>
);
