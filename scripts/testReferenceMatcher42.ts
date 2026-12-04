import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyInputCstRgb } from '../src/engine/colorSpaceEngine';
import {
  applyLut3DToRgba,
  compileSemanticMatchLutFromRgba,
  DEFAULT_LUT_SETTINGS,
  RgbaBuffer,
} from '../src/engine/lutGenerator';
import { rankReferenceBuffersForClip } from '../src/engine/referenceMatcher';
import { measureGradedMetrics } from '../src/engine/colorRegressionSuite';
import { DEFAULT_CHROMATIC_SEPARATION } from '../src/engine/semanticColorEngine';

function decodeMediaRgba(filePath: string, w: number, h: number, seekSec?: number): RgbaBuffer {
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

function main(): void {
  const rootDir = path.resolve(__dirname, '..');
  const refsDir = path.join(rootDir, 'session_stills', 'referencias');
  const refFiles = fs.readdirSync(refsDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
  console.log(`Loaded ${refFiles.length} references from ${refsDir}`);

  const SW = 112;
  const SH = 64;
  const t0 = Date.now();
  const refBufs = refFiles.map((f) => ({
    id: f,
    name: f,
    rgba: decodeMediaRgba(path.join(refsDir, f), SW, SH),
  }));
  console.log(`Decoded ${refBufs.length} small thumbnails in ${Date.now() - t0}ms`);

  const shots = [
    {
      label: 'DJI D-Log M Bosque (4 personas)',
      path: 'F:\\IG\\CAMPAMENTO\\SSS\\21 Nov 2026\\Video_1074804864_DJI_20261122104951_0226_D_MP4_291476578_42000_20261122104950_video_original.MP4',
      isDlogM: true,
      seekSec: 21.033,
    },
    {
      label: 'DJI D-Log M Bosque niebla @1.6s',
      path: 'F:\\IG\\CAMPAMENTO\\SSS\\21 Nov 2026\\Video_1074804864_DJI_20261122104951_0226_D_MP4_291476578_42000_20261122104950_video_original.MP4',
      isDlogM: true,
      seekSec: 1.6,
    },
    {
      label: '07_tronco_frente_4.jpg',
      path: path.join(rootDir, 'session_stills', 'tomas', '07_tronco_frente_4.jpg'),
      isDlogM: false,
    },
    {
      label: '01_montana_niebla.jpg',
      path: path.join(rootDir, 'session_stills', 'tomas', '01_montana_niebla.jpg'),
      isDlogM: false,
    },
  ].filter((s) => fs.existsSync(s.path));

  let topForDji: string[] = [];
  for (const sh of shots) {
    const raw = decodeMediaRgba(sh.path, SW, SH, sh.seekSec);
    if (sh.isDlogM) {
      for (let i = 0; i < raw.data.length; i += 4) {
        const [r, g, b] = applyInputCstRgb(raw.data[i] / 255, raw.data[i + 1] / 255, raw.data[i + 2] / 255, 'dlog_m');
        raw.data[i] = Math.round(r * 255);
        raw.data[i + 1] = Math.round(g * 255);
        raw.data[i + 2] = Math.round(b * 255);
      }
    }
    const tRank = Date.now();
    const ranked = rankReferenceBuffersForClip(raw, refBufs);
    console.log(`\n=== ${sh.label} [Escena: ${ranked.clipScene.sceneTag} · ${ranked.clipScene.moodTag}] (${Date.now() - tRank}ms) ===`);
    ranked.matches.forEach((m, idx) => { if (idx >= 5 && !/REF_11/.test(m.name)) return;
      console.log(
        `  #${idx + 1} ${m.name.padEnd(26)} | ${String(m.affinityPct).padStart(2)}% | luz ${String(m.lightScore).padStart(3)} ${m.lightLabel.padEnd(20)} | ${m.sceneTag.padEnd(20)} | ${m.matchReason}${m.limits.length ? `\n       límites: ${m.limits.join(' · ')}` : ''}`
      );
    });
    if (sh.isDlogM) {
      topForDji = ranked.matches.slice(0, 3).map((m) => m.name);
    }
  }

  // Render visual 3-row proof of Top 3 matched references applied to real DJI D-Log M frame!
  const djiPath = shots[0]?.path;
  if (djiPath && topForDji.length === 3) {
    const W = 480;
    const H = 270;
    const raw = decodeMediaRgba(djiPath, W, H, 21.033);
    const cstData = new Uint8ClampedArray(raw.data.length);
    for (let i = 0; i < raw.data.length; i += 4) {
      const [r, g, b] = applyInputCstRgb(raw.data[i] / 255, raw.data[i + 1] / 255, raw.data[i + 2] / 255, 'dlog_m');
      cstData[i] = Math.round(r * 255);
      cstData[i + 1] = Math.round(g * 255);
      cstData[i + 2] = Math.round(b * 255);
      cstData[i + 3] = 255;
    }
    const cstBuf: RgbaBuffer = { data: cstData, width: W, height: H };

    const outDir = path.join(rootDir, 'test_output', 'top3_refs');
    fs.mkdirSync(outDir, { recursive: true });
    const pCst = path.join(outDir, 'dji_cst.png');
    encodePng(cstBuf, pCst);

    const inputs: string[] = ['-v', 'error', '-y'];
    const filters: string[] = [];
    const fontOpt = `fontfile='C\\:/Windows/Fonts/arial.ttf'`;
    let idx = 0;

    console.log('\n=== TOP 3 MATCHED REFS APPLIED TO CALIBRATED DJI D-LOG M ===');
    topForDji.forEach((refName, rIdx) => {
      const refBuf = decodeMediaRgba(path.join(refsDir, refName), W, H);
      const lut = compileSemanticMatchLutFromRgba(
        cstBuf,
        refBuf,
        {
          ...DEFAULT_LUT_SETTINGS,
          strength: 0.82,
          lumaWeight: 0.72,
          colorMatrixWeight: 0.85,
          splitToneWeight: 0.85,
          hueTrimWeight: 0.80,
          skinProtection: 0.78,
          chromaticSeparation: DEFAULT_CHROMATIC_SEPARATION,
        },
        33
      );
      const graded: RgbaBuffer = { data: applyLut3DToRgba(cstBuf.data, lut), width: W, height: H };
      const m = measureGradedMetrics(cstBuf, refBuf, graded);
      console.log(
        `  #${rIdx + 1} ${refName} -> ShWarmB=${m.shadowWarmB} | Veg°=${m.vegHueDeg} | SkinΔ°=${m.skinHueShiftDeg} | SkinCx=${m.skinChromaRatio}x | NeuC=${m.neutralWashC} | Clip=${m.highlightClipPct}%`
      );

      const pRef = path.join(outDir, `ref_${rIdx}.png`);
      const pGrd = path.join(outDir, `grd_${rIdx}.png`);
      encodePng(refBuf, pRef);
      encodePng(graded, pGrd);

      inputs.push('-i', pCst, '-i', pRef, '-i', pGrd);
      const i0 = idx++;
      const i1 = idx++;
      const i2 = idx++;
      filters.push(
        `[${i0}:v]drawbox=x=0:y=0:w=iw:h=24:color=black@0.75:t=fill,drawtext=${fontOpt}:text='DJI D-Log M Calibrado (CST 10-bit)':x=8:y=5:fontsize=12:fontcolor=white[r${rIdx}_0]`
      );
      filters.push(
        `[${i1}:v]drawbox=x=0:y=0:w=iw:h=24:color=black@0.75:t=fill,drawtext=${fontOpt}:text='TOP #${rIdx + 1} REF (${refName.slice(0, 18)})':x=8:y=5:fontsize=12:fontcolor=#ffd166[r${rIdx}_1]`
      );
      filters.push(
        `[${i2}:v]drawbox=x=0:y=0:w=iw:h=24:color=black@0.75:t=fill,drawtext=${fontOpt}:text='AUTOMATCH OKLCh (SkinΔ ${m.skinHueShiftDeg ?? 0} deg · Veg ${m.vegHueDeg ?? 0} deg)':x=8:y=5:fontsize=12:fontcolor=#7ef2a6[r${rIdx}_2]`
      );
      filters.push(`[r${rIdx}_0][r${rIdx}_1][r${rIdx}_2]hstack=inputs=3[row${rIdx}]`);
    });

    const outGrid = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\99ce0b54-5e1a-4c5c-a7b1-fb58df52d533\\top3_refs_automatch_dji.png';
    filters.push(`[row0][row1][row2]vstack=inputs=3[out]`);
    execFileSync('ffmpeg', [...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', outGrid]);
    console.log('\nExported Top-3 References AutoMatch visual grid ->', outGrid);
  }
}

main();
