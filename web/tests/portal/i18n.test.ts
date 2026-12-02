import { describe, expect, it } from 'vitest';
import { en } from '@portal/i18n/en';
import { ru } from '@portal/i18n/ru';
import { tr } from '@portal/i18n/tr';
import { zhCN } from '@portal/i18n/zh-CN';
import { pickLanguage, translate } from '@portal/i18n';
import { loadEveryCatalog } from './catalogs';

loadEveryCatalog();

const CATALOGS = { en, ru, tr, 'zh-CN': zhCN } as const;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const texts = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Object.values(v as Record<string, string>);

describe('the catalogs of the portal', () => {
  it.each(Object.entries(CATALOGS))('%s has every key of English and no other', (_lang, catalog) => {
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
  });

  it.each(Object.entries(CATALOGS))('%s keeps the placeholders of English', (_lang, catalog) => {
    for (const [key, source] of Object.entries(en)) {
      const want = placeholders(texts(source)[0]!);
      for (const text of texts((catalog as Record<string, unknown>)[key]))
        expect(placeholders(text), key).toEqual(want);
    }
  });

  it.each(Object.entries(CATALOGS))('%s has every plural form its language uses', (lang, catalog) => {
    const needed = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
    for (const [key, source] of Object.entries(en)) {
      if (typeof source === 'string') continue;
      const forms = Object.keys((catalog as unknown as Record<string, object>)[key]!);
      for (const form of needed) expect(forms, `${lang} ${key}`).toContain(form);
    }
  });

  it('picks the language of the browser, English otherwise', () => {
    expect(pickLanguage(['ru-RU', 'en'])).toBe('ru');
    expect(pickLanguage(['tr'])).toBe('tr');
    expect(pickLanguage(['zh-TW', 'zh'])).toBe('zh-CN');
    expect(pickLanguage(['de-DE'])).toBe('en');
  });

  it('fills the placeholders and the Russian plurals', () => {
    expect(translate('ru', 'profile.farms', { count: 1 })).toContain('1');
    expect(translate('ru', 'profile.farms', { count: 3 })).not.toBe(
      translate('ru', 'profile.farms', { count: 5 }),
    );
  });
});
