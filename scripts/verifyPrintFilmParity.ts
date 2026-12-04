// Live parity: GradeSplit "real print" stage vs DaVinci Resolve doing the same chain with its own LUTs only
// (Gamma 2.4 to Linear -> Linear to Cineon Log -> Film Looks print LUT). Restores the clip's version at the end.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCubeLutText, RgbaBuffer } from '../src/engine/lutGenerator';
import { applyPhotochemicalStagesRgb, DEFAULT_PHOTOCHEMICAL_LAB, registerPrintFilmLut } from '../src/engine/photochemicalEngine';
import { PRINT_FILM_PROFILES } from '../src/engine/photochemicalProfiles';
import { sampleLut3DTetrahedral } from '../src/engine/colorSpaceEngine';
import { compareGradeSplitVsResolveFrames } from '../src/engine/resolveValidationEngine';

const RESOLVE_PY = 'C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\ResolvePython\\ResolvePython.exe';
const BRIDGE_PY = path.resolve(__dirname, '..', 'dist-electron', 'resolve_bridge.py');
const LUT_ROOT = 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\LUT';
const TEMPLATE_DRX = path.join(process.env.APPDATA || '', 'gradesplit', 'davinci_bridge', 'templates', 'gradesplit_13nodes_template.drx');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gs_print_'));
const W = 640;
const H = 360;

function runBridge(cmd: string, payload: Record<string, unknown>): any {
  const f = path.join(TMP, `req_${cmd}_${Date.now()}.json`);
  fs.writeFileSync(f, JSON.stringify(payload));
  const out = execFileSync(RESOLVE_PY, [BRIDGE_PY, '--cmd', cmd, '--payload', f], {
    encoding: 'utf-8',
    maxBuffer: 8 << 20,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      RESOLVE_SCRIPT_API: process.env.RESOLVE_SCRIPT_API || 'C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\Developer\\Scripting',
      RESOLVE_SCRIPT_LIB: process.env.RESOLVE_SCRIPT_LIB || 'C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\fusionscript.dll',
    },
  });
  const m = out.match(/__GS_JSON_BEGIN__\s*([\s\S]*?)\s*__GS_JSON_END__/);
  if (!m) throw new Error(`No JSON from bridge: ${out.slice(0, 300)}`);
  return JSON.parse(m[1]);
}

function decodePng(file: string): RgbaBuffer {
  const b = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${W}:${H}:flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { maxBuffer: W * H * 8 });
  return { data: new Uint8ClampedArray(b.buffer, b.byteOffset, b.byteLength), width: W, height: H };
}

function mapRgba(src: RgbaBuffer, fn: (r: number, g: number, b: number) => [number, number, number]): RgbaBuffer {
  const out = new Uint8ClampedArray(src.data.length);
  for (let i = 0; i < src.data.length; i += 4) {
    const [r, g, b] = fn(src.data[i] / 255, src.data[i + 1] / 255, src.data[i + 2] / 255);
    out[i] = Math.round(r * 255);
    out[i + 1] = Math.round(g * 255);
    out[i + 2] = Math.round(b * 255);
    out[i + 3] = 255;
  }
  return { data: out, width: W, height: H };
}

function bake(size: number, fn: (r: number, g: number, b: number) => [number, number, number]) {
  const data = new Float32Array(size ** 3 * 3);
  let p = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const o = fn(r / (size - 1), g / (size - 1), b / (size - 1));
    data[p++] = o[0];
    data[p++] = o[1];
    data[p++] = o[2];
  }
  return { size, data };
}

function report(title: string, gs: RgbaBuffer, res: RgbaBuffer): number {
  const rep = compareGradeSplitVsResolveFrames(gs, res);
  console.log(`\n--- ${title} ---\n${rep.verdict} | ${rep.summary}`);
  for (const p of rep.patches) if (p.sampleCount > 0) console.log(`  ${p.region.padEnd(20)} n=${String(p.sampleCount).padEnd(6)} GS=${p.gsRgb.join('/')} Res=${p.resolveRgb.join('/')} ΔE=${p.meanDeltaE2000}`);
  const m = rep.summary.match(/medio ([\d.]+)/);
  return m ? Number(m[1]) : 99;
}

function main(): void {
  const status = runBridge('status', { templateDrxPath: TEMPLATE_DRX });
  if (!status.connected) throw new Error(`Resolve no conectado: ${status.error}`);
  console.log(`Resolve ${status.version} | Clip: ${status.clipName} | Version: ${status.currentVersion}`);
  const original = status.currentVersion;
  // Standard GradeSplit labels: the bridge only verifies graphs it recognises as its own 13-node layout
  const LABELS = ['01_INPUT_CST', '02_EXPOSURE', '03_WHITE_BALANCE', '04_PRIMARY_CORRECTION', '05_OUTPUT_CST', '06_FILM_NEGATIVE', '07_FILM_DEVELOPER', '08_FILM_COMPRESSION', '09_PRINT_FILM', '10_CMY_COLOR_HEAD', '11_LOOK_ADJUSTMENTS', '12_SECONDARY_CORRECTIONS', '13_OPTICAL_EFFECTS'];
  const node = (index: number, lutRel?: string) =>
    lutRel
      ? { index, id: `n${index}`, label: LABELS[index - 1], color: 'Pink', kind: 'lut', enabled: true, lutRel }
      : { index, id: `n${index}`, label: LABELS[index - 1], color: '', kind: 'passthrough', enabled: false };

  let worst = 0;
  let testVersion = '';
  try {
    const apply = (nodes: unknown[]) => {
      // First call creates a fresh test version; later calls update only that one — never the artist's versions
      const r = runBridge('apply_grade', { mode: testVersion ? 'update_modular' : 'new_version_modular', gradeName: 'GS_PRINT_TEST', versionName: 'GS_PRINT_TEST', albumName: 'AUTOMATCH', nodes, templateDrxPath: TEMPLATE_DRX, savePowerGrade: false, protectOriginal: true });
      if (!r.ok) throw new Error(`apply_grade falló: ${r.error ?? r.bridgeState}`);
      if (!testVersion) {
        if (!r.activeVersion || r.activeVersion === original) throw new Error(`Abortado: no se creó versión de prueba (activa: ${r.activeVersion})`);
        testVersion = r.activeVersion;
      }
    };
    apply(Array.from({ length: 13 }, (_, i) => node(i + 1)));
    const bypass = decodePng(runBridge('export_current_frame', { outPath: path.join(TMP, 'bypass.png') }).stillPath);

    for (const profileId of ['resolve-2383-d60', 'resolve-3513-d65']) {
      const prof = PRINT_FILM_PROFILES.find((p) => p.id === profileId)!;
      const rel = prof.resolveFilmLut!;
      registerPrintFilmLut(rel, parseCubeLutText(fs.readFileSync(path.join(LUT_ROOT, rel), 'utf-8'), rel).lut);
      apply([node(1, 'VFX IO/Gamma 2.4 to Linear.cube'), node(2, 'VFX IO/Linear to Cineon Log.cube'), node(3, rel), ...Array.from({ length: 10 }, (_, i) => node(i + 4))]);
      const res = decodePng(runBridge('export_current_frame', { outPath: path.join(TMP, `${profileId}.png`) }).stillPath);

      const lab = { ...DEFAULT_PHOTOCHEMICAL_LAB, print: { ...DEFAULT_PHOTOCHEMICAL_LAB.print, enabled: true, profileId, exposure: 0, lutMix: 1 } };
      const stage = (r: number, g: number, b: number) => applyPhotochemicalStagesRgb(r, g, b, lab);
      worst = Math.max(worst, report(`${prof.name} · GS directo`, mapRgba(bypass, stage), res));
      for (const size of [33, 65]) {
        const cube = bake(size, stage);
        worst = Math.max(worst, report(`${prof.name} · GS horneado ${size}³ (nodo 09)`, mapRgba(bypass, (r, g, b) => sampleLut3DTetrahedral(cube, r, g, b)), res));
      }
    }
  } finally {
    const rest = runBridge('restore_version', { versionName: original, deleteVersionNames: testVersion ? [testVersion] : [] });
    console.log(`\nVersión restaurada: ${rest.activeVersion} ok=${rest.ok} · borradas: ${(rest.deletedVersions ?? []).join(', ') || 'ninguna'}`);
  }
  console.log(`\nPeor ΔE2000 medio: ${worst} -> ${worst < 2 ? 'PASS' : 'FAIL'}`);
  if (worst >= 2) process.exit(1);
}

main();
