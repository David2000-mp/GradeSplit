// Self-check: fast .cube parser must equal the reference (regex-per-line) parser on real LUTs, and be faster.
import fs from 'node:fs';
import path from 'node:path';
import { parseCubeLutText } from '../src/engine/lutGenerator';

function referenceParse(text: string) {
  const values: number[] = [];
  let size = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^TITLE\s+/i.test(line)) continue;
    if (/^LUT_3D_SIZE\s+/i.test(line)) { size = parseInt(line.split(/\s+/)[1], 10) || 0; continue; }
    if (/^(LUT_1D_SIZE|DOMAIN_MIN|DOMAIN_MAX|LUT_3D_INPUT_RANGE)/i.test(line)) continue;
    const p = line.split(/\s+/);
    if (p.length >= 3) {
      const [r, g, b] = p.slice(0, 3).map(parseFloat);
      if (![r, g, b].some(Number.isNaN)) values.push(...[r, g, b].map((v) => Math.max(0, Math.min(1, v))));
    }
  }
  return { size, values };
}

const ROOT = 'C:/ProgramData/Blackmagic Design/DaVinci Resolve/Support/LUT';
const files = [
  'Film Looks/Rec709 Kodak 2383 D60.cube',
  'VFX IO/Linear to Cineon Log.cube',
  'AUTOMATCH/PG_D-LogM_Fuji_Film_3/05_OUTPUT_CST.cube',
  ...fs.readdirSync(path.join(ROOT, 'AUTOMATCH'), { recursive: true }).map(String).filter((f) => f.endsWith('.cube')).slice(0, 4).map((f) => 'AUTOMATCH/' + f.split(path.sep).join('/')),
];
let fail = 0;
for (const rel of files) {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
  const t0 = performance.now();
  const ref = referenceParse(text);
  const t1 = performance.now();
  let fast: ReturnType<typeof parseCubeLutText> | null = null;
  try { fast = parseCubeLutText(text, rel); } catch { /* 1D LUTs are rejected by design */ }
  const t2 = performance.now();
  const is1D = /LUT_1D_SIZE/i.test(text) && !/LUT_3D_SIZE/i.test(text);
  if (!fast) { const ok1 = is1D; if (!ok1) fail++; console.log(`${ok1 ? 'OK  ' : 'FAIL'} ${rel} rechazada (${is1D ? 'LUT 1D' : 'inesperado'})`); continue; }
  if (is1D) { fail++; console.log(`FAIL ${rel} LUT 1D aceptada como 3D`); continue; }
  const n = fast.lut.data.length;
  let diff = 0;
  for (let i = 0; i < n; i++) diff = Math.max(diff, Math.abs(fast.lut.data[i] - Math.fround(ref.values[i])));
  const ok = diff === 0 && fast.lut.size === ref.size;
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${rel} size=${fast.lut.size} maxDiff=${diff} ref=${(t1 - t0).toFixed(0)}ms fast=${(t2 - t1).toFixed(0)}ms`);
}
let threw = false;
try { parseCubeLutText('TITLE "x"\nLUT_3D_SIZE 2\n0 0 0\n', 'bad'); } catch { threw = true; }
console.log(threw ? 'OK   invalid file rejected' : 'FAIL invalid file accepted');
if (fail || !threw) process.exit(1);
