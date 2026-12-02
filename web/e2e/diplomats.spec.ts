import { expect, signIn, test } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * The page Diplomats, on desktop and phone: an R4 sees the Diplomats only; the Admin
 * gives the role to a user of the server who is not a member and takes it back. It starts and ends on the seed.
 */
const toast = (page: Page, text: string) => page.locator('div.fixed.top-4.right-4').getByText(text);
/** The row of a diplomat: a table row on desktop, a card on the phone. */
const row = (page: Page, name: string) =>
  page
    .getByRole('main')
    .locator(`tr[aria-label="${name}"], li[aria-label="${name}"]`)
    .filter({ visible: true });

test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  await request.post('/auth/test/reset');
});

test('Diplomats: read-only for an R4, the Admin gives and takes the role', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'dax', '/admin/diplomats');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Diplomats', exact: true })).toBeVisible();
  await expect(row(page, 'Permafrost')).toContainText('[OAK]');
  await expect(main.locator('[aria-disabled="true"]').filter({ hasText: 'Add diplomat' })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Remove' })).toHaveCount(0);

  await signIn(page, 'root', '/admin/diplomats');
  await expect(row(page, 'Permafrost')).toBeVisible();
  await expect(row(page, 'Frostbite')).toHaveCount(0);
  await main.getByRole('button', { name: 'Add diplomat' }).click();
  await page.getByLabel('Discord user').fill('frost');
  await page.getByRole('option', { name: /@frostbite_new/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Give the Diplomat role to Frostbite?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Give the role' }).click();
  await expect(toast(page, 'Diplomat role given')).toBeVisible();
  await expect(row(page, 'Frostbite')).toContainText('Not a member');

  await row(page, 'Frostbite').getByRole('button', { name: 'Remove' }).click();
  await expect(dialog.getByText('Take the Diplomat role from Frostbite?')).toBeVisible();
  await dialog.getByRole('button', { name: 'Take the role' }).click();
  await expect(toast(page, 'Diplomat role taken')).toBeVisible();
  await expect(row(page, 'Frostbite')).toHaveCount(0);
  await expect(row(page, 'Permafrost')).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
