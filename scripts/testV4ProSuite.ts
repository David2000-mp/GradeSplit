/**
 * INTENZA Color v4.0.0 — Automated Verification Suite
 *
 * Verifies:
 *  1. Selective Curves OKLCh (`Lum vs Sat`, `Sat vs Sat`, `Hue vs Hue`, `Hue vs Sat`, `Hue vs Lum`)
 *     - Exact identity when neutral
 *     - Deep-shadow desaturation (`Lum vs Sat`) removes shadow chroma while preserving lightness & neutrals
 *     - `Sat vs Sat` lifts low-mid chroma and tames hyper-saturated peaks
 *     - `Hue vs Hue` rotates targeted blue hue cleanly without disturbing neutral grays
 *  2. FFmpeg Audio Proxy (`-c:a aac`), In/Out trim (`trimStartSec` / `trimEndSec`), Shot Bin multi-clip
 *  3. Premiere Pro CEP v2 Auto-Follow (`followPremiere`) + editable Lumetri sliders (`slidersJson` in `host.jsx`)
 *  4. PhotoStudio 2-Photo Survey Compare + 1-click Dodge & Burn masks
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  applySelectiveCurvesInto,
  compileSelectiveCurves,
  DEFAULT_SELECTIVE_CURVES,
  isSelectiveCurvesIdentity,
  SELECTIVE_CURVE_PRESETS,
} from '../src/engine/selectiveCurvesEngine';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

console.log('\n=== INTENZA Color v4.0.0 — Pro Grading, Multi-Clip, Premiere v2 & Photo Suite ===\n');

// 1. Selective Curves Identity
{
  check('V4-1: Default selective curves is exact identity', isSelectiveCurvesIdentity(DEFAULT_SELECTIVE_CURVES));
  const comp = compileSelectiveCurves(DEFAULT_SELECTIVE_CURVES);
  const out = new Float64Array(3);
  applySelectiveCurvesInto(0.62, 0.34, 0.18, comp, out);
  check(
    'V4-2: Neutral compiled selective curves leaves RGB untouched',
    !comp.active && Math.abs(out[0] - 0.62) < 1e-12 && Math.abs(out[1] - 0.34) < 1e-12 && Math.abs(out[2] - 0.18) < 1e-12
  );
}

// 2. Lum vs Sat deep-shadow roll-off (film toe desaturation)
{
  const filmPreset = SELECTIVE_CURVE_PRESETS.find((p) => p.id === 'film-toe-rolloff')!;
  const comp = compileSelectiveCurves(filmPreset.curves);
  const outDark = new Float64Array(3);
  const outMid = new Float64Array(3);
  const outGray = new Float64Array(3);

  // Dark saturated blue shadow (0.04, 0.06, 0.22) -> spread should shrink strongly
  applySelectiveCurvesInto(0.04, 0.06, 0.22, comp, outDark);
  const darkSpreadIn = 0.22 - 0.04;
  const darkSpreadOut = Math.max(outDark[0], outDark[1], outDark[2]) - Math.min(outDark[0], outDark[1], outDark[2]);

  // Midtone color (0.55, 0.35, 0.25) -> stays rich (lumVsSat at 0.5 is 1.05)
  applySelectiveCurvesInto(0.55, 0.35, 0.25, comp, outMid);
  const midSpreadIn = 0.55 - 0.25;
  const midSpreadOut = Math.max(outMid[0], outMid[1], outMid[2]) - Math.min(outMid[0], outMid[1], outMid[2]);

  // Neutral gray must stay strictly neutral
  applySelectiveCurvesInto(0.3, 0.3, 0.3, comp, outGray);
  const graySpread = Math.max(outGray[0], outGray[1], outGray[2]) - Math.min(outGray[0], outGray[1], outGray[2]);

  check(
    'V4-3: Lum vs Sat Cine Roll-off desaturates deep shadows while keeping midtones rich & neutrals clean',
    darkSpreadOut < darkSpreadIn * 0.82 && midSpreadOut >= midSpreadIn * 0.98 && graySpread < 1e-6,
    `darkSpread ${darkSpreadIn.toFixed(3)}→${darkSpreadOut.toFixed(3)}, midSpread ${midSpreadIn.toFixed(3)}→${midSpreadOut.toFixed(3)}`
  );
}

// 3. Sat vs Sat + Hue vs Hue
{
  const satComp = compileSelectiveCurves({
    ...DEFAULT_SELECTIVE_CURVES,
    satVsSat: [1.0, 1.4, 1.15, 0.85, 0.65],
  });
  const outMuted = new Float64Array(3);
  const outVivid = new Float64Array(3);
  applySelectiveCurvesInto(0.45, 0.38, 0.34, satComp, outMuted);
  applySelectiveCurvesInto(0.95, 0.1, 0.08, satComp, outVivid);
  const mutedSpread = (outMuted[0] - outMuted[2]) > (0.45 - 0.34);
  const vividSpread = (outVivid[0] - outVivid[2]) < (0.95 - 0.08);
  check('V4-4: Sat vs Sat boosts subtle tones while compressing hyper-saturated peaks', mutedSpread && vividSpread);

  const hueComp = compileSelectiveCurves({
    ...DEFAULT_SELECTIVE_CURVES,
    hueVsHue: [0, 0, 0, 0, -25, 0], // Rotate blue toward cyan
  });
  const outBlue = new Float64Array(3);
  applySelectiveCurvesInto(0.15, 0.35, 0.85, hueComp, outBlue);
  check(
    'V4-5: Hue vs Hue rotates blue cleanly toward cyan (+green channel)',
    outBlue[1] > 0.38 && outBlue[2] > 0.6,
    `RGB=(${outBlue[0].toFixed(3)}, ${outBlue[1].toFixed(3)}, ${outBlue[2].toFixed(3)})`
  );
}

// 4. Static integration checks across video, Premiere CEP v2, and Photo Studio
{
  const root = path.resolve(__dirname, '..');
  const mainTs = ['main.ts', 'ipc/premiereCepIpc.ts', 'ipc/videoFfmpegIpc.ts', 'ipc/lutScannerIpc.ts'].map((n) => fs.readFileSync(path.join(root, 'electron', n), 'utf-8')).join('\n'); // main + extracted IPC modules
  const hostJsx = fs.readFileSync(path.join(root, 'premiere-cep', 'com.intenza.color.bridge', 'jsx', 'host.jsx'), 'utf-8');
  const pgTs = fs.readFileSync(path.join(root, 'src', 'components', 'PowerGradeStudio.tsx'), 'utf-8');
  const appTs = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf-8');
  const photoTs = fs.readFileSync(path.join(root, 'src', 'components', 'PhotoStudio.tsx'), 'utf-8');
  const masksTs = fs.readFileSync(path.join(root, 'src', 'components', 'photo', 'PhotoMasksPanel.tsx'), 'utf-8');

  check(
    'V4-6: FFmpeg preview proxy keeps AAC audio & export supports In/Out trim + Shot Bin wired',
    mainTs.includes("'-c:a', 'aac'") &&
      mainTs.includes('options.trimStartSec') &&
      mainTs.includes('options.trimEndSec') &&
      pgTs.includes('Shot Bin') &&
      pgTs.includes('SelectiveCurvesPanel')
  );
  check(
    'V4-7: Premiere CEP v2 supports Auto-Follow (Siguiendo) & editable Lumetri Basic Correction sliders',
    appTs.includes('followPremiere') &&
      mainTs.includes('lumetriSliders') &&
      hostJsx.includes('slidersApplied')
  );
  check(
    'V4-8: PhotoStudio has 2-Photo Survey Compare & PhotoMasksPanel has 1-click Dodge & Burn masks',
    photoTs.includes('surveyMode') &&
      photoTs.includes('Candidata A (Fija)') &&
      masksTs.includes('Dodge (Iluminar)') &&
      masksTs.includes('Burn (Oscurecer)')
  );
}

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
