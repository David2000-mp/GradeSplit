import React, { useMemo } from 'react';
import {
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from '../../engine/photochemicalEngine';
import { PRINT_FILM_PROFILES } from '../../engine/photochemicalProfiles';
import { listGsPrintProfiles, resolveGsPrintProfile } from '../../engine/filmProfileRegistry';
import { StudioSectionHeader } from './StudioSwitch';

export interface PrintSectionProps {
  lab: PhotochemicalLabState;
  onChange: (next: PhotochemicalLabState) => void;
  printLutStatus?: 'none' | 'loading' | 'ready' | 'missing';
}

export const PrintSection: React.FC<PrintSectionProps> = ({
  lab,
  onChange,
  printLutStatus = 'none',
}) => {
  const pr = lab.print;
  const gsPrints = useMemo(() => listGsPrintProfiles(), []);
  const resolvePrints = useMemo(
    () => PRINT_FILM_PROFILES.filter((p) => Boolean(p.resolveFilmLut)),
    []
  );

  const isResolveLut = Boolean(resolvePrints.find((p) => p.id === pr.profileId));
  const resolvedGsPrint = useMemo(() => resolveGsPrintProfile(pr.profileId), [pr.profileId]);
  const selectedId = isResolveLut ? pr.profileId : (resolvedGsPrint?.id ?? 'gs-print-cinema-d65');

  const pR = pr.printerLightR ?? 0;
  const pG = pr.printerLightG ?? 0;
  const pB = pr.printerLightB ?? 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="pg-section">
        <StudioSectionHeader
          title="Print Film (Copia Positiva)"
          badge={isResolveLut ? 'Resolve LUT' : 'H&D Print'}
          enabled={pr.enabled}
          onToggle={(enabled) => onChange({ ...lab, print: { ...pr, enabled } })}
          onReset={() => onChange({ ...lab, print: DEFAULT_PHOTOCHEMICAL_LAB.print })}
          resetTitle="Restablecer Print Film"
        />

        <select
          className="select-input"
          value={selectedId}
          onChange={(e) =>
            onChange({ ...lab, print: { ...pr, profileId: e.target.value, enabled: true } })
          }
        >
          <optgroup label="GradeSplitFilm Print Stocks (.gsfilm.json)">
            {gsPrints.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="LUTs oficiales de DaVinci Resolve (Cineon)">
            {resolvePrints.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
        </select>

        {pr.enabled && isResolveLut && (
          <div
            className="field-hint"
            style={{
              fontSize: 10,
              margin: '4px 0',
              color: printLutStatus === 'missing' ? 'var(--danger)' : 'var(--text-secondary)',
            }}
          >
            {printLutStatus === 'missing'
              ? 'No encuentro esta LUT en la carpeta de LUTs de Resolve: la etapa queda en bypass.'
              : printLutStatus === 'loading'
                ? 'Cargando LUT oficial de Resolve…'
                : 'LUT oficial de Resolve · entrada Cineon'}
          </div>
        )}

        {pr.enabled && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Exposición Printer Lights</span>
                <span className="slider-val">
                  {pr.exposure >= 0 ? '+' : ''}
                  {pr.exposure.toFixed(2)} EV
                </span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-150}
                max={150}
                value={Math.round(pr.exposure * 100)}
                onChange={(e) =>
                  onChange({ ...lab, print: { ...pr, exposure: Number(e.target.value) / 100 } })
                }
              />
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <span>RGB Printer Lights (pts)</span>
                <span className="slider-val">
                  R {pR >= 0 ? `+${pR}` : pR} · G {pG >= 0 ? `+${pG}` : pG} · B{' '}
                  {pB >= 0 ? `+${pB}` : pB}
                </span>
              </div>
              <div className="field-grid-3">
                <input
                  type="range"
                  className="range-input"
                  min={-24}
                  max={24}
                  title="Printer Light Red (pts)"
                  value={Math.round(pR * 2)}
                  onChange={(e) =>
                    onChange({
                      ...lab,
                      print: { ...pr, printerLightR: Number(e.target.value) / 2 },
                    })
                  }
                />
                <input
                  type="range"
                  className="range-input"
                  min={-24}
                  max={24}
                  title="Printer Light Green (pts)"
                  value={Math.round(pG * 2)}
                  onChange={(e) =>
                    onChange({
                      ...lab,
                      print: { ...pr, printerLightG: Number(e.target.value) / 2 },
                    })
                  }
                />
                <input
                  type="range"
                  className="range-input"
                  min={-24}
                  max={24}
                  title="Printer Light Blue (pts)"
                  value={Math.round(pB * 2)}
                  onChange={(e) =>
                    onChange({
                      ...lab,
                      print: { ...pr, printerLightB: Number(e.target.value) / 2 },
                    })
                  }
                />
              </div>
            </div>

            {!isResolveLut && (
              <>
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
                      onChange({
                        ...lab,
                        print: { ...pr, contrast: Number(e.target.value) / 100 },
                      })
                    }
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Densidad Print (Dmax)</span>
                    <span className="slider-val">{Math.round(pr.density * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    className="range-input"
                    min={0}
                    max={100}
                    value={Math.round(pr.density * 100)}
                    onChange={(e) =>
                      onChange({
                        ...lab,
                        print: { ...pr, density: Number(e.target.value) / 100 },
                      })
                    }
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Saturación Print</span>
                    <span className="slider-val">{Math.round(pr.saturation * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    className="range-input"
                    min={-50}
                    max={50}
                    value={Math.round(pr.saturation * 100)}
                    onChange={(e) =>
                      onChange({
                        ...lab,
                        print: { ...pr, saturation: Number(e.target.value) / 100 },
                      })
                    }
                  />
                </div>
              </>
            )}

            <div className="slider-row">
              <div className="slider-head">
                <span>Mezcla Print (Mix)</span>
                <span className="slider-val">{Math.round((pr.lutMix ?? 1) * 100)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round((pr.lutMix ?? 1) * 100)}
                onChange={(e) =>
                  onChange({ ...lab, print: { ...pr, lutMix: Number(e.target.value) / 100 } })
                }
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
};
