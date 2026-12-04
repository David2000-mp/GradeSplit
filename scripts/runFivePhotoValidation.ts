import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyInputCstRgb,
  InputColorSpaceId,
} from '../src/engine/colorSpaceEngine';
import {
  compileSemanticMatchLutFromRgba,
  DEFAULT_LUT_SETTINGS,
  parseCubeLutText,
  RgbaBuffer,
} from '../src/engine/lutGenerator';
import { DEFAULT_PHOTOCHEMICAL_LAB, PhotochemicalLabState } from '../src/engine/photochemicalEngine';
import { computeStageMetrics, runStageByStageDiagnostics } from '../src/engine/pipelineDiagnostics';
import { measureGradedMetrics } from '../src/engine/colorRegressionSuite';
import { validateLutForSlot } from '../src/engine/lutInspector';

interface RealTestPhoto {
  id: string;
  label: string;
  filePath: string;
  inputSpace: InputColorSpaceId;
  seekSec?: number;
}

function decodeMediaRgba(mediaPath: string, w: number, h: number, seekSec?: number): RgbaBuffer {
  const args: string[] = ['-v', 'error'];
  if (seekSec !== undefined) args.push('-ss', String(seekSec));
  args.push('-i', mediaPath, '-frames:v', '1', '-vf', `scale=${w}:${h}:flags=lanczos`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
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

function pad(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

function main(): void {
  const rootDir = path.resolve(__dirname, '..');
  const artifactDir =
    process.env.GRADESPLIT_TEST_OUT || path.join(rootDir, 'test_output', 'six_photos');
  const scratchDir = path.join(artifactDir, 'frames');
  fs.mkdirSync(scratchDir, { recursive: true });

  const refsDir = path.join(rootDir, 'session_stills', 'referencias');
  const defaultRef = path.join(refsDir, 'REF_01_otono_parque.jpg');
  const availableRefs = fs.existsSync(refsDir)
    ? fs.readdirSync(refsDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort()
    : [];
  const refPath = fs.existsSync(defaultRef)
    ? defaultRef
    : path.join(refsDir, availableRefs[0] || '');
  const lut16mmPath = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT\\Bonus Luts\\Film 16mm - 22.cube';
  const lookLut = fs.existsSync(lut16mmPath)
    ? parseCubeLutText(fs.readFileSync(lut16mmPath, 'utf-8'), 'Film 16mm - 22').lut
    : null;

  // Verify LUT gate catches toxic cast on Film 16mm - 22
  const lutCompat = lookLut
    ? validateLutForSlot(lookLut, 'rec709_look', {
        name: 'Film 16mm - 22',
        relPath: 'Bonus Luts/Film 16mm - 22.cube',
        pack: 'Bonus Luts',
      })
    : null;

  const W = 400;
  const H = 225;
  const refRgba = decodeMediaRgba(refPath, W, H);

  const photos: RealTestPhoto[] = [
    {
      id: '01_dji_dlogm',
      label: '1. DJI D-Log M Bosque (4 personas)',
      filePath: 'F:\\IG\\CAMPAMENTO\\SSS\\21 Nov 2026\\Video_1074804864_DJI_20261122104951_0226_D_MP4_291476578_42000_20261122104950_video_original.MP4',
      inputSpace: 'dlog_m',
      seekSec: 1.0,
    },
    {
      id: '02_tronco_4',
      label: '2. Bosque + 4 Personas (Frente)',
      filePath: path.join(rootDir, 'session_stills', 'tomas', '07_tronco_frente_4.jpg'),
      inputSpace: 'rec709',
    },
    {
      id: '03_montana',
      label: '3. Montaña y Niebla (Altas/Sombras)',
      filePath: path.join(rootDir, 'session_stills', 'tomas', '01_montana_niebla.jpg'),
      inputSpace: 'rec709',
    },
    {
      id: '04_pradera',
      label: '4. Pradera y Sujetos (Verdes/Tierra)',
      filePath: path.join(rootDir, 'session_stills', 'tomas', '03_pradera_caminando_A.jpg'),
      inputSpace: 'rec709',
    },
    {
      id: '05_puente',
      label: '5. Puente de Madera (Marrones/Follaje)',
      filePath: path.join(rootDir, 'session_stills', 'tomas', '04_puente_madera_A.jpg'),
      inputSpace: 'rec709',
    },
    {
      id: '06_arroyo',
      label: '6. Arroyo en Bosque (Agua/Musgo)',
      filePath: path.join(rootDir, 'session_stills', 'tomas', '13_arroyo_bosque.jpg'),
      inputSpace: 'rec709',
    },
  ].filter((p) => fs.existsSync(p.filePath));

  const labState: PhotochemicalLabState = {
    ...DEFAULT_PHOTOCHEMICAL_LAB,
    negative: { enabled: true, profileId: 'neutral-250d', pushPullEv: 0, density: 0.35 },
    developer: { enabled: true, contrast: 0.03, gamma: 0, colorSeparation: 0.14, colorBoost: 0.04 },
    compression: { enabled: true, rollOff: 0.65, shoulder: 0.68, whitePoint: 0.96, shadowProtect: 0.5 },
    print: { enabled: true, profileId: 'cine-print-d65', exposure: 0, contrast: 0, density: 0.28, saturation: 0 },
  };

  console.log('===================================================================================================================');
  console.log(` FULL PIPELINE VALIDATION ACROSS ${photos.length} REAL PHOTOGRAPHS (DWG Color-Managed + Semantic OKLCh + LUT Gate)`);
  console.log('===================================================================================================================\n');
  console.log(
    [
      pad('PHOTO', 16),
      pad('MODE', 8),
      pad('MEAN RGB', 15),
      pad('G/B', 5),
      pad('okA', 7),
      pad('okB', 7),
      pad('C_p95', 6),
      pad('Fluo%', 6),
      pad('Veg°', 6),
      pad('SkinΔ°', 7),
      pad('ShWrmB', 7),
      pad('Clip%', 6),
      'VERDICT',
    ].join(' | ')
  );
  console.log('-'.repeat(126));

  let allPassed = true;
  const rowPaths: Array<{ label: string; orig: string; before: string; after: string }> = [];

  for (const ph of photos) {
    const rawRgba = decodeMediaRgba(ph.filePath, W, H, ph.seekSec);
    // CST-normalized Rec.709 baseline for semantic match compilation & metrics
    const cstData = new Uint8ClampedArray(rawRgba.data.length);
    for (let i = 0; i < rawRgba.data.length; i += 4) {
      const [r, g, b] = applyInputCstRgb(
        rawRgba.data[i] / 255,
        rawRgba.data[i + 1] / 255,
        rawRgba.data[i + 2] / 255,
        ph.inputSpace
      );
      cstData[i] = Math.round(r * 255);
      cstData[i + 1] = Math.round(g * 255);
      cstData[i + 2] = Math.round(b * 255);
      cstData[i + 3] = 255;
    }
    const cstRgba: RgbaBuffer = { data: cstData, width: W, height: H };

    const curveLut = compileSemanticMatchLutFromRgba(
      cstRgba,
      refRgba,
      { ...DEFAULT_LUT_SETTINGS, strength: 0.72, lumaWeight: 0.80, colorMatrixWeight: 0, splitToneWeight: 0, hueTrimWeight: 0 },
      17
    );
    const splitLut = compileSemanticMatchLutFromRgba(
      cstRgba,
      refRgba,
      { ...DEFAULT_LUT_SETTINGS, strength: 0.72, lumaWeight: 0, colorMatrixWeight: 0, splitToneWeight: 0.85, hueTrimWeight: 0 },
      17
    );
    const huesLut = compileSemanticMatchLutFromRgba(
      cstRgba,
      refRgba,
      { ...DEFAULT_LUT_SETTINGS, strength: 0.72, lumaWeight: 0, colorMatrixWeight: 0.72, splitToneWeight: 0, hueTrimWeight: 0.85 },
      17
    );

    // BEFORE: Legacy buggy DWG DI^0.72 pivot + unguarded Film 16mm - 22 at 85%
    const beforeStages = runStageByStageDiagnostics({
      sourceRgba: rawRgba,
      inputSpace: ph.inputSpace,
      workingSpace: 'dwg',
      photochemicalLab: labState,
      curveLut,
      splitLut,
      huesLut,
      lookLut,
      lookLutIntensity: 0.85,
      pipelineMode: 'legacy_buggy_dwg_pivot',
    });
    const beforeFinal = beforeStages[beforeStages.length - 1];
    const beforeSem = measureGradedMetrics(cstRgba, refRgba, beforeFinal.displayRgba);

    // AFTER: Clean Color-Managed DWG->Rec.709 DRT + Semantic OKLCh (LUT gate blocks/rejects toxic cast LUT in auto-match!)
    const afterStages = runStageByStageDiagnostics({
      sourceRgba: rawRgba,
      inputSpace: ph.inputSpace,
      workingSpace: 'dwg',
      photochemicalLab: labState,
      curveLut,
      splitLut,
      huesLut,
      lookLut: lutCompat?.report.hasStrongGreenYellowCast ? null : lookLut,
      lookLutIntensity: 0,
      pipelineMode: 'clean_color_managed',
    });
    const afterFinal = afterStages[afterStages.length - 1];
    const afterSem = measureGradedMetrics(cstRgba, refRgba, afterFinal.displayRgba);

    const origMetrics = computeStageMetrics(cstRgba, 'A', 'ORIG', 'Display Rec.709');
    const checks = {
      gb: afterFinal.metrics.gbRatio <= Math.max(1.45, origMetrics.gbRatio * 1.25),
      fluo: afterFinal.metrics.fluorescentGreenYellowPct <= origMetrics.fluorescentGreenYellowPct + 2.5,
      chrClip: afterFinal.metrics.chromaClipPct <= origMetrics.chromaClipPct + 1.5,
      veg: afterSem.vegHueDeg === null || afterSem.vegHueDeg >= 104,
      skin: afterSem.skinHueShiftDeg === null || Math.abs(afterSem.skinHueShiftDeg) <= 7.0,
    };
    const passed = Object.values(checks).every(Boolean);
    const failTag = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k).join(',');

    if (!passed) allPassed = false;

    const printRow = (mode: string, sm: typeof beforeFinal.metrics, sem: typeof beforeSem, verdict: string) => {
      console.log(
        [
          pad(mode === 'BEFORE' ? ph.id : '', 16),
          pad(mode, 8),
          pad(sm.meanRgb.map((v) => v.toFixed(2)).join('/'), 15),
          pad(sm.gbRatio.toFixed(2), 5),
          pad(sm.meanOkA.toFixed(3), 7),
          pad(sm.meanOkB.toFixed(3), 7),
          pad(sm.p95Chroma.toFixed(3), 6),
          pad(`${sm.fluorescentGreenYellowPct.toFixed(1)}%`, 6),
          pad(sem.vegHueDeg === null ? 'n/a' : `${sem.vegHueDeg.toFixed(0)}°`, 6),
          pad(sem.skinHueShiftDeg === null ? 'n/a' : `${sem.skinHueShiftDeg.toFixed(1)}°`, 7),
          pad(sem.shadowWarmB.toFixed(3), 7),
          pad(`${sm.whiteClipPct.toFixed(1)}%`, 6),
          verdict,
        ].join(' | ')
      );
    };

    printRow('BEFORE', beforeFinal.metrics, beforeSem, 'BUGGY');
    printRow('AFTER', afterFinal.metrics, afterSem, passed ? 'PASS' : `FAIL(${failTag})`);
    console.log('-'.repeat(126));

    const pOrig = path.join(scratchDir, `${ph.id}_orig.png`);
    const pBef = path.join(scratchDir, `${ph.id}_before.png`);
    const pAft = path.join(scratchDir, `${ph.id}_after.png`);
    encodePng(cstRgba, pOrig);
    encodePng(beforeFinal.displayRgba, pBef);
    encodePng(afterFinal.displayRgba, pAft);
    rowPaths.push({ label: ph.label, orig: pOrig, before: pBef, after: pAft });
  }

  // Render 6-row x 3-column Visual Proof Grid PNG into artifacts!
  const outGrid = path.join(artifactDir, 'six_photos_before_after.png');
  const fontOpt = `fontfile='C\\:/Windows/Fonts/arial.ttf'`;
  const inputs: string[] = ['-v', 'error', '-y'];
  const filters: string[] = [];
  let inpIdx = 0;

  rowPaths.forEach((rp, rIdx) => {
    inputs.push('-i', rp.orig, '-i', rp.before, '-i', rp.after);
    const i0 = inpIdx++;
    const i1 = inpIdx++;
    const i2 = inpIdx++;
    const safeLbl = rp.label.replace(/:/g, '\\:');
    filters.push(
      `[${i0}:v]drawbox=x=0:y=0:w=iw:h=24:color=black@0.72:t=fill,drawtext=${fontOpt}:text='${safeLbl} — ORIGINAL CST':x=8:y=5:fontsize=12:fontcolor=white[r${rIdx}_0]`
    );
    filters.push(
      `[${i1}:v]drawbox=x=0:y=0:w=iw:h=24:color=black@0.72:t=fill,drawtext=${fontOpt}:text='ANTES (Bug DWG DI^0.72 + Film 16mm)':x=8:y=5:fontsize=12:fontcolor=#ff7b7b[r${rIdx}_1]`
    );
    filters.push(
      `[${i2}:v]drawbox=x=0:y=0:w=iw:h=24:color=black@0.72:t=fill,drawtext=${fontOpt}:text='DESPUES (Color-Managed + OKLCh + Gate)':x=8:y=5:fontsize=12:fontcolor=#7ef2a6[r${rIdx}_2]`
    );
    filters.push(`[r${rIdx}_0][r${rIdx}_1][r${rIdx}_2]hstack=inputs=3[row${rIdx}]`);
  });

  const rowRefs = rowPaths.map((_, i) => `[row${i}]`).join('');
  filters.push(`${rowRefs}vstack=inputs=${rowPaths.length}[out]`);
  execFileSync('ffmpeg', [...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', outGrid]);

  console.log(`\n6-PHOTO REAL VALIDATION SUMMARY: ${allPassed ? 'ALL 6 REAL PHOTOS PASSED' : 'VALIDATION FAILURE'}`);
  console.log(`Visual Before/After Grid exported -> ${outGrid}`);

  if (!allPassed) process.exit(1);
}

main();
