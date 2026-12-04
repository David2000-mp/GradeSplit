/**
 * Read-only node-order advisor for a DaVinci Resolve grade.
 * Classifies each node (label + tools + LUT, the data the public API exposes) into a pipeline stage and
 * recommends a best-practice order. It never changes values or moves nodes: the colorist reorders by hand.
 * Limits: the API does not expose CST in/out parameters, curves, wheels or qualifier values, so a CST's
 * direction is inferred from its position and label.
 */

export interface AdvisorNodeInput {
  index: number;
  label: string;
  enabled: boolean;
  lut: string;
  tools: string[] | 'API_UNAVAILABLE';
  cdl: Record<string, unknown> | 'API_UNAVAILABLE';
}

export type NodeRole =
  | 'denoise'
  | 'input_cst'
  | 'primary'
  | 'secondary'
  | 'look'
  | 'output_cst'
  | 'print'
  | 'texture'
  | 'finishing'
  | 'unknown';

const RANK: Record<Exclude<NodeRole, 'unknown'>, number> = {
  denoise: 0,
  input_cst: 1,
  primary: 2,
  secondary: 3,
  look: 4,
  output_cst: 5,
  print: 6,
  texture: 7,
  finishing: 8,
};

export const ROLE_LABEL_ES: Record<NodeRole, string> = {
  denoise: 'Reducción de ruido',
  input_cst: 'Conversión de entrada',
  primary: 'Primarias (exposición / balance)',
  secondary: 'Secundarias (piel, cielo, ventanas)',
  look: 'Look',
  output_cst: 'Conversión de salida',
  print: 'Copia de película',
  texture: 'Textura (grano, halación, glow)',
  finishing: 'Acabado (gamut / legal)',
  unknown: 'Sin clasificar',
};

export interface AdvisorNode extends AdvisorNodeInput {
  role: NodeRole;
  empty: boolean;
  rank?: number; // explicit pipeline position (GradeSplit's own 13-node layout)
}

// GradeSplit's 13-node layout is deliberate (06..12 work display-referred after 05_OUTPUT_CST): keep it,
// and only advise on the nodes the colorist added around it.
const GS_LAYOUT: Record<string, [NodeRole, number]> = {
  '01_INPUT_CST': ['input_cst', 1],
  '02_EXPOSURE': ['primary', 2],
  '03_WHITE_BALANCE': ['primary', 2.1],
  '04_PRIMARY_CORRECTION': ['primary', 2.2],
  '05_OUTPUT_CST': ['output_cst', 5],
  '06_FILM_NEGATIVE': ['print', 6],
  '07_FILM_DEVELOPER': ['print', 6.1],
  '08_FILM_COMPRESSION': ['print', 6.2],
  '09_PRINT_FILM': ['print', 6.3],
  '10_CMY_COLOR_HEAD': ['print', 6.4],
  '11_LOOK_ADJUSTMENTS': ['print', 6.5],
  '12_SECONDARY_CORRECTIONS': ['print', 6.6],
  '13_OPTICAL_EFFECTS': ['texture', 7],
};

const nodeName = (n: AdvisorNodeInput) => (n.label.trim() ? `"${n.label.trim()}"` : `nodo ${n.index}`);
// classify LUTs by file name only: folder names like "PG_..._Eterna_3513/" are not print LUTs
const lutFile = (n: AdvisorNodeInput) => (n.lut || '').split(/[\\/]/).pop() || '';

export interface AdvisorIssue {
  severity: 'alta' | 'media' | 'info';
  text: string;
  nodes: number[];
}

export interface NodeOrderAdvice {
  nodes: AdvisorNode[];
  recommended: number[]; // node indices in recommended order
  moves: Array<{ index: number; label: string; from: number; to: number; reason: string; before?: string; after?: string }>;
  issues: AdvisorIssue[];
  alreadyOptimal: boolean;
}

const RE = {
  cstTool: /espacio crom|color ?space ?transform|colorspacetransform|cambio del espacio/i,
  nr: /noise ?reduction|reducci[oó]n de ruido|denoise|^nr\b|\bnr$/i,
  texture: /grain|grano|halation|halaci|glow|bloom|blur|desenfoque|sharpen|nitidez|dust|polvo|weave|scratch|flicker|film ?damage|aberra|lens|camera ?shake|breath/i,
  sandwich: /^(linear|lineal|lin|log)$/i,
  print: /2383|3513|2393|print|copia|filmkid ?16|film ?looks/i,
  finishing: /gamut ?limit|limitador|legaliz|soft ?clip|color ?compressor|colorcompressor/i,
  secondary: /skin|piel|sky|cielo|\bkey\b|qualif|calificador|hsl|window|ventana|mask|m[aá]scara|relight|hue ?v|blue|green|selector/i,
  primary: /^exp|expos|^wb|white ?bal|balance|^bal|offset|^con$|contrast|primar|lgg|lift|gain|gamma|cdl|tint|temp|hdr/i,
  look: /look|film|lab|dens|sat|color|split|tone|mix|curv|bleach|warm|spice|filmsub|adj|og\b|lut/i,
  conversionLut: /to ?rec ?\.?709|to[-_ ]?709|lc-?709|cine\+?709|709 ?type|log.*709|overlay/i,
  outputLabel: /out|salida|709|display|drt/i,
  inputLabel: /\bin\b|input|entrada|conv|log|idt/i,
};

function textOf(n: AdvisorNodeInput): string {
  const tools = Array.isArray(n.tools) ? n.tools.join(' ') : '';
  return `${n.label} ${tools} ${lutFile(n)}`;
}

function isNeutralCdl(cdl: AdvisorNodeInput['cdl']): boolean {
  if (cdl === 'API_UNAVAILABLE' || !cdl) return true;
  const num = (v: unknown) => String(v ?? '').trim().split(/\s+/).map(Number);
  const near = (a: number[], b: number) => a.every((x) => Number.isNaN(x) || Math.abs(x - b) < 1e-4);
  return near(num(cdl.Slope), 1) && near(num(cdl.Offset), 0) && near(num(cdl.Power), 1) && near(num(cdl.Saturation), 1);
}

export function classifyNodes(input: AdvisorNodeInput[]): AdvisorNode[] {
  let cstSeen = 0;
  return input.map((n) => {
    const tools = Array.isArray(n.tools) ? n.tools : [];
    const label = n.label.trim();
    const all = textOf(n);
    const hasCst = tools.some((t) => RE.cstTool.test(t));
    const empty = tools.length === 0 && !n.lut && isNeutralCdl(n.cdl);
    const lut = lutFile(n);
    const gs = GS_LAYOUT[label.toUpperCase()];
    if (gs) {
      if (gs[0] === 'input_cst' || gs[0] === 'output_cst') cstSeen++;
      return { ...n, role: gs[0], empty, rank: gs[1] };
    }
    let role: NodeRole = 'unknown';
    if (RE.nr.test(label) || tools.some((t) => RE.nr.test(t))) role = 'denoise';
    else if (hasCst && RE.sandwich.test(label)) role = 'texture'; // log<->linear sandwich around halation/glow
    else if (RE.finishing.test(all)) role = 'finishing';
    else if (RE.texture.test(all)) role = 'texture';
    else if (RE.print.test(label) || (lut && RE.print.test(lut) && !RE.conversionLut.test(lut))) role = 'print';
    else if (hasCst) {
      cstSeen++;
      if (RE.outputLabel.test(label) && !RE.inputLabel.test(label)) role = 'output_cst';
      else if (cstSeen === 1) role = 'input_cst';
      else role = 'output_cst';
    } else if (lut && RE.conversionLut.test(lut)) role = 'output_cst'; // Log -> Rec.709 LUT = conversion to display
    else if (RE.secondary.test(label)) role = 'secondary';
    else if (RE.primary.test(label) || tools.some((t) => /hdr|ruedas|wheels/i.test(t))) role = 'primary';
    // look by name or LUT only: an unnamed node with just curves could be primary contrast as well
    else if (RE.look.test(`${label} ${lut}`)) role = 'look';
    return { ...n, role, empty };
  });
}

export function adviseNodeOrder(input: AdvisorNodeInput[]): NodeOrderAdvice {
  const nodes = classifyNodes(input);
  // unknown nodes travel with the previous classified node, so nothing unclassified is moved blindly
  let lastRank = -1;
  const keyed = nodes.map((n, pos) => {
    if (n.role !== 'unknown') lastRank = n.rank ?? RANK[n.role];
    return { n, pos, rank: n.role === 'unknown' ? lastRank : n.rank ?? RANK[n.role] };
  });
  const sorted = [...keyed].sort((a, b) => a.rank - b.rank || a.pos - b.pos);
  const recommended = sorted.map((k) => k.n.index);

  // Minimal moves: nodes on a longest increasing run of original positions keep their relative order and
  // stay put; only the rest have to be dragged (otherwise every node behind a moved one looked "moved").
  const posSeq = sorted.map((k) => k.pos);
  const tails: number[] = [];
  const tailIdx: number[] = [];
  const prev: number[] = new Array(posSeq.length).fill(-1);
  posSeq.forEach((p, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < p) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = p;
    tailIdx[lo] = i;
    prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
  });
  const stays = new Set<number>();
  for (let i = tails.length ? tailIdx[tails.length - 1] : -1; i >= 0; i = prev[i]) stays.add(i);

  const moves = sorted
    .map((k, to) => ({ k, to }))
    .filter(({ to }) => !stays.has(to))
    .map(({ k, to }) => ({
      index: k.n.index,
      label: k.n.label || `Nodo ${k.n.index}`,
      from: k.pos + 1,
      to: to + 1,
      reason: `${ROLE_LABEL_ES[k.n.role]}: va ${to < k.pos ? 'antes' : 'después'} según el flujo entrada → corrección → look → salida → copia → textura`,
      // anchor the instruction on a node that stays put
      before: sorted.slice(to + 1).find((_, j) => stays.has(to + 1 + j))?.n.label || undefined,
      after: [...sorted.slice(0, to)].reverse().find((_, j) => stays.has(to - 1 - j))?.n.label || undefined,
    }));

  const issues: AdvisorIssue[] = [];
  const firstOut = nodes.findIndex((n) => n.role === 'output_cst');
  if (firstOut >= 0) {
    const late = nodes.filter((n, i) => i > firstOut && (n.role === 'primary' || n.role === 'secondary') && !n.empty && n.rank === undefined);
    if (late.length) {
      issues.push({
        severity: 'alta',
        text: `${late.map(nodeName).join(', ')} corrige después de la conversión de salida: trabaja sobre imagen ya en Rec.709 y pierde latitud. Muévelo antes de la conversión.`,
        nodes: late.map((n) => n.index),
      });
    }
  }
  const lastLookish = Math.max(...nodes.map((n, i) => (['look', 'output_cst', 'print'].includes(n.role) ? i : -1)));
  const earlyTexture = nodes.filter((n, i) => n.role === 'texture' && i < lastLookish && !RE.sandwich.test(n.label) && n.rank === undefined);
  if (earlyTexture.length) {
    issues.push({
      severity: 'media',
      text: `${earlyTexture.map(nodeName).join(', ')} (grano/halación/glow) está antes del look o la salida: el look lo recolorea. Ponlo al final.`,
      nodes: earlyTexture.map((n) => n.index),
    });
  }
  const nr = nodes.findIndex((n) => n.role === 'denoise');
  if (nr > 0) issues.push({ severity: 'media', text: `${nodeName(nodes[nr])} (reducción de ruido) rinde mejor en el primer nodo, antes de subir contraste o saturación.`, nodes: [nodes[nr].index] });

  for (const [i, n] of nodes.entries()) {
    if (n.role !== 'print' || n.rank !== undefined) continue; // GradeSplit's own film stages bake Cineon inside
    if (n.empty || (!n.lut && Array.isArray(n.tools) && n.tools.length === 0)) {
      issues.push({ severity: 'media', text: `${nodeName(n)} parece un nodo de copia de película pero no tiene LUT de copia cargado.`, nodes: [n.index] });
    } else if (/2383|3513|2393/.test(lutFile(n))) {
      const prev = nodes[i - 1];
      const prevIsCst = prev && Array.isArray(prev.tools) && prev.tools.some((t) => RE.cstTool.test(t));
      if (!prevIsCst && !/cineon/i.test(prev?.label ?? '')) {
        issues.push({ severity: 'alta', text: `La LUT de copia en ${nodeName(n)} espera entrada Cineon. Pon antes un CST a Cineon (Rec.709 2.4 → Cineon).`, nodes: [n.index] });
      }
    }
  }
  const convLuts = nodes.filter((n) => RE.conversionLut.test(lutFile(n)) && n.rank === undefined);
  const outCsts = nodes.filter((n) => n.role === 'output_cst' && !n.lut);
  if (convLuts.length && outCsts.length) {
    issues.push({ severity: 'alta', text: `Posible doble conversión a Rec.709: LUT "${lutFile(convLuts[0])}" y además un CST de salida. Deja solo una.`, nodes: [...convLuts, ...outCsts].map((n) => n.index) });
  }
  const empties = nodes.filter((n) => n.empty && n.enabled);
  if (empties.length) issues.push({ severity: 'info', text: `${empties.length} nodo(s) vacío(s): ${empties.map(nodeName).join(', ')}. Sin LUT ni herramientas detectables (si usaste ruedas primarias, la API de Resolve no las expone).`, nodes: empties.map((n) => n.index) });
  const off = nodes.filter((n) => !n.enabled);
  if (off.length) issues.push({ severity: 'info', text: `${off.length} nodo(s) apagado(s): ${off.map(nodeName).join(', ')}.`, nodes: off.map((n) => n.index) });

  return { nodes, recommended, moves, issues, alreadyOptimal: moves.length === 0 };
}
