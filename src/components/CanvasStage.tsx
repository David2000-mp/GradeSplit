import React, { useEffect, useRef, useState } from 'react';
import { IntenzaMark } from './IntenzaMark';
import {
  Activity,
  Crop,
  ImagePlus,
  MoveHorizontal,
  MoveVertical,
  Pipette,
  Sliders,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  ComparisonConfig,
  LoadedStill,
  LoadedWatermark,
  NormalizedROI,
} from '../types';
import {
  getWipeGeometry,
  OutputLayout,
  renderComparisonToCanvas,
} from '../engine/renderComparison';
import {
  applyQCViewEffect,
  drawSafeGuidesOverlay,
  DualProbeResult,
  GuideOverlay,
  QCViewMode,
  sampleDualProbe,
} from '../engine/qcViewEffects';
import { ScopesDock } from './ScopesDock';

interface CanvasStageProps {
  refStill: LoadedStill | null;
  finalStill: LoadedStill | null;
  watermark: LoadedWatermark | null;
  config: ComparisonConfig;
  surroundColor: string;
  zoom: number;
  quickPeek: 'none' | 'ref' | 'final';
  similarityPct?: number | null;
  showScopes: boolean;
  qcViewMode: QCViewMode;
  showClipping: boolean;
  probeEnabled: boolean;
  guideOverlay: GuideOverlay;
  lutPreviewActive: boolean;
  lutCompareMode: 'ref-vs-lut' | 'orig-vs-lut';
  roi: NormalizedROI | null;
  zenMode: boolean;
  onToggleScopes: () => void;
  onQcViewModeChange: (mode: QCViewMode) => void;
  onToggleClipping: () => void;
  onToggleProbe: () => void;
  onGuideChange: (guide: GuideOverlay) => void;
  onLutCompareModeChange: (mode: 'ref-vs-lut' | 'orig-vs-lut') => void;
  onRoiChange: (roi: NormalizedROI | null) => void;
  onSplitChange: (value: number) => void;
  onZoomChange: (zoom: number) => void;
  onDropFiles: (files: File[]) => void;
  onBrowseBoth: () => void;
  onLoadDemo: () => void;
}

const QC_MODES: Array<{ mode: QCViewMode; label: string }> = [
  { mode: 'normal', label: 'Color' },
  { mode: 'false-color', label: 'False Color' },
  { mode: 'mono', label: 'Mono' },
  { mode: 'sat-map', label: 'Saturación' },
  { mode: 'difference', label: 'Diferencia' },
  { mode: 'deltae-heatmap', label: 'Mapa ΔE00' },
];

export const CanvasStage: React.FC<CanvasStageProps> = ({
  refStill,
  finalStill,
  watermark,
  config,
  surroundColor,
  zoom,
  quickPeek,
  similarityPct,
  showScopes,
  qcViewMode,
  showClipping,
  probeEnabled,
  guideOverlay,
  lutPreviewActive,
  lutCompareMode,
  roi,
  zenMode,
  onToggleScopes,
  onQcViewModeChange,
  onToggleClipping,
  onToggleProbe,
  onGuideChange,
  onLutCompareModeChange,
  onRoiChange,
  onSplitChange,
  onZoomChange,
  onDropFiles,
  onBrowseBoth,
  onLoadDemo,
}) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewportSize, setViewportSize] = useState({ w: 800, h: 520 });
  const [layout, setLayout] = useState<OutputLayout | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [roiDrawMode, setRoiDrawMode] = useState(false);
  const [draftRoi, setDraftRoi] = useState<NormalizedROI | null>(null);
  const [showQcMenu, setShowQcMenu] = useState(false);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [probeData, setProbeData] = useState<DualProbeResult | null>(null);

  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const roiStartRef = useRef<{ u: number; v: number } | null>(null);
  const splitRafRef = useRef<number | null>(null);
  const probeRafRef = useRef<number | null>(null);
  const updateSplitRef = useRef<(clientX: number, clientY: number) => void>(() => {});

  const hasAnyStill = Boolean(refStill || finalStill);
  const isWipeMode =
    config.mode === 'wipe-vertical' ||
    config.mode === 'wipe-horizontal' ||
    config.mode === 'wipe-diagonal';

  useEffect(() => {
    if (zoom <= 1) setPanOffset({ x: 0, y: 0 });
  }, [zoom]);

  useEffect(() => {
    if (!probeEnabled) setProbeData(null);
  }, [probeEnabled]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const pad = zenMode ? 20 : 36;
        setViewportSize({
          w: Math.max(200, entry.contentRect.width - pad),
          h: Math.max(180, entry.contentRect.height - (zenMode ? 24 : 56)),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [zenMode]);

  useEffect(() => {
    const clearDrag = () => setIsDragOver(false);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
    };
  }, []);

  useEffect(() => {
    if (!hasAnyStill || !canvasRef.current) return;
    const canvas = canvasRef.current;
    try {
      const effectiveConfig =
        lutPreviewActive && lutCompareMode === 'orig-vs-lut'
          ? { ...config, refLabel: 'CLIP ORIGINAL', finalLabel: 'CLIP + LUT' }
          : config;

      const result = renderComparisonToCanvas(canvas, {
        refStill,
        finalStill,
        watermark,
        config: effectiveConfig,
        isExport: false,
        quickPeek,
        maxPreviewLongEdge: qcViewMode === 'normal' && !showClipping ? 1680 : 960,
        similarityPct,
      });

      if (qcViewMode !== 'normal' || showClipping) {
        applyQCViewEffect(
          canvas,
          result.imageRect,
          qcViewMode,
          showClipping,
          refStill,
          finalStill
        );
      }

      if (guideOverlay !== 'none') {
        const ctx = canvas.getContext('2d');
        if (ctx) drawSafeGuidesOverlay(ctx, result.imageRect, guideOverlay);
      }

      setLayout(result);
    } catch (err) {
      console.error('[CanvasStage render error]', err);
    }
  }, [
    refStill,
    finalStill,
    watermark,
    config,
    quickPeek,
    hasAnyStill,
    similarityPct,
    qcViewMode,
    showClipping,
    guideOverlay,
    lutPreviewActive,
    lutCompareMode,
  ]);

  let displayW = 0;
  let displayH = 0;
  if (layout) {
    const scale = Math.min(viewportSize.w / layout.canvasW, viewportSize.h / layout.canvasH);
    displayW = Math.round(layout.canvasW * scale);
    displayH = Math.round(layout.canvasH * scale);
  }

  const clientToImageUV = (clientX: number, clientY: number): { u: number; v: number } | null => {
    if (!canvasRef.current || !layout) return null;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const canvasX = ((clientX - rect.left) / rect.width) * layout.canvasW;
    const canvasY = ((clientY - rect.top) / rect.height) * layout.canvasH;
    const { imageRect } = layout;
    return {
      u: Math.max(0, Math.min(1, (canvasX - imageRect.x) / imageRect.w)),
      v: Math.max(0, Math.min(1, (canvasY - imageRect.y) / imageRect.h)),
    };
  };

  const updateSplitFromClientPoint = (clientX: number, clientY: number) => {
    if (!canvasRef.current || !layout || !isWipeMode) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const canvasX = ((clientX - rect.left) / rect.width) * layout.canvasW;
    const canvasY = ((clientY - rect.top) / rect.height) * layout.canvasH;
    const { imageRect } = layout;

    if (config.mode === 'wipe-vertical') {
      onSplitChange(Math.max(0, Math.min(1, (canvasX - imageRect.x) / imageRect.w)));
    } else if (config.mode === 'wipe-horizontal') {
      onSplitChange(Math.max(0, Math.min(1, (canvasY - imageRect.y) / imageRect.h)));
    } else {
      const geom = getWipeGeometry(imageRect, config);
      const cx = imageRect.x + imageRect.w * 0.5;
      const cy = imageRect.y + imageRect.h * 0.5;
      const proj = (canvasX - cx) * geom.nx + (canvasY - cy) * geom.ny;
      onSplitChange(Math.max(0, Math.min(1, proj / (2 * geom.halfSpan) + 0.5)));
    }
  };

  updateSplitRef.current = updateSplitFromClientPoint;

  useEffect(() => {
    if (!isDraggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const cx = e.clientX;
      const cy = e.clientY;
      if (splitRafRef.current !== null) return;
      splitRafRef.current = window.requestAnimationFrame(() => {
        splitRafRef.current = null;
        updateSplitRef.current(cx, cy);
      });
    };
    const onUp = () => {
      setIsDraggingSplit(false);
      if (splitRafRef.current !== null) {
        window.cancelAnimationFrame(splitRafRef.current);
        splitRafRef.current = null;
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (splitRafRef.current !== null) {
        window.cancelAnimationFrame(splitRafRef.current);
        splitRafRef.current = null;
      }
    };
  }, [isDraggingSplit]);

  const handleCanvasPointerMove = (e: React.PointerEvent) => {
    if (roiStartRef.current) {
      const uv = clientToImageUV(e.clientX, e.clientY);
      if (uv) {
        const s = roiStartRef.current;
        setDraftRoi({
          x: Math.min(s.u, uv.u),
          y: Math.min(s.v, uv.v),
          w: Math.abs(uv.u - s.u),
          h: Math.abs(uv.v - s.v),
        });
      }
      return;
    }

    if (!probeEnabled || !canvasRef.current || !layout) return;
    if (probeRafRef.current !== null) return;
    const clientX = e.clientX;
    const clientY = e.clientY;
    probeRafRef.current = window.requestAnimationFrame(() => {
      probeRafRef.current = null;
      const uv = clientToImageUV(clientX, clientY);
      if (!uv) return;
      let { u, v } = uv;
      if (config.mode === 'side-by-side-h') u = u < 0.5 ? u * 2 : (u - 0.5) * 2;
      else if (config.mode === 'side-by-side-v') v = v < 0.5 ? v * 2 : (v - 0.5) * 2;
      setProbeData(sampleDualProbe(refStill, finalStill, u, v));
    });
  };

  const handleCanvasPointerUp = () => {
    if (roiStartRef.current) {
      roiStartRef.current = null;
      if (draftRoi && draftRoi.w >= 0.04 && draftRoi.h >= 0.04) {
        onRoiChange(draftRoi);
      }
      setDraftRoi(null);
      setRoiDrawMode(false);
    }
  };

  const handleCanvasPointerDown = (e: React.PointerEvent) => {
    setShowQcMenu(false);

    if (e.button === 0 && roiDrawMode) {
      e.preventDefault();
      const uv = clientToImageUV(e.clientX, e.clientY);
      if (uv) {
        roiStartRef.current = uv;
        setDraftRoi({ x: uv.u, y: uv.v, w: 0, h: 0 });
      }
      return;
    }

    if ((e.button === 1 || (e.button === 0 && e.altKey)) && zoom > 1) {
      e.preventDefault();
      panDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: panOffset.x,
        origY: panOffset.y,
      };
      const onMove = (ev: PointerEvent) => {
        if (!panDragRef.current) return;
        setPanOffset({
          x: panDragRef.current.origX + (ev.clientX - panDragRef.current.startX),
          y: panDragRef.current.origY + (ev.clientY - panDragRef.current.startY),
        });
      };
      const onUp = () => {
        panDragRef.current = null;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    if (e.button === 0 && isWipeMode && !probeEnabled) {
      setIsDraggingSplit(true);
      updateSplitFromClientPoint(e.clientX, e.clientY);
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!hasAnyStill) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    onZoomChange(Math.max(0.5, Math.min(5, +(zoom * factor).toFixed(2))));
  };

  const wipeGeom = layout && isWipeMode ? getWipeGeometry(layout.imageRect, config) : null;
  const handleLeftPct = wipeGeom && layout ? (wipeGeom.handleX / layout.canvasW) * 100 : 50;
  const handleTopPct = wipeGeom && layout ? (wipeGeom.handleY / layout.canvasH) * 100 : 50;

  const shownRoi = draftRoi ?? roi;
  const roiStyle =
    shownRoi && layout
      ? {
          left: `${((layout.imageRect.x + shownRoi.x * layout.imageRect.w) / layout.canvasW) * 100}%`,
          top: `${((layout.imageRect.y + shownRoi.y * layout.imageRect.h) / layout.canvasH) * 100}%`,
          width: `${((shownRoi.w * layout.imageRect.w) / layout.canvasW) * 100}%`,
          height: `${((shownRoi.h * layout.imageRect.h) / layout.canvasH) * 100}%`,
        }
      : null;

  const cursorStyle =
    roiDrawMode || probeEnabled
      ? 'crosshair'
      : !isWipeMode
        ? zoom > 1
          ? 'grab'
          : 'default'
        : config.mode === 'wipe-horizontal'
          ? 'ns-resize'
          : config.mode === 'wipe-vertical'
            ? 'ew-resize'
            : 'grab';

  const qcActive = qcViewMode !== 'normal' || showClipping || guideOverlay !== 'none' || Boolean(roi);

  return (
    <div className="stage-wrapper" style={{ backgroundColor: surroundColor }}>
      <div
        ref={viewportRef}
        className={`stage-viewport ${isDragOver ? 'drag-over' : ''}`}
        onWheel={handleWheel}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setIsDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          const files = Array.from(e.dataTransfer.files);
          if (files.length > 0) onDropFiles(files);
        }}
      >
        {!hasAnyStill ? (
          <div className="empty-stage">
            <IntenzaMark size={26} mono />
            <h2>INTENZA Color</h2>
            <p>
              Arrastra tus stills de <strong>Referencia</strong> y <strong>Final</strong> aquí
              (PNG, JPG, WebP o TIFF).
            </p>
            <div className="empty-stage-actions">
              <button className="btn btn-primary" onClick={onBrowseBoth}>
                <ImagePlus size={14} />
                Abrir stills
              </button>
              <button className="btn" onClick={onLoadDemo}>
                <Sparkles size={14} />
                Ejemplo
              </button>
            </div>
          </div>
        ) : (
          <div
            className="canvas-frame-container"
            style={{
              width: displayW || undefined,
              height: displayH || undefined,
              transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
              cursor: cursorStyle,
            }}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerLeave={() => {
              if (probeEnabled) setProbeData(null);
            }}
          >
            <canvas
              ref={canvasRef}
              className="stage-canvas"
              style={{
                width: displayW || '100%',
                height: displayH || '100%',
              }}
            />

            {roiStyle && (
              <div className="roi-box-overlay" style={roiStyle}>
                <span className="roi-box-tag">ROI</span>
              </div>
            )}

            {isWipeMode &&
              quickPeek === 'none' &&
              wipeGeom &&
              qcViewMode !== 'difference' &&
              qcViewMode !== 'deltae-heatmap' &&
              !roiDrawMode && (
                <div className="wipe-handle-overlay">
                  <div
                    className={`wipe-handle-knob ${isDraggingSplit ? 'dragging' : ''}`}
                    style={{
                      left: `${handleLeftPct}%`,
                      top: `${handleTopPct}%`,
                      cursor: cursorStyle,
                      transform: `translate(-50%, -50%) scale(${Math.max(0.4, 1 / zoom)})`,
                    }}
                  >
                    {config.mode === 'wipe-horizontal' ? (
                      <MoveVertical size={14} />
                    ) : config.mode === 'wipe-vertical' ? (
                      <MoveHorizontal size={14} />
                    ) : (
                      <SlidersHorizontal
                        size={14}
                        style={{ transform: `rotate(${config.diagonalAngle}deg)` }}
                      />
                    )}
                  </div>
                </div>
              )}
          </div>
        )}

        {/* Contextual Top Badges (only shown when something special is active!) */}
        <div className="stage-top-badges">
          {quickPeek === 'ref' && <span className="peek-pill">REFERENCIA</span>}
          {quickPeek === 'final' && <span className="peek-pill">FINAL</span>}
          {roiDrawMode && <span className="peek-pill">ARRASTRA SOBRE EL SUJETO O ROSTRO</span>}
          {roi && !roiDrawMode && (
            <button className="floating-chip" onClick={() => onRoiChange(null)}>
              <Crop size={11} /> ROI activo <X size={11} />
            </button>
          )}
          {lutPreviewActive && (
            <div className="floating-seg">
              <button
                className={lutCompareMode === 'ref-vs-lut' ? 'active' : ''}
                onClick={() => onLutCompareModeChange('ref-vs-lut')}
              >
                Ref | +LUT
              </button>
              <button
                className={lutCompareMode === 'orig-vs-lut' ? 'active' : ''}
                onClick={() => onLutCompareModeChange('orig-vs-lut')}
              >
                Clip | +LUT
              </button>
            </div>
          )}
        </div>

        {/* Live 10-bit Probe HUD */}
        {probeEnabled && probeData && (probeData.ref || probeData.final) && (
          <div className="probe-hud">
            {probeData.ref && (
              <div className="probe-col">
                <span className="probe-swatch" style={{ background: probeData.ref.hex }} />
                <div>
                  <div className="probe-title">REF · {probeData.ref.ire} IRE</div>
                  <div className="probe-vals">
                    10b: {probeData.ref.r10}/{probeData.ref.g10}/{probeData.ref.b10}
                  </div>
                </div>
              </div>
            )}
            {probeData.final && (
              <div className="probe-col">
                <span className="probe-swatch" style={{ background: probeData.final.hex }} />
                <div>
                  <div className="probe-title final">FINAL · {probeData.final.ire} IRE</div>
                  <div className="probe-vals">
                    10b: {probeData.final.r10}/{probeData.final.g10}/{probeData.final.b10}
                  </div>
                </div>
              </div>
            )}
            {probeData.deltaE !== null && <div className="probe-de">ΔE {probeData.deltaE}</div>}
          </div>
        )}

        {qcViewMode === 'false-color' && hasAnyStill && (
          <div className="false-color-legend">
            <span><i style={{ background: '#7319b9' }} />&lt;2%</span>
            <span><i style={{ background: '#204be1' }} />10%</span>
            <span><i style={{ background: '#44cd4e' }} />40%</span>
            <span><i style={{ background: '#eb87a5' }} />55% Piel</span>
            <span><i style={{ background: '#f2d430' }} />85%</span>
            <span><i style={{ background: '#eb2323' }} />Clip</span>
          </div>
        )}

        {qcViewMode === 'deltae-heatmap' && hasAnyStill && (
          <div className="false-color-legend">
            <span><i style={{ background: '#1d7a46' }} />&lt;1.0</span>
            <span><i style={{ background: '#25a8c4' }} />1–2 JND</span>
            <span><i style={{ background: '#FFC400' }} />2–3.5</span>
            <span><i style={{ background: '#F06424' }} />3.5–6</span>
            <span><i style={{ background: '#E02424' }} />&gt;6.0 ΔE₀₀</span>
          </div>
        )}

        {/* Quiet 4-Button Auto-Fading Pill */}
        {hasAnyStill && !isDraggingSplit && (
          <div className={`floating-qc-dock ${showQcMenu || qcActive || showScopes || probeEnabled ? 'pinned' : ''}`}>
            <button
              className={`dock-btn ${showQcMenu || qcActive ? 'active' : ''}`}
              onClick={() => setShowQcMenu((v) => !v)}
            >
              <Sliders size={12} />
              <span>{qcViewMode === 'normal' ? 'QC' : qcViewMode}</span>
            </button>

            <span className="dock-sep" />

            <button
              className={`dock-btn ${showScopes ? 'active' : ''}`}
              onClick={onToggleScopes}
              title="Video Scopes (S)"
            >
              <Activity size={12} />
              <span>Scopes</span>
            </button>

            <button
              className={`dock-btn ${probeEnabled ? 'active' : ''}`}
              onClick={onToggleProbe}
              title="Cuentagotas 10-bit / IRE (I)"
            >
              <Pipette size={12} />
              <span>10-bit</span>
            </button>

            <span className="dock-sep" />

            <button
              className="dock-btn"
              style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5 }}
              onClick={() => onZoomChange(zoom === 1 ? 2 : 1)}
              title="Zoom (Rueda / 0 para ajustar)"
            >
              {Math.round(zoom * 100)}%
            </button>
          </div>
        )}

        {/* Compact QC & Shortcuts Popover */}
        {showQcMenu && (
          <div className="qc-popover">
            <div className="field-row">
              <span className="group-title">Inspección (solo vista previa)</span>
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {QC_MODES.map((m) => (
                  <button
                    key={m.mode}
                    className={`btn btn-sm ${qcViewMode === m.mode ? 'btn-active' : ''}`}
                    onClick={() => onQcViewModeChange(m.mode)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="qc-popover-row">
              <span>Alerta Clipping (Negro / Blanco)</span>
              <label className="switch">
                <input type="checkbox" checked={showClipping} onChange={onToggleClipping} />
                <span className="switch-track" />
              </label>
            </div>

            <div className="qc-popover-row">
              <span>Guías de encuadre</span>
              <select
                className="select-input"
                style={{ width: 132, padding: '3px 6px', fontSize: 11 }}
                value={guideOverlay}
                onChange={(e) => onGuideChange(e.target.value as GuideOverlay)}
              >
                <option value="none">Ninguna</option>
                <option value="thirds">Tercios</option>
                <option value="safe-areas">Safe 90/80%</option>
                <option value="scope-239">Scope 2.39:1</option>
              </select>
            </div>

            <div className="qc-popover-row">
              <span>Zona de enfoque (ROI)</span>
              <button
                className={`btn btn-sm ${roi ? 'btn-active' : ''}`}
                onClick={() => {
                  setShowQcMenu(false);
                  if (roi) onRoiChange(null);
                  else setRoiDrawMode(true);
                }}
              >
                <Crop size={11} />
                {roi ? 'Quitar ROI' : 'Dibujar ROI'}
              </button>
            </div>

            <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
              <div className="shortcuts-pop-grid">
                <span><kbd className="kbd">Tab</kbd> Modo Cine</span>
                <span><kbd className="kbd">Ctrl+C</kbd> Copiar</span>
                <span><kbd className="kbd">A/B</kbd> Ref / Final</span>
                <span><kbd className="kbd">S</kbd> Scopes</span>
                <span><kbd className="kbd">F</kbd> False Color</span>
                <span><kbd className="kbd">R</kbd> Centrar 50%</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {showScopes && (
        <ScopesDock
          refStill={refStill}
          finalStill={finalStill}
          onClose={onToggleScopes}
        />
      )}
    </div>
  );
};
