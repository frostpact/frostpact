import type { Locator, Page } from '@playwright/test';
import { expect, signInWithLink, test } from './fixtures';

const bar = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });

/** The computed duration of the CSS animation of an element, in seconds. */
const animationSeconds = (l: Locator) =>
  l.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));

/** The gift codes stay loading until the returned function is called: their placeholder pulses meanwhile. */
async function holdGiftCodes(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === '/api/portal/giftcodes',
    async (route) => {
      await held;
      await route.continue();
    },
  );
  return release;
}

/** The opacity of the Sign out dialog at each frame from the click until it has been open for 20 frames. */
async function dialogFade(page: Page): Promise<number[]> {
  const frames = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        let left = 300;
        const tick = () => {
          const dialog = document.querySelector('[role="dialog"]');
          if (dialog) seen.push(Number(getComputedStyle(dialog).opacity));
          if (--left > 0 && seen.length < 20) requestAnimationFrame(tick);
          else resolve(seen);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.getByRole('button', { name: 'Sign out' }).click();
  return frames;
}

for (const reduce of [false, true]) {
  test(`${reduce ? 'with' : 'without'} reduced motion, the placeholders and the dialogs of the portal ${reduce ? 'stand still' : 'move'}`, async ({
    page,
    consoleErrors,
  }) => {
    if (reduce) await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInWithLink(page, 'Sasha');
    await expect(bar(page)).toBeVisible();
    const release = await holdGiftCodes(page);
    await bar(page).getByRole('link', { name: 'Gift codes' }).click();
    const placeholder = page.locator('.animate-pulse').first();
    await expect(placeholder).toBeVisible();
    const pulse = await animationSeconds(placeholder);
    release();
    await bar(page).getByRole('link', { name: 'More' }).click();
    const fade = await dialogFade(page);
    await expect(page.getByRole('dialog', { name: 'Sign out?' })).toBeVisible();
    if (reduce) {
      expect(pulse).toBeLessThan(0.001);
      expect(fade.length).toBeGreaterThan(0);
      expect(
        fade.filter((o) => o > 0 && o < 1),
        fade.join(' '),
      ).toEqual([]);
      expect(fade.at(-1)).toBe(1);
    } else {
      expect(pulse).toBe(2);
      expect(
        fade.some((o) => o > 0 && o < 1),
        fade.join(' '),
      ).toBe(true);
    }
    expect(consoleErrors).toEqual([]);
  });
}

test.describe('the theme of the system', () => {
  test.use({ colorScheme: 'dark' });

  const html = (page: Page) => page.locator('html');
  const darkTheme = (page: Page) => page.getByRole('switch', { name: 'Dark theme' });

  test('is the theme before the first paint, with /theme-init.js alone', async ({ page }) => {
    // Without the scripts of the app (this test does not collect the console errors of the blocked files).
    await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
    await page.goto('/portal/signin');
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload();
    await expect(html(page)).not.toHaveAttribute('data-theme', 'dark');
  });

  test('is the theme of a member who never chose one, until they choose', async ({ page, consoleErrors }) => {
    await signInWithLink(page, 'Sasha');
    await bar(page).getByRole('link', { name: 'Profile' }).click();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await expect(darkTheme(page)).toHaveAttribute('aria-checked', 'true');
    // The system changes while the page is open: the page follows it.
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(html(page)).toHaveAttribute('data-theme', 'light');
    await expect(darkTheme(page)).toHaveAttribute('aria-checked', 'false');
    // A choice is saved and wins over the system from then on.
    await darkTheme(page).click();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(darkTheme(page)).toHaveAttribute('aria-checked', 'true');
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    expect(consoleErrors).toEqual([]);
  });

  test('loses to a theme saved before', async ({ page, consoleErrors }) => {
    await page.addInitScript(() => localStorage.setItem('theme', 'light'));
    await signInWithLink(page, 'Sasha');
    await bar(page).getByRole('link', { name: 'Profile' }).click();
    await expect(darkTheme(page)).toHaveAttribute('aria-checked', 'false');
    await expect(html(page)).not.toHaveAttribute('data-theme', 'dark');
    expect(consoleErrors).toEqual([]);
  });
});
