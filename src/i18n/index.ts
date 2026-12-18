/**
 * INTENZA Color — lightweight typed i18n (ES / EN).
 *
 * - Spanish is the source dictionary and the DEFAULT: language is never guessed from the OS, so existing users
 *   and automated runs keep the exact UI they know. Only an explicit choice (wizard / Help menu) switches it.
 * - `en.ts` is typed `Record<I18nKey, string>`: a missing key fails the TypeScript build.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { en } from './en';
import { es, type I18nKey } from './es';

export type Lang = 'es' | 'en';
export type { I18nKey };
export const LANG_STORAGE_KEY = 'intenza_lang_v1';
export const DICTIONARIES: Record<Lang, Record<I18nKey, string>> = { es, en };

function readStoredLang(): Lang {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(LANG_STORAGE_KEY) : null;
    return v === 'en' ? 'en' : 'es';
  } catch {
    return 'es';
  }
}

let currentLang: Lang = readStoredLang();
const listeners = new Set<() => void>();

function applyDocumentLang(): void {
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = currentLang;
}
applyDocumentLang();

export function getLang(): Lang {
  return currentLang;
}

export function setLang(next: Lang): void {
  if (next !== 'es' && next !== 'en') return;
  if (next === currentLang) return;
  currentLang = next;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LANG_STORAGE_KEY, next);
  } catch {
    // storage unavailable: keep the choice for this session only
  }
  applyDocumentLang();
  listeners.forEach((l) => l());
}

export function translate(lang: Lang, key: I18nKey, params?: Record<string, string | number>): string {
  const raw = DICTIONARIES[lang][key] ?? es[key] ?? key;
  return params ? raw.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m)) : raw;
}

/** Non-reactive lookup (engines, reports, tests). */
export function t(key: I18nKey, params?: Record<string, string | number>): string {
  return translate(currentLang, key, params);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** React hook: re-renders the component when the language changes. */
export function useI18n(): { lang: Lang; t: typeof t; setLang: typeof setLang } {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  const bound = useMemo<typeof t>(() => (key, params) => translate(lang, key, params), [lang]);
  return { lang, t: bound, setLang };
}
