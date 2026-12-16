import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, ClipboardPaste, X } from 'lucide-react';
import {
  buildDefaultPasteSelection,
  GRADE_ATTRIBUTE_META,
  GradeAdjustmentPacket,
  GradeAttributeGroup,
  GradeAttributeSelection,
  TargetMediaContext,
} from '../engine/gradeClipboard';

interface PasteAttributesModalProps {
  open: boolean;
  packet: GradeAdjustmentPacket | null;
  target: TargetMediaContext;
  targetLabel: string;
  onClose: () => void;
  onConfirm: (selection: GradeAttributeSelection) => void;
}

const MEDIA_LABELS: Record<string, string> = {
  photo: 'Fotografía',
  video: 'Video',
  viewer: 'Visor',
  batch: 'Lote',
};

export const PasteAttributesModal: React.FC<PasteAttributesModalProps> = ({
  open,
  packet,
  target,
  targetLabel,
  onClose,
  onConfirm,
}) => {
  const [selection, setSelection] = useState<GradeAttributeSelection>(() =>
    packet
      ? buildDefaultPasteSelection(packet, target)
      : {
          colorSpace: false,
          lightAndWheels: true,
          toneCurve: true,
          sixColorHsl: true,
          filmEngine: true,
          opticsAndGrain: true,
          matchAndLut: true,
          nodeState: true,
        }
  );

  useEffect(() => {
    if (open && packet) {
      setSelection(buildDefaultPasteSelection(packet, target));
    }
  }, [open, packet, target.inputSpace, target.mediaType]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !packet) return null;

  const spaceDiffers = packet.sourceInputSpace !== target.inputSpace;
  const videoToPhoto = packet.sourceMediaType === 'video' && target.mediaType === 'photo';
  const anySelected = Object.values(selection).some(Boolean);

  const toggle = (k: GradeAttributeGroup) => {
    setSelection((prev) => ({ ...prev, [k]: !prev[k] }));
  };

  return (
    <div
      className="intenza-modal-backdrop"
      onMouseDown={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Pegado selectivo de ajustes"
    >
      <div className="intenza-modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="intenza-modal-header">
          <div className="intenza-modal-title">
            <ClipboardPaste size={14} style={{ color: 'var(--intenza-yellow)' }} />
            <span>Pegado selectivo de ajustes (Ctrl+Shift+V)</span>
          </div>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} title="Cerrar (Esc)">
            <X size={14} />
          </button>
        </div>

        <div className="intenza-modal-body">
          <div className="paste-route-box">
            <div>
              <span className="paste-route-lbl">Origen</span>
              <strong>{packet.sourceLabel}</strong>
              <span className="paste-route-chip">
                {MEDIA_LABELS[packet.sourceMediaType] ?? packet.sourceMediaType} · {packet.sourceInputSpace}
              </span>
            </div>
            <div>
              <span className="paste-route-lbl">Destino</span>
              <strong>{targetLabel}</strong>
              <span className="paste-route-chip">
                {MEDIA_LABELS[target.mediaType] ?? target.mediaType} · {target.inputSpace}
              </span>
            </div>
          </div>

          {(spaceDiffers || videoToPhoto) && (
            <div className="paste-smart-notice">
              <AlertTriangle size={13} style={{ flexShrink: 0, color: 'var(--intenza-yellow)' }} />
              <div>
                {spaceDiffers && (
                  <div>
                    <strong>Protección de espacio de color:</strong> el origen es <code>{packet.sourceInputSpace}</code> y el destino es <code>{target.inputSpace}</code>. <em>Espacio de Color (CST)</em> se desactivó automáticamente para no lavar ni aplastar la imagen.
                  </div>
                )}
                {videoToPhoto && (
                  <div>
                    <strong>Adaptación Video → Foto:</strong> los efectos temporales de movimiento (flicker / gate-weave) se desactivarán automáticamente al pegar en fotografía fija.
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="paste-quick-bar">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setSelection(buildDefaultPasteSelection(packet, target))}
            >
              Recomendado
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setSelection({
                  colorSpace: false,
                  lightAndWheels: true,
                  toneCurve: true,
                  sixColorHsl: true,
                  filmEngine: false,
                  opticsAndGrain: false,
                  matchAndLut: true,
                  nodeState: false,
                })
              }
            >
              Solo Color
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setSelection({
                  colorSpace: false,
                  lightAndWheels: false,
                  toneCurve: false,
                  sixColorHsl: false,
                  filmEngine: true,
                  opticsAndGrain: true,
                  matchAndLut: false,
                  nodeState: false,
                })
              }
            >
              Solo Film / Óptica
            </button>
          </div>

          <div className="paste-attr-list">
            {GRADE_ATTRIBUTE_META.map((attr) => {
              const available =
                attr.key === 'matchAndLut' ? Boolean(packet.grade || packet.lutSettings) : Boolean(packet.grade);
              const checked = available && selection[attr.key];
              return (
                <button
                  key={attr.key}
                  type="button"
                  disabled={!available}
                  className={`paste-attr-row ${checked ? 'selected' : ''}`}
                  onClick={() => toggle(attr.key)}
                >
                  <span className={`paste-checkbox ${checked ? 'checked' : ''}`}>
                    {checked && <Check size={11} />}
                  </span>
                  <span className="paste-attr-text">
                    <span className="paste-attr-name">
                      {attr.label}
                      {attr.key === 'colorSpace' && spaceDiffers && !checked && (
                        <em className="paste-protected-tag">Protegido</em>
                      )}
                    </span>
                    <span className="paste-attr-desc">{attr.desc}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="paste-modal-footer">
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!anySelected}
              onClick={() => {
                onConfirm(selection);
                onClose();
              }}
            >
              Aplicar seleccionados
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
