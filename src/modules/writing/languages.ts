import { fold } from '../../core/fold.ts';

/** The languages of a draft: those of the portal, with the name the model reads and the name in the language. */
export const WRITING_LANGUAGES = [
  { code: 'en', english: 'English', native: 'English' },
  { code: 'ru', english: 'Russian', native: 'Русский' },
  { code: 'tr', english: 'Turkish', native: 'Türkçe' },
  { code: 'zh-CN', english: 'Simplified Chinese', native: '简体中文' },
  { code: 'de', english: 'German', native: 'Deutsch' },
  { code: 'fr', english: 'French', native: 'Français' },
  { code: 'es', english: 'Spanish', native: 'Español' },
  { code: 'pt-BR', english: 'Brazilian Portuguese', native: 'Português (Brasil)' },
  { code: 'it', english: 'Italian', native: 'Italiano' },
] as const;

export type WritingLanguage = (typeof WRITING_LANGUAGES)[number]['code'];

/** Short names people type for a language: "chinese", "portuguese", "pt", "zh". */
const ALSO: Record<string, WritingLanguage> = {
  chinese: 'zh-CN',
  zh: 'zh-CN',
  portuguese: 'pt-BR',
  pt: 'pt-BR',
};

export function englishName(code: WritingLanguage): string {
  return WRITING_LANGUAGES.find((l) => l.code === code)?.english ?? 'English';
}

/** A language typed in the form of /draft: its code, its English name or its own name; null when none is meant. */
export function matchLanguage(input: string): WritingLanguage | null {
  const wanted = fold(input.trim());
  if (wanted === '') return null;
  for (const l of WRITING_LANGUAGES) {
    if ([l.code, l.english, l.native].some((name) => fold(name) === wanted)) return l.code;
  }
  return ALSO[wanted] ?? null;
}
