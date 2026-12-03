import type { Locator, Page } from '@playwright/test';
import { expect, signIn, test } from './fixtures';

/** A computed duration of an element, in seconds. */
const seconds = (l: Locator, property: 'animationDuration' | 'transitionDuration') =>
  l.evaluate((el, p) => parseFloat(getComputedStyle(el)[p]), property);

/** The members list stays loading until the returned function is called: its placeholders pulse meanwhile. */
async function holdMembers(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === '/api/admin/members',
    async (route) => {
      await held;
      await route.continue();
    },
  );
  return release;
}

/**
 * The opacity of the account menu at each frame from the click until it has been open for 20 frames: its fade-in,
 * drawn by framer-motion.
 */
async function menuFade(page: Page): Promise<number[]> {
  const frames = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        let left = 300;
        const tick = () => {
          const panel = document.querySelector('[role="menu"][aria-label="Account"]')?.parentElement;
          if (panel) seen.push(Number(getComputedStyle(panel).opacity));
          if (--left > 0 && seen.length < 20) requestAnimationFrame(tick);
          else resolve(seen);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.getByRole('button', { name: /^Signed in as/ }).click();
  return frames;
}

test.describe('the reduced motion setting of the system', () => {
  test('without it the placeholders pulse, the buttons fade and the menus fade in', async ({
    page,
    consoleErrors,
  }) => {
    await signIn(page, 'root');
    const release = await holdMembers(page);
    await page.goto('/admin/members');
    const placeholder = page.locator('.animate-pulse').first();
    await expect(placeholder).toBeVisible();
    expect(await seconds(placeholder, 'animationDuration')).toBe(2);
    release();
    const theme = page.getByRole('button', { name: /^Switch to (dark|light) theme$/ });
    expect(await seconds(theme, 'transitionDuration')).toBe(0.15);
    const fade = await menuFade(page);
    expect(
      fade.some((o) => o > 0 && o < 1),
      fade.join(' '),
    ).toBe(true);
    expect(consoleErrors).toEqual([]);
  });

  test('with it the animations and the transitions stop, and the placeholders stay visible', async ({
    page,
    consoleErrors,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signIn(page, 'root');
    const release = await holdMembers(page);
    await page.goto('/admin/members');
    const placeholder = page.locator('.animate-pulse').first();
    await expect(placeholder).toBeVisible();
    expect(await seconds(placeholder, 'animationDuration')).toBeLessThan(0.001);
    release();
    const theme = page.getByRole('button', { name: /^Switch to (dark|light) theme$/ });
    expect(await seconds(theme, 'transitionDuration')).toBeLessThan(0.001);
    // framer-motion: the menu is at its end from the first frame it is drawn with an opacity.
    const fade = await menuFade(page);
    expect(fade.length).toBeGreaterThan(0);
    expect(
      fade.filter((o) => o > 0 && o < 1),
      fade.join(' '),
    ).toEqual([]);
    expect(fade.at(-1)).toBe(1);
    expect(consoleErrors).toEqual([]);
  });
});

test.describe('the theme of the system', () => {
  test.use({ colorScheme: 'dark' });

  const html = (page: Page) => page.locator('html');

  test('is the theme before the first paint, with /theme-init.js alone', async ({ page }) => {
    // Without the scripts of the app (this test does not collect the console errors of the blocked files).
    await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
    await page.goto('/admin/login');
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload();
    await expect(html(page)).not.toHaveAttribute('data-theme', 'dark');
  });

  test('is the theme of a person who never chose one, until they choose', async ({ page, consoleErrors }) => {
    await signIn(page, 'root');
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
    // The system changes while the page is open: the page follows it.
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(html(page)).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();
    // A choice is saved and wins over the system from then on.
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeVisible();
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
    expect(consoleErrors).toEqual([]);
  });

  test('loses to a theme saved before', async ({ page, consoleErrors }) => {
    await page.addInitScript(() => localStorage.setItem('theme', 'light'));
    await signIn(page, 'root');
    await expect(page.getByRole('button', { name: 'Switch to dark theme' })).toBeVisible();
    await expect(html(page)).not.toHaveAttribute('data-theme', 'dark');
    expect(consoleErrors).toEqual([]);
  });
});
