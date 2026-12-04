import { LoadedStill } from '../types';

export type ScopeType = 'parade' | 'waveform' | 'vectorscope' | 'histogram';
export type ScopeTarget = 'split' | 'ref' | 'final';

function getSampleBuffer(still: LoadedStill, maxW = 260, maxH = 165): ImageData {
  const scale = Math.min(1, maxW / Math.max(1, still.width), maxH / Math.max(1, still.height));
  const w = Math.max(16, Math.round(still.width * scale));
  const h = Math.max(16, Math.round(still.height * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(still.source, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  c.width = 0;
  c.height = 0;
  return imgData;
}

function drawIreGraticule(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
  ctx.font = '9px "JetBrains Mono", Consolas, monospace';
  ctx.textBaseline = 'middle';

  const marks = [0, 25, 50, 75, 100];
  for (const m of marks) {
    const py = y + h - (m / 100) * h;
    ctx.beginPath();
    ctx.moveTo(x, py);
    ctx.lineTo(x + w, py);
    ctx.stroke();
    ctx.fillText(`${m}`, x + 3, py - (m === 0 ? 5 : m === 100 ? -6 : 0));
  }
  ctx.restore();
}

function renderSingleParade(
  ctx: CanvasRenderingContext2D,
  img: ImageData,
  ox: number,
  oy: number,
  w: number,
  h: number
) {
  drawIreGraticule(ctx, ox, oy, w, h);

  const thirdW = Math.floor(w / 3);
  const { width, height, data } = img;

  // Accumulate density per channel column x height
  const binsY = h;
  const cols = thirdW;
  const rGrid = new Uint16Array(cols * binsY);
  const gGrid = new Uint16Array(cols * binsY);
  const bGrid = new Uint16Array(cols * binsY);

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idx = (py * width + px) * 4;
      const col = Math.min(cols - 1, Math.floor((px / width) * cols));
      const ry = Math.min(binsY - 1, binsY - 1 - Math.floor((data[idx] / 255) * (binsY - 1)));
      const gy = Math.min(binsY - 1, binsY - 1 - Math.floor((data[idx + 1] / 255) * (binsY - 1)));
      const by = Math.min(binsY - 1, binsY - 1 - Math.floor((data[idx + 2] / 255) * (binsY - 1)));

      rGrid[ry * cols + col]++;
      gGrid[gy * cols + col]++;
      bGrid[by * cols + col]++;
    }
  }

  const out = ctx.getImageData(ox, oy, w, h);
  const outData = out.data;
  const gain = 26;

  const paintChannel = (
    grid: Uint16Array,
    offsetX: number,
    cr: number,
    cg: number,
    cb: number
  ) => {
    for (let y = 0; y < binsY; y++) {
      for (let x = 0; x < cols; x++) {
        const v = grid[y * cols + x];
        if (v === 0) continue;
        const intensity = Math.min(1, Math.log1p(v * gain) / 5.2);
        const destX = offsetX + x;
        if (destX >= w) continue;
        const pIdx = (y * w + destX) * 4;
        outData[pIdx] = Math.min(255, outData[pIdx] + Math.round(cr * intensity));
        outData[pIdx + 1] = Math.min(255, outData[pIdx + 1] + Math.round(cg * intensity));
        outData[pIdx + 2] = Math.min(255, outData[pIdx + 2] + Math.round(cb * intensity));
        outData[pIdx + 3] = 255;
      }
    }
  };

  paintChannel(rGrid, 0, 255, 78, 72);
  paintChannel(gGrid, thirdW, 82, 245, 118);
  paintChannel(bGrid, thirdW * 2, 86, 155, 255);
  ctx.putImageData(out, ox, oy);

  // Subtle vertical separators
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.beginPath();
  ctx.moveTo(ox + thirdW, oy);
  ctx.lineTo(ox + thirdW, oy + h);
  ctx.moveTo(ox + thirdW * 2, oy);
  ctx.lineTo(ox + thirdW * 2, oy + h);
  ctx.stroke();
  ctx.restore();
}

function renderSingleWaveform(
  ctx: CanvasRenderingContext2D,
  img: ImageData,
  ox: number,
  oy: number,
  w: number,
  h: number
) {
  drawIreGraticule(ctx, ox, oy, w, h);

  const { width, height, data } = img;
  const grid = new Uint16Array(w * h);

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idx = (py * width + px) * 4;
      const luma = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
      const col = Math.min(w - 1, Math.floor((px / width) * w));
      const row = Math.min(h - 1, h - 1 - Math.floor((luma / 255) * (h - 1)));
      grid[row * w + col]++;
    }
  }

  const out = ctx.getImageData(ox, oy, w, h);
  const outData = out.data;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = grid[y * w + x];
      if (v === 0) continue;
      const intensity = Math.min(1, Math.log1p(v * 20) / 4.8);
      const pIdx = (y * w + x) * 4;
      outData[pIdx] = Math.min(255, outData[pIdx] + Math.round(215 * intensity));
      outData[pIdx + 1] = Math.min(255, outData[pIdx + 1] + Math.round(235 * intensity));
      outData[pIdx + 2] = Math.min(255, outData[pIdx + 2] + Math.round(215 * intensity));
      outData[pIdx + 3] = 255;
    }
  }
  ctx.putImageData(out, ox, oy);
}

function renderSingleVectorscope(
  ctx: CanvasRenderingContext2D,
  img: ImageData,
  ox: number,
  oy: number,
  w: number,
  h: number
) {
  const cx = ox + w * 0.5;
  const cy = oy + h * 0.5;
  const radius = Math.min(w, h) * 0.44;

  // Graticule rings & crosshairs
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  for (const rMul of [0.33, 0.66, 1.0]) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * rMul, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.stroke();

  // Rec.709 Skin Tone Indicator Line (I-Line ~123 degrees in Cb/Cr standard vectorscope)
  // In standard vectorscope: +Cb (Blue) is right/down-right, +Cr (Red) is up-left.
  // Using standard Rec.709 Cb (x = +Cb), Cr (y = -Cr):
  // Skin tone sits around angle -123° in canvas coordinates (up-left quadrant ~10:30 clock position)
  const skinAngleRad = (-123 * Math.PI) / 180;
  ctx.strokeStyle = 'rgba(240, 178, 122, 0.62)';
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(skinAngleRad) * radius, cy + Math.sin(skinAngleRad) * radius);
  ctx.stroke();
  ctx.setLineDash([]);

  // Target markers (R, Mg, B, Cy, G, Yl) using Rec.709 YCbCr math
  const targets: Array<{ label: string; r: number; g: number; b: number; col: string }> = [
    { label: 'R', r: 1, g: 0, b: 0, col: '#ff6666' },
    { label: 'Mg', r: 1, g: 0, b: 1, col: '#e072d8' },
    { label: 'B', r: 0, g: 0, b: 1, col: '#699cff' },
    { label: 'Cy', r: 0, g: 1, b: 1, col: '#5be0e0' },
    { label: 'G', r: 0, g: 1, b: 0, col: '#6ee67c' },
    { label: 'Yl', r: 1, g: 1, b: 0, col: '#f0df68' },
  ];

  ctx.font = 'bold 9px "JetBrains Mono", Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const t of targets) {
    const cb = -0.1146 * t.r - 0.3854 * t.g + 0.5 * t.b;
    const cr = 0.5 * t.r - 0.4542 * t.g - 0.0458 * t.b;
    const tx = cx + cb * 1.55 * radius;
    const ty = cy - cr * 1.55 * radius;
    ctx.strokeStyle = t.col;
    ctx.strokeRect(tx - 5, ty - 5, 10, 10);
    ctx.fillStyle = t.col;
    ctx.fillText(t.label, tx, ty - 11);
  }
  ctx.restore();

  // Plot Cb/Cr cloud with true pixel colors
  const { width, height, data } = img;
  const out = ctx.getImageData(ox, oy, w, h);
  const outData = out.data;

  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    const r = data[idx] / 255;
    const g = data[idx + 1] / 255;
    const b = data[idx + 2] / 255;

    const cb = -0.1146 * r - 0.3854 * g + 0.5 * b;
    const cr = 0.5 * r - 0.4542 * g - 0.0458 * b;

    const px = Math.round(w * 0.5 + cb * 1.65 * radius);
    const py = Math.round(h * 0.5 - cr * 1.65 * radius);
    if (px < 0 || px >= w || py < 0 || py >= h) continue;

    const pIdx = (py * w + px) * 4;
    outData[pIdx] = Math.min(255, outData[pIdx] + Math.max(18, Math.round(data[idx] * 0.32)));
    outData[pIdx + 1] = Math.min(255, outData[pIdx + 1] + Math.max(18, Math.round(data[idx + 1] * 0.32)));
    outData[pIdx + 2] = Math.min(255, outData[pIdx + 2] + Math.max(18, Math.round(data[idx + 2] * 0.32)));
    outData[pIdx + 3] = 255;
  }

  ctx.putImageData(out, ox, oy);
}

function renderSingleHistogram(
  ctx: CanvasRenderingContext2D,
  img: ImageData,
  ox: number,
  oy: number,
  w: number,
  h: number
) {
  const bins = 128;
  const rHist = new Float32Array(bins);
  const gHist = new Float32Array(bins);
  const bHist = new Float32Array(bins);
  const { width, height, data } = img;

  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    rHist[Math.min(bins - 1, data[idx] >> 1)]++;
    gHist[Math.min(bins - 1, data[idx + 1] >> 1)]++;
    bHist[Math.min(bins - 1, data[idx + 2] >> 1)]++;
  }

  let maxVal = 1;
  for (let i = 1; i < bins - 1; i++) {
    maxVal = Math.max(maxVal, rHist[i], gHist[i], bHist[i]);
  }

  const drawCurve = (hist: Float32Array, stroke: string, fill: string) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox, oy + h);
    for (let i = 0; i < bins; i++) {
      const x = ox + (i / (bins - 1)) * w;
      const y = oy + h - Math.min(1, hist[i] / maxVal) * (h - 8);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(ox + w, oy + h);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
  };

  drawIreGraticule(ctx, ox, oy, w, h);
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  drawCurve(rHist, 'rgba(255,95,90,0.9)', 'rgba(255,70,65,0.22)');
  drawCurve(gHist, 'rgba(95,240,130,0.9)', 'rgba(75,230,115,0.22)');
  drawCurve(bHist, 'rgba(100,165,255,0.9)', 'rgba(80,150,255,0.22)');
  ctx.restore();
}

function drawPanelLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string) {
  ctx.save();
  ctx.font = 'bold 10px "JetBrains Mono", Consolas, monospace';
  ctx.fillStyle = 'rgba(14,14,14,0.75)';
  const tw = ctx.measureText(text).width;
  ctx.fillRect(x, y, tw + 12, 16);
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 6, y + 8);
  ctx.restore();
}

export function renderScopeCanvas(
  canvas: HTMLCanvasElement,
  scopeType: ScopeType,
  target: ScopeTarget,
  refStill: LoadedStill | null,
  finalStill: LoadedStill | null
) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = '#0c0c0c';
  ctx.fillRect(0, 0, w, h);

  const renderOne = (still: LoadedStill | null, ox: number, ow: number, label: string, color: string) => {
    if (!still) {
      ctx.save();
      ctx.fillStyle = '#555';
      ctx.font = '11px "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`Sin still (${label})`, ox + ow / 2, h / 2);
      ctx.restore();
      return;
    }

    const img = getSampleBuffer(still);
    if (scopeType === 'parade') renderSingleParade(ctx, img, ox, 0, ow, h);
    else if (scopeType === 'waveform') renderSingleWaveform(ctx, img, ox, 0, ow, h);
    else if (scopeType === 'vectorscope') renderSingleVectorscope(ctx, img, ox, 0, ow, h);
    else renderSingleHistogram(ctx, img, ox, 0, ow, h);

    drawPanelLabel(ctx, label, ox + ow - (label.length * 6.5 + 18), 6, color);
  };

  if (target === 'split') {
    const gap = 8;
    const halfW = Math.floor((w - gap) / 2);
    renderOne(refStill, 0, halfW, 'REF', '#d4d4d4');
    renderOne(finalStill, halfW + gap, w - (halfW + gap), 'FINAL', '#e0a458');

    ctx.fillStyle = '#252525';
    ctx.fillRect(halfW, 0, gap, h);
  } else if (target === 'ref') {
    renderOne(refStill, 0, w, 'REFERENCIA', '#d4d4d4');
  } else {
    renderOne(finalStill, 0, w, 'FINAL', '#e0a458');
  }
}
