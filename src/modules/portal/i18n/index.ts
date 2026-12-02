import type { PortalLanguage } from '../api/types.ts';
import { serverDe } from './de.ts';
import { serverEn } from './en.ts';
import { serverEs } from './es.ts';
import { serverFr } from './fr.ts';
import { serverIt } from './it.ts';
import { serverPtBR } from './pt-BR.ts';
import { serverRu } from './ru.ts';
import { serverTr } from './tr.ts';
import { serverZhCN } from './zh-CN.ts';

export type ServerKey = keyof typeof serverEn;
/** A text, or the forms of a plural keyed by Intl.PluralRules (`one`, `few`, `many`, `other`). */
export type ServerEntry = string | Readonly<Record<string, string>>;
export type ServerParams = Record<string, string | number>;

export const SERVER_CATALOGS: Record<PortalLanguage, Record<ServerKey, ServerEntry>> = {
  en: serverEn,
  ru: serverRu,
  tr: serverTr,
  'zh-CN': serverZhCN,
  de: serverDe,
  fr: serverFr,
  es: serverEs,
  'pt-BR': serverPtBR,
  it: serverIt,
};

/**
 * A text of the server in a language: the plural form from `params.count`, the placeholders filled,
 * English when a catalog lacks the key. Never a date: the server does not know the time zone of the phone.
 */
export function serverText(lang: PortalLanguage, key: ServerKey, params: ServerParams = {}): string {
  const entry: ServerEntry = SERVER_CATALOGS[lang][key] ?? serverEn[key];
  let text: string;
  if (typeof entry === 'string') text = entry;
  else {
    const form = new Intl.PluralRules(lang).select(Number(params.count ?? 0));
    text = entry[form] ?? entry.other ?? '';
  }
  return text.replaceAll(/\{(\w+)\}/g, (whole, name: string) =>
    params[name] === undefined ? whole : String(params[name]),
  );
}

const MINUTES_IN_HOUR = 60;
const MINUTES_IN_DAY = 1440;

/**
 * "starts in ..." of a reminder: in days or in hours when the minutes make a whole number of
 * them, in minutes otherwise, "starts now" at zero. The calendar file and the push `event` say it the same way.
 */
export function soonText(lang: PortalLanguage, event: string, minutes: number): string {
  if (minutes <= 0) return serverText(lang, 'event.now', { event });
  if (minutes % MINUTES_IN_DAY === 0) {
    return serverText(lang, 'event.soonDays', { event, count: minutes / MINUTES_IN_DAY });
  }
  if (minutes % MINUTES_IN_HOUR === 0) {
    return serverText(lang, 'event.soonHours', { event, count: minutes / MINUTES_IN_HOUR });
  }
  return serverText(lang, 'event.soon', { event, count: minutes });
}
