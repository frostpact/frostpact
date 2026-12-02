import { expect, test as base, type APIRequestContext, type Page } from '@playwright/test';

/** Every page of the test collects its console errors (a CSP violation is one): the test fails on any. */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('console', (m) => {
      // The browser logs every 401 it receives: the portal answers the first /me of a visit by going to Sign in.
      if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(e.message));
    await use(errors);
    expect(errors).toEqual([]);
  },
});
export { expect };

/** Back to the seed, before and after a story that changes it (the portal serves the same reset as the panel). */
export function resetSeed() {
  test.beforeEach(async ({ request }) => {
    expect((await request.post('/auth/test/reset')).status()).toBe(204);
  });
  test.afterEach(async ({ request }) => {
    await request.post('/auth/test/reset');
  });
}

/** The staff panel of the e2e server: its own origin, next to the portal. */
export const PANEL_ORIGIN = 'http://localhost:8181';

/**
 * The personal link of a person of the seed, opened as the player does, and the Sign in button on its page. It returns
 * once the session cookie is set (the answer of the POST) and the page has left the link, for every state of the
 * person (approved, waiting, refused): an address opened before would start signed out.
 */
export async function signInWithLink(page: Page, nickname: string): Promise<void> {
  await page.goto(`/auth/test/portal-link?nickname=${nickname}`);
  const signedIn = page.waitForResponse(
    (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/portal/link',
  );
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect((await signedIn).status()).toBe(200);
  await page.waitForURL((url) => url.pathname !== '/portal/link');
}

/** Vik, R5 of the seed, with Discord: the one who writes in the channels of the seed. */
export const VIK = '200000000000000002';

/** A message of the webhook of a channel, as the fake Discord keeps it. */
export interface SentMessage {
  id: string;
  username: string;
  content: string;
  files: { name: string; size: number; gps: boolean }[];
}

/** A user of the seed writes in a channel on the fake Discord; the portal hears it as the gateway would tell it. */
export async function discordSay(
  request: APIRequestContext,
  channel: string,
  content: string,
  from: string = VIK,
): Promise<void> {
  const res = await request.post('/auth/test/discord-say', { data: { channel, from, content } });
  expect(res.status()).toBe(200);
}

/** A user of the seed forwards a message with this text into a channel on the fake Discord. */
export async function discordForward(
  request: APIRequestContext,
  channel: string,
  content: string,
  from: string = VIK,
): Promise<void> {
  const res = await request.post('/auth/test/discord-say', {
    data: { channel, from, content, forwarded: true },
  });
  expect(res.status()).toBe(200);
}

/** What the portal has posted in the channel through its webhook. */
export async function discordSent(request: APIRequestContext, channel: string): Promise<SentMessage[]> {
  const res = await request.get(`/auth/test/discord-sent?channel=${channel}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as SentMessage[];
}

/** A message of a channel or of a post on the fake Discord, with the text of its embeds. */
export interface DiscordMessage {
  author: string;
  content: string;
  embeds: { title: string | null; description: string | null }[];
  fields: { name: string; value: string }[];
}

/** Every message of the channel or of the post with this name (the card of a ticket, the line of Add user). */
export async function discordMessages(
  request: APIRequestContext,
  channel: string,
): Promise<DiscordMessage[]> {
  const res = await request.get(`/auth/test/discord-messages?channel=${encodeURIComponent(channel)}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as DiscordMessage[];
}

/** The box to write in a channel, by its name. */
export const composerOf = (page: Page, channel: string) =>
  page.getByRole('combobox', { name: `Message #${channel}` });

/**
 * Signs Sasha in with her personal link and waits for the chat stream to be open: a message said on Discord before
 * that would be missed by the page (the page reads the channels once, then follows the stream).
 */
export async function signInToChat(page: Page): Promise<void> {
  const opened = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/portal/stream');
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  await opened;
}

/** Signs Sasha in, waits for the stream and opens a channel from the list. */
export async function openChannel(page: Page, channel: string): Promise<void> {
  await signInToChat(page);
  await page.getByRole('link', { name: new RegExp(`# ${channel}`) }).click();
  await expect(page.getByRole('heading', { name: `# ${channel}` })).toBeVisible();
}

/**
 * A browser that has not been asked about notifications yet. Headless Chromium answers "denied" without asking, and
 * the portal then hides what needs a push; nothing here presses a switch (it has no push service to subscribe to).
 */
export async function notAskedYet(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'default' });
  });
}
