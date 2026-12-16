import React, { useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  clonePhotoColorGrading,
  DEFAULT_PHOTO_COLOR_GRADING,
  DEFAULT_PHOTO_COLOR_WHEEL,
  isPhotoColorGradingIdentity,
  PhotoColorGradingState,
  PhotoColorWheel,
} from '../../engine/photoColorGradingEngine';

interface PhotoColorGradingPanelProps {
  value?: PhotoColorGradingState;
  disabled?: boolean;
  onChange: (next: PhotoColorGradingState) => void;
}

const WHEEL_SIZE = 74;
const WHEEL_R = 32;
const WHEEL_C = WHEEL_SIZE / 2;

const WheelControl: React.FC<{
  label: string;
  wheel: PhotoColorWheel;
  disabled?: boolean;
  onChange: (w: PhotoColorWheel) => void;
}> = ({ label, wheel, disabled, onChange }) => {
  const svgRef = useRef<SVGSVGElement>(null);

  const updateFromPointer = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg || disabled) return;
    const rect = svg.getBoundingClientRect();
    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);
    const maxR = rect.width * 0.44;
    const dist = Math.min(1, Math.hypot(dx, dy) / Math.max(1, maxR));
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    onChange({
      ...wheel,
      hue: Math.round(deg),
      sat: Math.round(dist * 100),
    });
  };

  const rad = (wheel.hue * Math.PI) / 180;
  const distPx = (wheel.sat / 100) * (WHEEL_R - 3);
  const dotX = WHEEL_C + Math.cos(rad) * distPx;
  const dotY = WHEEL_C + Math.sin(rad) * distPx;
  const activeColor = wheel.sat > 1 ? `hsl(${wheel.hue}, 82%, 56%)` : '#8e98a8';

  return (
    <div className="ps-cg-wheel-card">
      <div className="ps-cg-wheel-head">
        <span>{label}</span>
        <span className="ps-cg-wheel-val">
          {wheel.sat > 0 ? `${Math.round(wheel.hue)}° · ${Math.round(wheel.sat)}%` : '0%'}
        </span>
      </div>
      <div
        className="ps-cg-wheel-ring"
        style={{ width: WHEEL_SIZE, height: WHEEL_SIZE }}
        onDoubleClick={() => !disabled && onChange({ ...DEFAULT_PHOTO_COLOR_WHEEL })}
        title="Arrastra para teñir · Doble clic para restablecer"
      >
        <svg
          ref={svgRef}
          width={WHEEL_SIZE}
          height={WHEEL_SIZE}
          viewBox={`0 0 ${WHEEL_SIZE} ${WHEEL_SIZE}`}
          style={{ display: 'block', cursor: disabled ? 'default' : 'crosshair', touchAction: 'none' }}
          onPointerDown={(e) => {
            if (disabled) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            updateFromPointer(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (disabled || !(e.buttons & 1)) return;
            updateFromPointer(e.clientX, e.clientY);
          }}
        >
          <circle cx={WHEEL_C} cy={WHEEL_C} r={WHEEL_R} fill="rgba(16,18,24,0.88)" stroke="rgba(255,255,255,0.16)" strokeWidth={1.2} />
          <line x1={WHEEL_C - WHEEL_R} y1={WHEEL_C} x2={WHEEL_C + WHEEL_R} y2={WHEEL_C} stroke="rgba(255,255,255,0.08)" strokeWidth={1} />
          <line x1={WHEEL_C} y1={WHEEL_C - WHEEL_R} x2={WHEEL_C} y2={WHEEL_C + WHEEL_R} stroke="rgba(255,255,255,0.08)" strokeWidth={1} />
          <line x1={WHEEL_C} y1={WHEEL_C} x2={dotX} y2={dotY} stroke={activeColor} strokeWidth={1.4} strokeOpacity={0.85} />
          <circle cx={dotX} cy={dotY} r={4.5} fill={activeColor} stroke="#fff" strokeWidth={1.2} />
        </svg>
      </div>
      <input
        type="range"
        className="range-input"
        min={-50}
        max={50}
        disabled={disabled}
        value={Math.round(wheel.lum)}
        onChange={(e) => onChange({ ...wheel, lum: Number(e.target.value) })}
        onDoubleClick={() => onChange({ ...wheel, lum: 0 })}
        title={`Luminancia ${label}: ${wheel.lum >= 0 ? '+' : ''}${Math.round(wheel.lum)} (doble clic reset)`}
      />
    </div>
  );
};

export const PhotoColorGradingPanel: React.FC<PhotoColorGradingPanelProps> = ({
  value,
  disabled,
  onChange,
}) => {
  const cg = clonePhotoColorGrading(value);
  const edited = !isPhotoColorGradingIdentity(cg);

  return (
    <div className="pg-section">
      <div className="pg-sec-head">
        <span>Color Grading (3 vías) {edited && <em className="pg-dot-ind">●</em>}</span>
        {edited && (
          <button
            type="button"
            className="text-link"
            onClick={() => onChange(clonePhotoColorGrading(DEFAULT_PHOTO_COLOR_GRADING))}
          >
            <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
          </button>
        )}
      </div>

      <div className="ps-cg-wheels-row">
        <WheelControl
          label="Sombras"
          wheel={cg.shadows}
          disabled={disabled}
          onChange={(shadows) => onChange({ ...cg, shadows })}
        />
        <WheelControl
          label="Medios"
          wheel={cg.midtones}
          disabled={disabled}
          onChange={(midtones) => onChange({ ...cg, midtones })}
        />
        <WheelControl
          label="Luces"
          wheel={cg.highlights}
          disabled={disabled}
          onChange={(highlights) => onChange({ ...cg, highlights })}
        />
      </div>

      <div className="slider-row" style={{ marginTop: 8 }}>
        <div className="slider-head">
          <span>Mezcla (Blending)</span>
          <span className="slider-val">{Math.round(cg.blending)}%</span>
        </div>
        <input
          type="range"
          className="range-input"
          min={0}
          max={100}
          disabled={disabled}
          value={Math.round(cg.blending)}
          onChange={(e) => onChange({ ...cg, blending: Number(e.target.value) })}
          onDoubleClick={() => onChange({ ...cg, blending: 50 })}
        />
      </div>

      <div className="slider-row">
        <div className="slider-head">
          <span>Balance (Sombras ↔ Luces)</span>
          <span className="slider-val">{cg.balance >= 0 ? `+${Math.round(cg.balance)}` : Math.round(cg.balance)}</span>
        </div>
        <input
          type="range"
          className="range-input"
          min={-100}
          max={100}
          disabled={disabled}
          value={Math.round(cg.balance)}
          onChange={(e) => onChange({ ...cg, balance: Number(e.target.value) })}
          onDoubleClick={() => onChange({ ...cg, balance: 0 })}
        />
      </div>
    </div>
  );
};
