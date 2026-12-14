/**
 * GradeSplitFilm — SSOT .gsfilm.json -> C++17/CUDA Profile Header Generator (Apache-2.0)
 *
 * Reads all 14 canonical .gsfilm.json files from profiles/ and generates
 * core/include/gradesplit_profiles.h so C++17 CPU and CUDA GPU kernels use
 * the EXACT same sensitometric constants as TypeScript — zero manual duplication!
 */

import * as fs from 'fs';
import { emitGenerated, finishCheck } from './ssotEmit';
import * as path from 'path';
import {
  BUILTIN_GSFILM_PROFILES,
  BUILTIN_GSPRINT_PROFILES,
  validateGsFilmProfileJson,
} from '../src/engine/filmProfileRegistry';

const ROOT = path.resolve(__dirname, '..');
const OUT_PATH = path.join(ROOT, 'core', 'include', 'gradesplit_profiles.h');

function f(n: number): string {
  return Number.isInteger(n) ? `${n}.0f` : `${Number(n.toFixed(6))}f`;
}

function fmtCurve(c: {
  dMin: number;
  dMax: number;
  gamma: number;
  logEOffset: number;
  toeSoftness: number;
  shoulderSoftness: number;
}): string {
  return `{${f(c.dMin)}, ${f(c.dMax)}, ${f(c.gamma)}, ${f(c.logEOffset)}, ${f(c.toeSoftness)}, ${f(c.shoulderSoftness)}}`;
}

function fmtArr(arr: readonly number[]): string {
  return `{${arr.map(f).join(', ')}}`;
}

function main(): void {
  for (const p of [...BUILTIN_GSFILM_PROFILES, ...BUILTIN_GSPRINT_PROFILES]) {
    const res = validateGsFilmProfileJson(p);
    if (!res.valid) {
      throw new Error(`Invalid profile ${p.id}: ${res.errors.join('; ')}`);
    }
  }

  const lines: string[] = [];
  lines.push('// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.');
  lines.push('// Source: profiles/**/*.gsfilm.json (14 original Apache-2.0 stocks)');
  lines.push('// Generator: specs/sync_profiles_cpp.ts');
  lines.push('#pragma once');
  lines.push('');
  lines.push('#include <cstdint>');
  lines.push('');
  lines.push('#ifdef __CUDACC__');
  lines.push('#define GSF_HOST_DEVICE __host__ __device__');
  lines.push('#else');
  lines.push('#define GSF_HOST_DEVICE');
  lines.push('#endif');
  lines.push('');
  lines.push('namespace gsfilm {');
  lines.push('');
  lines.push('struct HDChannelCurve {');
  lines.push('  float dMin;');
  lines.push('  float dMax;');
  lines.push('  float gamma;');
  lines.push('  float logEOffset;');
  lines.push('  float toeSoftness;');
  lines.push('  float shoulderSoftness;');
  lines.push('};');
  lines.push('');
  lines.push('struct FilmProfileData {');
  lines.push('  int32_t category; // 0 = negative-color, 1 = slide, 2 = negative-bw');
  lines.push('  int32_t iso;');
  lines.push('  HDChannelCurve curveR;');
  lines.push('  HDChannelCurve curveG;');
  lines.push('  HDChannelCurve curveB;');
  lines.push('  float dirMatrix[9];');
  lines.push('  float subtractiveDensity;');
  lines.push('  float saturation;');
  lines.push('  float tintShadows[3];');
  lines.push('  float tintMidtones[3];');
  lines.push('  float tintHighlights[3];');
  lines.push('  float spectralSensitivity[3];');
  lines.push('};');
  lines.push('');
  lines.push('struct PrintProfileData {');
  lines.push('  HDChannelCurve curveR;');
  lines.push('  HDChannelCurve curveG;');
  lines.push('  HDChannelCurve curveB;');
  lines.push('  float dirMatrix[9];');
  lines.push('  float blackFloor;');
  lines.push('  float whiteClip;');
  lines.push('  float saturation;');
  lines.push('  float subtractiveDensity;');
  lines.push('  float shadowSplitRgb[3];');
  lines.push('  float highlightSplitRgb[3];');
  lines.push('};');
  lines.push('');
  lines.push(`constexpr int32_t kFilmProfileCount = ${BUILTIN_GSFILM_PROFILES.length};`);
  lines.push(`constexpr int32_t kPrintProfileCount = ${BUILTIN_GSPRINT_PROFILES.length};`);
  lines.push('');

  // Host string metadata for OFX Inspector dropdowns
  lines.push('inline const char* kFilmProfileIds[kFilmProfileCount] = {');
  for (const p of BUILTIN_GSFILM_PROFILES) lines.push(`  "${p.id}",`);
  lines.push('};');
  lines.push('');
  lines.push('inline const char* kFilmProfileNames[kFilmProfileCount] = {');
  for (const p of BUILTIN_GSFILM_PROFILES) lines.push(`  "${p.name}",`);
  lines.push('};');
  lines.push('');
  lines.push('inline const char* kPrintProfileIds[kPrintProfileCount] = {');
  for (const p of BUILTIN_GSPRINT_PROFILES) lines.push(`  "${p.id}",`);
  lines.push('};');
  lines.push('');
  lines.push('inline const char* kPrintProfileNames[kPrintProfileCount] = {');
  for (const p of BUILTIN_GSPRINT_PROFILES) lines.push(`  "${p.name}",`);
  lines.push('};');
  lines.push('');

  // Device-callable profile table lookup
  lines.push('GSF_HOST_DEVICE inline FilmProfileData getFilmProfileByIndex(int32_t idx) {');
  lines.push('  switch (idx) {');
  BUILTIN_GSFILM_PROFILES.forEach((p, idx) => {
    const cat = p.category === 'negative-color' ? 0 : p.category === 'slide' ? 1 : 2;
    const spec = p.spectralSensitivity ?? [0.28, 0.59, 0.13];
    lines.push(`    case ${idx}: // ${p.id}`);
    lines.push('      return FilmProfileData{');
    lines.push(`        ${cat}, ${p.iso},`);
    lines.push(`        ${fmtCurve(p.hdCurves.r)},`);
    lines.push(`        ${fmtCurve(p.hdCurves.g)},`);
    lines.push(`        ${fmtCurve(p.hdCurves.b)},`);
    lines.push(`        ${fmtArr(p.dirMatrix)},`);
    lines.push(`        ${f(p.subtractiveDensity)}, ${f(p.saturation)},`);
    lines.push(`        ${fmtArr(p.zoneTint.shadows)},`);
    lines.push(`        ${fmtArr(p.zoneTint.midtones)},`);
    lines.push(`        ${fmtArr(p.zoneTint.highlights)},`);
    lines.push(`        ${fmtArr(spec)}`);
    lines.push('      };');
  });
  lines.push('    default:');
  lines.push('      return getFilmProfileByIndex(1); // gs-daylight-250d');
  lines.push('  }');
  lines.push('}');
  lines.push('');

  lines.push('GSF_HOST_DEVICE inline PrintProfileData getPrintProfileByIndex(int32_t idx) {');
  lines.push('  switch (idx) {');
  BUILTIN_GSPRINT_PROFILES.forEach((p, idx) => {
    lines.push(`    case ${idx}: // ${p.id}`);
    lines.push('      return PrintProfileData{');
    lines.push(`        ${fmtCurve(p.hdCurves.r)},`);
    lines.push(`        ${fmtCurve(p.hdCurves.g)},`);
    lines.push(`        ${fmtCurve(p.hdCurves.b)},`);
    lines.push(`        ${fmtArr(p.dirMatrix)},`);
    lines.push(`        ${f(p.blackFloor)}, ${f(p.whiteClip)}, ${f(p.saturation)}, ${f(p.subtractiveDensity)},`);
    lines.push(`        ${fmtArr(p.shadowSplitRgb)},`);
    lines.push(`        ${fmtArr(p.highlightSplitRgb)}`);
    lines.push('      };');
  });
  lines.push('    default:');
  lines.push('      return getPrintProfileByIndex(0); // gs-print-cinema-d65');
  lines.push('  }');
  lines.push('}');
  lines.push('');
  lines.push('} // namespace gsfilm');
  lines.push('');

  emitGenerated(OUT_PATH, lines.join('\n'));
  if (finishCheck('npm run sync:profiles')) return;
  console.log(
    `[sync_profiles_cpp] OK — ${BUILTIN_GSFILM_PROFILES.length} film + ${BUILTIN_GSPRINT_PROFILES.length} print stocks synced to ${path.relative(ROOT, OUT_PATH)}`
  );
}

main();
