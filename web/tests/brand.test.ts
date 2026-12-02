import { afterEach, describe, expect, it } from 'vitest';
import {
  brand,
  brandAvatar,
  brandMark,
  DEFAULT_BRAND,
  readBrand,
  setBrand,
  type BrandSource,
} from '@shared/lib/brand';
import type { PortalLanguage } from '@api/portal';
import { translate } from '@portal/i18n';
import { signInError } from '@admin/pages/auth/signInErrors';
import { loadEveryCatalog } from './portal/catalogs';

loadEveryCatalog();

/** A page with the meta the server writes (content), or without it (null). */
const page = (content: string | null): BrandSource => ({
  querySelector: (selector) =>
    selector === 'meta[name="brand"]' && content !== null
      ? { getAttribute: (name) => (name === 'content' ? content : null) }
      : null,
});

describe('the name of the installation in the web', () => {
  afterEach(() => setBrand(DEFAULT_BRAND));

  it('reads the meta the server wrote, trimmed', () => {
    expect(readBrand(page('Icefall'))).toBe('Icefall');
    expect(readBrand(page('  Ice & Fire '))).toBe('Ice & Fire');
  });

  it('falls back to Frostpact without a page, a meta or a name', () => {
    expect(DEFAULT_BRAND).toBe('Frostpact');
    expect(readBrand(undefined)).toBe('Frostpact');
    expect(readBrand(page(null))).toBe('Frostpact');
    expect(readBrand(page('   '))).toBe('Frostpact');
  });

  it('gives the default outside a browser, and the name a test sets', () => {
    expect(brand()).toBe('Frostpact');
    setBrand('Icefall');
    expect(brand()).toBe('Icefall');
  });
});

describe('the texts of the web with the name of the installation', () => {
  afterEach(() => setBrand(DEFAULT_BRAND));

  it('fills the name in the portal in the nine languages', () => {
    const texts: Record<string, Record<PortalLanguage, [string, string]>> = {
      Icefall: {
        en: ['Icefall Portal', 'Welcome to the Icefall portal'],
        ru: ['Портал Icefall', 'Добро пожаловать на портал Icefall'],
        tr: ['Icefall Portalı', 'Icefall portalına hoş geldin'],
        'zh-CN': ['Icefall 门户', '欢迎来到 Icefall 门户'],
        de: ['Icefall-Portal', 'Willkommen im Icefall-Portal'],
        fr: ['Portail Icefall', 'Bienvenue sur le portail Icefall'],
        es: ['Portal de Icefall', 'Te damos la bienvenida al portal de Icefall'],
        'pt-BR': ['Portal Icefall', 'Boas-vindas ao portal Icefall'],
        it: ['Portale Icefall', 'Ti diamo il benvenuto nel portale Icefall'],
      },
      Frostpact: {
        en: ['Frostpact Portal', 'Welcome to the Frostpact portal'],
        ru: ['Портал Frostpact', 'Добро пожаловать на портал Frostpact'],
        tr: ['Frostpact Portalı', 'Frostpact portalına hoş geldin'],
        'zh-CN': ['Frostpact 门户', '欢迎来到 Frostpact 门户'],
        de: ['Frostpact-Portal', 'Willkommen im Frostpact-Portal'],
        fr: ['Portail Frostpact', 'Bienvenue sur le portail Frostpact'],
        es: ['Portal de Frostpact', 'Te damos la bienvenida al portal de Frostpact'],
        'pt-BR': ['Portal Frostpact', 'Boas-vindas ao portal Frostpact'],
        it: ['Portale Frostpact', 'Ti diamo il benvenuto nel portale Frostpact'],
      },
    };
    for (const [name, byLanguage] of Object.entries(texts)) {
      setBrand(name);
      for (const [lang, [app, title]] of Object.entries(byLanguage) as [PortalLanguage, [string, string]][]) {
        expect(translate(lang, 'app.name'), `${name} ${lang}`).toBe(app);
        expect(translate(lang, 'signin.title'), `${name} ${lang}`).toBe(title);
      }
    }
    // A value given by the caller wins.
    expect(translate('en', 'app.name', { brand: 'Other' })).toBe('Other Portal');
  });

  it('says the name in the error of a sign-in from outside the server', () => {
    setBrand('Icefall');
    expect(signInError('not_in_server')).toBe('Your Discord account is not in the Icefall server.');
    setBrand('Frostpact');
    expect(signInError('not_in_server')).toBe('Your Discord account is not in the Frostpact server.');
  });

  it('gives the letter of the logo and the avatar of the bot in the previews', () => {
    expect(brandMark('Frostpact')).toBe('f');
    expect(brandMark('')).toBe('');
    expect(brandAvatar('Ab')).toBe('Ab');
    expect(brandAvatar('Frostpact')).toBe('F');
    expect(brandAvatar('🧊ce')).toBe('🧊ce');
    expect(brandAvatar('ice cream')).toBe('I');
  });
});
