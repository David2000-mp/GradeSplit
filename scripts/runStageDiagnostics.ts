import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  compileSemanticMatchLutFromRgba,
  DEFAULT_LUT_SETTINGS,
  parseCubeLutText,
  RgbaBuffer,
} from '../src/engine/lutGenerator';
import { inspectLut3D, validateLutForSlot } from '../src/engine/lutInspector';
import {
  runStageByStageDiagnostics,
  StageDiagnosticOutput,
} from '../src/engine/pipelineDiagnostics';
import { DEFAULT_PHOTOCHEMICAL_LAB, PhotochemicalLabState } from '../src/engine/photochemicalEngine';
import { applyInputCstRgb } from '../src/engine/colorSpaceEngine';

function decodeMediaFrameRgba(mediaPath: string, w: number, h: number, seekSec?: number): RgbaBuffer {
  const args: string[] = ['-v', 'error'];
  if (seekSec !== undefined) args.push('-ss', String(seekSec));
  args.push('-i', mediaPath, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=lanczos`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
  const buf = execFileSync('ffmpeg', args, { maxBuffer: w * h * 4 + 2 * 1024 * 1024 });
  return { data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength), width: w, height: h };
}

function encodeRgbaToPng(rgba: RgbaBuffer, outPath: string): void {
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${rgba.width}x${rgba.height}`, '-i', 'pipe:0', outPath],
    { input: Buffer.from(rgba.data.buffer, rgba.data.byteOffset, rgba.data.byteLength) }
  );
}

function exportContactSheet10(stages: StageDiagnosticOutput[], outPath: string, scratchDir: string, prefix: string): void {
  const paths: string[] = [];
  for (const s of stages) {
    const p = path.join(scratchDir, `${prefix}_${s.stage}.png`);
    encodeRgbaToPng(s.displayRgba, p);
    paths.push(p);
  }
  const fontOpt = `fontfile='C\\:/Windows/Fonts/arial.ttf'`;
  const inputs: string[] = ['-v', 'error', '-y'];
  for (const p of paths) inputs.push('-i', p);

  const filters: string[] = [];
  stages.forEach((s, i) => {
    const fluo = s.metrics.fluorescentGreenYellowPct;
    const col = fluo > 15 ? '#ff5555' : fluo > 4 ? '#ffd166' : '#7ef2a6';
    const safeTxt = `${s.label}  G/B:${s.metrics.gbRatio.toFixed(2)}  Fluo:${fluo.toFixed(1)}%`.replace(/:/g, '\\:');
    filters.push(
      `[${i}:v]drawbox=x=0:y=0:w=iw:h=26:color=black@0.75:t=fill,drawtext=${fontOpt}:text='${safeTxt}':x=8:y=6:fontsize=13:fontcolor=${col}[v${i}]`
    );
  });
  filters.push(`[v0][v1][v2][v3][v4]hstack=inputs=5[row1]`);
  filters.push(`[v5][v6][v7][v8][v9]hstack=inputs=5[row2]`);
  filters.push(`[row1][row2]vstack=inputs=2[out]`);

  execFileSync('ffmpeg', [...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', outPath]);
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

function printStageTable(title: string, stages: StageDiagnosticOutput[]): void {
  console.log(`\n=== ${title} ===`);
  console.log(
    [
      pad('STAGE', 20),
      pad('MEAN RGB', 18),
      pad('G/B', 6),
      pad('okA', 7),
      pad('okB', 7),
      pad('C_p95', 7),
      pad('FLUO%', 7),
      pad('BlkClp', 7),
      pad('WhtClp', 7),
      pad('ChrClp', 7),
    ].join(' | ')
  );
  console.log('-'.repeat(114));
  for (const s of stages) {
    const m = s.metrics;
    console.log(
      [
        pad(m.label, 20),
        pad(m.meanRgb.map((v) => v.toFixed(2)).join('/'), 18),
        pad(m.gbRatio.toFixed(2), 6),
        pad(m.meanOkA.toFixed(3), 7),
        pad(m.meanOkB.toFixed(3), 7),
        pad(m.p95Chroma.toFixed(3), 7),
        pad(`${m.fluorescentGreenYellowPct.toFixed(1)}%`, 7),
        pad(`${m.blackClipPct.toFixed(1)}%`, 7),
        pad(`${m.whiteClipPct.toFixed(1)}%`, 7),
        pad(`${m.chromaClipPct.toFixed(1)}%`, 7),
      ].join(' | ')
    );
  }
}

function main(): void {
  const rootDir = path.resolve(__dirname, '..');
  const artifactDir = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\158fcfd9-1f57-4b3a-86ff-f06ecddbb47c';
  const scratchDir = path.join(artifactDir, 'scratch', 'stage_diag');
  fs.mkdirSync(scratchDir, { recursive: true });

  // 1. Inspect the exact Film 16mm - 22.cube LUT from the screenshot!
  const lut16mmPath = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT\\Bonus Luts\\Film 16mm - 22.cube';
  let lookLut = null;
  if (fs.existsSync(lut16mmPath)) {
    const parsed = parseCubeLutText(fs.readFileSync(lut16mmPath, 'utf-8'), 'Film 16mm - 22');
    lookLut = parsed.lut;
    const compat = validateLutForSlot(lookLut, 'rec709_look', {
      name: 'Film 16mm - 22',
      relPath: 'Bonus Luts/Film 16mm - 22.cube',
      pack: 'Bonus Luts',
    });
    console.log('=== LUT AUDIT: Film 16mm - 22.cube ===');
    console.log(JSON.stringify(compat.report, null, 2));
    console.log('COMPATIBLE (rec709_look):', compat.compatible, '—', compat.reason);
  } else {
    console.log('Film 16mm - 22.cube not accessible at', lut16mmPath);
  }

  // Also audit any AUTOMATCH LUT if present!
  const automatchDir = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT\\AUTOMATCH';
  if (fs.existsSync(automatchDir)) {
    const subdirs = fs.readdirSync(automatchDir);
    for (const sd of subdirs.slice(0, 1)) {
      const candidate = path.join(automatchDir, sd, '10_LOOK_ADJUSTMENTS.cube');
      if (fs.existsSync(candidate)) {
        const p2 = parseCubeLutText(fs.readFileSync(candidate, 'utf-8'), '10_LOOK_ADJUSTMENTS');
        const c2 = validateLutForSlot(p2.lut, 'rec709_look', {
          name: '10_LOOK_ADJUSTMENTS',
          relPath: `AUTOMATCH/${sd}/10_LOOK_ADJUSTMENTS.cube`,
          pack: 'AUTOMATCH',
        });
        console.log('\n=== LUT AUDIT: Self-Exported AUTOMATCH/10_LOOK_ADJUSTMENTS.cube ===');
        console.log('COMPATIBLE (rec709_look):', c2.compatible, '—', c2.reason);
      }
    }
  }

  // 2. Decode real D-Log M forest clip (fallback to synthetic D-Log M encode of 07_tronco_frente_4.jpg if F:\ blocked)
  const W = 384;
  const H = 216;
  const djiVideo = 'F:\\IG\\CAMPAMENTO\\SSS\\21 Nov 2026\\Video_1074804864_DJI_20261122104951_0226_D_MP4_291476578_42000_20261122104950_video_original.MP4';
  const refPath = path.join(rootDir, 'session_stills', 'referencias', 'REF_01_otono_parque.jpg');
  const fallbackClip = path.join(rootDir, 'session_stills', 'tomas', '07_tronco_frente_4.jpg');

  let srcDlogRgba: RgbaBuffer;
  let sourceLabel = '';
  if (fs.existsSync(djiVideo)) {
    srcDlogRgba = decodeMediaFrameRgba(djiVideo, W, H, 1.0);
    sourceLabel = 'REAL DJI D-Log M Video (1.0s)';
  } else {
    // Convert 07_tronco_frente_4.jpg into realistic D-Log M flat signal so we test exact D-Log M -> DWG chain
    const rec = decodeMediaFrameRgba(fallbackClip, W, H);
    const flat = new Uint8ClampedArray(rec.data.length);
    for (let i = 0; i < rec.data.length; i += 4) {
      flat[i] = Math.round(Math.pow(rec.data[i] / 255, 0.72) * 205 + 22);
      flat[i + 1] = Math.round(Math.pow(rec.data[i + 1] / 255, 0.72) * 205 + 22);
      flat[i + 2] = Math.round(Math.pow(rec.data[i + 2] / 255, 0.72) * 205 + 22);
      flat[i + 3] = 255;
    }
    srcDlogRgba = { data: flat, width: W, height: H };
    sourceLabel = 'D-Log M Encoded 07_tronco_frente_4.jpg';
  }
  console.log('\nDiagnostic Source:', sourceLabel);

  // Build CST-normalized Rec.709 clip for compiling semantic match LUTs
  const cstRec709Data = new Uint8ClampedArray(srcDlogRgba.data.length);
  for (let i = 0; i < srcDlogRgba.data.length; i += 4) {
    const [r, g, b] = applyInputCstRgb(
      srcDlogRgba.data[i] / 255,
      srcDlogRgba.data[i + 1] / 255,
      srcDlogRgba.data[i + 2] / 255,
      'dlog_m'
    );
    cstRec709Data[i] = Math.round(r * 255);
    cstRec709Data[i + 1] = Math.round(g * 255);
    cstRec709Data[i + 2] = Math.round(b * 255);
    cstRec709Data[i + 3] = 255;
  }
  const cstRec709Buf: RgbaBuffer = { data: cstRec709Data, width: W, height: H };
  const refBuf = decodeMediaFrameRgba(refPath, W, H);

  const curveLut = compileSemanticMatchLutFromRgba(
    cstRec709Buf,
    refBuf,
    { ...DEFAULT_LUT_SETTINGS, strength: 0.58, lumaWeight: 0.82, colorMatrixWeight: 0, splitToneWeight: 0, hueTrimWeight: 0 },
    17
  );
  const splitLut = compileSemanticMatchLutFromRgba(
    cstRec709Buf,
    refBuf,
    { ...DEFAULT_LUT_SETTINGS, strength: 0.58, lumaWeight: 0, colorMatrixWeight: 0, splitToneWeight: 0.85, hueTrimWeight: 0 },
    17
  );
  const huesLut = compileSemanticMatchLutFromRgba(
    cstRec709Buf,
    refBuf,
    { ...DEFAULT_LUT_SETTINGS, strength: 0.58, lumaWeight: 0, colorMatrixWeight: 0.72, splitToneWeight: 0, hueTrimWeight: 0.85 },
    17
  );

  // Exact Photochemical state active in Hybrid/Film mode from user screenshot
  const labState: PhotochemicalLabState = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    negative: { enabled: true, profileId: 'autumn-gold-200', pushPullEv: 0, density: 0.36 },
    developer: { enabled: true, contrast: 0.04, gamma: 0, colorSeparation: 0.16, colorBoost: 0.04 },
    compression: { enabled: true, rollOff: 0.65, shoulder: 0.68, whitePoint: 0.96, shadowProtect: 0.5 },
    print: { enabled: true, profileId: 'cine-print-d65', exposure: 0, contrast: 0, density: 0.28, saturation: 0 },
    cmyHead: { enabled: false, cyan: 0, magenta: 0, yellow: 0, densityComp: true },
  };

  // RUN 1: LEGACY BUGGY DWG PIVOT (exact reproduction of screenshot bug!)
  const buggyStages = runStageByStageDiagnostics({
    sourceRgba: srcDlogRgba,
    inputSpace: 'dlog_m',
    workingSpace: 'dwg',
    photochemicalLab: labState,
    curveLut,
    splitLut,
    huesLut,
    lookLut,
    lookLutIntensity: 0.85,
    pipelineMode: 'legacy_buggy_dwg_pivot',
  });
  printStageTable('ANTES DEL FIX — PIPELINE ACTUAL (DWG con pivot DI^0.72 + Film 16mm - 22 al 85%)', buggyStages);
  const beforePng = path.join(artifactDir, 'stage_diag_BEFORE_buggy_dwg.png');
  exportContactSheet10(buggyStages, beforePng, scratchDir, 'before');

  // RUN 2: CLEAN COLOR-MANAGED PIPELINE (D-Log M -> DWG -> CDL -> DWG->Rec.709 DRT -> Photochemical -> Look)
  const cleanStages = runStageByStageDiagnostics({
    sourceRgba: srcDlogRgba,
    inputSpace: 'dlog_m',
    workingSpace: 'dwg',
    photochemicalLab: labState,
    curveLut,
    splitLut,
    huesLut,
    lookLut,
    lookLutIntensity: 0.55,
    pipelineMode: 'clean_color_managed',
  });
  printStageTable('DESPUÉS DEL FIX — PIPELINE COLOR-MANAGED (D-Log M -> DWG CDL -> Rec.709 DRT -> Film/Look)', cleanStages);
  const afterPng = path.join(artifactDir, 'stage_diag_AFTER_clean_managed.png');
  exportContactSheet10(cleanStages, afterPng, scratchDir, 'after');

  // RUN 3: CLEAN COLOR-MANAGED WITHOUT TOXIC LOOK LUT (Pure Semantic OKLCh + Photochemical)
  const cleanNoLutStages = runStageByStageDiagnostics({
    sourceRgba: srcDlogRgba,
    inputSpace: 'dlog_m',
    workingSpace: 'dwg',
    photochemicalLab: labState,
    curveLut,
    splitLut,
    huesLut,
    lookLut: null,
    lookLutIntensity: 0,
    pipelineMode: 'clean_color_managed',
  });
  printStageTable('DESPUÉS DEL FIX — SIN LOOK LUT DE DOMINANTE EXTREMA (Solo Semántico OKLCh + Film)', cleanNoLutStages);
  const afterNoLutPng = path.join(artifactDir, 'stage_diag_AFTER_clean_no_toxic_lut.png');
  exportContactSheet10(cleanNoLutStages, afterNoLutPng, scratchDir, 'clean_nolut');

  console.log('\nExported Diagnostic Strips:');
  console.log(' - BEFORE:', beforePng);
  console.log(' - AFTER (with Film 16mm - 22):', afterPng);
  console.log(' - AFTER (clean Semantic OKLCh):', afterNoLutPng);
}

main();
