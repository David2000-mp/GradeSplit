import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { LoadedStill } from '../types';
import { LutMatchSettings } from '../engine/lutGenerator';
import { PRINT_FILM_PROFILES } from '../engine/photochemicalProfiles';
import { PrintLutStatus } from './usePrintFilmLut';

export interface VisorRefSuggestion {
  still: LoadedStill;
  affinityPct: number;
  lightLabel: string;
  sceneTag: string;
  limits: string[];
  predictedPct?: number;
}

const REAL_PRINTS = PRINT_FILM_PROFILES.filter((p) => p.resolveFilmLut);

/** Visor: references ranked by light for the Final image + optional real film print on the match LUT. */
export const VisorLightMatchBox: React.FC<{
  finalLabel: string | null;
  suggestions: VisorRefSuggestion[];
  activeRefId: string | null;
  onUseRef: (still: LoadedStill) => void;
  lutSettings: LutMatchSettings;
  onLutSettingsChange: (patch: Partial<LutMatchSettings>) => void;
  printLutStatus: PrintLutStatus;
}> = ({ finalLabel, suggestions, activeRefId, onUseRef, lutSettings, onLutSettingsChange, printLutStatus }) => {
  const pf = lutSettings.printFilm ?? null;
  const best = suggestions.reduce<VisorRefSuggestion | null>(
    (b, s) => ((s.predictedPct ?? -1) > (b?.predictedPct ?? -1) ? s : b),
    null
  );

  return (
    <div className="pg-section" style={{ marginBottom: 8 }}>
      {suggestions.length > 0 && (
        <div className="pg-top5-box">
          <div className="pg-sec-head" style={{ marginBottom: 4 }}>
            <span title={finalLabel ? `Para ${finalLabel}` : undefined}>Sugeridas</span>
          </div>
          <div className="pg-top5-list">
            {suggestions.slice(0, 3).map((m, idx) => (
              <div
                key={m.still.id}
                className={`pg-top5-row ${activeRefId === m.still.id ? 'active' : ''}`}
                onClick={() => onUseRef(m.still)}
                style={{ cursor: 'pointer', ['--i' as string]: idx } as React.CSSProperties}
                title={`${m.still.name}\n${m.lightLabel} · ${m.sceneTag}${m.limits.length ? `\n\nLímites:\n- ${m.limits.join('\n- ')}` : ''}\n\nClic: usar como Ref`}
              >
                <img src={m.still.thumbUrl} alt={m.still.name} className="pg-top5-thumb" />
                <div className="pg-top5-info">
                  <span className="pg-top5-name">
                    #{idx + 1} {m.lightLabel}
                    {best?.still.id === m.still.id && m.predictedPct != null ? ' · Sugerida' : ''}
                  </span>
                  <span className="pg-top5-sub">
                    {m.limits[0] && <AlertTriangle size={10} />}
                    {m.limits[0] && activeRefId === m.still.id ? m.limits[0] : m.sceneTag}
                  </span>
                </div>
                <strong className="pg-top5-score" title={`Afinidad ${m.affinityPct}% · el % es el parecido previsto con el match rápido real`}>
                  {m.predictedPct != null ? `${m.predictedPct}%` : '…'}
                </strong>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="pg-sec-head" style={{ marginTop: 10 }}>
        <span>Copia de película</span>
      </div>
      <select
        className="select-input"
        value={pf?.profileId ?? ''}
        onChange={(e) =>
          onLutSettingsChange({
            printFilm: e.target.value ? { profileId: e.target.value, exposure: pf?.exposure ?? 0, lutMix: pf?.lutMix ?? 1 } : null,
          })
        }
      >
        <option value="">Sin copia de película</option>
        {REAL_PRINTS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {pf && (
        <>
          <div style={{ fontSize: 10, margin: '4px 0', color: printLutStatus === 'missing' ? 'var(--danger)' : 'var(--text-secondary)' }}>
            {printLutStatus === 'missing'
              ? 'No encuentro esta LUT en la carpeta de LUTs de Resolve: la copia queda en bypass.'
              : printLutStatus === 'loading'
                ? 'Cargando LUT oficial de Resolve…'
                : 'Después del match · también en la LUT exportada'}
          </div>
          <div className="slider-row">
            <div className="slider-head">
              <span>Printer lights</span>
              <span className="slider-val">
                {pf.exposure >= 0 ? '+' : ''}
                {pf.exposure.toFixed(2)} stop
              </span>
            </div>
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              value={Math.round(pf.exposure * 100)}
              onChange={(e) => onLutSettingsChange({ printFilm: { ...pf, exposure: Number(e.target.value) / 100 } })}
            />
          </div>
          <div className="slider-row">
            <div className="slider-head">
              <span>Intensidad de la copia</span>
              <span className="slider-val">{Math.round(pf.lutMix * 100)}%</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              value={Math.round(pf.lutMix * 100)}
              onChange={(e) => onLutSettingsChange({ printFilm: { ...pf, lutMix: Number(e.target.value) / 100 } })}
            />
          </div>
        </>
      )}
    </div>
  );
};
