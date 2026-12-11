import React from 'react';
import {
  INPUT_COLOR_SPACES,
  InputColorSpaceId,
  WorkingColorSpaceId,
} from '../../engine/colorSpaceEngine';
import { PowerGradePrimaryAdjust } from '../../engine/powerGradeEngine';
import { StudioSectionHeader } from './StudioSwitch';

export interface InputSectionProps {
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  primary: PowerGradePrimaryAdjust;
  onInputSpaceChange: (space: InputColorSpaceId) => void;
  onWorkingSpaceChange: (space: WorkingColorSpaceId) => void;
  onPrimaryChange: (patch: Partial<PowerGradePrimaryAdjust>) => void;
}

export const InputSection: React.FC<InputSectionProps> = ({
  inputSpace,
  workingSpace,
  primary,
  onInputSpaceChange,
  onWorkingSpaceChange,
  onPrimaryChange,
}) => {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="pg-section">
        <StudioSectionHeader
          title="Input CST & Espacio de Trabajo"
          badge={workingSpace === 'dwg' ? 'DWG' : 'Rec.709'}
          onReset={() =>
            onPrimaryChange({ exposure: 0, temp: 0, tint: 0 })
          }
          resetTitle="Restablecer Exposición / WB"
        />

        <div className="field-row">
          <span className="field-label-row">Espacio de Cámara (Input OETF)</span>
          <select
            className="select-input"
            value={inputSpace}
            onChange={(e) => onInputSpaceChange(e.target.value as InputColorSpaceId)}
          >
            {INPUT_COLOR_SPACES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field-row" style={{ marginTop: 6 }}>
          <span className="field-label-row">Working Space</span>
          <div className="seg-group" style={{ width: '100%' }}>
            <button
              className={`seg-btn ${workingSpace === 'dwg' ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 10.5 }}
              onClick={() => onWorkingSpaceChange('dwg')}
            >
              DaVinci Wide Gamut
            </button>
            <button
              className={`seg-btn ${workingSpace === 'rec709' ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 10.5 }}
              onClick={() => onWorkingSpaceChange('rec709')}
            >
              Rec.709 Directo
            </button>
          </div>
        </div>

        <div className="slider-row" style={{ marginTop: 6 }}>
          <div className="slider-head">
            <span>Exposición Escena</span>
            <span className="slider-val">
              {primary.exposure >= 0 ? '+' : ''}
              {primary.exposure.toFixed(2)} EV
            </span>
          </div>
          <input
            type="range"
            className="range-input"
            min={-150}
            max={150}
            value={Math.round(primary.exposure * 100)}
            onChange={(e) => onPrimaryChange({ exposure: Number(e.target.value) / 100 })}
          />
        </div>

        <div className="slider-row">
          <div className="slider-head">
            <span>Temperatura · Tinte</span>
            <span className="slider-val">
              {Math.round(primary.temp * 100)} / {Math.round(primary.tint * 100)}
            </span>
          </div>
          <div className="field-grid-2">
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              value={Math.round(primary.temp * 100)}
              onChange={(e) => onPrimaryChange({ temp: Number(e.target.value) / 100 })}
            />
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              value={Math.round(primary.tint * 100)}
              onChange={(e) => onPrimaryChange({ tint: Number(e.target.value) / 100 })}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
