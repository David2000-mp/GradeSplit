import React from 'react';
import { RotateCcw } from 'lucide-react';
import {
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from '../engine/photochemicalEngine';
import {
  FILM_NEGATIVE_PROFILES,
  PRINT_FILM_PROFILES,
} from '../engine/photochemicalProfiles';
import {
  DEFAULT_FILM_TEXTURE,
  FilmGrainFormat,
  FilmTextureSettings,
} from '../engine/webglLutRenderer';

const MiniSwitch: React.FC<{ checked: boolean; onChange: (v: boolean) => void }> = ({
  checked,
  onChange,
}) => (
  <label className="switch" onClick={(e) => e.stopPropagation()}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span className="switch-track" />
  </label>
);

export const FilmLabTab: React.FC<{
  lab: PhotochemicalLabState;
  onChange: (next: PhotochemicalLabState) => void;
  printLutStatus?: 'none' | 'loading' | 'ready' | 'missing';
}> = ({ lab, onChange, printLutStatus = 'none' }) => {
  const neg = lab.negative;
  const dev = lab.developer;
  const cmp = lab.compression;
  const exp = lab.expand;
  const pr = lab.print;
  const cmy = lab.cmyHead;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* B. FILM NEGATIVE + PUSH/PULL */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Negativo + Push/Pull</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="text-link"
              onClick={() => onChange({ ...lab, negative: DEFAULT_PHOTOCHEMICAL_LAB.negative })}
              title="Restablecer Negativo"
            >
              <RotateCcw size={10} />
            </button>
            <MiniSwitch
              checked={neg.enabled}
              onChange={(enabled) => onChange({ ...lab, negative: { ...neg, enabled } })}
            />
          </div>
        </div>

        <select
          className="select-input"
          value={neg.profileId}
          onChange={(e) =>
            onChange({
              ...lab,
              negative: { ...neg, profileId: e.target.value, enabled: true },
            })
          }
        >
          {FILM_NEGATIVE_PROFILES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        {neg.enabled && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Push / Pull (EV)</span>
                <span className="slider-val">
                  {neg.pushPullEv >= 0 ? '+' : ''}
                  {neg.pushPullEv.toFixed(1)} EV
                </span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-20}
                max={20}
                value={Math.round(neg.pushPullEv * 10)}
                onChange={(e) =>
                  onChange({
                    ...lab,
                    negative: { ...neg, pushPullEv: Number(e.target.value) / 10 },
                  })
                }
              />
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <span>Densidad fotoquímica</span>
                <span className="slider-val">{Math.round(neg.density * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(neg.density * 100)}
                onChange={(e) =>
                  onChange({
                    ...lab,
                    negative: { ...neg, density: Number(e.target.value) / 100 },
                  })
                }
              />
            </div>
          </>
        )}
      </div>

      {/* C. FILM DEVELOPER */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Revelado (Developer)</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="text-link"
              onClick={() => onChange({ ...lab, developer: DEFAULT_PHOTOCHEMICAL_LAB.developer })}
            >
              <RotateCcw size={10} />
            </button>
            <MiniSwitch
              checked={dev.enabled}
              onChange={(enabled) => onChange({ ...lab, developer: { ...dev, enabled } })}
            />
          </div>
        </div>
        {dev.enabled && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Contraste</span>
                <span className="slider-val">{Math.round(dev.contrast * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-50}
                max={60}
                value={Math.round(dev.contrast * 100)}
                onChange={(e) =>
                  onChange({ ...lab, developer: { ...dev, contrast: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Gamma</span>
                <span className="slider-val">{dev.gamma.toFixed(2)}</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-40}
                max={40}
                value={Math.round(dev.gamma * 100)}
                onChange={(e) =>
                  onChange({ ...lab, developer: { ...dev, gamma: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Separación cromática</span>
                <span className="slider-val">{Math.round(dev.colorSeparation * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-50}
                max={80}
                value={Math.round(dev.colorSeparation * 100)}
                onChange={(e) =>
                  onChange({
                    ...lab,
                    developer: { ...dev, colorSeparation: Number(e.target.value) / 100 },
                  })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Color Boost (Vibrance)</span>
                <span className="slider-val">{Math.round(dev.colorBoost * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-50}
                max={80}
                value={Math.round(dev.colorBoost * 100)}
                onChange={(e) =>
                  onChange({
                    ...lab,
                    developer: { ...dev, colorBoost: Number(e.target.value) / 100 },
                  })
                }
              />
            </div>
          </>
        )}
      </div>

      {/* D. FILM COMPRESSION */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Compresión Altas Luces</span>
          <MiniSwitch
            checked={cmp.enabled}
            onChange={(enabled) => onChange({ ...lab, compression: { ...cmp, enabled } })}
          />
        </div>
        {cmp.enabled && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Highlight Roll-Off</span>
                <span className="slider-val">{Math.round(cmp.rollOff * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(cmp.rollOff * 100)}
                onChange={(e) =>
                  onChange({ ...lab, compression: { ...cmp, rollOff: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Hombro (Shoulder)</span>
                <span className="slider-val">{Math.round(cmp.shoulder * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={55}
                max={92}
                value={Math.round(cmp.shoulder * 100)}
                onChange={(e) =>
                  onChange({ ...lab, compression: { ...cmp, shoulder: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Punto Blanco</span>
                <span className="slider-val">{Math.round(cmp.whitePoint * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={85}
                max={100}
                value={Math.round(cmp.whitePoint * 100)}
                onChange={(e) =>
                  onChange({ ...lab, compression: { ...cmp, whitePoint: Number(e.target.value) / 100 } })
                }
              />
            </div>
          </>
        )}
      </div>

      {/* E. FILM EXPAND */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Film Expand (Rango)</span>
          <MiniSwitch
            checked={exp.enabled}
            onChange={(enabled) => onChange({ ...lab, expand: { ...exp, enabled } })}
          />
        </div>
        {exp.enabled && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Punto Negro</span>
                <span className="slider-val">{Math.round(exp.blackPoint * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-10}
                max={15}
                value={Math.round(exp.blackPoint * 100)}
                onChange={(e) =>
                  onChange({ ...lab, expand: { ...exp, blackPoint: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Recuperar Sombras</span>
                <span className="slider-val">{Math.round(exp.shadowRecovery * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-50}
                max={50}
                value={Math.round(exp.shadowRecovery * 100)}
                onChange={(e) =>
                  onChange({ ...lab, expand: { ...exp, shadowRecovery: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Recuperar Altas</span>
                <span className="slider-val">{Math.round(exp.highlightRecovery * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-50}
                max={50}
                value={Math.round(exp.highlightRecovery * 100)}
                onChange={(e) =>
                  onChange({
                    ...lab,
                    expand: { ...exp, highlightRecovery: Number(e.target.value) / 100 },
                  })
                }
              />
            </div>
          </>
        )}
      </div>

      {/* F. PRINT FILM */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Print Film (Copia Positiva)</span>
          <MiniSwitch
            checked={pr.enabled}
            onChange={(enabled) => onChange({ ...lab, print: { ...pr, enabled } })}
          />
        </div>
        <select
          className="select-input"
          value={pr.profileId}
          onChange={(e) =>
            onChange({ ...lab, print: { ...pr, profileId: e.target.value, enabled: true } })
          }
        >
          {PRINT_FILM_PROFILES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {pr.enabled && PRINT_FILM_PROFILES.find((p) => p.id === pr.profileId)?.resolveFilmLut && (
          <>
            <div className="field-hint" style={{ fontSize: 10, margin: '4px 0', color: printLutStatus === 'missing' ? 'var(--danger)' : 'var(--text-secondary)' }}>
              {printLutStatus === 'missing'
                ? 'No encuentro esta LUT en la carpeta de LUTs de Resolve: la etapa queda en bypass.'
                : printLutStatus === 'loading'
                  ? 'Cargando LUT oficial de Resolve…'
                  : 'LUT oficial de Resolve · entrada Cineon'}
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Printer lights</span>
                <span className="slider-val">{pr.exposure >= 0 ? '+' : ''}{pr.exposure.toFixed(2)} stop</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-100}
                max={100}
                value={Math.round(pr.exposure * 100)}
                onChange={(e) => onChange({ ...lab, print: { ...pr, exposure: Number(e.target.value) / 100 } })}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Intensidad de la copia</span>
                <span className="slider-val">{Math.round((pr.lutMix ?? 1) * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round((pr.lutMix ?? 1) * 100)}
                onChange={(e) => onChange({ ...lab, print: { ...pr, lutMix: Number(e.target.value) / 100 } })}
              />
            </div>
          </>
        )}
        {pr.enabled && !PRINT_FILM_PROFILES.find((p) => p.id === pr.profileId)?.resolveFilmLut && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Exposición Print</span>
                <span className="slider-val">{pr.exposure.toFixed(2)}</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-100}
                max={100}
                value={Math.round(pr.exposure * 100)}
                onChange={(e) =>
                  onChange({ ...lab, print: { ...pr, exposure: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Contraste Print</span>
                <span className="slider-val">{Math.round(pr.contrast * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-40}
                max={50}
                value={Math.round(pr.contrast * 100)}
                onChange={(e) =>
                  onChange({ ...lab, print: { ...pr, contrast: Number(e.target.value) / 100 } })
                }
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span>Densidad Print</span>
                <span className="slider-val">{Math.round(pr.density * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(pr.density * 100)}
                onChange={(e) =>
                  onChange({ ...lab, print: { ...pr, density: Number(e.target.value) / 100 } })
                }
              />
            </div>
          </>
        )}
      </div>

      {/* G. CMY COLOR HEAD */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>CMY Color Head (Sustractivo)</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="text-link"
              onClick={() => onChange({ ...lab, cmyHead: DEFAULT_PHOTOCHEMICAL_LAB.cmyHead })}
            >
              <RotateCcw size={10} />
            </button>
            <MiniSwitch
              checked={cmy.enabled}
              onChange={(enabled) => onChange({ ...lab, cmyHead: { ...cmy, enabled } })}
            />
          </div>
        </div>
        {cmy.enabled && (
          <>
            {(
              [
                ['cyan', 'Cian ↔ Rojo'],
                ['magenta', 'Magenta ↔ Verde'],
                ['yellow', 'Amarillo ↔ Azul'],
              ] as const
            ).map(([k, lbl]) => (
              <div className="slider-row" key={k}>
                <div className="slider-head">
                  <span>{lbl}</span>
                  <span className="slider-val">
                    {cmy[k] >= 0 ? '+' : ''}
                    {Math.round(cmy[k] * 100)}
                  </span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={-100}
                  max={100}
                  value={Math.round(cmy[k] * 100)}
                  onChange={(e) =>
                    onChange({
                      ...lab,
                      cmyHead: { ...cmy, [k]: Number(e.target.value) / 100 },
                    })
                  }
                />
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
};

export const OpticalEffectsTab: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 1. FILM GRAIN (8mm / 16mm / 35mm / 65mm) */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Film Grain (Estocástico GPU)</span>
          <MiniSwitch
            checked={ft.grainEnabled}
            onChange={(grainEnabled) => onChange({ ...ft, grainEnabled })}
          />
        </div>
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

      {/* 2. INDEPENDENT HALATION */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Halation (Fotoquímica)</span>
          <MiniSwitch
            checked={ft.halationEnabled}
            onChange={(halationEnabled) => onChange({ ...ft, halationEnabled })}
          />
        </div>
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
                  onChange={(e) =>
                    onChange({ ...ft, halationThreshold: Number(e.target.value) / 100 })
                  }
                />
                <input
                  type="range"
                  className="range-input"
                  min={30}
                  max={200}
                  value={Math.round(ft.halationRadius * 100)}
                  onChange={(e) =>
                    onChange({ ...ft, halationRadius: Number(e.target.value) / 100 })
                  }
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

      {/* 3. INDEPENDENT BLOOM / GLOW */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Bloom / Glow Óptico</span>
          <MiniSwitch
            checked={ft.bloomEnabled}
            onChange={(bloomEnabled) => onChange({ ...ft, bloomEnabled })}
          />
        </div>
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

      {/* 4. VIGNETTE / POWER WINDOW */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Viñeta / Power Window Radial</span>
          <MiniSwitch
            checked={ft.vignetteEnabled}
            onChange={(vignetteEnabled) => onChange({ ...ft, vignetteEnabled })}
          />
        </div>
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

      {/* 5. FILM DAMAGE */}
      <div className="pg-section">
        <div className="pg-sec-head">
          <span>Film Damage (Polvo / Rayones)</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              className="text-link"
              onClick={() => onChange({ ...DEFAULT_FILM_TEXTURE, frameIndex: ft.frameIndex })}
              title="Restablecer toda la óptica"
            >
              <RotateCcw size={10} />
            </button>
            <MiniSwitch
              checked={ft.damageEnabled}
              onChange={(damageEnabled) => onChange({ ...ft, damageEnabled })}
            />
          </div>
        </div>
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
};
