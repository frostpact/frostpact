import { expect, memberPath, signIn, test } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * The actions of the members pages done from the UI: a rank change, the Diplomat role, a move, a removal
 * and a rejected request by Vik (R5 ELM); the page of another alliance for Mira (R4 OAK); the reason an R4 cannot give
 * the Diplomat role. The archive dialog of an alliance, with the bot's answer held back by the test: nothing is
 * archived. Desktop only (the phone opens the same pages in routes.spec.ts); it starts and ends on the seed.
 */
const toast = (page: Page, text: string) => page.locator('div.fixed.top-4.right-4').getByText(text);

test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});

test('members: rank, Diplomat, move, remove and reject from the panel; another alliance and the R4 reasons', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'vik');
  // Member pages take the uuid of the identity: found by the Discord user id of the seed, read from the API.
  const frosty = await memberPath(page, '300000000000000001');
  const iceBreaker = await memberPath(page, '300000000000000002');
  const snowfall = await memberPath(page, '300000000000000005');
  await page.goto(frosty);
  await expect(page.getByRole('heading', { level: 1, name: 'FrostyChief' })).toBeVisible();

  const dialog = page.getByRole('dialog');
  // Rank: R2 → R3 from the member page.
  await page.getByRole('button', { name: 'Change rank' }).click();
  await dialog.getByRole('radio', { name: /R3/ }).check();
  await dialog.getByRole('button', { name: 'Change rank' }).click();
  await expect(toast(page, 'Rank changed')).toBeVisible();

  // Diplomat: given and taken back from the same page.
  await page.getByRole('button', { name: 'Give the Diplomat role' }).click();
  await dialog.getByRole('button', { name: 'Give the role' }).click();
  await expect(toast(page, 'Diplomat role given')).toBeVisible();
  await page.getByRole('button', { name: 'Take the Diplomat role' }).click();
  await dialog.getByRole('button', { name: 'Take the role' }).click();
  await expect(toast(page, 'Diplomat role taken')).toBeVisible();

  // Move IceBreaker to OAK, remove Snowfall.
  await page.goto(iceBreaker);
  await page.getByRole('button', { name: 'Move to another alliance' }).click();
  await dialog.getByLabel('Destination').selectOption({ label: '[OAK] OAK alliance' });
  await dialog.getByRole('button', { name: 'Move member' }).click();
  await expect(toast(page, 'Member moved')).toBeVisible();
  await page.goto(snowfall);
  await page.getByRole('button', { name: 'Remove from the alliance' }).click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(toast(page, 'Member removed')).toBeVisible();

  // Reject the request waiting 52 h.
  await page.goto('/admin/requests');
  const card = page.getByRole('article').filter({ hasText: 'RookieRay' });
  await card.getByRole('button', { name: 'Reject' }).click();
  await dialog.getByLabel('Reason').fill('Not in the alliance in game.');
  await dialog.getByRole('button', { name: 'Reject request' }).click();
  await expect(toast(page, 'Request from RookieRay rejected.')).toBeVisible();
  await expect(card).toHaveCount(0);

  // Mira (R4 OAK): a member of ELM is another alliance's page; IceBreaker is hers now.
  await signIn(page, 'mira', frosty);
  await expect(page.getByText('This belongs to another alliance.')).toBeVisible();
  // The browser logs the 403 of that page: it is the answer this step expects.
  consoleErrors.splice(0);
  await page.goto('/admin/members');
  await expect(page.locator('tbody tr').filter({ hasText: 'IceBreaker' })).toBeVisible();

  // Dax (R4 ELM): the Diplomat role is the R5's and the Admins', and the page says so.
  await signIn(page, 'dax', '/admin/diplomats');
  const add = page.getByRole('main').locator('[aria-disabled="true"]').filter({ hasText: 'Add diplomat' });
  await add.focus();
  await expect(page.getByRole('tooltip')).toHaveText('Only R5 and Admins can give the Diplomat role.');
  await expect(
    page.getByRole('main').locator('tr[aria-label="Permafrost"], li[aria-label="Permafrost"]').first(),
  ).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('alliances: Archive wants the tag typed, waits for the bot, shows a refusal in the dialog, closes on success', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'root', '/admin/alliances');
  const card = page.getByRole('article').filter({ hasText: 'OAK alliance' });
  await card.getByRole('button', { name: 'Archive' }).click();
  const dialog = page.getByRole('dialog', { name: 'Archive [OAK]?' });
  const archive = dialog.getByRole('button', { name: 'Archive', exact: true });
  const tag = dialog.getByLabel('Type OAK to confirm.');
  const x = dialog.getByRole('button', { name: 'Close' });
  await expect(archive).toBeDisabled();
  // The tag field has the focus when the dialog opens: what is typed straight away goes into it.
  await expect(tag).toBeFocused();
  await page.keyboard.type('NV');
  await expect(tag).toHaveValue('NV');
  await expect(archive).toBeDisabled();
  // Upper and lower case do not count, as for the tag of /alliance archive.
  await tag.fill('oak');
  await expect(archive).toBeEnabled();

  // The answer of the bot, held back: the dialog stays open with the button busy, then shows the refusal.
  let answer: () => void = () => {};
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(
    '**/api/admin/alliances/*/archive',
    async (route) => {
      await held;
      await route.fulfill({
        status: 422,
        json: {
          error: { code: 'rejected', message: 'A setup run is already in progress. Try again in a moment.' },
        },
      });
    },
    { times: 1 },
  );
  await archive.click();
  await expect(archive).toHaveAttribute('aria-busy', 'true');
  await expect(archive).toBeDisabled();
  await expect(x).toBeDisabled();
  answer();
  await expect(dialog.getByRole('alert')).toHaveText(
    'A setup run is already in progress. Try again in a moment.',
  );
  await expect(archive).toBeEnabled();
  await expect(x).toBeEnabled();
  // The refusal gives the focus back to the tag field.
  await expect(tag).toBeFocused();
  // The browser logs the 422 it was given: the one console error this story expects.
  await expect.poll(() => consoleErrors.findIndex((m) => /status of 422/.test(m))).toBeGreaterThan(-1);
  consoleErrors.splice(
    consoleErrors.findIndex((m) => /status of 422/.test(m)),
    1,
  );
  // An answer of success (still held by the test: OAK stays active) closes the dialog; opened again, it is empty.
  await page.route(
    '**/api/admin/alliances/*/archive',
    (route) => route.fulfill({ json: { message: 'Alliance OAK archived.', notes: [], alliance: {} } }),
    { times: 1 },
  );
  await archive.click();
  await expect(dialog).toBeHidden();
  await expect(toast(page, 'Alliance archived')).toBeVisible();
  await card.getByRole('button', { name: 'Archive' }).click();
  await expect(tag).toHaveValue('');
  await expect(archive).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  // Add alliance, the other dialog of the page: its first field has the focus too.
  await page
    .getByRole('button', { name: /Add alliance/ })
    .first()
    .click();
  const add = page.getByRole('dialog', { name: 'Add alliance' });
  await expect(add.getByLabel('Tag')).toBeFocused();
  await add.getByRole('button', { name: 'Close' }).click();
  await expect(add).toBeHidden();
  expect(consoleErrors).toEqual([]);
});
