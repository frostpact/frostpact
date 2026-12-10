import { expect, test, UUID } from './fixtures';

/**
 * The staff panel behind a proxy that serves it under a path of its address (the second panel of
 * tests/e2e/server.ts): every link, redirect, request and file of the build stays under that path.
 */
const ORIGIN = 'http://localhost:8183';
const PANEL = `${ORIGIN}/s/panel`;

test.beforeEach(async ({ request }) => {
  expect((await request.post(`${PANEL}/auth/test/reset`)).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // A page still open would reload what the reset deletes, and its 404 would count as a console error.
  await page.close();
  expect((await request.post(`${PANEL}/auth/test/reset`)).status()).toBe(204);
});

test('the panel works under a path of its address', async ({ page, consoleErrors }) => {
  await page.goto(`${PANEL}/auth/test/login?as=root&returnTo=${encodeURIComponent('/admin/members')}`);
  await page.waitForURL(`${PANEL}/admin/members`);
  await expect(page.getByRole('heading', { name: 'Members' }).first()).toBeVisible();
  await expect(page.getByText('FrostyChief').first()).toBeVisible();

  // A reload stays on the page: the server strips the path, the router has its basename.
  await page.reload();
  await expect(page).toHaveURL(`${PANEL}/admin/members`);
  await expect(page.getByText('FrostyChief').first()).toBeVisible();

  // The links of the server carry the path.
  const exportHref = await page.getByRole('link', { name: 'Export' }).getAttribute('href');
  expect(exportHref).toMatch(/^\/s\/panel\/api\/admin\/exports\//);

  // A member opens from the list.
  await page.getByText('FrostyChief').first().click();
  await page.getByRole('link', { name: /Open full profile/ }).click();
  await expect(page).toHaveURL(new RegExp(`^${PANEL}/admin/members/${UUID.source.slice(1, -1)}$`, 'i'));
  await expect(page.getByRole('heading', { level: 1, name: 'FrostyChief' })).toBeVisible();

  // A reload of a nested route stays on it: the relative files of the build resolve against the base, not the route.
  const memberUrl = page.url();
  await page.reload();
  await expect(page).toHaveURL(memberUrl);
  await expect(page.getByRole('heading', { level: 1, name: 'FrostyChief' })).toBeVisible();

  // Sign out comes back to Sign in, under the path.
  await page.getByRole('button', { name: /^Signed in as / }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${PANEL}/admin/login`);
  expect(consoleErrors).toEqual([]);
});

test('a page without a session goes to Sign in with the return path of the router, not of the browser', async ({
  page,
  consoleErrors,
}) => {
  await page.goto(`${PANEL}/admin/members`);
  // The router's path (`/admin/members`), without the base the browser sees (`/s/panel`).
  await expect(page).toHaveURL(new RegExp(`^${PANEL}/admin/login\\?returnTo=%2Fadmin%2Fmembers$`));
  await expect(page.getByRole('link', { name: 'Login with Discord' })).toHaveAttribute(
    'href',
    '/s/panel/auth/discord/login?returnTo=%2Fadmin%2Fmembers',
  );
  expect(consoleErrors).toEqual([]);
});

test('nothing of the panel answers outside its path', async ({ request }) => {
  expect((await request.get(`${ORIGIN}/admin/login`)).status()).toBe(404);
  expect((await request.get(`${ORIGIN}/api/admin/me`)).status()).toBe(404);
});
