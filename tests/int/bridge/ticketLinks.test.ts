import { SnowflakeUtil } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  auditLog,
  bridgeMessages,
  portalChannels,
  ticketParticipants,
  tickets,
} from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { TooManyWebhooksError } from '../../../src/core/gateway/errors.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { LINK_RETRY_MS } from '../../../src/modules/bridge/links.ts';
import { bridgeStrings } from '../../../src/modules/bridge/strings.ts';
import { ticketOverwrites } from '../../../src/modules/tickets/access.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/**
 * chatEnv (the five channels of the chat linked) with the ticket of Sasha (no Discord) made as the bot makes it: its
 * channel in 🎫 TICKETS with the card of the bot, its row of tickets and of ticket_participants. Not in the portal: the
 * link writes its row of portal_channels.
 */
async function setup() {
  const e = await chatEnv(db);
  // The messages of the fake on the clock of the tests, the clock of the bridge.
  e.gw.now = () => e.clock.now;
  const warn = vi.spyOn(e.logger, 'warn');
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R2', '411111121');
  const category = (await e.setup.categoryId('tickets', null)) ?? '';
  const elmStaff = [await e.role('r4', e.elm.id), await e.role('r5', e.elm.id)];

  /** A channel in 🎫 TICKETS with no row of tickets (the bot makes the channel before the row is written). */
  const ticketChannel = (name: string) =>
    e.gw.createChannel({
      name,
      type: 'text',
      parentId: category,
      overwrites: ticketOverwrites({
        everyoneRoleId: 'everyone',
        botUserId: 'bot',
        authorDiscordId: null,
        staffRoleIds: elmStaff,
      }),
    });
  /** A ticket as the bot opens it: its channel, the card of the bot in it, its rows. */
  const openTicket = async (
    name: string,
    authorId: IdentityId,
    status: 'open' | 'closing' | 'closed' = 'open',
  ) => {
    const channelId = await ticketChannel(name);
    const card = e.gw.addChatMessage(channelId, 'bot', `card of ${name}`);
    const [row] = await db
      .insert(tickets)
      .values({
        type: name.endsWith('report') ? 'report' : 'support',
        authorId,
        allianceId: e.elm.id,
        channelId,
        cardMessageId: card,
        status,
        formData: { type: 'support', topic: 'Nickname', description: 'My name is wrong' },
        lastActivityAt: e.clock.now,
        createdAt: e.clock.now,
      })
      .returning();
    if (!row) throw new Error('no ticket');
    await db.insert(ticketParticipants).values({ ticketId: row.id, identityId: authorId });
    return channelId;
  };
  const ticket = await openTicket('ticket-0001-support', sasha.id);

  const hooksIn = (channelId: string) => [...e.gw.webhooks.values()].filter((w) => w.channelId === channelId);
  const row = async (channelId: string) =>
    (await db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId)))[0];
  const messagesIn = (channelId: string) =>
    db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.channelId, channelId))
      .orderBy(bridgeMessages.id);
  const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
  const later = (ms: number) => {
    e.clock.now = new Date(e.clock.now.getTime() + ms);
  };
  const warned = (message: string) => warn.mock.calls.some((call) => call[1] === message);
  const actorOf = async (persona: keyof typeof PERSONAS): Promise<Actor> => {
    const info = await e.gw.getMember(PERSONAS[persona].id);
    if (!info) throw new Error(`no member ${persona}`);
    return e.actors.fromMember(info);
  };
  // What the setup of the server wrote in #bot-log is not the business of these tests.
  e.posted.length = 0;
  return {
    e,
    sasha,
    olga,
    category,
    ticket,
    ticketChannel,
    openTicket,
    hooksIn,
    row,
    messagesIn,
    audits,
    later,
    warned,
    actorOf,
  };
}

describe('ChannelLinks.linkTicket', () => {
  it('links the channel of a ticket: its webhook, its last 100 messages, its people, no note and no audit', async () => {
    const { e, sasha, ticket, hooksIn, row, messagesIn, audits } = await setup();
    for (let i = 0; i < 120; i++) e.gw.addChatMessage(ticket, PERSONAS.dax.id, `message ${i}`);

    expect(await e.bridge.links.linkTicket(ticket)).toBe('linked');

    const stored = await row(ticket);
    if (!stored) throw new Error('no row');
    expect(stored).toMatchObject({ kind: 'ticket', parentId: null, linkedBy: null });
    const hooks = hooksIn(ticket);
    expect(hooks).toHaveLength(1);
    expect(e.bridge.vault.open(stored)).toEqual({ id: stored.webhookId, token: hooks[0]?.token });
    const loaded = await messagesIn(ticket);
    expect(loaded).toHaveLength(100);
    // The history counts as written before the link: the pushes of the tickets skip it.
    for (const m of loaded) expect(m.createdAt.getTime()).toBeLessThanOrEqual(stored.linkedAt.getTime());
    expect(e.bridge.linked.place(ticket)).toEqual({ kind: 'ticket', parentId: null });
    expect(e.bridge.linked.isParticipant(ticket, sasha.id)).toBe(true);
    expect(e.posted).toEqual([]);
    expect(await audits('portal.channel.link')).toEqual([]);
  });

  it('saves a linkedAt not before the card of the bot when the clock of Discord is ahead of the VPS', async () => {
    const { e, ticket, row, messagesIn } = await setup();
    // Discord three seconds ahead of the clock of the bot: a message written just before the link…
    const discord = e.clock.now.getTime() + 3_000;
    e.gw.now = () => new Date(discord);
    e.gw.addChatMessage(ticket, PERSONAS.dax.id, 'written just before the link');
    // …and the webhook a moment later; its id is a snowflake of the clock of Discord, like every id of Discord.
    vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (channelId, name) => {
      const id = SnowflakeUtil.generate({ timestamp: discord + 200 }).toString();
      e.gw.webhooks.set(id, { channelId, token: `token-${id}`, name, avatar: false });
      return { id, token: `token-${id}` };
    });

    expect(await e.bridge.links.linkTicket(ticket)).toBe('linked');

    const stored = await row(ticket);
    if (!stored) throw new Error('no row');
    const loaded = await messagesIn(ticket);
    expect(loaded.map((m) => m.content)).toEqual([
      'card of ticket-0001-support',
      'written just before the link',
    ]);
    for (const m of loaded) expect(m.createdAt.getTime()).toBeLessThanOrEqual(stored.linkedAt.getTime());
  });

  it('makes one webhook for two links at once, and answers already to a third', async () => {
    const { e, ticket, hooksIn } = await setup();
    const create = vi.spyOn(e.gw, 'createWebhook');
    const results = await Promise.all([e.bridge.links.linkTicket(ticket), e.bridge.links.linkTicket(ticket)]);
    expect(results).toEqual(['linked', 'linked']);
    expect(create).toHaveBeenCalledTimes(1);
    expect(hooksIn(ticket)).toHaveLength(1);
    expect(await e.bridge.links.linkTicket(ticket)).toBe('already');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('links no closed ticket: none before its webhook, and one closed during its link loses its row', async () => {
    const { e, ticket, olga, openTicket, row, hooksIn } = await setup();
    const closed = await openTicket('ticket-0002-support', olga.id, 'closed');
    const create = vi.spyOn(e.gw, 'createWebhook');
    expect(await e.bridge.links.linkTicket(closed)).toBe('failed');
    expect(create).not.toHaveBeenCalled();
    expect(hooksIn(closed)).toEqual([]);
    expect(await row(closed)).toBeUndefined();

    // The close ends between the webhook and the row: its notice found no row to take away.
    const made = e.gw.createWebhook.bind(e.gw);
    create.mockImplementationOnce(async (...args) => {
      const hook = await made(...args);
      await db.update(tickets).set({ status: 'closed' }).where(eq(tickets.channelId, ticket));
      return hook;
    });
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(await row(ticket)).toBeUndefined();
    expect(e.bridge.linked.has(ticket)).toBe(false);
    expect(e.posted).toEqual([]);
  });

  it('answers failed when Discord refuses the webhook, and asks again only after LINK_RETRY_MS', async () => {
    const { e, ticket, row, later, warned } = await setup();
    e.gw.failOn = 'createWebhook';
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(await row(ticket)).toBeUndefined();
    expect(e.bridge.linked.has(ticket)).toBe(false);
    expect(warned('portal tickets: no webhook for a ticket')).toBe(true);

    // A page of the ticket opened again and again: no webhook asked to Discord at every read.
    const create = vi.spyOn(e.gw, 'createWebhook');
    later(LINK_RETRY_MS - 1);
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(create).not.toHaveBeenCalled();
    later(1);
    expect(await e.bridge.links.linkTicket(ticket)).toBe('linked');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('deletes its webhook when the people or the row cannot be written, and waits before the next try', async () => {
    const { e, ticket, row, hooksIn, later, warned } = await setup();
    vi.spyOn(e.bridge.linked, 'syncParticipants').mockRejectedValueOnce(new Error('db down'));
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(hooksIn(ticket)).toHaveLength(0);
    expect(warned('portal tickets: could not link a ticket')).toBe(true);

    later(LINK_RETRY_MS);
    vi.spyOn(e.bridge.repo, 'insertChannel').mockRejectedValueOnce(new Error('db down'));
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(hooksIn(ticket)).toHaveLength(0);
    expect(await row(ticket)).toBeUndefined();

    const create = vi.spyOn(e.gw, 'createWebhook');
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(create).not.toHaveBeenCalled();
    later(LINK_RETRY_MS);
    expect(await e.bridge.links.linkTicket(ticket)).toBe('linked');
    expect(hooksIn(ticket)).toHaveLength(1);
  });

  it('recovers after a restart what was written in a linked ticket', async () => {
    const { e, ticket, row, messagesIn } = await setup();
    await e.bridge.links.linkTicket(ticket);
    expect((await row(ticket))?.lastMessageId).not.toBeNull();
    e.gw.addChatMessage(ticket, PERSONAS.dax.id, 'written while the bot was off');
    await e.bridge.inbox.catchUp();
    expect((await messagesIn(ticket)).map((m) => m.content)).toEqual([
      'card of ticket-0001-support',
      'written while the bot was off',
    ]);
  });
});

describe('ChannelLinks.linkOpenTickets', () => {
  it('links the tickets not closed that are not in the portal, skips the closed ones, and counts', async () => {
    const { e, sasha, olga, ticket, openTicket, row, hooksIn } = await setup();
    const closing = await openTicket('ticket-0002-support', olga.id, 'closing');
    const closed = await openTicket('ticket-0003-report', sasha.id, 'closed');
    const already = await openTicket('ticket-0004-report', olga.id);
    await e.bridge.links.linkTicket(already);
    expect(await e.bridge.repo.unlinkedTicketChannels()).toEqual([ticket, closing]);

    expect(await e.bridge.links.linkOpenTickets()).toBe(2);

    expect((await row(ticket))?.kind).toBe('ticket');
    expect((await row(closing))?.kind).toBe('ticket');
    expect(await row(closed)).toBeUndefined();
    expect(hooksIn(closed)).toHaveLength(0);
    expect(hooksIn(already)).toHaveLength(1);
    expect(e.bridge.linked.isParticipant(closing, olga.id)).toBe(true);
    expect(await e.bridge.repo.unlinkedTicketChannels()).toEqual([]);
  });

  it('goes on with the others when one fails; the failed ones wait LINK_RETRY_MS before their next try', async () => {
    const { e, olga, ticket, openTicket, row, hooksIn, later } = await setup();
    const second = await openTicket('ticket-0002-support', olga.id);
    const third = await openTicket('ticket-0003-report', olga.id);
    // The first: Discord has no webhooks left (30007 or 30058). The second: the database refuses its row.
    const create = vi.spyOn(e.gw, 'createWebhook').mockRejectedValueOnce(new TooManyWebhooksError(ticket));
    vi.spyOn(e.bridge.repo, 'insertChannel').mockRejectedValueOnce(new Error('db down'));

    expect(await e.bridge.links.linkOpenTickets()).toBe(1);

    expect(await row(ticket)).toBeUndefined();
    expect(await row(second)).toBeUndefined();
    expect(hooksIn(second)).toHaveLength(0);
    expect((await row(third))?.kind).toBe('ticket');

    create.mockClear();
    expect(await e.bridge.links.linkTicket(ticket)).toBe('failed');
    expect(await e.bridge.links.linkTicket(second)).toBe('failed');
    expect(create).not.toHaveBeenCalled();
    later(LINK_RETRY_MS);
    expect(await e.bridge.links.linkOpenTickets()).toBe(2);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('goes on with the others when the link of one throws', async () => {
    const { e, olga, ticket, openTicket, row, warned } = await setup();
    const second = await openTicket('ticket-0002-support', olga.id);
    vi.spyOn(e.bridge.repo, 'channel').mockRejectedValueOnce(new Error('db down'));
    expect(await e.bridge.links.linkOpenTickets()).toBe(1);
    expect(await row(ticket)).toBeUndefined();
    expect((await row(second))?.kind).toBe('ticket');
    expect(warned('portal tickets: could not link a ticket')).toBe(true);
  });

  it('links no ticket after the stop of the bot, and waits for the one on its way', async () => {
    const { e, olga, ticket, openTicket, row, hooksIn } = await setup();
    const second = await openTicket('ticket-0002-support', olga.id);
    const third = await openTicket('ticket-0003-report', olga.id);
    const make = e.gw.createWebhook.bind(e.gw);
    let stopping: Promise<void> | null = null;
    const create = vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (...args) => {
      // The bot stops while the first webhook is made (onStop of the bridge module).
      if (stopping === null) {
        stopping = e.bridge.links.stop();
      }
      return make(...args);
    });
    const linked = await e.bridge.links.linkOpenTickets();
    await stopping;
    expect(linked).toBe(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect((await row(ticket))?.kind).toBe('ticket');
    expect(await row(second)).toBeUndefined();
    expect(await row(third)).toBeUndefined();
    expect(hooksIn(second)).toHaveLength(0);
  });

  it('does not try a ticket whose channel was deleted while the bot was off, and says nothing', async () => {
    const { e, ticket, row, warned } = await setup();
    await e.gw.deleteChannel(ticket);
    const create = vi.spyOn(e.gw, 'createWebhook');
    expect(await e.bridge.links.linkOpenTickets()).toBe(0);
    expect(create).not.toHaveBeenCalled();
    expect(warned('portal tickets: no webhook for a ticket')).toBe(false);
    expect(await row(ticket)).toBeUndefined();
  });

  it('tries every ticket when the view of the server is empty: a deleted channel cannot be told', async () => {
    const { e, ticket, row } = await setup();
    const view = await e.gw.permissionView();
    vi.spyOn(e.gw, 'permissionView').mockResolvedValueOnce({ ...view, channels: new Map() });
    expect(await e.bridge.links.linkOpenTickets()).toBe(1);
    expect((await row(ticket))?.kind).toBe('ticket');
  });
});

describe('ChannelLinks.dropDeleted and dropMissing with the tickets', () => {
  it('drops a ticket in silence, a channel of the chat with its note and audit, a row already gone with nothing', async () => {
    const { e, sasha, ticket, row, messagesIn, audits } = await setup();
    await e.bridge.links.linkTicket(ticket);
    expect(await messagesIn(ticket)).toHaveLength(1);

    await e.bridge.links.dropDeleted(ticket);

    expect(await row(ticket)).toBeUndefined();
    expect(await messagesIn(ticket)).toEqual([]);
    expect(e.bridge.linked.has(ticket)).toBe(false);
    expect(e.bridge.linked.isParticipant(ticket, sasha.id)).toBe(false);
    expect(e.posted).toEqual([]);
    expect(await audits('portal.channel.unlink')).toEqual([]);

    // The second of the two calls of a close (the notice and the event of Discord): nothing left, nothing to tell.
    await e.bridge.links.dropDeleted(ticket);
    expect(e.posted).toEqual([]);
    expect(await audits('portal.channel.unlink')).toEqual([]);

    const chat = e.idOf('elm-chat');
    await e.bridge.links.dropDeleted(chat);
    expect(await row(chat)).toBeUndefined();
    expect(e.posted).toEqual([bridgeStrings.channelDeleted(chat)]);
    expect(await audits('portal.channel.unlink')).toMatchObject([
      { actorId: null, target: `<#${chat}>`, details: { reason: 'deleted' } },
    ]);
  });

  it('drops at the start, in silence, a ticket whose channel was deleted while the bot was off', async () => {
    const { e, ticket, row, audits } = await setup();
    await e.bridge.links.linkTicket(ticket);
    e.gw.channels.delete(ticket);
    expect(await e.bridge.links.dropMissing()).toEqual([ticket]);
    expect(await row(ticket)).toBeUndefined();
    expect(e.bridge.linked.has(ticket)).toBe(false);
    expect(e.posted).toEqual([]);
    expect(await audits('portal.channel.unlink')).toEqual([]);
  });

  it('counts only the channels of the chat against a partial cache, never the tickets', async () => {
    const { e, ticketChannel, row, warned } = await setup();
    const linkSome = async (from: number) => {
      const ids: string[] = [];
      for (let i = from; i < from + 6; i++) {
        const id = await ticketChannel(`ticket-${String(i).padStart(4, '0')}-support`);
        expect(await e.bridge.links.linkTicket(id)).toBe('linked');
        ids.push(id);
      }
      return ids;
    };
    // Six tickets deleted while the bot was off, the five channels of the chat there: the tickets go.
    const deleted = await linkSome(10);
    for (const id of deleted) e.gw.channels.delete(id);
    expect((await e.bridge.links.dropMissing()).sort()).toEqual([...deleted].sort());
    for (const id of deleted) expect(await row(id)).toBeUndefined();

    // Three of the five channels of the chat missing, six tickets there: a partial cache, nothing goes.
    const open = await linkSome(20);
    const missing = ['elm-chat', 'general', 'oak-chat'].map((name) => e.idOf(name));
    for (const id of missing) e.gw.channels.delete(id);
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    for (const id of [...missing, ...open]) expect(await row(id)).toBeDefined();
    expect(
      warned(
        'portal chat: more than half of the linked channels are missing, none is dropped (the next start looks again)',
      ),
    ).toBe(true);
  });
});

describe('ChannelLinks.link and the channels of the tickets', () => {
  it('refuses the channel of a ticket, whatever its status, and any channel of 🎫 TICKETS, without a webhook', async () => {
    const { e, olga, ticket, ticketChannel, openTicket, hooksIn, actorOf } = await setup();
    const root = await actorOf('root');
    const refused = async (channelId: string) => {
      const err = await e.bridge.links.link(root, channelId).catch((x: unknown) => x);
      expect(err).toBeInstanceOf(UserFacingError);
      expect((err as Error).message).toBe(bridgeStrings.ticketChannel);
      expect(hooksIn(channelId)).toHaveLength(0);
      expect(e.bridge.linked.has(channelId)).toBe(false);
    };
    // Open and not in the portal yet: as a channel of the chat it would be in the Chat and in the pushes.
    await refused(ticket);
    // Closed, and its channel moved out of 🎫 TICKETS by hand.
    const closed = await openTicket('ticket-0002-support', olga.id, 'closed');
    const moved = e.gw.channels.get(closed);
    if (!moved) throw new Error('no channel');
    moved.parentId = null;
    await refused(closed);
    // In 🎫 TICKETS without its row yet: the bot makes the channel inside the transaction of the row.
    await refused(await ticketChannel('ticket-0003-support'));
    // Already a ticket of the portal: the same answer, not "already in the portal".
    expect(await e.bridge.links.linkTicket(ticket)).toBe('linked');
    const err = await e.bridge.links.link(root, ticket).catch((x: unknown) => x);
    expect((err as Error).message).toBe(bridgeStrings.ticketChannel);
    expect((await e.bridge.repo.channel(ticket))?.kind).toBe('ticket');
    // The other channels: as before.
    expect((await e.bridge.links.link(root, e.idOf('leadership'))).kind).toBe('linked');
  });
});
