import { useCallback } from 'react';
import { create } from 'zustand';
import type { PortalLanguage } from '@api/portal';
import { brand } from '@shared/lib/brand';
import { en } from './en';
import { ru } from './ru';
import { tr } from './tr';
import { zhCN } from './zh-CN';

export type { PortalLanguage };
export type MessageKey = keyof typeof en;
export type MessageParams = Record<string, string | number>;
export type Translate = (key: MessageKey, params?: MessageParams) => string;

type Entry = string | Record<string, string>;
const CATALOGS: Record<PortalLanguage, Record<MessageKey, Entry>> = { en, ru, tr, 'zh-CN': zhCN };

/** The parameters that carry a date as ISO text: `t` shows them in the language of the person. */
const DATE_PARAMS = new Set(['at', 'time']);

export function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(en, key);
}

/**
 * The text of a key in a language, with its placeholders filled. A plural key (an object of forms) picks the form
 * of `Intl.PluralRules` from `params.count`, or from `params.max` when there is no `count` (`account.tooManyFarms`).
 * Pure: the tests call it with a language.
 */
export function translate(lang: PortalLanguage, key: MessageKey, params: MessageParams = {}): string {
  const entry = CATALOGS[lang][key];
  let text: string;
  if (typeof entry === 'string') text = entry;
  else {
    const n = Number(params.count ?? params.max ?? 0);
    const form = new Intl.PluralRules(lang).select(n);
    text = entry[form] ?? entry.other ?? '';
  }
  return text.replaceAll(/\{(\w+)\}/g, (whole, name: string) => {
    // The name of the installation fills {brand} unless the caller gives one.
    const value = params[name] ?? (name === 'brand' ? brand() : undefined);
    if (value === undefined) return whole;
    if (DATE_PARAMS.has(name)) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) {
        return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
      }
    }
    return String(value);
  });
}

/** The first language of the browser that the portal has; English otherwise. `zh-*` is Simplified Chinese. */
export function pickLanguage(languages: readonly string[]): PortalLanguage {
  for (const tag of languages) {
    const base = tag.toLowerCase().split('-')[0];
    if (base === 'ru') return 'ru';
    if (base === 'tr') return 'tr';
    if (base === 'zh') return 'zh-CN';
    if (base === 'en') return 'en';
  }
  return 'en';
}

const browserLanguage = (): PortalLanguage =>
  pickLanguage(typeof navigator === 'undefined' ? [] : (navigator.languages ?? []));

const useLanguageStore = create<{ language: PortalLanguage }>(() => ({ language: browserLanguage() }));

/** Changes the language of the interface and of `<html lang>`. */
export function setLanguage(language: PortalLanguage): void {
  useLanguageStore.setState({ language });
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function useLanguage(): PortalLanguage {
  return useLanguageStore((s) => s.language);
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
