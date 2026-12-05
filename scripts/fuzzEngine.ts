// Edge-case fuzz for the colour engine: degenerate images must never produce NaN / out-of-range values or throw.
import { compileSemanticMatchLutFromRgba, applyLut3DToRgba, DEFAULT_LUT_SETTINGS, RgbaBuffer, parseCubeLutText } from '../src/engine/lutGenerator';
import { extractSceneProfilesFromRgba, rankReferenceBuffersForClip, compareLight } from '../src/engine/referenceMatcher';
import { applyPhotochemicalStagesRgb, DEFAULT_PHOTOCHEMICAL_LAB, rec709G24ToCineon } from '../src/engine/photochemicalEngine';
import { applyInputCstRgb, applyDwgToRec709Rgb, applyInputCstToDwgRgb, INPUT_COLOR_SPACES } from '../src/engine/colorSpaceEngine';
import { adviseNodeOrder } from '../src/engine/nodeOrderAdvisor';
import { lutContentTag } from '../src/engine/powerGradeEngine';
import { cameraBrandOf } from '../src/engine/batchMatcher';

let fail = 0;
const report = (name: string, ok: boolean, detail = '') => {
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};
const img = (w: number, h: number, fn: (x: number, y: number) => [number, number, number, number]): RgbaBuffer => {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(fn(x, y), (y * w + x) * 4);
  return { data: d, width: w, height: h };
};
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const cases: Record<string, RgbaBuffer> = {
  negro: img(64, 36, () => [0, 0, 0, 255]),
  blanco: img(64, 36, () => [255, 255, 255, 255]),
  rojo_puro: img(64, 36, () => [255, 0, 0, 255]),
  gris_medio: img(64, 36, () => [118, 118, 118, 255]),
  un_pixel: img(1, 1, () => [90, 140, 60, 255]),
  transparente: img(64, 36, () => [200, 120, 80, 0]),
  ruido: img(64, 36, () => [rnd() * 255, rnd() * 255, rnd() * 255, 255]),
  rampa: img(256, 4, (x) => [x, x, x, 255]),
};
const finite01 = (a: ArrayLike<number>, lo = 0, hi = 1) => {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i]) || a[i] < lo - 1e-6 || a[i] > hi + 1e-6) return `índice ${i} = ${a[i]}`;
  return '';
};

// 1. Semantic match LUT between every pair of degenerate images
for (const [sn, src] of Object.entries(cases)) {
  for (const [tn, tgt] of Object.entries(cases)) {
    try {
      const lut = compileSemanticMatchLutFromRgba(src, tgt, DEFAULT_LUT_SETTINGS, 17);
      const bad = finite01(lut.data);
      if (bad) report(`match LUT ${sn} → ${tn}`, false, bad);
    } catch (e) {
      report(`match LUT ${sn} → ${tn}`, false, `lanza: ${(e as Error).message}`);
    }
  }
}
report('match LUT: 64 pares de imágenes degeneradas sin NaN ni fuera de rango', fail === 0);

// 2. Applying a LUT keeps buffer size and alpha
{
  const lut = compileSemanticMatchLutFromRgba(cases.ruido, cases.rampa, DEFAULT_LUT_SETTINGS, 17);
  const out = applyLut3DToRgba(cases.transparente.data, lut);
  report('applyLut3DToRgba conserva tamaño', out.length === cases.transparente.data.length);
}

// 3. Scene / light profiles + ranking
for (const [n, b] of Object.entries(cases)) {
  try {
    const p = extractSceneProfilesFromRgba(b.data, b.width, b.height);
    const vals = [p.light.hardness, p.light.key, p.light.localContrast, p.light.span, p.light.lightB, p.light.fillB, p.sem.meanL, p.sem.meanC, ...p.sem.lQuantiles];
    const bad = vals.some((v) => !Number.isFinite(v));
    report(`perfil de escena/luz: ${n}`, !bad, bad ? JSON.stringify(vals) : '');
    const l = compareLight(p.light, p.light, p.sem.meanC, p.sem.meanC);
    if (!Number.isFinite(l.lightScore)) report(`compareLight ${n}`, false, String(l.lightScore));
  } catch (e) {
    report(`perfil de escena/luz: ${n}`, false, `lanza: ${(e as Error).message}`);
  }
}
try {
  const r = rankReferenceBuffersForClip(cases.negro, Object.entries(cases).map(([id, rgba]) => ({ id, name: id, rgba })));
  report('ranking con clip negro y referencias degeneradas', r.matches.every((m) => Number.isFinite(m.affinityPct)));
  const empty = rankReferenceBuffersForClip(cases.ruido, []);
  report('ranking sin referencias', empty.matches.length === 0);
} catch (e) {
  report('ranking', false, `lanza: ${(e as Error).message}`);
}

// 4. Colour-space transforms over the full cube, every input profile
for (const s of INPUT_COLOR_SPACES) {
  if (s.id === 'custom_cst_lut') continue;
  let bad = '';
  for (let i = 0; i <= 16 && !bad; i++) for (let j = 0; j <= 16 && !bad; j += 4) for (let k = 0; k <= 16 && !bad; k += 4) {
    const [r, g, b] = [i / 16, j / 16, k / 16];
    const a = applyInputCstRgb(r, g, b, s.id, null);
    const d = applyInputCstToDwgRgb(r, g, b, s.id, null);
    const o = applyDwgToRec709Rgb(d[0], d[1], d[2], false);
    if ([...a, ...d, ...o].some((v) => !Number.isFinite(v))) bad = `(${r},${g},${b}) → ${[...a, ...d, ...o].join(',')}`;
  }
  report(`CST finito: ${s.id}`, !bad, bad);
}

// 5. Photochemical stages, all on, extreme settings
{
  const lab = JSON.parse(JSON.stringify(DEFAULT_PHOTOCHEMICAL_LAB));
  for (const k of Object.keys(lab)) lab[k].enabled = true;
  lab.negative.pushPullEv = 2;
  lab.developer.contrast = 0.6;
  lab.print.exposure = 1;
  let bad = '';
  for (let i = 0; i <= 10 && !bad; i++) for (let j = 0; j <= 10 && !bad; j++) {
    const o = applyPhotochemicalStagesRgb(i / 10, j / 10, 1 - i / 10, lab);
    if (o.some((v) => !Number.isFinite(v) || v < 0 || v > 1)) bad = o.join(',');
  }
  report('fotoquímica extrema dentro de [0,1]', !bad, bad);
  report('Cineon finito en negro y valores negativos', [0, -0.1, 1, 1.5].every((v) => Number.isFinite(rec709G24ToCineon(v))));
}

// 6. Parsers and advisor with hostile input
const bad = [
  '',
  'LUT_3D_SIZE 0',
  'LUT_3D_SIZE 2\n0 0 0\n1 1 1\n',
  'LUT_3D_SIZE 2\n' + 'nan nan nan\n'.repeat(8),
  'LUT_3D_SIZE 99999\n0 0 0\n',
  'TITLE "x"\nLUT_3D_SIZE 2\n' + '0 0 0\n'.repeat(8) + 'garbage\n',
];
bad.forEach((t, i) => {
  try {
    const r = parseCubeLutText(t, 'x');
    const issue = finite01(r.lut.data);
    report(`.cube hostil #${i}`, !issue && r.lut.size >= 2, issue || `size ${r.lut.size}`);
  } catch {
    report(`.cube hostil #${i} rechazado`, true);
  }
});
try {
  adviseNodeOrder([]);
  adviseNodeOrder([{ index: 1, label: '', enabled: true, lut: '', tools: 'API_UNAVAILABLE', cdl: 'API_UNAVAILABLE' }]);
  report('asesor de nodos con entradas vacías', true);
} catch (e) {
  report('asesor de nodos con entradas vacías', false, (e as Error).message);
}

// 7. LUT folder tag: same content → same folder, any change → new folder
{
  const a = lutContentTag(['LUT_3D_SIZE 2\n0 0 0\n', 'x']);
  report('carpeta de LUT: misma huella con el mismo contenido', a === lutContentTag(['LUT_3D_SIZE 2\n0 0 0\n', 'x']) && /^[0-9a-f]{6}$/.test(a));
  report('carpeta de LUT: huella distinta si cambia un valor o el reparto', a !== lutContentTag(['LUT_3D_SIZE 2\n0 0 1\n', 'x']) && a !== lutContentTag(['LUT_3D_SIZE 2\n0 0 0\nx']));
}

// 8. Camera brand in names (PowerGrade suggestions must not cross brands)
{
  const cases: Array<[string, string | null]> = [
    ['F:\\IG\\Video_1074803968_DJI_20261121184629_0212_D.MP4', 'dji'],
    ['G:\\UMA\\CLIP\\C3082.MP4', null],
    ['SONY', 'sony'],
    ['A7 IV SLog3', 'sony'],
    ['EDICION MIA 3', null],
    ['REF_12_4d8349b98a7e', null],
    ['FILMY REC709', null],
  ];
  const bad = cases.filter(([t, b]) => cameraBrandOf(t) !== b).map(([t, b]) => `${t} → ${cameraBrandOf(t)} (esperado ${b})`);
  report('marca de cámara en nombres', bad.length === 0, bad.join('; '));
}

console.log(fail ? `\n${fail} FALLO(S)` : '\nTODO EL FUZZ PASÓ');
if (fail) process.exit(1);
