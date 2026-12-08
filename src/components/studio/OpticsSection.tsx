import React from 'react';
import { DEFAULT_FILM_TEXTURE, FilmTextureSettings } from '../../engine/webglLutRenderer';
import { StudioSectionHeader } from './StudioSwitch';

export const OpticsSection: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    {/* VIGNETTE / POWER WINDOW */}
    <div className="pg-section">
      <StudioSectionHeader
        title="Viñeta / Power Window Radial"
        enabled={ft.vignetteEnabled}
        onToggle={(vignetteEnabled) => onChange({ ...ft, vignetteEnabled })}
      />
      {ft.vignetteEnabled && (
        <>
          <div className="slider-row">
            <div className="slider-head">
              <span>Caída de Exposición</span>
              <span className="slider-val">{ft.vignetteExposure.toFixed(2)} EV</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={-150}
              max={50}
              value={Math.round(ft.vignetteExposure * 100)}
              onChange={(e) =>
                onChange({ ...ft, vignetteExposure: Number(e.target.value) / 100 })
              }
            />
          </div>
          <div className="slider-row">
            <div className="slider-head">
              <span>Radio · Suavizado (Feather)</span>
              <span className="slider-val">
                {Math.round(ft.vignetteRadius * 100)}% · {Math.round(ft.vignetteFeather * 100)}%
              </span>
            </div>
            <div className="field-grid-2">
              <input
                type="range"
                className="range-input"
                min={35}
                max={115}
                value={Math.round(ft.vignetteRadius * 100)}
                onChange={(e) =>
                  onChange({ ...ft, vignetteRadius: Number(e.target.value) / 100 })
                }
              />
              <input
                type="range"
                className="range-input"
                min={15}
                max={100}
                value={Math.round(ft.vignetteFeather * 100)}
                onChange={(e) =>
                  onChange({ ...ft, vignetteFeather: Number(e.target.value) / 100 })
                }
              />
            </div>
          </div>
        </>
      )}
    </div>

    {/* FILM DAMAGE */}
    <div className="pg-section">
      <StudioSectionHeader
        title="Film Damage (Polvo / Rayones)"
        enabled={ft.damageEnabled}
        onToggle={(damageEnabled) => onChange({ ...ft, damageEnabled })}
        onReset={() => onChange({ ...DEFAULT_FILM_TEXTURE, frameIndex: ft.frameIndex })}
        resetTitle="Restablecer toda la óptica"
      />
      {ft.damageEnabled && (
        <>
          {(
            [
              ['damageDust', 'Polvo (Dust)'],
              ['damageScratches', 'Rayones (Scratches)'],
              ['damageFlicker', 'Flicker'],
              ['damageGateWeave', 'Gate Weave'],
              ['damageAging', 'Envejecimiento'],
            ] as const
          ).map(([k, lbl]) => (
            <div className="slider-row" key={k}>
              <div className="slider-head">
                <span>{lbl}</span>
                <span className="slider-val">{Math.round(ft[k] * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(ft[k] * 100)}
                onChange={(e) => onChange({ ...ft, [k]: Number(e.target.value) / 100 })}
              />
            </div>
          ))}
        </>
      )}
    </div>
  </div>
);
