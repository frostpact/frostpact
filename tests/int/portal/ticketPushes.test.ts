import { SnowflakeUtil } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, portalChannels, suggestions } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { HOUR_MS } from '../../../src/modules/structure/duration.ts';
import { INACTIVITY_MS } from '../../../src/modules/tickets/ticketService.ts';
import type { OpenInput } from '../../../src/modules/tickets/types.ts';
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
const DAX = testIdentity(PERSONAS.dax.id);
const VIK = testIdentity(PERSONAS.vik.id);
const MIRA = testIdentity(PERSONAS.mira.id);
const ROOT = testIdentity(PERSONAS.root.id);

const support: OpenInput = { type: 'support', topic: 'Nickname', description: 'My name is wrong' };
const mentions = (...ids: string[]) => ({
  chat: { attachments: [], embeds: [], reactions: [], mentions: ids },
});

let current: { settle: () => Promise<void>; closeStreams: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.closeStreams();
  await current?.settle();
  current = null;
});

/**
 * chatEnv with the services of the tickets: Sasha and Olga approved in ELM without Discord, Dax (R4) and Vik
 * (R5) of ELM with Discord, who see every ticket of ELM. Before anything is linked: `ticket()` opens the ticket of Sasha
 * with the service, which links its channel by itself.
 */
async function setup(over: { open?: boolean } = {}) {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100, ...over }, { pushes: true });
  // The fake server stamps its messages with the clock of the test, the clock of the bridge.
  e.gw.now = () => e.clock.now;
  const sasha = await e.approved('sasha', 'R2', '411111130');
  const olga = await e.approved('olga', 'R2', '411111131');
  const tickets = e.portalDeps.tickets!;
  const actorOf = async (id: IdentityId): Promise<Actor> => {
    const check = await e.services.auth.resolve(id);
    if (!check.ok) throw new Error(`no person ${id}: ${check.reason}`);
    return check.who.actor;
  };
  const sashaCookie = await e.portalCookie(sasha.id);
  const later = (ms = 1000) => {
    e.clock.now = new Date(e.clock.now.getTime() + ms);
  };
  /** The devices pushed, one entry per push, after checking no payload has a uuid. */
  const names = () => {
    for (const sent of e.pushSender.sent) expect(JSON.stringify(sent)).not.toMatch(UUID);
    return e.pushSender.sent.map((s) => s.endpoint.replace(FCM, '')).sort();
  };
  const pushOf = (name: string) => e.pushSender.sent.find((s) => s.endpoint === `${FCM}${name}`)?.payload;
  /** A person writes on Discord a second after the last word, and the gateway tells the inbox. */
  const discordSays = async (
    channelId: string,
    userId: string,
    content: string,
    opts: Parameters<typeof e.gw.addChatMessage>[3] = {},
  ) => {
    later();
    const id = e.gw.addChatMessage(channelId, userId, content, opts);
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    return id;
  };
  /** A message of the portal, sent to Discord, a second after the last word. */
  const portalSays = async (
    cookie: string,
    channelId: string,
    body: { content: string; replyToId?: string },
  ) => {
    later();
    const res = await e.portalSend('POST', `/api/portal/channels/${channelId}/messages`, body, cookie);
    expect(res.status).toBe(201);
    await e.bridge.outbox.idle();
    await e.settle();
    return ((await res.json()) as { message: { id: string } }).message.id;
  };
  const r = {
    ...e,
    sasha,
    olga,
    tickets,
    actorOf,
    sashaCookie,
    later,
    names,
    pushOf,
    discordSays,
    portalSays,
  };
  current = r;
  return r;
}
type Env = Awaited<ReturnType<typeof setup>>;

/** The ticket of Sasha opened and linked, Olga added by Dax, every one subscribed, nothing pushed yet. */
async function ticketOfSasha(e: Env) {
  const ticket = await e.tickets.service.open(await e.actorOf(e.sasha.id), support, e.clock.now);
  await e.settle();
  expect(e.bridge.linked.place(ticket.channelId)).toEqual({ kind: 'ticket', parentId: null });
  await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
  await e.settle();
  e.pushSender.clear();
  return ticket;
}

async function subscribeAll(e: Env) {
  await e.subscribeFor(e.sasha.id, 'sasha');
  await e.subscribeFor(e.olga.id, 'olga');
  await e.subscribeFor(DAX, 'dax');
  await e.subscribeFor(VIK, 'vik');
}

describe('the pushes of the messages of a ticket', () => {
  it('pushes nothing for what the ticket had before its link: the card is fresh but written before', async () => {
    const e = await setup();
    await subscribeAll(e);
    const ticket = await e.tickets.service.open(await e.actorOf(e.sasha.id), support, e.clock.now);
    await e.settle();
    const [link] = await db
      .select()
      .from(portalChannels)
      .where(eq(portalChannels.channelId, ticket.channelId));
    const stored = await db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.channelId, ticket.channelId));
    // The card is in the portal, fresh, and from the bot: only its time keeps it from pushing.
    expect(stored).toHaveLength(1);
    expect(stored[0]?.createdAt.getTime()).toBeLessThanOrEqual(link?.linkedAt.getTime() ?? 0);
    expect(e.names()).toEqual([]);
  });

  it('pushes a message of Discord to the people of the ticket, its number only, not to its author or the staff', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Can you send a screenshot?');
    expect(e.names()).toEqual(['olga', 'sasha']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload).toEqual({
        type: 'ticket',
        title: 'New message in ticket #0001',
        body: 'Open the portal to read it.',
        url: '/portal/tickets/1',
      });
      expect(sent.opts).toEqual({ ttlSeconds: 86400, urgency: 'high' });
    }
    const json = JSON.stringify(e.pushSender.sent);
    for (const secret of ['screenshot', 'ticket-0001', 'support', ticket.channelId]) {
      expect(json).not.toContain(secret);
    }
  });

  it('pushes a message written a millisecond after the link', async () => {
    const e = await setup();
    await subscribeAll(e);
    const ticket = await e.tickets.service.open(await e.actorOf(e.sasha.id), support, e.clock.now);
    await e.settle();
    e.later(1);
    const id = e.gw.addChatMessage(ticket.channelId, PERSONAS.dax.id, 'Hello');
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    expect(e.names()).toEqual(['sasha']);
  });

  it('sends the people of the ticket one push each, also when mentioned, and the mention to the others', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    await e.discordSays(
      ticket.channelId,
      PERSONAS.dax.id,
      `<@${PERSONAS.vik.id}> look`,
      mentions(PERSONAS.vik.id),
    );
    expect(e.names()).toEqual(['olga', 'sasha', 'vik']);
    expect(e.pushOf('sasha')?.type).toBe('ticket');
    expect(e.pushOf('olga')?.type).toBe('ticket');
    expect(e.pushOf('vik')).toEqual({
      type: 'mention',
      title: 'Dax mentioned you in ticket #0001',
      body: 'New message',
      url: '/portal/tickets/1',
    });
    e.pushSender.clear();

    // From Discord a person of the portal is mentioned by name: Sasha is in `mentioned` and still gets one push.
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Hi @Sasha');
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.content, 'Hi @Sasha'));
    expect(row?.mentionedIdentityIds).toContain(e.sasha.id);
    expect(e.names()).toEqual(['olga', 'sasha']);
    expect(e.pushSender.sent.every((s) => s.payload.type === 'ticket')).toBe(true);
    e.pushSender.clear();

    // A reply to her message of the portal: still the one `ticket`, never a second `mention`.
    const mine = await e.portalSays(e.sashaCookie, ticket.channelId, { content: 'Here it is' });
    e.pushSender.clear();
    const [sent] = await db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.id, Number(mine)));
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Thanks', {
      replyTo: sent?.discordMessageId ?? '',
    });
    expect(e.names()).toEqual(['olga', 'sasha']);
    expect(e.pushSender.sent.every((s) => s.payload.type === 'ticket')).toBe(true);
  });

  it('pushes an author with Discord too, in the language of the subscription', async () => {
    const e = await setup();
    const ticket = await e.tickets.service.open(await e.actorOf(DAX), support, e.clock.now);
    await e.settle();
    await e.subscribeFor(DAX, 'dax', 'ru');
    await e.subscribeFor(VIK, 'vik');
    await e.discordSays(ticket.channelId, PERSONAS.vik.id, 'Checking');
    expect(e.names()).toEqual(['dax']);
    expect(e.pushOf('dax')).toEqual({
      type: 'ticket',
      title: 'Новое сообщение в тикете #0001',
      body: 'Откройте портал, чтобы прочитать.',
      url: '/portal/tickets/1',
    });
  });

  it('pushes a message of the portal to the other people of the ticket, not to its author', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    await e.portalSays(e.sashaCookie, ticket.channelId, { content: 'I sent the screenshot' });
    expect(e.names()).toEqual(['olga']);
    expect(e.pushOf('olga')).toEqual({
      type: 'ticket',
      title: 'New message in ticket #0001',
      body: 'Open the portal to read it.',
      url: '/portal/tickets/1',
    });
  });

  it('does not push the ticket the person has open, nor one she muted', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    const stream = await e.portalGet('/api/portal/stream', e.sashaCookie);
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    if (reader) await reader.read();
    reader?.releaseLock();
    const watch = await e.portalSend(
      'PUT',
      '/api/portal/watching',
      { channelId: ticket.channelId },
      e.sashaCookie,
    );
    expect(watch.status).toBe(204);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'One');
    expect(e.names()).toEqual(['olga']);
    e.pushSender.clear();

    await e.closeStreams();
    const mute = await e.portalSend(
      'PUT',
      `/api/portal/channels/${ticket.channelId}/mute`,
      { muted: true },
      e.sashaCookie,
    );
    expect(mute.status).toBe(204);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Two');
    expect(e.names()).toEqual(['olga']);
  });

  it('follows the choices of the profile: push.ticket for the people, push.mention for the others', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    await e.portalDeps.prefs.setPush(e.sasha.id, { ticket: false }, e.clock.now);
    await e.portalDeps.prefs.setPush(VIK, { mention: false }, e.clock.now);
    await e.discordSays(
      ticket.channelId,
      PERSONAS.dax.id,
      `<@${PERSONAS.vik.id}> see`,
      mentions(PERSONAS.vik.id),
    );
    expect(e.names()).toEqual(['olga']);
    e.pushSender.clear();
    // Mentioned in her own ticket with push.ticket off: nothing, no `mention` in place of the `ticket`.
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Hi @Sasha');
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.content, 'Hi @Sasha'));
    expect(row?.mentionedIdentityIds).toContain(e.sasha.id);
    expect(e.names()).toEqual(['olga']);
  });

  it('pushes the people of the ticket nothing for what the bot writes there, a mention of the bot to the others', async () => {
    const e = await setup();
    const ticket = await e.tickets.service.open(await e.actorOf(e.sasha.id), support, e.clock.now);
    await e.settle();
    await subscribeAll(e);
    e.pushSender.clear();
    /** What the bot writes in the channel during `work`, handed to the inbox as the gateway does. */
    const botWrites = async (work: () => Promise<unknown>) => {
      const before = new Set(e.gw.messages.keys());
      await work();
      const written = [...e.gw.messages.keys()].filter(
        (id) => !before.has(id) && e.gw.messages.get(id)?.channelId === ticket.channelId,
      );
      expect(written).toHaveLength(1);
      for (const id of written) {
        expect(e.gw.chatOf(id).authorId).toBe(e.gw.botUserId);
        expect(await e.bridge.inbox.created(e.gw.chatOf(id))).toBe('saved');
      }
      await e.settle();
    };
    const dax = await e.actorOf(DAX);

    e.later();
    await botWrites(() => e.tickets.service.claim(dax, ticket.id));
    expect(e.names()).toEqual([]);

    // Olga added: the push of her notice only, which the message of the bot no longer takes off the screen.
    e.later();
    await botWrites(() => e.tickets.service.addUser(dax, ticket.id, e.olga, e.clock.now));
    expect(e.names()).toEqual(['olga']);
    expect(e.pushOf('olga')?.title).toBe('You were added to ticket #0001');
    e.pushSender.clear();

    // The reminder of the staff, 72 hours after the last message.
    e.later(INACTIVITY_MS + HOUR_MS);
    const stored = await e.tickets.repo.get(ticket.id);
    if (!stored) throw new Error('no ticket');
    const dueAt = new Date(stored.lastActivityAt.getTime() + INACTIVITY_MS).toISOString();
    await botWrites(() => e.tickets.service.handleInactivity({ ticketId: ticket.id, dueAt }, e.clock.now));
    expect(e.names()).toEqual([]);

    // A mention by the bot still reaches who is not in the ticket.
    e.later();
    const id = e.gw.addChatMessage(
      ticket.channelId,
      e.gw.botUserId,
      `<@${PERSONAS.vik.id}> please`,
      mentions(PERSONAS.vik.id),
    );
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
    expect(e.names()).toEqual(['vik']);
    expect(e.pushOf('vik')).toMatchObject({ type: 'mention', url: '/portal/tickets/1' });
  });

  it('does not push an old message saved by the recovery', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    e.later();
    const id = e.gw.addChatMessage(ticket.channelId, PERSONAS.dax.id, 'While the bot was off');
    e.later(11 * 60_000);
    await e.bridge.inbox.created(e.gw.chatOf(id), { catchUp: true });
    await e.settle();
    expect(e.names()).toEqual([]);
  });

  it('pushes a mention only to who sees the ticket when the push goes', async () => {
    const e = await setup();
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    await e.subscribeFor(MIRA, 'mira');
    await e.subscribeFor(ROOT, 'root');
    // Mira is staff of OAK: the ticket of ELM is not hers. Root is an Admin.
    await e.discordSays(
      ticket.channelId,
      PERSONAS.dax.id,
      `<@${PERSONAS.mira.id}> <@${PERSONAS.root.id}>`,
      mentions(PERSONAS.mira.id, PERSONAS.root.id),
    );
    expect(e.names()).toEqual(['olga', 'root', 'sasha']);
    e.pushSender.clear();

    // Olga no longer in the ticket (in memory, as after a change of the participants): no push for her.
    e.bridge.linked.setParticipants(ticket.channelId, [e.sasha.id]);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Next');
    expect(e.names()).toEqual(['sasha']);
  });

  it('pushes only the Admins while the portal is closed', async () => {
    const e = await setup({ open: false });
    await e.approvedPersona('dax', 'R4', '411111133');
    const dax = await e.gw.getMember(PERSONAS.dax.id);
    const ticket = await e.tickets.service.open(await e.actors.fromMember(dax!), support, e.clock.now);
    await e.settle();
    expect(e.bridge.linked.place(ticket.channelId)).toEqual({ kind: 'ticket', parentId: null });
    await e.subscribeFor(DAX, 'dax');
    await e.subscribeFor(ROOT, 'root');
    await e.subscribeFor(MIRA, 'mira');
    e.pushSender.clear();
    await e.discordSays(
      ticket.channelId,
      PERSONAS.vik.id,
      `<@${PERSONAS.root.id}> look`,
      mentions(PERSONAS.root.id),
    );
    // Dax, its author, would get the `ticket`: the closed portal speaks to the Admins only.
    expect(e.names()).toEqual(['root']);
    expect(e.pushOf('root')?.title).toBe('Vik mentioned you in ticket #0001');
  });

  it('counts a message of the portal as written after the link also when the clock of Discord is ahead', async () => {
    const e = await setup();
    // Discord three seconds ahead of the bot: the webhook of the ticket is younger than the clock of the bot.
    const discord = () => new Date(e.clock.now.getTime() + 3_000);
    e.gw.now = discord;
    vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (channelId, name) => {
      const id = SnowflakeUtil.generate({ timestamp: discord() }).toString();
      e.gw.webhooks.set(id, { channelId, token: `token-${id}`, name, avatar: false });
      return { id, token: `token-${id}` };
    });
    const ticket = await ticketOfSasha(e);
    await subscribeAll(e);
    const [link] = await db
      .select()
      .from(portalChannels)
      .where(eq(portalChannels.channelId, ticket.channelId));
    // Written a second later on the clock of the bot, still before linkedAt (on the clock of Discord).
    await e.portalSays(e.sashaCookie, ticket.channelId, { content: 'Right after' });
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.content, 'Right after'));
    expect(row?.createdAt.getTime()).toBeLessThanOrEqual(link?.linkedAt.getTime() ?? 0);
    expect(e.names()).toEqual(['olga']);
    e.pushSender.clear();
    // A message of Discord a second later is after the link on the clock of Discord.
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'And on Discord');
    expect(e.names()).toEqual(['olga', 'sasha']);
  });
});

/** The anonymous suggestion of Sasha: its post in #suggestions as the bot makes it, its row; the thread not linked yet. */
async function ideaOfSasha(e: Env) {
  const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
  const threadId = await e.gw.createPost(forumId, {
    name: 'Idea of Sasha',
    message: { content: 'card of the idea', allowedMentions: { parse: [] } },
    tagIds: [],
  });
  const [idea] = await db
    .insert(suggestions)
    .values({
      allianceId: e.elm.id,
      authorId: e.sasha.id,
      anonymous: true,
      title: 'Idea of Sasha',
      body: 'More events',
      authorName: null,
      status: 'open',
      threadId,
      createdAt: e.clock.now,
    })
    .returning();
  if (!idea) throw new Error('no suggestion');
  return { forumId, threadId, id: idea.id };
}

describe('the pushes of the threads of the suggestions', () => {
  it('names the suggestion by its number, never its anonymous author, and shows the text of the reply', async () => {
    const e = await setup();
    const idea = await ideaOfSasha(e);
    expect(await e.bridge.links.linkThread(idea.threadId, idea.forumId)).toBe('linked');
    await subscribeAll(e);
    const mine = await e.portalSays(e.sashaCookie, idea.threadId, { content: 'One more thing' });
    e.pushSender.clear();
    const [sent] = await db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.id, Number(mine)));
    await e.discordSays(idea.threadId, PERSONAS.vik.id, 'Good **point**', {
      replyTo: sent?.discordMessageId ?? '',
    });
    expect(e.names()).toEqual(['sasha']);
    expect(e.pushOf('sasha')).toEqual({
      type: 'mention',
      title: `Vik replied to you in suggestion #${idea.id}`,
      body: 'Good point',
      url: `/portal/suggestions/${idea.id}`,
    });
    expect(JSON.stringify(e.pushSender.sent)).not.toContain('Idea of Sasha');
    e.pushSender.clear();

    // A mention by name: the mention title of the suggestion.
    await e.discordSays(idea.threadId, PERSONAS.vik.id, 'What do you think, @Olga?');
    expect(e.names()).toEqual(['olga']);
    expect(e.pushOf('olga')?.title).toBe(`Vik mentioned you in suggestion #${idea.id}`);
  });

  it('pushes nothing for a mention written before the thread joined the portal, and one written after', async () => {
    const e = await setup();
    const idea = await ideaOfSasha(e);
    await subscribeAll(e);
    e.later();
    const before = e.gw.addChatMessage(idea.threadId, PERSONAS.vik.id, 'Before the link, @Olga');
    // Someone opens the page of the suggestion: the thread joins with its history, the mention a second old.
    expect(await e.bridge.links.linkThread(idea.threadId, idea.forumId)).toBe('linked');
    await e.settle();
    const [loaded] = await db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.discordMessageId, before));
    expect(loaded?.mentionedIdentityIds).toEqual([e.olga.id]);
    expect(e.names()).toEqual([]);

    await e.discordSays(idea.threadId, PERSONAS.vik.id, 'After the link, @Olga');
    expect(e.names()).toEqual(['olga']);
  });
});
