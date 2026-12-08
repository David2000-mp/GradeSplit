import React from 'react';
import { PhotochemicalLabState } from '../engine/photochemicalEngine';
import { FilmTextureSettings } from '../engine/webglLutRenderer';
import { FilmSection } from './studio/FilmSection';
import { PrintSection } from './studio/PrintSection';
import { GrainSection } from './studio/GrainSection';
import { HalationSection } from './studio/HalationSection';
import { BloomSection } from './studio/BloomSection';
import { OpticsSection } from './studio/OpticsSection';

/**
 * Backward-compatible wrapper composing the modular GradeSplitFilm
 * FilmSection + PrintSection components.
 */
export const FilmLabTab: React.FC<{
  lab: PhotochemicalLabState;
  onChange: (next: PhotochemicalLabState) => void;
  printLutStatus?: 'none' | 'loading' | 'ready' | 'missing';
}> = ({ lab, onChange, printLutStatus = 'none' }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
    <FilmSection lab={lab} onChange={onChange} />
    <PrintSection lab={lab} onChange={onChange} printLutStatus={printLutStatus} />
  </div>
);

/**
 * Backward-compatible wrapper composing the modular GradeSplitFilm
 * GrainSection + HalationSection + BloomSection + OpticsSection components.
 */
export const OpticalEffectsTab: React.FC<{
  ft: FilmTextureSettings;
  onChange: (next: FilmTextureSettings) => void;
}> = ({ ft, onChange }) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
    <GrainSection ft={ft} onChange={onChange} />
    <HalationSection ft={ft} onChange={onChange} />
    <BloomSection ft={ft} onChange={onChange} />
    <OpticsSection ft={ft} onChange={onChange} />
  </div>
);
