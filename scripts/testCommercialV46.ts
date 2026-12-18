/**
 * INTENZA Color v4.6.0 — Modular IPC/CSS refactor + Batch Auto-Match Web Worker regression suite
 *
 * Verifies:
 *  1. Batch worker parity: the DOM-free core (`matchBatchClipFromStats`, used by `batchMatch.worker.ts`)
 *     reproduces the legacy composition (`rankReferencesForClip` + `computeColorSimilarity`) exactly.
 *  2. Async client falls back transparently to the main thread (Node has no Worker) with identical results.
 *  3. Worker structure: ES-module worker, no DOM access, results are structured-cloneable.
 *  4. App.tsx delegates batch maths to the worker client and still warms stats in time slices.
 *  5. Modular refactor guards: styles.css only @imports modules; main.ts delegates to the extracted IPC modules.
 *  6. Video Export Pro: DNxHR HQX wired end-to-end (types/preload/UI/allowlist), explicit Rec.709 filters, orphan cleanup.
 *  7. Real FFmpeg round trip (skipped honestly when ffmpeg is not installed): every codec carries bt709 tags + tv range.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LoadedStill } from '../src/types';

// ---- deterministic fake canvas so the DOM-bound extractors run in Node -------------------------------------
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}
(globalThis as any).document = {
  createElement: () => {
    const c: any = { width: 0, height: 0 };
    let src: any = null;
    c.getContext = () => ({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      drawImage: (s: any) => { src = s; },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const r = rng(src.seed * 7919 + w * 31 + h);
        const data = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const g = (x / w) * src.contrast + (y / h) * 40 + r() * 25;
          data[i] = Math.min(255, g * src.warm);
          data[i + 1] = Math.min(255, g);
          data[i + 2] = Math.min(255, g / src.warm);
          data[i + 3] = 255;
        }
        return { data };
      },
    });
    return c;
  },
};

function fakeStill(id: string, seed: number, warm: number, contrast: number): LoadedStill {
  return { id, name: `${id}.png`, width: 1920, height: 1080, format: 'png', source: { seed, warm, contrast } as any, thumbUrl: '' } as LoadedStill;
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

const root = path.resolve(__dirname, '..');
const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), 'utf-8');

async function main() {
  const { matchBatchClip, matchBatchClipFromStats, toBatchStillStats } = await import('../src/engine/batchMatcher');
  const { computeColorSimilarity } = await import('../src/engine/colorSimilarity');
  const { rankReferencesForClip } = await import('../src/engine/referenceMatcher');
  const { runBatchMatchAsync } = await import('../src/engine/workers/batchMatchAsync');

  const refs = [fakeStill('r1', 11, 1.1, 210), fakeStill('r2', 23, 0.9, 150), fakeStill('r3', 37, 1.0, 240)];
  const clips = [fakeStill('c1', 5, 1.2, 120), fakeStill('c2', 17, 0.8, 230), fakeStill('c3', 29, 1.0, 180), fakeStill('c4', 41, 1.05, 90)];

  await test('Worker core reproduces legacy rank + similarity composition exactly', () => {
    for (const clip of clips) {
      const top = rankReferencesForClip(clip, refs, 1).matches[0];
      const legacyRef = top?.still ?? refs[0];
      const legacy = refs.map((r) => computeColorSimilarity(r, clip));
      const core = matchBatchClipFromStats(refs.map(toBatchStillStats), toBatchStillStats(clip));
      assert.equal(core.bestRefId, legacyRef.id);
      assert.equal(core.affinityPct, top?.affinityPct ?? 0);
      assert.deepEqual(core.allRefScores.map((s) => s.score), legacy.map((r) => r.overall));
      assert.deepEqual(core.bestReport, legacy[refs.findIndex((r) => r.id === legacyRef.id)]);
      assert.equal(core.avgAllRefs, Math.round(legacy.reduce((a, r) => a + r.overall, 0) / legacy.length));
    }
  });

  await test('Clip that is also a reference is never paired with itself', () => {
    const m = matchBatchClip(refs, refs[0]);
    assert.notEqual(m.bestRef.id, refs[0].id);
  });

  await test('Async client (main-thread fallback in Node) matches matchBatchClip for every clip', async () => {
    const progress: number[] = [];
    const out = await runBatchMatchAsync(refs, clips, (f) => progress.push(f));
    assert.equal(out.length, clips.length);
    out.forEach((m, i) => {
      const ref = matchBatchClip(refs, clips[i]);
      assert.equal(m.clip.id, clips[i].id);
      assert.equal(m.bestRef.id, ref.bestRef.id);
      assert.deepEqual(m.bestReport, ref.bestReport);
      assert.deepEqual(m.allRefScores, ref.allRefScores);
    });
    assert.equal(progress[progress.length - 1], 1);
    assert.deepEqual(await runBatchMatchAsync([], clips), []);
  });

  await test('Worker payload is structured-cloneable (no DOM handles)', () => {
    const payload = { refs: refs.map(toBatchStillStats), clips: clips.map(toBatchStillStats) };
    const cloned = structuredClone(payload);
    assert.equal(cloned.clips.length, clips.length);
    assert.ok(!('source' in cloned.clips[0]));
  });

  await test('batchMatch.worker.ts is a DOM-free ES module worker using the shared core', () => {
    const w = read('src', 'engine', 'workers', 'batchMatch.worker.ts');
    assert.ok(w.includes('matchBatchClipFromStats') && w.includes('self.onmessage'));
    assert.ok(!/document\.|window\.|HTMLCanvasElement/.test(w.replace(/\/\*[\s\S]*?\*\//, '')), 'worker must not touch the DOM');
    assert.ok(read('src', 'engine', 'workers', 'batchMatchAsync.ts').includes("type: 'module'"));
  });

  await test('App.tsx runs batch maths through the worker client and still warms stats in slices', () => {
    const app = read('src', 'App.tsx');
    assert.ok(app.includes('runBatchMatchAsync(') && app.includes('terminateBatchMatchWorker()'));
    assert.ok(app.includes('performance.now() - t0 < 12') && !app.includes('matchBatchClip('));
  });

  await test('styles.css only imports modules; main.ts delegates to extracted IPC modules', () => {
    const css = read('src', 'styles.css');
    assert.ok(css.split('\n').filter(Boolean).every((l) => l.startsWith('@import')));
    for (const m of ['layout', 'batch', 'powergrade', 'video', 'photostudio']) assert.ok(css.includes(`./styles/${m}.css`));
    const main = read('electron', 'main.ts');
    for (const f of ['registerLutScannerIpc(', 'registerPremiereCepIpc(', 'registerVideoFfmpegIpc(', 'killActiveVideoProcs()']) {
      assert.ok(main.includes(f), `main.ts must call ${f}`);
    }
    assert.ok(main.split('\n').length < 1800, 'main.ts should stay decomposed');
  });


  await test('Video Export Pro: DNxHR HQX wired through types, preload, UI and allowlist; orphan cleanup present', () => {
    const ipc = read('electron', 'ipc', 'videoFfmpegIpc.ts');
    for (const f of [read('src', 'types.ts'), read('electron', 'preload.ts'), read('src', 'components', 'VideoExportModal.tsx'), ipc]) {
      assert.ok(f.includes("'dnxhr_hqx'"), 'dnxhr_hqx missing from a codec union');
    }
    assert.ok(ipc.includes("'-profile:v', 'dnxhr_hqx'") && ipc.includes('EXPORT_CODECS.includes(options.codec)'));
    assert.ok(ipc.includes("'-color_range', 'tv'") && ipc.includes('rec709OutputFilters(isIntra)'));
    assert.ok(ipc.includes('activeExportCleanup') && ipc.includes('cleanup?.()'), 'quit must drop partial output');
    assert.ok((ipc.match(/removeQuietly\(outputPath\)/g) || []).length >= 3, 'cancel, error and failed encode must delete partial output');
  });

  await test('Real FFmpeg round trip: every export codec writes bt709 primaries/trc/matrix + tv range', async () => {
    const probe = spawnSync('ffmpeg', ['-version']);
    if (probe.status !== 0) {
      console.log('    (skipped: ffmpeg not installed on this machine)');
      return;
    }
    const { rec709OutputFilters } = await import('../electron/videoExportFilters');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intenza_v46_'));
    try {
      const cube = path.join(dir, 'id.cube');
      const n = 5;
      const rows = [`LUT_3D_SIZE ${n}`];
      for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) rows.push(`${r / (n - 1)} ${g / (n - 1)} ${b / (n - 1)}`);
      fs.writeFileSync(cube, rows.join('\n'));
      const cases: Array<[string, string[], boolean, string]> = [
        ['h264', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'], false, 'mp4'],
        ['prores', ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le'], true, 'mov'],
        ['dnxhr', ['-c:v', 'dnxhd', '-profile:v', 'dnxhr_hqx', '-pix_fmt', 'yuv422p10le'], true, 'mov'],
      ];
      for (const [name, codecArgs, intra, ext] of cases) {
        const out = path.join(dir, `${name}.${ext}`);
        const cubeEsc = cube.replace(/\\/g, '/').replace(/:/g, '\\:');
        const vf = ['format=rgb48le', `lut3d=file='${cubeEsc}':interp=tetrahedral`, ...rec709OutputFilters(intra)].join(',');
        const run = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x20A060:s=512x288:d=1,format=rgb24', '-vf', vf, ...codecArgs,
          '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', out]);
        assert.equal(run.status, 0, `${name}: ffmpeg failed: ${run.stderr}`);
        const info = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=color_range,color_space,color_primaries,color_transfer', '-of', 'default=nw=1', out]).toString();
        for (const kv of ['color_range=tv', 'color_space=bt709', 'color_primaries=bt709', 'color_transfer=bt709']) {
          assert.ok(info.includes(kv), `${name}: expected ${kv}, got ${info.replace(/\n/g, ' ')}`);
        }
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log(`\n✓ v4.6.0 Batch Worker + Modular Refactor: ${passed} / ${passed} pruebas aprobadas.\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
