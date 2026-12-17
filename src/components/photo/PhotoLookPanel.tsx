import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, Film, FolderOpen, RotateCcw } from 'lucide-react';
import type { LoadedStill, LocalLutItem } from '../../types';
import {
  compileFilmProfileLookLut3D,
  DEFAULT_PHOTO_LOOK,
  getPhotoFilmCatalog,
  PhotoLookState,
} from '../../engine/photoLookEngine';
import { sampleLut3DTetrahedralInto } from '../../engine/colorSpaceEngine';

interface PhotoLookPanelProps {
  activePhoto: LoadedStill | null;
  activeLook: PhotoLookState;
  lookEdited: boolean;
  activeCubeWarning: string | null;
  localPcLuts: LocalLutItem[];
  localLutSearch: string;
  scanningLocalLuts: boolean;
  onLocalLutSearchChange: (q: string) => void;
  onUpdateLook: (patch: Partial<PhotoLookState>, label?: string) => void;
  onHoverLook?: (look: PhotoLookState | null) => void;
  onBrowseCubeLut: () => void;
  onScanLocalPcLuts: () => void;
  onSelectLocalPcLut: (entry: LocalLutItem) => void;
}

/**
 * Generates a downscaled base RGBA buffer from the active photo once per photo ID,
 * then renders crisp live 72×48 preview thumbnails for all 14 Film/Print profiles
 * using the exact same 33³ tetrahedral Look LUT engine.
 */
function useLiveLookThumbnails(
  activePhoto: LoadedStill | null,
  enabled: boolean
): Record<string, string> {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const lastPhotoIdRef = useRef<string | null>(null);
  const hasThumbsRef = useRef(false);

  useEffect(() => {
    if (!enabled || !activePhoto) return;
    if (lastPhotoIdRef.current === activePhoto.id && hasThumbsRef.current) return;

    const w = 72;
    const h = 48;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    // Center-crop cover draw
    const srcW = activePhoto.width || 1;
    const srcH = activePhoto.height || 1;
    const scale = Math.max(w / srcW, h / srcH);
    const dw = srcW * scale;
    const dh = srcH * scale;
    ctx.drawImage(activePhoto.source, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
    const baseData = ctx.getImageData(0, 0, w, h).data;

    const catalog = getPhotoFilmCatalog();
    const outCanvas = document.createElement('canvas');
    outCanvas.width = w;
    outCanvas.height = h;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) return;

    const nextThumbs: Record<string, string> = {};
    const tmp = new Float64Array(3);
    const outImg = outCtx.createImageData(w, h);
    const dst = outImg.data;
    const n = w * h;

    const renderProfile = (key: string, filmId?: string, printId?: string) => {
      const lut = compileFilmProfileLookLut3D(filmId, printId, 17);
      for (let i = 0; i < n; i++) {
        const p = i * 4;
        sampleLut3DTetrahedralInto(
          lut,
          baseData[p] / 255,
          baseData[p + 1] / 255,
          baseData[p + 2] / 255,
          tmp
        );
        dst[p] = Math.round(tmp[0] * 255);
        dst[p + 1] = Math.round(tmp[1] * 255);
        dst[p + 2] = Math.round(tmp[2] * 255);
        dst[p + 3] = 255;
      }
      outCtx.putImageData(outImg, 0, 0);
      nextThumbs[key] = outCanvas.toDataURL('image/jpeg', 0.78);
    };

    for (const f of catalog.films) {
      renderProfile(`film:${f.id}`, f.id, undefined);
    }
    for (const p of catalog.prints) {
      renderProfile(`print:${p.id}`, undefined, p.id);
    }

    c.width = 0;
    c.height = 0;
    outCanvas.width = 0;
    outCanvas.height = 0;
    lastPhotoIdRef.current = activePhoto.id;
    hasThumbsRef.current = true;
    setThumbs(nextThumbs);
  }, [activePhoto, enabled]);

  return thumbs;
}

export const PhotoLookPanel: React.FC<PhotoLookPanelProps> = ({
  activePhoto,
  activeLook,
  lookEdited,
  activeCubeWarning,
  localPcLuts,
  localLutSearch,
  scanningLocalLuts,
  onLocalLutSearchChange,
  onUpdateLook,
  onHoverLook,
  onBrowseCubeLut,
  onScanLocalPcLuts,
  onSelectLocalPcLut,
}) => {
  const filmCatalog = useMemo(() => getPhotoFilmCatalog(), []);
  const [showThumbGrid, setShowThumbGrid] = useState(true);
  const liveThumbs = useLiveLookThumbnails(activePhoto, activeLook.kind === 'film' && showThumbGrid);

  const filteredLocalPcLuts = useMemo(() => {
    const q = localLutSearch.trim().toLowerCase();
    const list = q
      ? localPcLuts.filter(
          (l) => l.name.toLowerCase().includes(q) || l.pack.toLowerCase().includes(q)
        )
      : localPcLuts;
    return list.slice(0, 120);
  }, [localLutSearch, localPcLuts]);

  return (
    <details className="ps-accordion" open={lookEdited}>
      <summary className="ps-accordion-head">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Film size={11} /> Look (Film / LUT .cube) {lookEdited && <em className="pg-dot-ind">●</em>}
        </span>
        <ChevronDown size={12} className="ps-acc-chev" />
      </summary>
      <div className="ps-accordion-body">
        <div className="seg-group" style={{ width: '100%' }}>
          {(
            [
              ['none', 'Sin Look'],
              ['film', 'Film (14)'],
              ['cube', 'LUT .cube'],
            ] as const
          ).map(([kindId, lbl]) => (
            <button
              key={kindId}
              type="button"
              className={`seg-btn ${activeLook.kind === kindId ? 'active' : ''}`}
              style={{ flex: 1, fontSize: 10 }}
              disabled={!activePhoto}
              onClick={() => {
                if (kindId === 'none') {
                  onUpdateLook({ kind: 'none' }, 'Look desactivado');
                } else if (kindId === 'film') {
                  onUpdateLook(
                    {
                      kind: 'film',
                      filmProfileId: activeLook.filmProfileId || filmCatalog.films[1]?.id || 'gs-daylight-250d',
                      printProfileId: activeLook.printProfileId || 'none',
                    },
                    'Look Film Engine'
                  );
                } else {
                  onUpdateLook({ kind: 'cube' });
                  if (localPcLuts.length === 0 && window.electronAPI?.scanLocalLuts) {
                    onScanLocalPcLuts();
                  }
                }
              }}
            >
              {lbl}
            </button>
          ))}
        </div>

        {activeLook.kind === 'film' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="field-label-row" style={{ margin: 0 }}>
                Emulsión Film Engine (10)
              </span>
              <button
                type="button"
                className="text-link"
                style={{ fontSize: 10 }}
                onClick={() => setShowThumbGrid((v) => !v)}
              >
                {showThumbGrid ? 'Solo lista' : 'Miniaturas en vivo'}
              </button>
            </div>

            {showThumbGrid && activePhoto ? (
              <div className="ps-look-thumb-grid" onMouseLeave={() => onHoverLook?.(null)}>
                {filmCatalog.films.map((p) => {
                  const isActive = activeLook.filmProfileId === p.id;
                  const src = liveThumbs[`film:${p.id}`];
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`ps-look-thumb-card ${isActive ? 'active' : ''}`}
                      onClick={() => onUpdateLook({ kind: 'film', filmProfileId: p.id }, `Look: ${p.name}`)}
                      onMouseEnter={() =>
                        onHoverLook?.({
                          ...activeLook,
                          kind: 'film',
                          filmProfileId: p.id,
                        })
                      }
                      title={p.name}
                    >
                      {src ? (
                        <img src={src} alt={p.name} />
                      ) : (
                        <div className="ps-look-thumb-ph" />
                      )}
                      <span>{p.name.replace(/^GS\s+/i, '')}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <select
                className="select-input"
                value={activeLook.filmProfileId || 'none'}
                onChange={(e) => onUpdateLook({ kind: 'film', filmProfileId: e.target.value })}
              >
                <option value="none">Sin emulsión (solo Print)</option>
                <optgroup label="Negativo Color">
                  {filmCatalog.films
                    .filter((p) => p.category === 'negative-color')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="Diapositiva (Slide)">
                  {filmCatalog.films
                    .filter((p) => p.category === 'slide')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </optgroup>
                <optgroup label="Blanco y Negro">
                  {filmCatalog.films
                    .filter((p) => p.category === 'negative-bw')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </optgroup>
              </select>
            )}

            <div className="field-row">
              <span className="field-label-row">Papel / Film Print (4 perfiles)</span>
              <select
                className="select-input"
                value={activeLook.printProfileId || 'none'}
                onChange={(e) => onUpdateLook({ kind: 'film', printProfileId: e.target.value })}
              >
                <option value="none">Sin Film Print</option>
                {filmCatalog.prints.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        {activeLook.kind === 'cube' && (
          <>
            <div style={{ display: 'flex', gap: 5 }}>
              <button
                type="button"
                className="btn btn-sm"
                style={{ flex: 1, fontSize: 10.5 }}
                disabled={!activePhoto}
                onClick={onBrowseCubeLut}
              >
                <FolderOpen size={11} /> Cargar .cube…
              </button>
              {window.electronAPI?.scanLocalLuts && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ fontSize: 10.5 }}
                  disabled={scanningLocalLuts}
                  onClick={onScanLocalPcLuts}
                  title="Escanear LUTs .cube instaladas en tu PC / DaVinci"
                >
                  {scanningLocalLuts ? '…' : `PC (${localPcLuts.length})`}
                </button>
              )}
            </div>

            {activeLook.cubeName && (
              <div className="ps-look-active-name" title={activeLook.cubePath || activeLook.cubeName}>
                LUT activa: <strong>{activeLook.cubeName}</strong>
              </div>
            )}

            {activeCubeWarning && (
              <div className="ps-look-warning">
                <AlertTriangle size={12} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{activeCubeWarning}</span>
              </div>
            )}

            {localPcLuts.length > 0 && (
              <div className="field-row">
                <span className="field-label-row">LUTs de tu PC ({localPcLuts.length})</span>
                <input
                  type="text"
                  className="text-input"
                  placeholder="Filtrar LUTs locales…"
                  value={localLutSearch}
                  onChange={(e) => onLocalLutSearchChange(e.target.value)}
                  style={{ marginBottom: 4 }}
                />
                <select
                  className="select-input"
                  value={activeLook.cubePath || ''}
                  onChange={(e) => {
                    const found = localPcLuts.find((l) => l.filePath === e.target.value);
                    if (found) onSelectLocalPcLut(found);
                  }}
                >
                  <option value="">Elegir LUT local…</option>
                  {filteredLocalPcLuts.map((l) => (
                    <option key={l.filePath} value={l.filePath}>
                      [{l.pack}] {l.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </>
        )}

        {activeLook.kind !== 'none' && (
          <>
            <div className="slider-row">
              <div className="slider-head">
                <span>Intensidad Look</span>
                <span className="slider-val">{Math.round(activeLook.intensity)}%</span>
              </div>
              <input
                type="range"
                className="range-input"
                min={0}
                max={100}
                value={Math.round(activeLook.intensity)}
                onChange={(e) => onUpdateLook({ intensity: Number(e.target.value) })}
                onDoubleClick={() => onUpdateLook({ intensity: 75 })}
              />
            </div>
            <button
              type="button"
              className="btn btn-sm"
              style={{ width: '100%' }}
              onClick={() => onUpdateLook({ ...DEFAULT_PHOTO_LOOK }, 'Look desactivado')}
            >
              <RotateCcw size={10} /> Quitar Look
            </button>
          </>
        )}
      </div>
    </details>
  );
};
