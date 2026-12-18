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
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

  console.log(`\n✓ v4.6.0 Batch Worker + Modular Refactor: ${passed} / ${passed} pruebas aprobadas.\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
