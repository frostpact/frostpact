import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bridgeMessages, portalPrefs } from '../../../src/core/db/schema.ts';
import { chatEvent } from '../../../src/modules/bridge/live.ts';
import { testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FCM = 'https://fcm.googleapis.com/fcm/send/';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

let current: { settle: () => Promise<void>; closeStreams: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.closeStreams();
  await current?.settle();
  current = null;
});

async function setup() {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100 }, { pushes: true });
  // The fake server stamps its messages with the clock of the test, so the age of a message follows it.
  e.gw.now = () => e.clock.now;
  // The channels were linked a minute ago: what is written now comes after their link.
  e.clock.now = new Date(e.clock.now.getTime() + 60_000);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R2', '411111130');
  const vik = await e.approvedPersona('vik', 'R5', '411111121');
  await e.subscribeFor(sasha.id, 'sasha');
  await e.subscribeFor(sasha.id, 'sasha2');
  await e.subscribeFor(olga.id, 'olga');
  const mira = testIdentity(PERSONAS.mira.id);
  await e.subscribeFor(mira, 'mira');
  await e.subscribeFor(vik, 'vik');
  const cookie = await e.portalCookie(sasha.id);
  const olgaCookie = await e.portalCookie(olga.id);
  const r = { ...e, sasha, olga, vik, mira, cookie, olgaCookie };
  current = r;
  e.pushSender.clear();
  return r;
}
type Env = Awaited<ReturnType<typeof setup>>;

/** The devices pushed, one entry per push (a double push on a device shows), after checking no payload has a uuid. */
const names = (e: Env) => {
  for (const sent of e.pushSender.sent) expect(JSON.stringify(sent)).not.toMatch(UUID);
  return e.pushSender.sent.map((s) => s.endpoint.replace(FCM, '')).sort();
};
const say = async (e: Env, channel: string, content: string) => {
  const id = await e.discordSays(channel, PERSONAS.vik.id, content);
  await e.settle();
  return id;
};
const watch = async (e: Env, channel: string | null) => {
  expect((await e.portalSend('PUT', '/api/portal/watching', { channelId: channel }, e.cookie)).status).toBe(
    204,
  );
};
const openStream = async (e: Env) => {
  const res = await e.portalGet('/api/portal/stream', e.cookie);
  expect(res.status).toBe(200);
  const reader = res.body?.getReader();
  if (reader) await reader.read();
  reader?.releaseLock();
};

describe('the pushes of mentions and replies', () => {
  it('pushes a mention from Discord, with the name, the text and the page, and no uuid', async () => {
    const e = await setup();
    await say(e, 'elm-chat', 'Hi @Sasha');
    expect(names(e)).toEqual(['sasha', 'sasha2']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload).toEqual({
        type: 'mention',
        title: 'Vik mentioned you in #elm-chat',
        body: 'Hi @Sasha',
        url: `/portal/chat/${e.idOf('elm-chat')}`,
      });
      expect(sent.opts).toEqual({ ttlSeconds: 86400, urgency: 'high' });
      expect(JSON.stringify(sent)).not.toMatch(UUID);
    }
  });

  it('pushes a reply from the portal once the message is sent, not while sending', async () => {
    const e = await setup();
    const first = await e.send(e.cookie, 'elm-chat', { content: 'question' });
    const mine = (await first.json()) as { message: { id: string } };
    await e.bridge.outbox.idle();
    e.pushSender.clear();
    // Discord answers only when the gate opens: until then the reply stays `sending`.
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const original = e.gw.executeWebhook.bind(e.gw);
    e.gw.executeWebhook = async (hook, payload) => {
      await gate;
      return original(hook, payload);
    };
    const res = await e.portalSend(
      'POST',
      `/api/portal/channels/${e.idOf('elm-chat')}/messages`,
      { content: 'an answer', replyToId: mine.message.id },
      e.olgaCookie,
    );
    expect(res.status).toBe(201);
    expect(((await res.json()) as { message: { status: string } }).message.status).toBe('sending');
    await e.settle();
    expect(names(e)).toEqual([]);
    open();
    await e.bridge.outbox.idle();
    await e.settle();
    expect(names(e)).toEqual(['sasha', 'sasha2']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload.title).toBe('Olga replied to you in #elm-chat');
      expect(sent.payload.body).toBe('an answer');
    }
  });

  it('does not push the channel the person has open, on any device, but the others and after the stream closes', async () => {
    const e = await setup();
    await openStream(e);
    await watch(e, e.idOf('elm-chat'));
    await say(e, 'elm-chat', 'Hi @Sasha one');
    expect(names(e)).toEqual([]);
    await say(e, 'general', 'Hi @Sasha two');
    expect(names(e)).toEqual(['sasha', 'sasha2']);
    e.pushSender.clear();
    // 91 seconds after the last word of the tab: it counts no more.
    e.clock.now = new Date(e.clock.now.getTime() + 91_000);
    await say(e, 'elm-chat', 'Hi @Sasha three');
    expect(names(e)).toEqual(['sasha', 'sasha2']);
    e.pushSender.clear();
    await watch(e, e.idOf('elm-chat'));
    await say(e, 'elm-chat', 'Hi @Sasha four');
    expect(names(e)).toEqual([]);
    await e.closeStreams();
    await say(e, 'elm-chat', 'Hi @Sasha five');
    expect(names(e)).toEqual(['sasha', 'sasha2']);
  });

  it('does not push a channel the person muted in the portal', async () => {
    const e = await setup();
    const res = await e.portalSend(
      'PUT',
      `/api/portal/channels/${e.idOf('elm-chat')}/mute`,
      { muted: true },
      e.cookie,
    );
    expect(res.status).toBe(204);
    await say(e, 'elm-chat', 'Hi @Sasha');
    expect(names(e)).toEqual([]);
    await say(e, 'general', 'Hi @Sasha');
    expect(names(e)).toEqual(['sasha', 'sasha2']);
  });

  it('does not push a person who cannot see the channel, even if mentioned', async () => {
    const e = await setup();
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, `hey <@${PERSONAS.mira.id}>`, {
      chat: { attachments: [], embeds: [], reactions: [], mentions: [PERSONAS.mira.id] },
    });
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    expect(names(e)).toEqual([]);
    // The same text in a channel she sees pushes.
    const ok = e.gw.addChatMessage(e.idOf('oak-chat'), PERSONAS.vik.id, `hey <@${PERSONAS.mira.id}>`, {
      chat: { attachments: [], embeds: [], reactions: [], mentions: [PERSONAS.mira.id] },
    });
    await e.bridge.inbox.created(e.gw.chatOf(ok));
    await e.settle();
    expect(names(e)).toEqual(['mira']);
  });

  it('does not push the author mentioning themselves, nor a person with the type off', async () => {
    const e = await setup();
    // The fake takes the mentions from `chat.mentions` only: the author is in `mentioned`, as for a self-mention.
    const own = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, `me <@${PERSONAS.vik.id}>`, {
      chat: { attachments: [], embeds: [], reactions: [], mentions: [PERSONAS.vik.id] },
    });
    await e.bridge.inbox.created(e.gw.chatOf(own));
    await e.settle();
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.discordMessageId, own));
    expect(row?.mentionedIdentityIds).toEqual([e.vik]);
    expect(names(e)).toEqual([]);
    await db.insert(portalPrefs).values({ identityId: e.sasha.id, pushMention: false });
    await say(e, 'elm-chat', 'Hi @Sasha');
    expect(names(e)).toEqual([]);
  });

  it('does not push an old message: the catch-up after a restart, a channel just linked', async () => {
    const e = await setup();
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, 'Hi @Sasha');
    e.clock.now = new Date(e.clock.now.getTime() + 20 * 60_000);
    await e.bridge.inbox.created(e.gw.chatOf(id), { catchUp: true });
    await e.settle();
    expect(names(e)).toEqual([]);
    // The recent messages of a channel just linked arrive the same way.
    const old = e.gw.addChatMessage(e.idOf('general'), PERSONAS.vik.id, 'Hi @Sasha, old');
    e.clock.now = new Date(e.clock.now.getTime() + 20 * 60_000);
    await e.bridge.inbox.load(e.idOf('general'), [e.gw.chatOf(old)]);
    await e.settle();
    expect(names(e)).toEqual([]);
  });

  it('does not push a fresh mention in the history of a channel an Admin links, but one written after', async () => {
    const e = await setup();
    // A channel next to #general, seen as #general is.
    const general = (await e.gw.permissionView()).channels.get(e.idOf('general'));
    if (!general?.parentId) throw new Error('no general');
    const lounge = await e.gw.createChannel({
      name: 'lounge',
      type: 'text',
      parentId: general.parentId,
      overwrites: [...general.overwrites],
    });
    const before = e.gw.addChatMessage(lounge, PERSONAS.vik.id, 'Hi @Sasha, before');
    const root = await e.gw.getMember(PERSONAS.root.id);
    if (!root) throw new Error('no root');
    expect(await e.bridge.links.link(await e.actors.fromMember(root), lounge)).toMatchObject({
      kind: 'linked',
      loaded: 1,
    });
    await e.settle();
    const [loaded] = await db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.discordMessageId, before));
    expect(loaded?.mentionedIdentityIds).toEqual([e.sasha.id]);
    expect(names(e)).toEqual([]);

    e.clock.now = new Date(e.clock.now.getTime() + 1000);
    const after = e.gw.addChatMessage(lounge, PERSONAS.vik.id, 'Hi @Sasha, after');
    await e.bridge.inbox.created(e.gw.chatOf(after));
    await e.settle();
    expect(names(e)).toEqual(['sasha', 'sasha2']);
  });

  it('shows no uuid in the title, even in the name of a webhook', async () => {
    const e = await setup();
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), 'webhook-user', 'Hi @Sasha', {
      webhookId: '555555555555555555',
      username: 'bot 123e4567-e89b-12d3-a456-426614174000',
    });
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    expect(names(e)).toEqual(['sasha', 'sasha2']);
    expect(e.pushSender.sent[0]?.payload.title).toBe('bot … mentioned you in #elm-chat');
  });

  it('pushes the same message once when the bus publishes it twice in a row', async () => {
    const e = await setup();
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, 'Hi @Sasha');
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    e.pushSender.clear();
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.content, 'Hi @Sasha'));
    if (!row) throw new Error('no row');
    // A new id seen for the first time, published twice without waiting in between.
    const again = await e.bridge.repo.insertFromDiscord({
      channelId: row.channelId,
      discordMessageId: '999999999999999001',
      authorDiscordId: PERSONAS.vik.id,
      authorIdentityId: testIdentity(PERSONAS.vik.id),
      authorName: null,
      content: 'Hi @Sasha again',
      replyToId: null,
      embeds: [],
      attachments: [],
      reactions: [],
      mentionedIdentityIds: [e.sasha.id],
      createdAt: e.clock.now,
      editedAt: null,
    });
    if (!again) throw new Error('no row');
    e.live.publish(chatEvent('message', again));
    e.live.publish(chatEvent('message', again));
    await e.settle();
    expect(names(e)).toEqual(['sasha', 'sasha2']);
  });

  it('pushes nothing for @everyone, @here or a role', async () => {
    const e = await setup();
    await say(e, 'elm-chat', '@everyone look');
    await say(e, 'elm-chat', '@here look');
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, 'role <@&333333333333333333>');
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    expect(names(e)).toEqual([]);
  });
});
