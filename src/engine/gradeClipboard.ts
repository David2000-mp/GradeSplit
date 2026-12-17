/**
 * INTENZA Color — Smart Grade Adjustment Clipboard & Cross-Media Compatibility Adapter (Apache-2.0)
 *
 * Enables copying & pasting color adjustments across:
 *   - Photographs (JPG / PNG / TIFF / RAW)
 *   - Video clips (Rec.709 / Log: S-Log3, D-Log M, V-Log, LogC, BMD Gen5, etc.)
 *   - Batch jobs & Comparative Viewer
 *
 * Smart Compatibility Rules:
 *   1. Color Space Guard: When pasting between different input spaces (e.g. S-Log3 video -> Rec.709 photo,
 *      or D-Log M -> V-Log), `colorSpace` is protected by default so the target's native Input CST is NOT
 *      corrupted. Users can explicitly opt-in via Selective Paste (Ctrl+Shift+V).
 *   2. Temporal Motion Guard (Video -> Photo): Video-only temporal effects (`damageGateWeave`,
 *      `damageFlicker`, `grainTemporal`) are cleanly disabled when pasting onto a still photograph.
 *   3. Temporal Coherence (Photo -> Video): When pasting grain from a still onto a video clip,
 *      temporal coherence is preserved cleanly to avoid frozen grain patterns.
 */

import type { InputColorSpaceId, WorkingColorSpaceId } from './colorSpaceEngine';
import type { PowerGradeNodeId, PowerGradePrimaryAdjust, PowerGradeSourceMode } from './powerGradeEngine';
import type { HdrZoneWheelsState } from '../components/ColorWheelsMini';
import type { RgbCurvesState, ToneCurvePoints } from '../components/ToneCurveEditor';
import type { SixColorHueMap } from '../components/HueVectorsMini';
import type { SelectiveCurvesState } from './selectiveCurvesEngine';
import type { PhotochemicalLabState } from './photochemicalEngine';
import type { FilmTextureSettings } from './webglLutRenderer';
import type { LutMatchSettings } from './lutGenerator';
import { deepCloneState } from './editHistoryEngine';

export type GradeMediaType = 'photo' | 'video' | 'viewer' | 'batch';

export type GradeAttributeGroup =
  | 'colorSpace'
  | 'lightAndWheels'
  | 'toneCurve'
  | 'sixColorHsl'
  | 'filmEngine'
  | 'opticsAndGrain'
  | 'matchAndLut'
  | 'nodeState';

export interface GradeAttributeSelection {
  colorSpace: boolean;
  lightAndWheels: boolean;
  toneCurve: boolean;
  sixColorHsl: boolean;
  filmEngine: boolean;
  opticsAndGrain: boolean;
  matchAndLut: boolean;
  nodeState: boolean;
}

export const GRADE_ATTRIBUTE_META: Array<{
  key: GradeAttributeGroup;
  label: string;
  desc: string;
}> = [
  { key: 'lightAndWheels', label: 'Luz, Primarias y Ruedas HDR', desc: 'Exposición, contraste, WB, saturación, 3-Way y HDR' },
  { key: 'toneCurve', label: 'Curva Tonal', desc: 'Puntos de curva maestra / contraste tonal' },
  { key: 'sixColorHsl', label: '6 Colores HSL', desc: 'Matiz, saturación y luminancia por vector' },
  { key: 'filmEngine', label: 'Film Engine (H&D / CMY / Print)', desc: 'Emulsión, densidad, DIR, Print, Split-Tone y 6-Hue' },
  { key: 'opticsAndGrain', label: 'Óptica y Grano GPU', desc: 'Grano PCG32, Halation, Bloom, Pro-Mist, CA y viñeteo' },
  { key: 'matchAndLut', label: 'Match OKLCh y Fuerza LUT', desc: 'Fuerza de referencia, separación cromática y piel' },
  { key: 'nodeState', label: 'Estado de Nodos (On/Off)', desc: 'Nodos activados o en bypass' },
  { key: 'colorSpace', label: 'Espacio de Color (CST)', desc: 'Input Color Space (Rec.709 / Log) y Working Space' },
];

export interface FullGradeEditableState {
  sourceMode: PowerGradeSourceMode;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  lookLutIntensity: number;
  refMatchStrength: number;
  primary: PowerGradePrimaryAdjust;
  hdrZones: HdrZoneWheelsState;
  toneCurve: ToneCurvePoints;
  rgbCurves?: RgbCurvesState;
  sixColorHues: SixColorHueMap;
  selectiveCurves?: SelectiveCurvesState;
  photochemicalLab: PhotochemicalLabState;
  filmTexture: FilmTextureSettings;
  disabledNodes: Partial<Record<PowerGradeNodeId, boolean>>;
}

export interface GradeAdjustmentPacket {
  schema: 'intenza-grade-clipboard-v1';
  copiedAt: number;
  sourceLabel: string;
  sourceMediaType: GradeMediaType;
  sourceInputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  grade?: FullGradeEditableState;
  lutSettings?: LutMatchSettings;
}

export interface TargetMediaContext {
  mediaType: GradeMediaType;
  inputSpace: InputColorSpaceId;
  workingSpace?: WorkingColorSpaceId;
}

export interface AdaptedGradePasteResult {
  nextGrade: FullGradeEditableState;
  nextLutSettings?: Partial<LutMatchSettings>;
  appliedGroups: GradeAttributeGroup[];
  adaptations: string[];
  colorSpaceProtected: boolean;
}

export const GRADE_CLIPBOARD_STORAGE_KEY = 'intenza_grade_clipboard_v1';
export const GRADE_CLIPBOARD_EVENT = 'intenza:grade-clipboard-changed';

export function buildDefaultPasteSelection(
  packet: GradeAdjustmentPacket,
  target: TargetMediaContext
): GradeAttributeSelection {
  const spaceMatches = packet.sourceInputSpace === target.inputSpace;
  return {
    // Protect target's native Input CST automatically when media spaces differ (e.g. S-Log3 -> Rec.709 photo)
    colorSpace: spaceMatches,
    lightAndWheels: Boolean(packet.grade),
    toneCurve: Boolean(packet.grade),
    sixColorHsl: Boolean(packet.grade),
    filmEngine: Boolean(packet.grade),
    opticsAndGrain: Boolean(packet.grade),
    matchAndLut: Boolean(packet.grade || packet.lutSettings),
    nodeState: Boolean(packet.grade),
  };
}

export function adaptGradePacketForTarget(
  packet: GradeAdjustmentPacket,
  currentTargetGrade: FullGradeEditableState,
  target: TargetMediaContext,
  selection?: Partial<GradeAttributeSelection>
): AdaptedGradePasteResult {
  const defaults = buildDefaultPasteSelection(packet, target);
  const sel: GradeAttributeSelection = { ...defaults, ...selection };
  const next = deepCloneState(currentTargetGrade);
  const appliedGroups: GradeAttributeGroup[] = [];
  const adaptations: string[] = [];
  let colorSpaceProtected = false;
  let nextLutSettings: Partial<LutMatchSettings> | undefined;

  const src = packet.grade;

  if (src) {
    if (sel.colorSpace) {
      next.inputSpace = src.inputSpace;
      next.workingSpace = src.workingSpace;
      appliedGroups.push('colorSpace');
    } else if (src.inputSpace !== target.inputSpace) {
      colorSpaceProtected = true;
      adaptations.push(
        `Espacio de entrada protegido en ${target.inputSpace} (origen: ${src.inputSpace}).`
      );
    }

    if (sel.lightAndWheels) {
      next.primary = deepCloneState(src.primary);
      next.hdrZones = deepCloneState(src.hdrZones);
      appliedGroups.push('lightAndWheels');
    }

    if (sel.toneCurve) {
      next.toneCurve = deepCloneState(src.toneCurve);
      if (src.rgbCurves) next.rgbCurves = deepCloneState(src.rgbCurves);
      appliedGroups.push('toneCurve');
    }

    if (sel.sixColorHsl) {
      next.sixColorHues = deepCloneState(src.sixColorHues);
      appliedGroups.push('sixColorHsl');
    }

    if (sel.filmEngine) {
      next.photochemicalLab = deepCloneState(src.photochemicalLab);
      appliedGroups.push('filmEngine');
    }

    if (sel.opticsAndGrain) {
      const tex = deepCloneState(src.filmTexture);
      // Cross-media temporal adaptation for Film Damage & Grain on FilmTextureSettings
      if (packet.sourceMediaType === 'video' && target.mediaType === 'photo') {
        const hadTemporal = tex.damageGateWeave > 0.001 || tex.damageFlicker > 0.001;
        if (hadTemporal) {
          tex.damageGateWeave = 0;
          tex.damageFlicker = 0;
          adaptations.push('Efectos temporales de video (flicker / gate-weave) desactivados para foto fija.');
        }
        tex.frameIndex = 1;
      } else if (packet.sourceMediaType === 'photo' && target.mediaType === 'video') {
        if (tex.grainEnabled && tex.grain > 0.001) {
          tex.frameIndex = Math.max(1, currentTargetGrade.filmTexture.frameIndex || 1);
          adaptations.push('Grano PCG32 sincronizado al índice de cuadro del video destino.');
        }
      }
      next.filmTexture = tex;
      appliedGroups.push('opticsAndGrain');
    }

    if (sel.matchAndLut) {
      next.lookLutIntensity = src.lookLutIntensity;
      next.refMatchStrength = src.refMatchStrength;
      appliedGroups.push('matchAndLut');
    }

    if (sel.nodeState) {
      next.disabledNodes = deepCloneState(src.disabledNodes);
      // If color space was protected on a Rec.709 photo, never accidentally force CST into broken state
      if (colorSpaceProtected && target.inputSpace === 'rec709') {
        next.disabledNodes = { ...next.disabledNodes, cst: false };
      }
      appliedGroups.push('nodeState');
    }
  }

  if (sel.matchAndLut && packet.lutSettings) {
    nextLutSettings = deepCloneState(packet.lutSettings);
    if (!appliedGroups.includes('matchAndLut')) {
      appliedGroups.push('matchAndLut');
    }
  }

  return {
    nextGrade: next,
    nextLutSettings,
    appliedGroups,
    adaptations,
    colorSpaceProtected,
  };
}

export function adaptGradePacketForViewerLut(
  packet: GradeAdjustmentPacket,
  currentLut: LutMatchSettings
): { nextLut: LutMatchSettings; adaptations: string[] } {
  const next = deepCloneState(currentLut);
  const adaptations: string[] = [];

  if (packet.lutSettings) {
    Object.assign(next, deepCloneState(packet.lutSettings));
  } else if (packet.grade) {
    next.strength = Math.max(0, Math.min(1, packet.grade.refMatchStrength));
    adaptations.push(
      `Adaptado desde PowerGrade (${packet.sourceLabel}): fuerza de match ${Math.round(next.strength * 100)}%.`
    );
  }
  return { nextLut: next, adaptations };
}

export function saveGradeClipboardPacket(packet: GradeAdjustmentPacket): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(GRADE_CLIPBOARD_STORAGE_KEY, JSON.stringify(packet));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(GRADE_CLIPBOARD_EVENT, { detail: packet }));
    }
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

export function readGradeClipboardPacket(): GradeAdjustmentPacket | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(GRADE_CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GradeAdjustmentPacket>;
    if (parsed && parsed.schema === 'intenza-grade-clipboard-v1') {
      return parsed as GradeAdjustmentPacket;
    }
    return null;
  } catch {
    return null;
  }
}
