/**
 * GradeSplitFilm — SSOT Parameter Generator (Apache-2.0)
 *
 * Reads specs/film_params.schema.json and generates:
 *   1. src/engine/generated/filmParams.generated.ts  (TypeScript types, defaults, specs, clamp/validate)
 *   2. core/include/gradesplit_params.h             (C++17 / OpenFX struct + parameter IDs)
 *   3. docs/SSOT_PARAMS.md                          (Human-readable contract reference)
 *
 * Run with: npm run sync:params
 */

import * as fs from 'fs';
import * as path from 'path';

interface SectionDef {
  id: string;
  label: string;
  order: number;
  description: string;
}

interface ParamDef {
  key: string;
  ofxId: string;
  section: string;
  type: 'float' | 'int' | 'bool' | 'enum' | 'string';
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  default: number | boolean | string;
  enumValues?: string[];
  description: string;
}

interface OfxUiParamDef {
  key: string;
  ofxId: string;
  type: string;
  label: string;
  description: string;
}

interface SchemaFile {
  schemaVersion: string;
  ecosystem: string;
  license: string;
  plugin: {
    bundleName: string;
    ofxIdentifier: string;
    ofxCategory: string;
    ofxLabel: string;
    versionMajor: number;
    versionMinor: number;
  };
  ofxUiParameters?: OfxUiParamDef[];
  sections: SectionDef[];
  parameters: ParamDef[];
}

const ROOT = path.resolve(__dirname, '..');
const SCHEMA_PATH = path.join(ROOT, 'specs', 'film_params.schema.json');
const TS_OUT = path.join(ROOT, 'src', 'engine', 'generated', 'filmParams.generated.ts');
const CPP_OUT = path.join(ROOT, 'core', 'include', 'gradesplit_params.h');
const DOC_OUT = path.join(ROOT, 'docs', 'SSOT_PARAMS.md');

function assertValidSchema(schema: SchemaFile): void {
  const seenKeys = new Set<string>();
  const seenOfxIds = new Set<string>();
  const validSections = new Set(schema.sections.map((s) => s.id));

  for (const p of schema.parameters) {
    if (seenKeys.has(p.key)) {
      throw new Error(`Duplicate parameter key: ${p.key}`);
    }
    seenKeys.add(p.key);

    if (seenOfxIds.has(p.ofxId)) {
      throw new Error(`Duplicate OpenFX parameter ID: ${p.ofxId}`);
    }
    if (p.ofxId.length > 32 || !/^[a-z0-9_]+$/.test(p.ofxId)) {
      throw new Error(`Invalid OpenFX parameter ID "${p.ofxId}" (must be <= 32 chars, [a-z0-9_])`);
    }
    seenOfxIds.add(p.ofxId);

    if (!validSections.has(p.section)) {
      throw new Error(`Parameter "${p.key}" references unknown section "${p.section}"`);
    }
    const [secPrefix] = p.key.split('.');
    if (secPrefix !== p.section) {
      throw new Error(`Parameter key "${p.key}" prefix must match section "${p.section}"`);
    }
    if ((p.type === 'float' || p.type === 'int') && (p.min === undefined || p.max === undefined)) {
      throw new Error(`Numeric parameter "${p.key}" requires min and max`);
    }
    if (p.type === 'enum' && (!p.enumValues || !p.enumValues.includes(String(p.default)))) {
      throw new Error(`Enum parameter "${p.key}" default must be in enumValues`);
    }
  }

  for (const u of schema.ofxUiParameters ?? []) {
    if (seenOfxIds.has(u.ofxId)) {
      throw new Error(`Duplicate OpenFX UI parameter ID: ${u.ofxId}`);
    }
    if (u.ofxId.length > 32 || !/^[a-z0-9_]+$/.test(u.ofxId)) {
      throw new Error(`Invalid OpenFX UI parameter ID "${u.ofxId}"`);
    }
    seenOfxIds.add(u.ofxId);
  }
}

function groupBySection(schema: SchemaFile): Map<string, ParamDef[]> {
  const map = new Map<string, ParamDef[]>();
  for (const s of schema.sections) map.set(s.id, []);
  for (const p of schema.parameters) {
    map.get(p.section)!.push(p);
  }
  return map;
}

function toTsType(p: ParamDef): string {
  switch (p.type) {
    case 'float':
    case 'int':
      return 'number';
    case 'bool':
      return 'boolean';
    case 'string':
      return 'string';
    case 'enum':
      return p.enumValues!.map((v) => `'${v}'`).join(' | ');
  }
}

function toCppType(p: ParamDef): string {
  switch (p.type) {
    case 'float':
      return 'float';
    case 'int':
      return 'int32_t';
    case 'bool':
      return 'bool';
    case 'enum':
      return 'int32_t';
    case 'string':
      return 'char';
  }
}

function toUpperSnake(s: string): string {
  return s.replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();
}

function generateTypeScript(schema: SchemaFile): string {
  const bySection = groupBySection(schema);
  const lines: string[] = [];

  lines.push('/* eslint-disable */');
  lines.push('// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.');
  lines.push(`// Source: specs/film_params.schema.json (v${schema.schemaVersion})`);
  lines.push(`// Ecosystem: ${schema.ecosystem} · License: ${schema.license}`);
  lines.push('');
  lines.push(`export const GSF_SCHEMA_VERSION = '${schema.schemaVersion}' as const;`);
  lines.push(`export const GSF_PLUGIN_BUNDLE = '${schema.plugin.bundleName}' as const;`);
  lines.push(`export const GSF_OFX_IDENTIFIER = '${schema.plugin.ofxIdentifier}' as const;`);
  lines.push(`export const GSF_OFX_CATEGORY = '${schema.plugin.ofxCategory}' as const;`);
  lines.push('');
  lines.push(
    `export type StudioSectionId = ${schema.sections.map((s) => `'${s.id}'`).join(' | ')};`
  );
  lines.push('');
  lines.push('export interface StudioSectionMeta {');
  lines.push('  id: StudioSectionId;');
  lines.push('  label: string;');
  lines.push('  order: number;');
  lines.push('  description: string;');
  lines.push('}');
  lines.push('');
  lines.push(
    `export const STUDIO_SECTIONS: readonly StudioSectionMeta[] = ${JSON.stringify(
      schema.sections,
      null,
      2
    )} as const;`
  );
  lines.push('');
  lines.push('export interface FilmParamSpec {');
  lines.push('  key: string;');
  lines.push('  ofxId: string;');
  lines.push('  section: StudioSectionId;');
  lines.push("  type: 'float' | 'int' | 'bool' | 'enum' | 'string';");
  lines.push('  label: string;');
  lines.push('  unit?: string;');
  lines.push('  min?: number;');
  lines.push('  max?: number;');
  lines.push('  step?: number;');
  lines.push('  default: number | boolean | string;');
  lines.push('  enumValues?: readonly string[];');
  lines.push('  description: string;');
  lines.push('}');
  lines.push('');
  lines.push(
    `export const FILM_PARAM_SPECS: readonly FilmParamSpec[] = ${JSON.stringify(
      schema.parameters,
      null,
      2
    )} as const;`
  );
  lines.push('');

  // Interface per section
  lines.push('export interface GradeSplitFilmParams {');
  for (const sec of schema.sections) {
    const params = bySection.get(sec.id)!;
    lines.push(`  ${sec.id}: {`);
    for (const p of params) {
      const field = p.key.split('.')[1];
      lines.push(`    ${field}: ${toTsType(p)};`);
    }
    lines.push('  };');
  }
  lines.push('}');
  lines.push('');

  // Defaults object
  lines.push('export const DEFAULT_FILM_PARAMS: GradeSplitFilmParams = {');
  for (const sec of schema.sections) {
    const params = bySection.get(sec.id)!;
    lines.push(`  ${sec.id}: {`);
    for (const p of params) {
      const field = p.key.split('.')[1];
      lines.push(`    ${field}: ${JSON.stringify(p.default)},`);
    }
    lines.push('  },');
  }
  lines.push('};');
  lines.push('');

  // Validation and clamping helpers
  lines.push('export interface FilmParamsValidationResult {');
  lines.push('  valid: boolean;');
  lines.push('  errors: string[];');
  lines.push('}');
  lines.push('');
  lines.push(
    'export function clampFilmParams(input: Partial<GradeSplitFilmParams>): GradeSplitFilmParams {'
  );
  lines.push('  const out: any = {');
  for (const sec of schema.sections) {
    lines.push(`    ${sec.id}: { ...DEFAULT_FILM_PARAMS.${sec.id}, ...(input.${sec.id} ?? {}) },`);
  }
  lines.push('  };');
  lines.push('  for (const spec of FILM_PARAM_SPECS) {');
  lines.push("    const [sec, field] = spec.key.split('.');");
  lines.push('    const val = out[sec][field];');
  lines.push("    if (spec.type === 'float' || spec.type === 'int') {");
  lines.push(
    '      let n = typeof val === "number" && Number.isFinite(val) ? val : (spec.default as number);'
  );
  lines.push('      if (spec.min !== undefined) n = Math.max(spec.min, n);');
  lines.push('      if (spec.max !== undefined) n = Math.min(spec.max, n);');
  lines.push("      if (spec.type === 'int') n = Math.round(n);");
  lines.push('      out[sec][field] = n;');
  lines.push("    } else if (spec.type === 'bool') {");
  lines.push('      out[sec][field] = Boolean(val);');
  lines.push("    } else if (spec.type === 'enum' && spec.enumValues) {");
  lines.push(
    '      out[sec][field] = spec.enumValues.includes(String(val)) ? String(val) : spec.default;'
  );
  lines.push("    } else if (spec.type === 'string') {");
  lines.push(
    '      out[sec][field] = typeof val === "string" && val.length > 0 ? val : spec.default;'
  );
  lines.push('    }');
  lines.push('  }');
  lines.push('  return out as GradeSplitFilmParams;');
  lines.push('}');
  lines.push('');
  lines.push(
    'export function validateFilmParams(params: GradeSplitFilmParams): FilmParamsValidationResult {'
  );
  lines.push('  const errors: string[] = [];');
  lines.push('  for (const spec of FILM_PARAM_SPECS) {');
  lines.push("    const [sec, field] = spec.key.split('.');");
  lines.push('    const sectionObj = (params as any)?.[sec];');
  lines.push('    if (!sectionObj || !(field in sectionObj)) {');
  lines.push('      errors.push(`Missing parameter ${spec.key}`);');
  lines.push('      continue;');
  lines.push('    }');
  lines.push('    const val = sectionObj[field];');
  lines.push("    if (spec.type === 'float' || spec.type === 'int') {");
  lines.push('      if (typeof val !== "number" || !Number.isFinite(val)) {');
  lines.push('        errors.push(`${spec.key} must be a finite number`);');
  lines.push('      } else {');
  lines.push('        if (spec.min !== undefined && val < spec.min - 1e-6) errors.push(`${spec.key} (${val}) < min (${spec.min})`);');
  lines.push('        if (spec.max !== undefined && val > spec.max + 1e-6) errors.push(`${spec.key} (${val}) > max (${spec.max})`);');
  lines.push('      }');
  lines.push("    } else if (spec.type === 'bool') {");
  lines.push('      if (typeof val !== "boolean") errors.push(`${spec.key} must be boolean`);');
  lines.push("    } else if (spec.type === 'enum' && spec.enumValues) {");
  lines.push('      if (!spec.enumValues.includes(String(val))) errors.push(`${spec.key} invalid enum "${val}"`);');
  lines.push("    } else if (spec.type === 'string') {");
  lines.push('      if (typeof val !== "string" || val.length === 0) errors.push(`${spec.key} must be non-empty string`);');
  lines.push('    }');
  lines.push('  }');
  lines.push('  return { valid: errors.length === 0, errors };');
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

function generateCppHeader(schema: SchemaFile): string {
  const bySection = groupBySection(schema);
  const lines: string[] = [];

  lines.push('// AUTO-GENERATED FILE — DO NOT EDIT DIRECTLY.');
  lines.push(`// Source: specs/film_params.schema.json (v${schema.schemaVersion})`);
  lines.push(`// Ecosystem: ${schema.ecosystem} · License: ${schema.license}`);
  lines.push('#pragma once');
  lines.push('');
  lines.push('#include <cstdint>');
  lines.push('');
  lines.push('namespace gsfilm {');
  lines.push('');
  lines.push(`constexpr const char* kSchemaVersion = "${schema.schemaVersion}";`);
  lines.push(`constexpr const char* kPluginBundle = "${schema.plugin.bundleName}";`);
  lines.push(`constexpr const char* kOfxIdentifier = "${schema.plugin.ofxIdentifier}";`);
  lines.push(`constexpr const char* kOfxCategory = "${schema.plugin.ofxCategory}";`);
  lines.push(`constexpr const char* kOfxLabel = "${schema.plugin.ofxLabel}";`);
  lines.push(`constexpr int32_t kPluginVersionMajor = ${schema.plugin.versionMajor};`);
  lines.push(`constexpr int32_t kPluginVersionMinor = ${schema.plugin.versionMinor};`);
  lines.push('');
  lines.push('// Canonical OpenFX parameter IDs (<= 32 ASCII chars)');
  for (const u of schema.ofxUiParameters ?? []) {
    lines.push(`constexpr const char* kParam_${toUpperSnake(u.key)} = "${u.ofxId}";`);
  }
  for (const p of schema.parameters) {
    lines.push(`constexpr const char* kParam_${toUpperSnake(p.key)} = "${p.ofxId}";`);
  }
  lines.push('');

  // Struct definition
  lines.push('struct FilmParams {');
  for (const sec of schema.sections) {
    const params = bySection.get(sec.id)!;
    lines.push(`  struct ${sec.id[0].toUpperCase()}${sec.id.slice(1)} {`);
    for (const p of params) {
      const field = p.key.split('.')[1];
      if (p.type === 'string') {
        lines.push(`    char ${field}[64] = "${String(p.default)}";`);
      } else if (p.type === 'enum') {
        const idx = p.enumValues!.indexOf(String(p.default));
        lines.push(`    int32_t ${field} = ${idx}; // ${p.enumValues!.join(' | ')}`);
      } else if (p.type === 'float') {
        const v = Number(p.default);
        const lit = Number.isInteger(v) ? `${v}.0f` : `${v}f`;
        lines.push(`    float ${field} = ${lit}; // [${p.min}, ${p.max}]`);
      } else if (p.type === 'int') {
        lines.push(`    int32_t ${field} = ${p.default}; // [${p.min}, ${p.max}]`);
      } else {
        lines.push(`    bool ${field} = ${p.default ? 'true' : 'false'};`);
      }
    }
    lines.push(`  } ${sec.id};`);
  }
  lines.push('};');
  lines.push('');
  lines.push('inline FilmParams defaultFilmParams() { return FilmParams{}; }');
  lines.push('');
  lines.push('} // namespace gsfilm');
  lines.push('');

  return lines.join('\n');
}

function generateDocs(schema: SchemaFile): string {
  const bySection = groupBySection(schema);
  const lines: string[] = [];

  lines.push(`# ${schema.ecosystem} — Contrato SSOT de Parámetros (v${schema.schemaVersion})`);
  lines.push('');
  lines.push('> Documento generado automáticamente desde `specs/film_params.schema.json`. No editar manualmente.');
  lines.push('');
  lines.push(`- **Licencia:** ${schema.license}`);
  lines.push(`- **Plugin OpenFX:** \`${schema.plugin.bundleName}\` (\`${schema.plugin.ofxIdentifier}\`)`);
  lines.push(`- **Categoría DaVinci Resolve:** \`${schema.plugin.ofxCategory}\``);
  lines.push(`- **Total de secciones:** ${schema.sections.length}`);
  lines.push(`- **Total de parámetros:** ${schema.parameters.length}`);
  lines.push('');

  for (const sec of schema.sections) {
    const params = bySection.get(sec.id)!;
    lines.push(`## ${sec.order}. ${sec.label} (\`${sec.id}\`)`);
    lines.push('');
    lines.push(sec.description);
    lines.push('');
    lines.push('| Clave SSOT | ID OpenFX | Tipo | Rango / Valores | Default | Descripción |');
    lines.push('|---|---|---|---|---|---|');
    for (const p of params) {
      let range = '—';
      if (p.type === 'float' || p.type === 'int') {
        range = `${p.min} .. ${p.max}${p.unit ? ` ${p.unit}` : ''}`;
      } else if (p.type === 'enum' && p.enumValues) {
        range = p.enumValues.map((v) => `\`${v}\``).join(', ');
      } else if (p.type === 'bool') {
        range = '`false` / `true`';
      }
      lines.push(
        `| \`${p.key}\` | \`${p.ofxId}\` | \`${p.type}\` | ${range} | \`${String(p.default)}\` | ${p.description} |`
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

function main(): void {
  const raw = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const schema = JSON.parse(raw) as SchemaFile;
  assertValidSchema(schema);

  for (const outPath of [TS_OUT, CPP_OUT, DOC_OUT]) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
  }

  fs.writeFileSync(TS_OUT, generateTypeScript(schema), 'utf8');
  fs.writeFileSync(CPP_OUT, generateCppHeader(schema), 'utf8');
  fs.writeFileSync(DOC_OUT, generateDocs(schema), 'utf8');

  console.log(
    `[sync_params] OK — ${schema.sections.length} sections, ${schema.parameters.length} params synced:`
  );
  console.log(`  - ${path.relative(ROOT, TS_OUT)}`);
  console.log(`  - ${path.relative(ROOT, CPP_OUT)}`);
  console.log(`  - ${path.relative(ROOT, DOC_OUT)}`);
}

main();
