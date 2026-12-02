import { expect, resetSeed, test } from './fixtures';

resetSeed();

// Two alliances take requests: the choice waits for the list of the server.
const allianceFor = (page: import('@playwright/test').Page) =>
  page.getByLabel('Alliance').selectOption({ label: 'ELM ELM alliance' });

test('a player with no Discord registers with a Player ID the lookup finds', async ({
  page,
  consoleErrors,
}) => {
  await page.goto('/portal/signin');
  await page.getByRole('link', { name: "I don't have Discord" }).click();
  await expect(page).toHaveURL(/\/portal\/register$/);
  await allianceFor(page);
  const fid = page.getByLabel('Player ID');
  await expect(fid).toHaveAttribute('inputmode', 'numeric');
  await fid.fill('411111160');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Is this you?' })).toBeVisible();
  await expect(page.getByText('Kira', { exact: true })).toBeVisible();
  await expect(page.getByText('FC5')).toBeVisible();
  await expect(page.getByText('State 5678')).toBeVisible();
  await page.getByRole('button', { name: "Yes, that's me" }).click();
  await expect(page.getByText('is waiting for the staff.')).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('a Player ID the lookup does not find goes through the form by hand', async ({
  page,
  consoleErrors,
}) => {
  await page.goto('/portal/register');
  await allianceFor(page);
  await page.getByLabel('Player ID').fill('511111199');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText("We couldn't find this Player ID.")).toBeVisible();
  await page.getByLabel('Nickname').fill('Borealis');
  await page.getByLabel('Furnace level (optional)').fill('FC3');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('is waiting for the staff.')).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('Back corrects the Player ID from the manual step and from the confirmation', async ({
  page,
  consoleErrors,
}) => {
  await page.goto('/portal/register');
  await allianceFor(page);
  const fid = page.getByLabel('Player ID');
  await fid.fill('511111199');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText("We couldn't find this Player ID.")).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByLabel('Player ID')).toHaveValue('511111199');
  await page.getByLabel('Player ID').fill('411111160');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Is this you?' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByLabel('Player ID')).toHaveValue('411111160');
  expect(consoleErrors).toEqual([]);
});
