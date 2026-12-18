// GradeSplitFilm — Native Apple Metal GPU Kernels for DaVinci Resolve OpenFX (Apache-2.0)
//
// Equation-for-equation Metal Shading Language (MSL 2.3+) mirror of ofx/src/CudaKernels.cu
// and core/include/gradesplit_optics.hpp:
//   - RGBA16F (half4, 8 B/px) internal working buffers matching OpenEXR / WebGL2 / CUDA
//   - Bit-identical 32-bit PCG32 deterministic PRNG for resolution-independent physical grain & gate weave
//   - Threadgroup-cached 1D separable Halation & Pro-Mist diffusion blurs
//   - 4-level Karis anti-flicker Bloom pyramid (extract + downsample + tent upsample)
//   - Fused Pass 4 (Lens Optics: CA, Pro-Mist, cos^4 Vignette, Film Damage) +
//     Pass 5/6 (PCG32 Film Grain + Hue-Preserving HDR Roll-Off + Display Rec.709 Encode)
//
// Targets: Apple Silicon (M1 / M2 / M3 / M4) & Intel macOS Metal 2.3+ GPUs.

#include <metal_stdlib>
using namespace metal;

// ============================================================================
// HOST-SHARED PARAMETER BLOCK (matches ofx/src/MetalHostBridge.h)
// ============================================================================

struct MetalOpticsParams {
  int32_t width;
  int32_t height;
  int32_t halfWidth;
  int32_t halfHeight;
  uint32_t srcRowFloats;
  uint32_t dstRowFloats;

  uint32_t frameIndex;
  uint32_t grainSeed;
  int32_t grainEnabled;
  int32_t grainFormatIdx;
  int32_t grainIso;
  float grainAmount;
  float grainSize;
  float grainRoughness;
  float grainChroma;
  float grainShadows;
  float grainMidtones;
  float grainHighlights;

  int32_t halationEnabled;
  float halationAmount;
  float halationThreshold;
  float halationRadius;
  float halationHue;
  float halationAmp;

  int32_t bloomEnabled;
  float bloomAmount;
  float bloomThreshold;
  float bloomRadius;
  float bloomWarmth;

  float chromaticAberration;
  float softFocus;
  int32_t vignetteEnabled;
  float vignetteExposure;
  float vignetteRadius;
  float vignetteFeather;
  float vignetteCenterX;
  float vignetteCenterY;

  int32_t damageEnabled;
  float damageGateWeave;
  float damageFlicker;
  float damageDust;
  float damageScratches;
  float damageAging;

  float masterMix;
  int32_t opticsActive;
  int32_t hasHalation;
  int32_t hasBloom;
  int32_t hasDiffuse;
};

struct MetalPassDims {
  int32_t sw;
  int32_t sh;
  int32_t dw;
  int32_t dh;
  float param0;
  float param1;
};

// ============================================================================
// MATH & SANITIZATION HELPERS
// ============================================================================

inline float sanitizeFinite(float v) {
  return (isfinite(v) && v > -1e20f && v < 1e20f) ? v : 0.0f;
}

inline float clamp01(float v) {
  return clamp(sanitizeFinite(v), 0.0f, 1.0f);
}

inline float luma709(float3 c) {
  return 0.2126f * c.x + 0.7152f * c.y + 0.0722f * c.z;
}

inline float smoothstepf(float e0, float e1, float x) {
  const float t = clamp01((x - e0) / max(1e-6f, e1 - e0));
  return t * t * (3.0f - 2.0f * t);
}

inline float linearToDisplayRec709Ch(float v) {
  return pow(clamp01(v), 1.0f / 2.4f);
}

inline float3 softRollHdrRgbHuePreserving(float3 c) {
  const float r = max(0.0f, sanitizeFinite(c.x));
  const float g = max(0.0f, sanitizeFinite(c.y));
  const float b = max(0.0f, sanitizeFinite(c.z));
  const float peak = max(r, max(g, b));
  if (peak <= 0.85f) {
    return float3(r, g, b);
  }
  const float excess = peak - 0.85f;
  const float compressed = 0.85f + (0.15f * excess) / (excess + 0.15f);
  const float sc = compressed / max(peak, 1e-6f);
  return float3(r * sc, g * sc, b * sc);
}

inline float4 loadHalf4(device const half4* buf, int idx) {
  return float4(buf[idx]);
}

inline void storeHalf4(device half4* buf, int idx, float r, float g, float b, float a) {
  buf[idx] = half4(
      half(clamp(sanitizeFinite(r), -65000.0f, 65000.0f)),
      half(clamp(sanitizeFinite(g), -65000.0f, 65000.0f)),
      half(clamp(sanitizeFinite(b), -65000.0f, 65000.0f)),
      half(clamp(sanitizeFinite(a), -65000.0f, 65000.0f)));
}

inline float3 sampleBilinearHalf4(
    device const half4* buf, int width, int height, float u, float v) {
  const float fx = clamp01(u) * float(max(1, width - 1));
  const float fy = clamp01(v) * float(max(1, height - 1));
  const int x0 = int(floor(fx));
  const int y0 = int(floor(fy));
  const int x1 = min(x0 + 1, width - 1);
  const int y1 = min(y0 + 1, height - 1);
  const float tx = fx - float(x0);
  const float ty = fy - float(y0);

  const float3 c00 = loadHalf4(buf, y0 * width + x0).xyz;
  const float3 c10 = loadHalf4(buf, y0 * width + x1).xyz;
  const float3 c01 = loadHalf4(buf, y1 * width + x0).xyz;
  const float3 c11 = loadHalf4(buf, y1 * width + x1).xyz;

  const float3 top = mix(c00, c10, tx);
  const float3 bot = mix(c01, c11, tx);
  return mix(top, bot, ty);
}

inline float3 sampleLinear1DHalf4H(
    device const half4* buf, int width, int rowOffset, float u) {
  const float fx = clamp01(u) * float(max(1, width - 1));
  const int x0 = int(floor(fx));
  const int x1 = min(x0 + 1, width - 1);
  const float tx = fx - float(x0);
  const float3 c0 = loadHalf4(buf, rowOffset + x0).xyz;
  const float3 c1 = loadHalf4(buf, rowOffset + x1).xyz;
  return mix(c0, c1, tx);
}

inline float3 sampleLinear1DHalf4V(
    device const half4* buf, int width, int height, int x, float v) {
  const float fy = clamp01(v) * float(max(1, height - 1));
  const int y0 = int(floor(fy));
  const int y1 = min(y0 + 1, height - 1);
  const float ty = fy - float(y0);
  const float3 c0 = loadHalf4(buf, y0 * width + x).xyz;
  const float3 c1 = loadHalf4(buf, y1 * width + x).xyz;
  return mix(c0, c1, ty);
}

// ============================================================================
// EXACT 32-BIT PCG32 PRNG (BIT-IDENTICAL TO C++ / CUDA / GLSL / TS)
// ============================================================================

inline uint32_t pcg32Next(thread uint32_t& state) {
  state = state * 747796405u + 2891336453u;
  const uint32_t word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

inline uint32_t pcg32Seed4(uint32_t x, uint32_t y, uint32_t frameIdx, uint32_t userSeed) {
  uint32_t h = (x * 374761393u) ^ (y * 668265263u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h ^= frameIdx * 2246822519u;
  h = (h ^ (h >> 16u)) * 2654435761u;
  h ^= userSeed * 3266489917u;
  h = (h ^ (h >> 15u)) * 2246822507u;
  uint32_t s = h ^ (h >> 16u);
  pcg32Next(s);
  return s;
}

inline float pcg32Float01(thread uint32_t& state) {
  return float(pcg32Next(state) >> 8u) * (1.0f / 16777216.0f);
}

inline float pcg32Gauss(thread uint32_t& state) {
  const float u1 = pcg32Float01(state);
  const float u2 = pcg32Float01(state);
  const float u3 = pcg32Float01(state);
  return (u1 + u2 + u3 - 1.5f) * 2.0f;
}

inline float grainPitchForFormat(int32_t fmtIdx, float sizeMul) {
  const float base = fmtIdx == 0 ? 2.2f : (fmtIdx == 1 ? 1.55f : (fmtIdx == 3 ? 0.68f : 1.0f));
  return max(0.5f, base * sizeMul);
}

inline float sampleClusterLattice(float cx, float cy, uint32_t frameIdx, uint32_t seedSalt) {
  const float flx = floor(cx);
  const float fly = floor(cy);
  const float fx = cx - flx;
  const float fy = cy - fly;
  const float ux = fx * fx * (3.0f - 2.0f * fx);
  const float uy = fy * fy * (3.0f - 2.0f * fy);

  const uint32_t x0 = flx > 0.0f ? uint32_t(flx) : 0u;
  const uint32_t y0 = fly > 0.0f ? uint32_t(fly) : 0u;

  uint32_t s00 = pcg32Seed4(x0, y0, frameIdx, seedSalt);
  uint32_t s10 = pcg32Seed4(x0 + 1u, y0, frameIdx, seedSalt);
  uint32_t s01 = pcg32Seed4(x0, y0 + 1u, frameIdx, seedSalt);
  uint32_t s11 = pcg32Seed4(x0 + 1u, y0 + 1u, frameIdx, seedSalt);

  const float g00 = pcg32Gauss(s00);
  const float g10 = pcg32Gauss(s10);
  const float g01 = pcg32Gauss(s01);
  const float g11 = pcg32Gauss(s11);

  const float top = mix(g00, g10, ux);
  const float bot = mix(g01, g11, ux);
  return mix(top, bot, uy);
}

inline float3 applyGrainPixel(float3 cLin, int x, int y, constant MetalOpticsParams& p) {
  if (p.grainEnabled == 0 || p.grainAmount <= 0.001f) return cLin;
  const float px = float(x) + 0.5f;
  const float py = float(y) + 0.5f;
  const float resScale = max(0.5f, float(p.height) / 1080.0f);
  const float pitch = grainPitchForFormat(p.grainFormatIdx, p.grainSize) * resScale;
  const uint32_t fIdx = p.frameIndex > 0u ? p.frameIndex : 1u;
  const uint32_t seed = p.grainSeed;
  const float wCoarse = 0.28f + (0.58f - 0.28f) * clamp01(p.grainRoughness);

  const float gFine = sampleClusterLattice(px / pitch, py / pitch, fIdx, seed ^ 0x9e3779b9u);
  const float gCoarse = sampleClusterLattice(px / (pitch * 2.15f), py / (pitch * 2.15f), fIdx, seed ^ 0x85ebca6bu);
  const float gMono = (gFine * (1.0f - wCoarse) + gCoarse * wCoarse) * 1.18f;

  float gr = gMono;
  float gg = gMono;
  float gb = gMono;
  if (p.grainChroma > 0.001f) {
    const float dp = pitch * 1.35f;
    const float cR = sampleClusterLattice(px / dp, py / dp, fIdx, seed ^ 0xc2b2ae35u);
    const float cG = sampleClusterLattice(px / dp, py / dp, fIdx, seed ^ 0x27d4eb2fu);
    const float cB = sampleClusterLattice(px / dp, py / dp, fIdx, seed ^ 0x165667b1u);
    const float mean = (cR + cG + cB) * 0.33333333f;
    const float k = p.grainChroma * 0.72f;
    gr += (cR - mean) * k;
    gg += (cG - mean) * k;
    gb += (cB - mean) * k;
  }

  const float yDisp = pow(clamp01(luma709(cLin)), 1.0f / 2.4f);
  const float wSh = (1.0f - yDisp) * (1.0f - yDisp) * sqrt(yDisp) * 2.2f * p.grainShadows;
  const float wMid = 4.0f * yDisp * (1.0f - yDisp) * p.grainMidtones;
  const float wHi = yDisp * yDisp * sqrt(max(0.0f, 1.0f - yDisp)) * 2.0f * p.grainHighlights;
  const float zoneMod = clamp(wSh + wMid + wHi, 0.0f, 1.35f);
  const float isoScale = sqrt(clamp(float(p.grainIso), 50.0f, 3200.0f) / 250.0f);
  const float sigma = p.grainAmount * isoScale * zoneMod * 0.14f;

  return float3(
      max(0.0f, cLin.x * exp(clamp(gr * sigma, -0.65f, 0.65f))),
      max(0.0f, cLin.y * exp(clamp(gg * sigma, -0.65f, 0.65f))),
      max(0.0f, cLin.z * exp(clamp(gb * sigma, -0.65f, 0.65f))));
}

inline float3 extractBloomKnee(float3 c, float tLin) {
  const float Y = luma709(c);
  const float knee = 0.12f;
  float soft = clamp(Y - tLin + knee, 0.0f, 2.0f * knee);
  soft = (soft * soft) / (4.0f * knee + 1e-5f);
  const float contrib = max(max(0.0f, Y - tLin), soft);
  const float sc = contrib / max(Y, 1e-5f);
  return c * sc;
}

// ============================================================================
// PASS 1: HALATION EXTRACT + SEPARABLE 1D DUAL-EXPONENTIAL BLUR
// ============================================================================

kernel void kMetalHalationExtract(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;
  const float u = (float(x) + 0.5f) / float(dims.dw);
  const float v = (float(y) + 0.5f) / float(dims.dh);
  const float3 c = sampleBilinearHalf4(src, dims.sw, dims.sh, u, v);
  const float Y = luma709(c);
  const float tLin = pow(clamp(dims.param0, 0.05f, 0.99f), 2.4f);
  const float knee = 0.08f;
  const float gate = smoothstepf(tLin - knee, tLin + knee, Y);
  const float excess = max(0.0f, Y - tLin * 0.85f);
  const float sc = (gate * excess) / max(Y, 1e-5f);
  storeHalf4(dst, y * dims.dw + x, c.x * sc, c.y * sc, c.z * sc, 1.0f);
}

kernel void kMetalHalationBlurH(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]],
    uint tid [[thread_index_in_threadgroup]]) {
  threadgroup float sW[21];
  threadgroup float sInvSum;

  const float radiusPx = dims.param0;
  const float sigma1 = max(0.8f, radiusPx * 0.35f);
  const float sigma2 = max(1.8f, radiusPx * 1.0f);
  const float stride = max(1.0f, radiusPx / 14.0f);

  if (tid == 0u) {
    sW[0] = 1.0f;
    float sum = 1.0f;
    for (int i = 1; i <= 20; ++i) {
      const float d = float(i) * stride;
      const float wt = 0.55f * exp(-d / sigma1) + 0.45f * exp(-d / sigma2);
      sW[i] = wt;
      sum += 2.0f * wt;
    }
    sInvSum = 1.0f / sum;
  }
  threadgroup_barrier(mem_flags::mem_threadgroup);

  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;

  const float invW = 1.0f / float(dims.dw);
  const float u = (float(x) + 0.5f) * invW;
  const int rowOff = y * dims.dw;
  float3 acc = sampleLinear1DHalf4H(src, dims.dw, rowOff, u);
  for (int i = 1; i <= 20; ++i) {
    const float du = float(i) * stride * invW;
    const float wt = sW[i];
    const float3 cp = sampleLinear1DHalf4H(src, dims.dw, rowOff, u + du);
    const float3 cm = sampleLinear1DHalf4H(src, dims.dw, rowOff, u - du);
    acc += (cp + cm) * wt;
  }
  acc *= sInvSum;
  storeHalf4(dst, rowOff + x, acc.x, acc.y, acc.z, 1.0f);
}

kernel void kMetalHalationBlurV(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]],
    uint tid [[thread_index_in_threadgroup]]) {
  threadgroup float sW[21];
  threadgroup float sInvSum;

  const float radiusPx = dims.param0;
  const float sigma1 = max(0.8f, radiusPx * 0.35f);
  const float sigma2 = max(1.8f, radiusPx * 1.0f);
  const float stride = max(1.0f, radiusPx / 14.0f);

  if (tid == 0u) {
    sW[0] = 1.0f;
    float sum = 1.0f;
    for (int i = 1; i <= 20; ++i) {
      const float d = float(i) * stride;
      const float wt = 0.55f * exp(-d / sigma1) + 0.45f * exp(-d / sigma2);
      sW[i] = wt;
      sum += 2.0f * wt;
    }
    sInvSum = 1.0f / sum;
  }
  threadgroup_barrier(mem_flags::mem_threadgroup);

  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;

  const float invH = 1.0f / float(dims.dh);
  const float v = (float(y) + 0.5f) * invH;
  float3 acc = sampleLinear1DHalf4V(src, dims.dw, dims.dh, x, v);
  for (int i = 1; i <= 20; ++i) {
    const float dv = float(i) * stride * invH;
    const float wt = sW[i];
    const float3 cp = sampleLinear1DHalf4V(src, dims.dw, dims.dh, x, v + dv);
    const float3 cm = sampleLinear1DHalf4V(src, dims.dw, dims.dh, x, v - dv);
    acc += (cp + cm) * wt;
  }
  acc *= sInvSum;
  storeHalf4(dst, y * dims.dw + x, acc.x, acc.y, acc.z, 1.0f);
}

// ============================================================================
// PASS 2: BLOOM PYRAMID (KARIS ANTI-FLICKER + DOWNSAMPLE + TENT UPSAMPLE)
// ============================================================================

kernel void kMetalBloomExtractKaris(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;
  const float u = (float(x) + 0.5f) / float(dims.dw);
  const float v = (float(y) + 0.5f) / float(dims.dh);
  const float hx = 0.5f / float(dims.sw);
  const float hy = 0.5f / float(dims.sh);
  const float tLin = pow(clamp(dims.param0, 0.1f, 0.99f), 2.4f);

  const float3 c0 = extractBloomKnee(sampleBilinearHalf4(src, dims.sw, dims.sh, u - hx, v - hy), tLin);
  const float3 c1 = extractBloomKnee(sampleBilinearHalf4(src, dims.sw, dims.sh, u + hx, v - hy), tLin);
  const float3 c2 = extractBloomKnee(sampleBilinearHalf4(src, dims.sw, dims.sh, u - hx, v + hy), tLin);
  const float3 c3 = extractBloomKnee(sampleBilinearHalf4(src, dims.sw, dims.sh, u + hx, v + hy), tLin);

  const float w0 = 1.0f / (1.0f + luma709(c0));
  const float w1 = 1.0f / (1.0f + luma709(c1));
  const float w2 = 1.0f / (1.0f + luma709(c2));
  const float w3 = 1.0f / (1.0f + luma709(c3));
  const float invW = 1.0f / max(w0 + w1 + w2 + w3, 1e-5f);
  const float3 out = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) * invW;
  storeHalf4(dst, y * dims.dw + x, out.x, out.y, out.z, 1.0f);
}

kernel void kMetalBloomDownsample(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;
  const float u = (float(x) + 0.5f) / float(dims.dw);
  const float v = (float(y) + 0.5f) / float(dims.dh);
  const float dx = 1.0f / float(dims.sw);
  const float dy = 1.0f / float(dims.sh);

  const float3 c00 = sampleBilinearHalf4(src, dims.sw, dims.sh, u, v);
  const float3 cl  = sampleBilinearHalf4(src, dims.sw, dims.sh, u - dx, v);
  const float3 cr  = sampleBilinearHalf4(src, dims.sw, dims.sh, u + dx, v);
  const float3 cu  = sampleBilinearHalf4(src, dims.sw, dims.sh, u, v - dy);
  const float3 cd  = sampleBilinearHalf4(src, dims.sw, dims.sh, u, v + dy);
  const float3 c1  = sampleBilinearHalf4(src, dims.sw, dims.sh, u - dx, v - dy);
  const float3 c2  = sampleBilinearHalf4(src, dims.sw, dims.sh, u + dx, v - dy);
  const float3 c3  = sampleBilinearHalf4(src, dims.sw, dims.sh, u - dx, v + dy);
  const float3 c4  = sampleBilinearHalf4(src, dims.sw, dims.sh, u + dx, v + dy);

  const float3 out = c00 * 0.25f + (cl + cr + cu + cd) * 0.125f + (c1 + c2 + c3 + c4) * 0.0625f;
  storeHalf4(dst, y * dims.dw + x, out.x, out.y, out.z, 1.0f);
}

kernel void kMetalBloomUpsample(
    device const half4* low [[buffer(0)]],
    device const half4* high [[buffer(1)]],
    device half4* dst [[buffer(2)]],
    constant MetalPassDims& dims [[buffer(3)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;
  const float u = (float(x) + 0.5f) / float(dims.dw);
  const float v = (float(y) + 0.5f) / float(dims.dh);
  const float radiusW = dims.param0;
  const float spread = 0.75f + 0.65f * radiusW;
  const float dx = spread / float(dims.sw);
  const float dy = spread / float(dims.sh);

  const float3 c00 = sampleBilinearHalf4(low, dims.sw, dims.sh, u, v);
  const float3 cl  = sampleBilinearHalf4(low, dims.sw, dims.sh, u - dx, v);
  const float3 cr  = sampleBilinearHalf4(low, dims.sw, dims.sh, u + dx, v);
  const float3 cu  = sampleBilinearHalf4(low, dims.sw, dims.sh, u, v - dy);
  const float3 cd  = sampleBilinearHalf4(low, dims.sw, dims.sh, u, v + dy);
  const float3 c1  = sampleBilinearHalf4(low, dims.sw, dims.sh, u - dx, v - dy);
  const float3 c2  = sampleBilinearHalf4(low, dims.sw, dims.sh, u + dx, v - dy);
  const float3 c3  = sampleBilinearHalf4(low, dims.sw, dims.sh, u - dx, v + dy);
  const float3 c4  = sampleBilinearHalf4(low, dims.sw, dims.sh, u + dx, v + dy);

  const float3 up = (c00 * 4.0f + (cl + cr + cu + cd) * 2.0f + (c1 + c2 + c3 + c4)) * 0.0625f;
  const float3 hPx = loadHalf4(high, y * dims.dw + x).xyz;
  const float3 out = (hPx + up * radiusW) * 0.65f;
  storeHalf4(dst, y * dims.dw + x, out.x, out.y, out.z, 1.0f);
}

// ============================================================================
// PASS 3: COMBINE HALATION + BLOOM & PRO-MIST DIFFUSION BLUR
// ============================================================================

kernel void kMetalCombineHalationBloom(
    device const half4* base [[buffer(0)]],
    device const half4* hal [[buffer(1)]],
    device const half4* blm [[buffer(2)]],
    device half4* dst [[buffer(3)]],
    constant MetalOpticsParams& p [[buffer(4)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= p.width || y >= p.height) return;

  const float u = (float(x) + 0.5f) / float(p.width);
  const float v = (float(y) + 0.5f) / float(p.height);
  const float4 b4 = loadHalf4(base, y * p.width + x);
  float3 c = max(float3(0.0f), b4.xyz);

  if (p.hasHalation != 0 && p.halationEnabled != 0 && p.halationAmount > 0.001f) {
    const float3 hS = sampleBilinearHalf4(hal, p.halfWidth, p.halfHeight, u, v);
    const float sG = clamp(0.26f + p.halationHue * 0.35f, 0.06f, 0.62f);
    const float sB = clamp(0.04f + p.halationHue * 0.08f, 0.0f, 0.16f);
    const float hE = 0.45f * hS.x + 0.40f * hS.y + 0.15f * hS.z;
    const float gain = p.halationAmount * p.halationAmp * 0.85f;
    c.x += (hE * 0.65f + hS.x * 0.35f) * gain;
    c.y += (hE * 0.65f + hS.y * 0.35f) * sG * gain;
    c.z += (hE * 0.65f + hS.z * 0.35f) * sB * gain;
  }

  if (p.hasBloom != 0 && p.bloomEnabled != 0 && p.bloomAmount > 0.001f) {
    const float3 blS = sampleBilinearHalf4(blm, p.halfWidth, p.halfHeight, u, v);
    float3 tint = float3(
        1.0f + 0.18f * p.bloomWarmth,
        1.0f + 0.04f * p.bloomWarmth,
        1.0f - 0.18f * p.bloomWarmth);
    const float normL = max(0.2f, luma709(tint));
    tint /= normL;
    c += blS * tint * (p.bloomAmount * 0.68f);
  }

  // Smooth highlight shoulder matching combineHalationBloomPixel
  c = max(float3(0.0f), c);
  const float3 over = max(float3(0.0f), c - 0.90f);
  const float3 out = select(c, 0.90f + (0.10f * over) / (over + 0.10f), c > 0.90f);
  storeHalf4(dst, y * p.width + x, out.x, out.y, out.z, b4.w);
}

kernel void kMetalDiffuseDownsample(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;
  const float u = (float(x) + 0.5f) / float(dims.dw);
  const float v = (float(y) + 0.5f) / float(dims.dh);
  const float3 c = sampleBilinearHalf4(src, dims.sw, dims.sh, u, v);
  storeHalf4(dst, y * dims.dw + x, c.x, c.y, c.z, 1.0f);
}

kernel void kMetalDiffuseBlurH(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]],
    uint tid [[thread_index_in_threadgroup]]) {
  threadgroup float sW[8];
  threadgroup float sInvSum;

  const float sigma = dims.param0;
  const float inv2s2 = 1.0f / (2.0f * sigma * sigma);
  const float stepPx = max(1.0f, sigma * 0.45f);

  if (tid == 0u) {
    sW[0] = 1.0f;
    float sum = 1.0f;
    for (int i = 1; i <= 7; ++i) {
      const float d = float(i) * stepPx;
      const float wt = exp(-d * d * inv2s2);
      sW[i] = wt;
      sum += 2.0f * wt;
    }
    sInvSum = 1.0f / sum;
  }
  threadgroup_barrier(mem_flags::mem_threadgroup);

  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;

  const float invW = 1.0f / float(dims.dw);
  const float u = (float(x) + 0.5f) * invW;
  const int rowOff = y * dims.dw;
  float3 acc = sampleLinear1DHalf4H(src, dims.dw, rowOff, u);
  for (int i = 1; i <= 7; ++i) {
    const float du = float(i) * stepPx * invW;
    const float wt = sW[i];
    acc += (sampleLinear1DHalf4H(src, dims.dw, rowOff, u + du) +
            sampleLinear1DHalf4H(src, dims.dw, rowOff, u - du)) * wt;
  }
  acc *= sInvSum;
  storeHalf4(dst, rowOff + x, acc.x, acc.y, acc.z, 1.0f);
}

kernel void kMetalDiffuseBlurV(
    device const half4* src [[buffer(0)]],
    device half4* dst [[buffer(1)]],
    constant MetalPassDims& dims [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]],
    uint tid [[thread_index_in_threadgroup]]) {
  threadgroup float sW[8];
  threadgroup float sInvSum;

  const float sigma = dims.param0;
  const float inv2s2 = 1.0f / (2.0f * sigma * sigma);
  const float stepPx = max(1.0f, sigma * 0.45f);

  if (tid == 0u) {
    sW[0] = 1.0f;
    float sum = 1.0f;
    for (int i = 1; i <= 7; ++i) {
      const float d = float(i) * stepPx;
      const float wt = exp(-d * d * inv2s2);
      sW[i] = wt;
      sum += 2.0f * wt;
    }
    sInvSum = 1.0f / sum;
  }
  threadgroup_barrier(mem_flags::mem_threadgroup);

  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= dims.dw || y >= dims.dh) return;

  const float invH = 1.0f / float(dims.dh);
  const float v = (float(y) + 0.5f) * invH;
  float3 acc = sampleLinear1DHalf4V(src, dims.dw, dims.dh, x, v);
  for (int i = 1; i <= 7; ++i) {
    const float dv = float(i) * stepPx * invH;
    const float wt = sW[i];
    acc += (sampleLinear1DHalf4V(src, dims.dw, dims.dh, x, v + dv) +
            sampleLinear1DHalf4V(src, dims.dw, dims.dh, x, v - dv)) * wt;
  }
  acc *= sInvSum;
  storeHalf4(dst, y * dims.dw + x, acc.x, acc.y, acc.z, 1.0f);
}

// ============================================================================
// PASS 4+5+6 FUSED: LENS OPTICS + PCG32 GRAIN + HDR ROLL-OFF + REC.709 ENCODE
// ============================================================================

kernel void kMetalOpticsGrainAndDisplayEncode(
    device const float* origBaseDisp [[buffer(0)]],
    device const half4* src [[buffer(1)]],
    device const half4* diffHalf [[buffer(2)]],
    device float* dst [[buffer(3)]],
    constant MetalOpticsParams& p [[buffer(4)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int x = int(gid.x);
  const int y = int(gid.y);
  if (x >= p.width || y >= p.height) return;

  const float4 centerPx = loadHalf4(src, y * p.width + x);
  float3 c = centerPx.xyz;

  if (p.opticsActive != 0) {
    float u = (float(x) + 0.5f) / float(p.width);
    float v = (float(y) + 0.5f) / float(p.height);
    const uint32_t fIdx = p.frameIndex > 0u ? p.frameIndex : 1u;
    const uint32_t seed = p.grainSeed;

    if (p.damageEnabled != 0 && p.damageGateWeave > 0.001f) {
      uint32_t sw = pcg32Seed4(17u, 31u, fIdx, seed ^ 0x517cc1b7u);
      u = clamp(u + (pcg32Float01(sw) - 0.5f) * 0.0042f * p.damageGateWeave, 0.001f, 0.999f);
      v = clamp(v + (pcg32Float01(sw) - 0.5f) * 0.0032f * p.damageGateWeave, 0.001f, 0.999f);
    }

    if (p.chromaticAberration > 0.001f) {
      const float dx = u - 0.5f;
      const float dy = v - 0.5f;
      const float r2 = dx * dx + dy * dy;
      const float k = p.chromaticAberration * 0.018f;
      c.x = sampleBilinearHalf4(src, p.width, p.height, clamp01(u - dx * k * r2), clamp01(v - dy * k * r2)).x;
      c.y = sampleBilinearHalf4(src, p.width, p.height, u, v).y;
      c.z = sampleBilinearHalf4(src, p.width, p.height, clamp01(u + dx * k * r2), clamp01(v + dy * k * r2)).z;
    } else {
      c = sampleBilinearHalf4(src, p.width, p.height, u, v);
    }
    c = max(float3(0.0f), c);

    if (p.softFocus > 0.001f && p.hasDiffuse != 0) {
      const float3 diff = sampleBilinearHalf4(diffHalf, p.halfWidth, p.halfHeight, u, v);
      const float k = clamp01(p.softFocus) * 0.34f;
      const float hiBoost = 1.0f + clamp01(luma709(diff) * 1.4f) * 0.35f;
      const float blend = k * 0.55f;
      c = max(float3(0.0f), c * (1.0f - blend) + max(float3(0.0f), diff) * (blend * hiBoost));
    }

    if (p.vignetteEnabled != 0 && fabs(p.vignetteExposure) > 0.002f) {
      const float aspect = float(p.width) / max(1.0f, float(p.height));
      const float ddx = (u - p.vignetteCenterX) * aspect;
      const float ddy = v - p.vignetteCenterY;
      const float dist = sqrt(ddx * ddx + ddy * ddy) / max(0.5f, 0.5f * aspect);
      const float feather = max(0.08f, p.vignetteFeather);
      const float t = clamp01((dist - p.vignetteRadius * 0.65f) / feather);
      const float cosT = cos(t * 1.04719755f);
      const float falloff = 1.0f - (cosT * cosT * cosT * cosT);
      const float gain = 1.0f + (exp2(p.vignetteExposure) - 1.0f) * clamp01(falloff * 1.0666f);
      c *= gain;
    }

    if (p.damageEnabled != 0) {
      if (p.damageFlicker > 0.001f) {
        uint32_t sf = pcg32Seed4(99u, 13u, fIdx, seed ^ 0x1b873593u);
        c *= exp2((pcg32Float01(sf) - 0.5f) * 0.09f * p.damageFlicker);
      }
      if (p.damageDust > 0.001f) {
        const float gx = floor(u * 84.0f);
        const float gy = floor(v * 48.0f);
        uint32_t sd = pcg32Seed4(uint32_t(gx), uint32_t(gy), fIdx, seed ^ 0x4cf5ad43u);
        if (pcg32Float01(sd) > 0.9965f - p.damageDust * 0.0045f) {
          const float fx = (u * 84.0f - gx) - 0.5f;
          const float fy = (v * 48.0f - gy) - 0.5f;
          const float speck = smoothstepf(0.18f, 0.02f, sqrt(fx * fx + fy * fy));
          const float pol = pcg32Float01(sd) > 0.55f ? 0.85f : 0.0f;
          c = mix(c, float3(pol), speck * p.damageDust * 0.72f);
        }
      }
      if (p.damageScratches > 0.001f) {
        const float col = floor(u * 260.0f);
        uint32_t ss = pcg32Seed4(uint32_t(col), 7u, fIdx / 2u, seed ^ 0x6c8e9cf5u);
        if (pcg32Float01(ss) > 0.994f - p.damageScratches * 0.006f) {
          const float xDist = fabs((u * 260.0f - col) - 0.5f);
          const float line = smoothstepf(0.20f, 0.0f, xDist) * (0.45f + 0.55f * sin(v * 19.0f + float(fIdx)));
          const float k = clamp01(line) * p.damageScratches * 0.42f;
          c = mix(c, c * 0.25f + 0.55f, k);
        }
      }
      if (p.damageAging > 0.001f) {
        c.x *= 1.0f + p.damageAging * 0.05f;
        c.y *= 1.0f + p.damageAging * 0.015f;
        c.z *= 1.0f - p.damageAging * 0.06f;
      }
    }
    c = max(float3(0.0f), c);
  }

  c = applyGrainPixel(c, x, y, p);
  const float3 rolled = softRollHdrRgbHuePreserving(c);
  float3 disp = float3(
      linearToDisplayRec709Ch(rolled.x),
      linearToDisplayRec709Ch(rolled.y),
      linearToDisplayRec709Ch(rolled.z));

  const float mMix = clamp01(p.masterMix);
  if (mMix < 0.999f) {
    const uint32_t sOff = uint32_t(y) * p.srcRowFloats + uint32_t(x) * 4u;
    const float3 baseDisp = float3(
        sanitizeFinite(origBaseDisp[sOff + 0u]),
        sanitizeFinite(origBaseDisp[sOff + 1u]),
        sanitizeFinite(origBaseDisp[sOff + 2u]));
    disp = mix(baseDisp, disp, mMix);
  }

  const uint32_t dOff = uint32_t(y) * p.dstRowFloats + uint32_t(x) * 4u;
  dst[dOff + 0u] = disp.x;
  dst[dOff + 1u] = disp.y;
  dst[dOff + 2u] = disp.z;
  dst[dOff + 3u] = centerPx.w;
}

// ============================================================================
// UTILITY: 80x45 RAW CLIP THUMBNAIL CAPTURE (REFERENCE MATCH)
// ============================================================================

kernel void kMetalSampleRawThumb80x45(
    device const float* src [[buffer(0)]],
    device float* dstRgb3 [[buffer(1)]],
    constant MetalOpticsParams& p [[buffer(2)]],
    uint2 gid [[thread_position_in_grid]]) {
  const int tx = int(gid.x);
  const int ty = int(gid.y);
  if (tx >= 80 || ty >= 45) return;
  const int sx = min(p.width - 1, int((float(tx) + 0.5f) * float(p.width) / 80.0f));
  const int sy = min(p.height - 1, int((float(ty) + 0.5f) * float(p.height) / 45.0f));
  const uint32_t sOff = uint32_t(sy) * p.srcRowFloats + uint32_t(sx) * 4u;
  const uint32_t o = uint32_t(ty * 80 + tx) * 3u;
  dstRgb3[o + 0u] = sanitizeFinite(src[sOff + 0u]);
  dstRgb3[o + 1u] = sanitizeFinite(src[sOff + 1u]);
  dstRgb3[o + 2u] = sanitizeFinite(src[sOff + 2u]);
}
