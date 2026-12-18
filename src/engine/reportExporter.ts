import { ComparisonConfig, LoadedStill } from '../types';
import { ColorSimilarityReport } from './colorSimilarity';
import { ReferenceIntelligenceProfile } from './referenceIntelligence';
import type { ResolveClosedLoopReport } from './closedLoopVerify';

export type MatchReportExportFormat = 'png+txt' | 'png' | 'txt' | 'json';

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function scoreColor(score: number): string {
  if (score >= 85) return '#5cb874';
  if (score >= 68) return '#e0a458';
  if (score >= 50) return '#d9834f';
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

function drawImageContain(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement | HTMLImageElement,
  sw: number,
  sh: number,
  x: number,
  y: number,
  w: number,
  h: number
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 8);
  ctx.clip();
  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(x, y, w, h);

  const ratio = sw / Math.max(1, sh);
  const boxRatio = w / Math.max(1, h);
  let dw = w;
  let dh = h;
  if (ratio > boxRatio) {
    dh = w / ratio;
  } else {
    dw = h * ratio;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, x + (w - dw) * 0.5, y + (h - dh) * 0.5, dw, dh);
  ctx.restore();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxW && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Generates a structured plain-text technical match report (.txt)
 */
export function buildMatchReportText(params: {
  refStill: LoadedStill;
  finalStill: LoadedStill;
  report: ColorSimilarityReport;
  config: ComparisonConfig;
  lutApplied: boolean;
  originalScore?: number | null;
}): string {
  const { refStill, finalStill, report, config, lutApplied, originalScore } = params;
  const now = new Date().toLocaleString('es-ES');
  const lines: string[] = [
    '====================================================================',
    '  INTENZA COLOR — REPORTE CIENTÍFICO DE COINCIDENCIA (CIEDE2000)',
    '  INTENZA — Independent Creative Software',
    '====================================================================',
    `Fecha:                 ${now}`,
  ];

  if (config.metaProject.trim()) lines.push(`Proyecto:              ${config.metaProject.trim()}`);
  if (config.metaScene.trim()) lines.push(`Escena / Plano:        ${config.metaScene.trim()}`);
  if (config.metaCamera.trim()) lines.push(`Cámara / Color:        ${config.metaCamera.trim()}`);
  if (config.metaLut.trim()) lines.push(`LUT / Look:            ${config.metaLut.trim()}`);
  if (config.metaNotes.trim()) lines.push(`Notas:                 ${config.metaNotes.trim()}`);

  lines.push(
    '',
    `Referencia (${config.refLabel}): ${refStill.name} (${refStill.width}x${refStill.height} ${refStill.format})`,
    `Final (${config.finalLabel}):      ${finalStill.name} (${finalStill.width}x${finalStill.height} ${finalStill.format})`,
    `Contexto detectado:    ${
      report.comparisonContext === 'different-shots'
        ? 'Tomas distintas (análisis invariante al encuadre)'
        : `Misma toma (${report.structuralSimilarity}% similitud estructural)`
    }`,
    lutApplied
      ? `Previsualización LUT:  ACTIVADA (Original: ${originalScore ?? '-'}% -> Con LUT: ${report.overall}%)`
      : 'Previsualización LUT:  Desactivada',
    '',
    '--------------------------------------------------------------------',
    `  COINCIDENCIA GLOBAL DE COLOR GRADING:  ${report.overall}%  (${report.verdict.toUpperCase()})`,
    `  ADN del Look (invariante a escena):    ${report.gradingDnaScore}%`,
    `  Distancia perceptual media (ΔE):       ${report.meanDeltaE}`,
    '--------------------------------------------------------------------',
    '',
    '1. DESGLOSE DE SIMILITUD',
    `   - Split-Toning (Cast neutro):   ${report.splitToneScore}%`,
    `   - Curva (Negro / Blanco):       ${report.toneCurveScore}%  (Δ Negro: ${report.blackPointDelta >= 0 ? '+' : ''}${report.blackPointDelta} L* | Δ Blanco: ${report.whitePointDelta >= 0 ? '+' : ''}${report.whitePointDelta} L*)`,
    `   - Balance de color (a*/b*):     ${report.colorBalanceScore}%  (Δa*: ${report.tintDeltaA >= 0 ? '+' : ''}${report.tintDeltaA} | Δb*: ${report.tempDeltaB >= 0 ? '+' : ''}${report.tempDeltaB})`,
    `   - Saturación / Croma:           ${report.saturationScore}%  (${report.saturationDeltaPct >= 0 ? '+' : ''}${report.saturationDeltaPct}%)`,
    `   - Exposición (L*):              ${report.exposureScore}%  (${report.exposureDeltaL >= 0 ? '+' : ''}${report.exposureDeltaL} L*)`,
    `   - Contraste (Rango P5-P95):     ${report.contrastScore}%  (${report.contrastDelta >= 0 ? '+' : ''}${report.contrastDelta})`,
    `   - Distribución tonal (Hist):    ${report.histogramScore}%`,
    '',
    '2. ADN DEL LOOK DETECTADO',
    `   [REFERENCIA] ${report.refLook.splitToneLabel} | ${report.refLook.contrastStyle} | ${report.refLook.saturationStyle} (Negro: ${report.refLook.blackPoint} / Blanco: ${report.refLook.whitePoint})`,
    `   [FINAL]      ${report.finalLook.splitToneLabel} | ${report.finalLook.contrastStyle} | ${report.finalLook.saturationStyle} (Negro: ${report.finalLook.blackPoint} / Blanco: ${report.finalLook.whitePoint})`,
    '',
    '3. ZONAS 3-WAY (LIFT / GAMMA / GAIN)',
    `   - ${report.zones.shadows.label.padEnd(20)} ${report.zones.shadows.similarity}%  | Ref ${report.zones.shadows.refHex} vs Final ${report.zones.shadows.finalHex} | ΔE ${report.zones.shadows.deltaE} (${report.zones.shadows.tintNote})`,
    `   - ${report.zones.midtones.label.padEnd(20)} ${report.zones.midtones.similarity}%  | Ref ${report.zones.midtones.refHex} vs Final ${report.zones.midtones.finalHex} | ΔE ${report.zones.midtones.deltaE} (${report.zones.midtones.tintNote})`,
    `   - ${report.zones.highlights.label.padEnd(20)} ${report.zones.highlights.similarity}%  | Ref ${report.zones.highlights.refHex} vs Final ${report.zones.highlights.finalHex} | ΔE ${report.zones.highlights.deltaE} (${report.zones.highlights.tintNote})`,
  );

  if (report.skinToneMatch.detected) {
    lines.push(
      '',
      '4. TONOS DE PIEL (SKIN LINE)',
      `   - Coincidencia: ${report.skinToneMatch.similarity}% | Ref ${report.skinToneMatch.refHex} vs Final ${report.skinToneMatch.finalHex} | ${report.skinToneMatch.note}`
    );
  }

  const sharedHues = report.hueVectors.filter((h) => h.shared);
  if (sharedHues.length > 0) {
    lines.push('', '5. VECTORES DE COLOR COMPARTIDOS');
    for (const h of sharedHues) {
      lines.push(
        `   - ${h.label.padEnd(18)} ${String(h.similarity).padStart(3)}%  | Matiz: ${h.hueShiftDeg >= 0 ? '+' : ''}${h.hueShiftDeg}° | Sat: ${h.satDiffPct >= 0 ? '+' : ''}${h.satDiffPct}%`
      );
    }
  }

  lines.push('', '6. RECETA DE IGUALACIÓN PARA DAVINCI RESOLVE');
  for (const s of report.suggestions) {
    lines.push(`   * ${s}`);
  }
  lines.push('');

  return lines.join('\r\n');
}

/**
 * Generates structured JSON match report (.json)
 */
export function buildMatchReportJson(params: {
  refStill: LoadedStill;
  finalStill: LoadedStill;
  report: ColorSimilarityReport;
  config: ComparisonConfig;
  lutApplied: boolean;
  originalScore?: number | null;
}): string {
  const { refStill, finalStill, report, config, lutApplied, originalScore } = params;
  return JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      app: 'INTENZA Color',
      vendor: 'INTENZA — Independent Creative Software',
      scientificMetrics: report.scientificMetrics ?? null,
      metadata: {
        project: config.metaProject,
        scene: config.metaScene,
        camera: config.metaCamera,
        lut: config.metaLut,
        notes: config.metaNotes,
      },
      reference: {
        label: config.refLabel,
        name: refStill.name,
        width: refStill.width,
        height: refStill.height,
        format: refStill.format,
      },
      final: {
        label: config.finalLabel,
        name: finalStill.name,
        width: finalStill.width,
        height: finalStill.height,
        format: finalStill.format,
      },
      lutPreviewApplied: lutApplied,
      originalScoreBeforeLut: originalScore ?? null,
      match: {
        overallPercent: report.overall,
        gradingDnaPercent: report.gradingDnaScore,
        verdict: report.verdict,
        comparisonContext: report.comparisonContext,
        structuralSimilarityPercent: report.structuralSimilarity,
        meanDeltaE: report.meanDeltaE,
        breakdown: {
          splitTonePercent: report.splitToneScore,
          toneCurvePercent: report.toneCurveScore,
          colorBalancePercent: report.colorBalanceScore,
          saturationPercent: report.saturationScore,
          exposurePercent: report.exposureScore,
          contrastPercent: report.contrastScore,
          histogramPercent: report.histogramScore,
        },
        deltas: {
          exposureDeltaL: report.exposureDeltaL,
          contrastDelta: report.contrastDelta,
          blackPointDelta: report.blackPointDelta,
          whitePointDelta: report.whitePointDelta,
          tintDeltaA: report.tintDeltaA,
          tempDeltaB: report.tempDeltaB,
          saturationDeltaPct: report.saturationDeltaPct,
        },
        lookDna: {
          reference: report.refLook,
          final: report.finalLook,
        },
        zones3Way: report.zones,
        skinToneMatch: report.skinToneMatch,
        sharedHueVectors: report.hueVectors.filter((h) => h.shared),
        resolveSuggestions: report.suggestions,
      },
    },
    null,
    2
  );
}

/**
 * Renders a studio-grade 1600x1040 visual PNG Match Report Card for client delivery & QC archives.
 */
export async function renderMatchReportPngBytes(params: {
  refStill: LoadedStill;
  finalStill: LoadedStill;
  report: ColorSimilarityReport;
  config: ComparisonConfig;
  lutApplied: boolean;
  originalScore?: number | null;
}): Promise<Uint8Array> {
  const { refStill, finalStill, report, config, lutApplied, originalScore } = params;
  const W = 1600;
  const H = 1040;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Background
  ctx.fillStyle = '#121212';
  ctx.fillRect(0, 0, W, H);

  // Header Bar
  ctx.fillStyle = '#191919';
  ctx.fillRect(0, 0, W, 86);
  ctx.fillStyle = '#2a2a2a';
  ctx.fillRect(0, 86, W, 1);

  // Brand + Title
  ctx.fillStyle = '#e0a458';
  drawRoundedRect(ctx, 36, 26, 12, 34, 4);
  ctx.fill();

  ctx.fillStyle = '#f2f2f2';
  ctx.font = '700 24px "Inter", "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('REPORTE DE COINCIDENCIA DE COLOR GRADING', 62, 36);

  const metaParts = [
    config.metaProject.trim(),
    config.metaScene.trim(),
    config.metaCamera.trim(),
    config.metaLut.trim(),
  ].filter(Boolean);
  ctx.fillStyle = '#9a9a9a';
  ctx.font = '500 14px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(
    metaParts.length > 0
      ? metaParts.join('  ·  ')
      : `INTENZA Color · CIEDE2000  ·  ${new Date().toLocaleDateString('es-ES')}`,
    62,
    63
  );

  // Context Badge on Right of Header
  const ctxLabel =
    report.comparisonContext === 'different-shots'
      ? 'MODO: TOMAS DISTINTAS (ADN DEL LOOK)'
      : `MODO: MISMA TOMA (${report.structuralSimilarity}% ESTRUCTURA)`;
  ctx.font = '600 13px "JetBrains Mono", Consolas, monospace';
  const badgeW = ctx.measureText(ctxLabel).width + 28;
  drawRoundedRect(ctx, W - 36 - badgeW, 27, badgeW, 32, 16);
  ctx.fillStyle = 'rgba(224, 164, 88, 0.14)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(224, 164, 88, 0.45)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#e0a458';
  ctx.fillText(ctxLabel, W - 36 - badgeW + 14, 43);

  // Row 1: Reference Still | Central Score Gauge | Final Still
  const row1Y = 114;
  const thumbW = 540;
  const thumbH = 304;

  // Ref card
  drawRoundedRect(ctx, 36, row1Y, thumbW, thumbH + 44, 10);
  ctx.fillStyle = '#1a1a1a';
  ctx.fill();
  ctx.strokeStyle = '#2b2b2b';
  ctx.stroke();
  drawImageContain(ctx, refStill.source, refStill.width, refStill.height, 46, row1Y + 10, thumbW - 20, thumbH - 10);
  ctx.fillStyle = '#d4d4d4';
  ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(`${config.refLabel.toUpperCase()} · ${refStill.name}`, 50, row1Y + thumbH + 22);

  // Final card
  const finX = W - 36 - thumbW;
  drawRoundedRect(ctx, finX, row1Y, thumbW, thumbH + 44, 10);
  ctx.fillStyle = '#1a1a1a';
  ctx.fill();
  ctx.strokeStyle = '#2b2b2b';
  ctx.stroke();
  drawImageContain(ctx, finalStill.source, finalStill.width, finalStill.height, finX + 10, row1Y + 10, thumbW - 20, thumbH - 10);
  ctx.fillStyle = '#e0a458';
  ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(
    `${config.finalLabel.toUpperCase()}${lutApplied ? ' (+LUT 3D)' : ''} · ${finalStill.name}`,
    finX + 14,
    row1Y + thumbH + 22
  );

  // Center Gauge Card
  const centerX = 36 + thumbW + 24;
  const centerW = W - 72 - thumbW * 2 - 48;
  drawRoundedRect(ctx, centerX, row1Y, centerW, thumbH + 44, 10);
  ctx.fillStyle = '#181818';
  ctx.fill();
  ctx.strokeStyle = '#2e2e2e';
  ctx.stroke();

  const ringCx = centerX + centerW * 0.5;
  const ringCy = row1Y + 128;
  const ringR = 82;
  const ringCol = scoreColor(report.overall);

  ctx.beginPath();
  ctx.arc(ringCx, ringCy, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = '#2b2b2b';
  ctx.lineWidth = 14;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(
    ringCx,
    ringCy,
    ringR,
    -Math.PI / 2,
    -Math.PI / 2 + (Math.PI * 2 * report.overall) / 100
  );
  ctx.strokeStyle = ringCol;
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 46px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(`${report.overall}%`, ringCx, ringCy - 4);
  ctx.fillStyle = '#9a9a9a';
  ctx.font = '600 12px "Inter", sans-serif';
  ctx.fillText('COINCIDENCIA', ringCx, ringCy + 30);

  // Verdict pill
  ctx.font = '700 15px "Inter", sans-serif';
  const vText = report.verdict.toUpperCase();
  const vW = ctx.measureText(vText).width + 28;
  drawRoundedRect(ctx, ringCx - vW / 2, row1Y + 234, vW, 30, 15);
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fill();
  ctx.strokeStyle = ringCol;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = ringCol;
  ctx.fillText(vText, ringCx, row1Y + 249);

  ctx.fillStyle = '#b4b4b4';
  ctx.font = '500 13px "JetBrains Mono", Consolas, monospace';
  ctx.fillText(
    `ADN del Look: ${report.gradingDnaScore}%  ·  ΔE ${report.meanDeltaE}`,
    ringCx,
    row1Y + 292
  );
  if (lutApplied && originalScore !== null && originalScore !== undefined) {
    ctx.fillStyle = '#7ee096';
    ctx.font = '600 13px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(`Antes de LUT: ${originalScore}% -> ${report.overall}%`, ringCx, row1Y + 320);
  }
  ctx.textAlign = 'left';

  // Row 2: 3 Columns (Metrics Breakdown | 3-Way + Look DNA | Hue Vectors + DaVinci Recipe)
  const row2Y = row1Y + thumbH + 68;
  const row2H = H - row2Y - 34;
  const colGap = 20;
  const colW = (W - 72 - colGap * 2) / 3;

  // Column 1: Metrics Breakdown + Luma Histogram
  const c1X = 36;
  drawRoundedRect(ctx, c1X, row2Y, colW, row2H, 10);
  ctx.fillStyle = '#181818';
  ctx.fill();
  ctx.strokeStyle = '#2a2a2a';
  ctx.stroke();

  ctx.fillStyle = '#9c9c9c';
  ctx.font = '700 13px "Inter", sans-serif';
  ctx.fillText('DESGLOSE DE SIMILITUD', c1X + 20, row2Y + 28);

  const bars = [
    { label: 'Split-Toning (Cast neutro)', val: report.splitToneScore, info: 'Sombras / Altas' },
    { label: 'Curva (Negro / Blanco)', val: report.toneCurveScore, info: `ΔN ${report.blackPointDelta >= 0 ? '+' : ''}${report.blackPointDelta} L*` },
    { label: 'Balance de color (a*/b*)', val: report.colorBalanceScore, info: `Δa ${report.tintDeltaA} / Δb ${report.tempDeltaB}` },
    { label: 'Saturación / Croma', val: report.saturationScore, info: `${report.saturationDeltaPct >= 0 ? '+' : ''}${report.saturationDeltaPct}%` },
    { label: 'Exposición (L*)', val: report.exposureScore, info: `${report.exposureDeltaL >= 0 ? '+' : ''}${report.exposureDeltaL} L*` },
    { label: 'Contraste (Rango)', val: report.contrastScore, info: `${report.contrastDelta >= 0 ? '+' : ''}${report.contrastDelta}` },
  ];

  let by = row2Y + 62;
  for (const b of bars) {
    ctx.fillStyle = '#ececec';
    ctx.font = '500 13.5px "Inter", sans-serif';
    ctx.fillText(b.label, c1X + 20, by);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#8d8d8d';
    ctx.font = '500 12px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(b.info, c1X + colW - 68, by);

    ctx.fillStyle = scoreColor(b.val);
    ctx.font = '700 14px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(`${b.val}%`, c1X + colW - 20, by);
    ctx.textAlign = 'left';

    const barX = c1X + 20;
    const barW = colW - 40;
    drawRoundedRect(ctx, barX, by + 13, barW, 7, 4);
    ctx.fillStyle = '#272727';
    ctx.fill();
    drawRoundedRect(ctx, barX, by + 13, Math.max(6, (barW * b.val) / 100), 7, 4);
    ctx.fillStyle = scoreColor(b.val);
    ctx.fill();

    by += 48;
  }

  // Mini Luma Histogram at bottom of Column 1
  const hx = c1X + 20;
  const hy = row2Y + row2H - 118;
  const hw = colW - 40;
  const hh = 96;
  drawRoundedRect(ctx, hx, hy, hw, hh, 6);
  ctx.fillStyle = '#101010';
  ctx.fill();
  ctx.strokeStyle = '#272727';
  ctx.stroke();

  const maxH = Math.max(0.001, ...report.refLumaHist, ...report.finalLumaHist);
  const stepX = hw / (report.finalLumaHist.length - 1);

  // Final fill
  ctx.beginPath();
  ctx.moveTo(hx, hy + hh);
  report.finalLumaHist.forEach((v, i) => {
    ctx.lineTo(hx + i * stepX, hy + hh - (v / maxH) * (hh - 14));
  });
  ctx.lineTo(hx + hw, hy + hh);
  ctx.closePath();
  ctx.fillStyle = 'rgba(224, 164, 88, 0.28)';
  ctx.fill();

  ctx.beginPath();
  report.finalLumaHist.forEach((v, i) => {
    const px = hx + i * stepX;
    const py = hy + hh - (v / maxH) * (hh - 14);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = '#e0a458';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Ref dashed curve
  ctx.save();
  ctx.setLineDash([5, 3]);
  ctx.beginPath();
  report.refLumaHist.forEach((v, i) => {
    const px = hx + i * stepX;
    const py = hy + hh - (v / maxH) * (hh - 14);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = '#dcdcdc';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#999';
  ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
  ctx.fillText('CURVA DE LUMINANCIA (--- REF   — FINAL)', hx + 10, hy + 14);

  // Column 2: 3-Way Zones + Look DNA + Skin Tone
  const c2X = c1X + colW + colGap;
  drawRoundedRect(ctx, c2X, row2Y, colW, row2H, 10);
  ctx.fillStyle = '#181818';
  ctx.fill();
  ctx.strokeStyle = '#2a2a2a';
  ctx.stroke();

  ctx.fillStyle = '#9c9c9c';
  ctx.font = '700 13px "Inter", sans-serif';
  ctx.fillText('ZONAS 3-WAY (LIFT / GAMMA / GAIN)', c2X + 20, row2Y + 28);

  const zones = [report.zones.shadows, report.zones.midtones, report.zones.highlights];
  let zy = row2Y + 52;
  for (const z of zones) {
    drawRoundedRect(ctx, c2X + 20, zy, colW - 40, 56, 7);
    ctx.fillStyle = '#121212';
    ctx.fill();
    ctx.strokeStyle = '#272727';
    ctx.stroke();

    ctx.fillStyle = z.refHex;
    drawRoundedRect(ctx, c2X + 30, zy + 10, 26, 36, 4);
    ctx.fill();
    ctx.fillStyle = z.finalHex;
    drawRoundedRect(ctx, c2X + 60, zy + 10, 26, 36, 4);
    ctx.fill();

    ctx.fillStyle = '#ececec';
    ctx.font = '600 13.5px "Inter", sans-serif';
    ctx.fillText(z.label, c2X + 98, zy + 21);
    ctx.fillStyle = '#8d8d8d';
    ctx.font = '500 11.5px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(`${z.tintNote} · ΔE ${z.deltaE}`, c2X + 98, zy + 40);

    ctx.textAlign = 'right';
    ctx.fillStyle = scoreColor(z.similarity);
    ctx.font = '700 18px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(`${z.similarity}%`, c2X + colW - 32, zy + 29);
    ctx.textAlign = 'left';

    zy += 66;
  }

  // ADN del Look
  ctx.fillStyle = '#9c9c9c';
  ctx.font = '700 13px "Inter", sans-serif';
  ctx.fillText('ADN DEL LOOK DETECTADO', c2X + 20, zy + 16);

  const drawDnaBox = (title: string, color: string, look: typeof report.refLook, yPos: number) => {
    drawRoundedRect(ctx, c2X + 20, yPos, colW - 40, 74, 7);
    ctx.fillStyle = '#121212';
    ctx.fill();
    ctx.strokeStyle = '#272727';
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = '700 11px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(title, c2X + 32, yPos + 17);
    ctx.fillStyle = '#ececec';
    ctx.font = '600 13px "Inter", sans-serif';
    ctx.fillText(look.splitToneLabel, c2X + 32, yPos + 38);
    ctx.fillStyle = '#8f8f8f';
    ctx.font = '500 11.5px "Inter", sans-serif';
    ctx.fillText(
      `${look.contrastStyle} · N:${look.blackPoint} / B:${look.whitePoint}`,
      c2X + 32,
      yPos + 57
    );
  };

  drawDnaBox('REFERENCIA', '#c8c8c8', report.refLook, zy + 32);
  drawDnaBox('FINAL', '#e0a458', report.finalLook, zy + 114);

  if (report.skinToneMatch.detected) {
    const sy = zy + 198;
    drawRoundedRect(ctx, c2X + 20, sy, colW - 40, 48, 7);
    ctx.fillStyle = '#121212';
    ctx.fill();
    ctx.strokeStyle = '#272727';
    ctx.stroke();
    ctx.fillStyle = report.skinToneMatch.refHex;
    drawRoundedRect(ctx, c2X + 30, sy + 10, 22, 28, 4);
    ctx.fill();
    ctx.fillStyle = report.skinToneMatch.finalHex;
    drawRoundedRect(ctx, c2X + 56, sy + 10, 22, 28, 4);
    ctx.fill();
    ctx.fillStyle = '#ececec';
    ctx.font = '600 12.5px "Inter", sans-serif';
    ctx.fillText(`Tonos de piel: ${report.skinToneMatch.similarity}%`, c2X + 88, sy + 18);
    ctx.fillStyle = '#9a9a9a';
    ctx.font = '400 11.5px "Inter", sans-serif';
    ctx.fillText(report.skinToneMatch.note, c2X + 88, sy + 35);
  }

  // Column 3: Shared Hue Vectors + DaVinci Resolve Recipe
  const c3X = c2X + colW + colGap;
  drawRoundedRect(ctx, c3X, row2Y, colW, row2H, 10);
  ctx.fillStyle = '#181818';
  ctx.fill();
  ctx.strokeStyle = '#2a2a2a';
  ctx.stroke();

  ctx.fillStyle = '#9c9c9c';
  ctx.font = '700 13px "Inter", sans-serif';
  ctx.fillText('VECTORES DE COLOR COMPARTIDOS', c3X + 20, row2Y + 28);

  const sharedHues = report.hueVectors.filter((h) => h.shared);
  let hy3 = row2Y + 50;
  const chipW = (colW - 50) / 2;
  sharedHues.forEach((hv, idx) => {
    const colIdx = idx % 2;
    const rowIdx = Math.floor(idx / 2);
    const x = c3X + 20 + colIdx * (chipW + 10);
    const y = hy3 + rowIdx * 56;
    drawRoundedRect(ctx, x, y, chipW, 48, 6);
    ctx.fillStyle = '#121212';
    ctx.fill();
    ctx.strokeStyle = '#272727';
    ctx.stroke();

    ctx.fillStyle = hv.swatchHex;
    ctx.beginPath();
    ctx.arc(x + 14, y + 17, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ececec';
    ctx.font = '600 12px "Inter", sans-serif';
    ctx.fillText(hv.label, x + 26, y + 17);

    ctx.textAlign = 'right';
    ctx.fillStyle = scoreColor(hv.similarity);
    ctx.font = '700 13px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(`${hv.similarity}%`, x + chipW - 10, y + 17);
    ctx.textAlign = 'left';

    ctx.fillStyle = '#8b8b8b';
    ctx.font = '500 10.5px "JetBrains Mono", Consolas, monospace';
    ctx.fillText(
      `Matiz ${hv.hueShiftDeg >= 0 ? '+' : ''}${hv.hueShiftDeg}° · Sat ${hv.satDiffPct >= 0 ? '+' : ''}${hv.satDiffPct}%`,
      x + 12,
      y + 36
    );
  });

  const recipeY = hy3 + Math.ceil(Math.max(1, sharedHues.length) / 2) * 56 + 16;
  ctx.fillStyle = '#9c9c9c';
  ctx.font = '700 13px "Inter", sans-serif';
  ctx.fillText('RECETA DE IGUALACIÓN (DAVINCI RESOLVE)', c3X + 20, recipeY);

  let ty = recipeY + 26;
  ctx.font = '400 12.5px "Inter", sans-serif';
  for (const tip of report.suggestions) {
    const wrapped = wrapTextLines(ctx, `• ${tip}`, colW - 44);
    for (const ln of wrapped) {
      if (ty > row2Y + row2H - 18) break;
      ctx.fillStyle = '#d8d8d8';
      ctx.fillText(ln, c3X + 20, ty);
      ty += 19;
    }
    ty += 6;
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('No se pudo renderizar el reporte PNG.'))),
      'image/png'
    );
  });
  const ab = await blob.arrayBuffer();
  canvas.width = 0;
  canvas.height = 0;
  return new Uint8Array(ab);
}

/**
 * Generates a print-to-PDF ready commercial Client Report (.html) in INTENZA brand identity
 * (#171717 Graphite, #FFC400 Yellow, #F04424 Orange). All text fields are HTML-escaped.
 */
export function buildCommercialClientReportHtml(params: {
  softwareVersion?: string;
  projectName?: string;
  timelineName?: string;
  resolveVersion?: string;
  clipName?: string;
  refName: string;
  finalName: string;
  refImageDataUrl?: string | null;
  finalImageDataUrl?: string | null;
  report: ColorSimilarityReport;
  refIntelligence?: ReferenceIntelligenceProfile | null;
  closedLoopVerify?: ResolveClosedLoopReport | null;
  parameters?: Record<string, string | number | boolean | null | undefined>;
  notes?: string;
}): string {
  const {
    softwareVersion = '4.3.0',
    projectName = 'Proyecto de Color',
    timelineName = '—',
    resolveVersion = '—',
    clipName = params.finalName,
    refName,
    finalName,
    refImageDataUrl,
    finalImageDataUrl,
    report,
    refIntelligence,
    closedLoopVerify = null,
    parameters = {},
    notes = '',
  } = params;

  const sci = report.scientificMetrics;
  const generatedIso = new Date().toISOString();
  const generatedHuman = new Date().toLocaleString('es-ES');
  const deMean = sci ? sci.chromaticDifference.meanDeltaE2000 : report.meanDeltaE;
  const deMedian = sci ? sci.chromaticDifference.medianDeltaE2000 : report.meanDeltaE;
  const deP95 = sci ? sci.chromaticDifference.p95DeltaE2000 : report.meanDeltaE;
  const pctJnd = sci ? sci.chromaticDifference.pctBelowJnd2 : null;
  const tonalScore = sci ? sci.tonalSimilarity.score : Math.round((report.toneCurveScore + report.contrastScore) / 2);
  const visualScore = sci ? sci.visualSimilarity.score : report.overall;

  const paletteHtml = refIntelligence
    ? refIntelligence.palette
        .map(
          (sw) => `
          <div class="swatch-card">
            <div class="swatch-color" style="background:${escapeHtml(sw.hex)}"></div>
            <div class="swatch-meta">
              <strong>${escapeHtml(sw.hex.toUpperCase())}</strong>
              <span>${escapeHtml(sw.role)} · ${sw.coveragePct}%</span>
            </div>
          </div>`
        )
        .join('')
    : '';

  const regionalHtml = sci
    ? sci.regionalGrid3x3
        .map((cell) => {
          const cls =
            cell.meanDeltaE2000 <= 2.0 ? 'cell-ok' : cell.meanDeltaE2000 <= 5.0 ? 'cell-warn' : 'cell-high';
          return `<div class="grid-cell ${cls}">
            <div class="cell-lbl">${escapeHtml(cell.label)}</div>
            <div class="cell-val">ΔE ${cell.meanDeltaE2000.toFixed(2)}</div>
            <div class="cell-sub">ΔL* ${cell.deltaL >= 0 ? '+' : ''}${cell.deltaL.toFixed(1)}</div>
          </div>`;
        })
        .join('')
    : '';

  const paramRows = Object.entries(parameters)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
    .map(
      ([k, v]) =>
        `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(String(v))}</td></tr>`
    )
    .join('');

  const zoneRows = [report.zones.shadows, report.zones.midtones, report.zones.highlights]
    .map(
      (z) => `<tr>
        <td>${escapeHtml(z.label)}</td>
        <td><span class="dot" style="background:${escapeHtml(z.refHex)}"></span>${escapeHtml(z.refHex)}</td>
        <td><span class="dot" style="background:${escapeHtml(z.finalHex)}"></span>${escapeHtml(z.finalHex)}</td>
        <td class="mono">${z.deltaE.toFixed(2)}</td>
        <td class="mono">${z.lumaDiff >= 0 ? '+' : ''}${z.lumaDiff.toFixed(1)} L*</td>
        <td>${escapeHtml(z.tintNote)}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>INTENZA Color — Reporte de Color · ${escapeHtml(projectName)}</title>
<style>
  :root {
    --bg: #171717;
    --panel: #202020;
    --border: #2f2f2f;
    --text: #f3f3f3;
    --muted: #a3a3a3;
    --yellow: #FFC400;
    --orange: #F04424;
    --ok: #7DBB91;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px;
    background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
    line-height: 1.45;
  }
  .page { max-width: 1120px; margin: 0 auto; }
  .header {
    display: flex; justify-content: space-between; align-items: flex-end;
    border-bottom: 2px solid var(--yellow); padding-bottom: 16px; margin-bottom: 24px;
  }
  .brand { font-size: 22px; font-weight: 800; letter-spacing: 0.08em; }
  .brand span { color: var(--yellow); }
  .tagline { font-size: 11px; color: var(--muted); letter-spacing: 0.06em; text-transform: uppercase; margin-top: 4px; }
  .meta-right { text-align: right; font-size: 12px; color: var(--muted); }
  .meta-right strong { color: var(--text); }
  .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 20px; }
  .grid-3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-bottom: 20px; }
  .card {
    background: var(--panel); border: 1px solid var(--border);
    border-radius: 10px; padding: 16px;
  }
  .card h2 {
    margin: 0 0 10px; font-size: 12px; text-transform: uppercase;
    letter-spacing: 0.08em; color: var(--yellow);
  }
  .frame-box {
    background: #0d0d0d; border-radius: 8px; overflow: hidden;
    border: 1px solid var(--border); aspect-ratio: 16 / 9;
    display: flex; align-items: center; justify-content: center;
  }
  .frame-box img { width: 100%; height: 100%; object-fit: contain; display: block; }
  .frame-caption { font-size: 12px; color: var(--muted); margin-top: 8px; display: flex; justify-content: space-between; }
  .kpi-num { font-size: 30px; font-weight: 800; font-family: ui-monospace, Consolas, monospace; }
  .kpi-sub { font-size: 11.5px; color: var(--muted); margin-top: 4px; }
  .mono { font-family: ui-monospace, Consolas, monospace; }
  .reg-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .grid-cell { padding: 10px; border-radius: 6px; text-align: center; border: 1px solid var(--border); }
  .cell-ok { background: rgba(125, 187, 145, 0.14); }
  .cell-warn { background: rgba(255, 196, 0, 0.14); }
  .cell-high { background: rgba(240, 68, 36, 0.16); }
  .cell-lbl { font-size: 10px; color: var(--muted); }
  .cell-val { font-size: 14px; font-weight: 700; font-family: ui-monospace, Consolas, monospace; }
  .cell-sub { font-size: 10.5px; color: var(--muted); }
  .palette-row { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; }
  .swatch-card { border: 1px solid var(--border); border-radius: 6px; overflow: hidden; background: #141414; }
  .swatch-color { height: 34px; }
  .swatch-meta { padding: 6px; font-size: 10px; display: flex; flex-direction: column; gap: 2px; }
  .swatch-meta span { color: var(--muted); }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); }
  th { color: var(--muted); font-weight: 600; }
  .dot { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; vertical-align: middle; border: 1px solid rgba(255,255,255,0.2); }
  .disclaimer {
    margin-top: 20px; padding: 12px 14px; border-left: 3px solid var(--orange);
    background: rgba(240, 68, 36, 0.08); font-size: 11.5px; color: var(--muted);
  }
  .footer {
    margin-top: 24px; padding-top: 12px; border-top: 1px solid var(--border);
    display: flex; justify-content: space-between; font-size: 11px; color: var(--muted);
  }
  @media print {
    body { background: #171717 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; padding: 14px; }
    .no-print { display: none; }
  }
</style>
</head>
<body>
<div class="page">
  <header class="header">
    <div>
      <div class="brand">INTENZA <span>COLOR</span></div>
      <div class="tagline">INTENZA — Independent Creative Software · Client Color Report</div>
    </div>
    <div class="meta-right">
      <div><strong>Proyecto:</strong> ${escapeHtml(projectName)} · <strong>Timeline:</strong> ${escapeHtml(timelineName)}</div>
      <div><strong>Clip:</strong> ${escapeHtml(clipName)} · <strong>Versión Resolve:</strong> ${escapeHtml(resolveVersion)}</div>
      <div><strong>Fecha:</strong> ${escapeHtml(generatedHuman)} · <strong>INTENZA Color v${escapeHtml(softwareVersion)}</strong></div>
    </div>
  </header>

  <section class="grid-2">
    <div class="card">
      <h2>Referencia del Cliente</h2>
      <div class="frame-box">
        ${refImageDataUrl ? `<img src="${refImageDataUrl}" alt="Referencia" />` : `<span style="color:#777">Sin vista previa embebida</span>`}
      </div>
      <div class="frame-caption"><span>${escapeHtml(refName)}</span><span>${escapeHtml(report.refLook.splitToneLabel)}</span></div>
    </div>
    <div class="card">
      <h2>Resultado Evaluado</h2>
      <div class="frame-box">
        ${finalImageDataUrl ? `<img src="${finalImageDataUrl}" alt="Resultado Final" />` : `<span style="color:#777">Sin vista previa embebida</span>`}
      </div>
      <div class="frame-caption"><span>${escapeHtml(finalName)}</span><span>${escapeHtml(report.finalLook.splitToneLabel)}</span></div>
    </div>
  </section>

  <section class="grid-3">
    <div class="card">
      <h2>1. Diferencia Cromática (CIEDE2000)</h2>
      <div class="kpi-num" style="color:${deMean <= 2.5 ? 'var(--ok)' : deMean <= 6 ? 'var(--yellow)' : 'var(--orange)'}">ΔE ${deMean.toFixed(2)}</div>
      <div class="kpi-sub">
        Mediana: <strong>${deMedian.toFixed(2)}</strong> · P95: <strong>${deP95.toFixed(2)}</strong>
        ${pctJnd !== null ? ` · <strong>${pctJnd}%</strong> &lt; 2.0 JND` : ''}
      </div>
      <div class="kpi-sub">Estándar ISO/CIE 11664-6 (sRGB / Rec.709 D65)</div>
    </div>
    <div class="card">
      <h2>2. Similitud Tonal (CIE L*)</h2>
      <div class="kpi-num" style="color:var(--yellow)">${tonalScore}%</div>
      <div class="kpi-sub">
        ΔL* Medio: <strong>${report.exposureDeltaL >= 0 ? '+' : ''}${report.exposureDeltaL}</strong> ·
        ΔNegro: <strong>${report.blackPointDelta >= 0 ? '+' : ''}${report.blackPointDelta}</strong> ·
        ΔBlanco: <strong>${report.whitePointDelta >= 0 ? '+' : ''}${report.whitePointDelta}</strong>
      </div>
      <div class="kpi-sub">Rango dinámico P5–P95: ${report.contrastDelta >= 0 ? '+' : ''}${report.contrastDelta} L*</div>
    </div>
    <div class="card">
      <h2>3. Similitud Visual (ADN Look)</h2>
      <div class="kpi-num" style="color:var(--ok)">${visualScore}%</div>
      <div class="kpi-sub">
        Veredicto: <strong>${escapeHtml(report.verdict)}</strong> · ADN: <strong>${report.gradingDnaScore}%</strong>
      </div>
      <div class="kpi-sub">
        Modo: ${report.comparisonContext === 'same-shot' ? 'Mismo plano (alineado)' : 'Planos distintos (distribución tonal/cromática)'}
      </div>
    </div>
  </section>

  ${
    sci?.skinMetrics?.detected && sci.skinMetrics.meanDeltaE2000 !== null
      ? `<section class="card" style="margin-bottom:20px;border-color:${sci.skinMetrics.castWarning ? 'rgba(240,68,36,0.45)' : 'rgba(125,187,145,0.35)'}">
      <h2>Control de Tonos de Piel (Skin-Tone Line · CIEDE2000)</h2>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <strong style="font-size:18px;color:${sci.skinMetrics.meanDeltaE2000 <= 2.5 ? 'var(--ok)' : sci.skinMetrics.meanDeltaE2000 <= 4.5 ? 'var(--yellow)' : 'var(--orange)'}">Skin ΔE ${sci.skinMetrics.meanDeltaE2000.toFixed(2)}</strong>
          <span class="kpi-sub" style="margin-left:10px">Cobertura: ${sci.skinMetrics.coveragePct}% · Δa* (Verde/Magenta): <strong>${sci.skinMetrics.deltaA >= 0 ? '+' : ''}${sci.skinMetrics.deltaA}</strong> · Δb* (Frío/Cálido): <strong>${sci.skinMetrics.deltaB >= 0 ? '+' : ''}${sci.skinMetrics.deltaB}</strong></span>
        </div>
        <div class="kpi-sub">${escapeHtml(sci.skinMetrics.castWarning || 'Tonos de piel dentro de tolerancia natural.')}</div>
      </div>
    </section>`
      : ''
  }

  ${
    refIntelligence
      ? `<section class="card" style="margin-bottom:20px">
      <h2>Reference Intelligence · Paleta Determinista (${refIntelligence.temperature.estimatedKelvin}K · ${escapeHtml(refIntelligence.tonal.keyLabel)})</h2>
      <div class="palette-row">${paletteHtml}</div>
    </section>`
      : ''
  }

  <section class="grid-2">
    <div class="card">
      <h2>Zonas 3-Way (Lift / Gamma / Gain)</h2>
      <table>
        <thead><tr><th>Zona</th><th>Ref</th><th>Final</th><th>ΔE00</th><th>ΔL*</th><th>Tinte</th></tr></thead>
        <tbody>${zoneRows}</tbody>
      </table>
    </div>
    ${
      regionalHtml
        ? `<div class="card">
        <h2>Distribución Espacial 3×3 (ΔE₂₀₀₀)</h2>
        <div class="reg-grid">${regionalHtml}</div>
      </div>`
        : ''
    }
  </section>

  ${
    closedLoopVerify
      ? `<section class="card" style="margin-bottom:20px;border-color:${closedLoopVerify.improved ? 'rgba(125,187,145,0.45)' : 'rgba(240,68,36,0.45)'}">
      <h2>4. Verificación Closed-Loop en DaVinci Resolve (ΔE₂₀₀₀ real)</h2>
      <table>
        <thead>
          <tr><th>Métrica</th><th>Antes (Entrada)</th><th>Después en Resolve (Salida Real)</th><th>Variación</th></tr>
        </thead>
        <tbody>
          <tr>
            <td>ΔE₂₀₀₀ Medio (ISO 11664-6)</td>
            <td class="mono">${closedLoopVerify.beforeDeltaE2000.toFixed(2)}</td>
            <td class="mono"><strong>${closedLoopVerify.afterDeltaE2000.toFixed(2)}</strong></td>
            <td class="mono" style="color:${closedLoopVerify.deltaEImprovement >= 0 ? 'var(--ok)' : 'var(--orange)'}">${closedLoopVerify.deltaEImprovement >= 0 ? '−' : '+'}${Math.abs(closedLoopVerify.deltaEImprovement).toFixed(2)} ΔE</td>
          </tr>
          <tr>
            <td>ΔE₂₀₀₀ Mediana / P95</td>
            <td class="mono">${closedLoopVerify.beforeMedianDeltaE2000.toFixed(2)} / ${closedLoopVerify.beforeP95DeltaE2000.toFixed(2)}</td>
            <td class="mono">${closedLoopVerify.afterMedianDeltaE2000.toFixed(2)} / ${closedLoopVerify.afterP95DeltaE2000.toFixed(2)}</td>
            <td class="mono">${closedLoopVerify.pctBelowJnd2After !== null ? `${closedLoopVerify.pctBelowJnd2After}% &lt; 2.0 JND` : '—'}</td>
          </tr>
          <tr>
            <td>Similitud Tonal (CIE L*)</td>
            <td class="mono">${closedLoopVerify.beforeTonalScore}%</td>
            <td class="mono"><strong>${closedLoopVerify.afterTonalScore}%</strong></td>
            <td class="mono">${closedLoopVerify.afterTonalScore - closedLoopVerify.beforeTonalScore >= 0 ? '+' : ''}${closedLoopVerify.afterTonalScore - closedLoopVerify.beforeTonalScore}%</td>
          </tr>
          <tr>
            <td>Similitud Visual (ADN Look)</td>
            <td class="mono">${closedLoopVerify.beforeVisualScore}%</td>
            <td class="mono"><strong>${closedLoopVerify.afterVisualScore}%</strong></td>
            <td class="mono">${closedLoopVerify.afterVisualScore - closedLoopVerify.beforeVisualScore >= 0 ? '+' : ''}${closedLoopVerify.afterVisualScore - closedLoopVerify.beforeVisualScore}%</td>
          </tr>
        </tbody>
      </table>
      <p style="font-size:11.5px;color:var(--muted);margin:10px 0 0">
        <strong>Veredicto Resolve:</strong> ${escapeHtml(closedLoopVerify.verdict)}
        · Versión: <span class="mono">${escapeHtml(closedLoopVerify.resolveVersion || '—')}</span>
        ${closedLoopVerify.timecode ? ` · TC: <span class="mono">${escapeHtml(closedLoopVerify.timecode)}</span>` : ''}
      </p>
    </section>`
      : ''
  }

  ${
    paramRows || notes
      ? `<section class="card" style="margin-bottom:20px">
      <h2>Parámetros de Corrección y Notas</h2>
      ${paramRows ? `<table><tbody>${paramRows}</tbody></table>` : ''}
      ${notes ? `<p style="font-size:12px;color:var(--muted);margin-top:10px">${escapeHtml(notes)}</p>` : ''}
    </section>`
      : ''
  }

  <div class="disclaimer">
    <strong>Transparencia de medición:</strong> ${escapeHtml(
      sci?.visualSimilarity.note ||
        'Las métricas ΔE2000 reflejan diferencias objetivas en espacio CIE L*a*b* D65 sin escalado comercial. La similitud entre planos distintos depende de la composición y exposición nativa del material.'
    )}
  </div>

  <footer class="footer">
    <span>INTENZA Color v${escapeHtml(softwareVersion)} · INTENZA — Independent Creative Software</span>
    <span class="mono">${escapeHtml(generatedIso)}</span>
  </footer>
</div>
</body>
</html>`;
}

export interface TimelineClientReportRow {
  clipName: string;
  refName: string;
  clipThumbUrl?: string | null;
  refThumbUrl?: string | null;
  overallScore: number;
  tonalScore: number;
  meanDeltaE2000: number;
  verdict: string;
  excluded: boolean;
  createdVersion?: string | null;
  previousVersion?: string | null;
  nodeCount?: number | null;
  /** Closed-Loop: ΔE₂₀₀₀ measured on the frame Resolve rendered after the grade (null/undefined = not measured) */
  afterDeltaE2000?: number | null;
}

/**
 * Generates a print-to-PDF ready executive Timeline Client Report (.html) covering
 * every clip in a DaVinci Resolve timeline with per-clip CIEDE2000, tonal/visual scores,
 * exclusions, and newly created non-destructive Resolve versions.
 */
export function buildTimelineClientReportHtml(params: {
  softwareVersion?: string;
  projectName?: string;
  timelineName?: string;
  avgMatchPct: number;
  readyCount: number;
  refineCount: number;
  priorityCount: number;
  excludedCount: number;
  consistencyScore?: number | null;
  rows: TimelineClientReportRow[];
}): string {
  const {
    softwareVersion = '4.2.0',
    projectName = 'Proyecto INTENZA Color',
    timelineName = 'Timeline Activa',
    avgMatchPct,
    readyCount,
    refineCount,
    priorityCount,
    excludedCount,
    consistencyScore = null,
    rows,
  } = params;

  const generatedIso = new Date().toISOString();
  const generatedHuman = new Date().toLocaleString('es-ES');
  const activeRows = rows.filter((r) => !r.excluded);
  const avgDe =
    activeRows.length > 0
      ? +(activeRows.reduce((acc, r) => acc + r.meanDeltaE2000, 0) / activeRows.length).toFixed(2)
      : 0;

  const hasAfter = rows.some((r) => r.afterDeltaE2000 != null);
  const deCell = (r: TimelineClientReportRow) => {
    if (!hasAfter) return r.meanDeltaE2000.toFixed(2);
    if (r.afterDeltaE2000 == null) return `${r.meanDeltaE2000.toFixed(2)} → <span class="sub">sin medir</span>`;
    const better = r.afterDeltaE2000 <= r.meanDeltaE2000;
    return `${r.meanDeltaE2000.toFixed(2)} → <strong style="color:${better ? 'var(--ok)' : 'var(--orange)'}">${r.afterDeltaE2000.toFixed(2)}</strong>`;
  };

  const bodyRows = rows
    .map((r, i) => {
      const scoreCls = r.overallScore >= 80 ? 'ok' : r.overallScore >= 65 ? 'warn' : 'high';
      const statusBadge = r.excluded
        ? `<span class="pill pill-muted">Excluido</span>`
        : r.createdVersion
          ? `<span class="pill pill-ok">${escapeHtml(r.createdVersion)}</span>`
          : `<span class="pill pill-warn">Evaluado</span>`;
      return `<tr class="${r.excluded ? 'row-excluded' : ''}">
        <td class="mono">${String(i + 1).padStart(2, '0')}</td>
        <td>
          <div class="thumbs">
            ${r.clipThumbUrl ? `<img src="${r.clipThumbUrl}" alt="Clip" />` : ''}
            ${r.refThumbUrl ? `<img src="${r.refThumbUrl}" alt="Ref" />` : ''}
          </div>
        </td>
        <td>
          <strong>${escapeHtml(r.clipName)}</strong>
          <div class="sub">Ref: ${escapeHtml(r.refName)}${r.nodeCount != null ? ` · ${r.nodeCount} nodos` : ''}</div>
        </td>
        <td class="mono">${deCell(r)}</td>
        <td class="mono">${r.tonalScore}%</td>
        <td class="mono ${scoreCls}"><strong>${r.overallScore}%</strong></td>
        <td>${escapeHtml(r.verdict)}</td>
        <td>${statusBadge}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>INTENZA Color — Reporte de Timeline · ${escapeHtml(projectName)}</title>
<style>
  :root { --bg:#171717; --panel:#202020; --border:#2f2f2f; --text:#f3f3f3; --muted:#a3a3a3; --yellow:#FFC400; --orange:#F04424; --ok:#7DBB91; }
  * { box-sizing: border-box; }
  body { margin:0; padding:28px; background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif; line-height:1.4; }
  .page { max-width:1180px; margin:0 auto; }
  .header { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:2px solid var(--yellow); padding-bottom:14px; margin-bottom:20px; }
  .brand { font-size:21px; font-weight:800; letter-spacing:0.08em; }
  .brand span { color:var(--yellow); }
  .tagline { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:0.06em; margin-top:3px; }
  .meta { text-align:right; font-size:12px; color:var(--muted); }
  .meta strong { color:var(--text); }
  .kpis { display:grid; grid-template-columns:repeat(5, 1fr); gap:12px; margin-bottom:20px; }
  .kpi { background:var(--panel); border:1px solid var(--border); border-radius:9px; padding:12px 14px; }
  .kpi-l { font-size:10px; color:var(--muted); text-transform:uppercase; letter-spacing:0.06em; }
  .kpi-v { font-size:24px; font-weight:800; font-family:ui-monospace,Consolas,monospace; margin-top:4px; }
  .card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:16px; }
  table { width:100%; border-collapse:collapse; font-size:12px; }
  th, td { text-align:left; padding:8px; border-bottom:1px solid var(--border); vertical-align:middle; }
  th { color:var(--yellow); font-size:10.5px; text-transform:uppercase; letter-spacing:0.05em; }
  .mono { font-family:ui-monospace,Consolas,monospace; }
  .sub { font-size:10.5px; color:var(--muted); margin-top:2px; }
  .ok { color:var(--ok); }
  .warn { color:var(--yellow); }
  .high { color:var(--orange); }
  .row-excluded { opacity:0.5; }
  .thumbs { display:flex; gap:4px; }
  .thumbs img { width:56px; height:32px; object-fit:cover; border-radius:4px; border:1px solid var(--border); background:#0d0d0d; }
  .pill { display:inline-block; padding:2px 7px; border-radius:999px; font-size:10px; font-weight:600; }
  .pill-ok { background:rgba(125,187,145,0.18); color:var(--ok); border:1px solid rgba(125,187,145,0.35); }
  .pill-warn { background:rgba(255,196,0,0.14); color:var(--yellow); border:1px solid rgba(255,196,0,0.3); }
  .pill-muted { background:rgba(255,255,255,0.06); color:var(--muted); border:1px solid var(--border); }
  .footer { margin-top:20px; padding-top:10px; border-top:1px solid var(--border); display:flex; justify-content:space-between; font-size:11px; color:var(--muted); }
  @media print { body { background:#171717 !important; -webkit-print-color-adjust:exact; print-color-adjust:exact; padding:12px; } }
</style>
</head>
<body>
<div class="page">
  <header class="header">
    <div>
      <div class="brand">INTENZA <span>COLOR</span></div>
      <div class="tagline">INTENZA — Independent Creative Software · Timeline Executive Report</div>
    </div>
    <div class="meta">
      <div><strong>Proyecto:</strong> ${escapeHtml(projectName)} · <strong>Timeline:</strong> ${escapeHtml(timelineName)}</div>
      <div><strong>Fecha:</strong> ${escapeHtml(generatedHuman)} · <strong>v${escapeHtml(softwareVersion)}</strong></div>
    </div>
  </header>

  <section class="kpis">
    <div class="kpi"><div class="kpi-l">Clips Totales</div><div class="kpi-v">${rows.length}</div></div>
    <div class="kpi"><div class="kpi-l">ΔE₂₀₀₀ Medio</div><div class="kpi-v" style="color:${avgDe <= 2.5 ? 'var(--ok)' : avgDe <= 6 ? 'var(--yellow)' : 'var(--orange)'}">${avgDe.toFixed(2)}</div></div>
    <div class="kpi"><div class="kpi-l">Match Promedio</div><div class="kpi-v" style="color:var(--yellow)">${avgMatchPct}%</div></div>
    <div class="kpi"><div class="kpi-l">Listos / Afinar / Prio</div><div class="kpi-v" style="font-size:18px"><span class="ok">${readyCount}</span> / <span class="warn">${refineCount}</span> / <span class="high">${priorityCount}</span></div></div>
    <div class="kpi"><div class="kpi-l">Excluidos / Consist.</div><div class="kpi-v" style="font-size:18px">${excludedCount}${consistencyScore !== null ? ` · ${consistencyScore}%` : ''}</div></div>
  </section>

  <section class="card">
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Clip / Ref</th>
          <th>Plano</th>
          <th>${hasAfter ? 'ΔE₂₀₀₀ Antes → Después' : 'ΔE₂₀₀₀'}</th>
          <th>Tonal</th>
          <th>Visual</th>
          <th>Veredicto</th>
          <th>Versión Resolve</th>
        </tr>
      </thead>
      <tbody>${bodyRows}</tbody>
    </table>
  </section>

  <footer class="footer">
    <span>INTENZA Color v${escapeHtml(softwareVersion)} · Flujo no destructivo (las versiones originales de Resolve nunca se sobrescriben)</span>
    <span class="mono">${escapeHtml(generatedIso)}</span>
  </footer>
</div>
</body>
</html>`;
}
