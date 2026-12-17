import React, { useEffect, useState } from 'react';
import { Download, Image as ImageIcon, Layers, X } from 'lucide-react';
import {
  DEFAULT_PHOTO_EXPORT_SETTINGS,
  PhotoExportFormat,
  PhotoExportSettings,
} from '../engine/photoExporter';
import { PhotoColorSpace } from '../engine/photoDevelopEngine';

interface PhotoExportModalProps {
  open: boolean;
  mode: 'single' | 'batch';
  photoName: string;
  resolutionLabel: string;
  batchCount: number;
  exporting: boolean;
  progressText: string;
  progressPct: number;
  onClose: () => void;
  onCancelExport?: () => void;
  onConfirm: (settings: PhotoExportSettings) => void;
}

export const PhotoExportModal: React.FC<PhotoExportModalProps> = ({
  open,
  mode,
  photoName,
  resolutionLabel,
  batchCount,
  exporting,
  progressText,
  progressPct,
  onClose,
  onCancelExport,
  onConfirm,
}) => {
  const [format, setFormat] = useState<PhotoExportFormat>(DEFAULT_PHOTO_EXPORT_SETTINGS.format);
  const [jpegQuality, setJpegQuality] = useState<number>(DEFAULT_PHOTO_EXPORT_SETTINGS.jpegQuality);
  const [colorSpace, setColorSpace] = useState<PhotoColorSpace>(DEFAULT_PHOTO_EXPORT_SETTINGS.colorSpace);
  const [preserveMetadata, setPreserveMetadata] = useState<boolean>(
    DEFAULT_PHOTO_EXPORT_SETTINGS.preserveMetadata
  );
  const [suffix, setSuffix] = useState<string>(DEFAULT_PHOTO_EXPORT_SETTINGS.suffix);

  useEffect(() => {
    if (!open || exporting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, exporting, onClose]);

  if (!open) return null;

  return (
    <div
      className="intenza-modal-backdrop"
      onMouseDown={() => !exporting && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'batch' ? 'Exportar lote de fotografías' : 'Exportar fotografía'}
    >
      <div className="intenza-modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="intenza-modal-header">
          <div className="intenza-modal-title">
            {mode === 'batch' ? (
              <Layers size={14} style={{ color: 'var(--intenza-yellow)' }} />
            ) : (
              <ImageIcon size={14} style={{ color: 'var(--intenza-yellow)' }} />
            )}
            <span>
              {mode === 'batch'
                ? `Exportar Lote Fotográfico (${batchCount} fotos)`
                : 'Exportar Fotografía Revelada'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            disabled={exporting}
            onClick={onClose}
            title="Cerrar"
          >
            <X size={14} />
          </button>
        </div>

        <div className="intenza-modal-body">
          <div className="paste-route-box">
            <div>
              <span className="paste-route-lbl">{mode === 'batch' ? 'Lote seleccionado' : 'Fotografía'}</span>
              <strong>{mode === 'batch' ? `${batchCount} fotografías a resolución nativa` : photoName}</strong>
              <span className="paste-route-chip">{resolutionLabel} · Revelado no destructivo</span>
            </div>
          </div>

          <div className="field-row">
            <span className="field-label-row">Formato de archivo</span>
            <div className="seg-group" style={{ width: '100%' }}>
              {(
                [
                  ['jpeg', 'JPEG'],
                  ['png', 'PNG (Sin pérdida)'],
                  ['tiff16', 'TIFF 16-bit'],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  disabled={exporting}
                  className={`seg-btn ${format === id ? 'active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setFormat(id)}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {format === 'jpeg' && (
            <div className="slider-row">
              <div className="slider-head">
                <span>Calidad JPEG</span>
                <span className="slider-val">{jpegQuality}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={60}
                max={100}
                step={1}
                disabled={exporting}
                value={jpegQuality}
                onChange={(e) => setJpegQuality(Number(e.target.value))}
              />
            </div>
          )}

          {format === 'tiff16' && (
            <div className="pg-hint-text" style={{ fontSize: 11 }}>
              TIFF 16-bit guarda 16 bits por canal RGB (65 535 niveles) directamente desde el motor flotante de 32 bits sin compresión con pérdida, ideal para Photoshop e impresión profesional.
            </div>
          )}

          <div className="field-row">
            <span className="field-label-row">Espacio de color</span>
            <div className="seg-group" style={{ width: '100%' }}>
              <button
                type="button"
                disabled={exporting}
                className={`seg-btn ${colorSpace === 'srgb' ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setColorSpace('srgb')}
              >
                sRGB (Web / Estándar)
              </button>
              <button
                type="button"
                disabled={exporting}
                className={`seg-btn ${colorSpace === 'adobe_rgb' ? 'active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => setColorSpace('adobe_rgb')}
              >
                Adobe RGB (1998)
              </button>
            </div>
          </div>

          <div className="field-row">
            <span className="field-label-row">Sufijo de nombre</span>
            <input
              type="text"
              className="text-input"
              disabled={exporting}
              value={suffix}
              placeholder="_INTENZA"
              onChange={(e) => setSuffix(e.target.value)}
            />
          </div>

          <label className="paste-attr-row" style={{ cursor: exporting ? 'default' : 'pointer' }}>
            <input
              type="checkbox"
              disabled={exporting}
              checked={preserveMetadata}
              onChange={(e) => setPreserveMetadata(e.target.checked)}
            />
            <span className="paste-attr-info">
              <strong>Conservar metadatos y resolución original</strong>
              <span>Preserva EXIF/APP1 en JPEG, etiquetas TIFF (Software/Fecha/Espacio) y dimensiones nativas 1:1.</span>
            </span>
          </label>

          {exporting && (
            <div className="vexp-progress-box">
              <div className="vexp-progress-head">
                <span>{progressText || 'Procesando exportación…'}</span>
                <strong>{progressPct}%</strong>
              </div>
              <div className="vexp-progress-track">
                <div className="vexp-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          )}
        </div>

        <div className="intenza-modal-footer">
          {exporting && mode === 'batch' && onCancelExport ? (
            <button
              type="button"
              className="btn btn-sm"
              style={{ borderColor: 'rgba(239, 68, 68, 0.5)', color: '#fca5a5' }}
              onClick={onCancelExport}
            >
              Detener lote
            </button>
          ) : (
            <button type="button" className="btn btn-sm" disabled={exporting} onClick={onClose}>
              Cancelar
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={exporting}
            onClick={() =>
              onConfirm({
                format,
                jpegQuality,
                colorSpace,
                preserveMetadata,
                suffix,
              })
            }
          >
            <Download size={12} />
            {exporting
              ? 'Exportando…'
              : mode === 'batch'
                ? `Exportar ${batchCount} fotos (${format.toUpperCase()})`
                : `Exportar ${format === 'tiff16' ? 'TIFF 16-bit' : format.toUpperCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
};
