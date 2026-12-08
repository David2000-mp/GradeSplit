/**
 * GradeSplitFilm — Shared GLSL ES 3.00 Primitives & Exact PCG32 PRNG (Apache-2.0)
 *
 * Bit-exact parity with TypeScript (cpuOpticalReference.ts) and C++17/CUDA (Stage 3).
 */

export const FULLSCREEN_VERTEX_SHADER = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const FULLSCREEN_VERTEX_SHADER_FLIP_Y = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

/**
 * Exact PCG32 (32-bit unsigned integer LCG + XSH-RR permutation)
 * Identical bit-for-bit to pcg32Next() in cpuOpticalReference.ts and C++17 uint32_t.
 */
export const GLSL_PCG32_LIB = `
uint pcg32_next(inout uint state) {
  state = state * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

uint pcg32_seed4(uint x, uint y, uint frameIdx, uint userSeed) {
  uint h = x * 374761393u ^ (y * 668265263u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h ^= frameIdx * 2246822519u;
  h = (h ^ (h >> 16u)) * 2654435761u;
  h ^= userSeed * 3266489917u;
  h = (h ^ (h >> 15u)) * 2246822507u;
  uint s = h ^ (h >> 16u);
  pcg32_next(s);
  return s;
}

float pcg32_float01(inout uint state) {
  // 24-bit mantissa uniform [0, 1)
  return float(pcg32_next(state) >> 8u) * (1.0 / 16777216.0);
}

// CLT 3-draw approximate standard normal (mean=0, std=1, bounded [-3, +3], zero log(0) risk)
float pcg32_gauss(inout uint state) {
  float u1 = pcg32_float01(state);
  float u2 = pcg32_float01(state);
  float u3 = pcg32_float01(state);
  return (u1 + u2 + u3 - 1.5) * 2.0;
}
`;

export const GLSL_COLOR_SPACE_LIB = `
float luma709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 display709ToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.4));
}

vec3 linearToDisplay709(vec3 c) {
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.4));
}
`;
