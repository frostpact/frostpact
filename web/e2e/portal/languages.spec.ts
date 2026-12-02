import { ru } from '../../src/portal/i18n/ru';
import { expect, resetSeed, test } from './fixtures';

resetSeed();

/** The sign-in page in the language of the browser: the text of its catalog, and a quiet console. */
const CASES = [
  { locale: 'ru-RU', title: 'Добро пожаловать на портал Frostpact', discord: 'Войти через Discord' },
  { locale: 'tr-TR', title: 'Frostpact portalına hoş geldin', discord: 'Discord ile giriş yap' },
  { locale: 'zh-CN', title: '欢迎来到 Frostpact 门户', discord: '使用 Discord 登录' },
  { locale: 'en-US', title: 'Welcome to the Frostpact portal', discord: 'Sign in with Discord' },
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

/** The bar of a member in Turkish on a phone 320 px wide: every label inside its entry and inside the bar, on two lines at most, with no overflow. */
test.describe('tr-TR bar at 320 px', () => {
  test.use({ locale: 'tr-TR', viewport: { width: 320, height: 640 } });
  test('the five entries fit in the bar', async ({ page, consoleErrors }) => {
    await page.goto('/auth/test/portal-link?nickname=Sasha');
    await page.getByRole('button', { name: 'Giriş yap' }).click();
    const bar = page.getByRole('navigation', { name: 'Ana menü' });
    await expect(bar.getByRole('link')).toHaveText([
      'Sohbet',
      'Etkinlikler',
      'Hediye kodları',
      'Profil',
      'Daha fazla',
    ]);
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
