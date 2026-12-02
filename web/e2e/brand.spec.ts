import { expect, test } from './fixtures';

/** The name of the installation: the e2e server runs with the default name of the build. */
test('the sign-in page of the panel carries the name of the installation', async ({
  page,
  consoleErrors,
}) => {
  await page.goto('/admin/login');
  await expect(page).toHaveTitle('Frostpact Admin');
  await expect(page.locator('meta[name="brand"]')).toHaveAttribute('content', 'Frostpact');
  // The wordmark of the panel: the name in lower case, as before BRAND_NAME.
  await expect(page.getByRole('img', { name: 'frostpact admin' }).first()).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
