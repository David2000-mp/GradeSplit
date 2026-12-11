import React, { useState } from 'react';
import { DEFAULT_FILM_TEXTURE, FilmTextureSettings } from '../../engine/webglLutRenderer';
import {
  OpticalGpuBenchmarkReport,
  runOpticalGpuBenchmark,
} from '../../engine/opticalGpuBenchmark';
import { StudioSectionHeader } from './StudioSwitch';

export const OpticsSection: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => {
  const [bench, setBench] = useState<OpticalGpuBenchmarkReport | null>(null);
  const [benchErr, setBenchErr] = useState<string | null>(null);

  const handleRunGpuBench = () => {
    setBenchErr(null);
    try {
      setBench(runOpticalGpuBenchmark());
    } catch (err) {
      setBenchErr(err instanceof Error ? err.message : String(err));
    }
  };

  return (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
    {/* LENS OPTICS (CA + DIFFUSION) */}
    <div className="pg-section">
      <StudioSectionHeader
        title="Óptica de Lente (CA · Difusión)"
        badge="RGBA16F"
        onReset={() => onChange({ ...ft, chromaticAberration: 0, softFocus: 0 })}
        resetTitle="Restablecer Lente"
      />
      <div className="slider-row">
        <div className="slider-head">
          <span>Aberración Cromática Lateral</span>
          <span className="slider-val">{Math.round((ft.chromaticAberration ?? 0) * 100)}%</span>
        </div>
        <input
          type="range"
          className="range-input"
          min={0}
          max={100}
          value={Math.round((ft.chromaticAberration ?? 0) * 100)}
          onChange={(e) => onChange({ ...ft, chromaticAberration: Number(e.target.value) / 100 })}
        />
      </div>
      <div className="slider-row">
        <div className="slider-head">
          <span>Difusión Óptica (Pro-Mist)</span>
          <span className="slider-val">{Math.round((ft.softFocus ?? 0) * 100)}%</span>
        </div>
        <input
          type="range"
          className="range-input"
          min={0}
          max={100}
          value={Math.round((ft.softFocus ?? 0) * 100)}
          onChange={(e) => onChange({ ...ft, softFocus: Number(e.target.value) / 100 })}
        />
      </div>
      <button
        className="btn-ghost"
        style={{ width: '100%', marginTop: 6, fontSize: 10, padding: '5px 8px' }}
        onClick={handleRunGpuBench}
      >
        Benchmark GPU RGBA16F + Paridad CPU
      </button>
      {benchErr && (
        <div className="field-hint" style={{ fontSize: 10, color: 'var(--danger)', marginTop: 4 }}>
          {benchErr}
        </div>
      )}
      {bench && (
        <div
          data-testid="gpu-optics-bench-report"
          style={{
            marginTop: 6,
            padding: 6,
            borderRadius: 6,
            background: 'rgba(15, 23, 42, 0.65)',
            border: '1px solid rgba(148, 163, 184, 0.16)',
            fontSize: 9.5,
            lineHeight: 1.45,
            color: 'var(--text-secondary)',
            fontFamily: 'monospace',
          }}
        >
          <div style={{ color: '#c4b5fd', fontWeight: 700 }}>
            {bench.pixelFormat} · {bench.gpuRenderer}
          </div>
          {bench.resolutions.map((r) => (
            <div key={r.label}>
              {r.label}: {r.avgFrameMs} ms ({r.estimatedFps} FPS) · {r.vramMB} MB ({r.targets} FBOs)
            </div>
          ))}
          <div style={{ marginTop: 3, color: '#86efac' }}>
            Paridad GPU↔CPU MAE — Hal:{bench.parity.halation.mae} · Blm:{bench.parity.bloom.mae} ·
            Grn:{bench.parity.grain.mae} · Opt:{bench.parity.optics.mae} · Full:
            {bench.parity.fullStack.mae}
          </div>
        </div>
      )}
    </div>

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
};
