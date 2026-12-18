/**
 * INTENZA Color — Dedicated Off-Main-Thread 3D LUT Compiler Web Worker
 *
 * Compiles 33³ (35,937 nodes) and 65³ (274,625 nodes) semantic perceptual OKLab/OKLCh
 * 3D LUTs + optional Print Film + `.cube` serialization completely off the UI thread,
 * keeping the renderer at 60 FPS during large Timeline/Batch operations.
 */
import {
  compileSemanticMatchLutFromProfiles,
  serializeLut3DToCube,
  type LutMatchSettings,
} from '../lutGenerator';
import { applyPrintFilmToLut } from '../photochemicalEngine';
import type { SemanticSceneProfile } from '../semanticColorEngine';

export interface MatchLutWorkerRequest {
  id: number;
  srcProfile: SemanticSceneProfile;
  tgtProfile: SemanticSceneProfile;
  title: string;
  settings: LutMatchSettings;
}

export interface MatchLutWorkerResponse {
  id: number;
  ok: boolean;
  cubeText?: string;
  error?: string;
}

self.onmessage = (event: MessageEvent<MatchLutWorkerRequest>) => {
  const { id, srcProfile, tgtProfile, title, settings } = event.data;
  try {
    const size = settings.cubeSize || 33;
    const baseLut = compileSemanticMatchLutFromProfiles(srcProfile, tgtProfile, settings, size);
    const finalLut = settings.printFilm ? applyPrintFilmToLut(baseLut, settings.printFilm) : baseLut;
    const cubeText = serializeLut3DToCube(finalLut, title, settings);
    const reply: MatchLutWorkerResponse = { id, ok: true, cubeText };
    self.postMessage(reply);
  } catch (err) {
    const reply: MatchLutWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker LUT compilation failed.',
    };
    self.postMessage(reply);
  }
};
