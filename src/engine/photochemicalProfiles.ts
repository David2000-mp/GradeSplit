/**
 * Open-Source Photochemical Film Profile Database (Original Scientific Calibrations).
 * Every profile carries full metadata (version, author, license, calibration source)
 * and purely mathematical sensitometric H&D / dye-coupling parameters.
 */

export interface FilmNegativeProfile {
  id: string;
  name: string;
  description: string;
  category: 'negative-color' | 'negative-bw' | 'slide';
  workingColorSpace: 'DWG' | 'Rec709';
  version: string;
  author: string;
  license: string;
  calibrationSource: string;
  // Sensitometric curve & chromatic dye parameters
  gamma: number; // midtone slope (0.85..1.25)
  toe: number; // shadow softness (0..0.35)
  shoulder: number; // highlight roll-off compression (0..0.5)
  saturation: number; // base dye saturation (0..1.35)
  density: number; // subtractive color density (0..0.45)
  shadowTintRgb: [number, number, number]; // subtle shadow dye cast
  midTintRgb: [number, number, number]; // subtle midtone dye cast
  hiTintRgb: [number, number, number]; // subtle highlight dye cast
  // 3x3 chromatic dye coupling matrix (row-major, each row sums to 1.0 to keep neutrals 100% neutral!)
  dyeMatrix: [number, number, number, number, number, number, number, number, number];
  isMonochrome?: boolean;
}

export interface PrintFilmProfile {
  id: string;
  name: string;
  description: string;
  category: 'print';
  workingColorSpace: 'DWG' | 'Rec709';
  version: string;
  author: string;
  license: string;
  calibrationSource: string;
  contrast: number; // 0.85..1.35
  blackFloor: number; // 0..0.06
  whiteClip: number; // 0.92..1.0
  saturation: number; // 0.75..1.25
  density: number; // subtractive density boost (0..0.4)
  shadowSplitRgb: [number, number, number];
  highlightSplitRgb: [number, number, number];
  /** Real print LUT shipped with Resolve (path under its LUT root). Input Cineon log, output Rec.709 2.4. */
  resolveFilmLut?: string;
}

export const FILM_NEGATIVE_PROFILES: FilmNegativeProfile[] = [
  {
    id: 'neutral-250d',
    name: 'Halide 250D (Daylight Cine)',
    description: 'Negativo daylight equilibrado de 250 ISO: pieles orgánicas, sombras limpias y roll-off progresivo.',
    category: 'negative-color',
    workingColorSpace: 'DWG',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Curva sensitométrica H&D estándar daylight D55',
    gamma: 1.02,
    toe: 0.14,
    shoulder: 0.28,
    saturation: 1.04,
    density: 0.14,
    shadowTintRgb: [-0.008, 0.002, 0.010],
    midTintRgb: [0.004, 0.002, -0.005],
    hiTintRgb: [0.010, 0.004, -0.008],
    dyeMatrix: [
      1.04, -0.02, -0.02,
      -0.02, 1.04, -0.02,
      -0.01, -0.04, 1.05,
    ],
  },
  {
    id: 'tungsten-500t',
    name: 'Halide 500T (Tungsten Night)',
    description: 'Negativo 500T cinematográfico: sombras verde-azuladas profundas, altas cálidas y gran rango dinámico.',
    category: 'negative-color',
    workingColorSpace: 'DWG',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Modelo sensitométrico tungsteno 3200K adaptado a D65',
    gamma: 0.98,
    toe: 0.18,
    shoulder: 0.34,
    saturation: 0.98,
    density: 0.22,
    shadowTintRgb: [-0.016, 0.006, 0.018],
    midTintRgb: [-0.004, 0.003, 0.004],
    hiTintRgb: [0.016, 0.005, -0.014],
    dyeMatrix: [
      1.06, -0.04, -0.02,
      -0.03, 1.02, 0.01,
      -0.03, -0.05, 1.08,
    ],
  },
  {
    id: 'autumn-gold-200',
    name: 'Aurelia 200 (Golden Foliage)',
    description: 'Negativo cálido de emulsión clásica: verdes oliváceos, dorados profundos y contraste nostálgico.',
    category: 'negative-color',
    workingColorSpace: 'DWG',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Curva de emulsión daylight cálida de alto acoplamiento rojo-amarillo',
    gamma: 1.04,
    toe: 0.14,
    shoulder: 0.26,
    saturation: 1.05,
    density: 0.18,
    shadowTintRgb: [-0.004, 0.001, 0.005],
    midTintRgb: [0.007, 0.003, -0.008],
    hiTintRgb: [0.013, 0.006, -0.011],
    dyeMatrix: [
      1.05, -0.02, -0.03,
      0.02, 1.00, -0.02,
      -0.02, -0.02, 1.04,
    ],
  },
  {
    id: 'soft-eterna-250',
    name: 'Lumen Soft 250 (Pastel Cine)',
    description: 'Contraste suave y desaturación elegante en altas luces: ideal para cine narrativo y retratos.',
    category: 'negative-color',
    workingColorSpace: 'DWG',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Curva H&D de bajo contraste y acoplamiento suave verde-cian',
    gamma: 0.92,
    toe: 0.22,
    shoulder: 0.38,
    saturation: 0.88,
    density: 0.12,
    shadowTintRgb: [-0.010, 0.005, 0.008],
    midTintRgb: [-0.002, 0.003, 0.000],
    hiTintRgb: [0.006, 0.003, -0.004],
    dyeMatrix: [
      0.98, 0.03, -0.01,
      -0.01, 1.02, -0.01,
      -0.02, 0.03, 0.99,
    ],
  },
  {
    id: 'vivid-slide-100',
    name: 'ChromaSlide 100 (Reversal)',
    description: 'Diapositiva positiva de alto contraste, negros profundos y separación cromática vibrante.',
    category: 'slide',
    workingColorSpace: 'DWG',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Curva sensitométrica reversible de alta densidad',
    gamma: 1.16,
    toe: 0.06,
    shoulder: 0.18,
    saturation: 1.22,
    density: 0.30,
    shadowTintRgb: [-0.008, -0.004, 0.012],
    midTintRgb: [0.004, -0.002, 0.002],
    hiTintRgb: [0.008, 0.002, -0.006],
    dyeMatrix: [
      1.12, -0.07, -0.05,
      -0.04, 1.09, -0.05,
      -0.04, -0.06, 1.10,
    ],
  },
  {
    id: 'silver-400-bw',
    name: 'Argentum 400 (B&W Panchromatic)',
    description: 'Emulsión pancromática de haluro de plata en blanco y negro con curva S clásica y negros ricos.',
    category: 'negative-bw',
    workingColorSpace: 'DWG',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Respuesta espectral pancromática estándar (0.28R + 0.59G + 0.13B)',
    gamma: 1.12,
    toe: 0.14,
    shoulder: 0.26,
    saturation: 0,
    density: 0.15,
    shadowTintRgb: [0, 0, 0],
    midTintRgb: [0, 0, 0],
    hiTintRgb: [0, 0, 0],
    dyeMatrix: [
      1, 0, 0,
      0, 1, 0,
      0, 0, 1,
    ],
    isMonochrome: true,
  },
];

export const PRINT_FILM_PROFILES: PrintFilmProfile[] = [
  {
    id: 'cine-print-d65',
    name: 'Cinema Print D65 (Estándar Sala)',
    description: 'Curva S clásica de copia de proyección 35mm con negros firmes y altas luces cremosas.',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Densitometría de copia positiva estándar D65',
    contrast: 1.12,
    blackFloor: 0.012,
    whiteClip: 0.985,
    saturation: 1.06,
    density: 0.18,
    shadowSplitRgb: [-0.010, 0.003, 0.012],
    highlightSplitRgb: [0.008, 0.003, -0.008],
  },
  {
    id: 'warm-print-d55',
    name: 'Warm Enlarger D55 (Dorado)',
    description: 'Copia positiva cálida con altas luces doradas y sombras profundas ligeramente neutras.',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Densitometría de copia óptica cálida D55',
    contrast: 1.10,
    blackFloor: 0.010,
    whiteClip: 0.985,
    saturation: 1.04,
    density: 0.20,
    shadowSplitRgb: [-0.006, 0.002, 0.008],
    highlightSplitRgb: [0.012, 0.005, -0.012],
  },
  {
    id: 'cool-print-modern',
    name: 'Modern Print (Limpio / Frío)',
    description: 'Separación limpia de sombras frías y blancos puros para ficción contemporánea.',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Densitometría neutra moderna D65',
    contrast: 1.08,
    blackFloor: 0.008,
    whiteClip: 0.992,
    saturation: 1.02,
    density: 0.14,
    shadowSplitRgb: [-0.012, 0.002, 0.015],
    highlightSplitRgb: [0.000, 0.001, 0.002],
  },
  {
    id: 'matte-fade-print',
    name: 'Matte Editorial Print (Faded)',
    description: 'Negros suavemente levantados estilo papel fotográfico mate con medios aterciopelados.',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'GradeSplit Color Lab',
    license: 'MIT Open Color',
    calibrationSource: 'Curva de papel fotográfico mate de baja reflectancia',
    contrast: 0.94,
    blackFloor: 0.045,
    whiteClip: 0.96,
    saturation: 0.92,
    density: 0.10,
    shadowSplitRgb: [-0.006, 0.003, 0.008],
    highlightSplitRgb: [0.010, 0.005, -0.008],
  },
  {
    id: 'resolve-2383-d55',
    name: 'Kodak 2383 D55 · LUT oficial Resolve',
    description: 'Copia real: Rec.709 2.4 → Cineon → LUT "Kodak 2383 D55" que trae DaVinci Resolve (mismas LUT que usan tus PowerGrades).',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'Blackmagic Design (LUT) · GradeSplit (Cineon)',
    license: 'Incluida con DaVinci Resolve',
    calibrationSource: 'Film Looks/Rec709 Kodak 2383 D55.cube',
    resolveFilmLut: 'Film Looks/Rec709 Kodak 2383 D55.cube',
    contrast: 1,
    blackFloor: 0,
    whiteClip: 1,
    saturation: 1,
    density: 0,
    shadowSplitRgb: [0, 0, 0],
    highlightSplitRgb: [0, 0, 0],
  },
  {
    id: 'resolve-2383-d60',
    name: 'Kodak 2383 D60 · LUT oficial Resolve',
    description: 'Copia real: Rec.709 2.4 → Cineon → LUT "Kodak 2383 D60" que trae DaVinci Resolve (mismas LUT que usan tus PowerGrades).',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'Blackmagic Design (LUT) · GradeSplit (Cineon)',
    license: 'Incluida con DaVinci Resolve',
    calibrationSource: 'Film Looks/Rec709 Kodak 2383 D60.cube',
    resolveFilmLut: 'Film Looks/Rec709 Kodak 2383 D60.cube',
    contrast: 1,
    blackFloor: 0,
    whiteClip: 1,
    saturation: 1,
    density: 0,
    shadowSplitRgb: [0, 0, 0],
    highlightSplitRgb: [0, 0, 0],
  },
  {
    id: 'resolve-2383-d65',
    name: 'Kodak 2383 D65 · LUT oficial Resolve',
    description: 'Copia real: Rec.709 2.4 → Cineon → LUT "Kodak 2383 D65" que trae DaVinci Resolve (mismas LUT que usan tus PowerGrades).',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'Blackmagic Design (LUT) · GradeSplit (Cineon)',
    license: 'Incluida con DaVinci Resolve',
    calibrationSource: 'Film Looks/Rec709 Kodak 2383 D65.cube',
    resolveFilmLut: 'Film Looks/Rec709 Kodak 2383 D65.cube',
    contrast: 1,
    blackFloor: 0,
    whiteClip: 1,
    saturation: 1,
    density: 0,
    shadowSplitRgb: [0, 0, 0],
    highlightSplitRgb: [0, 0, 0],
  },
  {
    id: 'resolve-3513-d55',
    name: 'Fuji 3513DI D55 · LUT oficial Resolve',
    description: 'Copia real: Rec.709 2.4 → Cineon → LUT "Fujifilm 3513DI D55" que trae DaVinci Resolve (mismas LUT que usan tus PowerGrades).',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'Blackmagic Design (LUT) · GradeSplit (Cineon)',
    license: 'Incluida con DaVinci Resolve',
    calibrationSource: 'Film Looks/Rec709 Fujifilm 3513DI D55.cube',
    resolveFilmLut: 'Film Looks/Rec709 Fujifilm 3513DI D55.cube',
    contrast: 1,
    blackFloor: 0,
    whiteClip: 1,
    saturation: 1,
    density: 0,
    shadowSplitRgb: [0, 0, 0],
    highlightSplitRgb: [0, 0, 0],
  },
  {
    id: 'resolve-3513-d60',
    name: 'Fuji 3513DI D60 · LUT oficial Resolve',
    description: 'Copia real: Rec.709 2.4 → Cineon → LUT "Fujifilm 3513DI D60" que trae DaVinci Resolve (mismas LUT que usan tus PowerGrades).',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'Blackmagic Design (LUT) · GradeSplit (Cineon)',
    license: 'Incluida con DaVinci Resolve',
    calibrationSource: 'Film Looks/Rec709 Fujifilm 3513DI D60.cube',
    resolveFilmLut: 'Film Looks/Rec709 Fujifilm 3513DI D60.cube',
    contrast: 1,
    blackFloor: 0,
    whiteClip: 1,
    saturation: 1,
    density: 0,
    shadowSplitRgb: [0, 0, 0],
    highlightSplitRgb: [0, 0, 0],
  },
  {
    id: 'resolve-3513-d65',
    name: 'Fuji 3513DI D65 · LUT oficial Resolve',
    description: 'Copia real: Rec.709 2.4 → Cineon → LUT "Fujifilm 3513DI D65" que trae DaVinci Resolve (mismas LUT que usan tus PowerGrades).',
    category: 'print',
    workingColorSpace: 'Rec709',
    version: '1.0.0',
    author: 'Blackmagic Design (LUT) · GradeSplit (Cineon)',
    license: 'Incluida con DaVinci Resolve',
    calibrationSource: 'Film Looks/Rec709 Fujifilm 3513DI D65.cube',
    resolveFilmLut: 'Film Looks/Rec709 Fujifilm 3513DI D65.cube',
    contrast: 1,
    blackFloor: 0,
    whiteClip: 1,
    saturation: 1,
    density: 0,
    shadowSplitRgb: [0, 0, 0],
    highlightSplitRgb: [0, 0, 0],
  },
];

export function getNegativeProfile(id: string): FilmNegativeProfile {
  return FILM_NEGATIVE_PROFILES.find((p) => p.id === id) ?? FILM_NEGATIVE_PROFILES[0];
}

export function getPrintProfile(id: string): PrintFilmProfile {
  return PRINT_FILM_PROFILES.find((p) => p.id === id) ?? PRINT_FILM_PROFILES[0];
}
