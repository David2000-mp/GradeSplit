// GradeSplitFilm - source/destination window alignment for hosts that hand over images with different bounds (Apache-2.0)
#pragma once

#include <algorithm>
#include <cstddef>

namespace gsfilm {

struct CommonWindow {
  int width = 0;
  int height = 0;
  ptrdiff_t srcOffsetBytes = 0;  // add to the source pixel pointer
  ptrdiff_t dstOffsetBytes = 0;  // add to the destination pixel pointer
};

// OFX getPixelData() points at each image's OWN bounds origin (x1,y1; x2/y2 exclusive). When the source RoD is larger than
// or offset from the output, pixel (0,0) of both buffers is not the same frame position, so align both to the
// intersection. 16 = bytes per float RGBA pixel. Identical bounds give zero offsets (the usual Resolve case).
inline CommonWindow commonWindow(int sx1, int sy1, int sx2, int sy2, int dx1, int dy1, int dx2, int dy2,
                                 ptrdiff_t srcRowBytes, ptrdiff_t dstRowBytes) {
  const int x1 = std::max(sx1, dx1), y1 = std::max(sy1, dy1);
  const int x2 = std::min(sx2, dx2), y2 = std::min(sy2, dy2);
  CommonWindow w;
  w.width = std::max(0, x2 - x1);
  w.height = std::max(0, y2 - y1);
  w.srcOffsetBytes = static_cast<ptrdiff_t>(y1 - sy1) * srcRowBytes + static_cast<ptrdiff_t>(x1 - sx1) * 16;
  w.dstOffsetBytes = static_cast<ptrdiff_t>(y1 - dy1) * dstRowBytes + static_cast<ptrdiff_t>(x1 - dx1) * 16;
  return w;
}

} // namespace gsfilm
