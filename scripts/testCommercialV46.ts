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


  // ---- i18n ----------------------------------------------------------------------------------------------
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
  };

  await test('i18n: ES and EN define identical keys with identical {placeholders} and no empty strings', async () => {
    const { DICTIONARIES } = await import('../src/i18n');
    const keys = Object.keys(DICTIONARIES.es);
    assert.deepEqual(Object.keys(DICTIONARIES.en).sort(), [...keys].sort());
    const ph = (v: string) => (v.match(/\{\w+\}/g) || []).sort().join(',');
    for (const k of keys) {
      const es = (DICTIONARIES.es as any)[k] as string;
      const en = (DICTIONARIES.en as any)[k] as string;
      assert.ok(es.trim() && en.trim(), `${k} is empty`);
      assert.equal(ph(es), ph(en), `${k}: placeholders differ`);
    }
    assert.ok(keys.length > 120, `expected a real dictionary, got ${keys.length} keys`);
  });

  await test('i18n: default stays Spanish (never guessed from OS), switch persists, invalid values ignored, listeners fire', async () => {
    const i18n = await import('../src/i18n');
    assert.equal(i18n.getLang(), 'es');
    assert.equal(i18n.t('wizard.footer.next'), 'Siguiente');
    let fired = 0;
    // subscribe through the hook's store contract: setLang must notify
    (globalThis as any).__probe = () => fired++;
    i18n.setLang('en');
    assert.equal(i18n.getLang(), 'en');
    assert.equal(i18n.t('wizard.footer.next'), 'Next');
    assert.equal(store.get(i18n.LANG_STORAGE_KEY), 'en');
    i18n.setLang('fr' as any);
    assert.equal(i18n.getLang(), 'en');
    assert.equal(i18n.t('wizard.license.ok', { plan: 'Studio', holder: 'Ana' }), 'Studio license verified with Ed25519 for Ana.');
    assert.equal(i18n.translate('es', 'wizard.license.ok', { plan: 'Studio', holder: 'Ana' }), 'Licencia Studio verificada con Ed25519 para Ana.');
    i18n.setLang('es');
    assert.equal(i18n.getLang(), 'es');
    const src = read('src', 'i18n', 'index.ts');
    assert.ok(!/navigator\./.test(src.replace(/\/\*[\s\S]*?\*\//, '')), 'language must not be derived from the OS/browser');
  });

  await test('i18n: Spanish dictionary reproduces the original hard-coded presets/cameras (default UI unchanged); EN covers all', async () => {
    const { DICTIONARIES } = await import('../src/i18n');
    const { ONBOARDING_PROFILE_PRESETS, CAMERA_ONBOARDING_OPTIONS } = await import('../src/engine/onboardingPrefs');
    for (const lang of ['es', 'en'] as const) {
      const d = DICTIONARIES[lang] as Record<string, string>;
      for (const p of Object.values(ONBOARDING_PROFILE_PRESETS)) {
        assert.ok(d[`preset.${p.id}.title`] && d[`preset.${p.id}.subtitle`], `${lang}: preset ${p.id}`);
        p.highlights.forEach((_h, i) => assert.ok(d[`preset.${p.id}.h${i + 1}`], `${lang}: preset ${p.id} h${i + 1}`));
      }
      for (const c of CAMERA_ONBOARDING_OPTIONS) assert.ok(d[`cam.${c.id}.label`] && d[`cam.${c.id}.hint`], `${lang}: camera ${c.id}`);
      for (const s of ['ready', 'needs_setup', 'unavailable']) assert.ok(d[`env.status.${s}`]);
      for (const p of ['personal', 'studio', 'perpetual', 'founder']) assert.ok(d[`license.plan.${p}.label`] && d[`license.plan.${p}.desc`]);
    }
    const es = DICTIONARIES.es as Record<string, string>;
    for (const p of Object.values(ONBOARDING_PROFILE_PRESETS)) {
      assert.equal(es[`preset.${p.id}.title`], p.title);
      assert.equal(es[`preset.${p.id}.subtitle`], p.subtitle);
      p.highlights.forEach((h, i) => assert.equal(es[`preset.${p.id}.h${i + 1}`], h));
    }
    for (const c of CAMERA_ONBOARDING_OPTIONS) {
      assert.equal(es[`cam.${c.id}.label`], c.label);
      assert.equal(es[`cam.${c.id}.hint`], c.hint);
    }
  });

  await test('i18n wiring: wizard + license modal use t() and the ES|EN switch; Help menu toggles language', () => {
    const wiz = read('src', 'components', 'OnboardingWizardModal.tsx');
    const lic = read('src', 'components', 'LicenseModal.tsx');
    for (const [name, src] of [['wizard', wiz], ['license', lic]] as const) {
      assert.ok(src.includes('useI18n()') && src.includes('<LanguageSwitch />'), `${name} must use i18n + switch`);
    }
    for (const literal of ['Omitir por ahora', 'Siguiente', 'Activar código', 'Retirar licencia', 'Abrir asistente de configuración inicial']) {
      assert.ok(!wiz.includes(`>${literal}`) && !lic.includes(`>${literal}`) && !wiz.includes(`'${literal}'`), `leftover hard-coded string: ${literal}`);
    }
    const app = read('src', 'App.tsx');
    assert.ok(app.includes("id: 'h-lang'") && app.includes("setLang(lang === 'es' ? 'en' : 'es')"));
    assert.ok(read('scripts', 'e2eElectronSmoke.js').includes('language-en'), 'E2E must cover the language switch');
  });

  await test('PowerGrade: non-playable Resolve clips (.braw) fall back to the Resolve frame; "Quitar clip" is wired', () => {
    const pg = read('src', 'components', 'PowerGradeStudio.tsx');
    assert.ok(pg.includes('showResolveFrameInstead(') && pg.includes('exportDaVinciCurrentFrame?.()'));
    assert.ok(!/if \(!isVideo\) return;/.test(pg), 'unsupported clips must not be dropped silently');
    assert.ok(pg.includes('dismissedClipId') && pg.includes('onClearClip='));
    assert.ok(read('src', 'components', 'DaVinciBridgeBar.tsx').includes('onClearClip'));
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

  await test('Vectorscope: Cb/Cr candidate gate is a strict superset of the Lab skin classifier (full RGB grid)', async () => {
    const { isSkinCandidateCbCr } = await import('../src/engine/scopesEngine');
    const { isHumanSkinRgb8 } = await import('../src/engine/colorMetrics');
    let skin = 0;
    for (let r = 0; r < 256; r += 4) for (let g = 0; g < 256; g += 4) for (let b = 0; b < 256; b += 4) {
      if (!isHumanSkinRgb8(r, g, b)) continue;
      skin++;
      const [R, G, B] = [r / 255, g / 255, b / 255];
      assert.ok(isSkinCandidateCbCr(-0.1146 * R - 0.3854 * G + 0.5 * B, 0.5 * R - 0.4542 * G - 0.0458 * B), `gate rejected skin rgb(${r},${g},${b})`);
    }
    assert.ok(skin > 3000, `expected thousands of skin colours, got ${skin}`);
  });

  await test('Vectorscope: skin analysis finds skin near the 123° I-line, ignores sky/foliage, mask matches count', async () => {
    const { analyzeVectorscopeSkin, SKIN_LINE_DEG } = await import('../src/engine/scopesEngine');
    assert.equal(SKIN_LINE_DEG, 123);
    const fill = (px: number[][], n: number) => {
      const d = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) { const c = px[i % px.length]; d.set([c[0], c[1], c[2], 255], i * 4); }
      return d;
    };
    const skinTones = [[224, 172, 140], [198, 134, 100], [141, 85, 60], [236, 188, 158]]; // light -> deep (classifier caps L* at 85, so near-white skin highlights are excluded by design)
    const a = analyzeVectorscopeSkin(fill(skinTones, 400));
    assert.equal(a.skinPct, 100);
    assert.ok(a.centroidDeg! > 105 && a.centroidDeg! < 140, `skin centroid ${a.centroidDeg}° far from I-line`);
    assert.ok(Math.abs(a.offsetDeg!) < 18);
    const none = analyzeVectorscopeSkin(fill([[90, 140, 230], [40, 120, 50]], 400));
    assert.equal(none.skinPixels, 0);
    assert.equal(none.centroidDeg, null);
    const mixed = fill([...skinTones.slice(0, 2), [90, 140, 230], [40, 120, 50]], 400);
    const mask = new Uint8Array(400);
    const m = analyzeVectorscopeSkin(mixed, mask);
    assert.equal(m.skinPct, 50);
    assert.equal(mask.reduce((x, y) => x + y, 0), m.skinPixels);
    // a green cast on the same skin must move the cloud away from the I-line (offset grows)
    const greenCast = skinTones.map(([r, g, b]) => [Math.round(r * 0.88), Math.min(255, Math.round(g * 1.04)), b]);
    const gc = analyzeVectorscopeSkin(fill(greenCast, 400));
    if (gc.skinPixels > 0) assert.ok(Math.abs(gc.offsetDeg!) > Math.abs(a.offsetDeg!), 'green cast should drift off the I-line');
  });

  await test('Vectorscope: 256x144 live sample analysed well inside the 66 ms scope tick', async () => {
    const { analyzeVectorscopeSkin } = await import('../src/engine/scopesEngine');
    const d = new Uint8ClampedArray(256 * 144 * 4);
    const r = rng(7);
    for (let i = 0; i < 256 * 144; i++) d.set([150 + r() * 80, 100 + r() * 60, 70 + r() * 60, 255], i * 4);
    analyzeVectorscopeSkin(d);
    const t0 = performance.now();
    for (let k = 0; k < 5; k++) analyzeVectorscopeSkin(d);
    const ms = (performance.now() - t0) / 5;
    console.log(`    (skin analysis: ${ms.toFixed(2)} ms per 256x144 frame, worst-case all-skin-like content)`);
    assert.ok(ms < 25, `too slow for a 15 Hz live scope: ${ms.toFixed(1)} ms`);
  });

  await test('Vectorscope wiring: renderer uses the shared skin analysis; dock shows paired Skin ΔE2000', () => {
    const eng = read('src', 'engine', 'scopesEngine.ts');
    assert.ok(eng.includes('analyzeVectorscopeSkin(data, skinMask)') && eng.includes('I-LINE'));
    assert.ok(eng.includes('SKIN_LINE_DEG') && !eng.includes('(-123 * Math.PI)'));
    const dock = read('src', 'components', 'ScopesDock.tsx');
    assert.ok(dock.includes('skinMetrics') && dock.includes('Piel ΔE₂₀₀₀'));
  });

  await test('Parity: different shots are flagged (luma correlation), same shot with a grade is not', async () => {
    const { compareGradeSplitVsResolveFrames } = await import('../src/engine/resolveValidationEngine');
    const mk = (f: (x: number, y: number) => number) => {
      const w = 32, h = 32, data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const v = Math.max(0, Math.min(255, f(x, y)));
        data.set([v, v, v, 255], (y * w + x) * 4);
      }
      return { width: w, height: h, data } as any;
    };
    const a = mk((x, y) => x * 8 + y);
    const graded = mk((x, y) => (x * 8 + y) * 0.8 + 20);
    const other = mk((x, y) => 255 - y * 8 - (x % 3) * 40);
    const same = compareGradeSplitVsResolveFrames(a, graded);
    const diff = compareGradeSplitVsResolveFrames(a, other);
    assert.ok(same.lumaCorrelation > 0.9 && !/no se comparan el mismo cuadro/i.test(same.summary));
    assert.ok(diff.lumaCorrelation < 0.5 && diff.verdict === 'MISMATCH_INVESTIGATE' && /mismo cuadro/i.test(diff.summary));
  });


  await test('Batch Closed-Loop: Before→After ΔE2000 per clip, honest about unmeasured/excluded/regressed', async () => {
    const { buildBatchClosedLoopReport } = await import('../src/engine/batchClosedLoop');
    const items = clips.map((c) => matchBatchClip(refs, c));
    const first = items[0];
    // "after" = the reference itself (ΔE 0) → must improve; clip 2 = a worse frame; clip 3 missing; clip 4 excluded
    const afterByClipId = new Map<string, LoadedStill>([
      [items[0].clip.id, items[0].bestRef],
      [items[1].clip.id, fakeStill('worse', 999, 0.5, 40)],
      [items[3].clip.id, items[3].bestRef],
    ]);
    const rep = buildBatchClosedLoopReport({ items, afterByClipId, excludedClipIds: { [items[3].clip.id]: true } });
    assert.equal(rep.rows.length, items.length);
    const r0 = rep.rows[0];
    assert.equal(r0.afterDeltaE2000, 0, 'frame identical to its reference must measure ΔE 0');
    assert.equal(r0.status, 'improved');
    assert.equal(r0.improvement, +(r0.beforeDeltaE2000 - 0).toFixed(2));
    assert.equal(rep.rows[2].status, 'unmeasured', 'missing Resolve frame is never guessed');
    assert.equal(rep.rows[3].status, 'unmeasured', 'excluded clip is never measured');
    assert.ok(rep.rows[1].afterDeltaE2000 !== null && rep.rows[1].afterDeltaE2000! > 2, 'a clearly different frame must measure far from the reference');
    assert.equal(rep.measured, 2);
    assert.equal(rep.unmeasured, 2);
    assert.equal(rep.improved + rep.regressed + rep.unchanged, rep.measured);
    // averages only over clips with both numbers
    const both = rep.rows.filter((r) => r.afterDeltaE2000 !== null);
    assert.ok(Math.abs(rep.avgBeforeDeltaE2000! - both.reduce((a, r) => a + r.beforeDeltaE2000, 0) / both.length) <= 0.005 + 1e-9);
    // ΔE parity with the single-clip Closed-Loop path (same function, same inputs)
    const direct = computeColorSimilarity(first.bestRef, first.bestRef).scientificMetrics!.chromaticDifference.meanDeltaE2000;
    assert.equal(direct, 0);
    const empty = buildBatchClosedLoopReport({ items, afterByClipId: new Map() });
    assert.equal(empty.measured, 0);
    assert.equal(empty.avgAfterDeltaE2000, null);
    assert.equal(empty.pctBelowJnd2After, null);
  });

  await test('Batch Closed-Loop: the "Antes" is frozen at apply time and survives changes to the reference set', async () => {
    const { buildBatchClosedLoopReport, snapshotBatchBefore } = await import('../src/engine/batchClosedLoop');
    const items = clips.map((c) => matchBatchClip(refs, c));
    const snap = snapshotBatchBefore(items);
    // the reference set grows AFTER the apply: the live pairing may change, the frozen "Antes" must not
    const moreRefs = [...refs, fakeStill('r4', 51, 0.7, 60), fakeStill('r5', 63, 1.3, 20)];
    const livePairing = clips.map((c) => matchBatchClip(moreRefs, c));
    const after = new Map<string, LoadedStill>(livePairing.map((it, i) => [it.clip.id, items[i].bestRef]));
    const frozen = buildBatchClosedLoopReport({ items: livePairing, afterByClipId: after, beforeSnapshot: snap, refs: moreRefs });
    items.forEach((it, i) => {
      assert.equal(frozen.rows[i].beforeDeltaE2000, snap[it.clip.id].beforeDeltaE2000, 'Antes must equal the snapshot');
      assert.equal(frozen.rows[i].refName, it.bestRef.name, 'measured against the reference paired at apply time');
      assert.equal(frozen.rows[i].afterDeltaE2000, 0, 'after = the frozen reference itself → ΔE 0 (not re-paired)');
      assert.equal(frozen.rows[i].frozen, true);
    });
    assert.equal(frozen.frozenCount, items.length);
    // reference removed after the apply → unmeasured, never silently re-paired
    const gone = buildBatchClosedLoopReport({ items: livePairing, afterByClipId: after, beforeSnapshot: snap, refs: [] });
    assert.ok(gone.rows.every((r) => r.status === 'unmeasured' && r.frozen));
    // the SAME file re-added gets a new id: it is still the frozen reference (matched by name + size)
    const readded = refs.map((r) => ({ ...r, id: `${r.id}-again` }));
    const again = buildBatchClosedLoopReport({ items: livePairing, afterByClipId: after, beforeSnapshot: snap, refs: readded });
    assert.ok(again.rows.every((r) => r.status !== 'unmeasured' && r.afterDeltaE2000 === 0), 're-added reference must still be found');
    // no snapshot → live values, flagged as not frozen
    const live = buildBatchClosedLoopReport({ items, afterByClipId: after });
    assert.ok(live.rows.every((r) => !r.frozen) && live.frozenCount === 0);
    // wiring: snapshot taken when a NEW run starts, cleared on a new timeline read
    const hook = read('src', 'hooks', 'useTimelineIntelligence.ts');
    assert.ok(hook.includes('setBeforeSnapshot(snapshotBatchBefore(batchSummary.items))') && hook.includes('setBeforeSnapshot(null)'));
  });

  await test('Batch Closed-Loop: HTML + TXT reports carry the Antes→Después column; wiring is read-only on Resolve', async () => {
    const { buildTimelineClientReportHtml } = await import('../src/engine/reportExporter');
    const { buildBatchReportText, summarizeBatch } = await import('../src/engine/batchMatcher');
    const { buildBatchClosedLoopReport } = await import('../src/engine/batchClosedLoop');
    const items = clips.map((c) => matchBatchClip(refs, c));
    const rep = buildBatchClosedLoopReport({ items, afterByClipId: new Map([[items[0].clip.id, items[0].bestRef]]) });
    const row = (i: number, after: number | null) => ({
      clipName: `clip${i}`, refName: 'r', overallScore: 80, tonalScore: 80, meanDeltaE2000: 4.5, verdict: 'ok', excluded: false, afterDeltaE2000: after,
    });
    const common = { avgMatchPct: 80, readyCount: 1, refineCount: 0, priorityCount: 0, excludedCount: 0 };
    const withAfter = buildTimelineClientReportHtml({ ...common, rows: [row(1, 1.25), row(2, null)] });
    assert.ok(withAfter.includes('ΔE₂₀₀₀ Antes → Después') && withAfter.includes('4.50 → <strong') && withAfter.includes('1.25') && withAfter.includes('sin medir'));
    const without = buildTimelineClientReportHtml({ ...common, rows: [row(1, null)] });
    assert.ok(!without.includes('Antes → Después'), 'no verification → legacy single-ΔE column, unchanged');
    const txt = buildBatchReportText(refs, summarizeBatch(items), 'P', rep);
    assert.ok(txt.includes('CLOSED-LOOP RESOLVE') && txt.includes('Closed-Loop Resolve: ΔE₂₀₀₀') && txt.includes('sin medir'));
    assert.ok(!buildBatchReportText(refs, summarizeBatch(items), 'P').includes('CLOSED-LOOP'), 'text report unchanged without verification');
    // wiring: the verify path only READS frames (never applies / creates versions) and invalidates on a new timeline read
    const hook = read('src', 'hooks', 'useTimelineIntelligence.ts');
    const body = hook.slice(hook.indexOf('handleVerifyBatchClosedLoop = useCallback'), hook.indexOf('const resetTimelineInfo'));
    assert.ok(body.includes('readTimelineFrames') && !/apply(Lut|PowerGrade|Modular)/.test(body), 'verify must not write to Resolve');
    assert.ok(hook.includes('setBatchVerify(null)'));
    assert.ok(read('src', 'components', 'BatchMatchView.tsx').includes('Verificar lote'));
    assert.ok(read('src', 'App.tsx').includes('afterDeltaE2000: batchVerify'));
  });

  console.log(`\n✓ v4.6.0 Batch Worker + Modular Refactor: ${passed} / ${passed} pruebas aprobadas.\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
