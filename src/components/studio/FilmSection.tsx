import React, { useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import {
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from '../../engine/photochemicalEngine';
import {
  evalHurterDriffieldDensity,
  GsFilmProfileV2,
} from '../../engine/filmResponseEngine';
import {
  listGsFilmProfiles,
  registerGsFilmProfileFromJson,
  resolveGsFilmProfile,
} from '../../engine/filmProfileRegistry';
import { StudioSectionHeader } from './StudioSwitch';

/** Compact real-time SVG visualization of the active stock's H&D D-log10(E) characteristic curve */
const HDCurvePreview: React.FC<{
  profile: GsFilmProfileV2;
  pushPullEv: number;
  devContrast: number;
}> = ({ profile, pushPullEv, devContrast }) => {
  const paths = useMemo(() => {
    const W = 216;
    const H = 64;
    const padX = 8;
    const padY = 6;
    const buildPath = (ch: 'r' | 'g' | 'b') => {
      const curve = profile.hdCurves[ch];
      const pts: string[] = [];
      const steps = 36;
      for (let i = 0; i <= steps; i++) {
        const ev = -4.5 + (9.5 * i) / steps; // -4.5 EV .. +5.0 EV
        const log10RelE = ev * Math.LOG10E * Math.LN2;
        const d = evalHurterDriffieldDensity(log10RelE, curve, pushPullEv, devContrast);
        const normY = (d - 0.05) / 3.1;
        const x = padX + (i / steps) * (W - padX * 2);
        const y = H - padY - Math.max(0, Math.min(1, normY)) * (H - padY * 2);
        pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
      }
      return pts.join(' ');
    };
    return { r: buildPath('r'), g: buildPath('g'), b: buildPath('b') };
  }, [profile, pushPullEv, devContrast]);

  return (
    <div
      style={{
        marginTop: 6,
        marginBottom: 4,
        borderRadius: 6,
        background: 'rgba(15, 23, 42, 0.55)',
        border: '1px solid rgba(148, 163, 184, 0.14)',
        padding: '4px 6px',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 9.5,
          color: 'var(--text-secondary)',
          marginBottom: 2,
        }}
      >
        <span>Curva H&amp;D · D-log10(E)</span>
        <span>
          ISO {profile.iso} · γ {profile.hdCurves.g.gamma.toFixed(2)} · Dmax{' '}
          {profile.hdCurves.g.dMax.toFixed(2)}
        </span>
      </div>
      <svg viewBox="0 0 216 64" style={{ width: '100%', height: 54, display: 'block' }}>
        <line x1="103" y1="4" x2="103" y2="60" stroke="rgba(148,163,184,0.18)" strokeDasharray="2 2" />
        <path d={paths.b} fill="none" stroke="rgba(96,165,250,0.75)" strokeWidth="1.3" />
        <path d={paths.g} fill="none" stroke="rgba(74,222,128,0.85)" strokeWidth="1.4" />
        <path d={paths.r} fill="none" stroke="rgba(248,113,113,0.9)" strokeWidth="1.4" />
      </svg>
    </div>
  );
};

export interface FilmSectionProps {
  lab: PhotochemicalLabState;
  onChange: (next: PhotochemicalLabState) => void;
}

export const FilmSection: React.FC<FilmSectionProps> = ({ lab, onChange }) => {
  const neg = lab.negative;
  const dev = lab.developer;
  const cmp = lab.compression;
  const exp = lab.expand;
  const cmy = lab.cmyHead;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [profileListVersion, setProfileListVersion] = useState(0);
  const [importMsg, setImportMsg] = useState<string | null>(null);

  const profiles = useMemo(() => listGsFilmProfiles(), [profileListVersion]);
  const activeProfile = useMemo(() => resolveGsFilmProfile(neg.profileId), [neg.profileId, profileListVersion]);
  const engineMode = neg.engineMode ?? 'physical_hd';
  const dirStrength = neg.dirCouplerStrength ?? 1.0;

  const handleImportGsFilm = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const res = registerGsFilmProfileFromJson(text);
    if (!res.ok || !res.profile) {
      setImportMsg(`Error .gsfilm.json: ${res.errors[0] ?? 'Formato inválido'}`);
      return;
    }
    setProfileListVersion((v) => v + 1);
    if (res.profile.category !== 'print') {
      onChange({
        ...lab,
        negative: { ...neg, profileId: res.profile.id, enabled: true, engineMode: 'physical_hd' },
      });
      setImportMsg(`Perfil cargado: ${res.profile.name}`);
    } else {
      onChange({
        ...lab,
        print: { ...lab.print, profileId: res.profile.id, enabled: true, engineMode: 'physical_hd' },
      });
      setImportMsg(`Print stock cargado: ${res.profile.name}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* FILM NEGATIVE + H&D + DIR */}
      <div className="pg-section">
        <StudioSectionHeader
          title="Negativo H&D + DIR"
          badge={engineMode === 'physical_hd' ? 'H&D Físico' : 'Legacy'}
          enabled={neg.enabled}
          onToggle={(enabled) => onChange({ ...lab, negative: { ...neg, enabled } })}
          onReset={() => onChange({ ...lab, negative: DEFAULT_PHOTOCHEMICAL_LAB.negative })}
          resetTitle="Restablecer Negativo"
        />

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <select
            className="select-input"
            style={{ flex: 1 }}
            value={activeProfile.id}
            onChange={(e) =>
              onChange({
                ...lab,
                negative: { ...neg, profileId: e.target.value, enabled: true },
              })
            }
          >
            <optgroup label="Negativo Color (.gsfilm.json)">
              {profiles
                .filter((p) => p.category === 'negative-color')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Diapositiva / Slide (.gsfilm.json)">
              {profiles
                .filter((p) => p.category === 'slide')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Blanco y Negro (.gsfilm.json)">
              {profiles
                .filter((p) => p.category === 'negative-bw')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
          </select>

          <button
            className="btn-ghost"
            style={{ padding: '5px 7px', fontSize: 10 }}
            title="Cargar perfil comunitario .gsfilm.json"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={11} />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.gsfilm.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              void handleImportGsFilm(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>

        {importMsg && (
          <div className="field-hint" style={{ fontSize: 10, marginTop: 4 }}>
            {importMsg}
          </div>
        )}

        {neg.enabled && (
          <>
            <HDCurvePreview
              profile={activeProfile}
              pushPullEv={neg.pushPullEv}
              devContrast={dev.enabled ? dev.contrast : 0}
            />

            <div className="seg-group" style={{ width: '100%', marginBottom: 4 }}>
              <button
                className={`seg-btn ${engineMode === 'physical_hd' ? 'active' : ''}`}
                style={{ flex: 1, fontSize: 10 }}
                onClick={() =>
                  onChange({ ...lab, negative: { ...neg, engineMode: 'physical_hd' } })
                }
              >
                Motor H&amp;D + CMY
              </button>
              <button
                className={`seg-btn ${engineMode === 'legacy_rec709' ? 'active' : ''}`}
                style={{ flex: 1, fontSize: 10 }}
                onClick={() =>
                  onChange({ ...lab, negative: { ...neg, engineMode: 'legacy_rec709' } })
                }
              >
                Legacy v2.7
              </button>
            </div>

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
                <span>Densidad óptica CMY</span>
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

            {engineMode === 'physical_hd' && activeProfile.category !== 'negative-bw' && (
              <div className="slider-row">
                <div className="slider-head">
                  <span>Acopladores DIR (Intercapa)</span>
                  <span className="slider-val">{Math.round(dirStrength * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={200}
                  value={Math.round(dirStrength * 100)}
                  onChange={(e) =>
                    onChange({
                      ...lab,
                      negative: { ...neg, dirCouplerStrength: Number(e.target.value) / 100 },
                    })
                  }
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* FILM DEVELOPER */}
      <div className="pg-section">
        <StudioSectionHeader
          title="Revelado (Developer)"
          enabled={dev.enabled}
          onToggle={(enabled) => onChange({ ...lab, developer: { ...dev, enabled } })}
          onReset={() => onChange({ ...lab, developer: DEFAULT_PHOTOCHEMICAL_LAB.developer })}
        />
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

      {/* FILM COMPRESSION */}
      <div className="pg-section">
        <StudioSectionHeader
          title="Compresión Altas Luces"
          enabled={cmp.enabled}
          onToggle={(enabled) => onChange({ ...lab, compression: { ...cmp, enabled } })}
        />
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

      {/* FILM EXPAND */}
      <div className="pg-section">
        <StudioSectionHeader
          title="Film Expand (Rango)"
          enabled={exp.enabled}
          onToggle={(enabled) => onChange({ ...lab, expand: { ...exp, enabled } })}
        />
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

      {/* CMY COLOR HEAD */}
      <div className="pg-section">
        <StudioSectionHeader
          title="CMY Color Head (Sustractivo)"
          badge="Beer-Lambert"
          enabled={cmy.enabled}
          onToggle={(enabled) => onChange({ ...lab, cmyHead: { ...cmy, enabled } })}
          onReset={() => onChange({ ...lab, cmyHead: DEFAULT_PHOTOCHEMICAL_LAB.cmyHead })}
        />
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
