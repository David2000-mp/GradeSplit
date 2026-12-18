/** Pure (Electron-free) FFmpeg export helpers, importable from tests. */

/**
 * Explicit Rec.709 limited-range conversion (not left to the encoder's implicit swscale default) plus frame-level
 * colour tags: with FFmpeg >= 7 frame properties override -color_primaries/-color_trc, which were written as "unknown".
 */
export function rec709OutputFilters(intra: boolean): string[] {
  return [
    'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int',
    `format=${intra ? 'yuv422p10le' : 'yuv420p'}`,
    'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv',
  ];
}

export const EXPORT_CODECS = ['h264', 'hevc', 'prores_422_hq', 'dnxhr_hqx'];
