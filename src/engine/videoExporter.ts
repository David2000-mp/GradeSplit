import { ComparisonConfig, LoadedStill, LoadedWatermark } from '../types';
import { renderComparisonToCanvas } from './renderComparison';

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Records a smooth 4-second animated Wipe comparison video (WebM, 30 fps)
 * sweeping Reference -> Final -> Center using native MediaRecorder (zero FFmpeg needed).
 */
export async function exportAnimatedWipeWebm(params: {
  refStill: LoadedStill | null;
  finalStill: LoadedStill | null;
  watermark: LoadedWatermark | null;
  config: ComparisonConfig;
  similarityPct?: number | null;
  durationSec?: number;
  brandIntroUrl?: string | null;
  onProgress?: (pct: number) => void;
}): Promise<Uint8Array> {
  const {
    refStill,
    finalStill,
    watermark,
    config,
    similarityPct,
    durationSec = 4,
    brandIntroUrl = null,
    onProgress,
  } = params;

  const isWipe =
    config.mode === 'wipe-vertical' ||
    config.mode === 'wipe-horizontal' ||
    config.mode === 'wipe-diagonal';
  const effectiveMode = isWipe ? config.mode : 'wipe-vertical';

  const canvas = document.createElement('canvas');
  // Initial render at max 1920px long edge for crisp, fast 30fps video encoding
  renderComparisonToCanvas(canvas, {
    refStill,
    finalStill,
    watermark,
    config: { ...config, mode: effectiveMode, splitPosition: 0.04 },
    isExport: false,
    maxPreviewLongEdge: 1920,
    similarityPct,
  });

  const mimeCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';

  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 8_000_000,
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise<Uint8Array>((resolve, reject) => {
    recorder.onerror = () => reject(new Error('Error durante la grabación del video Wipe.'));
    recorder.onstop = async () => {
      try {
        const blob = new Blob(chunks, { type: mimeType });
        const ab = await blob.arrayBuffer();
        canvas.width = 0;
        canvas.height = 0;
        resolve(new Uint8Array(ab));
      } catch (err) {
        reject(err);
      }
    };
  });

  recorder.start();

  const fps = 30;
  const frameDelayMs = Math.round(1000 / fps);

  // Optional INTENZA branded intro/stinger drawn directly onto the recording canvas
  if (brandIntroUrl) {
    try {
      const vid = document.createElement('video');
      vid.src = brandIntroUrl;
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => resolve(), 2500);
        vid.onloadeddata = () => {
          window.clearTimeout(timer);
          resolve();
        };
        vid.onerror = () => {
          window.clearTimeout(timer);
          reject(new Error('intro load failed'));
        };
      });
      const ctx = canvas.getContext('2d');
      if (ctx && vid.videoWidth > 0 && vid.videoHeight > 0) {
        const introDur = Math.min(2.6, Math.max(0.8, Number.isFinite(vid.duration) ? vid.duration : 1.6));
        const introFrames = Math.round(introDur * fps);
        vid.currentTime = 0;
        await vid.play().catch(() => {});
        const vw = vid.videoWidth;
        const vh = vid.videoHeight;
        const cw = canvas.width;
        const ch = canvas.height;
        const scale = Math.min(cw / vw, ch / vh);
        const dw = vw * scale;
        const dh = vh * scale;
        const dx = (cw - dw) * 0.5;
        const dy = (ch - dh) * 0.5;
        for (let f = 0; f < introFrames; f++) {
          ctx.fillStyle = '#171717';
          ctx.fillRect(0, 0, cw, ch);
          ctx.drawImage(vid, dx, dy, dw, dh);
          if (onProgress) onProgress(Math.round((f / Math.max(1, introFrames)) * 22));
          if (vid.ended) break;
          await new Promise((r) => setTimeout(r, frameDelayMs));
        }
        vid.pause();
      }
      vid.removeAttribute('src');
      vid.load();
    } catch {
      // Fallback cleanly to direct wipe recording
    }
  }

  const totalFrames = Math.round(durationSec * fps);
  const basePct = brandIntroUrl ? 22 : 0;
  const spanPct = 100 - basePct;

  for (let frame = 0; frame <= totalFrames; frame++) {
    const u = frame / totalFrames;
    // Sweep 0.04 -> 0.96 (first 55% of clip), pause briefly, then settle to 0.50 (last 35%)
    let split = 0.5;
    if (u < 0.08) {
      split = 0.04;
    } else if (u < 0.58) {
      const t = (u - 0.08) / 0.5;
      split = 0.04 + easeInOutCubic(t) * 0.92;
    } else if (u < 0.66) {
      split = 0.96;
    } else if (u < 0.94) {
      const t = (u - 0.66) / 0.28;
      split = 0.96 - easeInOutCubic(t) * 0.46;
    } else {
      split = 0.5;
    }

    renderComparisonToCanvas(canvas, {
      refStill,
      finalStill,
      watermark,
      config: { ...config, mode: effectiveMode, splitPosition: split },
      isExport: false,
      maxPreviewLongEdge: 1920,
      similarityPct,
    });

    if (onProgress) onProgress(Math.round(basePct + u * spanPct));
    await new Promise((r) => setTimeout(r, frameDelayMs));
  }

  recorder.stop();
  stream.getTracks().forEach((t) => t.stop());
  return stopPromise;
}
