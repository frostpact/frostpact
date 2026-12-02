import { createECDH, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import type { PortalChannel, PortalPush } from '@api/portal';
import { composerOf, discordSay, expect, resetSeed, signInWithLink, test } from './fixtures';

resetSeed();

type Pushes = { endpoint: string; payload: PortalPush }[];

const watchOf = (page: Page, channelId: string | null) =>
  page.waitForResponse((res) => {
    const r = res.request();
    return (
      res.ok() &&
      r.method() === 'PUT' &&
      new URL(r.url()).pathname === '/api/portal/watching' &&
      (r.postDataJSON() as { channelId: string | null }).channelId === channelId
    );
  });

test('a push for a mention comes once, and not while the channel is open', async ({
  page,
  request,
  consoleErrors,
}) => {
  await signInWithLink(page, 'Sasha');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  const key = createECDH('prime256v1');
  key.generateKeys();
  const subscribed = await page.request.post('/api/portal/push/subscriptions', {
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
  expect(subscribed.status()).toBe(204);
  const pushes = async (): Promise<Pushes> => {
    const res = await request.get('/auth/test/pushes');
    expect(res.status()).toBe(200);
    return (await res.json()) as Pushes;
  };
  expect(await pushes()).toEqual([]);

  await discordSay(request, 'elm-chat', 'Hi @Sasha, ready?');
  await expect.poll(async () => (await pushes()).length).toBe(1);
  const [first] = await pushes();
  expect(first?.payload).toMatchObject({
    type: 'mention',
    title: 'Vik mentioned you in #elm-chat',
    body: 'Hi @Sasha, ready?',
  });
  expect(first?.payload.url).toMatch(/^\/portal\/chat\/\d+$/);
  expect(JSON.stringify(await pushes())).not.toMatch(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );

  // The channel is open: the message arrives in the conversation and no push goes out.
  const channels = (await (await page.request.get('/api/portal/channels')).json()) as
    PortalChannel[] | { channels: PortalChannel[] };
  const list = Array.isArray(channels) ? channels : channels.channels;
  const idOf = (name: string) => {
    const found = list.find((c) => c.name === name);
    if (!found) throw new Error(`no channel ${name}`);
    return String(found.id);
  };
  const watching = watchOf(page, idOf('elm-chat'));
  await page.getByRole('link', { name: /# elm-chat/ }).click();
  await expect(composerOf(page, 'elm-chat')).toBeVisible();
  await watching;
  await discordSay(request, 'elm-chat', 'Still there, @Sasha?');
  await expect(page.getByText('Still there, @Sasha?')).toBeVisible();
  // The one wait of the story: it proves that something does not come.
  await page.waitForTimeout(2_000);
  expect(await pushes()).toHaveLength(1);

  // To another channel, without passing by the list: the new page tells its own channel and nothing says "none".
  const nulls: unknown[] = [];
  page.on('request', (r) => {
    if (
      r.method() === 'PUT' &&
      new URL(r.url()).pathname === '/api/portal/watching' &&
      (r.postDataJSON() as { channelId: string | null }).channelId === null
    )
      nulls.push(r.postDataJSON());
  });
  const general = watchOf(page, idOf('general'));
  await page.evaluate((id) => {
    window.history.pushState({}, '', `/portal/chat/${id}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, idOf('general'));
  await general;
  await expect(page.getByRole('heading', { name: '# general' })).toBeVisible();
  // The server has the answer of the PUT of general: any PUT with null would have left before it.
  expect(nulls).toEqual([]);

  // Back to the list: the channel on screen is none.
  const left = watchOf(page, null);
  await page.getByRole('link', { name: 'Back to the channels' }).click();
  await left;
  // The channel just watched is not open any more: its mention now comes as a push.
  await discordSay(request, 'general', 'Third time, @Sasha?');
  await expect.poll(async () => (await pushes()).length).toBe(2);
  expect((await pushes())[1]?.payload).toMatchObject({
    type: 'mention',
    title: 'Vik mentioned you in #general',
    body: 'Third time, @Sasha?',
  });
  expect(consoleErrors).toEqual([]);
});
