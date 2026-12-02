import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, portalChannels, portalNotifications } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { viewerOf } from '../../../src/modules/bridge/access.ts';
import { AUTHOR_ALLOW } from '../../../src/modules/tickets/access.ts';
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
const MIRA = testIdentity(PERSONAS.mira.id);
const ROOT = testIdentity(PERSONAS.root.id);
const VIK = testIdentity(PERSONAS.vik.id);
/** A Moderator with Discord (a name of the seeded test people). */
const MOD = 'mod1';

const support: OpenInput = { type: 'support', topic: 'Nickname', description: 'My name is wrong' };

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

/**
 * chatEnv with the services of the tickets of the portal: Sasha, Olga and Pavel (R4) approved in ELM without Discord,
 * Dax (R4 of ELM), Mira (R4 of OAK) and Root (Admin) with Discord.
 */
async function setup(pushes = true) {
  const e = await chatEnv(db, {}, { pushes });
  e.gw.now = () => e.clock.now;
  const sasha = await e.approved('sasha', 'R2', '411111130');
  const olga = await e.approved('olga', 'R2', '411111131');
  const pavel = await e.approved('pavel', 'R4', '411111132');
  const tickets = e.portalDeps.tickets!;
  const resolved = async (id: IdentityId) => {
    const check = await e.services.auth.resolve(id);
    if (!check.ok) throw new Error(`no person ${id}: ${check.reason}`);
    return check.who;
  };
  const actorOf = async (id: IdentityId): Promise<Actor> => (await resolved(id)).actor;
  const viewer = async (id: IdentityId) => viewerOf(await resolved(id));
  const open = async (input: OpenInput = support, author: IdentityId = sasha.id) =>
    tickets.service.open(await actorOf(author), input, e.clock.now);
  const close = async (by: IdentityId, ticketId: number, reason: string) =>
    tickets.close.close(await actorOf(by), ticketId, reason, e.clock.now);
  const staffOn = (id: IdentityId) => e.portalDeps.prefs.setPush(id, { staff: true }, e.clock.now);
  const rows = (id: IdentityId) =>
    db.select().from(portalNotifications).where(eq(portalNotifications.identityId, id));
  const names = () => e.pushSender.sent.map((s) => s.endpoint.replace(FCM, '')).sort();
  const row = async (channelId: string) =>
    (await db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId)))[0];
  const messagesIn = (channelId: string) =>
    db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, channelId));
  const r = {
    ...e,
    sasha,
    olga,
    pavel,
    tickets,
    actorOf,
    viewer,
    open,
    close,
    staffOn,
    rows,
    names,
    row,
    messagesIn,
  };
  current = r;
  return r;
}

describe('a new ticket', () => {
  it('links its channel, keeps its author in memory, and pushes the staff who see it and turned it on', async () => {
    const e = await setup();
    for (const [id, name] of [
      [DAX, 'dax'],
      [MIRA, 'mira'],
      [ROOT, 'root'],
      [e.pavel.id, 'pavel'],
      [e.sasha.id, 'sasha'],
    ] as const) {
      await e.subscribeFor(id, name);
      await e.staffOn(id);
    }
    const ticket = await e.open();
    await e.settle();
    expect(await e.row(ticket.channelId)).toMatchObject({ kind: 'ticket' });
    expect(e.bridge.linked.place(ticket.channelId)).toEqual({ kind: 'ticket', parentId: null });
    expect(e.bridge.linked.isParticipant(ticket.channelId, e.sasha.id)).toBe(true);
    // The staff of ELM with or without Discord and the Admins; not OAK, never the author.
    expect(e.names()).toEqual(['dax', 'pavel', 'root']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload).toEqual({
        type: 'staff',
        title: 'New ticket #0001',
        body: 'Open the portal to read it.',
        url: '/portal/tickets/1',
      });
      expect(sent.opts).toMatchObject({ ttlSeconds: 604800 });
    }
    expect(await db.select().from(portalNotifications)).toHaveLength(0);
  });

  it('logs a link that fails as a link, not as a push', async () => {
    const e = await setup();
    const warn = vi.spyOn(e.logger, 'warn');
    vi.spyOn(e.bridge.links, 'linkTicket').mockRejectedValueOnce(new Error('db down'));
    await e.open();
    await e.settle();
    const messages = warn.mock.calls.map((call) => call[1]);
    expect(messages).toContain('portal tickets: could not link a ticket');
    expect(messages).not.toContain('portal push failed');
  });

  it('does not push who left the staff pushes off (the default)', async () => {
    const e = await setup();
    await e.subscribeFor(DAX, 'dax');
    await e.subscribeFor(ROOT, 'root');
    await e.staffOn(ROOT);
    await e.open();
    await e.settle();
    expect(e.names()).toEqual(['root']);
  });

  it('never pushes its author, staff as they may be', async () => {
    const e = await setup();
    for (const [id, name] of [
      [ROOT, 'root'],
      [e.pavel.id, 'pavel'],
    ] as const) {
      await e.subscribeFor(id, name);
      await e.staffOn(id);
    }
    await e.open(support, e.pavel.id);
    await e.settle();
    expect(e.names()).toEqual(['root']);
  });

  it('pushes the Admins only while the portal is closed', async () => {
    const e = await chatEnv(db, { open: false }, { pushes: true });
    current = e;
    const pavel = await e.approved('pavel', 'R4', '411111132');
    await e.approvedPersona('dax', 'R4', '411111133');
    for (const [id, name] of [
      [ROOT, 'root'],
      [VIK, 'vik'],
      [pavel.id, 'pavel'],
    ] as const) {
      await e.subscribeFor(id, name);
      await e.portalDeps.prefs.setPush(id, { staff: true }, e.clock.now);
    }
    const dax = await e.gw.getMember(PERSONAS.dax.id);
    await e.portalDeps.tickets!.service.open(await e.actors.fromMember(dax!), support, e.clock.now);
    await e.settle();
    // Vik (R5 with Discord) and Pavel (R4 without) see the channel, but the closed portal speaks to the Admins only.
    expect(e.pushSender.sent.map((s) => s.endpoint.replace(FCM, ''))).toEqual(['root']);
  });

  it('pushes a report only to who sees its channel, the Moderators and the Admins, and never its text', async () => {
    const e = await setup();
    e.gw.addMember(MOD, { displayName: 'Moddy', roleIds: [await e.role('moderator', null)] });
    for (const [id, name] of [
      [DAX, 'dax'],
      [ROOT, 'root'],
      [e.pavel.id, 'pavel'],
      [testIdentity(MOD), 'mod'],
    ] as const) {
      await e.subscribeFor(id, name);
      await e.staffOn(id);
    }
    await e.open({
      type: 'report',
      reportedUserId: null,
      reportedIdentityId: e.olga.id,
      what: 'Olga cheats',
    });
    await e.settle();
    expect(e.names()).toEqual(['mod', 'root']);
    const json = JSON.stringify(e.pushSender.sent.map((s) => s.payload));
    for (const secret of ['report', 'ticket-0001', 'Olga', 'cheats']) expect(json).not.toContain(secret);
    expect(json).not.toMatch(UUID);
  });

  it('pushes a report on a Moderator to the Admins only, as its channel says when the push goes', async () => {
    const e = await setup();
    const moderator = await e.role('moderator', null);
    e.gw.addMember(MOD, { displayName: 'Moddy', roleIds: [moderator] });
    e.gw.addMember('moderator', { displayName: 'Other mod', roleIds: [moderator] });
    for (const [id, name] of [
      [ROOT, 'root'],
      [testIdentity(MOD), 'mod'],
    ] as const) {
      await e.subscribeFor(id, name);
      await e.staffOn(id);
    }
    await e.open({ type: 'report', reportedUserId: 'moderator', what: 'Abuse' });
    await e.settle();
    expect(e.names()).toEqual(['root']);
  });
});

describe('a person added to a ticket', () => {
  it('is in memory when Add user answers; without Discord a notification and a push of a fixed text', async () => {
    const e = await setup();
    await e.subscribeFor(e.olga.id, 'olga');
    await e.subscribeFor(VIK, 'vik');
    const ticket = await e.open();
    await e.settle();
    const dax = await e.actorOf(DAX);
    await e.tickets.service.addUser(dax, ticket.id, e.olga, e.clock.now);
    expect(e.bridge.linked.isParticipant(ticket.channelId, e.olga.id)).toBe(true);
    expect((await e.rows(e.olga.id)).map((r) => [r.type, r.params])).toEqual([
      ['ticket_added', { ticket: '#0001', by: 'Dax', id: '1' }],
    ]);
    await e.settle();
    expect(e.names()).toEqual(['olga']);
    expect(e.pushSender.sent[0]?.payload).toEqual({
      type: 'ticket',
      title: 'You were added to ticket #0001',
      body: 'Open the portal to read it.',
      url: '/portal/tickets/1',
    });
    expect(e.pushSender.sent[0]?.opts).toMatchObject({ ttlSeconds: 604800 });

    // A person with Discord has the permission on the channel and the message of the bot: nothing more.
    await e.tickets.service.addUser(dax, ticket.id, { id: VIK, discordUserId: PERSONAS.vik.id }, e.clock.now);
    await e.settle();
    expect(await e.rows(VIK)).toHaveLength(0);
    expect(e.names()).toEqual(['olga']);
  });
});

describe('the close of a ticket', () => {
  it('tells its author without Discord in the bell, pushes a fixed text, and takes the place away in silence', async () => {
    const e = await setup();
    await e.subscribeFor(e.sasha.id, 'sasha');
    await e.subscribeFor(e.olga.id, 'olga');
    const ticket = await e.open();
    await e.settle();
    const dax = await e.actorOf(DAX);
    await e.tickets.service.addUser(dax, ticket.id, e.olga, e.clock.now);
    const said = e.gw.addChatMessage(ticket.channelId, PERSONAS.dax.id, 'Fixed it');
    await e.bridge.inbox.created(e.gw.chatOf(said));
    expect((await e.messagesIn(ticket.channelId)).length).toBeGreaterThan(0);
    await e.settle();
    e.pushSender.clear();
    const posted = e.posted.length;

    expect(await e.close(DAX, ticket.id, 'Olga was banned')).toEqual({ channelDeleted: true });
    expect((await e.rows(e.sasha.id)).map((r) => [r.type, r.params])).toEqual([
      ['ticket_closed', { ticket: '#0001', by: 'Dax', reason: 'Olga was banned', id: '1' }],
    ]);
    // Only the author: Olga was added, she gets nothing.
    expect((await e.rows(e.olga.id)).map((r) => r.type)).toEqual(['ticket_added']);
    expect(await e.row(ticket.channelId)).toBeUndefined();
    expect(await e.messagesIn(ticket.channelId)).toHaveLength(0);
    expect(e.bridge.linked.has(ticket.channelId)).toBe(false);
    expect(e.posted.slice(posted).filter((text) => text.includes(ticket.channelId))).toEqual([]);
    await e.settle();
    expect(e.names()).toEqual(['sasha']);
    expect(e.pushSender.sent[0]?.payload).toEqual({
      type: 'ticket',
      title: 'Ticket #0001 was closed',
      body: 'Open the portal to see the reason.',
      url: '/portal/tickets/1',
    });
    expect(JSON.stringify(e.pushSender.sent)).not.toContain('banned');
  });

  it('takes the place away also when Discord kept the channel: who was in the ticket no longer sees it', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.settle();
    await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    expect(await e.bridge.access.inChannel(await e.viewer(e.olga.id), ticket.channelId)).not.toBeNull();
    e.gw.failOn = 'deleteChannel';
    expect(await e.close(DAX, ticket.id, 'Solved')).toEqual({ channelDeleted: false });
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
    expect(await e.row(ticket.channelId)).toBeUndefined();
    expect(e.bridge.linked.has(ticket.channelId)).toBe(false);
    expect(e.bridge.linked.isParticipant(ticket.channelId, e.olga.id)).toBe(false);
    expect(e.bridge.linked.isParticipant(ticket.channelId, e.sasha.id)).toBe(false);
    for (const id of [e.olga.id, e.sasha.id, DAX]) {
      expect(await e.bridge.access.inChannel(await e.viewer(id), ticket.channelId)).toBeNull();
    }
  });

  it('takes the row away also when the memory lost the place (a link that failed after its row)', async () => {
    const e = await setup(false);
    const ticket = await e.open();
    await e.settle();
    e.bridge.linked.delete(ticket.channelId);
    await e.close(DAX, ticket.id, 'Solved');
    expect(await e.row(ticket.channelId)).toBeUndefined();
  });

  it('forgets the place in memory when its row cannot be taken away, logs it, and still tells the author', async () => {
    const e = await setup();
    await e.subscribeFor(e.sasha.id, 'sasha');
    const ticket = await e.open();
    await e.settle();
    e.gw.failOn = 'deleteChannel';
    vi.spyOn(e.bridge.links, 'dropDeleted').mockRejectedValueOnce(new Error('database down'));
    const warn = vi.spyOn(e.logger, 'warn');
    await e.close(DAX, ticket.id, 'Solved');
    expect(await e.row(ticket.channelId)).toBeDefined();
    expect(e.bridge.linked.has(ticket.channelId)).toBe(false);
    expect(e.bridge.linked.isParticipant(ticket.channelId, e.sasha.id)).toBe(false);
    expect(await e.bridge.access.inChannel(await e.viewer(e.sasha.id), ticket.channelId)).toBeNull();
    expect(
      warn.mock.calls.some(
        (call) => call[1] === 'portal tickets: could not take a closed ticket out of the portal',
      ),
    ).toBe(true);
    expect((await e.rows(e.sasha.id)).map((r) => r.type)).toEqual(['ticket_closed']);
    await e.settle();
    expect(e.names()).toEqual(['sasha']);
  });

  it('takes the place away when the ticket closed while its channel was being linked', async () => {
    const e = await setup(false);
    const create = e.gw.createWebhook.bind(e.gw);
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let made = false;
    vi.spyOn(e.gw, 'createWebhook').mockImplementationOnce(async (...args) => {
      const hook = await create(...args);
      made = true;
      await gate;
      return hook;
    });
    const ticket = await e.open();
    await vi.waitFor(() => expect(made).toBe(true));
    await e.close(DAX, ticket.id, 'Solved');
    release();
    await e.settle();
    expect(await e.row(ticket.channelId)).toBeUndefined();
    expect(e.bridge.linked.has(ticket.channelId)).toBe(false);
  });

  it('puts the reason in the bell as plain text: no mention, timestamp, uuid or markdown of Discord', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.settle();
    const reason =
      'ask <@200000000000000003> before <t:1764400000:F>, ref 3f2504e0-4f89-11d3-9a0c-0305e82c3301 **now**';
    await e.close(DAX, ticket.id, reason);
    const shown = (await e.rows(e.sasha.id))[0]?.params.reason ?? '';
    expect(shown.startsWith('ask @Dax before')).toBe(true);
    for (const raw of ['<@', '<t:', '**', '3f2504e0-4f89-11d3-9a0c-0305e82c3301']) {
      expect(shown).not.toContain(raw);
    }
    expect(shown).toContain('2025-11-29');
  });

  it('keeps in the bell what only the author reads: the text of a spoiler and the lines', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.settle();
    await e.close(DAX, ticket.id, 'Banned for ||cheating with Olga|| 5*3\nSee the rules');
    expect((await e.rows(e.sasha.id))[0]?.params.reason).toBe(
      'Banned for cheating with Olga 5*3\nSee the rules',
    );
  });

  it('tells nothing to an author with Discord, also when the notice says they have none', async () => {
    const e = await setup();
    await e.subscribeFor(DAX, 'dax');
    const ticket = await e.open(support, DAX);
    await e.settle();
    await e.close(ROOT, ticket.id, 'Done');
    // CloseService reads the author best effort: a failed read says "no Discord".
    await e.notices.send(
      {
        kind: 'ticket.closed',
        ticketId: ticket.id,
        channelId: ticket.channelId,
        authorId: DAX,
        authorHasDiscord: false,
        by: 'Root',
        reason: 'Done',
      },
      e.logger,
    );
    await e.settle();
    expect(await e.rows(DAX)).toHaveLength(0);
    expect(e.pushSender.sent.filter((s) => s.payload.type === 'ticket')).toHaveLength(0);
  });
});

describe('a person who deleted their data', () => {
  const deleteMyData = async (e: Awaited<ReturnType<typeof setup>>, id: IdentityId) => {
    const res = await e.portalSend(
      'DELETE',
      '/api/portal/me',
      { confirm: 'DELETE' },
      await e.portalCookie(id),
    );
    expect(res.status).toBe(204);
    expect(await e.identities.erased(id)).toBe(true);
  };

  it('gets no bell, no event and no push when their ticket closes', async () => {
    const e = await setup();
    await e.subscribeFor(e.sasha.id, 'sasha');
    const ticket = await e.open();
    await e.settle();
    await deleteMyData(e, e.sasha.id);
    const heard: string[] = [];
    e.live.subscribe((event) => void heard.push(event.kind));
    await e.close(DAX, ticket.id, 'Olga was banned');
    await e.settle();
    expect(await e.rows(e.sasha.id)).toEqual([]);
    expect(heard).not.toContain('notice');
    expect(e.pushSender.sent).toEqual([]);
    expect(await e.row(ticket.channelId)).toBeUndefined();
  });

  it('gets no push even from a subscription left behind: no bell, no push', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.settle();
    await deleteMyData(e, e.sasha.id);
    // Delete my data removes the subscriptions: one made afterwards stands for one left behind.
    await e.subscribeFor(e.sasha.id, 'sasha');
    await e.close(DAX, ticket.id, 'Solved');
    // Add user refuses who is no longer a member; the notice is the same path all the same.
    await e.notices.send(
      {
        kind: 'ticket.added',
        ticketId: ticket.id,
        channelId: ticket.channelId,
        identityId: e.sasha.id,
        hasDiscord: false,
        by: 'Dax',
      },
      e.logger,
    );
    await e.settle();
    expect(await e.rows(e.sasha.id)).toEqual([]);
    expect(e.pushSender.sent).toEqual([]);
  });

  it('gets no bell when the status of their suggestion changes', async () => {
    const e = await setup();
    const suggestions = e.portalDeps.suggestions!;
    const idea = await suggestions.service.create(
      await e.actorOf(e.sasha.id),
      { title: 'More events', description: 'One more event a week', anonymous: false },
      e.clock.now,
    );
    await deleteMyData(e, e.sasha.id);
    await suggestions.service.setStatus(await e.actorOf(ROOT), idea.id, 'rejected', 'Sasha asked too much');
    expect(await e.rows(e.sasha.id)).toEqual([]);
  });
});

describe('the status of a suggestion', () => {
  it('goes to the bell of its author only, without a push, the reason as plain text, none as empty', async () => {
    const e = await setup();
    await e.subscribeFor(e.sasha.id, 'sasha');
    const suggestions = e.portalDeps.suggestions!;
    const sashaActor = await e.actorOf(e.sasha.id);
    const root = await e.actorOf(ROOT);
    const idea = await suggestions.service.create(
      sashaActor,
      { title: 'More events', description: 'One more event a week', anonymous: false },
      e.clock.now,
    );
    await suggestions.service.setStatus(root, idea.id, 'accepted', 'Good idea');
    await suggestions.service.setStatus(root, idea.id, 'under_review', '');
    await suggestions.service.setStatus(root, idea.id, 'done', 'See <@200000000000000003> **soon**');
    await e.settle();
    expect((await e.rows(e.sasha.id)).map((r) => r.params)).toEqual([
      { id: String(idea.id), title: 'More events', status: 'accepted', reason: 'Good idea' },
      { id: String(idea.id), title: 'More events', status: 'under_review', reason: '' },
      // The names of the cache of the gateway, as the page of a closed ticket (never the snowflake).
      { id: String(idea.id), title: 'More events', status: 'done', reason: 'See @Dax soon' },
    ]);
    expect((await e.rows(e.sasha.id)).every((r) => r.type === 'suggestion_status')).toBe(true);
    expect(e.pushSender.sent).toHaveLength(0);
  });
});

describe('without pushes (no VAPID keys)', () => {
  it('links, keeps the people and writes the notifications all the same', async () => {
    const e = await setup(false);
    const ticket = await e.open();
    await e.settle();
    expect(await e.row(ticket.channelId)).toMatchObject({ kind: 'ticket' });
    await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    expect(e.bridge.linked.isParticipant(ticket.channelId, e.olga.id)).toBe(true);
    await e.close(DAX, ticket.id, 'Solved');
    await e.settle();
    expect((await e.rows(e.olga.id)).map((r) => r.type)).toEqual(['ticket_added']);
    expect((await e.rows(e.sasha.id)).map((r) => r.type)).toEqual(['ticket_closed']);
    expect(await e.row(ticket.channelId)).toBeUndefined();
    expect(e.pushSender.sent).toHaveLength(0);
  });
});

describe('Discord linked with a ticket open', () => {
  async function linkedSetup() {
    const e = await setup(false);
    const ticket = await e.open();
    await e.settle();
    e.gw.addMember('sasha-d', { displayName: 'Sasha', username: 'sashad' });
    return { ...e, ticket };
  }
  const authorOverwrite = (e: Awaited<ReturnType<typeof linkedSetup>>) =>
    e.gw.channels.get(e.ticket.channelId)?.overwrites.find((o) => o.id === 'sasha-d');

  it('the Discord link route: the channel gets the overwrite of an author for her account, and the portal still lets her write', async () => {
    const e = await linkedSetup();
    expect(authorOverwrite(e)).toBeUndefined();
    await e.services.discordLink.link(await e.actorOf(DAX), e.sasha.id, 'sasha-d');
    expect(authorOverwrite(e)).toMatchObject({ type: 'member', allow: AUTHOR_ALLOW });
    // With Discord her row of ticket_participants no longer counts.
    expect(e.bridge.linked.isParticipant(e.ticket.channelId, e.sasha.id)).toBe(false);
    const viewer = await e.viewer(e.sasha.id);
    expect(viewer.discordUserId).toBe('sasha-d');
    expect((await e.bridge.access.inChannel(viewer, e.ticket.channelId))?.can.write).toBe(true);
  });

  it('the Discord link request route: the confirmation of the person does the same', async () => {
    const e = await linkedSetup();
    await e.membersDeps.linkRequests.request(e.sasha.id, 'sasha-d', e.clock.now);
    const request = await e.membersDeps.linkRequests.open(e.sasha.id, e.clock.now);
    await e.services.discordLink.answer(e.sasha.id, request?.id ?? '', true, e.clock.now);
    expect(authorOverwrite(e)).toMatchObject({ type: 'member', allow: AUTHOR_ALLOW });
    expect((await e.bridge.access.inChannel(await e.viewer(e.sasha.id), e.ticket.channelId))?.can.write).toBe(
      true,
    );
  });
});
