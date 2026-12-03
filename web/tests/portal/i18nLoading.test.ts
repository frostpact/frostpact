import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ru } from '@portal/i18n/ru';
import { LANGUAGES } from './catalogs';

// Each test starts from a fresh module: only English is there, as on the first visit of a phone.
const fresh = () => import('@portal/i18n');

beforeEach(() => {
  vi.resetModules();
  vi.doUnmock('@portal/i18n/tr');
});

describe('the catalogs of the other languages, loaded on demand', () => {
  it('keeps the English texts until the catalog arrives, then shows the texts of the language', async () => {
    const i18n = await fresh();
    expect(i18n.translate('ru', 'nav.more')).toBe('More');
    expect(i18n.isCatalogReady('ru')).toBe(false);
    const switching = i18n.setLanguage('ru');
    // The language on screen stays until the catalog is here: a page waits on the Splash, not in English.
    expect(i18n.t('nav.more')).toBe('More');
    await switching;
    expect(i18n.isCatalogReady('ru')).toBe(true);
    expect(i18n.t('nav.more')).toBe(ru['nav.more']);
    expect(i18n.translate('ru', 'profile.farms', { count: 3 })).toBe('3 фермы');
  });

  it('brings each language other than English, and its texts replace the English ones', async () => {
    for (const language of LANGUAGES.filter((l) => l !== 'en')) {
      vi.resetModules();
      const i18n = await fresh();
      const catalog = (await import(`../../src/portal/i18n/${language}.ts`)) as Record<
        string,
        Record<string, string>
      >;
      const texts = Object.values(catalog)[0]!;
      expect(i18n.t('nav.more'), language).toBe('More');
      await i18n.setLanguage(language);
      expect(i18n.t('nav.more'), language).toBe(texts['nav.more']);
      expect(i18n.t('nav.more'), language).not.toBe('More');
    }
  });

  it('switches at once to a language already here', async () => {
    const i18n = await fresh();
    await i18n.setLanguage('ru');
    void i18n.setLanguage('en');
    expect(i18n.t('nav.more')).toBe('More');
    void i18n.setLanguage('ru');
    expect(i18n.t('nav.more')).toBe(ru['nav.more']);
  });

  it('fetches a catalog once for two callers', async () => {
    const i18n = await fresh();
    const first = i18n.loadCatalog('ru');
    expect(i18n.loadCatalog('ru')).toBe(first);
    expect(await first).toBe(true);
  });

  it('lets a later choice win over a catalog still on its way', async () => {
    const i18n = await fresh();
    const slow = i18n.setLanguage('ru');
    await i18n.setLanguage('en');
    await slow;
    expect(i18n.t('nav.more')).toBe('More');
    // The catalog stays: the next choice of Russian is immediate.
    expect(i18n.translate('ru', 'nav.more')).toBe(ru['nav.more']);
  });

  it('keeps the language on screen when a catalog cannot come, and tries again the next time', async () => {
    vi.doMock('@portal/i18n/tr', () => {
      throw new Error('offline');
    });
    const i18n = await fresh();
    await i18n.setLanguage('tr');
    expect(i18n.t('nav.more')).toBe('More');
    // Tried: the pages show their texts in English instead of waiting for ever.
    expect(i18n.isCatalogReady('tr')).toBe(true);
    vi.doUnmock('@portal/i18n/tr');
    await i18n.setLanguage('tr');
    expect(i18n.t('nav.more')).toBe('Daha fazla');
  });
});
