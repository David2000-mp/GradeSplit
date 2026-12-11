import React, { useState } from 'react';
import { Download } from 'lucide-react';
import {
  STUDIO_SECTIONS,
  StudioSectionId,
} from '../../engine/generated/filmParams.generated';
import { PhotochemicalLabState } from '../../engine/photochemicalEngine';
import {
  FilmTextureSettings,
  SemanticMaskOverlayMode,
} from '../../engine/webglLutRenderer';
import { InputColorSpaceId, WorkingColorSpaceId } from '../../engine/colorSpaceEngine';
import { PowerGradePrimaryAdjust } from '../../engine/powerGradeEngine';
import { ChromaticSeparationConfig } from '../../engine/semanticColorEngine';
import { studioStateToFilmParams } from '../../engine/filmParamsAdapter';
import { InputSection } from './InputSection';
import { FilmSection } from './FilmSection';
import { PrintSection } from './PrintSection';
import { GrainSection } from './GrainSection';
import { HalationSection } from './HalationSection';
import { BloomSection } from './BloomSection';
import { OpticsSection } from './OpticsSection';
import { MasksSection } from './MasksSection';

export interface FilmStudioDeckProps {
  initialSection?: StudioSectionId;
  inputSpace: InputColorSpaceId;
  workingSpace: WorkingColorSpaceId;
  primary: PowerGradePrimaryAdjust;
  onInputSpaceChange: (s: InputColorSpaceId) => void;
  onWorkingSpaceChange: (w: WorkingColorSpaceId) => void;
  onPrimaryChange: (patch: Partial<PowerGradePrimaryAdjust>) => void;
  lab: PhotochemicalLabState;
  onLabChange: (next: PhotochemicalLabState) => void;
  printLutStatus?: 'none' | 'loading' | 'ready' | 'missing';
  filmTexture: FilmTextureSettings;
  onFilmTextureChange: (next: FilmTextureSettings) => void;
  maskOverlay: SemanticMaskOverlayMode;
  onMaskOverlayChange: (m: SemanticMaskOverlayMode) => void;
  skinProtection: number;
  onSkinProtectionChange?: (v: number) => void;
  chromaticSeparation: ChromaticSeparationConfig;
  onChromaticSeparationChange?: (patch: Partial<ChromaticSeparationConfig>) => void;
}

const SECTION_SHORT_LABELS: Record<StudioSectionId, string> = {
  input: 'INPUT',
  film: 'FILM',
  print: 'PRINT',
  grain: 'GRAIN',
  halation: 'HALATION',
  bloom: 'BLOOM',
  optics: 'OPTICS',
  masks: 'MASKS',
};

export const FilmStudioDeck: React.FC<FilmStudioDeckProps> = ({
  initialSection = 'film',
  inputSpace,
  workingSpace,
  primary,
  onInputSpaceChange,
  onWorkingSpaceChange,
  onPrimaryChange,
  lab,
  onLabChange,
  printLutStatus,
  filmTexture,
  onFilmTextureChange,
  maskOverlay,
  onMaskOverlayChange,
  skinProtection,
  onSkinProtectionChange,
  chromaticSeparation,
  onChromaticSeparationChange,
}) => {
  const [active, setActive] = useState<StudioSectionId>(initialSection);

  const isSectionActive = (id: StudioSectionId): boolean => {
    switch (id) {
      case 'input':
        return inputSpace !== 'rec709' || Math.abs(primary.exposure) > 0.01;
      case 'film':
        return (
          lab.negative.enabled ||
          lab.developer.enabled ||
          lab.compression.enabled ||
          lab.expand.enabled ||
          lab.cmyHead.enabled
        );
      case 'print':
        return lab.print.enabled;
      case 'grain':
        return filmTexture.grainEnabled;
      case 'halation':
        return filmTexture.halationEnabled;
      case 'bloom':
        return filmTexture.bloomEnabled;
      case 'optics':
        return filmTexture.vignetteEnabled || filmTexture.damageEnabled;
      case 'masks':
        return maskOverlay !== 'off';
    }
  };

  const handleExportSsotPreset = () => {
    const ssot = studioStateToFilmParams({
      inputSpace,
      workingSpace,
      exposureEv: primary.exposure,
      tempShift: primary.temp,
      tintShift: primary.tint,
      lab,
      filmTexture,
      maskOverlay,
      skinProtection,
      foliageProtection: chromaticSeparation.subtractiveDensity,
      earthRichness: chromaticSeparation.earthRichness ?? 0.5,
    });
    const blob = new Blob([JSON.stringify(ssot, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gradesplitfilm-preset-${lab.negative.profileId}.gsfilm-preset.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
        }}
      >
        <span
          style={{
            fontSize: 9.5,
            fontWeight: 700,
            letterSpacing: '0.05em',
            color: '#c4b5fd',
            whiteSpace: 'nowrap',
          }}
        >
          FILM ENGINE · 8 MÓDULOS
        </span>
        <button
          className="text-link"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            fontSize: 9.5,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
          onClick={handleExportSsotPreset}
          title="Exportar estado completo en formato SSOT (.gsfilm-preset.json)"
        >
          <Download size={10} /> SSOT
        </button>
      </div>

      {/* 8-Section Compact Navigator */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: 4,
        }}
      >
        {STUDIO_SECTIONS.map((sec) => {
          const on = isSectionActive(sec.id);
          const isSel = active === sec.id;
          return (
            <button
              key={sec.id}
              className={`seg-btn ${isSel ? 'active' : ''}`}
              style={{
                fontSize: 9.5,
                padding: '5px 3px',
                fontWeight: isSel ? 700 : 500,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
              }}
              title={sec.description}
              onClick={() => setActive(sec.id)}
            >
              {SECTION_SHORT_LABELS[sec.id]}
              {on && (
                <span
                  style={{
                    width: 5,
                    height: 5,
                    borderRadius: '50%',
                    background: '#a78bfa',
                    display: 'inline-block',
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      {active === 'input' && (
        <InputSection
          inputSpace={inputSpace}
          workingSpace={workingSpace}
          primary={primary}
          onInputSpaceChange={onInputSpaceChange}
          onWorkingSpaceChange={onWorkingSpaceChange}
          onPrimaryChange={onPrimaryChange}
        />
      )}
      {active === 'film' && <FilmSection lab={lab} onChange={onLabChange} />}
      {active === 'print' && (
        <PrintSection lab={lab} onChange={onLabChange} printLutStatus={printLutStatus} />
      )}
      {active === 'grain' && <GrainSection ft={filmTexture} onChange={onFilmTextureChange} />}
      {active === 'halation' && (
        <HalationSection ft={filmTexture} onChange={onFilmTextureChange} />
      )}
      {active === 'bloom' && <BloomSection ft={filmTexture} onChange={onFilmTextureChange} />}
      {active === 'optics' && <OpticsSection ft={filmTexture} onChange={onFilmTextureChange} />}
      {active === 'masks' && (
        <MasksSection
          overlayMode={maskOverlay}
          onOverlayModeChange={onMaskOverlayChange}
          skinProtection={skinProtection}
          onSkinProtectionChange={onSkinProtectionChange}
          chromaticSeparation={chromaticSeparation}
          onChromaticSeparationChange={onChromaticSeparationChange}
        />
      )}
    </div>
  );
};
