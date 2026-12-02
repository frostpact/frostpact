import { readFile } from 'node:fs/promises';
import { expect, signIn, test } from './fixtures';

/**
 * The checks of the panel: Activity seen by an R4 (the rows of the own
 * alliance only, never those of another alliance or of the whole server) and the CSV exports of Members and
 * Attendance. Desktop only; it starts and ends on the seed.
 */
test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});

test('Activity: an R4 sees the rows of the own alliance, the Admin every row', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'dax', '/admin/activity');
  await expect(page.getByRole('heading', { name: 'Activity', exact: true }).first()).toBeVisible();
  await expect(page.getByText('You see the activity of your alliance.')).toBeVisible();
  await expect(page.getByText('approved @IceBreaker as R2 in ELM')).toBeVisible();
  // OAK's row and the code the bot found (no alliance) are not Dax's.
  await expect(page.getByText('changed @Permafrost rank from R1 to R2')).toHaveCount(0);
  await expect(page.getByText('added gift code FROST2611')).toHaveCount(0);

  await signIn(page, 'root', '/admin/activity');
  await expect(page.getByText('changed @Permafrost rank from R1 to R2')).toBeVisible();
  await expect(page.getByText('added gift code FROST2611')).toBeVisible();
  // The Members pill: the two member rows of the seed.
  await page.getByRole('button', { name: /^Members/ }).click();
  await expect(page.getByText('added gift code FROST2611')).toHaveCount(0);
  await page.getByRole('button', { name: /^Open details: Dax approved/ }).click();
  const drawer = page.getByRole('dialog', { name: 'Activity details' });
  await expect(drawer.getByText('member.approved')).toBeVisible();
  await expect(drawer.getByRole('link', { name: 'Open @IceBreaker' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('Activity: Show more that fails says so under the button, and works again on the next click', async ({
  page,
  consoleErrors,
}) => {
  // The seed fits in one page: the first answer gets a cursor, and the first page after it fails once.
  let firstPage: Record<string, unknown> = {};
  await page.route(/\/api\/admin\/activity(\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('before')) {
      const res = await route.fetch();
      firstPage = (await res.json()) as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...firstPage, next: 'probe-next' } });
      return;
    }
    await route.fulfill({
      status: 500,
      json: { error: { code: 'error', message: 'Internal error', ref: 'e2e-ref' } },
    });
  });
  await signIn(page, 'root', '/admin/activity');
  const more = page.getByRole('button', { name: 'Show more' });
  await more.click();
  await expect(page.getByRole('alert')).toHaveText(
    'Could not load more. Something went wrong (ref: e2e-ref). Please try again or contact an Admin.',
  );
  // The rows already shown stay.
  await expect(page.getByText('added gift code FROST2611')).toBeVisible();
  // The browser logs the 500 it was given: the one console error this story expects.
  await expect.poll(() => consoleErrors.findIndex((m) => /status of 500/.test(m))).toBeGreaterThan(-1);
  consoleErrors.splice(0);
  await page.unroute(/\/api\/admin\/activity(\?|$)/);
  await page.route(/\/api\/admin\/activity(\?|$)/, (route) =>
    route.fulfill({ json: { ...firstPage, entries: [], next: null } }),
  );
  await more.click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(more).toHaveCount(0);
  expect(consoleErrors).toEqual([]);
});

test('Exports: the members and the attendance of the page as CSV, in the scope of the R4', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'dax', '/admin/members');
  await expect(page.getByRole('heading', { name: 'Members' }).first()).toBeVisible();
  const day = new Date().toISOString().slice(0, 10);
  const [members] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Export' }).click(),
  ]);
  expect(members.suggestedFilename()).toBe(`members-elm-${day}.csv`);
  const csv = await readFile((await members.path()) ?? '', 'utf8');
  // The UTF-8 BOM first: Excel reads the Cyrillic and Chinese names right.
  expect(csv.split('\r\n')[0]).toBe(
    '\uFEFFmember_id,discord_user_id,discord_name,nickname,alliance,rank,status,player_id,furnace,state,in_game_alliance,in_game_rank,farm_accounts,gift_codes_on,gift_codes_total,attendance_30d_pct,diplomat,approved_at_utc',
  );
  expect(csv).toContain(',FrostyChief,ELM,');
  expect(csv).not.toContain('Permafrost');

  await page.goto('/admin/attendance');
  await expect(page.getByRole('heading', { name: 'Attendance' }).first()).toBeVisible();
  const [matrix] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Export CSV' }).click(),
  ]);
  expect(matrix.suggestedFilename()).toBe(`attendance-elm-${day}.csv`);
  const rows = (await readFile((await matrix.path()) ?? '', 'utf8')).split('\r\n');
  expect(rows[0]).toMatch(
    /^\uFEFFmember_id,discord_user_id,nickname,alliance,rank,attendance_pct,Bear Trap 1 \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/,
  );
  expect(rows.some((r) => r.includes(',FrostyChief,ELM,'))).toBe(true);
  expect(consoleErrors).toEqual([]);
});
