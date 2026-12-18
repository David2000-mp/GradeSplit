import React, { useEffect, useState } from 'react';
import { AlertTriangle, Download, Film, X } from 'lucide-react';

export interface VideoExportOptions {
  codec: 'h264' | 'hevc' | 'prores_422_hq' | 'dnxhr_hqx';
  container: 'mp4' | 'mov';
  quality: 'master' | 'high' | 'web';
  bitrateMbps?: number;
  keepAudio: boolean;
}

interface VideoExportModalProps {
  open: boolean;
  videoName: string;
  hasSpatialOptics: boolean;
  exporting: boolean;
  progressPct: number;
  exportSpeed: string;
  onClose: () => void;
  onCancelExport: () => void;
  onStartExport: (opts: VideoExportOptions) => void;
}

export const VideoExportModal: React.FC<VideoExportModalProps> = ({
  open,
  videoName,
  hasSpatialOptics,
  exporting,
  progressPct,
  exportSpeed,
  onClose,
  onCancelExport,
  onStartExport,
}) => {
  const [codec, setCodec] = useState<'h264' | 'hevc' | 'prores_422_hq' | 'dnxhr_hqx'>('h264');
  const [container, setContainer] = useState<'mp4' | 'mov'>('mp4');
  const [quality, setQuality] = useState<'master' | 'high' | 'web'>('high');
  const [useCustomBitrate, setUseCustomBitrate] = useState(false);
  const [bitrateMbps, setBitrateMbps] = useState(35);
  const [keepAudio, setKeepAudio] = useState(true);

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

  const isProRes = codec === 'prores_422_hq' || codec === 'dnxhr_hqx'; // intra-frame mastering codecs: always .mov, no bitrate control

  return (
    <div
      className="intenza-modal-backdrop"
      onMouseDown={() => !exporting && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label="Exportar video gradado Rec.709"
    >
      <div className="intenza-modal-card" onMouseDown={(e) => e.stopPropagation()}>
        <div className="intenza-modal-header">
          <div className="intenza-modal-title">
            <Film size={14} style={{ color: 'var(--intenza-yellow)' }} />
            <span>Exportar Video Gradado Rec.709 (FFmpeg · LUT 65³)</span>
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
              <span className="paste-route-lbl">Clip origen</span>
              <strong>{videoName}</strong>
              <span className="paste-route-chip">Resolución y FPS nativos preservados</span>
            </div>
            <div>
              <span className="paste-route-lbl">Colorimetría</span>
              <strong>Rec.709 (BT.709)</strong>
              <span className="paste-route-chip">Interpolación tetraédrica 65³</span>
            </div>
          </div>

          {hasSpatialOptics && (
            <div className="paste-smart-notice">
              <AlertTriangle size={13} style={{ flexShrink: 0, color: 'var(--intenza-yellow)' }} />
              <div>
                La exportación rápida FFmpeg aplica con precisión 65³ toda la ciencia de color (Primarias, 4-Way, HDR, Curvas YRGB, HSL y Film Engine). Los efectos ópticos espaciales (Grano/Halation/Bloom) se renderizan de forma nativa en GPU dentro de DaVinci Resolve mediante <strong>GradeSplitFilm OFX</strong>.
              </div>
            </div>
          )}

          <div className="field-row">
            <span className="field-label-row">Códec de video</span>
            <div className="seg-group" style={{ width: '100%' }}>
              <button
                type="button"
                className={`seg-btn ${codec === 'h264' ? 'active' : ''}`}
                style={{ flex: 1 }}
                disabled={exporting}
                onClick={() => setCodec('h264')}
              >
                H.264 (Rec.709)
              </button>
              <button
                type="button"
                className={`seg-btn ${codec === 'hevc' ? 'active' : ''}`}
                style={{ flex: 1 }}
                disabled={exporting}
                onClick={() => setCodec('hevc')}
              >
                H.265 / HEVC
              </button>
              <button
                type="button"
                className={`seg-btn ${codec === 'prores_422_hq' ? 'active' : ''}`}
                style={{ flex: 1 }}
                disabled={exporting}
                onClick={() => {
                  setCodec('prores_422_hq');
                  setContainer('mov');
                }}
              >
                ProRes 422 HQ
              </button>
              <button
                type="button"
                className={`seg-btn ${codec === 'dnxhr_hqx' ? 'active' : ''}`}
                style={{ flex: 1 }}
                disabled={exporting}
                onClick={() => {
                  setCodec('dnxhr_hqx');
                  setContainer('mov');
                }}
              >
                DNxHR HQX
              </button>
            </div>
          </div>

          {!isProRes && (
            <>
              <div className="field-row">
                <span className="field-label-row">Contenedor</span>
                <div className="seg-group" style={{ width: '100%' }}>
                  <button
                    type="button"
                    className={`seg-btn ${container === 'mp4' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    disabled={exporting}
                    onClick={() => setContainer('mp4')}
                  >
                    .MP4 (Universal)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${container === 'mov' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    disabled={exporting}
                    onClick={() => setContainer('mov')}
                  >
                    .MOV (QuickTime)
                  </button>
                </div>
              </div>

              <div className="field-row">
                <span className="field-label-row">Calidad / Compresión</span>
                <div className="seg-group" style={{ width: '100%' }}>
                  <button
                    type="button"
                    className={`seg-btn ${quality === 'master' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    disabled={exporting}
                    onClick={() => setQuality('master')}
                  >
                    Master (CRF 14)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${quality === 'high' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    disabled={exporting}
                    onClick={() => setQuality('high')}
                  >
                    Alta (CRF 18)
                  </button>
                  <button
                    type="button"
                    className={`seg-btn ${quality === 'web' ? 'active' : ''}`}
                    style={{ flex: 1 }}
                    disabled={exporting}
                    onClick={() => setQuality('web')}
                  >
                    Web (CRF 22)
                  </button>
                </div>
              </div>

              <div className="field-row">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={useCustomBitrate}
                    disabled={exporting}
                    onChange={(e) => setUseCustomBitrate(e.target.checked)}
                  />
                  <span>Bitrate objetivo manual ({bitrateMbps} Mbps)</span>
                </label>
                {useCustomBitrate && (
                  <input
                    type="range"
                    className="range-input"
                    min={8}
                    max={150}
                    value={bitrateMbps}
                    disabled={exporting}
                    onChange={(e) => setBitrateMbps(Number(e.target.value))}
                  />
                )}
              </div>
            </>
          )}

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={keepAudio}
              disabled={exporting}
              onChange={(e) => setKeepAudio(e.target.checked)}
            />
            <span>Conservar pista de audio original</span>
          </label>

          {exporting && (
            <div className="vexp-progress-box">
              <div className="vexp-progress-head">
                <span>Renderizando video con FFmpeg…</span>
                <span className="hist-pos">
                  {progressPct}% {exportSpeed ? `· ${exportSpeed}` : ''}
                </span>
              </div>
              <div className="vexp-progress-track">
                <div className="vexp-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          )}

          <div className="paste-modal-footer">
            {exporting ? (
              <button type="button" className="btn btn-sm" onClick={onCancelExport}>
                Cancelar render
              </button>
            ) : (
              <>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
                  Cancelar
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() =>
                    onStartExport({
                      codec,
                      container: isProRes ? 'mov' : container,
                      quality,
                      bitrateMbps: !isProRes && useCustomBitrate ? bitrateMbps : undefined,
                      keepAudio,
                    })
                  }
                >
                  <Download size={13} />
                  Exportar video…
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
