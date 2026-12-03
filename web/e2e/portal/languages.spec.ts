import type { Catalog } from '../../src/portal/i18n/en';
import { de } from '../../src/portal/i18n/de';
import { es } from '../../src/portal/i18n/es';
import { fr } from '../../src/portal/i18n/fr';
import { it as italian } from '../../src/portal/i18n/it';
import { ptBR } from '../../src/portal/i18n/pt-BR';
import { ru } from '../../src/portal/i18n/ru';
import { tr } from '../../src/portal/i18n/tr';
import { expect, resetSeed, signInWithLink, test } from './fixtures';

resetSeed();

/** The sign-in page in the language of the browser: the text of its catalog, and a quiet console. */
const CASES = [
  { locale: 'ru-RU', title: 'Добро пожаловать на портал Frostpact', discord: 'Войти через Discord' },
  { locale: 'tr-TR', title: 'Frostpact portalına hoş geldin', discord: 'Discord ile giriş yap' },
  { locale: 'zh-CN', title: '欢迎来到 Frostpact 门户', discord: '使用 Discord 登录' },
  { locale: 'en-US', title: 'Welcome to the Frostpact portal', discord: 'Sign in with Discord' },
  { locale: 'de-DE', title: 'Willkommen im Frostpact-Portal', discord: 'Mit Discord anmelden' },
  { locale: 'fr-FR', title: 'Bienvenue sur le portail Frostpact', discord: 'Se connecter avec Discord' },
  {
    locale: 'es-ES',
    title: 'Te damos la bienvenida al portal de Frostpact',
    discord: 'Iniciar sesión con Discord',
  },
  {
    locale: 'es-MX',
    title: 'Te damos la bienvenida al portal de Frostpact',
    discord: 'Iniciar sesión con Discord',
  },
  { locale: 'pt-BR', title: 'Boas-vindas ao portal Frostpact', discord: 'Entrar com o Discord' },
  // Every pt-* of the phone gets Brazilian Portuguese.
  { locale: 'pt-PT', title: 'Boas-vindas ao portal Frostpact', discord: 'Entrar com o Discord' },
  { locale: 'it-IT', title: 'Ti diamo il benvenuto nel portale Frostpact', discord: 'Accedi con Discord' },
];

for (const { locale, title, discord } of CASES) {
  test.describe(locale, () => {
    test.use({ locale });
    test('the sign-in page loads in its language', async ({ page, consoleErrors }) => {
      await page.goto('/portal/signin');
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      await expect(page.getByRole('link', { name: discord })).toBeVisible();
      expect(consoleErrors).toEqual([]);
    });
  });
}

/**
 * The catalog of Russian is a chunk of its own, fetched on demand and here made slow: the sign-in page waits for it on
 * the Splash and never shows an English text, not even for one frame.
 */
test.describe('ru-RU first paint', () => {
  test.use({ locale: 'ru-RU' });
  test('no English text while the catalog is on its way', async ({ page, consoleErrors }) => {
    await page.route(/\/assets\/ru-[\w-]+\.js$/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.continue();
    });
    await page.addInitScript(() => {
      const seen = window as unknown as { sawEnglish: boolean };
      seen.sawEnglish = false;
      new MutationObserver(() => {
        if (document.body?.textContent?.includes('Sign in with Discord')) seen.sawEnglish = true;
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto('/portal/signin');
    await expect(page.getByRole('heading', { name: 'Добро пожаловать на портал Frostpact' })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { sawEnglish: boolean }).sawEnglish)).toBe(false);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
    expect(consoleErrors).toEqual([]);
  });
});

/**
 * The service worker keeps the chunk of a language as it keeps the rest of the build: once a visit under the worker has
 * used it, the sign-in page opens in Russian offline, with the cache of the browser emptied (only the worker's is left).
 * Without the chunk in the worker, the page opens in English instead of staying on the Splash.
 */
test.describe('ru-RU offline', () => {
  test.use({ locale: 'ru-RU' });
  for (const chunkKept of [true, false]) {
    test(`offline ${chunkKept ? 'with' : 'without'} the chunk kept by the worker`, async ({
      page,
      context,
    }) => {
      const russian = page.getByRole('heading', { name: 'Добро пожаловать на портал Frostpact' });
      await page.goto('/portal/signin');
      await expect(russian).toBeVisible();
      // The worker controls the page from the next load: that load goes through it and fills its cache.
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      await page.reload();
      await expect(russian).toBeVisible();
      const kept = await page.evaluate(async (keep) => {
        const cache = await caches.open('portal-v3');
        const chunks = (await cache.keys()).filter((r) => /\/assets\/ru-[\w-]+\.js$/.test(r.url));
        if (!keep) for (const r of chunks) await cache.delete(r);
        return chunks.length;
      }, chunkKept);
      expect(kept).toBe(1);
      await (await context.newCDPSession(page)).send('Network.clearBrowserCache');
      await context.setOffline(true);
      try {
        await page.reload();
        if (chunkKept) {
          await expect(russian).toBeVisible();
          await expect(page.getByRole('link', { name: 'Войти через Discord' })).toBeVisible();
        } else {
          await expect(page.getByRole('heading', { name: 'Welcome to the Frostpact portal' })).toBeVisible();
        }
      } finally {
        await context.setOffline(false);
      }
    });
  }
});

/** The list of the channels in Russian: the title of the catalog, the name of the channel of Discord, a quiet console. */
test.describe('ru-RU chat', () => {
  test.use({ locale: 'ru-RU' });
  test('the channels list loads in Russian', async ({ page, consoleErrors }) => {
    await page.goto('/auth/test/portal-link?nickname=Sasha');
    await page.getByRole('button', { name: 'Войти' }).click();
    await expect(page.getByRole('heading', { name: 'Чат' })).toBeVisible();
    await expect(page.getByRole('link', { name: /# elm-chat/ })).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });
});

/** The page Events in Russian: the title of the catalog and a quiet console. */
test.describe('ru-RU events', () => {
  test.use({ locale: 'ru-RU' });
  test('the events page loads in Russian', async ({ page, consoleErrors }) => {
    await page.goto('/auth/test/portal-link?nickname=Sasha');
    await page.getByRole('button', { name: 'Войти' }).click();
    await expect(page.getByRole('heading', { name: 'Чат' })).toBeVisible();
    await page.goto('/portal/events');
    await expect(page.getByRole('heading', { name: 'События' })).toBeVisible();
    await expect(page.getByRole('article').filter({ hasText: 'Crazy Joe' })).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });
});

/** The page Tickets in Russian: the title of the catalog and a quiet console. */
test.describe('ru-RU tickets', () => {
  test.use({ locale: 'ru-RU' });
  test('the tickets page loads in Russian', async ({ page, consoleErrors }) => {
    await page.goto('/auth/test/portal-link?nickname=Sasha');
    await page.getByRole('button', { name: 'Войти' }).click();
    await expect(page.getByRole('heading', { name: 'Чат' })).toBeVisible();
    await page.goto('/portal/tickets');
    await expect(page.getByRole('heading', { name: ru['tickets.title'] })).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });
});

/**
 * A language picked in the profile: its catalog arrives on demand and the page changes without the Splash; after a
 * reload, the language of the person (not the browser's English) waits for its catalog.
 */
test.describe('en-US picker', () => {
  test.use({ locale: 'en-US' });
  test('Brazilian Portuguese from the profile, still there after a reload', async ({
    page,
    consoleErrors,
  }) => {
    await signInWithLink(page, 'Sasha');
    await page.goto('/portal/profile');
    await page.getByLabel('Language').selectOption('pt-BR');
    const bar = page.getByRole('navigation', { name: ptBR['nav.label'] });
    await expect(bar.getByRole('link', { name: ptBR['nav.more'] })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await page.reload();
    await expect(bar.getByRole('link', { name: ptBR['nav.more'] })).toBeVisible();
    await expect(page.getByLabel(ptBR['profile.language'])).toHaveValue('pt-BR');
    expect(consoleErrors).toEqual([]);
  });
});

/**
 * The bar of a member on a phone 320 px wide, in Turkish and in the new languages (German has the longest words):
 * every label inside its entry and inside the bar, on two lines at most, with no overflow.
 */
const BARS: { locale: string; catalog: Catalog }[] = [
  { locale: 'tr-TR', catalog: tr },
  { locale: 'de-DE', catalog: de },
  { locale: 'fr-FR', catalog: fr },
  { locale: 'es-ES', catalog: es },
  { locale: 'pt-BR', catalog: ptBR },
  { locale: 'it-IT', catalog: italian },
];

for (const { locale, catalog } of BARS) {
  test.describe(`${locale} bar at 320 px`, () => {
    test.use({ locale, viewport: { width: 320, height: 640 } });
    test('the five entries fit in the bar', async ({ page, consoleErrors }) => {
      await page.goto('/auth/test/portal-link?nickname=Sasha');
      await page.getByRole('button', { name: catalog['link.continue'] }).click();
      const bar = page.getByRole('navigation', { name: catalog['nav.label'] });
      await expect(bar.getByRole('link')).toHaveText(
        (['nav.chat', 'nav.events', 'nav.giftcodes', 'nav.profile', 'nav.more'] as const).map(
          (k) => catalog[k],
        ),
      );
      const entries = await bar.getByRole('link').evaluateAll((links) =>
        links.map((link) => {
          const label = [...link.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
          const range = document.createRange();
          if (label) range.selectNodeContents(label);
          const box = link.getBoundingClientRect();
          const text = range.getBoundingClientRect();
          const navBox = link.closest('nav')?.getBoundingClientRect();
          return {
            label: link.textContent ?? '',
            lines: new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size,
            inside:
              text.left >= box.left - 0.5 && text.right <= box.right + 0.5 && text.bottom <= box.bottom + 0.5,
            overflow: link.scrollWidth > link.clientWidth,
            inBar: !!navBox && text.left >= navBox.left - 0.5 && text.right <= navBox.right + 0.5,
          };
        }),
      );
      for (const entry of entries) {
        expect(entry.lines, entry.label).toBeGreaterThanOrEqual(1);
        expect(entry.lines, entry.label).toBeLessThanOrEqual(2);
        expect(entry.inside, entry.label).toBe(true);
        expect(entry.overflow, entry.label).toBe(false);
        expect(entry.inBar, entry.label).toBe(true);
      }
      expect(consoleErrors).toEqual([]);
    });
  });
}
