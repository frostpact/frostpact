import { useCallback } from 'react';
import { create } from 'zustand';
import type { PortalLanguage } from '@api/portal';
import { brand } from '@shared/lib/brand';
import { en, type Catalog } from './en';

export type { PortalLanguage };
export type MessageKey = keyof typeof en;
export type MessageParams = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: MessageParams) => string;

type Entry = string | Record<string, string>;
type Texts = Record<MessageKey, Entry>;

/**
 * English is in the first bundle: it is the fallback and the language of the first paint. Every other language is a
 * chunk of its own under /assets/, fetched the first time the portal needs it (the service worker keeps it, like the
 * other chunks).
 */
const LOADERS: Record<Exclude<PortalLanguage, 'en'>, () => Promise<Catalog>> = {
  ru: () => import('./ru').then((m) => m.ru),
  tr: () => import('./tr').then((m) => m.tr),
  'zh-CN': () => import('./zh-CN').then((m) => m.zhCN),
  de: () => import('./de').then((m) => m.de),
  fr: () => import('./fr').then((m) => m.fr),
  es: () => import('./es').then((m) => m.es),
  'pt-BR': () => import('./pt-BR').then((m) => m.ptBR),
  it: () => import('./it').then((m) => m.it),
};

/** Each language in its own name, English first: a person who cannot read the current one still finds theirs. */
const NAMES: Record<PortalLanguage, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  'pt-BR': 'Português (Brasil)',
  ru: 'Русский',
  tr: 'Türkçe',
  'zh-CN': '简体中文',
};

/** The languages of the pickers, in the order of `NAMES`. */
export const LANGUAGES: readonly { code: PortalLanguage; name: string }[] = (
  Object.keys(NAMES) as PortalLanguage[]
).map((code) => ({ code, name: NAMES[code] }));

/** The catalogs already here. */
const CATALOGS: Partial<Record<PortalLanguage, Texts>> = { en };
/** The loads on their way: two callers of the same language share one request. */
const LOADING = new Map<PortalLanguage, Promise<boolean>>();

/**
 * Fetches the catalog of a language once; true when it is here. A failed load (offline before its first use) is
 * forgotten, so the next call tries again.
 */
export function loadCatalog(language: PortalLanguage): Promise<boolean> {
  if (language === 'en' || CATALOGS[language]) return Promise.resolve(true);
  let load = LOADING.get(language);
  if (!load) {
    load = LOADERS[language]()
      .then(
        (catalog) => {
          CATALOGS[language] = catalog;
          return true;
        },
        () => false,
      )
      .finally(() => LOADING.delete(language));
    LOADING.set(language, load);
  }
  return load;
}

/** The parameters that carry a date as ISO text: `t` shows them in the language of the person. */
const DATE_PARAMS = new Set(['at', 'time']);

export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(en, key);
}

/**
 * The text of a key in a language, with its placeholders filled; English while the catalog of the language is not
 * here. A plural key (an object of forms) picks the form of `Intl.PluralRules` from `params.count`, or from
 * `params.max` when there is no `count` (`account.tooManyFarms`). The tests call it with a language.
 */
export function translate(lang: PortalLanguage, key: MessageKey, params: MessageParams = {}): string {
  const catalog = CATALOGS[lang];
  const shown = catalog ? lang : 'en';
  const entry: Entry = (catalog ?? en)[key];
  let text: string;
  if (typeof entry === 'string') text = entry;
  else {
    const n = Number(params.count ?? params.max ?? 0);
    const form = new Intl.PluralRules(shown).select(n);
    text = entry[form] ?? entry.other ?? '';
  }
  return text.replaceAll(/\{(\w+)\}/g, (whole, name: string) => {
    // The name of the installation fills {brand} unless the caller gives one.
    const value = params[name] ?? (name === 'brand' ? brand() : undefined);
    if (value === undefined) return whole;
    if (DATE_PARAMS.has(name)) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) {
        return new Intl.DateTimeFormat(shown, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
      }
    }
    return String(value);
  });
}

/** The language of the portal for each base of a browser tag. */
const BY_BASE = new Map<string, PortalLanguage>([
  ['en', 'en'],
  ['ru', 'ru'],
  ['tr', 'tr'],
  ['zh', 'zh-CN'],
  ['de', 'de'],
  ['fr', 'fr'],
  ['es', 'es'],
  ['pt', 'pt-BR'],
  ['it', 'it'],
]);

/**
 * The first language of the browser that the portal has; English otherwise. `zh-*` is Simplified Chinese, `pt-*`
 * Brazilian Portuguese (the variant most players read).
 */
export function pickLanguage(languages: readonly string[]): PortalLanguage {
  for (const tag of languages) {
    const language = BY_BASE.get(tag.toLowerCase().split('-')[0] ?? '');
    if (language) return language;
  }
  return 'en';
}

/** The language of the browser when the page opened: the first paint waits for its catalog (main.tsx asks for it). */
export const firstLanguage: PortalLanguage = pickLanguage(
  typeof navigator === 'undefined' ? [] : (navigator.languages ?? []),
);

interface LanguageState {
  /** The language of the texts on screen: its catalog is here. */
  language: PortalLanguage;
  /** The languages already asked for, loaded or not: a page waits only for one that was never tried. */
  tried: readonly PortalLanguage[];
}

const useLanguageStore = create<LanguageState>(() => ({ language: 'en', tried: ['en'] }));
/** The last language asked for: a catalog that arrives after a newer choice does not replace it. */
let wanted: PortalLanguage = 'en';

function markTried(language: PortalLanguage, show: boolean): void {
  const { tried } = useLanguageStore.getState();
  const next = tried.includes(language) ? tried : [...tried, language];
  useLanguageStore.setState(show ? { language, tried: next } : { tried: next });
  if (show && typeof document !== 'undefined') document.documentElement.lang = language;
}

/**
 * Changes the language of the interface and of `<html lang>`: at once when its catalog is here, otherwise once it
 * arrives (until then the texts stay in the language on screen). When the catalog cannot come, the language on screen
 * stays. The promise ends when the language is settled, either way.
 */
export function setLanguage(language: PortalLanguage): Promise<void> {
  wanted = language;
  if (CATALOGS[language]) {
    markTried(language, true);
    return Promise.resolve();
  }
  return loadCatalog(language).then((ok) => markTried(language, ok && wanted === language));
}

export function useLanguage(): PortalLanguage {
  return useLanguageStore((s) => s.language);
}

const ready = (state: LanguageState, language: PortalLanguage | null) =>
  language === null || state.tried.includes(language);

/**
 * Whether a page can show its texts: the catalog of `language` was asked for and has arrived, or could not come
 * (English stands in). Null: nothing to wait for. A page shows its loading state until then, never a flash of English.
 */
export function isCatalogReady(language: PortalLanguage | null): boolean {
  return ready(useLanguageStore.getState(), language);
}

/** `isCatalogReady` in a component: it renders again when the catalog arrives. */
export function useCatalogReady(language: PortalLanguage | null): boolean {
  return useLanguageStore((s) => ready(s, language));
}

/** The text in the current language, outside a component. */
export function t(key: MessageKey, params?: MessageParams): string {
  return translate(useLanguageStore.getState().language, key, params);
}

/**
 * A text with a count: the plural form comes from `count`; for a plural on another number (`{max}`) pass no count
 * to `t` and the form is picked from `params.max`.
 */
export function tn(key: MessageKey, count: number, params?: MessageParams): string {
  return t(key, { count, ...params });
}

/** `t` bound to the current language: the component renders again when the language changes. */
export function useT(): Translate {
  const language = useLanguage();
  return useCallback((key, params) => translate(language, key, params), [language]);
}
