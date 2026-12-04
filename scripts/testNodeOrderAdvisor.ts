// Self-check for the read-only node-order advisor (real UMA C3070 tree + synthetic bad orders).
import { adviseNodeOrder, AdvisorNodeInput } from '../src/engine/nodeOrderAdvisor';

const neutral = { NodeIndex: 1, Slope: '1.000000 1.000000 1.000000', Offset: '0.000000 0.000000 0.000000', Power: '1.000000 1.000000 1.000000', Saturation: 1 };
const n = (index: number, label: string, tools: string[] = [], lut = '', enabled = true): AdvisorNodeInput => ({ index, label, enabled, lut, tools, cdl: neutral });
let fail = 0;
const check = (name: string, ok: boolean) => {
  if (!ok) fail++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
};

// 1. Real tree read from Resolve on G:/UMA/CLIP/C3070 (Versión 1)
const uma = adviseNodeOrder([
  n(1, 'conv.', ['OFX: Cambio del espacio cromático', 'Curvas personalizadas']),
  n(2, 'exp.', ['Curvas personalizadas', 'HDR']),
  n(3, 'wb.'),
  n(4, 'conv.', ['OFX: Cambio del espacio cromático', 'Curvas personalizadas']),
  n(5, 'filmkid-lab'),
  n(6, 'filmkid-print'),
  n(7, 'split'),
]);
console.log('UMA roles:', uma.nodes.map((x) => `${x.label}=${x.role}`).join(' · '));
console.log('UMA issues:', uma.issues.map((i) => `[${i.severity}] ${i.text}`).join('\n            '));
check('UMA: input CST then output CST', uma.nodes[0].role === 'input_cst' && uma.nodes[3].role === 'output_cst');
check('UMA: empty print node flagged', uma.issues.some((i) => /filmkid-print/.test(i.text) && /LUT de copia/.test(i.text)));

// 2. Bad order: grain first, WB after output, print LUT without Cineon step
const bad = adviseNodeOrder([
  n(1, 'GRAIN', ['OFX: Film Grain']),
  n(2, 'CST IN', ['OFX: Color Space Transform']),
  n(3, 'EXP'),
  n(4, 'CST OUT', ['OFX: Color Space Transform']),
  n(5, 'WB', [], '', true),
  n(6, 'PRINT', [], 'Film Looks/Rec709 Kodak 2383 D60.cube'),
]);
bad.nodes[4].empty = false; // pretend WB has a correction (CDL not neutral in real life)
const bad2 = adviseNodeOrder(bad.nodes.map((x, i) => (i === 4 ? { ...x, cdl: { ...neutral, Offset: '0.01 0 -0.01' } } : x)));
console.log('BAD order:', bad2.recommended.join(' → '));
console.log('BAD issues:', bad2.issues.map((i) => `[${i.severity}] ${i.text}`).join('\n            '));
check('BAD: grain moved to the end', bad2.recommended[bad2.recommended.length - 1] === 1);
check('BAD: WB recommended before CST OUT', bad2.recommended.indexOf(5) < bad2.recommended.indexOf(4));
check('BAD: WB after output flagged', bad2.issues.some((i) => i.severity === 'alta' && /"WB"/.test(i.text)));
check('BAD: print LUT needs Cineon', bad2.issues.some((i) => /Cineon/.test(i.text)));

// 3. Good FILMY-like order stays put (halation log/linear sandwich at the end)
const good = adviseNodeOrder([
  n(1, 'NR', ['Noise Reduction']),
  n(2, 'INPUT', ['OFX: Color Space Transform']),
  n(3, 'EXP'),
  n(4, 'WB'),
  n(5, 'SKIN'),
  n(6, 'LOOK ADJ'),
  n(7, 'CST OUT', ['OFX: Color Space Transform']),
  n(8, 'LINEAR', ['OFX: Color Space Transform']),
  n(9, 'HALATION', ['OFX: Halation']),
  n(10, 'LOG', ['OFX: Color Space Transform']),
  n(11, 'GRAIN', ['OFX: Film Grain']),
]);
check('GOOD: already optimal', good.alreadyOptimal);
check('GOOD: no high-severity issues', !good.issues.some((i) => i.severity === 'alta'));

// 4. GradeSplit 13-node layout (LUTs in a folder named after a 3513 look, Windows paths) + user nodes
const gsLabels = ['01_INPUT_CST', '02_EXPOSURE', '03_WHITE_BALANCE', '04_PRIMARY_CORRECTION', '05_OUTPUT_CST', '06_FILM_NEGATIVE', '07_FILM_DEVELOPER', '08_FILM_COMPRESSION', '09_PRINT_FILM', '10_CMY_COLOR_HEAD', '11_LOOK_ADJUSTMENTS', '12_SECONDARY_CORRECTIONS', '13_OPTICAL_EFFECTS'];
const gsNodes = gsLabels.map((l, i) => n(i + 1, l, [], i === 12 ? '' : `AUTOMATCH\\PG_D-LogM_Fuji_Eterna_3513\\${l}.cube`));
const withUser = [...gsNodes.slice(0, 5), n(14, 'PIEL'), ...gsNodes.slice(5), n(15, '', ['OFX: Film Grain'])];
const gs = adviseNodeOrder(withUser);
console.log('GS order:', gs.recommended.join(' → '));
console.log('GS issues:', gs.issues.map((i) => `[${i.severity}] ${i.text}`).join('\n            '));
check('GS: 01_INPUT_CST stays first', gs.recommended[0] === 1);
check('GS: GradeSplit 13-node order preserved', gsLabels.every((_, i) => i === 0 || gs.recommended.indexOf(i + 1) > gs.recommended.indexOf(i)));
check('GS: no Cineon warnings from folder names', !gs.issues.some((i) => /Cineon/.test(i.text)));
check('GS: PIEL (secondary) suggested before 05_OUTPUT_CST', gs.recommended.indexOf(14) < gs.recommended.indexOf(5));
check('GS: unnamed node gets a readable name', !gs.issues.some((i) => /""/.test(i.text)));
check('GS: only the user node is marked as moved (minimal moves)', gs.moves.length === 1 && gs.moves[0].index === 14);
console.log('GS moves:', gs.moves.map((m) => m.label).join(', '));

// 5. Unnamed nodes with only curves must not be moved (could be primary contrast or look)
const curves = adviseNodeOrder([...gsNodes.slice(0, 2), n(20, '', ['Curvas personalizadas']), ...gsNodes.slice(2)]);
check('CURVES: unnamed curve node is not moved', !curves.moves.some((m) => m.index === 20) && curves.moves.length === 0);

if (fail) process.exit(1);
console.log('\nALL NODE-ORDER CHECKS PASSED');
