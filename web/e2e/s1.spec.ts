import { expect, memberPath, signIn, test, UUID } from './fixtures';
import type { Page } from '@playwright/test';
import type { AddResult, MemberDetail } from '@api/admin';

/**
 * Story S1, on the real panel: Dax (R4 ELM) approves the request waiting 52 h,
 * finds the new member, adds a player with Add member; the Admin sees it in the member's log; Mira (R4 OAK) never
 * sees ELM. The persona switch is Sign out + the test sign-in; the story starts and ends on the seed.
 */
const NEW_USER = 'frostbite_new';
const NEW_FID = '460987654';
const REQUEST = 'RookieRay';
const NEW_PLAYER = '300000000000000009';

const toast = (page: Page, text: string) => page.locator('div.fixed.top-4.right-4').getByText(text);
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });

async function signOut(page: Page, name: string) {
  await page.getByRole('button', { name: new RegExp(`^Signed in as ${name}`) }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/admin\/login$/);
}

test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  await request.post('/auth/test/reset');
});

test('S1: a request approved, a member added, each alliance in its own scope', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'dax');
  await expect(page.getByRole('link', { name: '1 request waiting' })).toBeVisible();

  // Requests: the card of the request waiting 52 h.
  await menu(page).getByRole('link', { name: 'Requests' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Requests' })).toBeVisible();
  // By the nickname of the account: the Discord name may still be the one of the last read of the server.
  const card = page.getByRole('article').filter({ hasText: REQUEST });
  await expect(card).toBeVisible();
  await expect(card.getByText('Waiting 52 h')).toBeVisible();

  // Approve: an R4 gives R1–R3 only, and the dialog says why.
  await card.getByRole('button', { name: 'Approve' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(`Approve ${REQUEST}`)).toBeVisible();
  const rank = dialog.getByLabel('Rank');
  expect(await rank.locator('option').allTextContents()).toEqual(['R1', 'R2', 'R3 (rank in game)']);
  await expect(
    dialog.getByText('R5 and R4 are not in the list: you can only give ranks below your own.'),
  ).toBeVisible();
  await rank.selectOption('R2');
  await dialog.getByRole('button', { name: 'Approve as R2' }).click();
  await expect(toast(page, `${REQUEST} approved in ELM as R2.`)).toBeVisible();
  await expect(card).toHaveCount(0);
  await expect(
    page.getByRole('listitem').filter({ hasText: REQUEST }).filter({ hasText: 'approved as R2' }),
  ).toBeVisible();

  // Members: the new member, R2, found by the search.
  await menu(page).getByRole('link', { name: 'Members' }).click();
  await page.getByPlaceholder('Search nickname, Discord name or Player ID').fill(REQUEST);
  const row = page
    .locator('tbody tr')
    .filter({ has: page.getByRole('button', { name: REQUEST, exact: true }) });
  await expect(row).toBeVisible();
  await expect(row.getByText('R2', { exact: true })).toBeVisible();
  await expect(page.locator('tbody tr')).toHaveCount(1);

  // Add member: a user of the server, a Player ID that Whiteout Stats knows, R1.
  await page.getByRole('link', { name: 'Add member' }).first().click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Add member' })).toBeVisible();
  await page.getByLabel('Discord user').fill('frost');
  await page.getByRole('option', { name: new RegExp(`@${NEW_USER}`) }).click();
  await page.getByLabel('Player ID').fill(NEW_FID);
  const addRank = page.getByLabel('Rank');
  expect(await addRank.locator('option').allTextContents()).toEqual(['R3', 'R2', 'R1']);
  await addRank.selectOption('R1');
  await expect(page.getByText('[ELM] ELM alliance')).toBeVisible();
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByRole('heading', { name: `Register @${NEW_USER} in ELM as R1?` })).toBeVisible();
  await expect(page.getByText('Found on Whiteout Stats')).toBeVisible();
  await expect(page.getByText(NEW_FID, { exact: true })).toBeVisible();
  await expect(page.getByText('DM the player receives')).toBeVisible();
  await expect(page.getByText(/The staff of ELM registered you as a member \(rank R1\)/)).toBeVisible();
  const confirmed = page.waitForResponse(
    (r) => /\/api\/admin\/members\/add\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  const added = (await (await confirmed).json()) as AddResult;
  // The id of the new member is the uuid of the identity; the snowflake is its Discord user id.
  expect(added.memberId).toMatch(UUID);
  const detail = await page.request.get(`/api/admin/members/${added.memberId}`);
  expect(((await detail.json()) as MemberDetail).row.member.discordUserId).toBe(NEW_PLAYER);
  await expect(toast(page, `@${NEW_USER} registered in ELM as R1.`)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/admin/members/${added.memberId}$`));
  await expect(page.getByText(NEW_FID).first()).toBeVisible();
  // The log of a member: an R4 sees the rows of the own alliance.
  await page.getByRole('tab', { name: /Activity/ }).click();
  await expect(page.getByText('Registered in ELM as R1 by staff')).toBeVisible();

  // The Admin sees both changes in the member's log, made from the panel.
  await signOut(page, 'Dax');
  await signIn(page, 'root');
  await page.goto(`${await memberPath(page, NEW_PLAYER)}?tab=activity`);
  await expect(page.getByText('Registered in ELM as R1 by staff')).toBeVisible();
  await expect(page.getByText('via panel').first()).toBeVisible();

  // Mira (R4 OAK) sees OAK only, and not the ELM member approved a moment ago.
  await signOut(page, 'Root');
  await signIn(page, 'mira', '/admin/members');
  await expect(page.getByText(/^\[OAK\] OAK alliance · State 1234/)).toBeVisible();
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Permafrost');
  await page.getByPlaceholder('Search nickname, Discord name or Player ID').fill(REQUEST);
  await expect(page.getByText('No members match these filters.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await expect(rows).toHaveCount(1);
  expect(consoleErrors).toEqual([]);
});
