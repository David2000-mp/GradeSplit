import { LoadedStill } from '../types';
import { BatchMatchSummary } from './batchMatcher';

function scoreColor(score: number): string {
  if (score >= 80) return '#5cb874';
  if (score >= 65) return '#e0a458';
  return '#d9534f';
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  still: LoadedStill,
  x: number,
  y: number,
  w: number,
  h: number,
  radius = 8
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = '#0c0c0c';
  ctx.fillRect(x, y, w, h);

  const imgRatio = still.width / Math.max(1, still.height);
  const boxRatio = w / Math.max(1, h);
  let dw = w;
  let dh = h;
  if (imgRatio > boxRatio) {
    dw = h * imgRatio;
  } else {
    dh = w / imgRatio;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(still.source, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
  ctx.restore();
}

/**
 * Renders a minimalist studio Lookbook / Contact Sheet PNG (2400px wide)
 * summarizing Client References + every auto-matched clip with its Match %.
 */
export async function renderProjectContactSheetBytes(params: {
  projectTitle: string;
  clientRefs: LoadedStill[];
  summary: BatchMatchSummary;
}): Promise<Uint8Array> {
  const { projectTitle, clientRefs, summary } = params;
  const W = 2400;
  const pad = 64;
  const gap = 28;
  const cols = 3;
  const cardW = (W - pad * 2 - gap * (cols - 1)) / cols;
  const imgH = Math.round(cardW * (9 / 16));
  const cardH = imgH + 74;

  const headerH = 128;
  const refSectionH = clientRefs.length > 0 ? 256 : 0;
  const rows = Math.max(1, Math.ceil(summary.items.length / cols));
  const clipsSectionH = 60 + rows * (cardH + gap);
  const H = headerH + refSectionH + clipsSectionH + pad;

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Clean neutral charcoal background
  ctx.fillStyle = '#111111';
  ctx.fillRect(0, 0, W, H);

  // Minimalist Header
  ctx.fillStyle = '#FFC400';
  drawRoundedRect(ctx, pad, 44, 8, 46, 4);
  ctx.fill();

  ctx.fillStyle = '#f2f2f2';
  ctx.font = '700 32px "Inter", "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(
    projectTitle.trim() ? `${projectTitle.trim()} — Lookbook de Etalonaje` : 'INTENZA Color — Lookbook de Etalonaje',
    pad + 24,
    56
  );

  ctx.fillStyle = '#8d8d8d';
  ctx.font = '500 16px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(
    `${summary.items.length} clips · ${clientRefs.length} referencias · Match promedio: ${summary.avgBestMatch}% · ${new Date().toLocaleDateString('es-ES')}`,
    pad + 24,
    88
  );

  // Summary pills on right
  const stats = [
    { label: 'MATCH', val: `${summary.avgBestMatch}%`, col: scoreColor(summary.avgBestMatch) },
    { label: 'LISTOS', val: `${summary.readyCount}`, col: '#5cb874' },
    { label: 'AFINAR', val: `${summary.refineCount}`, col: '#e0a458' },
    { label: 'PRIORIT.', val: `${summary.priorityCount}`, col: '#d9534f' },
  ];
  let sx = W - pad;
  ctx.textAlign = 'center';
  for (let i = stats.length - 1; i >= 0; i--) {
    const st = stats[i];
    const bw = 112;
    sx -= bw;
    drawRoundedRect(ctx, sx, 38, bw, 58, 10);
    ctx.fillStyle = '#181818';
    ctx.fill();
    ctx.strokeStyle = '#282828';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = st.col;
    ctx.font = '700 22px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(st.val, sx + bw / 2, 61);
    ctx.fillStyle = '#787878';
    ctx.font = '600 10px "Inter", sans-serif';
    ctx.fillText(st.label, sx + bw / 2, 83);
    sx -= 14;
  }
  ctx.textAlign = 'left';

  // Divider line
  ctx.fillStyle = '#242424';
  ctx.fillRect(pad, headerH - 8, W - pad * 2, 1);

  let cursorY = headerH + 22;

  // Client References Row
  if (clientRefs.length > 0) {
    ctx.fillStyle = '#9a9a9a';
    ctx.font = '700 14px "Inter", sans-serif';
    ctx.fillText('REFERENCIAS DEL CLIENTE', pad, cursorY);
    cursorY += 22;

    const shownRefs = clientRefs.slice(0, 6);
    const refGap = 20;
    const refW = Math.min(360, (W - pad * 2 - refGap * (shownRefs.length - 1)) / shownRefs.length);
    const refH = 164;

    shownRefs.forEach((ref, i) => {
      const rx = pad + i * (refW + refGap);
      drawCover(ctx, ref, rx, cursorY, refW, refH, 8);
      ctx.strokeStyle = '#2e2e2e';
      ctx.lineWidth = 1.5;
      drawRoundedRect(ctx, rx, cursorY, refW, refH, 8);
      ctx.stroke();

      ctx.fillStyle = '#cccccc';
      ctx.font = '600 13px "JetBrains Mono", Consolas, monospace';
      ctx.fillText(ref.name.replace(/\.[^.]+$/, ''), rx + 4, cursorY + refH + 18);
    });

    cursorY += refH + 56;
  }

  // Clips Grid
  ctx.fillStyle = '#9a9a9a';
  ctx.font = '700 14px "Inter", sans-serif';
  ctx.fillText('CLIPS EVALUADOS (AUTO-MATCH)', pad, cursorY);
  cursorY += 24;

  summary.items.forEach((item, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = pad + col * (cardW + gap);
    const y = cursorY + row * (cardH + gap);

    drawRoundedRect(ctx, x, y, cardW, cardH, 10);
    ctx.fillStyle = '#181818';
    ctx.fill();
    ctx.strokeStyle = '#262626';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    drawCover(ctx, item.clip, x + 8, y + 8, cardW - 16, imgH - 8, 7);

    // Match % floating badge on top-right of thumbnail
    const score = item.bestReport.overall;
    const badgeCol = scoreColor(score);
    const bText = `${score}%`;
    ctx.font = '700 18px "JetBrains Mono", Consolas, monospace';
    const bW = ctx.measureText(bText).width + 24;
    drawRoundedRect(ctx, x + cardW - 18 - bW, y + 18, bW, 32, 16);
    ctx.fillStyle = 'rgba(12, 12, 12, 0.85)';
    ctx.fill();
    ctx.strokeStyle = badgeCol;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = badgeCol;
    ctx.textAlign = 'center';
    ctx.fillText(bText, x + cardW - 18 - bW / 2, y + 35);
    ctx.textAlign = 'left';

    // Footer metadata
    ctx.fillStyle = '#ececec';
    ctx.font = '600 16px "Inter", sans-serif';
    ctx.fillText(item.clip.name.replace(/\.[^.]+$/, ''), x + 14, y + imgH + 22);

    ctx.fillStyle = '#8b8b8b';
    ctx.font = '500 13px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(
      `Ref: ${item.bestRef.name.replace(/\.[^.]+$/, '')}  ·  ${item.bestReport.verdict}`,
      x + 14,
      y + imgH + 48
    );
  });

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo renderizar el Lookbook.'))),
      'image/png'
    );
  });
  const ab = await blob.arrayBuffer();
  canvas.width = 0;
  canvas.height = 0;
  return new Uint8Array(ab);
}
