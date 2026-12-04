import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyLut3DToRgba,
  CompiledLut3D,
  compileSemanticMatchLutFromRgba,
  DEFAULT_LUT_SETTINGS,
  parseCubeLutText,
  RgbaBuffer,
  serializeLut3DToCube,
} from '../src/engine/lutGenerator';
import {
  applyAscCdlRgb,
  AscCdlValues,
  combineCdlWithUserPrimary,
  DEFAULT_PRIMARY_ADJUST,
  PowerGradePrimaryAdjust,
} from '../src/engine/powerGradeEngine';
import {
  applyDwgToRec709Rgb,
  applyInputCstRgb,
  applyInputCstToDwgRgb,
  compileDwgToRec709Lut3D,
  compileInputCstLut3D,
  sampleLut3DTetrahedral,
} from '../src/engine/colorSpaceEngine';
import {
  applyPhotochemicalStagesRgb,
  DEFAULT_PHOTOCHEMICAL_LAB,
  PhotochemicalLabState,
} from '../src/engine/photochemicalEngine';
import { compareGradeSplitVsResolveFrames } from '../src/engine/resolveValidationEngine';
import { computeStageMetrics } from '../src/engine/pipelineDiagnostics';
import { DEFAULT_CHROMATIC_SEPARATION } from '../src/engine/semanticColorEngine';

const RESOLVE_PY = 'C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\ResolvePython\\ResolvePython.exe';
const BRIDGE_PY = path.resolve(__dirname, '..', 'dist-electron', 'resolve_bridge.py');
const LUT_ROOT = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT';
const TEMPLATE_DRX = path.join(
  process.env.APPDATA || 'C:\\Users\\SPARTAN PC\\AppData\\Roaming',
  'gradesplit',
  'davinci_bridge',
  'templates',
  'gradesplit_13nodes_template.drx'
);
const ARTIFACT_DIR = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\99ce0b54-5e1a-4c5c-a7b1-fb58df52d533';
const SCRATCH_DIR = path.join(ARTIFACT_DIR, 'scratch', 'live_parity');

function runBridge(cmd: string, payload: Record<string, unknown>): any {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const payloadFile = path.join(SCRATCH_DIR, `req_${cmd}_${Date.now()}.json`);
  fs.writeFileSync(payloadFile, JSON.stringify(payload), 'utf-8');
  try {
    const out = execFileSync(RESOLVE_PY, [BRIDGE_PY, '--cmd', cmd, '--payload', payloadFile], {
      encoding: 'utf-8',
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        RESOLVE_SCRIPT_API:
          process.env.RESOLVE_SCRIPT_API ||
          'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\Developer\\Scripting',
        RESOLVE_SCRIPT_LIB:
          process.env.RESOLVE_SCRIPT_LIB ||
          'C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\fusionscript.dll',
      },
    });
    const m = out.match(/__GS_JSON_BEGIN__\s*([\s\S]*?)\s*__GS_JSON_END__/);
    if (!m) throw new Error(`No JSON block in bridge output: ${out.slice(0, 300)}`);
    return JSON.parse(m[1]);
  } finally {
    try {
      fs.unlinkSync(payloadFile);
    } catch {
      // ignore
    }
  }
}

function decodeFrameRgba(filePath: string, w: number, h: number, seekSec?: number): RgbaBuffer {
  const args: string[] = ['-v', 'error'];
  if (seekSec !== undefined) args.push('-ss', String(seekSec));
  args.push('-i', filePath, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
  const buf = execFileSync('ffmpeg', args, { maxBuffer: w * h * 4 + 2 * 1024 * 1024 });
  return { data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength), width: w, height: h };
}

function encodePng(rgba: RgbaBuffer, outPath: string): void {
  execFileSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${rgba.width}x${rgba.height}`, '-i', 'pipe:0', outPath],
    { input: Buffer.from(rgba.data.buffer, rgba.data.byteOffset, rgba.data.byteLength) }
  );
}

function compileStageLut(size: 33 | 65, fn: (r: number, g: number, b: number) => [number, number, number]): CompiledLut3D {
  const data = new Float32Array(size * size * size * 3);
  const inv = 1 / (size - 1);
  let p = 0;
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        const [ro, go, bo] = fn(ri * inv, gi * inv, bi * inv);
        data[p++] = Math.max(0, Math.min(1, ro));
        data[p++] = Math.max(0, Math.min(1, go));
        data[p++] = Math.max(0, Math.min(1, bo));
      }
    }
  }
  return { size, data };
}

/** Simulates WebGL2 RGBA8 quantized 3D LUT upload (as currently in webglLutRenderer.ts) */
function quantizeLut8Bit(lut: CompiledLut3D): CompiledLut3D {
  const data = new Float32Array(lut.data.length);
  for (let i = 0; i < lut.data.length; i++) {
    data[i] = Math.round(Math.max(0, Math.min(1, lut.data[i])) * 255) / 255;
  }
  return { size: lut.size, data };
}

function fmtCdl(c: AscCdlValues) {
  return {
    slope: c.slope.map((v) => v.toFixed(4)).join(' '),
    offset: c.offset.map((v) => v.toFixed(4)).join(' '),
    power: c.power.map((v) => v.toFixed(4)).join(' '),
    saturation: c.saturation.toFixed(4),
  };
}

function applyCdlBuffer(src: RgbaBuffer, cdl: AscCdlValues): RgbaBuffer {
  const out = new Uint8ClampedArray(src.data.length);
  for (let i = 0; i < src.data.length; i += 4) {
    const [r, g, b] = applyAscCdlRgb(src.data[i] / 255, src.data[i + 1] / 255, src.data[i + 2] / 255, cdl);
    out[i] = Math.round(r * 255);
    out[i + 1] = Math.round(g * 255);
    out[i + 2] = Math.round(b * 255);
    out[i + 3] = 255;
  }
  return { data: out, width: src.width, height: src.height };
}

function printParityReport(title: string, gsBuf: RgbaBuffer, resBuf: RgbaBuffer): void {
  const rep = compareGradeSplitVsResolveFrames(gsBuf, resBuf);
  console.log(`\n--- ${title} ---`);
  console.log(`Verdict: ${rep.verdict} | ${rep.summary}`);
  console.log(
    `MAE RGB: ${rep.maeRgb.join(' / ')} | MAE L: ${rep.maeLuma} | MaxRGB: ${rep.maxDiffRgb} | BlkClip: ${rep.gsClipBlackPct}% vs ${rep.resolveClipBlackPct}% | WhtClip: ${rep.gsClipWhitePct}% vs ${rep.resolveClipWhitePct}%`
  );
  for (const p of rep.patches) {
    if (p.sampleCount > 0) {
      console.log(
        `  ${p.region.padEnd(20)} | n=${String(p.sampleCount).padEnd(6)} | GS=${p.gsRgb.join('/')} | Res=${p.resolveRgb.join('/')} | ΔL=${p.deltaL >= 0 ? '+' : ''}${p.deltaL} | ΔE=${p.meanDeltaE2000}`
      );
    }
  }
}

function main(): void {
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });
  const status = runBridge('status', { templateDrxPath: TEMPLATE_DRX });
  if (!status.connected) {
    console.error('Resolve no conectado:', status.error);
    process.exit(1);
  }
  console.log(
    `Conectado a ${status.productName} ${status.version} | Proyecto: ${status.projectName} | Clip: ${status.clipName} | Playhead: ${status.clipPlayheadSec}s | Version: ${status.currentVersion} | Template: ${status.templateState}`
  );
  console.log('Color Management:', JSON.stringify(status.colorManagement));
  console.log('Clip Color Meta :', JSON.stringify(status.clipColorMeta));

  const originalVersion = status.currentVersion;
  const videoPath = status.clipFilePath;
  const playheadSec = status.clipPlayheadSec ?? 21.033;
  const W = 640;
  const H = 360;
  const rawBuf = decodeFrameRgba(videoPath, W, H, playheadSec);

  const neutral: AscCdlValues = { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1 };

  // =========================================================================
  // TEST 0: RAW BYPASS PARITY (ffmpeg decode vs Resolve ExportCurrentFrameAsStill)
  // =========================================================================
  console.log('\n====================================================================');
  console.log('TEST 0: DECODIFICACION RAW (ffmpeg vs DaVinci Resolve sin nodos activos)');
  console.log('====================================================================');
  const bypassNodes = [
    { index: 1, id: 'input_cst', label: '01_INPUT_CST', color: 'Blue', kind: 'passthrough', enabled: false },
    { index: 2, id: 'exposure', label: '02_EXPOSURE', color: 'Yellow', kind: 'cdl', enabled: false, cdl: fmtCdl(neutral) },
    { index: 3, id: 'white_balance', label: '03_WHITE_BALANCE', color: 'Yellow', kind: 'cdl', enabled: false, cdl: fmtCdl(neutral) },
    { index: 4, id: 'primary_correction', label: '04_PRIMARY_CORRECTION', color: 'Yellow', kind: 'cdl', enabled: false, cdl: fmtCdl(neutral) },
    { index: 5, id: 'output_cst', label: '05_OUTPUT_CST', color: 'Navy', kind: 'passthrough', enabled: false },
    { index: 6, id: 'film_negative', label: '06_FILM_NEGATIVE', color: 'Orange', kind: 'passthrough', enabled: false },
    { index: 7, id: 'film_developer', label: '07_FILM_DEVELOPER', color: 'Orange', kind: 'passthrough', enabled: false },
    { index: 8, id: 'film_compression', label: '08_FILM_COMPRESSION', color: 'Apricot', kind: 'passthrough', enabled: false },
    { index: 9, id: 'print_film', label: '09_PRINT_FILM', color: 'Pink', kind: 'passthrough', enabled: false },
    { index: 10, id: 'cmy_color_head', label: '10_CMY_COLOR_HEAD', color: 'Violet', kind: 'passthrough', enabled: false },
    { index: 11, id: 'look_adjustments', label: '11_LOOK_ADJUSTMENTS', color: 'Teal', kind: 'passthrough', enabled: false },
    { index: 12, id: 'secondary_corrections', label: '12_SECONDARY_CORRECTIONS', color: 'Lime', kind: 'passthrough', enabled: false },
    { index: 13, id: 'optical_effects', label: '13_OPTICAL_EFFECTS', color: 'Purple', kind: 'ofx_placeholder', enabled: false },
  ];
  const r0 = runBridge('apply_grade', {
    mode: 'new_version_modular', // always a fresh test version: never write into the artist's versions
    gradeName: 'GS_PARITY_TEST',
    versionName: 'GS_PARITY_TEST',
    albumName: 'AUTOMATCH',
    nodes: bypassNodes,
    templateDrxPath: TEMPLATE_DRX,
    savePowerGrade: false,
    protectOriginal: true,
  });
  console.log('Test 0 apply:', r0.ok, r0.bridgeState, 'activeVersion:', r0.activeVersion, 'numNodes:', r0.numNodes);
  if (!r0.activeVersion || r0.activeVersion === originalVersion) {
    throw new Error(`Abortado: no se creó una versión de prueba separada (activa: ${r0.activeVersion}).`);
  }
  const testVersion: string = r0.activeVersion;
  const cap0 = runBridge('export_current_frame', { outPath: path.join(SCRATCH_DIR, 'resolve_bypass.png') });
  const resBypass = decodeFrameRgba(cap0.stillPath, W, H);
  printParityReport('TEST 0: Raw ffmpeg vs Resolve Bypass', rawBuf, resBypass);

  // =========================================================================
  // TEST 1: GRADE SENCILLO (D-Log M -> DWG -> CDL Primary -> Rec.709)
  // =========================================================================
  console.log('\n====================================================================');
  console.log('TEST 1: GRADE SENCILLO (D-Log M -> DWG -> CDL Primario -> Rec.709)');
  console.log('====================================================================');
  const simplePrimary: PowerGradePrimaryAdjust = {
    ...DEFAULT_PRIMARY_ADJUST,
    exposure: 0.25,
    contrast: 0.10,
    temp: 0.08,
    tint: -0.02,
    saturation: 0.06,
  };
  const expCdl1 = combineCdlWithUserPrimary(neutral, { ...DEFAULT_PRIMARY_ADJUST, exposure: simplePrimary.exposure }, 'dwg');
  const wbCdl1 = combineCdlWithUserPrimary(neutral, { ...DEFAULT_PRIMARY_ADJUST, temp: simplePrimary.temp, tint: simplePrimary.tint }, 'dwg');
  const priCdl1 = combineCdlWithUserPrimary(neutral, { ...simplePrimary, exposure: 0, temp: 0, tint: 0 }, 'dwg');

  const cstIn65 = compileInputCstLut3D('dlog_m', 65, null, 'dwg');
  const cstOut65 = compileDwgToRec709Lut3D(65, false);

  const simpleMaster33 = compileStageLut(33, (r0, g0, b0) => {
    let [r, g, b] = applyInputCstToDwgRgb(r0, g0, b0, 'dlog_m', null);
    [r, g, b] = applyAscCdlRgb(r, g, b, expCdl1);
    [r, g, b] = applyAscCdlRgb(r, g, b, wbCdl1);
    [r, g, b] = applyAscCdlRgb(r, g, b, priCdl1);
    [r, g, b] = applyDwgToRec709Rgb(r, g, b, false);
    return [r, g, b];
  });

  const dir1 = path.join(LUT_ROOT, 'AUTOMATCH', 'GS_PARITY_SIMPLE');
  fs.mkdirSync(dir1, { recursive: true });
  fs.writeFileSync(path.join(dir1, '01_INPUT_CST.cube'), serializeLut3DToCube(cstIn65, 'Simple_01_CST', DEFAULT_LUT_SETTINGS), 'utf-8');
  fs.writeFileSync(path.join(dir1, '05_OUTPUT_CST.cube'), serializeLut3DToCube(cstOut65, 'Simple_05_CST_OUT', DEFAULT_LUT_SETTINGS), 'utf-8');
  fs.writeFileSync(path.join(dir1, '00_Master_33.cube'), serializeLut3DToCube(simpleMaster33, 'Simple_Master_33', DEFAULT_LUT_SETTINGS), 'utf-8');

  const simpleNodes = [
    { index: 1, id: 'input_cst', label: '01_INPUT_CST', color: 'Blue', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_SIMPLE/01_INPUT_CST.cube' },
    { index: 2, id: 'exposure', label: '02_EXPOSURE', color: 'Yellow', kind: 'cdl', enabled: true, cdl: fmtCdl(expCdl1) },
    { index: 3, id: 'white_balance', label: '03_WHITE_BALANCE', color: 'Yellow', kind: 'cdl', enabled: true, cdl: fmtCdl(wbCdl1) },
    { index: 4, id: 'primary_correction', label: '04_PRIMARY_CORRECTION', color: 'Yellow', kind: 'cdl', enabled: true, cdl: fmtCdl(priCdl1) },
    { index: 5, id: 'output_cst', label: '05_OUTPUT_CST', color: 'Navy', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_SIMPLE/05_OUTPUT_CST.cube' },
    ...bypassNodes.slice(5),
  ];
  const r1 = runBridge('apply_grade', {
    mode: 'update_modular',
    gradeName: 'GS_PARITY_SIMPLE',
    albumName: 'AUTOMATCH',
    nodes: simpleNodes,
    templateDrxPath: TEMPLATE_DRX,
    savePowerGrade: false,
    protectOriginal: true,
  });
  console.log('Test 1 apply:', r1.ok, r1.bridgeState, 'warnings:', r1.warnings);
  const cap1 = runBridge('export_current_frame', { outPath: path.join(SCRATCH_DIR, 'resolve_simple.png') });
  const resSimple = decodeFrameRgba(cap1.stillPath, W, H);
  // Apply on BOTH rawBuf (ffmpeg) AND resBypass (Resolve's exact decoded frame!) to isolate codec vs math!
  const gsSimpleMaster = { data: applyLut3DToRgba(rawBuf.data, simpleMaster33), width: W, height: H };
  const gsSimpleGpu8 = { data: applyLut3DToRgba(rawBuf.data, quantizeLut8Bit(simpleMaster33)), width: W, height: H };
  const gsSimpleOnResRaw = { data: applyLut3DToRgba(resBypass.data, simpleMaster33), width: W, height: H };
  printParityReport('TEST 1A: GS Master 33³ (ffmpeg) vs Resolve Live 13-Node', gsSimpleMaster, resSimple);
  printParityReport('TEST 1B: GS GPU RGBA8 33³ (ffmpeg) vs Resolve Live 13-Node', gsSimpleGpu8, resSimple);
  printParityReport('TEST 1C: GS Master 33³ (on Resolve Raw!) vs Resolve Live 13-Node', gsSimpleOnResRaw, resSimple);

  // =========================================================================
  // TEST 2: POWERGRADE MODULAR 13 NODOS COMPLETO (DWG + Photochem + Semantic OKLCh Ref Match)
  // =========================================================================
  console.log('\n====================================================================');
  console.log('TEST 2: POWERGRADE MODULAR 13 NODOS COMPLETO (DWG + Film + Semantic OKLCh)');
  console.log('====================================================================');
  const refsDir = path.resolve(__dirname, '..', 'session_stills', 'referencias');
  const refFile = fs.readdirSync(refsDir).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort()[0];
  const refRgba = decodeFrameRgba(path.join(refsDir, refFile), W, H);
  console.log('Referencia usada:', refFile);

  // CST-normalized Rec.709 frame for semantic match compilation
  const cstNormData = new Uint8ClampedArray(rawBuf.data.length);
  for (let i = 0; i < rawBuf.data.length; i += 4) {
    const [r, g, b] = applyInputCstRgb(rawBuf.data[i] / 255, rawBuf.data[i + 1] / 255, rawBuf.data[i + 2] / 255, 'dlog_m');
    cstNormData[i] = Math.round(r * 255);
    cstNormData[i + 1] = Math.round(g * 255);
    cstNormData[i + 2] = Math.round(b * 255);
    cstNormData[i + 3] = 255;
  }
  const cstNormBuf: RgbaBuffer = { data: cstNormData, width: W, height: H };

  const matchCommon = {
    ...DEFAULT_LUT_SETTINGS,
    strength: 0.78,
    smoothPasses: 1,
    chromaticSeparation: DEFAULT_CHROMATIC_SEPARATION,
  };
  const curveLut = compileSemanticMatchLutFromRgba(cstNormBuf, refRgba, { ...matchCommon, lumaWeight: 0.82, colorMatrixWeight: 0, splitToneWeight: 0, hueTrimWeight: 0 }, 33);
  const st1: RgbaBuffer = { data: applyLut3DToRgba(cstNormBuf.data, curveLut), width: W, height: H };
  const splitLut = compileSemanticMatchLutFromRgba(st1, refRgba, { ...matchCommon, lumaWeight: 0, colorMatrixWeight: 0, splitToneWeight: 0.85, hueTrimWeight: 0 }, 33);
  const st2: RgbaBuffer = { data: applyLut3DToRgba(st1.data, splitLut), width: W, height: H };
  const huesLut = compileSemanticMatchLutFromRgba(st2, refRgba, { ...matchCommon, lumaWeight: 0, colorMatrixWeight: 0.72, splitToneWeight: 0, hueTrimWeight: 0.85, skinProtection: 0.8 }, 33);

  const lab: PhotochemicalLabState = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    negative: { enabled: true, profileId: 'neutral-250d', pushPullEv: 0, density: 0.35 },
    developer: { enabled: true, contrast: 0.03, gamma: 0, colorSeparation: 0.14, colorBoost: 0.04 },
    compression: { enabled: true, rollOff: 0.65, shoulder: 0.68, whitePoint: 0.96, shadowProtect: 0.5 },
    print: { enabled: true, profileId: 'cine-print-d65', exposure: 0, contrast: 0, density: 0.28, saturation: 0 },
  };

  const negLut = compileStageLut(33, (r, g, b) => applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, negative: lab.negative }));
  const devLut = compileStageLut(33, (r, g, b) => applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, developer: lab.developer }));
  const compLut = compileStageLut(33, (r, g, b) => applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, compression: lab.compression }));
  const printLut = compileStageLut(33, (r, g, b) => applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, print: lab.print }));
  const lookLut = compileStageLut(33, (r0, g0, b0) => {
    let [r, g, b] = sampleLut3DTetrahedral(curveLut, r0, g0, b0);
    [r, g, b] = sampleLut3DTetrahedral(splitLut, r, g, b);
    return [r, g, b];
  });
  const secLut = huesLut;

  const fullMaster33 = compileStageLut(33, (r0, g0, b0) => {
    let [r, g, b] = applyInputCstToDwgRgb(r0, g0, b0, 'dlog_m', null);
    [r, g, b] = applyAscCdlRgb(r, g, b, expCdl1);
    [r, g, b] = applyAscCdlRgb(r, g, b, wbCdl1);
    [r, g, b] = applyAscCdlRgb(r, g, b, priCdl1);
    [r, g, b] = applyDwgToRec709Rgb(r, g, b, false);
    [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, negative: lab.negative });
    [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, developer: lab.developer });
    [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, compression: lab.compression });
    [r, g, b] = applyPhotochemicalStagesRgb(r, g, b, { ...DEFAULT_PHOTOCHEMICAL_LAB, print: lab.print });
    [r, g, b] = sampleLut3DTetrahedral(curveLut, r, g, b);
    [r, g, b] = sampleLut3DTetrahedral(splitLut, r, g, b);
    [r, g, b] = sampleLut3DTetrahedral(huesLut, r, g, b);
    return [r, g, b];
  });

  const dir2 = path.join(LUT_ROOT, 'AUTOMATCH', 'GS_PARITY_MODULAR13');
  fs.mkdirSync(dir2, { recursive: true });
  const writeLut = (fn: string, lut: CompiledLut3D) =>
    fs.writeFileSync(path.join(dir2, fn), serializeLut3DToCube(lut, fn.replace('.cube', ''), DEFAULT_LUT_SETTINGS), 'utf-8');
  writeLut('01_INPUT_CST.cube', cstIn65);
  writeLut('05_OUTPUT_CST.cube', cstOut65);
  writeLut('06_FILM_NEGATIVE.cube', negLut);
  writeLut('07_FILM_DEVELOPER.cube', devLut);
  writeLut('08_FILM_COMPRESSION.cube', compLut);
  writeLut('09_PRINT_FILM.cube', printLut);
  writeLut('11_LOOK_ADJUSTMENTS.cube', lookLut);
  writeLut('12_SECONDARY_CORRECTIONS.cube', secLut);
  writeLut('00_Master_33.cube', fullMaster33);

  const modNodes = [
    { index: 1, id: 'input_cst', label: '01_INPUT_CST', color: 'Blue', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/01_INPUT_CST.cube' },
    { index: 2, id: 'exposure', label: '02_EXPOSURE', color: 'Yellow', kind: 'cdl', enabled: true, cdl: fmtCdl(expCdl1) },
    { index: 3, id: 'white_balance', label: '03_WHITE_BALANCE', color: 'Yellow', kind: 'cdl', enabled: true, cdl: fmtCdl(wbCdl1) },
    { index: 4, id: 'primary_correction', label: '04_PRIMARY_CORRECTION', color: 'Yellow', kind: 'cdl', enabled: true, cdl: fmtCdl(priCdl1) },
    { index: 5, id: 'output_cst', label: '05_OUTPUT_CST', color: 'Navy', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/05_OUTPUT_CST.cube' },
    { index: 6, id: 'film_negative', label: '06_FILM_NEGATIVE', color: 'Orange', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/06_FILM_NEGATIVE.cube' },
    { index: 7, id: 'film_developer', label: '07_FILM_DEVELOPER', color: 'Orange', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/07_FILM_DEVELOPER.cube' },
    { index: 8, id: 'film_compression', label: '08_FILM_COMPRESSION', color: 'Apricot', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/08_FILM_COMPRESSION.cube' },
    { index: 9, id: 'print_film', label: '09_PRINT_FILM', color: 'Pink', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/09_PRINT_FILM.cube' },
    { index: 10, id: 'cmy_color_head', label: '10_CMY_COLOR_HEAD', color: 'Violet', kind: 'passthrough', enabled: false },
    { index: 11, id: 'look_adjustments', label: '11_LOOK_ADJUSTMENTS', color: 'Teal', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/11_LOOK_ADJUSTMENTS.cube' },
    { index: 12, id: 'secondary_corrections', label: '12_SECONDARY_CORRECTIONS', color: 'Lime', kind: 'lut', enabled: true, lutRel: 'AUTOMATCH/GS_PARITY_MODULAR13/12_SECONDARY_CORRECTIONS.cube' },
    { index: 13, id: 'optical_effects', label: '13_OPTICAL_EFFECTS', color: 'Purple', kind: 'ofx_placeholder', enabled: false },
  ];

  const r2 = runBridge('apply_grade', {
    mode: 'update_modular',
    gradeName: 'GS_PARITY_MODULAR13',
    albumName: 'AUTOMATCH',
    nodes: modNodes,
    templateDrxPath: TEMPLATE_DRX,
    savePowerGrade: false,
    protectOriginal: true,
  });
  console.log('Test 2 apply:', r2.ok, r2.bridgeState, 'warnings:', r2.warnings);
  const cap2 = runBridge('export_current_frame', { outPath: path.join(SCRATCH_DIR, 'resolve_modular13.png') });
  const resMod13 = decodeFrameRgba(cap2.stillPath, W, H);

  // CPU 13-node modular execution on Resolve raw frame
  let cur: RgbaBuffer = { data: applyLut3DToRgba(resBypass.data, cstIn65), width: W, height: H };
  cur = applyCdlBuffer(cur, expCdl1);
  cur = applyCdlBuffer(cur, wbCdl1);
  cur = applyCdlBuffer(cur, priCdl1);
  cur = { data: applyLut3DToRgba(cur.data, cstOut65), width: W, height: H };
  cur = { data: applyLut3DToRgba(cur.data, negLut), width: W, height: H };
  cur = { data: applyLut3DToRgba(cur.data, devLut), width: W, height: H };
  cur = { data: applyLut3DToRgba(cur.data, compLut), width: W, height: H };
  cur = { data: applyLut3DToRgba(cur.data, printLut), width: W, height: H };
  cur = { data: applyLut3DToRgba(cur.data, lookLut), width: W, height: H };
  const gsMod13OnResRaw: RgbaBuffer = { data: applyLut3DToRgba(cur.data, secLut), width: W, height: H };

  const gsModMasterFfmpeg: RgbaBuffer = { data: applyLut3DToRgba(rawBuf.data, fullMaster33), width: W, height: H };
  const gsModMasterOnResRaw: RgbaBuffer = { data: applyLut3DToRgba(resBypass.data, fullMaster33), width: W, height: H };
  const gsModGpu8OnResRaw: RgbaBuffer = { data: applyLut3DToRgba(resBypass.data, quantizeLut8Bit(fullMaster33)), width: W, height: H };

  printParityReport('TEST 2A: GS Master 33³ (ffmpeg) vs Resolve Live 13-Node', gsModMasterFfmpeg, resMod13);
  printParityReport('TEST 2B: GS Master 33³ (on Resolve Raw) vs Resolve Live 13-Node', gsModMasterOnResRaw, resMod13);
  printParityReport('TEST 2C: GS GPU RGBA8 33³ (on Resolve Raw) vs Resolve Live 13-Node', gsModGpu8OnResRaw, resMod13);
  printParityReport('TEST 2D: GS 13-Node Modular CPU (on Resolve Raw) vs Resolve Live 13-Node', gsMod13OnResRaw, resMod13);

  const mGs = computeStageMetrics(gsModMasterOnResRaw, 'J', 'GS_MASTER', 'Rec.709');
  const mRes = computeStageMetrics(resMod13, 'J', 'RESOLVE_13', 'Rec.709');
  console.log('\nColor Health Metrics (13-Node Modular):');
  console.log('  GS Master  :', JSON.stringify(mGs));
  console.log('  Resolve 13 :', JSON.stringify(mRes));

  // Visual 2x2 comparison strip: Simple (GS vs Resolve) + Modular 13 (GS vs Resolve)
  const p1g = path.join(SCRATCH_DIR, 't1_gs.png');
  const p1r = path.join(SCRATCH_DIR, 't1_res.png');
  const p2g = path.join(SCRATCH_DIR, 't2_gs.png');
  const p2r = path.join(SCRATCH_DIR, 't2_res.png');
  encodePng(gsSimpleMaster, p1g);
  encodePng(resSimple, p1r);
  encodePng(gsModMasterFfmpeg, p2g);
  encodePng(resMod13, p2r);

  const outGrid = path.join(ARTIFACT_DIR, 'live_resolve_parity.png');
  const fontOpt = `fontfile='C\\:/Windows/Fonts/arial.ttf'`;
  const flt = [
    `[0:v]drawbox=x=0:y=0:w=iw:h=26:color=black@0.75:t=fill,drawtext=${fontOpt}:text='1A. GRADESPLIT SIMPLE (Master 33^3)':x=10:y=6:fontsize=14:fontcolor=#7ef2a6[v0]`,
    `[1:v]drawbox=x=0:y=0:w=iw:h=26:color=black@0.75:t=fill,drawtext=${fontOpt}:text='1B. DAVINCI RESOLVE SIMPLE (Live 13N)':x=10:y=6:fontsize=14:fontcolor=#6ec6ff[v1]`,
    `[2:v]drawbox=x=0:y=0:w=iw:h=26:color=black@0.75:t=fill,drawtext=${fontOpt}:text='2A. GRADESPLIT 13-NODOS (Master 33^3)':x=10:y=6:fontsize=14:fontcolor=#7ef2a6[v2]`,
    `[3:v]drawbox=x=0:y=0:w=iw:h=26:color=black@0.75:t=fill,drawtext=${fontOpt}:text='2B. DAVINCI RESOLVE 13-NODOS (Live)':x=10:y=6:fontsize=14:fontcolor=#6ec6ff[v3]`,
    `[v0][v1]hstack=inputs=2[top]`,
    `[v2][v3]hstack=inputs=2[bot]`,
    `[top][bot]vstack=inputs=2[out]`,
  ].join(';');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', p1g, '-i', p1r, '-i', p2g, '-i', p2r, '-filter_complex', flt, '-map', '[out]', outGrid]);
  console.log('\nExported 2x2 live parity grid ->', outGrid);

  // Restore original version cleanly if needed
  if (originalVersion) {
    const rest = runBridge('restore_version', { versionName: originalVersion, deleteVersionNames: [testVersion] });
    console.log('Restored Resolve version to:', rest.activeVersion, 'ok:', rest.ok, 'deleted:', rest.deletedVersions);
  }
}

main();
