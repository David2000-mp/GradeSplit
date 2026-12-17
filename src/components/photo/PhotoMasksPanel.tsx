import React from 'react';
import { Circle, Eye, EyeOff, Layers, Plus, RotateCcw, Sliders, SunMedium, Trash2 } from 'lucide-react';
import {
  createDefaultPhotoMask,
  MAX_PHOTO_MASKS,
  PhotoLocalMask,
  PhotoMaskKind,
} from '../../engine/photoMasksEngine';

interface PhotoMasksPanelProps {
  masks: PhotoLocalMask[];
  selectedMaskId: string | null;
  showOverlay: boolean;
  disabled?: boolean;
  onSelectMask: (id: string | null) => void;
  onToggleOverlay: () => void;
  onChangeMasks: (next: PhotoLocalMask[], label?: string) => void;
}

export const PhotoMasksPanel: React.FC<PhotoMasksPanelProps> = ({
  masks,
  selectedMaskId,
  showOverlay,
  disabled,
  onSelectMask,
  onToggleOverlay,
  onChangeMasks,
}) => {
  const activeMask = masks.find((m) => m.id === selectedMaskId) ?? masks[0] ?? null;

  const addMask = (kind: PhotoMaskKind) => {
    if (disabled || masks.length >= MAX_PHOTO_MASKS) return;
    const created = createDefaultPhotoMask(kind, masks.length + 1);
    onChangeMasks([...masks, created], `Nueva máscara (${created.name})`);
    onSelectMask(created.id);
  };

  const updateMask = (id: string, patch: Partial<PhotoLocalMask>) => {
    onChangeMasks(masks.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const removeMask = (id: string) => {
    const next = masks.filter((m) => m.id !== id);
    onChangeMasks(next, 'Máscara eliminada');
    if (selectedMaskId === id) {
      onSelectMask(next[0]?.id ?? null);
    }
  };

  return (
    <div className="ps-masks-panel">
      <div className="pg-section">
        <div className="pg-sec-head">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Layers size={11} /> Máscaras Locales ({masks.length}/{MAX_PHOTO_MASKS})
          </span>
          {masks.length > 0 && (
            <button
              type="button"
              className={`btn btn-sm ${showOverlay ? 'btn-active' : ''}`}
              style={{ fontSize: 10, padding: '2px 7px' }}
              onClick={onToggleOverlay}
              title="Mostrar/ocultar superposición roja de la máscara activa"
            >
              {showOverlay ? <Eye size={10} /> : <EyeOff size={10} />} Rubylith
            </button>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 5 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 10 }}
            disabled={disabled || masks.length >= MAX_PHOTO_MASKS}
            onClick={() => addMask('linear')}
            title="Añadir Gradiente Lineal (ideal para cielos y horizontes)"
          >
            <Plus size={10} /> Lineal
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 10 }}
            disabled={disabled || masks.length >= MAX_PHOTO_MASKS}
            onClick={() => addMask('radial')}
            title="Añadir Gradiente Radial (ideal para retratos y sujeto)"
          >
            <Circle size={10} /> Radial
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 10 }}
            disabled={disabled || masks.length >= MAX_PHOTO_MASKS}
            onClick={() => addMask('luma')}
            title="Añadir Rango de Luminancia (sombras o altas luces selectivas)"
          >
            <SunMedium size={10} /> Luma
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 5, marginTop: 5 }}>
          <button
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 10 }}
            disabled={disabled || masks.length >= MAX_PHOTO_MASKS}
            title="Añadir máscara Dodge (+0.55 EV radial suave) arrastrable sobre la foto"
            onClick={() => {
              if (disabled || masks.length >= MAX_PHOTO_MASKS) return;
              const base = createDefaultPhotoMask('radial', masks.length + 1);
              const dodge: PhotoLocalMask = {
                ...base,
                name: `Dodge +Luz ${masks.length + 1}`,
                rx: 0.2,
                ry: 0.2,
                feather: 75,
                exposure: 0.55,
                shadows: 14,
              };
              onChangeMasks([...masks, dodge], `Nueva máscara (${dodge.name})`);
              onSelectMask(dodge.id);
            }}
          >
            + Dodge (Iluminar)
          </button>
          <button
            type="button"
            className="btn btn-sm"
            style={{ fontSize: 10 }}
            disabled={disabled || masks.length >= MAX_PHOTO_MASKS}
            title="Añadir máscara Burn (-0.55 EV radial suave) arrastrable sobre la foto"
            onClick={() => {
              if (disabled || masks.length >= MAX_PHOTO_MASKS) return;
              const base = createDefaultPhotoMask('radial', masks.length + 1);
              const burn: PhotoLocalMask = {
                ...base,
                name: `Burn -Sombra ${masks.length + 1}`,
                rx: 0.22,
                ry: 0.22,
                feather: 75,
                exposure: -0.55,
                contrast: 10,
              };
              onChangeMasks([...masks, burn], `Nueva máscara (${burn.name})`);
              onSelectMask(burn.id);
            }}
          >
            − Burn (Oscurecer)
          </button>
        </div>

        {masks.length === 0 ? (
          <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '8px 0 0', lineHeight: 1.45 }}>
            Crea hasta 4 máscaras no destructivas (Lineal, Radial o Luminancia) con ajustes locales de exposición, temperatura, saturación y claridad. Las máscaras Lineales y Radiales se arrastran directo sobre la foto.
          </p>
        ) : (
          <div className="ps-mask-list">
            {masks.map((m) => {
              const isSel = activeMask?.id === m.id;
              return (
                <div
                  key={m.id}
                  className={`ps-mask-row ${isSel ? 'active' : ''}`}
                  onClick={() => onSelectMask(m.id)}
                >
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ width: 20, height: 20 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      updateMask(m.id, { enabled: !m.enabled });
                    }}
                    title={m.enabled ? 'Ocultar máscara' : 'Activar máscara'}
                  >
                    {m.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                  </button>
                  <span className="ps-mask-row-name">{m.name}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ width: 20, height: 20 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeMask(m.id);
                    }}
                    title="Eliminar máscara"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {activeMask && (
        <>
          <div className="pg-section">
            <div className="pg-sec-head">
              <span>Geometría · {activeMask.name}</span>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={activeMask.invert}
                  onChange={(e) => updateMask(activeMask.id, { invert: e.target.checked })}
                />
                Invertir
              </label>
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <span>Opacidad</span>
                <span className="slider-val">{Math.round(activeMask.opacity)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(activeMask.opacity)}
                onChange={(e) => updateMask(activeMask.id, { opacity: Number(e.target.value) })}
                onDoubleClick={() => updateMask(activeMask.id, { opacity: 100 })}
              />
            </div>

            {activeMask.kind === 'radial' && (
              <>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Calado (Feather)</span>
                    <span className="slider-val">{Math.round(activeMask.feather)}%</span>
                  </div>
                  <input
                    type="range"
                    className="range-input"
                    min={0}
                    max={100}
                    value={Math.round(activeMask.feather)}
                    onChange={(e) => updateMask(activeMask.id, { feather: Number(e.target.value) })}
                    onDoubleClick={() => updateMask(activeMask.id, { feather: 55 })}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <div className="slider-row">
                    <div className="slider-head">
                      <span>Radio X</span>
                      <span className="slider-val">{Math.round(activeMask.rx * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      className="range-input"
                      min={5}
                      max={95}
                      value={Math.round(activeMask.rx * 100)}
                      onChange={(e) => updateMask(activeMask.id, { rx: Number(e.target.value) / 100 })}
                    />
                  </div>
                  <div className="slider-row">
                    <div className="slider-head">
                      <span>Radio Y</span>
                      <span className="slider-val">{Math.round(activeMask.ry * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      className="range-input"
                      min={5}
                      max={95}
                      value={Math.round(activeMask.ry * 100)}
                      onChange={(e) => updateMask(activeMask.id, { ry: Number(e.target.value) / 100 })}
                    />
                  </div>
                </div>
              </>
            )}

            {activeMask.kind === 'luma' && (
              <>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Luminancia mínima</span>
                    <span className="slider-val">{Math.round(activeMask.lumaMin * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    className="range-input"
                    min={0}
                    max={100}
                    value={Math.round(activeMask.lumaMin * 100)}
                    onChange={(e) => updateMask(activeMask.id, { lumaMin: Number(e.target.value) / 100 })}
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Luminancia máxima</span>
                    <span className="slider-val">{Math.round(activeMask.lumaMax * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    className="range-input"
                    min={0}
                    max={100}
                    value={Math.round(activeMask.lumaMax * 100)}
                    onChange={(e) => updateMask(activeMask.id, { lumaMax: Number(e.target.value) / 100 })}
                  />
                </div>
                <div className="slider-row">
                  <div className="slider-head">
                    <span>Suavizado (Feather)</span>
                    <span className="slider-val">{Math.round(activeMask.lumaFeather * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    className="range-input"
                    min={2}
                    max={40}
                    value={Math.round(activeMask.lumaFeather * 100)}
                    onChange={(e) => updateMask(activeMask.id, { lumaFeather: Number(e.target.value) / 100 })}
                  />
                </div>
              </>
            )}

            {activeMask.kind === 'linear' && (
              <p style={{ fontSize: 10.5, color: 'var(--text-muted)', margin: '4px 0 0' }}>
                Arrastra los nodos <strong>A → B</strong> directamente sobre el visor para mover o girar el gradiente.
              </p>
            )}
          </div>

          <div className="pg-section">
            <div className="pg-sec-head">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Sliders size={11} /> Ajustes locales
              </span>
              <button
                type="button"
                className="text-link"
                onClick={() =>
                  updateMask(activeMask.id, {
                    exposure: 0,
                    contrast: 0,
                    highlights: 0,
                    shadows: 0,
                    temp: 0,
                    tint: 0,
                    saturation: 0,
                    clarity: 0,
                  })
                }
              >
                <RotateCcw size={10} style={{ verticalAlign: -1 }} /> Reset
              </button>
            </div>

            <div className="slider-row">
              <div className="slider-head">
                <span>Exposición</span>
                <span className="slider-val">
                  {activeMask.exposure >= 0 ? '+' : ''}
                  {activeMask.exposure.toFixed(2)} EV
                </span>
              </div>
              <input
                type="range"
                className="range-input"
                min={-300}
                max={300}
                value={Math.round(activeMask.exposure * 100)}
                onChange={(e) => updateMask(activeMask.id, { exposure: Number(e.target.value) / 100 })}
                onDoubleClick={() => updateMask(activeMask.id, { exposure: 0 })}
              />
            </div>

            {(
              [
                ['contrast', 'Contraste'],
                ['highlights', 'Altas Luces'],
                ['shadows', 'Sombras'],
                ['temp', 'Temperatura'],
                ['tint', 'Matiz'],
                ['saturation', 'Saturación'],
                ['clarity', 'Claridad'],
              ] as const
            ).map(([field, lbl]) => (
              <div className="slider-row" key={field}>
                <div className="slider-head">
                  <span>{lbl}</span>
                  <span className="slider-val">
                    {activeMask[field] >= 0 ? '+' : ''}
                    {Math.round(activeMask[field])}
                  </span>
                </div>
                <input
                  type="range"
                  className="range-input"
                  min={-100}
                  max={100}
                  value={Math.round(activeMask[field])}
                  onChange={(e) => updateMask(activeMask.id, { [field]: Number(e.target.value) })}
                  onDoubleClick={() => updateMask(activeMask.id, { [field]: 0 })}
                />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
