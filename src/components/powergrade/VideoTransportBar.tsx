import React from 'react';
import {
  Download,
  Film,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

export interface VideoTransportState {
  name: string;
  filePath?: string;
  duration: number;
  currentTime: number;
  playing: boolean;
  useFfmpeg: boolean;
  extracting?: boolean;
  proxyBuilding?: boolean;
}

export interface VideoShotBinClip {
  filePath: string;
  name: string;
}

interface VideoTransportBarProps {
  videoState: VideoTransportState | null;
  videoMuted: boolean;
  trimInSec: number | null;
  trimOutSec: number | null;
  videoBin: VideoShotBinClip[];
  formatTimecode: (sec: number) => string;
  onTogglePlay: () => void;
  onPlayProProxy: () => void;
  onSeek: (timeSec: number) => void;
  onToggleMute: () => void;
  onSetTrimIn: (timeSec: number) => void;
  onSetTrimOut: (timeSec: number) => void;
  onClearTrim: () => void;
  onSwitchToFfmpeg: () => void;
  onOpenExportModal: () => void;
  onCloseVideo: () => void;
  onSelectBinClip: (filePath: string) => void;
}

export const VideoTransportBar: React.FC<VideoTransportBarProps> = React.memo(
  ({
    videoState,
    videoMuted,
    trimInSec,
    trimOutSec,
    videoBin,
    formatTimecode,
    onTogglePlay,
    onPlayProProxy,
    onSeek,
    onToggleMute,
    onSetTrimIn,
    onSetTrimOut,
    onClearTrim,
    onSwitchToFfmpeg,
    onOpenExportModal,
    onCloseVideo,
    onSelectBinClip,
  }) => {
    return (
      <>
        {videoState && (
          <div className="pg-video-bar">
            {!videoState.useFfmpeg ? (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={onTogglePlay}
                title={videoState.playing ? 'Pausar reproducción' : 'Reproducir video'}
              >
                {videoState.playing ? <Pause size={13} /> : <Play size={13} />}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  disabled={Boolean(videoState.proxyBuilding)}
                  onClick={onPlayProProxy}
                  title="Reproducir video 10-bit/Pro en tiempo real (genera proxy fluido 720p cacheado)"
                >
                  <Play size={13} />
                </button>
                <span className="pg-pro-badge">
                  {videoState.proxyBuilding ? 'PROXY…' : videoState.extracting ? 'DECOD…' : 'PRO FFMPEG'}
                </span>
              </>
            )}

            <span className="pg-video-tc">{formatTimecode(videoState.currentTime)}</span>

            <input
              type="range"
              className="range-input"
              min={0}
              max={Math.max(0.1, videoState.duration)}
              step={videoState.useFfmpeg ? 0.1 : 0.04}
              value={videoState.currentTime}
              onChange={(e) => onSeek(Number(e.target.value))}
            />

            <span className="pg-video-tc">{formatTimecode(videoState.duration)}</span>

            {!videoState.useFfmpeg && (
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={onToggleMute}
                title={videoMuted ? 'Activar audio del video' : 'Silenciar audio'}
              >
                {videoMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
            )}

            {videoState.filePath && videoState.duration > 0.2 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${trimInSec !== null ? 'btn-active' : ''}`}
                  style={{ padding: '2px 5px', fontSize: 10 }}
                  title="Marcar punto IN de recorte para exportar este fragmento"
                  onClick={() => onSetTrimIn(videoState.currentTime)}
                >
                  In{trimInSec !== null ? ` ${formatTimecode(trimInSec)}` : ''}
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${trimOutSec !== null ? 'btn-active' : ''}`}
                  style={{ padding: '2px 5px', fontSize: 10 }}
                  title="Marcar punto OUT de recorte para exportar este fragmento"
                  onClick={() => onSetTrimOut(videoState.currentTime)}
                >
                  Out{trimOutSec !== null ? ` ${formatTimecode(trimOutSec)}` : ''}
                </button>
                {(trimInSec !== null || trimOutSec !== null) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    style={{ padding: 2 }}
                    title="Quitar recorte In/Out"
                    onClick={onClearTrim}
                  >
                    <RotateCcw size={10} />
                  </button>
                )}
              </div>
            )}

            {!videoState.useFfmpeg && videoState.filePath && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ padding: '2px 7px', fontSize: 10 }}
                title="Usar decodificador Pro FFmpeg (ideal para 10-bit / Log / cámaras Canon y Sony)"
                onClick={onSwitchToFfmpeg}
              >
                FFmpeg
              </button>
            )}

            {videoState.filePath && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ padding: '3px 9px', fontSize: 10.5 }}
                onClick={onOpenExportModal}
                title="Exportar este video gradado en Rec.709 mediante FFmpeg (LUT 65³)"
              >
                <Download size={11} /> Exportar Video
              </button>
            )}

            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onCloseVideo}
              title="Cerrar reproductor de video"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {videoBin.length > 1 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 10px',
              background: '#121317',
              borderTop: '1px solid rgba(255,255,255,0.06)',
              overflowX: 'auto',
            }}
          >
            <span style={{ fontSize: 10, color: 'var(--text-muted)', flexShrink: 0, fontWeight: 600 }}>
              Shot Bin ({videoBin.length}):
            </span>
            {videoBin.map((clip) => {
              const active = videoState?.filePath?.toLowerCase() === clip.filePath.toLowerCase();
              return (
                <button
                  key={clip.filePath}
                  type="button"
                  className={`btn btn-sm ${active ? 'btn-active' : ''}`}
                  style={{
                    padding: '2px 8px',
                    fontSize: 10.5,
                    flexShrink: 0,
                    maxWidth: 160,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={`${clip.name} — clic para cambiar de plano manteniendo el look actual`}
                  onClick={() => {
                    if (!active) onSelectBinClip(clip.filePath);
                  }}
                >
                  <Film size={10} /> {clip.name}
                </button>
              );
            })}
          </div>
        )}
      </>
    );
  }
);

VideoTransportBar.displayName = 'VideoTransportBar';
