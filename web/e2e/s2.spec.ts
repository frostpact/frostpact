import { expect, signIn, test } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * Story S2 on the real panel. The events part: Vik (R5 ELM) creates an event and
 * edits it, marks the attendance of the last Bear Trap from the answers, corrects two marks and finds them in the
 * matrix; Dax (R4 ELM) opens the state event read-only. The gift codes part: Root (Admin) adds a code, sees it
 * Checking then Being redeemed (the fake game of the server answers in a few seconds), pauses the queue with a reason
 * and resumes it. Each test starts and ends on the seed.
 */
const toast = (page: Page, text: string) => page.locator('div.fixed.top-4.right-4').getByText(text);
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });
const summary = async (page: Page) => {
  const text = (
    await page
      .getByText(/^\d+ present of \d+$/)
      .first()
      .innerText()
  ).trim();
  const [, present, total] = /^(\d+) present of (\d+)$/.exec(text) ?? [];
  return { present: Number(present), total: Number(total) };
};

test.beforeEach(async ({ request }) => {
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});
test.afterEach(async ({ page, request }) => {
  // The reset publishes live events (it unlinks and links the chat channels): a page still open would reload what the
  // reset just deleted, and its 404 would count as a console error of the test.
  await page.close();
  expect((await request.post('/auth/test/reset')).status()).toBe(204);
});

test('S2: an event created and edited, attendance marked from the answers, a state event read-only', async ({
  page,
  consoleErrors,
}) => {
  await signIn(page, 'vik');

  // New event from the catalog: Crazy Joe, every Tuesday and Thursday.
  await menu(page).getByRole('link', { name: 'Events' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Events' })).toBeVisible();
  await page.getByRole('link', { name: 'New event' }).first().click();
  await page.getByRole('button', { name: /Crazy Joe/ }).click();
  await expect(page.getByLabel('Name')).toHaveValue('Crazy Joe');
  await page.getByRole('button', { name: 'Next' }).click();
  // A Tuesday more than a week ahead: the first day must be one of the days of the event.
  const tuesday = new Date();
  tuesday.setUTCDate(tuesday.getUTCDate() + ((9 - tuesday.getUTCDay()) % 7) + 7);
  await page.getByLabel('First date (UTC)').fill(tuesday.toISOString().slice(0, 10));
  await page.getByLabel('Time (UTC)').fill('14:00');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByLabel('Answer 1', { exact: true })).toHaveValue('Yes');
  await page.getByRole('button', { name: 'Create event' }).click();
  await expect(toast(page, 'Event created')).toBeVisible();
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Crazy Joe' })).toBeVisible();
  await expect(page.getByText('Every week on Tue, Thu at 14:00 UTC').first()).toBeVisible();

  // Edit: a new name and a reminder less; the schedule stays.
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Edit event' })).toBeVisible();
  await page.getByLabel('Name').fill('Crazy Joe defence');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Remove reminder 10 min before' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(toast(page, 'Event updated')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Crazy Joe defence' })).toBeVisible();
  await expect(page.getByText('30 and 0 min before')).toBeVisible();

  // Bear Trap 1: the last ended occurrence is not marked yet.
  await menu(page).getByRole('link', { name: 'Events' }).click();
  await page.getByRole('link', { name: 'Bear Trap 1', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Bear Trap 1' })).toBeVisible();
  const past = page.locator('section[aria-labelledby="past-title"]');
  await past
    .locator('tr', { hasText: 'Not marked yet' })
    .first()
    .getByRole('link', { name: /^Mark/ })
    .click();
  await expect(page).toHaveURL(/\/occurrences\/\d+$/);
  await expect(page.getByText('Nothing is marked yet.', { exact: false })).toBeVisible();
  expect((await summary(page)).present).toBe(0);

  // Mark from answers: who answered going is present.
  await page.getByRole('button', { name: 'Mark from answers' }).click();
  await expect(toast(page, 'Attendance marked from answers')).toBeVisible();
  await expect(page.getByText('Nothing is marked yet.', { exact: false })).toHaveCount(0);
  const marked = await summary(page);
  // Four approved members of ELM: Sasha, the member of the portal with no Discord, is one of them.
  expect(marked).toEqual({ present: 1, total: 4 });

  // Correct two members: FrostyChief present → absent, IceBreaker absent → present.
  const group = (nick: string) => page.getByRole('group', { name: `Attendance of ${nick}` });
  await group('FrostyChief').getByRole('button', { name: 'Absent' }).click();
  await expect(toast(page, 'Marked absent')).toBeVisible();
  await expect(group('FrostyChief').getByRole('button', { name: 'Absent' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await group('IceBreaker').getByRole('button', { name: 'Present' }).click();
  await expect(toast(page, 'Marked present')).toBeVisible();
  await expect.poll(async () => (await summary(page)).present).toBe(1);

  // The matrix: Bear Trap 1 only, its last ended column marked, no banner of an unmarked occurrence of it.
  await menu(page).getByRole('link', { name: 'Attendance' }).click();
  await page.getByRole('combobox', { name: 'Event' }).selectOption({ label: '🐻 Bear Trap 1' });
  await expect(page).toHaveURL(/event=\d+/);
  const matrix = page.getByRole('region', { name: 'Attendance matrix' });
  await expect(matrix.getByRole('heading', { name: '🐻 Bear Trap 1' })).toBeVisible();
  await expect(
    matrix.getByRole('button', { name: /IceBreaker · Bear Trap 1 · .* · Present\. Change/ }),
  ).toBeVisible();
  await expect(
    matrix.getByRole('button', { name: /FrostyChief · Bear Trap 1 · .* · Absent\. Change/ }),
  ).toBeVisible();

  // Dax (R4 ELM) opens the state event: read-only, with the members of every alliance.
  await signIn(page, 'dax', '/admin/events?alliance=state');
  const card = page.getByRole('article').filter({ hasText: 'SvS' });
  await expect(card).toBeVisible();
  await expect(card.getByText('Whole state')).toBeVisible();
  await card.getByRole('link', { name: 'SvS' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'SvS' })).toBeVisible();
  await expect(
    page.getByText('Only Admins manage state events. You can see its occurrences and who answered.'),
  ).toBeVisible();
  const pause = page.locator('[aria-disabled="true"]').filter({ hasText: 'Pause' });
  await pause.focus();
  await expect(page.getByRole('tooltip')).toHaveText('Only Admins manage state events.');
  // Read-only: the past occurrence opens, it is not to mark.
  await page
    .locator('section[aria-labelledby="past-title"]')
    .getByRole('link', { name: 'Open' })
    .first()
    .click();
  await expect(page.getByRole('link', { name: 'Permafrost' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'FrostyChief' }).first()).toBeVisible();
  await expect(page.locator('[aria-disabled="true"]').filter({ hasText: 'Mark from answers' })).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test('S2: a gift code added, checked and redeemed; the queue paused with a reason and resumed', async ({
  page,
  consoleErrors,
}) => {
  const CODE = 'DEMO2611';
  const REASON = 'Waiting for the in-game code reset';
  await signIn(page, 'root');
  await menu(page).getByRole('link', { name: 'Gift codes' }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: 'Gift codes' })).toBeVisible();

  // Add a code: the canary account checks it, then every account with gift codes on gets it.
  await page.getByRole('button', { name: 'Add a code' }).first().click();
  const add = page.getByRole('dialog', { name: 'Add a code' });
  await add.getByLabel('Gift code').fill(CODE);
  await add.getByRole('button', { name: 'Add code' }).click();
  await expect(toast(page, `Code ${CODE} added`)).toBeVisible();
  await expect(add).toBeHidden();
  const row = page.locator('tbody tr', { hasText: CODE });
  await expect(row).toContainText('Checking');
  await expect(row).toContainText('Being redeemed', { timeout: 20_000 });

  // Pause with a reason, then resume.
  const queue = page.getByRole('region', { name: 'Queue' });
  await expect(queue.getByText('Running', { exact: true })).toBeVisible();
  await queue.getByRole('button', { name: 'Pause queue' }).click();
  const pause = page.getByRole('dialog', { name: 'Pause the queue' });
  await pause.getByLabel('Reason').fill(REASON);
  // A pause that fails (a 500 of the server, once) keeps the dialog open with the reason for a second try.
  await page.route(
    '**/api/admin/giftcodes/queue/pause',
    (route) =>
      route.fulfill({
        status: 500,
        json: { error: { code: 'error', message: 'Internal error.', ref: 'e2e' } },
      }),
    { times: 1 },
  );
  await pause.getByRole('button', { name: 'Pause queue' }).click();
  await expect(
    toast(page, 'Something went wrong (ref: e2e). Please try again or contact an Admin.'),
  ).toBeVisible();
  await expect(pause.getByLabel('Reason')).toHaveValue(REASON);
  // The browser logs the 500 it was given: the one console error this story expects.
  await expect.poll(() => consoleErrors.findIndex((m) => /status of 500/.test(m))).toBeGreaterThan(-1);
  consoleErrors.splice(
    consoleErrors.findIndex((m) => /status of 500/.test(m)),
    1,
  );
  await pause.getByRole('button', { name: 'Pause queue' }).click();
  await expect(toast(page, 'Queue paused')).toBeVisible();
  await expect(queue.getByText('Paused', { exact: true })).toBeVisible();
  await expect(queue.getByText(`paused by @Root: ${REASON}`)).toBeVisible();
  await queue.getByRole('button', { name: 'Resume queue' }).click();
  await expect(toast(page, 'Queue resumed')).toBeVisible();
  await expect(queue.getByText('Running', { exact: true })).toBeVisible();
  await expect(queue.getByText(REASON)).toHaveCount(0);

  // The code page: the results of every account, the canary's first.
  await row.getByRole('link', { name: CODE, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: CODE })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Results' })).toContainText('Results by account');
  expect(consoleErrors).toEqual([]);
});
