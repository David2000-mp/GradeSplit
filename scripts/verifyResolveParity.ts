import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyLut3DToRgba,
  CompiledLut3D,
  parseCubeLutText,
  RgbaBuffer,
} from '../src/engine/lutGenerator';
import { applyAscCdlRgb } from '../src/engine/powerGradeEngine';
import { computeStageMetrics } from '../src/engine/pipelineDiagnostics';
import { deltaE2000Rgb01 } from '../src/engine/oklabEngine';
import { inspectLut3D } from '../src/engine/lutInspector';

function decodeFrameRgba(filePath: string, w: number, h: number, seekSec?: number): RgbaBuffer {
  const args: string[] = ['-v', 'error'];
  if (seekSec !== undefined) args.push('-ss', String(seekSec));
  args.push('-i', filePath, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=lanczos`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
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

function compareBuffers(a: RgbaBuffer, b: RgbaBuffer): {
  maeRgb: [number, number, number];
  meanDeltaE2000: number;
  p95DeltaE2000: number;
  maxDiffRgb: number;
} {
  const n = a.width * a.height;
  let dr = 0, dg = 0, db = 0, maxD = 0;
  const des: number[] = [];
  for (let i = 0; i < n; i++) {
    const idx = i * 4;
    const ar = a.data[idx] / 255, ag = a.data[idx + 1] / 255, ab = a.data[idx + 2] / 255;
    const br = b.data[idx] / 255, bg = b.data[idx + 1] / 255, bb = b.data[idx + 2] / 255;
    const er = Math.abs(ar - br);
    const eg = Math.abs(ag - bg);
    const eb = Math.abs(ab - bb);
    dr += er; dg += eg; db += eb;
    if (er > maxD) maxD = er;
    if (eg > maxD) maxD = eg;
    if (eb > maxD) maxD = eb;
    if ((i & 3) === 0) {
      des.push(deltaE2000Rgb01(ar, ag, ab, br, bg, bb));
    }
  }
  des.sort((x, y) => x - y);
  const meanDe = des.reduce((s, v) => s + v, 0) / Math.max(1, des.length);
  const p95De = des[Math.min(des.length - 1, Math.floor(des.length * 0.95))] ?? 0;
  return {
    maeRgb: [+(dr / n).toFixed(4), +(dg / n).toFixed(4), +(db / n).toFixed(4)],
    meanDeltaE2000: +meanDe.toFixed(2),
    p95DeltaE2000: +p95De.toFixed(2),
    maxDiffRgb: +maxD.toFixed(4),
  };
}

function applyCdlToRgba(src: RgbaBuffer, cdl: { slope: [number, number, number]; offset: [number, number, number]; power: [number, number, number]; saturation: number }): RgbaBuffer {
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

function loadLut(p: string): CompiledLut3D {
  return parseCubeLutText(fs.readFileSync(p, 'utf-8'), path.basename(p)).lut;
}

function main(): void {
  const parityDir = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\158fcfd9-1f57-4b3a-86ff-f06ecddbb47c\\scratch\\resolve_parity';
  const resolvePng = path.join(parityDir, 'resolve_live_frame.png');
  const videoPath = 'F:\\IG\\CAMPAMENTO\\SSS\\21 Nov 2026\\Video_1074804864_DJI_20261122104951_0226_D_MP4_291476578_42000_20261122104950_video_original.MP4';
  const lutDir = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT\\AUTOMATCH\\PG_D-LogM_Fuji_Film_3';

  const W = 640;
  const H = 360;
  const resolveBuf = decodeFrameRgba(resolvePng, W, H);
  // Decode exact frame 21.0333s from original video
  const rawBuf = decodeFrameRgba(videoPath, W, H, 21.0333);

  const masterLutPath = path.join(lutDir, '00_PG_D-LogM_Fuji_Film_3_Master_33cube.cube');
  const masterLut = loadLut(masterLutPath);
  const masterBuf: RgbaBuffer = { data: applyLut3DToRgba(rawBuf.data, masterLut), width: W, height: H };

  // Also execute exact 13-node modular chain sequentially and inspect EACH node!
  const n01 = loadLut(path.join(lutDir, '01_INPUT_CST.cube'));
  const n05 = loadLut(path.join(lutDir, '05_OUTPUT_CST.cube'));
  const n06 = loadLut(path.join(lutDir, '06_FILM_NEGATIVE.cube'));
  const n07 = loadLut(path.join(lutDir, '07_FILM_DEVELOPER.cube'));
  const n08 = loadLut(path.join(lutDir, '08_FILM_COMPRESSION.cube'));
  const n11 = loadLut(path.join(lutDir, '11_LOOK_ADJUSTMENTS.cube'));
  const n12 = loadLut(path.join(lutDir, '12_SECONDARY_CORRECTIONS.cube'));

  console.log('=== LUT INSPECTIONS OF EXPORTED MODULAR NODES ===');
  for (const [nm, lut] of [
    ['01_INPUT_CST', n01],
    ['05_OUTPUT_CST', n05],
    ['06_FILM_NEGATIVE', n06],
    ['07_FILM_DEVELOPER', n07],
    ['08_FILM_COMPRESSION', n08],
    ['11_LOOK_ADJUSTMENTS', n11],
    ['12_SECONDARY_CORRECTIONS', n12],
    ['00_MASTER_33', masterLut],
  ] as const) {
    const rep = inspectLut3D(lut, { name: nm });
    console.log(
      `${nm.padEnd(26)} | size=${rep.size} | blk=${rep.blackPointRgb.map((v) => v.toFixed(3)).join('/')} | mid=${rep.midGrayRgb.map((v) => v.toFixed(3)).join('/')} | wht=${rep.whitePointRgb.map((v) => v.toFixed(3)).join('/')} | slope=${rep.midtoneSlope} | C_neu=${rep.neutralRampMeanChroma}`
    );
  }

  let cur: RgbaBuffer = { data: applyLut3DToRgba(rawBuf.data, n01), width: W, height: H };
  cur = applyCdlToRgba(cur, { slope: [1, 1, 1], offset: [0.0176, 0.0176, 0.0176], power: [1, 1, 1], saturation: 1 });
  cur = applyCdlToRgba(cur, { slope: [1, 1, 1], offset: [-0.0034, -0.0022, 0.0056], power: [1, 1, 1], saturation: 1 });
  cur = applyCdlToRgba(cur, { slope: [1.098, 1.098, 1.098], offset: [-0.0329, -0.0329, -0.0329], power: [1, 1, 1], saturation: 1 });
  cur = { data: applyLut3DToRgba(cur.data, n05), width: W, height: H };
  const afterCstOut = cur;
  cur = { data: applyLut3DToRgba(cur.data, n06), width: W, height: H };
  const afterNeg = cur;
  cur = { data: applyLut3DToRgba(cur.data, n07), width: W, height: H };
  const afterDev = cur;
  cur = { data: applyLut3DToRgba(cur.data, n08), width: W, height: H };
  const afterComp = cur;
  cur = { data: applyLut3DToRgba(cur.data, n11), width: W, height: H };
  const afterLook = cur;
  cur = { data: applyLut3DToRgba(cur.data, n12), width: W, height: H };
  const modularBuf = cur;

  console.log('\n=== PIXEL-BY-PIXEL PARITY COMPARISON ===');
  console.log('1. GradeSplit Master 33³  vs DaVinci Resolve Live (13 nodes):', JSON.stringify(compareBuffers(masterBuf, resolveBuf)));
  console.log('2. GradeSplit 13-Modular  vs DaVinci Resolve Live (13 nodes):', JSON.stringify(compareBuffers(modularBuf, resolveBuf)));
  console.log('3. GradeSplit Master 33³  vs GradeSplit 13-Modular          :', JSON.stringify(compareBuffers(masterBuf, modularBuf)));

  console.log('\n=== STAGE-BY-STAGE TELEMETRY ON ACTUAL PG_D-LogM_Fuji_Film_3 ===');
  for (const [lbl, buf] of [
    ['RAW_VIDEO', rawBuf],
    ['05_AFTER_CST_OUT', afterCstOut],
    ['06_AFTER_NEG', afterNeg],
    ['07_AFTER_DEV', afterDev],
    ['08_AFTER_COMP', afterComp],
    ['11_AFTER_LOOK', afterLook],
    ['12_AFTER_SEC (GS)', modularBuf],
    ['MASTER_33 (GS)', masterBuf],
    ['DAVINCI_LIVE', resolveBuf],
  ] as const) {
    const m = computeStageMetrics(buf, 'J', lbl, 'Rec.709');
    console.log(
      `${lbl.padEnd(20)} | RGB=${m.meanRgb.map((v) => v.toFixed(3)).join('/')} | G/B=${m.gbRatio.toFixed(2)} | okA=${m.meanOkA.toFixed(3)} okB=${m.meanOkB.toFixed(3)} | L=${m.meanL.toFixed(3)} | C95=${m.p95Chroma.toFixed(3)} | Blk=${m.blackClipPct}% Wht=${m.whiteClipPct}%`
    );
  }

  // Export 3-way visual parity comparison PNG (GS Master | GS 13-Modular | DaVinci Resolve Live)
  const pM = path.join(parityDir, 'gs_master.png');
  const pMod = path.join(parityDir, 'gs_modular.png');
  const pRes = path.join(parityDir, 'davinci_live.png');
  encodePng(masterBuf, pM);
  encodePng(modularBuf, pMod);
  encodePng(resolveBuf, pRes);

  const outGrid = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\158fcfd9-1f57-4b3a-86ff-f06ecddbb47c\\gradesplit_vs_resolve_parity.png';
  const fontOpt = `fontfile='C\\:/Windows/Fonts/arial.ttf'`;
  const flt = [
    `[0:v]drawbox=x=0:y=0:w=iw:h=28:color=black@0.75:t=fill,drawtext=${fontOpt}:text='1. GRADESPLIT MASTER 33^3':x=10:y=7:fontsize=15:fontcolor=#7ef2a6[v0]`,
    `[1:v]drawbox=x=0:y=0:w=iw:h=28:color=black@0.75:t=fill,drawtext=${fontOpt}:text='2. GRADESPLIT 13-NODOS MODULAR':x=10:y=7:fontsize=15:fontcolor=#ffd166[v1]`,
    `[2:v]drawbox=x=0:y=0:w=iw:h=28:color=black@0.75:t=fill,drawtext=${fontOpt}:text='3. DAVINCI RESOLVE STUDIO LIVE':x=10:y=7:fontsize=15:fontcolor=#6ec6ff[v2]`,
    `[v0][v1][v2]hstack=inputs=3[out]`,
  ].join(';');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', pM, '-i', pMod, '-i', pRes, '-filter_complex', flt, '-map', '[out]', outGrid]);
  console.log('\nExported 3-way parity strip ->', outGrid);
}

main();
