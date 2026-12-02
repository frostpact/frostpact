import { expect, signIn, test } from './fixtures';

test.describe('Sign in and the overview', () => {
  test('a page without a session goes to Sign in and comes back after it', async ({
    page,
    consoleErrors,
  }) => {
    await page.goto('/admin/settings');
    // A first visit: nothing ended, so no message.
    await expect(page).toHaveURL(/\/admin\/login\?returnTo=%2Fadmin%2Fsettings$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Login with Discord' })).toHaveAttribute(
      'href',
      '/auth/discord/login?returnTo=%2Fadmin%2Fsettings',
    );
    // The notice of the project, with its links, before any session.
    const notice = page.getByText('Powered by', { exact: false });
    await expect(notice).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Frostpact (opens in a new tab)', exact: true }),
    ).toHaveAttribute('href', 'https://frostpact.com');
    await expect(page.getByRole('link', { name: 'Source code' })).toHaveAttribute(
      'href',
      'https://github.com/frostpact/frostpact',
    );
    await expect(page.getByRole('link', { name: 'AGPL-3.0' })).toHaveAttribute(
      'href',
      'https://github.com/frostpact/frostpact/blob/main/LICENSE',
    );
    await signIn(page, 'dax', '/admin/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 }).first()).toBeVisible();
    // The sidebar (a drawer below lg, so only on the desktop run): the notice under Bot status and the way to support the project.
    if ((page.viewportSize()?.width ?? 0) >= 1024) {
      const sidebar = page.getByRole('complementary');
      await expect(sidebar.getByText('Powered by', { exact: false })).toBeVisible();
      await expect(sidebar.getByRole('link', { name: 'Support Frostpact' })).toHaveAttribute(
        'href',
        'https://ko-fi.com/frostpact',
      );
      await expect(sidebar.getByRole('link', { name: 'Portal chat' })).toHaveAttribute(
        'href',
        'http://localhost:8182/portal/chat',
      );
    }
    expect(consoleErrors).toEqual([]);
  });

  test('a session that ended says so on Sign in', async ({ page, consoleErrors }) => {
    await signIn(page, 'dax', '/admin/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 }).first()).toBeVisible();
    // The cookie is gone (it expired): the browser had a session, so Sign in says it ended.
    await page.context().clearCookies();
    await page.goto('/admin/overview');
    await expect(page).toHaveURL(/\/admin\/login\?error=signed_out&returnTo=%2Fadmin%2Foverview$/);
    await expect(page.getByRole('alert')).toHaveText('Your session has ended. Sign in again.');
    expect(consoleErrors).toEqual([]);
  });

  test('shows the text of each sign-in error', async ({ page }) => {
    await page.goto('/admin/login?error=not_staff');
    await expect(page.getByRole('alert')).toHaveText('Only R4, R5 and Admins can use the panel.');
    await page.goto('/admin/login?error=denied');
    await expect(page.getByRole('alert')).toHaveText('Sign-in was cancelled on Discord.');
  });

  test('an R4 sees the overview of the own alliance on real data', async ({ page }) => {
    await signIn(page, 'dax');
    await expect(
      page.getByRole('heading', { name: /^Good (morning|afternoon|evening), Dax$/ }),
    ).toBeVisible();
    await expect(page.getByText('ELM alliance [ELM] · State 1234')).toBeVisible();
    await expect(page.getByText('1 request waiting')).toBeVisible();
    await expect(page.getByText('RookieRay')).toBeVisible();
    await expect(page.getByText('Waiting 52 h')).toBeVisible();
    await expect(page.getByText('Bear Trap 1').first()).toBeVisible();
    await expect(page.getByText('FROST2611')).toBeVisible();
    await expect(page.getByText('1 accounts of other alliances are not shown.')).toBeVisible();
    await expect(page.getByText('Recent activity')).toHaveCount(0);
  });

  test('an R4 of the sister alliance sees only OAK, the Admin every alliance and the activity', async ({
    page,
  }) => {
    await signIn(page, 'mira');
    await expect(page.getByText('OAK alliance [OAK] · State 1234')).toBeVisible();
    await expect(page.getByText('RookieRay')).toHaveCount(0);
    await page.getByRole('button', { name: /^Signed in as Mira/ }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    await signIn(page, 'root');
    await expect(page.getByRole('group', { name: 'Filter by alliance' })).toBeVisible();
    await expect(page.getByText('Recent activity')).toBeVisible();
    await expect(page.getByText('FrostyChief').first()).toBeVisible();
  });

  test('after Sign out the API refuses the old session', async ({ page }) => {
    await signIn(page, 'vik');
    await page.goto('/admin/settings');
    // Exact: Settings also has Sign out everywhere.
    await page.getByRole('button', { name: 'Sign out', exact: true }).last().click();
    await expect(page).toHaveURL(/\/admin\/login$/);
    const res = await page.request.get('/api/admin/me');
    expect(res.status()).toBe(401);
    // A page of the panel goes back to Sign in, without "Your session has ended": the user signed out.
    await page.goto('/admin/overview');
    await expect(page).toHaveURL(/\/admin\/login\?returnTo=%2Fadmin%2Foverview$/);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
