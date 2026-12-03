import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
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
import { translate, type PortalLanguage } from '@portal/i18n';
import { signOutNeedsConfirm } from '@portal/lib/signOut';
import SignInPage from '@portal/pages/SignInPage';

const KEYS = ['more.signOutConfirmTitle', 'more.signOutConfirmText', 'signin.lost'] as const;
const CATALOGS = { en, ru, tr, 'zh-CN': zhCN, de, fr, es, 'pt-BR': ptBR, it: italian } as const;

describe('signOutNeedsConfirm', () => {
  it('asks a person without Discord: only a new personal link brings them back', () => {
    expect(signOutNeedsConfirm({ hasDiscord: false })).toBe(true);
  });
  it('does not ask a person with Discord', () => {
    expect(signOutNeedsConfirm({ hasDiscord: true })).toBe(false);
  });
});

describe('the texts of the Sign out confirmation and of the lost access line', () => {
  it.each(Object.entries(CATALOGS))('%s has the new keys, as text', (_lang, catalog) => {
    for (const key of KEYS) {
      const text = (catalog as Record<string, unknown>)[key];
      expect(typeof text, key).toBe('string');
      expect((text as string).length, key).toBeGreaterThan(0);
    }
  });

  it('says them in English as agreed', () => {
    expect(en['more.signOutConfirmTitle']).toBe('Sign out?');
    expect(en['more.signOutConfirmText']).toBe(
      'Without Discord you can come back only with a new personal link from your alliance staff.',
    );
    expect(en['signin.lost']).toBe('Lost access? Ask your alliance staff for a new personal link.');
  });
});

describe('the Sign in page', () => {
  it('shows the lost access line under the hint', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SignInPage)));
    const lang: PortalLanguage = 'en';
    const hint = html.indexOf(translate(lang, 'signin.hint'));
    const lost = html.indexOf(translate(lang, 'signin.lost'));
    expect(hint).toBeGreaterThan(-1);
    expect(lost).toBeGreaterThan(hint);
  });
});
