import { ComparisonConfig, LoadedStill } from '../types';
import { ColorSimilarityReport } from './colorSimilarity';

export type MatchReportExportFormat = 'png+txt' | 'png' | 'txt' | 'json';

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
    '  GRADESPLIT — REPORTE DE COINCIDENCIA DE COLOR GRADING (CIE L*a*b*)',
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
      app: 'GradeSplit',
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
      : `GradeSplit CIE L*a*b*  ·  ${new Date().toLocaleDateString('es-ES')}`,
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
