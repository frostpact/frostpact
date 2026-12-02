import { createECDH, randomBytes } from 'node:crypto';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import type { PortalPush } from '@api/portal';
import {
  discordMessages,
  discordSay,
  discordSent,
  expect,
  resetSeed,
  signInWithLink,
  test,
  VIK,
} from './fixtures';

resetSeed();

const ICE = '300000000000000002';
const HEADING = /^Ticket #\d+ · Member support$/;

/** Sasha has her phone subscribed to pushes (the fake sender keeps them for `/auth/test/pushes`). */
async function subscribe(page: Page): Promise<void> {
  const key = createECDH('prime256v1');
  key.generateKeys();
  const res = await page.request.post('/api/portal/push/subscriptions', {
    headers: { Origin: 'http://localhost:8182', 'X-Portal': '1' },
    data: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-sasha',
      keys: {
        p256dh: key.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
      language: 'en',
    },
  });
  expect(res.status()).toBe(204);
}

/** The ticket number as the page writes it ("0042"), read from the heading of the open ticket. */
async function numberOf(page: Page): Promise<{ title: string; number: string }> {
  const heading = page.getByRole('heading', { name: HEADING });
  await expect(heading).toBeVisible();
  const title = (await heading.textContent()) ?? '';
  const number = /#(\d+)/.exec(title)?.[1];
  if (!number) throw new Error(`no number in "${title}"`);
  return { title, number };
}

/** Sasha: More, Tickets, New ticket, the form of a support ticket filled in. */
async function fillSupport(page: Page): Promise<void> {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
  await page.getByRole('link', { name: 'Tickets' }).click();
  await page.getByRole('link', { name: 'New ticket' }).click();
  await page.getByRole('button', { name: /Member support/ }).click();
  await page.getByLabel('Topic').fill('Nickname');
  await page.getByLabel('Description').fill('My name is wrong');
}

/** Sasha opens a support ticket. Ends on the page of the new ticket. */
async function openSupport(page: Page): Promise<{ title: string; number: string; channel: string }> {
  await fillSupport(page);
  await page.getByRole('button', { name: 'Open the ticket' }).click();
  const { title, number } = await numberOf(page);
  return { title, number, channel: `ticket-${number}-support` };
}

/**
 * The answer of a POST to `path` reaches the page only once `drawn` is on screen: what the stream says and the reads it
 * starts come first, as with a slow answer. The flag says whether `drawn` was there before the answer.
 */
async function answerAfter(page: Page, path: RegExp, drawn: Locator): Promise<{ drawnFirst: () => boolean }> {
  let drawnFirst = false;
  await page.route(
    (url) => path.test(url.pathname),
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const answer = await route.fetch();
      drawnFirst = await drawn.waitFor({ timeout: 10_000 }).then(
        () => true,
        () => false,
      );
      await route.fulfill({ response: answer });
    },
  );
  return { drawnFirst: () => drawnFirst };
}

const answerOf = (page: Page, path: RegExp) =>
  page.waitForResponse((r) => r.request().method() === 'POST' && path.test(new URL(r.url()).pathname));

/** The Actions button sits in the card of the ticket, which is folded while the conversation is there. */
async function openActions(page: Page): Promise<void> {
  const card = page.locator('details');
  if (!(await card.evaluate((d: HTMLDetailsElement) => d.open))) await card.getByText('Details').click();
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
}

/** Vik, R5 of ELM, in a second browser context of his own, on the list of the tickets. */
async function vikOnTickets(
  browser: Browser,
  request: APIRequestContext,
): Promise<{ page: Page; close: () => Promise<void> }> {
  // Vik is staff on Discord but no member of the portal in the seed: here he becomes one, as the staff are.
  expect((await request.post(`/auth/test/make-member?discord=${VIK}`)).status()).toBe(204);
  const context = await browser.newContext({ baseURL: 'http://localhost:8182' });
  const page = await context.newPage();
  await page.goto(`/auth/test/login?discord=${VIK}&returnTo=/portal/tickets`);
  await expect(page.getByRole('heading', { name: 'Tickets' })).toBeVisible();
  return { page, close: () => context.close() };
}

test('Sasha opens a support ticket and writes to the staff from the portal', async ({
  page,
  request,
  consoleErrors,
}) => {
  const { title, number, channel } = await openSupport(page);
  expect(consoleErrors).toEqual([]);
  const composer = page.getByRole('combobox', { name: title, exact: true });
  await expect(composer).toBeVisible();
  // The page names the ticket by its number and kind, never by the name of the channel: checked with the conversation
  // on screen, where a name could appear.
  await expect(page.locator('body')).not.toContainText(channel);
  await composer.fill('Hello staff');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Hello staff')).toBeVisible();
  await expect
    .poll(async () => (await discordSent(request, channel)).map((m) => [m.username, m.content]))
    .toContainEqual(['Sasha · portal', 'Hello staff']);
  expect(number).toMatch(/^\d+$/);
});

test('a message of the staff reaches Sasha as a push without its text', async ({ page, request }) => {
  const { number, channel } = await openSupport(page);
  await subscribe(page);
  const pushes = async () => {
    const res = await request.get('/auth/test/pushes');
    expect(res.status()).toBe(200);
    return (await res.json()) as { endpoint: string; payload: PortalPush }[];
  };
  expect(await pushes()).toEqual([]);

  // Back on the list, where the ticket is not the page on screen.
  // The server must know that no channel is on screen any more before the message: a watched channel gets no push.
  const left = page.waitForResponse(
    (r) =>
      r.request().method() === 'PUT' &&
      new URL(r.url()).pathname === '/api/portal/watching' &&
      (r.request().postDataJSON() as { channelId: string | null }).channelId === null,
  );
  await page.getByRole('link', { name: 'Back to the tickets' }).click();
  await left;
  const row = page.getByRole('listitem').filter({ hasText: `Ticket #${number}` });
  await expect(row).toContainText('Yours');
  await expect(row).toContainText('Open');
  await discordSay(request, channel, 'We are on it');
  await expect.poll(async () => (await pushes()).length).toBe(1);
  const [push] = await pushes();
  expect(push?.payload).toMatchObject({
    type: 'ticket',
    title: `New message in ticket #${number}`,
    body: 'Open the portal to read it.',
  });
  expect(push?.payload.url).toMatch(/^\/portal\/tickets\/.+/);
  const text = JSON.stringify(await pushes());
  expect(text).not.toContain('We are on it');
  expect(text).not.toContain('support');

  await row.getByRole('link').click();
  await expect(page.getByText('We are on it')).toBeVisible();
});

test('Vik sees the ticket, claims it and adds IceBreaker', async ({ page, browser, request }) => {
  const { number, channel } = await openSupport(page);
  const vik = await vikOnTickets(browser, request);
  try {
    const row = vik.page.getByRole('listitem').filter({ hasText: `Ticket #${number}` });
    await expect(row).toContainText('Staff');
    await row.getByRole('link').click();
    await expect(vik.page.getByRole('heading', { name: HEADING })).toBeVisible();

    await openActions(vik.page);
    await vik.page.getByRole('button', { name: 'Claim' }).click();
    await expect
      .poll(
        async () =>
          (await discordMessages(request, channel))
            .flatMap((m) => m.fields)
            .find((f) => f.name === 'Claimed by')?.value,
      )
      .toBe(`<@${VIK}>`);

    await openActions(vik.page);
    await vik.page.getByRole('button', { name: 'Add user' }).click();
    await vik.page.getByLabel('Search by name').fill('Ice');
    await vik.page.getByRole('option', { name: 'IceBreaker · ELM' }).click();
    await vik.page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect
      .poll(async () => (await discordMessages(request, channel)).map((m) => m.content))
      .toContain(`➕ <@${ICE}> was added to this ticket by <@${VIK}>.`);
  } finally {
    await vik.close();
  }
});

test('Sasha closes the ticket: the channel goes away and Vik no longer sees it', async ({
  page,
  browser,
  request,
}) => {
  const { number, channel } = await openSupport(page);
  await openActions(page);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByLabel('Reason').fill('Solved');
  await page.getByRole('button', { name: 'Close the ticket' }).click();

  await expect(page).toHaveURL(/\/portal\/tickets$/);
  const row = page.getByRole('listitem').filter({ hasText: `Ticket #${number}` });
  await expect(row).toContainText('Closed');
  await row.getByRole('link').click();
  await expect(page.getByText('Closed: Solved')).toBeVisible();

  await expect
    .poll(async () => (await request.get(`/auth/test/discord-messages?channel=${channel}`)).status())
    .toBe(404);

  // A closed ticket is seen only by its author.
  const vik = await vikOnTickets(browser, request);
  try {
    const listed = vik.page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/portal/tickets' && r.ok(),
    );
    await vik.page.reload();
    await listed;
    await expect(vik.page.getByRole('heading', { name: 'Tickets' })).toBeVisible();
    // The list is drawn: after the reset Vik has no ticket of his own to see.
    await expect(vik.page.getByText('You have no tickets.')).toBeVisible();
    await expect(vik.page.getByText(`Ticket #${number}`)).toHaveCount(0);
  } finally {
    await vik.close();
  }
});

test('the page shows the ticket closed before the answer of Close: Sasha still goes back to the list', async ({
  page,
}) => {
  const { number } = await openSupport(page);
  const CLOSE = /^\/api\/portal\/tickets\/\d+\/close$/;
  const order = await answerAfter(page, CLOSE, page.getByText('Closed: Solved'));
  const answered = answerOf(page, CLOSE);
  await openActions(page);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByLabel('Reason').fill('Solved');
  await page.getByRole('button', { name: 'Close the ticket' }).click();
  expect((await answered).status()).toBe(204);
  expect(order.drawnFirst()).toBe(true);

  await expect(page).toHaveURL(/\/portal\/tickets$/);
  await expect(page.getByRole('listitem').filter({ hasText: `Ticket #${number}` })).toContainText('Closed');
});

test('Vik closes the ticket while Sasha reads it: her page stays on it and says why', async ({
  page,
  browser,
  request,
}) => {
  await openSupport(page);
  const here = page.url();
  const id = new URL(here).pathname.split('/').pop();
  const vik = await vikOnTickets(browser, request);
  try {
    const res = await vik.page.request.post(`/api/portal/tickets/${id}/close`, {
      headers: { Origin: 'http://localhost:8182', 'X-Portal': '1' },
      data: { reason: 'Sorted on Discord' },
    });
    expect(res.status()).toBe(204);
  } finally {
    await vik.close();
  }
  await expect(page.getByText('Closed: Sorted on Discord')).toBeVisible();
  await expect(page.getByRole('heading', { name: HEADING })).toBeVisible();
  expect(page.url()).toBe(here);
});

test('the list without the kind just opened comes before the answer: Sasha still lands on her ticket', async ({
  page,
}) => {
  await fillSupport(page);
  const OPEN = /^\/api\/portal\/tickets$/;
  // The stream says a ticket opened and the list, read again, no longer offers a support ticket: the form left is the
  // one of a report.
  const order = await answerAfter(page, OPEN, page.getByLabel('What happened?'));
  const answered = answerOf(page, OPEN);
  await page.getByRole('button', { name: 'Open the ticket' }).click();
  expect((await answered).status()).toBe(201);
  expect(order.drawnFirst()).toBe(true);

  await numberOf(page);
});

test('Sasha reports IceBreaker: the card of the ticket names him', async ({ page, request }) => {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await page.goto('/portal/tickets/new');
  await page.getByRole('button', { name: /^Report/ }).click();
  await page.getByLabel('Search by name').fill('Ice');
  await page.getByRole('option', { name: 'IceBreaker · ELM' }).click();
  await page.getByLabel('What happened?').fill('Spam');
  await page.getByRole('button', { name: 'Open the ticket' }).click();
  const heading = page.getByRole('heading', { name: /^Ticket #\d+ · Report$/ });
  await expect(heading).toBeVisible();
  const number = /#(\d+)/.exec((await heading.textContent()) ?? '')?.[1];
  expect(number).toBeTruthy();
  // The portal hides a report from Vik too (only Moderator and Admin see it); that is checked on the Discord side only.
  await expect
    .poll(async () => (await discordMessages(request, `ticket-${number}-report`)).flatMap((m) => m.fields))
    .toContainEqual({ name: 'Reported user', value: `<@${ICE}>` });
});

test('More reads the number of tickets with new messages in words', async ({ page, request }) => {
  const { channel } = await openSupport(page);
  await page.getByRole('link', { name: 'Back to the tickets' }).click();
  // On the list, the ticket is not on screen: the message of the staff stays unread.
  await expect(page.getByRole('heading', { name: 'Tickets' })).toBeVisible();
  await discordSay(request, channel, 'We are on it');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'More' }).click();
  const tickets = page.getByRole('main').getByRole('link', { name: /^Tickets/ });
  await expect(tickets).toHaveAccessibleName(/1 ticket with new messages/);
  // The number is drawn, the words are read: no aria-label on an element without a role.
  await expect(tickets.locator('[aria-label]')).toHaveCount(0);
});

test('the address of a ticket that is not a number leads to the list', async ({ page }) => {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await page.goto('/portal/tickets/abc');
  await expect(page).toHaveURL(/\/portal\/tickets$/);
  await expect(page.getByRole('heading', { name: 'Tickets' })).toBeVisible();
});
