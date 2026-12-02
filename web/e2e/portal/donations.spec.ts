import { expect, resetSeed, signInWithLink, test } from './fixtures';

resetSeed();

test('the Donations page shows the goal, the supporters and the Ko-fi link', async ({
  page,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Donations' }).click();
  await expect(page.getByRole('heading', { name: 'Donations' })).toBeVisible();

  const kofi = page.getByRole('link', { name: 'Ko-fi (opens in a new tab)' });
  await expect(kofi).toHaveAttribute('href', 'https://ko-fi.com/example');
  await expect(kofi).toHaveAttribute('target', '_blank');
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '12');
  await expect(page.getByText('6.00 of 50.00 EUR')).toBeVisible();
  const frosty = page.getByRole('listitem').filter({ hasText: 'Frosty' });
  await expect(frosty).toContainText('2 coffees');
  await expect(frosty).toContainText('Keep it burning');
  await expect(page.getByText("Ko-fi doesn't accept payments from every country.")).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
