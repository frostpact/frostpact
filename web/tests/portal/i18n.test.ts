import { describe, expect, it } from 'vitest';
import { de } from '@portal/i18n/de';
import { en } from '@portal/i18n/en';
import { es } from '@portal/i18n/es';
import { fr } from '@portal/i18n/fr';
import { it as italian } from '@portal/i18n/it';
import { ptBR } from '@portal/i18n/pt-BR';
import { ru } from '@portal/i18n/ru';
import { tr } from '@portal/i18n/tr';
import { zhCN } from '@portal/i18n/zh-CN';
import { LANGUAGES, pickLanguage, translate, type PortalLanguage } from '@portal/i18n';
import { LANGUAGES as EVERY, loadEveryCatalog } from './catalogs';

loadEveryCatalog();

const CATALOGS: Record<PortalLanguage, object> = {
  en,
  ru,
  tr,
  'zh-CN': zhCN,
  de,
  fr,
  es,
  'pt-BR': ptBR,
  it: italian,
};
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
    expect(pickLanguage(['pl-PL'])).toBe('en');
  });

  it('picks the five new languages from any of their variants, Brazilian Portuguese for every pt-*', () => {
    expect(pickLanguage(['de-DE'])).toBe('de');
    expect(pickLanguage(['de-AT'])).toBe('de');
    expect(pickLanguage(['fr-FR'])).toBe('fr');
    expect(pickLanguage(['fr-CA'])).toBe('fr');
    expect(pickLanguage(['es-ES'])).toBe('es');
    expect(pickLanguage(['es-419'])).toBe('es');
    expect(pickLanguage(['pt-BR'])).toBe('pt-BR');
    expect(pickLanguage(['pt-PT'])).toBe('pt-BR');
    expect(pickLanguage(['pt'])).toBe('pt-BR');
    expect(pickLanguage(['it-IT'])).toBe('it');
    expect(pickLanguage(['IT-ch'])).toBe('it');
    // The first language the portal has wins, in the order of the browser.
    expect(pickLanguage(['pl-PL', 'it-IT', 'de-DE'])).toBe('it');
    expect(pickLanguage(['en-GB', 'fr-FR'])).toBe('en');
    // Not languages: the names every JavaScript object has give English, never a function.
    expect(pickLanguage(['constructor', 'toString'])).toBe('en');
  });

  it('lists every language once in the pickers, English first, each in its own name', () => {
    expect(LANGUAGES.map((l) => l.code).sort()).toEqual([...EVERY].sort());
    expect(LANGUAGES[0]).toEqual({ code: 'en', name: 'English' });
    expect(Object.fromEntries(LANGUAGES.map((l) => [l.code, l.name]))).toMatchObject({
      de: 'Deutsch',
      fr: 'Français',
      es: 'Español',
      'pt-BR': 'Português (Brasil)',
      it: 'Italiano',
    });
  });

  it('fills the plurals of the new languages, 0 singular in French and Portuguese', () => {
    expect(translate('de', 'profile.farms', { count: 1 })).toBe('1 Farm-Konto');
    expect(translate('de', 'profile.farms', { count: 2 })).toBe('2 Farm-Konten');
    expect(translate('fr', 'notifications.unread', { count: 0 })).toBe('0 notification non lue');
    expect(translate('fr', 'notifications.unread', { count: 3 })).toBe('3 notifications non lues');
    expect(translate('es', 'chat.unreadCount', { count: 1 })).toBe('1 mensaje nuevo');
    expect(translate('es', 'chat.unreadCount', { count: 1000000 })).toBe('1000000 mensajes nuevos');
    expect(translate('pt-BR', 'events.answer', { option: 'Sim', count: 0 })).toBe('Sim: 0 resposta');
    expect(translate('pt-BR', 'events.answer', { option: 'Sim', count: 2 })).toBe('Sim: 2 respostas');
    expect(translate('it', 'account.tooManyFarms', { max: 1 })).toBe('Hai già 1 account farm, il massimo.');
    expect(translate('it', 'chat.unreadChannels', { count: 4 })).toBe('4 canali con nuovi messaggi');
  });

  it('fills the placeholders and the Russian plurals', () => {
    expect(translate('ru', 'profile.farms', { count: 1 })).toContain('1');
    expect(translate('ru', 'profile.farms', { count: 3 })).not.toBe(
      translate('ru', 'profile.farms', { count: 5 }),
    );
  });
});
