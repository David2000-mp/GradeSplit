import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  compareGradeSplitVsResolveFrames,
  runCameraLogAndCubePrecisionValidation,
} from '../src/engine/resolveValidationEngine';
import {
  applyLut3DToRgba,
  parseCubeLutText,
  RgbaBuffer,
} from '../src/engine/lutGenerator';
import {
  compileDwgToRec709Lut3D,
  compileInputCstLut3D,
} from '../src/engine/colorSpaceEngine';

function decodeFrameRgba(filePath: string, w: number, h: number, seekSec?: number): RgbaBuffer {
  const args: string[] = ['-v', 'error'];
  if (seekSec !== undefined) args.push('-ss', String(seekSec));
  args.push('-i', filePath, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
  const buf = execFileSync('ffmpeg', args, { maxBuffer: w * h * 4 + 2 * 1024 * 1024 });
  return { data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength), width: w, height: h };
}

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

function main(): void {
  console.log('======================================================================================================');
  console.log(' FASE OBLIGATORIA: COLOR FIDELITY & RESOLVE VALIDATION (4 LOG PROFILES · 33³ vs 65³ · PARITY CHECK)');
  console.log('======================================================================================================\n');

  const suite = runCameraLogAndCubePrecisionValidation();
  console.log(
    [
      pad('CAMERA LOG PROFILE', 28),
      pad('RT ΔE', 8),
      pad('NEU_C', 8),
      pad('33³ ΔE', 8),
      pad('65³ ΔE', 8),
      pad('SH_33 p95', 10),
      pad('SH_65 p95', 10),
      'STATUS',
    ].join(' | ')
  );
  console.log('-'.repeat(102));
  for (const c of suite.cameras) {
    console.log(
      [
        pad(c.label, 28),
        pad(c.directVsDwgRoundtripDe2000.toFixed(4), 8),
        pad(c.neutralGrayMaxChroma.toFixed(5), 8),
        pad(c.lut33VsExactDe2000.toFixed(3), 8),
        pad(c.lut65VsExactDe2000.toFixed(3), 8),
        pad(c.lut33ShadowP95De2000.toFixed(2), 10),
        pad(c.lut65ShadowP95De2000.toFixed(2), 10),
        c.passed ? 'PASS' : 'FAIL',
      ].join(' | ')
    );
  }
  console.log('\n' + suite.lut33Vs65Summary);

  // Proof on real DJI D-Log M frame: 65³ CST modular vs exact Master LUT (comparing 33³ CST vs 65³ CST!)
  const videoPath = 'F:\\IG\\CAMPAMENTO\\SSS\\21 Nov 2026\\Video_1074804864_DJI_20261122104951_0226_D_MP4_291476578_42000_20261122104950_video_original.MP4';
  if (fs.existsSync(videoPath)) {
    const raw = decodeFrameRgba(videoPath, 480, 270, 21.0333);
    const in33 = compileInputCstLut3D('dlog_m', 33, null, 'dwg');
    const out33 = compileDwgToRec709Lut3D(33, false);
    const in65 = compileInputCstLut3D('dlog_m', 65, null, 'dwg');
    const out65 = compileDwgToRec709Lut3D(65, false);
    const direct65 = compileInputCstLut3D('dlog_m', 65, null, 'rec709');

    const exactBuf: RgbaBuffer = { data: applyLut3DToRgba(raw.data, direct65), width: 480, height: 270 };
    const mod33Buf: RgbaBuffer = {
      data: applyLut3DToRgba(applyLut3DToRgba(raw.data, in33), out33),
      width: 480,
      height: 270,
    };
    const mod65Buf: RgbaBuffer = {
      data: applyLut3DToRgba(applyLut3DToRgba(raw.data, in65), out65),
      width: 480,
      height: 270,
    };

    const rep33 = compareGradeSplitVsResolveFrames(exactBuf, mod33Buf);
    const rep65 = compareGradeSplitVsResolveFrames(exactBuf, mod65Buf);
    console.log('\n=== REAL DJI D-LOG M FRAME: 33³ CST vs 65³ CST (D-Log M -> DWG -> Rec.709) ===');
    console.log(`33³ CST Modular vs Exact -> ΔE2000 medio=${rep33.meanDeltaE2000} | p95=${rep33.p95DeltaE2000} | MAE RGB=${rep33.maeRgb.join('/')}`);
    console.log(`65³ CST Modular vs Exact -> ΔE2000 medio=${rep65.meanDeltaE2000} | p95=${rep65.p95DeltaE2000} | MAE RGB=${rep65.maeRgb.join('/')}`);
  }

  // Also verify live Resolve captured frame parity if present
  const resolvePng = 'C:\\Users\\SPARTAN PC\\.gemini\\antigravity\\brain\\158fcfd9-1f57-4b3a-86ff-f06ecddbb47c\\scratch\\resolve_parity\\resolve_live_frame.png';
  const masterLutPath = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT\\AUTOMATCH\\PG_D-LogM_Fuji_Film_3\\00_PG_D-LogM_Fuji_Film_3_Master_33cube.cube';
  if (fs.existsSync(resolvePng) && fs.existsSync(masterLutPath) && fs.existsSync(videoPath)) {
    const resBuf = decodeFrameRgba(resolvePng, 480, 270);
    const rawBuf = decodeFrameRgba(videoPath, 480, 270, 21.0333);
    const masterLut = parseCubeLutText(fs.readFileSync(masterLutPath, 'utf-8'), 'Master').lut;
    const gsBuf: RgbaBuffer = { data: applyLut3DToRgba(rawBuf.data, masterLut), width: 480, height: 270 };
    const parity = compareGradeSplitVsResolveFrames(gsBuf, resBuf);
    console.log('\n=== LIVE GRADESPLIT VISOR vs DAVINCI RESOLVE STUDIO 21.2 PARITY REPORT ===');
    console.log(`Verdict: ${parity.verdict} | ${parity.summary}`);
    console.log(`MAE RGB: ${parity.maeRgb.join(' / ')} | ΔL: ${parity.maeLuma} | BlkClip: ${parity.gsClipBlackPct}% vs ${parity.resolveClipBlackPct}% | WhtClip: ${parity.gsClipWhitePct}% vs ${parity.resolveClipWhitePct}%`);
    for (const p of parity.patches) {
      if (p.sampleCount > 0) {
        console.log(`  - ${pad(p.region, 20)} | GS=${p.gsRgb.join('/')} | Resolve=${p.resolveRgb.join('/')} | ΔL=${p.deltaL} | ΔE=${p.meanDeltaE2000}`);
      }
    }
  }

  if (!suite.allPassed) {
    process.exit(1);
  }
}

main();
