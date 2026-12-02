import type { Page } from '@playwright/test';
import { expect, resetSeed, test } from './fixtures';

resetSeed();

async function signInWith(page: Page, path: string) {
  await page.goto(path);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('a personal link signs the member in, once', async ({ page, browser, consoleErrors }) => {
  // The player opens the link: the test route makes it for Sasha and redirects to /auth/link/<code>.
  const made = await page.request.get('/auth/test/portal-link?nickname=Sasha', { maxRedirects: 0 });
  const link = made.headers().location ?? '';
  expect(link).toMatch(/^\/auth\/link\/[\w-]{43}$/);
  await page.goto(link);
  await expect(page).toHaveURL(/\/portal\/link$/);
  await expect(page.getByRole('heading', { name: 'Sign in with your personal link' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();

  // The same link on another phone: used up.
  const other = await browser.newContext({ baseURL: 'http://localhost:8182' });
  const second = await other.newPage();
  await signInWith(second, link);
  await expect(
    second.getByText('This link has expired. Ask your alliance staff for a new one.'),
  ).toBeVisible();
  await other.close();
  expect(consoleErrors).toEqual([]);
});

test('the fake Discord sign-in of an R2 of the seed opens the gift codes', async ({
  page,
  consoleErrors,
}) => {
  await page.goto('/auth/test/login?discord=300000000000000002&returnTo=%2Fportal%2Fgiftcodes');
  await expect(page.getByRole('heading', { name: 'Gift codes' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('without a session the portal asks to sign in', async ({ page, consoleErrors }) => {
  await page.goto('/portal/giftcodes');
  await expect(page).toHaveURL(/\/portal\/signin/);
  await expect(page.getByRole('link', { name: 'Sign in with Discord' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
