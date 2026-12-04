import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  measureGradedMetrics,
  runSevenSceneColorRegression,
} from '../src/engine/colorRegressionSuite';
import {
  applyLut3DToRgba,
  compileLegacyLabMatchLutFromRgba,
  compileSemanticMatchLutFromRgba,
  DEFAULT_LUT_SETTINGS,
  LutMatchSettings,
  RgbaBuffer,
} from '../src/engine/lutGenerator';
import { DEFAULT_CHROMATIC_SEPARATION } from '../src/engine/semanticColorEngine';

function decodeImageRgba(imgPath: string, w: number, h: number): RgbaBuffer {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      imgPath,
      '-vf',
      `scale=${w}:${h}:flags=lanczos`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { maxBuffer: w * h * 4 + 1024 * 1024 }
  );
  return { data: new Uint8ClampedArray(buf.buffer, buf.byteOffset, buf.byteLength), width: w, height: h };
}

function encodeRgbaToPng(rgba: RgbaBuffer, outPath: string): void {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${rgba.width}x${rgba.height}`,
      '-i',
      'pipe:0',
      outPath,
    ],
    { input: Buffer.from(rgba.data.buffer, rgba.data.byteOffset, rgba.data.byteLength) }
  );
}

function pad(s: string, len: number): string {
  return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function fmtOpt(v: number | null, suffix = ''): string {
  return v === null ? '  n/a  ' : `${v.toFixed(1)}${suffix}`;
}

function main(): void {
  console.log('==========================================================================================');
  console.log(' GRADESPLIT COLOR FIDELITY REGRESSION BENCHMARK (7 SCENES: LEGACY LAB vs SEMANTIC OKLCh)');
  console.log('==========================================================================================\n');

  const { allPassed, results } = runSevenSceneColorRegression();

  console.log(
    [
      pad('SCENE', 15),
      pad('ENG', 8),
      pad('ShWarmB', 9),
      pad('ShCrush', 8),
      pad('VegHue°', 8),
      pad('SkinΔ°', 8),
      pad('SkinCx', 7),
      pad('NeuWash', 8),
      pad('Clip%', 7),
      pad('SatX', 6),
      pad('ΔE_Ref', 7),
      'STATUS',
    ].join(' | ')
  );
  console.log('-'.repeat(118));

  for (const r of results) {
    const printRow = (eng: string, m: typeof r.legacy, status: string) => {
      console.log(
        [
          pad(eng === 'LEGACY' ? r.sceneId : '', 15),
          pad(eng, 8),
          pad(m.shadowWarmB.toFixed(4), 9),
          pad(m.shadowCrushDeltaL.toFixed(4), 8),
          pad(fmtOpt(m.vegHueDeg, '°'), 8),
          pad(fmtOpt(m.skinHueShiftDeg, '°'), 8),
          pad(m.skinChromaRatio === null ? 'n/a' : `${m.skinChromaRatio.toFixed(2)}x`, 7),
          pad(m.neutralWashC === null ? 'n/a' : m.neutralWashC.toFixed(4), 8),
          pad(`${m.highlightClipPct.toFixed(1)}%`, 7),
          pad(`${m.globalChromaRatio.toFixed(2)}x`, 6),
          pad(m.meanDeltaE2000ToRef.toFixed(2), 7),
          status,
        ].join(' | ')
      );
    };
    printRow('LEGACY', r.legacy, 'baseline');
    const failedChecks = Object.entries(r.checks)
      .filter(([, ok]) => !ok)
      .map(([k]) => k);
    printRow('OKLCh', r.semantic, r.passed ? 'PASS' : `FAIL (${failedChecks.join(',')})`);
    console.log('-'.repeat(118));
  }

  console.log(`\n7-SCENE REGRESSION SUMMARY: ${allPassed ? 'ALL 7 SCENES PASSED' : 'REGRESSION FAILURE DETECTED'}\n`);

  // =========================================================================
  // REAL VISUAL A/B TEST: User's Actual Forest (4 People) vs Best Reference
  // =========================================================================
  const rootDir = path.resolve(__dirname, '..');
  const realClip = path.join(rootDir, 'session_stills', 'tomas', '07_tronco_frente_4.jpg');
  const refsDir = path.join(rootDir, 'session_stills', 'referencias');
  const defaultRef = path.join(refsDir, 'REF_01_otono_parque.jpg');
  const availableRefs = fs.existsSync(refsDir)
    ? fs.readdirSync(refsDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort()
    : [];
  const realRef = fs.existsSync(defaultRef)
    ? defaultRef
    : availableRefs.length > 0
      ? path.join(refsDir, availableRefs[0])
      : '';
  const artifactDir =
    process.env.GRADESPLIT_TEST_OUT || path.join(rootDir, 'test_output', 'color_ab');
  const scratchDir = path.join(artifactDir, 'frames');
  fs.mkdirSync(scratchDir, { recursive: true });

  if (fs.existsSync(realClip) && fs.existsSync(realRef)) {
    const W = 640;
    const H = 360;
    const srcRgba = decodeImageRgba(realClip, W, H);
    const refRgba = decodeImageRgba(realRef, W, H);

    const matchSettings: LutMatchSettings = {
      ...DEFAULT_LUT_SETTINGS,
      strength: 0.85,
      lumaWeight: 0.65,
      colorMatrixWeight: 0.90,
      splitToneWeight: 0.85,
      hueTrimWeight: 0.75,
      skinProtection: 0.80,
      smoothPasses: 1,
      cubeSize: 33,
      chromaticSeparation: DEFAULT_CHROMATIC_SEPARATION,
    };

    const t0 = Date.now();
    const legacyLut = compileLegacyLabMatchLutFromRgba(srcRgba, [refRgba], matchSettings, 33);
    const tLegacy = Date.now() - t0;

    const t1 = Date.now();
    const semanticLut = compileSemanticMatchLutFromRgba(srcRgba, refRgba, matchSettings, 33);
    const tSemantic = Date.now() - t1;

    const legacyOut: RgbaBuffer = {
      data: applyLut3DToRgba(srcRgba.data, legacyLut),
      width: W,
      height: H,
    };
    const semanticOut: RgbaBuffer = {
      data: applyLut3DToRgba(srcRgba.data, semanticLut),
      width: W,
      height: H,
    };

    const mLegacy = measureGradedMetrics(srcRgba, refRgba, legacyOut);
    const mSemantic = measureGradedMetrics(srcRgba, refRgba, semanticOut);

    console.log('==========================================================================================');
    console.log(' REAL FOREST PHOTO TEST: 07_tronco_frente_4.jpg vs REF_01_otono_parque.jpg (640x360, 33³)');
    console.log('==========================================================================================');
    console.log(`Compile time -> Legacy Lab: ${tLegacy}ms | Semantic OKLCh: ${tSemantic}ms`);
    console.log('LEGACY LAB   :', JSON.stringify(mLegacy));
    console.log('SEMANTIC OKLCh:', JSON.stringify(mSemantic));

    const pOrig = path.join(scratchDir, '01_orig.png');
    const pRef = path.join(scratchDir, '02_ref.png');
    const pLeg = path.join(scratchDir, '03_legacy.png');
    const pSem = path.join(scratchDir, '04_semantic.png');
    encodeRgbaToPng(srcRgba, pOrig);
    encodeRgbaToPng(refRgba, pRef);
    encodeRgbaToPng(legacyOut, pLeg);
    encodeRgbaToPng(semanticOut, pSem);

    // Build crisp 2x2 labeled comparison grid in artifacts directory (explicit Windows TTF font)
    const outGrid = path.join(artifactDir, 'forest_ab_comparison.png');
    const fontOpt = `fontfile='C\\:/Windows/Fonts/arial.ttf'`;
    const filter = [
      `[0:v]drawbox=x=0:y=0:w=iw:h=30:color=black@0.72:t=fill,drawtext=${fontOpt}:text='1. ORIGINAL (07_tronco_frente_4)':x=12:y=7:fontsize=16:fontcolor=white[v0]`,
      `[1:v]drawbox=x=0:y=0:w=iw:h=30:color=black@0.72:t=fill,drawtext=${fontOpt}:text='2. REFERENCIA (REF_01_otono_parque)':x=12:y=7:fontsize=16:fontcolor=white[v1]`,
      `[2:v]drawbox=x=0:y=0:w=iw:h=30:color=black@0.72:t=fill,drawtext=${fontOpt}:text='3. MOTOR ANTERIOR (CIE Lab MKL)':x=12:y=7:fontsize=16:fontcolor=#ff9b70[v2]`,
      `[3:v]drawbox=x=0:y=0:w=iw:h=30:color=black@0.72:t=fill,drawtext=${fontOpt}:text='4. MOTOR NUEVO (Semantico OKLab/OKLCh)':x=12:y=7:fontsize=16:fontcolor=#7ef2a6[v3]`,
      `[v0][v1]hstack=inputs=2[top]`,
      `[v2][v3]hstack=inputs=2[bot]`,
      `[top][bot]vstack=inputs=2[out]`,
    ].join(';');

    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-i',
      pOrig,
      '-i',
      pRef,
      '-i',
      pLeg,
      '-i',
      pSem,
      '-filter_complex',
      filter,
      '-map',
      '[out]',
      outGrid,
    ]);
    console.log(`\nVisual A/B grid exported -> ${outGrid}`);
  }

  if (!allPassed) {
    process.exit(1);
  }
}

main();
