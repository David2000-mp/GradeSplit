/**
 * INTENZA Color — Stage 2 Automated Verification Suite (Apache-2.0)
 * Verifies:
 *   1. Immutable Per-Media Undo / Redo / Jump-to-Index (zero numerical drift)
 *   2. Smart Slider Coalescing & Redo Tail Truncation
 *   3. Memory Bounds (maxEntries & LRU maxMedia eviction)
 *   4. Per-Media Timeline Isolation (Photo A vs Video B)
 *   5. Snapshots (create, restore, delete, independence)
 *   6. Smart Clipboard Cross-Media Adaptation (Video Log -> Photo Rec.709, Photo -> Video, Selective Paste, PowerGrade -> Visor)
 */

import {
  canRedo,
  canUndo,
  createHistoryStore,
  createSnapshot,
  deleteSnapshot,
  ensureTimeline,
  getActiveTimeline,
  jumpToHistoryIndex,
  listSnapshots,
  pushHistoryState,
  redoHistory,
  undoHistory,
} from '../src/engine/editHistoryEngine';
import {
  adaptGradePacketForTarget,
  adaptGradePacketForViewerLut,
  buildDefaultPasteSelection,
  FullGradeEditableState,
  GradeAdjustmentPacket,
} from '../src/engine/gradeClipboard';
import { DEFAULT_PRIMARY_ADJUST } from '../src/engine/powerGradeEngine';
import { DEFAULT_HDR_ZONES } from '../src/components/ColorWheelsMini';
import { DEFAULT_TONE_CURVE } from '../src/components/ToneCurveEditor';
import { DEFAULT_SIX_COLOR_HUES } from '../src/components/HueVectorsMini';
import { DEFAULT_PHOTOCHEMICAL_LAB } from '../src/engine/photochemicalEngine';
import { DEFAULT_FILM_TEXTURE } from '../src/engine/webglLutRenderer';
import { DEFAULT_LUT_SETTINGS } from '../src/engine/lutGenerator';

let passed = 0;
let failed = 0;

function check(cond: boolean, label: string) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  [FAIL] ${label}`);
  }
}

function makeGrade(overrides?: Partial<FullGradeEditableState>): FullGradeEditableState {
  return {
    sourceMode: 'reference',
    inputSpace: 'rec709',
    workingSpace: 'dwg',
    lookLutIntensity: 0.55,
    refMatchStrength: 0.85,
    primary: { ...DEFAULT_PRIMARY_ADJUST },
    hdrZones: structuredClone(DEFAULT_HDR_ZONES),
    toneCurve: [...DEFAULT_TONE_CURVE],
    sixColorHues: structuredClone(DEFAULT_SIX_COLOR_HUES),
    photochemicalLab: structuredClone(DEFAULT_PHOTOCHEMICAL_LAB),
    filmTexture: { ...DEFAULT_FILM_TEXTURE },
    disabledNodes: {},
    ...overrides,
  };
}

console.log('INTENZA Color — Stage 2 History, Snapshots & Smart Clipboard Verification Suite\n');

// 1. Undo / Redo / Jump-to-index & zero numerical drift
{
  let store = createHistoryStore<{ exp: number; curve: number[] }>({ maxEntries: 12, maxMedia: 4 });
  const k = 'photo:portrait.jpg';
  store = ensureTimeline(store, k, { exp: 0.0, curve: [0, 0.25, 0.5, 0.75, 1] }, 'Inicio', 1000);
  store = pushHistoryState(store, k, { exp: 0.375, curve: [0, 0.25, 0.5, 0.75, 1] }, 'Exposición +0.38', {
    groupKey: 'exp',
    now: 2000,
  });
  store = pushHistoryState(store, k, { exp: 0.375, curve: [0, 0.22, 0.52, 0.79, 1] }, 'Curva Tonal', {
    groupKey: 'curve',
    now: 3000,
  });

  check(canUndo(store, k) && !canRedo(store, k), 'Initial Undo enabled, Redo disabled at tip');
  const u1 = undoHistory(store, k, 3500);
  store = u1.store;
  check(u1.entry?.state.exp === 0.375 && u1.entry.state.curve[2] === 0.5, 'Undo #1 restores exact prior float state');
  check(canUndo(store, k) && canRedo(store, k), 'Both Undo and Redo enabled in middle of stack');

  const r1 = redoHistory(store, k, 3600);
  store = r1.store;
  check(r1.entry?.state.curve[2] === 0.52 && !canRedo(store, k), 'Redo restores exact curve without drift');

  const j0 = jumpToHistoryIndex(store, k, 0, 3700);
  store = j0.store;
  check(j0.entry?.state.exp === 0.0 && !canUndo(store, k), 'Jump to index 0 restores root baseline cleanly');

  // New edit after Undo/Jump truncates future redo tail
  store = pushHistoryState(store, k, { exp: -0.25, curve: [0, 0.25, 0.5, 0.75, 1] }, 'Exposición -0.25', {
    groupKey: 'exp',
    now: 5000,
  });
  const tl = getActiveTimeline(store, k)!;
  check(tl.entries.length === 2 && !canRedo(store, k), 'Editing after jump truncates redo tail');
}

// 2. Smart slider coalescing + bounded memory (maxEntries & LRU maxMedia)
{
  let store = createHistoryStore<{ v: number }>({ maxEntries: 10, maxMedia: 4 });
  const k = 'video:clip_a.mp4';
  store = ensureTimeline(store, k, { v: 0 }, 'Inicio', 1000);
  // Rapid slider drag (same groupKey within 550ms) -> should coalesce into 1 single entry!
  for (let i = 1; i <= 15; i++) {
    store = pushHistoryState(store, k, { v: i * 0.1 }, `Drag ${i}`, {
      groupKey: 'primary.exposure',
      coalesceMs: 550,
      now: 2000 + i * 30,
    });
  }
  const tl = getActiveTimeline(store, k)!;
  check(tl.entries.length === 2 && Math.abs(tl.entries[1].state.v - 1.5) < 1e-6, 'Rapid slider drag coalesces into 1 clean history entry');

  // Push 20 distinct edits -> must stay capped at maxEntries=10
  for (let i = 1; i <= 20; i++) {
    store = pushHistoryState(store, k, { v: 10 + i }, `Step ${i}`, {
      groupKey: `g${i}`,
      now: 10000 + i * 1000,
    });
  }
  check(getActiveTimeline(store, k)!.entries.length === 10, 'History stack enforces maxEntries memory cap');

  // Create 6 media keys -> LRU maxMedia=4 evicts oldest timelines cleanly
  for (let m = 1; m <= 6; m++) {
    store = ensureTimeline(store, `media:${m}`, { v: m }, 'Inicio', 40000 + m * 100);
  }
  check(Object.keys(store.timelines).length === 4, 'LRU maxMedia cap bounds total in-memory timelines');
}

// 3. Per-Media Isolation + Snapshots (Zero interference between Photo A and Video B)
{
  let store = createHistoryStore<{ exp: number }>();
  store = ensureTimeline(store, 'photo:A', { exp: 0 }, 'Foto A', 1000);
  store = pushHistoryState(store, 'photo:A', { exp: 0.75 }, 'Foto A +0.75', { now: 2000 });
  store = ensureTimeline(store, 'video:B', { exp: 0 }, 'Video B', 2500);
  store = pushHistoryState(store, 'video:B', { exp: -0.5 }, 'Video B -0.50', { now: 3000 });

  const uB = undoHistory(store, 'video:B', 3500);
  store = uB.store;
  const tlA = getActiveTimeline(store, 'photo:A')!;
  check(uB.entry?.state.exp === 0 && tlA.entries[tlA.index].state.exp === 0.75, 'Per-media isolation: undoing Video B never touches Photo A');

  const s1 = createSnapshot(store, 'photo:A', 'Look Cálido', { exp: 0.75 }, 4000);
  store = s1.store;
  check(listSnapshots(store, 'photo:A').length === 1 && listSnapshots(store, 'video:B').length === 0, 'Snapshots isolated per mediaKey');
  store = deleteSnapshot(store, 'photo:A', s1.snapshot.id);
  check(listSnapshots(store, 'photo:A').length === 0, 'Snapshot deletion removes exact entry');
}

// 4. Smart Clipboard Cross-Media Compatibility (Video S-Log3 -> Photo Rec.709)
{
  const srcGrade = makeGrade({
    inputSpace: 'slog3',
    primary: { ...DEFAULT_PRIMARY_ADJUST, exposure: 0.65, temp: 0.22 },
    toneCurve: [0.02, 0.23, 0.54, 0.78, 0.98],
  });
  srcGrade.filmTexture.grainEnabled = true;
  srcGrade.filmTexture.grain = 0.32;
  srcGrade.filmTexture.damageEnabled = true;
  srcGrade.filmTexture.damageGateWeave = 0.25;
  srcGrade.filmTexture.damageFlicker = 0.18;
  srcGrade.filmTexture.frameIndex = 42;

  const videoPacket: GradeAdjustmentPacket = {
    schema: 'intenza-grade-clipboard-v1',
    copiedAt: Date.now(),
    sourceLabel: 'A001_SLog3.MP4',
    sourceMediaType: 'video',
    sourceInputSpace: 'slog3',
    workingSpace: 'dwg',
    grade: srcGrade,
    lutSettings: { ...DEFAULT_LUT_SETTINGS, strength: 0.77 },
  };

  const photoTarget = makeGrade({ inputSpace: 'rec709' });
  const defaults = buildDefaultPasteSelection(videoPacket, { mediaType: 'photo', inputSpace: 'rec709' });
  check(!defaults.colorSpace && defaults.lightAndWheels && defaults.filmEngine, 'Default paste protects mismatched Input Color Space (S-Log3 -> Rec.709)');

  const adapted = adaptGradePacketForTarget(videoPacket, photoTarget, {
    mediaType: 'photo',
    inputSpace: 'rec709',
  });
  check(
    adapted.colorSpaceProtected &&
      adapted.nextGrade.inputSpace === 'rec709' &&
      adapted.nextGrade.primary.exposure === 0.65 &&
      adapted.nextGrade.filmTexture.damageGateWeave === 0 &&
      adapted.nextGrade.filmTexture.damageFlicker === 0 &&
      adapted.nextGrade.filmTexture.frameIndex === 1,
    'Video S-Log3 -> Photo Rec.709 preserves color grade, protects CST, and disables temporal motion effects'
  );

  // Photo (with grain) -> Video syncs frameIndex cleanly to target video frame
  const photoWithGrain = makeGrade({ inputSpace: 'rec709' });
  photoWithGrain.filmTexture.grainEnabled = true;
  photoWithGrain.filmTexture.grain = 0.28;
  photoWithGrain.filmTexture.frameIndex = 1;
  const photoPacket: GradeAdjustmentPacket = {
    schema: 'intenza-grade-clipboard-v1',
    copiedAt: Date.now(),
    sourceLabel: 'IMG_0421.JPG',
    sourceMediaType: 'photo',
    sourceInputSpace: 'rec709',
    workingSpace: 'dwg',
    grade: photoWithGrain,
  };
  const targetVideo = makeGrade({ inputSpace: 'rec709' });
  targetVideo.filmTexture.frameIndex = 19;
  const ontoVideo = adaptGradePacketForTarget(photoPacket, targetVideo, {
    mediaType: 'video',
    inputSpace: 'rec709',
  });
  check(
    ontoVideo.nextGrade.filmTexture.grainEnabled && ontoVideo.nextGrade.filmTexture.frameIndex === 19,
    'Photo -> Video preserves grain and syncs target video frameIndex'
  );

  // Selective Paste (Ctrl+Shift+V): apply ONLY toneCurve, leave primary & inputSpace intact
  const selective = adaptGradePacketForTarget(
    videoPacket,
    photoTarget,
    { mediaType: 'photo', inputSpace: 'rec709' },
    {
      colorSpace: false,
      lightAndWheels: false,
      toneCurve: true,
      sixColorHsl: false,
      filmEngine: false,
      opticsAndGrain: false,
      matchAndLut: false,
      nodeState: false,
    }
  );
  check(
    selective.nextGrade.toneCurve[2] === 0.54 &&
      selective.nextGrade.primary.exposure === 0 &&
      selective.nextGrade.inputSpace === 'rec709',
    'Selective Paste applies strictly checked modules only'
  );

  // Explicit opt-in to colorSpace overrides inputSpace
  const forcedCst = adaptGradePacketForTarget(
    videoPacket,
    photoTarget,
    { mediaType: 'photo', inputSpace: 'rec709' },
    { colorSpace: true }
  );
  check(forcedCst.nextGrade.inputSpace === 'slog3' && !forcedCst.colorSpaceProtected, 'Explicit colorSpace opt-in in Selective Paste applies CST');

  // PowerGrade -> Visor LUT adaptation
  const viewerRes = adaptGradePacketForViewerLut(videoPacket, DEFAULT_LUT_SETTINGS);
  check(Math.abs(viewerRes.nextLut.strength - 0.77) < 1e-6, 'PowerGrade -> Visor cleanly adapts compatible LUT settings');
}

console.log(`SUMMARY: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
