/**
 * INTENZA Color — Adobe Premiere Pro Bridge & Lumetri `.prfpset` Engine (Stage G · Nivel 1)
 *
 * Provides zero-dependency integration with Adobe Premiere Pro:
 *  - Official Adobe Common LUTs path discovery (`Creative` & `Technical`, System + User)
 *  - Standards-compliant Adobe Premiere Pro `.prfpset` XML Effect Preset generation targeting
 *    `AE.ADBE Lumetri` (Lumetri Color) with Creative/Input LUT reference, Intensity & Basic/Creative controls
 *  - Safe file name normalization and PowerGrade -> Lumetri preset parameter mapping
 */

export type PremiereLutSlot = 'creative' | 'technical';

export interface PremiereProjectClip {
  name: string;
  filePath: string;
  size: number;
}

export interface PremiereProjectClipsResult {
  ok: boolean;
  running: boolean;
  projectName?: string | null;
  projectPath?: string | null;
  clips: PremiereProjectClip[];
  siblingProjects?: Array<{ name: string; filePath: string }>;
}

export interface PremiereEnvironmentStatus {
  premiereInstalled: boolean;
  premiereRunning: boolean;
  activeProjectName?: string | null;
  activeProjectPath?: string | null;
  creativeLutDir: string | null;
  technicalLutDir: string | null;
  userCreativeLutDir: string;
  userTechnicalLutDir: string;
  mediaCorePluginDir: string;
  mediaCoreExists: boolean;
  nativePluginInstalled: boolean;
  nativePluginPath: string | null;
  nativeInstallerAvailable: boolean;
  cepInstalled?: boolean;
  cepConnected?: boolean;
  liveSequenceName?: string | null;
  liveClipName?: string | null;
  liveClipFilePath?: string | null;
  livePlayheadSec?: number | null;
}

export interface PremiereLumetriPresetOptions {
  presetName: string;
  description?: string;
  /** Installed `.cube` filename inside Adobe Common LUTs (e.g. `INTENZA_Look.cube`) */
  lutFileName?: string;
  /** Target Lumetri slot: 'creative' (Look dropdown) or 'technical' (Basic Correction Input LUT) */
  lutSlot?: PremiereLutSlot;
  /** Creative Look Intensity in Lumetri (0..200, default 100) */
  lutIntensity?: number;
  exposure?: number; // -4..+4 EV
  contrast?: number; // -100..+100
  highlights?: number; // -100..+100
  shadows?: number; // -100..+100
  whites?: number; // -100..+100
  blacks?: number; // -100..+100
  temperature?: number; // -100..+100
  tint?: number; // -100..+100
  /** Lumetri Saturation (0..200, 100 = neutral) */
  saturation?: number;
  vibrance?: number; // -100..+100
  sharpen?: number; // 0..100
  /** Lumetri Vignette Amount (-5..+5) */
  vignetteAmount?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function sanitizePremiereName(raw: string, fallback = 'INTENZA_Look'): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/\.(cube|prfpset)$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates a valid Adobe Premiere Pro `.prfpset` XML file targeting `AE.ADBE Lumetri`
 * (Lumetri Color). Users can import it directly via Effects Panel -> Import Presets...
 * and drag-and-drop onto any clip or Adjustment Layer.
 */
export function buildPremiereLumetriPresetXml(opts: PremiereLumetriPresetOptions): string {
  const name = (opts.presetName || 'INTENZA Color Look').trim();
  const desc = (
    opts.description ||
    'Preset generado por INTENZA Color para Adobe Premiere Pro (Lumetri Color).'
  ).trim();
  const lutSlot: PremiereLutSlot = opts.lutSlot === 'technical' ? 'technical' : 'creative';
  const lutName = opts.lutFileName ? opts.lutFileName.trim() : '';
  const lutIntensity = clamp(opts.lutIntensity ?? 100, 0, 200);
  const exposure = clamp(opts.exposure ?? 0, -4, 4);
  const contrast = clamp(opts.contrast ?? 0, -100, 100);
  const highlights = clamp(opts.highlights ?? 0, -100, 100);
  const shadows = clamp(opts.shadows ?? 0, -100, 100);
  const whites = clamp(opts.whites ?? 0, -100, 100);
  const blacks = clamp(opts.blacks ?? 0, -100, 100);
  const temperature = clamp(opts.temperature ?? 0, -100, 100);
  const tint = clamp(opts.tint ?? 0, -100, 100);
  const saturation = clamp(opts.saturation ?? 100, 0, 200);
  const vibrance = clamp(opts.vibrance ?? 0, -100, 100);
  const sharpen = clamp(opts.sharpen ?? 0, 0, 100);
  const vignetteAmount = clamp(opts.vignetteAmount ?? 0, -5, 5);

  const paramNodes: Array<{ id: number; name: string; value: string; type: number }> = [
    { id: 10, name: 'Temperature', value: temperature.toFixed(3), type: 2 },
    { id: 11, name: 'Tint', value: tint.toFixed(3), type: 2 },
    { id: 12, name: 'Exposure', value: exposure.toFixed(3), type: 2 },
    { id: 13, name: 'Contrast', value: contrast.toFixed(3), type: 2 },
    { id: 14, name: 'Highlights', value: highlights.toFixed(3), type: 2 },
    { id: 15, name: 'Shadows', value: shadows.toFixed(3), type: 2 },
    { id: 16, name: 'Whites', value: whites.toFixed(3), type: 2 },
    { id: 17, name: 'Blacks', value: blacks.toFixed(3), type: 2 },
    { id: 18, name: 'Saturation', value: saturation.toFixed(3), type: 2 },
    { id: 19, name: 'Intensity', value: lutIntensity.toFixed(3), type: 2 },
    { id: 20, name: 'Vibrance', value: vibrance.toFixed(3), type: 2 },
    { id: 21, name: 'Sharpen', value: sharpen.toFixed(3), type: 2 },
    { id: 22, name: 'Amount', value: vignetteAmount.toFixed(3), type: 2 },
  ];

  const paramRefsXml = paramNodes
    .map((p, idx) => `\t\t\t<Param Index="${idx}" ObjectRef="${p.id}"/>`)
    .join('\n');

  const paramDefsXml = paramNodes
    .map(
      (p) => `\t<VideoComponentParam ObjectID="${p.id}" ClassID="fe47129e-6c94-4fc0-95d5-c056a517aaf3" Version="9">
\t\t<Name>${xmlEscape(p.name)}</Name>
\t\t<ParameterID>${p.id}</ParameterID>
\t\t<CurrentVersion>1</CurrentVersion>
\t\t<StartKeyframe>-91445760000000000,${p.value},0,0,0,0,0,0</StartKeyframe>
\t\t<ParameterControlType>${p.type}</ParameterControlType>
\t\t<IsTimeVarying>false</IsTimeVarying>
\t</VideoComponentParam>`
    )
    .join('\n');

  const lutComment = lutName
    ? `<!-- INTENZA LUT (${lutSlot}): ${xmlEscape(lutName)} | Intensity: ${lutIntensity.toFixed(0)}% -->`
    : '<!-- INTENZA Lumetri Color Preset (no external LUT) -->';

  return `<?xml version="1.0" encoding="UTF-8"?>
${lutComment}
<PremiereData Version="3">
\t<Tree ObjectRef="1"/>
\t<Tree ObjectID="1" ClassID="177f2841-dd5b-43bd-9d9a-79e231bd47dd" Version="1">
\t\t<RootBin ObjectRef="2"/>
\t</Tree>
\t<BinTreeItem ObjectID="2" ClassID="5e0f46fa-384f-4c09-bc53-0b8e2b7005b5" Version="4">
\t\t<Items Version="1">
\t\t\t<Item Index="0" ObjectRef="3"/>
\t\t</Items>
\t\t<Expanded>true</Expanded>
\t\t<Name>Root</Name>
\t</BinTreeItem>
\t<BinTreeItem ObjectID="3" ClassID="5e0f46fa-384f-4c09-bc53-0b8e2b7005b5" Version="4">
\t\t<Items Version="1">
\t\t\t<Item Index="0" ObjectRef="4"/>
\t\t</Items>
\t\t<Expanded>true</Expanded>
\t\t<Name>INTENZA Color</Name>
\t</BinTreeItem>
\t<FilterPresetItem ObjectID="4" ClassID="e56c9ba0-91cb-4f21-9174-c1b52448c6c9" Version="3">
\t\t<FilterPresets Version="1">
\t\t\t<FilterPreset Index="0" ObjectRef="5"/>
\t\t</FilterPresets>
\t\t<Description>${xmlEscape(desc)}</Description>
\t\t<Name>${xmlEscape(name)}</Name>
\t\t<Type>0</Type>
\t</FilterPresetItem>
\t<FilterPreset ObjectID="5" ClassID="ee52a7d2-069e-47f7-aa30-e3e3286b65a3" Version="3">
\t\t<Component ObjectRef="6"/>
\t\t<MediaType>228cda18-3625-4d2d-951e-348879e4ed93</MediaType>
\t\t<Type>0</Type>
\t\t<TransitionDuration>0</TransitionDuration>
\t\t<AnchorInPoint>0</AnchorInPoint>
\t\t<AnchorOutPoint>0</AnchorOutPoint>
\t\t<Speed>1.</Speed>
\t</FilterPreset>
\t<VideoFilterComponent ObjectID="6" ClassID="d10da199-beea-4dd1-b941-ed3a78766d50" Version="8">
\t\t<MatchName>AE.ADBE Lumetri</MatchName>
\t\t<DisplayName>Lumetri Color</DisplayName>
\t\t<Bypass>false</Bypass>
\t\t<Intrinsic>false</Intrinsic>
\t\t<ArchivedType>0</ArchivedType>
\t\t<IntenzaMetadata LutSlot="${xmlEscape(lutSlot)}" LutFile="${xmlEscape(lutName)}" LutIntensity="${lutIntensity.toFixed(1)}"/>
\t\t<Params Version="1">
${paramRefsXml}
\t\t</Params>
\t</VideoFilterComponent>
${paramDefsXml}
</PremiereData>
`;
}
