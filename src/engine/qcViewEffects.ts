import { LoadedStill } from '../types';
import { Rect } from './renderComparison';

export type QCViewMode = 'normal' | 'false-color' | 'mono' | 'sat-map' | 'difference';
export type GuideOverlay = 'none' | 'thirds' | 'safe-areas' | 'scope-239';

export interface PixelProbeSample {
  r: number;
  g: number;
  b: number;
  r10: number;
  g10: number;
  b10: number;
  ire: number;
  hex: string;
  L: number;
  a: number;
  bLab: number;
}

export interface DualProbeResult {
  ref: PixelProbeSample | null;
  final: PixelProbeSample | null;
  deltaE: number | null;
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  let x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  let y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  let z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const eps = 216 / 24389;
  const k = 903.3;
  x = x > eps ? Math.cbrt(x) : (k * x + 16) / 116;
  y = y > eps ? Math.cbrt(y) : (k * y + 16) / 116;
  z = z > eps ? Math.cbrt(z) : (k * z + 16) / 116;
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function toHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')
  );
}

/**
 * Applies cinema QC visualization (False Color, Mono, Sat Map, Clipping)
 * ONLY inside `imageRect` of the preview canvas (never touches clean export).
 */
export function applyQCViewEffect(
  canvas: HTMLCanvasElement,
  imageRect: Rect,
  viewMode: QCViewMode,
  showClipping: boolean,
  refStill: LoadedStill | null,
  finalStill: LoadedStill | null
) {
  if (viewMode === 'normal' && !showClipping) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const rx = Math.max(0, Math.floor(imageRect.x));
  const ry = Math.max(0, Math.floor(imageRect.y));
  const rw = Math.min(canvas.width - rx, Math.ceil(imageRect.w));
  const rh = Math.min(canvas.height - ry, Math.ceil(imageRect.h));
  if (rw <= 0 || rh <= 0) return;

  // Special mode: Amplified Difference between Reference and Final
  if (viewMode === 'difference' && refStill && finalStill) {
    const tmpA = document.createElement('canvas');
    tmpA.width = rw;
    tmpA.height = rh;
    const ctxA = tmpA.getContext('2d', { willReadFrequently: true })!;
    ctxA.drawImage(refStill.source, 0, 0, rw, rh);
    const dA = ctxA.getImageData(0, 0, rw, rh).data;
    tmpA.width = 0;
    tmpA.height = 0;

    const tmpB = document.createElement('canvas');
    tmpB.width = rw;
    tmpB.height = rh;
    const ctxB = tmpB.getContext('2d', { willReadFrequently: true })!;
    ctxB.drawImage(finalStill.source, 0, 0, rw, rh);
    const dB = ctxB.getImageData(0, 0, rw, rh).data;
    tmpB.width = 0;
    tmpB.height = 0;

    const out = ctx.getImageData(rx, ry, rw, rh);
    const od = out.data;
    for (let i = 0; i < od.length; i += 4) {
      od[i] = Math.min(255, Math.abs(dB[i] - dA[i]) * 3);
      od[i + 1] = Math.min(255, Math.abs(dB[i + 1] - dA[i + 1]) * 3);
      od[i + 2] = Math.min(255, Math.abs(dB[i + 2] - dA[i + 2]) * 3);
      od[i + 3] = 255;
    }
    ctx.putImageData(out, rx, ry);
    return;
  }

  const imgData = ctx.getImageData(rx, ry, rw, rh);
  const d = imgData.data;

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const ire = (luma / 255) * 100;

    if (viewMode === 'false-color') {
      // Standard cinema False Color IRE bands (ARRI / Resolve reference)
      if (ire < 2.5) {
        d[i] = 115; d[i + 1] = 25; d[i + 2] = 185; // Purple (crushed blacks)
      } else if (ire < 10) {
        d[i] = 32; d[i + 1] = 75; d[i + 2] = 225; // Deep blue (shadows)
      } else if (ire < 20) {
        d[i] = 45; d[i + 1] = 178; d[i + 2] = 215; // Cyan (dark midtones)
      } else if (ire >= 38 && ire <= 42.5) {
        d[i] = 68; d[i + 1] = 205; d[i + 2] = 78; // Green (18% middle gray)
      } else if (ire >= 52 && ire <= 58.5) {
        d[i] = 235; d[i + 1] = 135; d[i + 2] = 165; // Pink (skin tone exposure)
      } else if (ire >= 94) {
        d[i] = 235; d[i + 1] = 35; d[i + 2] = 35; // Red (clipping highlights)
      } else if (ire >= 80) {
        d[i] = 242; d[i + 1] = 212; d[i + 2] = 48; // Yellow (near clip)
      } else {
        const gray = Math.round(luma * 0.85);
        d[i] = gray; d[i + 1] = gray; d[i + 2] = gray;
      }
    } else if (viewMode === 'mono') {
      const y = Math.round(luma);
      d[i] = y; d[i + 1] = y; d[i + 2] = y;
    } else if (viewMode === 'sat-map') {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
      // Clean heat visualization: low sat = dark gray, medium = green/yellow, high = bright orange/red
      if (sat < 0.25) {
        const v = Math.round(28 + sat * 180);
        d[i] = v; d[i + 1] = v; d[i + 2] = v;
      } else if (sat < 0.6) {
        const t = (sat - 0.25) / 0.35;
        d[i] = Math.round(45 + t * 185);
        d[i + 1] = Math.round(165 + t * 50);
        d[i + 2] = Math.round(120 - t * 90);
      } else {
        const t = Math.min(1, (sat - 0.6) / 0.4);
        d[i] = 245;
        d[i + 1] = Math.round(205 - t * 175);
        d[i + 2] = Math.round(35 - t * 20);
      }
    }

    if (showClipping && viewMode !== 'false-color') {
      if (r >= 251 || g >= 251 || b >= 251) {
        d[i] = 245; d[i + 1] = 40; d[i + 2] = 40; // Clipped highlight warning
      } else if (r <= 3 && g <= 3 && b <= 3) {
        d[i] = 45; d[i + 1] = 115; d[i + 2] = 250; // Crushed black warning
      }
    }
  }

  ctx.putImageData(imgData, rx, ry);
}

export function drawSafeGuidesOverlay(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  guide: GuideOverlay
) {
  if (guide === 'none') return;
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
  ctx.lineWidth = Math.max(1, Math.min(rect.w, rect.h) / 900);

  if (guide === 'thirds') {
    ctx.beginPath();
    ctx.moveTo(rect.x + rect.w / 3, rect.y);
    ctx.lineTo(rect.x + rect.w / 3, rect.y + rect.h);
    ctx.moveTo(rect.x + (rect.w * 2) / 3, rect.y);
    ctx.lineTo(rect.x + (rect.w * 2) / 3, rect.y + rect.h);
    ctx.moveTo(rect.x, rect.y + rect.h / 3);
    ctx.lineTo(rect.x + rect.w, rect.y + rect.h / 3);
    ctx.moveTo(rect.x, rect.y + (rect.h * 2) / 3);
    ctx.lineTo(rect.x + rect.w, rect.y + (rect.h * 2) / 3);
    ctx.stroke();
  } else if (guide === 'safe-areas') {
    // 90% Action Safe (solid) & 80% Title Safe (dashed)
    const m10x = rect.w * 0.05;
    const m10y = rect.h * 0.05;
    ctx.strokeRect(rect.x + m10x, rect.y + m10y, rect.w - m10x * 2, rect.h - m10y * 2);

    ctx.setLineDash([6, 4]);
    const m20x = rect.w * 0.1;
    const m20y = rect.h * 0.1;
    ctx.strokeRect(rect.x + m20x, rect.y + m20y, rect.w - m20x * 2, rect.h - m20y * 2);
    ctx.setLineDash([]);
  } else if (guide === 'scope-239') {
    // 2.39:1 cinema aspect blanking preview bars
    const targetH = rect.w / 2.39;
    if (targetH < rect.h) {
      const barH = (rect.h - targetH) * 0.5;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(rect.x, rect.y, rect.w, barH);
      ctx.fillRect(rect.x, rect.y + rect.h - barH, rect.w, barH);
      ctx.strokeStyle = 'rgba(224, 164, 88, 0.55)';
      ctx.beginPath();
      ctx.moveTo(rect.x, rect.y + barH);
      ctx.lineTo(rect.x + rect.w, rect.y + barH);
      ctx.moveTo(rect.x, rect.y + rect.h - barH);
      ctx.lineTo(rect.x + rect.w, rect.y + rect.h - barH);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Reusable 1x1 sampler canvas for instant zero-lag pixel probing
let probeCanvas: HTMLCanvasElement | null = null;
function sampleSingleStillAtUV(still: LoadedStill | null, u: number, v: number): PixelProbeSample | null {
  if (!still) return null;
  if (!probeCanvas) {
    probeCanvas = document.createElement('canvas');
    probeCanvas.width = 1;
    probeCanvas.height = 1;
  }
  const ctx = probeCanvas.getContext('2d', { willReadFrequently: true })!;
  const sx = Math.max(0, Math.min(still.width - 1, Math.floor(u * still.width)));
  const sy = Math.max(0, Math.min(still.height - 1, Math.floor(v * still.height)));
  ctx.clearRect(0, 0, 1, 1);
  ctx.drawImage(still.source, sx, sy, 1, 1, 0, 0, 1, 1);
  const d = ctx.getImageData(0, 0, 1, 1).data;
  const r = d[0];
  const g = d[1];
  const b = d[2];
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const [L, a, bLab] = rgbToLab(r, g, b);

  return {
    r,
    g,
    b,
    r10: Math.round((r / 255) * 1023),
    g10: Math.round((g / 255) * 1023),
    b10: Math.round((b / 255) * 1023),
    ire: +((luma / 255) * 100).toFixed(1),
    hex: toHex(r, g, b),
    L: +L.toFixed(1),
    a: +a.toFixed(1),
    bLab: +bLab.toFixed(1),
  };
}

export function sampleDualProbe(
  refStill: LoadedStill | null,
  finalStill: LoadedStill | null,
  u: number,
  v: number
): DualProbeResult {
  const ref = sampleSingleStillAtUV(refStill, u, v);
  const fin = sampleSingleStillAtUV(finalStill, u, v);
  let deltaE: number | null = null;
  if (ref && fin) {
    deltaE = +Math.hypot(fin.L - ref.L, fin.a - ref.a, fin.bLab - ref.bLab).toFixed(1);
  }
  return { ref, final: fin, deltaE };
}
