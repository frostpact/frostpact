import { expect, PANEL_ORIGIN as PANEL, resetSeed, signInWithLink, test } from './fixtures';

test.describe('staff panel from the portal', () => {
  resetSeed();

  test('an R4 without Discord opens the panel from More and sees the requests of ELM', async ({
    page,
    request,
  }) => {
    expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R4')).status()).toBe(204);
    await signInWithLink(page, 'Sasha');
    await page.getByRole('link', { name: 'More' }).click();
    const row = page.getByRole('button', { name: 'Staff panel', exact: true });
    // The hint is the description of the button, not a part of its name.
    await expect(row).toHaveAccessibleDescription('Opens in English');
    await row.click();
    await expect(page).toHaveURL(`${PANEL}/admin/overview`);
    const menu = page.getByRole('button', { name: /Signed in as Sasha/ });
    await expect(menu).toBeVisible();

    // No Discord: the line says Portal, not @username.
    await menu.click();
    // The second line of the account, in the header of the open menu (not in role="menu", which holds the items).
    const header = page.getByText('Signed in as', { exact: true }).locator('xpath=..');
    const line = header.getByText(/Portal ·/);
    await expect(line).toBeVisible();
    await expect(line).not.toContainText('@');

    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await expect(page.getByText('Signed in from the portal')).toBeVisible();
    await expect(page.locator('dt', { hasText: /^Name$/ })).toBeVisible();
    await expect(page.locator('dt', { hasText: /^Name$/ }).locator('xpath=following-sibling::dd')).toHaveText(
      'Sasha',
    );
    await expect(page.getByText('Username', { exact: true })).toHaveCount(0);

    await page.goto(`${PANEL}/admin/requests`);
    await expect(page.getByText('Mirek')).toBeVisible();
  });

  test('an R2 has no Staff panel', async ({ page }) => {
    await signInWithLink(page, 'Sasha');
    await page.getByRole('link', { name: 'More' }).click();
    // Donations is always in the list: once it is there, the list is drawn and a Staff panel row would be too.
    await expect(page.getByRole('main').getByRole('link', { name: 'Donations' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Staff panel/ })).toHaveCount(0);
  });

  test('the page of the staff push leads to the requests of the panel', async ({ page, request }) => {
    expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R4')).status()).toBe(204);
    await signInWithLink(page, 'Sasha');
    await page.goto('/portal/staff/requests');
    await expect(page).toHaveURL(`${PANEL}/admin/requests`);
  });

  test('the Sign in page of the panel points to the portal for who has no Discord', async ({ page }) => {
    await page.goto(`${PANEL}/admin/login`);
    await expect(
      page.getByText('No Discord? Open the staff panel from the portal: More → Staff panel.'),
    ).toBeVisible();
  });

  // No consoleErrors: the browser logs the 403 the story makes the hand-off answer.
  test('the page of the staff push says why the panel did not open', async ({ page, request }) => {
    expect((await request.post('/auth/test/set-rank?nickname=Sasha&rank=R4')).status()).toBe(204);
    await signInWithLink(page, 'Sasha');
    await expect(page.getByRole('link', { name: 'More' })).toBeVisible();
    await page.route('**/api/portal/staff/handoff', (route) =>
      route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'forbidden', message: "You can't do this here." } }),
      }),
    );
    await page.goto('/portal/staff/requests');
    await expect(page.getByRole('alert')).toHaveText("You can't do this here.");
    await expect(page.getByRole('link', { name: 'More' })).toBeVisible();
  });
});
