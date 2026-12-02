import type { APIRequestContext, Page } from '@playwright/test';
import type { PortalEvents } from '@api/portal';
import { expect, notAskedYet, resetSeed, signInWithLink, test } from './fixtures';

resetSeed();

const bar = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });

/** Signs Sasha in and waits for the home of the portal: the cookies are there for `page.request`. */
async function signedIn(page: Page): Promise<void> {
  await signInWithLink(page, 'Sasha');
  await expect(bar(page)).toBeVisible();
}

async function openOfJoe(request: APIRequestContext): Promise<number> {
  const res = await request.get('/api/portal/events');
  expect(res.status()).toBe(200);
  const joe = ((await res.json()) as PortalEvents).events.find((e) => e.name === 'Crazy Joe');
  if (!joe) throw new Error('the seed has no Crazy Joe');
  return Number(joe.occurrenceId);
}

test('Sasha answers Crazy Joe and the announcement on Discord is redrawn', async ({
  page,
  request,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  await expect(bar(page).getByRole('link')).toHaveText(['Chat', 'Events', 'Gift codes', 'Profile', 'More']);
  await bar(page).getByRole('link', { name: 'Events' }).click();
  const joe = page.getByRole('article').filter({ hasText: 'Crazy Joe' });
  await expect(joe).toContainText('ELM');
  await expect(joe).toContainText('in 3 hours');
  const yes = joe.getByRole('button', { name: 'Yes: 0 answers' });
  await expect(yes).toHaveAttribute('aria-pressed', 'false');
  await yes.click();
  await expect(joe.getByRole('button', { name: 'Yes: 1 answer' })).toHaveAttribute('aria-pressed', 'true');
  await expect
    .poll(async () => {
      const res = await request.get('/auth/test/announcement?event=Crazy Joe');
      return res.ok() ? ((await res.json()) as { name: string; value: string }[]) : [];
    })
    .toContainEqual({ name: 'Yes', value: '1' });
  await expect(page.getByRole('article').filter({ hasText: 'SvS' })).toContainText('Answers open');
  expect(consoleErrors).toEqual([]);
});

test('the address of an event push opens its card', async ({ page, consoleErrors }) => {
  await signedIn(page);
  const id = await openOfJoe(page.request);
  await page.goto(`/portal/events?o=${id}`);
  const joe = page.getByRole('article').filter({ hasText: 'Crazy Joe' });
  await expect(joe).toHaveAttribute('aria-current', 'true');
  await expect(joe).toBeInViewport();
  expect(consoleErrors).toEqual([]);
});

test('the calendar link serves the events, and a new one replaces it', async ({
  page,
  request,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  await bar(page).getByRole('link', { name: 'Profile' }).click();
  await page.getByRole('button', { name: 'Get my calendar link' }).click();
  const field = page.getByRole('textbox', { name: 'Calendar' });
  await expect(field).toHaveValue(/\/cal\/[A-Za-z0-9_-]{43}\.ics$/);
  const first = await field.inputValue();
  // A context with no cookie: the address alone opens the feed.
  const feed = await request.get(first);
  expect(feed.status()).toBe(200);
  expect(feed.headers()['content-type']).toBe('text/calendar; charset=utf-8');
  const body = await feed.text();
  expect(body).toContain('X-WR-CALNAME:Frostpact events · ELM');
  expect(body).toContain('SUMMARY:🧟 Crazy Joe');
  expect(body).toContain('BEGIN:VALARM');

  await page.getByRole('button', { name: 'New calendar link' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'New calendar link' }).click();
  await expect(field).not.toHaveValue(first);
  await expect(field).toHaveValue(/\/cal\/[A-Za-z0-9_-]{43}\.ics$/);
  const second = await field.inputValue();
  expect((await request.get(first)).status()).toBe(404);
  expect((await request.get(second)).status()).toBe(200);
  expect(consoleErrors).toEqual([]);
});

test.describe('a browser not asked yet', () => {
  test('Event reminders stays off after a reload', async ({ page, consoleErrors }) => {
    await notAskedYet(page);
    await signInWithLink(page, 'Sasha');
    await bar(page).getByRole('link', { name: 'Profile' }).click();
    await expect(page.getByRole('switch', { name: 'Notifications on this phone' })).toBeVisible();
    const reminders = page.getByRole('switch', { name: 'Event reminders' });
    await expect(reminders).toBeChecked();
    const saved = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/portal/me/prefs' && r.request().method() !== 'GET' && r.ok(),
    );
    await reminders.click();
    await saved;
    await expect(reminders).not.toBeChecked();
    await page.reload();
    await expect(page.getByRole('switch', { name: 'Event reminders' })).not.toBeChecked();
    expect(consoleErrors).toEqual([]);
  });
});

// No consoleErrors: the browser logs the 422 of the refused answer.
test('an answer to an event closed meanwhile keeps the focus, then says it at the top of Events', async ({
  page,
}) => {
  await signedIn(page);
  await bar(page).getByRole('link', { name: 'Events' }).click();
  const joe = page.getByRole('article').filter({ hasText: 'Crazy Joe' });
  // The server closes the event between the reading of the list and the answer.
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/portal/occurrences/*/rsvp', async (route) => {
    await held;
    await route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'rejected', message: 'Answers are closed for this event.', key: 'events.closed' },
      }),
    });
  });
  await joe.getByRole('button', { name: 'Yes: 0 answers' }).click();
  // While the answer is on its way the pressed button keeps the focus and says it is busy.
  const pressed = joe.getByRole('button', { name: 'Yes: 1 answer' });
  await expect(pressed).toBeFocused();
  await expect(pressed).toHaveAttribute('aria-disabled', 'true');
  release();
  const notice = page.getByRole('alert').filter({ hasText: "Your answer wasn't saved" });
  await expect(notice).toBeVisible();
  await expect(joe.getByRole('button', { name: 'Yes: 0 answers' })).toBeVisible();
  // Said once: the card does not repeat it.
  await expect(joe.getByRole('alert')).toHaveCount(0);
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
});
