/**
 * OWASP-hardened JSON parsing helper that strips prototype-pollution vectors
 * (`__proto__`, `constructor`, `prototype`) and guards against deeply nested payloads.
 */

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function sanitizeParsedJson<T>(value: T, maxDepth = 32, depth = 0): T {
  if (depth > maxDepth || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeParsedJson(item, maxDepth, depth + 1)) as unknown as T;
  }
  const safe: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    safe[key] = sanitizeParsedJson(val, maxDepth, depth + 1);
  }
  return safe as T;
}

export function safeJsonParse<T = unknown>(text: string, maxBytes = 16 * 1024 * 1024): T {
  if (typeof text !== 'string') {
    throw new Error('Entrada JSON inválida.');
  }
  if (text.length > maxBytes) {
    throw new Error('El archivo JSON excede el límite seguro de tamaño.');
  }
  const raw = JSON.parse(text, (key, value) => {
    if (FORBIDDEN_KEYS.has(key)) return undefined;
    return value;
  });
  return sanitizeParsedJson(raw) as T;
}
