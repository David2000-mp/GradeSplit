import React from 'react';
import { ChevronDown, Disc, RotateCcw, Sparkles, Wand2 } from 'lucide-react';
import {
  clonePhotoOptics,
  DEFAULT_PHOTO_OPTICS,
  PhotoOpticsState,
} from '../../engine/photoOpticsEngine';

interface PhotoOpticsPanelProps {
  value?: PhotoOpticsState;
  disabled?: boolean;
  lensModel?: string;
  focalLengthMm?: number;
  onChange: (next: PhotoOpticsState) => void;
}

export const PhotoOpticsPanel: React.FC<PhotoOpticsPanelProps> = ({
  value,
  disabled,
  lensModel,
  focalLengthMm,
  onChange,
}) => {
  const opt = clonePhotoOptics(value);
  const filmActive = opt.grainAmount > 0.25 || opt.halationAmount > 0.25;
  const lensActive =
    Math.abs(opt.vignetteAmount) > 0.25 ||
    Math.abs(opt.caRedCyan) > 0.25 ||
    Math.abs(opt.caBlueYellow) > 0.25 ||
    opt.defringeAmount > 0.25 ||
    Math.abs(opt.lensVignette) > 0.25;

  const patch = (p: Partial<PhotoOpticsState>) => onChange({ ...opt, ...p });

  return (
    <>
      {/* Film Grain + Halation */}
      <details className="ps-accordion" open={filmActive}>
        <summary className="ps-accordion-head">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={11} /> Grano Fílmico y Halación {filmActive && <em className="pg-dot-ind">●</em>}
          </span>
          <ChevronDown size={12} className="ps-acc-chev" />
        </summary>
        <div className="ps-accordion-body">
          <div className="slider-row">
            <div className="slider-head">
              <span>Grano orgánico (PCG32)</span>
              <span className="slider-val">{Math.round(opt.grainAmount)}</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              disabled={disabled}
              value={Math.round(opt.grainAmount)}
              onChange={(e) => patch({ grainAmount: Number(e.target.value) })}
              onDoubleClick={() => patch({ grainAmount: 0 })}
            />
          </div>

          {opt.grainAmount > 0.25 && (
            <>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Tamaño de grano</span>
                  <span className="slider-val">{opt.grainSize.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={5}
                  max={30}
                  disabled={disabled}
                  value={Math.round(opt.grainSize * 10)}
                  onChange={(e) => patch({ grainSize: Number(e.target.value) / 10 })}
                  onDoubleClick={() => patch({ grainSize: 1.2 })}
                />
              </div>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Rugosidad (Clumping)</span>
                  <span className="slider-val">{Math.round(opt.grainRoughness)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={100}
                  disabled={disabled}
                  value={Math.round(opt.grainRoughness)}
                  onChange={(e) => patch({ grainRoughness: Number(e.target.value) })}
                  onDoubleClick={() => patch({ grainRoughness: 50 })}
                />
              </div>
            </>
          )}

          <div className="slider-row" style={{ marginTop: 4 }}>
            <div className="slider-head">
              <span>Halación fílmica</span>
              <span className="slider-val">{Math.round(opt.halationAmount)}</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              disabled={disabled}
              value={Math.round(opt.halationAmount)}
              onChange={(e) => patch({ halationAmount: Number(e.target.value) })}
              onDoubleClick={() => patch({ halationAmount: 0 })}
            />
          </div>

          {opt.halationAmount > 0.25 && (
            <>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Umbral altas luces</span>
                  <span className="slider-val">{Math.round(opt.halationThreshold * 100)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={50}
                  max={98}
                  disabled={disabled}
                  value={Math.round(opt.halationThreshold * 100)}
                  onChange={(e) => patch({ halationThreshold: Number(e.target.value) / 100 })}
                  onDoubleClick={() => patch({ halationThreshold: 0.8 })}
                />
              </div>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Dispersión (Spread)</span>
                  <span className="slider-val">{opt.halationSpread.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={5}
                  max={30}
                  disabled={disabled}
                  value={Math.round(opt.halationSpread * 10)}
                  onChange={(e) => patch({ halationSpread: Number(e.target.value) / 10 })}
                  onDoubleClick={() => patch({ halationSpread: 1.4 })}
                />
              </div>
            </>
          )}
        </div>
      </details>

      {/* Post-Crop Vignette + Optical Lens Corrections */}
      <details className="ps-accordion" open={lensActive}>
        <summary className="ps-accordion-head">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Disc size={11} /> Viñeta y Corrección Óptica / CA {lensActive && <em className="pg-dot-ind">●</em>}
          </span>
          <ChevronDown size={12} className="ps-acc-chev" />
        </summary>
        <div className="ps-accordion-body">
          <div className="slider-row">
            <div className="slider-head">
              <span>Viñeta artística</span>
              <span className="slider-val">
                {opt.vignetteAmount >= 0 ? `+${Math.round(opt.vignetteAmount)}` : Math.round(opt.vignetteAmount)}
              </span>
            </div>
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              disabled={disabled}
              value={Math.round(opt.vignetteAmount)}
              onChange={(e) => patch({ vignetteAmount: Number(e.target.value) })}
              onDoubleClick={() => patch({ vignetteAmount: 0 })}
            />
          </div>

          {Math.abs(opt.vignetteAmount) > 0.25 && (
            <>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Punto medio</span>
                  <span className="slider-val">{Math.round(opt.vignetteMidpoint)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={100}
                  disabled={disabled}
                  value={Math.round(opt.vignetteMidpoint)}
                  onChange={(e) => patch({ vignetteMidpoint: Number(e.target.value) })}
                  onDoubleClick={() => patch({ vignetteMidpoint: 50 })}
                />
              </div>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Desvanecimiento (Feather)</span>
                  <span className="slider-val">{Math.round(opt.vignetteFeather)}%</span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={0}
                  max={100}
                  disabled={disabled}
                  value={Math.round(opt.vignetteFeather)}
                  onChange={(e) => patch({ vignetteFeather: Number(e.target.value) })}
                  onDoubleClick={() => patch({ vignetteFeather: 60 })}
                />
              </div>
              <div className="slider-row">
                <div className="slider-head">
                  <span>Redondez</span>
                  <span className="slider-val">
                    {opt.vignetteRoundness >= 0 ? `+${Math.round(opt.vignetteRoundness)}` : Math.round(opt.vignetteRoundness)}
                  </span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={-100}
                  max={100}
                  disabled={disabled}
                  value={Math.round(opt.vignetteRoundness)}
                  onChange={(e) => patch({ vignetteRoundness: Number(e.target.value) })}
                  onDoubleClick={() => patch({ vignetteRoundness: 0 })}
                />
              </div>
            </>
          )}

          <div className="slider-row" style={{ marginTop: 4 }}>
            <div className="slider-head">
              <span>AC Rojo / Cian (Lente)</span>
              <span className="slider-val">
                {opt.caRedCyan >= 0 ? `+${Math.round(opt.caRedCyan)}` : Math.round(opt.caRedCyan)}
              </span>
            </div>
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              disabled={disabled}
              value={Math.round(opt.caRedCyan)}
              onChange={(e) => patch({ caRedCyan: Number(e.target.value) })}
              onDoubleClick={() => patch({ caRedCyan: 0 })}
            />
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>AC Azul / Amarillo (Lente)</span>
              <span className="slider-val">
                {opt.caBlueYellow >= 0 ? `+${Math.round(opt.caBlueYellow)}` : Math.round(opt.caBlueYellow)}
              </span>
            </div>
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              disabled={disabled}
              value={Math.round(opt.caBlueYellow)}
              onChange={(e) => patch({ caBlueYellow: Number(e.target.value) })}
              onDoubleClick={() => patch({ caBlueYellow: 0 })}
            />
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>Defringe (halo púrpura/verde)</span>
              <span className="slider-val">{Math.round(opt.defringeAmount)}</span>
            </div>
            <input
              type="range"
              className="range-input"
              min={0}
              max={100}
              disabled={disabled}
              value={Math.round(opt.defringeAmount)}
              onChange={(e) => patch({ defringeAmount: Number(e.target.value) })}
              onDoubleClick={() => patch({ defringeAmount: 0 })}
            />
          </div>

          <div className="slider-row">
            <div className="slider-head">
              <span>Compensar viñeteo de lente</span>
              <span className="slider-val">
                {opt.lensVignette >= 0 ? `+${Math.round(opt.lensVignette)}` : Math.round(opt.lensVignette)}
              </span>
            </div>
            <input
              type="range"
              className="range-input"
              min={-100}
              max={100}
              disabled={disabled}
              value={Math.round(opt.lensVignette)}
              onChange={(e) => patch({ lensVignette: Number(e.target.value) })}
              onDoubleClick={() => patch({ lensVignette: 0 })}
            />
          </div>

          <button
            type="button"
            className="btn btn-sm"
            disabled={disabled}
            style={{ width: '100%', marginTop: 4 }}
            title={
              lensModel || focalLengthMm
                ? `Auto-corrección óptica calibrada desde EXIF: ${lensModel || ''} ${focalLengthMm ? `${Math.round(focalLengthMm)}mm` : ''}`.trim()
                : 'Aplica compensación óptica equilibrada (viñeteo de lente + defringe suave)'
            }
            onClick={() => {
              const fl = focalLengthMm && focalLengthMm > 0 ? focalLengthMm : 35;
              const isWide = fl <= 28;
              const isTele = fl >= 85;
              patch({
                lensVignette: isWide ? 28 : isTele ? 14 : 20,
                defringeAmount: isWide ? 24 : 18,
                caRedCyan: isWide ? -6 : -3,
                caBlueYellow: isWide ? 4 : 2,
              });
            }}
          >
            <Wand2 size={10} />{' '}
            {focalLengthMm && focalLengthMm > 0
              ? `Auto Lente EXIF (${Math.round(focalLengthMm)}mm)`
              : 'Auto Lente (Óptica)'}
          </button>

          {(filmActive || lensActive) && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: '100%', marginTop: 4 }}
              onClick={() => onChange({ ...DEFAULT_PHOTO_OPTICS })}
            >
              <RotateCcw size={10} /> Restablecer óptica
            </button>
          )}
        </div>
      </details>
    </>
  );
};
