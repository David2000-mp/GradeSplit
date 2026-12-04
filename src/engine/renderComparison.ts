import {
  AspectPreset,
  ComparisonConfig,
  LoadedStill,
  LoadedWatermark,
} from '../types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OutputLayout {
  canvasW: number;
  canvasH: number;
  imageRect: Rect;
  metaRect: Rect | null;
  hasMetadataContent: boolean;
  unit: number; // proportional scale unit relative to 1080p
}

export interface WipeGeometry {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  handleX: number;
  handleY: number;
  nx: number;
  ny: number;
  halfSpan: number;
}

export function getAspectRatioValue(preset: AspectPreset): number | null {
  switch (preset) {
    case '16:9':
      return 16 / 9;
    case '9:16':
      return 9 / 16;
    case '4:5':
      return 4 / 5;
    case '1:1':
      return 1;
    case '2.39:1':
      return 2.39;
    default:
      return null;
  }
}

export function hasAnyMetadata(config: ComparisonConfig, similarityPct?: number | null): boolean {
  return Boolean(
    config.metaProject.trim() ||
      config.metaScene.trim() ||
      config.metaCamera.trim() ||
      config.metaLut.trim() ||
      config.metaNotes.trim() ||
      (config.showSimilarityInExport && similarityPct !== null && similarityPct !== undefined)
  );
}

export function computeOutputLayout(
  refStill: LoadedStill | null,
  finalStill: LoadedStill | null,
  config: ComparisonConfig,
  maxPreviewLongEdge?: number,
  similarityPct?: number | null
): OutputLayout {
  const baseW = finalStill?.width ?? refStill?.width ?? 1920;
  const baseH = finalStill?.height ?? refStill?.height ?? 1080;
  const isSideH = config.mode === 'side-by-side-h';
  const isSideV = config.mode === 'side-by-side-v';

  const presetRatio = getAspectRatioValue(config.aspectPreset);
  let targetW: number;
  let targetH: number;

  if (config.aspectPreset === 'original' || presetRatio === null) {
    // Original aspect
    if (isSideH) {
      const gap = Math.round((config.sideBySideGap * baseH) / 1080);
      targetW = baseW * 2 + gap;
      targetH = baseH;
    } else if (isSideV) {
      const gap = Math.round((config.sideBySideGap * baseW) / 1920);
      targetW = baseW;
      targetH = baseH * 2 + gap;
    } else {
      targetW = baseW;
      targetH = baseH;
    }

    // Apply resolution scaling for original aspect
    if (config.resolutionPreset !== 'original') {
      const targetLong =
        config.resolutionPreset === '4k'
          ? 3840
          : config.resolutionPreset === '2k'
            ? 2048
            : 1920;
      const currentLong = Math.max(targetW, targetH);
      const scale = targetLong / currentLong;
      targetW = Math.round(targetW * scale);
      targetH = Math.round(targetH * scale);
    }
  } else {
    // Fixed aspect preset
    const dimsByPreset: Record<Exclude<AspectPreset, 'original'>, Record<string, [number, number]>> = {
      '16:9': { original: [Math.max(baseW, 1920), Math.round(Math.max(baseW, 1920) / (16 / 9))], '4k': [3840, 2160], '2k': [2560, 1440], '1080': [1920, 1080] },
      '9:16': { original: [Math.round(Math.max(baseH, 1920) * (9 / 16)), Math.max(baseH, 1920)], '4k': [2160, 3840], '2k': [1440, 2560], '1080': [1080, 1920] },
      '4:5': { original: [Math.min(Math.max(baseW, 1080), 2160), Math.round(Math.min(Math.max(baseW, 1080), 2160) * 1.25)], '4k': [2160, 2700], '2k': [1600, 2000], '1080': [1080, 1350] },
      '1:1': { original: [Math.min(Math.max(baseW, baseH, 1080), 2160), Math.min(Math.max(baseW, baseH, 1080), 2160)], '4k': [2160, 2160], '2k': [1600, 1600], '1080': [1080, 1080] },
      '2.39:1': { original: [Math.max(baseW, 1920), Math.round(Math.max(baseW, 1920) / 2.39)], '4k': [3840, 1606], '2k': [2560, 1071], '1080': [1920, 804] },
    };
    const [w, h] = dimsByPreset[config.aspectPreset][config.resolutionPreset];
    targetW = w;
    targetH = h;
  }

  // Hard cap at 8192 for GPU safety
  const maxSafe = 8192;
  if (Math.max(targetW, targetH) > maxSafe) {
    const s = maxSafe / Math.max(targetW, targetH);
    targetW = Math.round(targetW * s);
    targetH = Math.round(targetH * s);
  }

  // Optional downscale for real-time preview canvas
  if (maxPreviewLongEdge && Math.max(targetW, targetH) > maxPreviewLongEdge) {
    const s = maxPreviewLongEdge / Math.max(targetW, targetH);
    targetW = Math.max(2, Math.round(targetW * s));
    targetH = Math.max(2, Math.round(targetH * s));
  }

  const hasMeta = config.showMetadata && hasAnyMetadata(config, similarityPct);
  const baseUnit = Math.min(targetW, targetH) / 1080;
  const barHeight = hasMeta
    ? Math.max(32, Math.round(74 * baseUnit * config.metadataScale))
    : 0;

  let canvasW = targetW;
  let canvasH = targetH;
  let imageRect: Rect = { x: 0, y: 0, w: targetW, h: targetH };
  let metaRect: Rect | null = null;

  if (hasMeta) {
    if (config.metadataPosition === 'overlay-bottom') {
      metaRect = {
        x: 0,
        y: targetH - barHeight,
        w: targetW,
        h: barHeight,
      };
    } else if (config.aspectPreset === 'original') {
      // Append bar outside the image so zero pixels of the grade are cropped
      canvasH = targetH + barHeight;
      if (config.metadataPosition === 'top-bar') {
        metaRect = { x: 0, y: 0, w: targetW, h: barHeight };
        imageRect = { x: 0, y: barHeight, w: targetW, h: targetH };
      } else {
        imageRect = { x: 0, y: 0, w: targetW, h: targetH };
        metaRect = { x: 0, y: targetH, w: targetW, h: barHeight };
      }
    } else {
      // Reserve bar inside exact fixed social aspect ratio
      if (config.metadataPosition === 'top-bar') {
        metaRect = { x: 0, y: 0, w: targetW, h: barHeight };
        imageRect = { x: 0, y: barHeight, w: targetW, h: Math.max(10, targetH - barHeight) };
      } else {
        imageRect = { x: 0, y: 0, w: targetW, h: Math.max(10, targetH - barHeight) };
        metaRect = { x: 0, y: targetH - barHeight, w: targetW, h: barHeight };
      }
    }
  }

  const unit = Math.min(imageRect.w, imageRect.h) / 1080;

  return {
    canvasW,
    canvasH,
    imageRect,
    metaRect,
    hasMetadataContent: hasMeta,
    unit,
  };
}

/**
 * Computes exact clipped line endpoints and handle center for wipe modes.
 */
export function getWipeGeometry(rect: Rect, config: ComparisonConfig): WipeGeometry {
  const cx = rect.x + rect.w * 0.5;
  const cy = rect.y + rect.h * 0.5;

  if (config.mode === 'wipe-vertical') {
    const x = rect.x + rect.w * config.splitPosition;
    return {
      x1: x,
      y1: rect.y,
      x2: x,
      y2: rect.y + rect.h,
      handleX: x,
      handleY: cy,
      nx: 1,
      ny: 0,
      halfSpan: rect.w * 0.5,
    };
  }

  if (config.mode === 'wipe-horizontal') {
    const y = rect.y + rect.h * config.splitPosition;
    return {
      x1: rect.x,
      y1: y,
      x2: rect.x + rect.w,
      y2: y,
      handleX: cx,
      handleY: y,
      nx: 0,
      ny: 1,
      halfSpan: rect.h * 0.5,
    };
  }

  // Diagonal wipe: angle in degrees from vertical
  const rad = (config.diagonalAngle * Math.PI) / 180;
  const nx = Math.cos(rad);
  const ny = Math.sin(rad);
  const tx = -ny;
  const ty = nx;

  const halfSpan = (rect.w * Math.abs(nx) + rect.h * Math.abs(ny)) * 0.5;
  const d = (config.splitPosition - 0.5) * 2 * halfSpan;
  const px = cx + d * nx;
  const py = cy + d * ny;

  // Clip infinite line P + t*T against rect [rect.x, rect.x+rect.w] x [rect.y, rect.y+rect.h]
  const xMin = rect.x;
  const xMax = rect.x + rect.w;
  const yMin = rect.y;
  const yMax = rect.y + rect.h;

  const ts: number[] = [];
  const eps = 1e-6;

  if (Math.abs(tx) > eps) {
    const t1 = (xMin - px) / tx;
    const y1 = py + t1 * ty;
    if (y1 >= yMin - 1 && y1 <= yMax + 1) ts.push(t1);

    const t2 = (xMax - px) / tx;
    const y2 = py + t2 * ty;
    if (y2 >= yMin - 1 && y2 <= yMax + 1) ts.push(t2);
  }
  if (Math.abs(ty) > eps) {
    const t3 = (yMin - py) / ty;
    const x3 = px + t3 * tx;
    if (x3 >= xMin - 1 && x3 <= xMax + 1) ts.push(t3);

    const t4 = (yMax - py) / ty;
    const x4 = px + t4 * tx;
    if (x4 >= xMin - 1 && x4 <= xMax + 1) ts.push(t4);
  }

  if (ts.length >= 2) {
    ts.sort((a, b) => a - b);
    const tStart = ts[0];
    const tEnd = ts[ts.length - 1];
    const x1 = px + tStart * tx;
    const y1 = py + tStart * ty;
    const x2 = px + tEnd * tx;
    const y2 = py + tEnd * ty;
    return {
      x1,
      y1,
      x2,
      y2,
      handleX: (x1 + x2) * 0.5,
      handleY: (y1 + y2) * 0.5,
      nx,
      ny,
      halfSpan,
    };
  }

  return {
    x1: px,
    y1: py,
    x2: px,
    y2: py,
    handleX: Math.min(xMax, Math.max(xMin, px)),
    handleY: Math.min(yMax, Math.max(yMin, py)),
    nx,
    ny,
    halfSpan,
  };
}

function drawStillIntoRect(
  ctx: CanvasRenderingContext2D,
  still: LoadedStill,
  rect: Rect,
  config: ComparisonConfig
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();

  const imgRatio = still.width / still.height;
  const rectRatio = rect.w / rect.h;

  // Fill background when contain mode is used
  if (config.fitMode === 'contain') {
    if (config.bgMode === 'blur') {
      ctx.save();
      ctx.filter = `blur(${Math.max(12, Math.round(Math.min(rect.w, rect.h) * 0.035))}px) brightness(0.45)`;
      let bw = rect.w;
      let bh = rect.h;
      if (imgRatio > rectRatio) {
        bh = rect.h;
        bw = bh * imgRatio;
      } else {
        bw = rect.w;
        bh = bw / imgRatio;
      }
      const expand = 1.12;
      bw *= expand;
      bh *= expand;
      ctx.drawImage(still.source, rect.x + (rect.w - bw) / 2, rect.y + (rect.h - bh) / 2, bw, bh);
      ctx.restore();
    } else {
      ctx.fillStyle = config.bgColor;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    }

    let dw = rect.w;
    let dh = rect.h;
    if (imgRatio > rectRatio) {
      dw = rect.w;
      dh = dw / imgRatio;
    } else {
      dh = rect.h;
      dw = dh * imgRatio;
    }
    const dx = rect.x + (rect.w - dw) * 0.5;
    const dy = rect.y + (rect.h - dh) * 0.5;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(still.source, dx, dy, dw, dh);
  } else {
    // Cover mode with panX / panY reframing
    let dw = rect.w;
    let dh = rect.h;
    if (imgRatio > rectRatio) {
      dh = rect.h;
      dw = dh * imgRatio;
    } else {
      dw = rect.w;
      dh = dw / imgRatio;
    }
    const overflowX = dw - rect.w;
    const overflowY = dh - rect.h;
    const dx = rect.x - overflowX * (0.5 - config.panX * 0.5);
    const dy = rect.y - overflowY * (0.5 - config.panY * 0.5);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(still.source, dx, dy, dw, dh);
  }

  ctx.restore();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawLabelBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  anchorX: number,
  anchorY: number,
  align: 'left' | 'right',
  vAlign: 'top' | 'bottom',
  config: ComparisonConfig,
  unit: number
) {
  if (!text.trim()) return;

  const fontSize = Math.max(11, Math.round(24 * unit * config.labelScale));
  const isMono = config.labelStyle === 'tech';
  ctx.save();
  ctx.globalAlpha = config.labelOpacity;
  ctx.font = isMono
    ? `600 ${fontSize}px "JetBrains Mono", "Cascadia Mono", Consolas, monospace`
    : `600 ${fontSize}px "Inter", "Segoe UI", system-ui, sans-serif`;
  ctx.textBaseline = 'middle';

  const metrics = ctx.measureText(text);
  const textW = metrics.width;
  const padX = Math.round(fontSize * (config.labelStyle === 'minimal' ? 0.25 : 0.72));
  const padY = Math.round(fontSize * 0.42);
  const boxW = textW + padX * 2;
  const boxH = fontSize + padY * 2;

  const bx = align === 'left' ? anchorX : anchorX - boxW;
  const by = vAlign === 'top' ? anchorY : anchorY - boxH;

  if (config.labelStyle === 'pill') {
    drawRoundedRect(ctx, bx, by, boxW, boxH, boxH * 0.5);
    ctx.fillStyle = 'rgba(12, 12, 12, 0.76)';
    ctx.fill();
    ctx.lineWidth = Math.max(1, unit * 1.4);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.stroke();
    ctx.fillStyle = '#f5f5f5';
    ctx.fillText(text, bx + padX, by + boxH * 0.52);
  } else if (config.labelStyle === 'tech') {
    drawRoundedRect(ctx, bx, by, boxW, boxH, Math.max(2, 4 * unit));
    ctx.fillStyle = 'rgba(10, 10, 10, 0.84)';
    ctx.fill();
    ctx.lineWidth = Math.max(1, unit * 1.5);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, bx + padX, by + boxH * 0.52);
  } else if (config.labelStyle === 'bar') {
    const accentW = Math.max(3, Math.round(4 * unit));
    ctx.fillStyle = 'rgba(10, 10, 10, 0.72)';
    ctx.fillRect(bx, by, boxW + accentW, boxH);
    ctx.fillStyle = '#e5e5e5';
    if (align === 'left') {
      ctx.fillRect(bx, by, accentW, boxH);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, bx + accentW + padX, by + boxH * 0.52);
    } else {
      ctx.fillRect(bx + boxW, by, accentW, boxH);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, bx + padX, by + boxH * 0.52);
    }
  } else {
    // Minimal text with crisp subtle shadow
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = Math.max(4, 10 * unit);
    ctx.shadowOffsetY = Math.max(1, 2 * unit);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, bx + padX, by + boxH * 0.52);
  }

  ctx.restore();
}

function drawMetadataBar(
  ctx: CanvasRenderingContext2D,
  metaRect: Rect,
  config: ComparisonConfig,
  watermark: LoadedWatermark | null,
  unit: number,
  similarityPct?: number | null
) {
  ctx.save();

  const isOverlay = config.metadataPosition === 'overlay-bottom';
  let bgFill = '#0d0d0d';
  let borderCol = 'rgba(255,255,255,0.1)';
  let primaryText = '#ececec';
  let secondaryText = '#9e9e9e';
  let sepColor = 'rgba(255,255,255,0.25)';

  if (config.metadataTheme === 'neutral') {
    bgFill = isOverlay ? 'rgba(26, 26, 26, 0.82)' : '#1c1c1c';
    borderCol = 'rgba(255,255,255,0.12)';
  } else if (config.metadataTheme === 'light') {
    bgFill = isOverlay ? 'rgba(244, 244, 244, 0.9)' : '#f2f2f2';
    borderCol = 'rgba(0,0,0,0.12)';
    primaryText = '#141414';
    secondaryText = '#595959';
    sepColor = 'rgba(0,0,0,0.25)';
  } else if (isOverlay) {
    bgFill = 'rgba(10, 10, 10, 0.78)';
  }

  ctx.fillStyle = bgFill;
  ctx.fillRect(metaRect.x, metaRect.y, metaRect.w, metaRect.h);

  // Subtle divider line between image and bar
  ctx.fillStyle = borderCol;
  if (config.metadataPosition === 'top-bar') {
    ctx.fillRect(metaRect.x, metaRect.y + metaRect.h - Math.max(1, unit), metaRect.w, Math.max(1, unit));
  } else {
    ctx.fillRect(metaRect.x, metaRect.y, metaRect.w, Math.max(1, unit));
  }

  const padX = Math.max(14, Math.round(32 * unit));
  const cy = metaRect.y + metaRect.h * 0.52;

  const fontSize = Math.max(10, Math.round(21 * unit * config.metadataScale));
  const subFontSize = Math.max(9, Math.round(18 * unit * config.metadataScale));

  // Left side: Project + Scene
  const leftItems: Array<{ label?: string; value: string; bold?: boolean }> = [];
  if (config.metaProject.trim()) leftItems.push({ value: config.metaProject.trim(), bold: true });
  if (config.metaScene.trim()) leftItems.push({ value: config.metaScene.trim() });

  // Middle/Right side: Camera, LUT, Notes, optional Match %
  const rightItems: Array<{ prefix?: string; value: string }> = [];
  if (config.metaCamera.trim()) rightItems.push({ value: config.metaCamera.trim() });
  if (config.metaLut.trim()) rightItems.push({ prefix: 'LUT ', value: config.metaLut.trim() });
  if (config.metaNotes.trim()) rightItems.push({ value: config.metaNotes.trim() });
  if (config.showSimilarityInExport && similarityPct !== null && similarityPct !== undefined) {
    rightItems.push({ prefix: 'MATCH ', value: `${similarityPct}%` });
  }

  ctx.textBaseline = 'middle';

  let cursorX = metaRect.x + padX;
  for (let i = 0; i < leftItems.length; i++) {
    const item = leftItems[i];
    ctx.font = item.bold
      ? `600 ${fontSize}px "Inter", "Segoe UI", system-ui, sans-serif`
      : `500 ${subFontSize}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillStyle = item.bold ? primaryText : secondaryText;
    ctx.fillText(item.value, cursorX, cy);
    cursorX += ctx.measureText(item.value).width;

    if (i < leftItems.length - 1) {
      ctx.font = `400 ${subFontSize}px "Inter", sans-serif`;
      ctx.fillStyle = sepColor;
      const sep = '   |   ';
      ctx.fillText(sep, cursorX, cy);
      cursorX += ctx.measureText(sep).width;
    }
  }

  // Reserve space on far right if watermark is placed in metadata bar
  let rightEdge = metaRect.x + metaRect.w - padX;
  if (config.showWatermark && watermark && config.watermarkPosition === 'metadata-bar') {
    const maxLogoH = metaRect.h * 0.62;
    const ratio = watermark.width / watermark.height;
    const lw = maxLogoH * ratio;
    const lx = rightEdge - lw;
    const ly = metaRect.y + (metaRect.h - maxLogoH) * 0.5;
    ctx.save();
    ctx.globalAlpha = config.watermarkOpacity;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(watermark.source, lx, ly, lw, maxLogoH);
    ctx.restore();
    rightEdge = lx - Math.round(22 * unit);
  }

  // Draw right-aligned technical metadata
  if (rightItems.length > 0) {
    const parts = rightItems.map((it) => `${it.prefix ?? ''}${it.value}`);
    const fullText = parts.join('   ·   ');
    ctx.font = `500 ${subFontSize}px "JetBrains Mono", "Inter", Consolas, monospace`;
    ctx.fillStyle = secondaryText;
    const totalW = ctx.measureText(fullText).width;
    const startX = Math.max(cursorX + 24 * unit, rightEdge - totalW);
    // Clip so it never overlaps left text
    ctx.save();
    ctx.beginPath();
    ctx.rect(cursorX + 12 * unit, metaRect.y, Math.max(0, rightEdge - (cursorX + 12 * unit)), metaRect.h);
    ctx.clip();
    ctx.fillText(fullText, startX, cy);
    ctx.restore();
  }

  ctx.restore();
}

function drawWatermarkOnImage(
  ctx: CanvasRenderingContext2D,
  imageRect: Rect,
  config: ComparisonConfig,
  watermark: LoadedWatermark,
  unit: number
) {
  if (!config.showWatermark || config.watermarkPosition === 'metadata-bar') return;

  const targetW = Math.max(24, imageRect.w * config.watermarkScale);
  const ratio = watermark.width / watermark.height;
  const targetH = targetW / ratio;
  const margin = Math.max(12, Math.round(32 * unit * config.watermarkMargin));

  let x = imageRect.x + margin;
  let y = imageRect.y + margin;

  switch (config.watermarkPosition) {
    case 'top-left':
      x = imageRect.x + margin;
      y = imageRect.y + margin;
      break;
    case 'top-right':
      x = imageRect.x + imageRect.w - targetW - margin;
      y = imageRect.y + margin;
      break;
    case 'bottom-left':
      x = imageRect.x + margin;
      y = imageRect.y + imageRect.h - targetH - margin;
      break;
    case 'bottom-right':
      x = imageRect.x + imageRect.w - targetW - margin;
      y = imageRect.y + imageRect.h - targetH - margin;
      break;
    case 'center':
      x = imageRect.x + (imageRect.w - targetW) * 0.5;
      y = imageRect.y + (imageRect.h - targetH) * 0.5;
      break;
  }

  ctx.save();
  ctx.globalAlpha = config.watermarkOpacity;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(watermark.source, x, y, targetW, targetH);
  ctx.restore();
}

export interface RenderOptions {
  refStill: LoadedStill | null;
  finalStill: LoadedStill | null;
  watermark: LoadedWatermark | null;
  config: ComparisonConfig;
  isExport: boolean;
  quickPeek?: 'none' | 'ref' | 'final';
  maxPreviewLongEdge?: number;
  similarityPct?: number | null;
}

export function renderComparisonToCanvas(
  canvas: HTMLCanvasElement,
  options: RenderOptions
): OutputLayout {
  const {
    refStill,
    finalStill,
    watermark,
    config,
    isExport,
    quickPeek = 'none',
    maxPreviewLongEdge,
    similarityPct,
  } = options;
  const layout = computeOutputLayout(
    refStill,
    finalStill,
    config,
    isExport ? undefined : maxPreviewLongEdge,
    similarityPct
  );

  if (canvas.width !== layout.canvasW || canvas.height !== layout.canvasH) {
    canvas.width = layout.canvasW;
    canvas.height = layout.canvasH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return layout;

  const { imageRect, metaRect, unit } = layout;

  // Base fill
  ctx.fillStyle = config.bgColor;
  ctx.fillRect(0, 0, layout.canvasW, layout.canvasH);

  // Quick-peek override (preview only: hold keyboard key to view pure Reference or pure Final)
  if (!isExport && quickPeek !== 'none') {
    const still = quickPeek === 'ref' ? refStill : finalStill;
    if (still) {
      drawStillIntoRect(ctx, still, imageRect, config);
    }
    if (config.showLabels) {
      const margin = Math.max(12, Math.round(28 * unit * config.labelMargin));
      const vPos = config.labelPosition === 'top' ? imageRect.y + margin : imageRect.y + imageRect.h - margin;
      drawLabelBadge(
        ctx,
        quickPeek === 'ref' ? `${config.refLabel} (100%)` : `${config.finalLabel} (100%)`,
        imageRect.x + margin,
        vPos,
        'left',
        config.labelPosition,
        config,
        unit
      );
    }
    if (metaRect) {
      drawMetadataBar(ctx, metaRect, config, watermark, unit, similarityPct);
    }
    return layout;
  }

  const isSideH = config.mode === 'side-by-side-h';
  const isSideV = config.mode === 'side-by-side-v';

  if (isSideH || isSideV) {
    const gap = Math.round(config.sideBySideGap * unit);
    let refRect: Rect;
    let finalRect: Rect;

    if (isSideH) {
      const halfW = (imageRect.w - gap) * 0.5;
      refRect = { x: imageRect.x, y: imageRect.y, w: halfW, h: imageRect.h };
      finalRect = { x: imageRect.x + halfW + gap, y: imageRect.y, w: halfW, h: imageRect.h };
    } else {
      const halfH = (imageRect.h - gap) * 0.5;
      refRect = { x: imageRect.x, y: imageRect.y, w: imageRect.w, h: halfH };
      finalRect = { x: imageRect.x, y: imageRect.y + halfH + gap, w: imageRect.w, h: halfH };
    }

    if (refStill) drawStillIntoRect(ctx, refStill, refRect, config);
    if (finalStill) drawStillIntoRect(ctx, finalStill, finalRect, config);

    // Optional divider line in the middle of gap
    if (config.showDivider && gap === 0) {
      ctx.save();
      ctx.strokeStyle = config.dividerColor;
      ctx.globalAlpha = config.dividerOpacity;
      ctx.lineWidth = Math.max(1, config.dividerWidth * unit);
      ctx.beginPath();
      if (isSideH) {
        const mx = imageRect.x + imageRect.w * 0.5;
        ctx.moveTo(mx, imageRect.y);
        ctx.lineTo(mx, imageRect.y + imageRect.h);
      } else {
        const my = imageRect.y + imageRect.h * 0.5;
        ctx.moveTo(imageRect.x, my);
        ctx.lineTo(imageRect.x + imageRect.w, my);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Labels for each panel
    if (config.showLabels) {
      const margin = Math.max(12, Math.round(24 * unit * config.labelMargin));
      const refY = config.labelPosition === 'top' ? refRect.y + margin : refRect.y + refRect.h - margin;
      const finY = config.labelPosition === 'top' ? finalRect.y + margin : finalRect.y + finalRect.h - margin;
      drawLabelBadge(ctx, config.refLabel, refRect.x + margin, refY, 'left', config.labelPosition, config, unit);
      drawLabelBadge(
        ctx,
        config.finalLabel,
        isSideH ? finalRect.x + finalRect.w - margin : finalRect.x + margin,
        finY,
        isSideH ? 'right' : 'left',
        config.labelPosition,
        config,
        unit
      );
    }
  } else {
    // Wipe modes (vertical, horizontal, diagonal)
    // Layer 1: Final (full image)
    if (finalStill) {
      drawStillIntoRect(ctx, finalStill, imageRect, config);
    }

    // Layer 2: Reference clipped to half-plane
    const geom = getWipeGeometry(imageRect, config);
    if (refStill) {
      ctx.save();
      ctx.beginPath();
      if (config.mode === 'wipe-vertical') {
        ctx.rect(imageRect.x, imageRect.y, Math.max(0, geom.x1 - imageRect.x), imageRect.h);
      } else if (config.mode === 'wipe-horizontal') {
        ctx.rect(imageRect.x, imageRect.y, imageRect.w, Math.max(0, geom.y1 - imageRect.y));
      } else {
        // Construct large half-plane polygon on the "negative normal" side of split line
        const big = Math.max(imageRect.w, imageRect.h) * 4;
        const tx = -geom.ny;
        const ty = geom.nx;
        const mx = (geom.x1 + geom.x2) * 0.5;
        const my = (geom.y1 + geom.y2) * 0.5;
        const p1x = mx - tx * big;
        const p1y = my - ty * big;
        const p2x = mx + tx * big;
        const p2y = my + ty * big;
        const p3x = p2x - geom.nx * big;
        const p3y = p2y - geom.ny * big;
        const p4x = p1x - geom.nx * big;
        const p4y = p1y - geom.ny * big;
        ctx.moveTo(p1x, p1y);
        ctx.lineTo(p2x, p2y);
        ctx.lineTo(p3x, p3y);
        ctx.lineTo(p4x, p4y);
        ctx.closePath();
      }
      ctx.clip();
      drawStillIntoRect(ctx, refStill, imageRect, config);
      ctx.restore();
    }

    // Divider line
    if (config.showDivider) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(imageRect.x, imageRect.y, imageRect.w, imageRect.h);
      ctx.clip();

      if (config.dividerShadow) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
        ctx.shadowBlur = Math.max(3, 8 * unit);
      }
      ctx.strokeStyle = config.dividerColor;
      ctx.globalAlpha = config.dividerOpacity;
      ctx.lineWidth = Math.max(1, config.dividerWidth * unit);
      ctx.beginPath();
      ctx.moveTo(geom.x1, geom.y1);
      ctx.lineTo(geom.x2, geom.y2);
      ctx.stroke();

      // Optional handle circle rendered into exported image if user explicitly enabled it
      if (isExport && config.exportHandleInImage) {
        const r = Math.max(14, 22 * unit);
        ctx.beginPath();
        ctx.arc(geom.handleX, geom.handleY, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(14, 14, 14, 0.78)';
        ctx.fill();
        ctx.strokeStyle = config.dividerColor;
        ctx.lineWidth = Math.max(1.5, 2.2 * unit);
        ctx.stroke();

        // Subtle arrows pointing along normal
        const arrowOff = r * 0.36;
        const arrowLen = r * 0.24;
        const tx = -geom.ny;
        const ty = geom.nx;
        ctx.beginPath();
        // Left/Ref arrow
        ctx.moveTo(geom.handleX - geom.nx * (arrowOff + arrowLen), geom.handleY - geom.ny * (arrowOff + arrowLen));
        ctx.lineTo(geom.handleX - geom.nx * arrowOff + tx * arrowLen, geom.handleY - geom.ny * arrowOff + ty * arrowLen);
        ctx.moveTo(geom.handleX - geom.nx * (arrowOff + arrowLen), geom.handleY - geom.ny * (arrowOff + arrowLen));
        ctx.lineTo(geom.handleX - geom.nx * arrowOff - tx * arrowLen, geom.handleY - geom.ny * arrowOff - ty * arrowLen);
        // Right/Final arrow
        ctx.moveTo(geom.handleX + geom.nx * (arrowOff + arrowLen), geom.handleY + geom.ny * (arrowOff + arrowLen));
        ctx.lineTo(geom.handleX + geom.nx * arrowOff + tx * arrowLen, geom.handleY + geom.ny * arrowOff + ty * arrowLen);
        ctx.moveTo(geom.handleX + geom.nx * (arrowOff + arrowLen), geom.handleY + geom.ny * (arrowOff + arrowLen));
        ctx.lineTo(geom.handleX + geom.nx * arrowOff - tx * arrowLen, geom.handleY + geom.ny * arrowOff - ty * arrowLen);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Labels for wipe modes
    if (config.showLabels) {
      const margin = Math.max(12, Math.round(28 * unit * config.labelMargin));
      if (config.mode === 'wipe-horizontal') {
        drawLabelBadge(ctx, config.refLabel, imageRect.x + margin, imageRect.y + margin, 'left', 'top', config, unit);
        drawLabelBadge(
          ctx,
          config.finalLabel,
          imageRect.x + margin,
          imageRect.y + imageRect.h - margin,
          'left',
          'bottom',
          config,
          unit
        );
      } else {
        const yAnchor = config.labelPosition === 'top' ? imageRect.y + margin : imageRect.y + imageRect.h - margin;
        drawLabelBadge(ctx, config.refLabel, imageRect.x + margin, yAnchor, 'left', config.labelPosition, config, unit);
        drawLabelBadge(
          ctx,
          config.finalLabel,
          imageRect.x + imageRect.w - margin,
          yAnchor,
          'right',
          config.labelPosition,
          config,
          unit
        );
      }
    }
  }

  // Watermark over image area (if not in metadata bar)
  if (watermark) {
    drawWatermarkOnImage(ctx, imageRect, config, watermark, unit);
  }

  // Metadata bar (overlay or outside bar)
  if (metaRect) {
    drawMetadataBar(ctx, metaRect, config, watermark, unit, similarityPct);
  } else if (
    config.showSimilarityInExport &&
    similarityPct !== null &&
    similarityPct !== undefined
  ) {
    // If metadata bar is disabled, draw a subtle centered match badge at bottom of image
    const margin = Math.max(12, Math.round(24 * unit));
    const fontSize = Math.max(11, Math.round(20 * unit));
    const text = `MATCH ${similarityPct}%`;
    ctx.save();
    ctx.font = `600 ${fontSize}px "JetBrains Mono", Consolas, monospace`;
    ctx.textBaseline = 'middle';
    const textW = ctx.measureText(text).width;
    const padX = Math.round(fontSize * 0.72);
    const padY = Math.round(fontSize * 0.4);
    const boxW = textW + padX * 2;
    const boxH = fontSize + padY * 2;
    const bx = imageRect.x + (imageRect.w - boxW) * 0.5;
    const by = imageRect.y + imageRect.h - margin - boxH;
    drawRoundedRect(ctx, bx, by, boxW, boxH, boxH * 0.5);
    ctx.fillStyle = 'rgba(12, 12, 12, 0.78)';
    ctx.fill();
    ctx.lineWidth = Math.max(1, unit * 1.4);
    ctx.strokeStyle = 'rgba(224, 164, 88, 0.55)';
    ctx.stroke();
    ctx.fillStyle = '#f5f5f5';
    ctx.fillText(text, bx + padX, by + boxH * 0.52);
    ctx.restore();
  }

  return layout;
}

export async function exportComparisonBytes(options: Omit<RenderOptions, 'isExport' | 'maxPreviewLongEdge'>): Promise<{
  bytes: Uint8Array;
  width: number;
  height: number;
}> {
  const offscreen = document.createElement('canvas');
  const layout = renderComparisonToCanvas(offscreen, {
    ...options,
    isExport: true,
  });

  const mime = options.config.exportFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
  const quality = options.config.exportFormat === 'jpeg' ? options.config.jpegQuality : undefined;

  const blob = await new Promise<Blob>((resolve, reject) => {
    offscreen.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('No se pudo codificar la imagen de exportación.'));
      },
      mime,
      quality
    );
  });

  const ab = await blob.arrayBuffer();
  offscreen.width = 0;
  offscreen.height = 0;
  return {
    bytes: new Uint8Array(ab),
    width: layout.canvasW,
    height: layout.canvasH,
  };
}
