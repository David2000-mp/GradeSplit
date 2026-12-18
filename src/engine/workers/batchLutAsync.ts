/**
 * INTENZA Color — Non-Blocking Async Batch/Timeline LUT Compilation Helper
 *
 * Keeps the renderer UI responsive (60 FPS + instant Cancel button response) during
 * large 20–120 clip batch exports and Resolve Timeline apply runs by yielding to the
 * browser paint/event loop before each heavy 33³/65³ LUT compilation & serialization.
 */
import type { LoadedStill, NormalizedROI } from '../../types';
import { generateMatchCubeLut, LutMatchSettings } from '../lutGenerator';

export function yieldToUiFrame(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function generateMatchCubeLutAsync(
  sourceStill: LoadedStill,
  targetRefStills: LoadedStill[],
  title: string,
  settings: LutMatchSettings,
  roi?: NormalizedROI | null
): Promise<string> {
  await yieldToUiFrame();
  const cubeText = generateMatchCubeLut(sourceStill, targetRefStills, title, settings, roi);
  await yieldToUiFrame();
  return cubeText;
}
