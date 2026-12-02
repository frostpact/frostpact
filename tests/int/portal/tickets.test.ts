import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { portalSilences } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { LINK_RETRY_MS } from '../../../src/modules/bridge/links.ts';
import type {
  PortalMe,
  PortalMessagePage,
  PortalNotificationList,
  PortalTicket,
  PortalTicketList,
} from '../../../src/modules/portal/api/types.ts';
import type { OpenInput } from '../../../src/modules/tickets/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DAX = testIdentity(PERSONAS.dax.id);
const VIK = testIdentity(PERSONAS.vik.id);
const MIRA = testIdentity(PERSONAS.mira.id);
const ROOT = testIdentity(PERSONAS.root.id);
const FORBIDDEN = { error: { code: 'forbidden', message: "You can't do this here." } };
const DAY_MS = 86_400_000;

const support: OpenInput = { type: 'support', topic: 'Nickname', description: 'Wrong name' };

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

/**
 * chatEnv with the people of the tickets: Sasha, Olga and Pavel (R4) approved in ELM without Discord; Dax (R4)
 * and Vik (R5) of ELM, Mira (R4 of OAK) and Root (the Admin, R2 of ELM) approved with Discord.
 */
async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100, ...over });
  // The fake server stamps its messages with the clock of the test, the clock of the bridge.
  e.gw.now = () => e.clock.now;
  const sasha = await e.approved('sasha', 'R2', '411111140');
  const olga = await e.approved('olga', 'R2', '411111141');
  const pavel = await e.approved('pavel', 'R4', '411111142');
  await e.approvedPersona('dax', 'R4', '411111143');
  await e.approvedPersona('vik', 'R5', '411111144');
  await e.members.addApproved(
    MIRA,
    e.oak.id,
    lookedUp('411111145', { nickname: 'Mira' }),
    'R4',
    VIK,
    e.clock.now,
  );
  await e.members.addApproved(
    ROOT,
    e.elm.id,
    lookedUp('411111146', { nickname: 'Root' }),
    'R2',
    VIK,
    e.clock.now,
  );
  // Null only in the tests without the tickets module, which open none.
  const tickets = e.portalDeps.tickets!;
  const actorOf = async (id: IdentityId): Promise<Actor> => {
    const check = await e.services.auth.resolve(id);
    if (!check.ok) throw new Error(`no person ${id}: ${check.reason}`);
    return check.who.actor;
  };
  const cookies = {
    sasha: await e.portalCookie(sasha.id),
    olga: await e.portalCookie(olga.id),
    pavel: await e.portalCookie(pavel.id),
    dax: await e.portalCookie(DAX),
    vik: await e.portalCookie(VIK),
    mira: await e.portalCookie(MIRA),
    root: await e.portalCookie(ROOT),
  };
  const get = async <T>(path: string, cookie: string) => {
    const res = await e.portalGet(path, cookie);
    return { status: res.status, body: (await res.json()) as T };
  };
  const list = (cookie: string) => get<PortalTicketList>('/api/portal/tickets', cookie);
  const detail = (id: number | string, cookie: string) =>
    get<PortalTicket>(`/api/portal/tickets/${id}`, cookie);
  const me = async (cookie: string) => (await get<PortalMe>('/api/portal/me', cookie)).body;
  /** A ticket opened with the service, its channel linked by the notice of the opening. */
  const open = async (input: OpenInput = support, author: IdentityId = sasha.id) => {
    const ticket = await tickets.service.open(await actorOf(author), input, e.clock.now);
    await e.settle();
    return ticket;
  };
  const later = (ms = 1000) => {
    e.clock.now = new Date(e.clock.now.getTime() + ms);
  };
  /** A person writes on Discord a second later, and the gateway tells the inbox. */
  const discordSays = async (channelId: string, userId: string, content: string) => {
    later();
    const id = e.gw.addChatMessage(channelId, userId, content);
    await e.bridge.inbox.created(e.gw.chatOf(id));
    await e.settle();
  };
  /** the channel state route on the last message of the channel. */
  const readAll = async (channelId: string, cookie: string) => {
    const page = await get<PortalMessagePage>(`/api/portal/channels/${channelId}/messages`, cookie);
    const last = page.body.messages.at(-1);
    if (!last) throw new Error('no message to read');
    const res = await e.portalSend(
      'PUT',
      `/api/portal/channels/${channelId}/read`,
      { lastReadId: last.id },
      cookie,
    );
    expect(res.status).toBe(204);
  };
  const r = {
    ...e,
    sasha,
    olga,
    pavel,
    tickets,
    actorOf,
    cookies,
    get,
    list,
    detail,
    me,
    open,
    later,
    discordSays,
    readAll,
  };
  current = r;
  return r;
}

describe('GET the list of the tickets', () => {
  it('lists the ticket of its author with the role, and what the author may still open', async () => {
    const e = await setup();
    const ticket = await e.open();
    const { status, body } = await e.list(e.cookies.sasha);
    expect(status).toBe(200);
    expect(body.tickets).toEqual([
      {
        id: String(ticket.id),
        number: '#0001',
        type: 'support',
        status: 'open',
        allianceTag: 'ELM',
        role: 'author',
        claimed: false,
        createdAt: ticket.createdAt.toISOString(),
        closedAt: null,
        // The card of the bot, loaded with the link: not read yet.
        unread: 1,
      },
    ]);
    // One open ticket per type: the report only.
    expect(body.canOpen).toEqual(['report']);
  });

  it('offers nothing to open to a silenced person, both types to one with nothing open', async () => {
    const e = await setup();
    expect((await e.list(e.cookies.sasha)).body).toEqual({ tickets: [], canOpen: ['support', 'report'] });
    const until = new Date(e.clock.now.getTime() + 3_600_000);
    await db.insert(portalSilences).values({ identityId: e.sasha.id, until, reason: 'noise' });
    expect((await e.list(e.cookies.sasha)).body.canOpen).toEqual([]);
  });

  it('shows the staff of the ticket with or without Discord, the added person, and nobody else', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    await e.settle();
    const roleOf = async (cookie: string) => (await e.list(cookie)).body.tickets.map((t) => t.role);
    expect(await roleOf(e.cookies.dax)).toEqual(['staff']);
    expect(await roleOf(e.cookies.vik)).toEqual(['staff']);
    // An R4 without Discord: the roles the sync would give open the channel.
    expect(await roleOf(e.cookies.pavel)).toEqual(['staff']);
    // Added without Discord: the row of ticket_participants is the access.
    expect(await roleOf(e.cookies.olga)).toEqual(['added']);
    // The R4 of another alliance.
    expect(await roleOf(e.cookies.mira)).toEqual([]);
  });

  it('keeps a person added with Discord in the ticket through the overwrite of the channel, as on Discord', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.tickets.service.addUser(
      await e.actorOf(DAX),
      ticket.id,
      { id: MIRA, discordUserId: PERSONAS.mira.id },
      e.clock.now,
    );
    await e.settle();
    expect((await e.list(e.cookies.mira)).body.tickets.map((t) => t.role)).toEqual(['added']);
    expect((await e.detail(ticket.id, e.cookies.mira)).status).toBe(200);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Hi Mira');
    expect((await e.me(e.cookies.mira)).tickets).toBe(1);
    // The overwrite taken away on Discord: the row of ticket_participants alone does not open the channel.
    const overwrites = (await e.gw.permissionView()).channels.get(ticket.channelId)?.overwrites ?? [];
    await e.gw.setOverwrites(
      ticket.channelId,
      overwrites.filter((o) => o.id !== PERSONAS.mira.id),
    );
    expect((await e.list(e.cookies.mira)).body.tickets).toEqual([]);
    expect(await e.detail(ticket.id, e.cookies.mira)).toEqual({ status: 403, body: FORBIDDEN });
    expect((await e.me(e.cookies.mira)).tickets).toBe(0);
  });

  it('gives the role of the staff to a member of its staff who was also added, with or without Discord', async () => {
    const e = await setup();
    const ticket = await e.open();
    const vik = await e.actorOf(VIK);
    await e.tickets.service.addUser(vik, ticket.id, { id: DAX, discordUserId: PERSONAS.dax.id }, e.clock.now);
    await e.tickets.service.addUser(vik, ticket.id, e.pavel, e.clock.now);
    await e.settle();
    for (const cookie of [e.cookies.dax, e.cookies.pavel]) {
      expect((await e.list(cookie)).body.tickets.map((t) => t.role)).toEqual(['staff']);
      expect((await e.detail(ticket.id, cookie)).body).toMatchObject({
        role: 'staff',
        can: { close: true, claim: true, addUser: true },
      });
    }
    // Added, the ticket is one of their own: the `me` route counts it.
    await e.readAll(ticket.channelId, e.cookies.dax);
    await e.discordSays(ticket.channelId, PERSONAS.vik.id, 'Welcome');
    expect((await e.me(e.cookies.dax)).tickets).toBe(1);
  });

  it('reads the tags of the alliances of the tickets the person sees only', async () => {
    const e = await setup();
    await e.open();
    const findById = vi.spyOn(e.portalDeps.alliances, 'findById');
    expect((await e.list(e.cookies.mira)).body.tickets).toEqual([]);
    expect(findById).not.toHaveBeenCalledWith(e.elm.id);
  });

  it('lists the tickets not closed, the newest first, with the closed ones of the author of the last 30 days', async () => {
    const e = await setup();
    const first = await e.open();
    e.later();
    const report = await e.open({ type: 'report', reportedUserId: PERSONAS.mira.id, what: 'Spam' });
    e.later();
    await e.tickets.close.close(await e.actorOf(e.sasha.id), first.id, 'Solved', e.clock.now);
    await e.settle();
    e.later();
    const again = await e.open();
    const body = (await e.list(e.cookies.sasha)).body;
    expect(body.tickets.map((t) => [t.id, t.status])).toEqual([
      [String(again.id), 'open'],
      [String(report.id), 'open'],
      [String(first.id), 'closed'],
    ]);
    expect(body.canOpen).toEqual([]);
    // 30 days after the close the closed ticket is gone from the list.
    e.later(30 * DAY_MS);
    expect((await e.list(e.cookies.sasha)).body.tickets.map((t) => t.id)).toEqual([
      String(again.id),
      String(report.id),
    ]);
  });
});

describe('GET one ticket', () => {
  it('gives its author the form, the conversation and what they may do, and writes through the webhook', async () => {
    const e = await setup();
    const ticket = await e.open();
    const { status, body } = await e.detail(ticket.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: String(ticket.id),
      number: '#0001',
      type: 'support',
      status: 'open',
      role: 'author',
      author: 'Sasha',
      claimedBy: null,
      form: { type: 'support', topic: 'Nickname', description: 'Wrong name' },
      closeReason: null,
      can: { close: true, claim: false, addUser: false },
    });
    expect(body.channel).toMatchObject({
      id: ticket.channelId,
      kind: 'ticket',
      category: null,
      muted: false,
      can: { view: true, write: true },
    });
    expect(body.unread).toBe(body.channel?.unread);
    expect(JSON.stringify(body)).not.toMatch(UUID);

    // The send route in the channel of the ticket: the message reaches Discord through its webhook.
    const res = await e.portalSend(
      'POST',
      `/api/portal/channels/${body.channel?.id}/messages`,
      { content: 'hello' },
      e.cookies.sasha,
    );
    expect(res.status).toBe(201);
    await e.bridge.outbox.idle();
    const sent = [...e.gw.messages.values()].filter(
      (m) => m.channelId === ticket.channelId && m.webhookId !== undefined,
    );
    expect(sent.map((m) => [m.username, m.payload.content])).toEqual([['Sasha · portal', 'hello']]);
  });

  it('gives the staff Claim and Add user, the added person neither, and takes the writing away on a timeout', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    await e.settle();
    const dax = (await e.detail(ticket.id, e.cookies.dax)).body;
    expect(dax).toMatchObject({
      role: 'staff',
      can: { close: true, claim: true, addUser: true },
      channel: { id: ticket.channelId, can: { write: true } },
    });
    const pavel = (await e.detail(ticket.id, e.cookies.pavel)).body;
    expect(pavel).toMatchObject({ role: 'staff', can: { close: true, claim: true, addUser: true } });
    const olga = (await e.detail(ticket.id, e.cookies.olga)).body;
    expect(olga).toMatchObject({
      role: 'added',
      can: { close: false, claim: false, addUser: false },
      channel: { id: ticket.channelId, can: { write: true } },
    });

    // Claimed by Dax: no Claim for him any more, the name of who took it for everyone.
    await e.tickets.service.claim(await e.actorOf(DAX), ticket.id);
    expect((await e.detail(ticket.id, e.cookies.dax)).body).toMatchObject({
      claimed: true,
      claimedBy: 'Dax',
      can: { claim: false, addUser: true },
    });
    expect((await e.detail(ticket.id, e.cookies.sasha)).body).toMatchObject({ claimedBy: 'Dax' });

    // A timeout of Discord takes the writing away, as in the chat.
    const member = e.gw.members.get(PERSONAS.dax.id);
    if (!member) throw new Error('no dax');
    member.timeoutUntil = new Date(e.clock.now.getTime() + 3_600_000);
    expect((await e.detail(ticket.id, e.cookies.dax)).body.channel?.can).toMatchObject({
      view: true,
      write: false,
      attach: false,
    });
  });

  it('answers the same 403 for a ticket of someone else and for one that does not exist (IDOR)', async () => {
    const e = await setup();
    const ticket = await e.open();
    const missing = await e.detail(999, e.cookies.mira);
    expect(missing).toEqual({ status: 403, body: FORBIDDEN });
    // Mira, R4 of OAK; Olga, a member of ELM who is not in the ticket.
    expect(await e.detail(ticket.id, e.cookies.mira)).toEqual(missing);
    expect(await e.detail(ticket.id, e.cookies.olga)).toEqual(missing);
    expect(await e.detail(999, e.cookies.sasha)).toEqual(missing);
    // Not a number: 400, as any invalid path.
    expect((await e.detail('abc', e.cookies.sasha)).status).toBe(400);
  });

  it('names the reported person to who sees the report, never by id, and hides it from the staff of the alliance', async () => {
    const e = await setup();
    const report = await e.open({
      type: 'report',
      reportedUserId: null,
      reportedIdentityId: e.olga.id,
      what: 'Spam',
    });
    const { status, body } = await e.detail(report.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body.form).toEqual({ type: 'report', reported: 'Olga', what: 'Spam' });
    expect(JSON.stringify(body)).not.toMatch(UUID);
    // A report is for the Moderators (and the Admins): not for the R4 and R5 of ELM, not for who is reported.
    for (const cookie of [e.cookies.dax, e.cookies.vik, e.cookies.pavel, e.cookies.olga]) {
      expect((await e.list(cookie)).body.tickets).toEqual([]);
      expect(await e.detail(report.id, cookie)).toEqual({ status: 403, body: FORBIDDEN });
    }
  });

  it('names a reported person with Discord by the server name, never by the snowflake, and a former member as such', async () => {
    const e = await setup();
    const report = await e.open({ type: 'report', reportedUserId: PERSONAS.mira.id, what: 'Spam' });
    const body = (await e.detail(report.id, e.cookies.sasha)).body;
    expect(body.form).toEqual({ type: 'report', reported: 'Mira', what: 'Spam' });
    expect(JSON.stringify(body)).not.toContain(PERSONAS.mira.id);
    e.gw.members.delete(PERSONAS.mira.id);
    expect((await e.detail(report.id, e.cookies.sasha)).body.form).toEqual({
      type: 'report',
      reported: 'Former member',
      what: 'Spam',
    });
  });

  it('shows a closed ticket to its author only, with the reason and without the conversation', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    await e.settle();
    e.later();
    await e.tickets.close.close(await e.actorOf(DAX), ticket.id, 'Solved', e.clock.now);
    await e.settle();
    const listed = (await e.list(e.cookies.sasha)).body;
    expect(listed.tickets).toEqual([
      expect.objectContaining({
        id: String(ticket.id),
        status: 'closed',
        role: 'author',
        unread: 0,
        closedAt: e.clock.now.toISOString(),
      }),
    ]);
    expect(listed.canOpen).toEqual(['support', 'report']);
    const { status, body } = await e.detail(ticket.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      status: 'closed',
      role: 'author',
      unread: 0,
      closeReason: 'Solved',
      channel: null,
      can: { close: false, claim: false, addUser: false },
    });
    // The staff and the people added do not see it any more.
    for (const cookie of [e.cookies.dax, e.cookies.olga]) {
      expect((await e.list(cookie)).body.tickets).toEqual([]);
      expect(await e.detail(ticket.id, cookie)).toEqual({ status: 403, body: FORBIDDEN });
    }
  });

  it('names the people as the rest of the portal does, from the cache of the gateway, also after Delete my data', async () => {
    const e = await setup();
    const report = await e.open({
      type: 'report',
      reportedUserId: null,
      reportedIdentityId: e.olga.id,
      what: 'Spam',
    });
    const byOlga = await e.open(support, e.olga.id);
    await e.tickets.service.claim(await e.actorOf(DAX), byOlga.id);
    // No request to Discord for the names: the server name from the cache, then the nickname of the main account.
    const getMember = vi.spyOn(e.gw, 'getMember');
    expect((await e.detail(byOlga.id, e.cookies.olga)).body).toMatchObject({
      author: 'Olga',
      claimedBy: 'Dax',
    });
    expect(getMember).not.toHaveBeenCalled();
    const erased = await e.portalSend('DELETE', '/api/portal/me', { confirm: 'DELETE' }, e.cookies.olga);
    expect(erased.status).toBe(204);
    await e.settle();
    // "Portal member", as the `me` route and the chat name a person without a name (never "Someone").
    expect((await e.detail(report.id, e.cookies.sasha)).body.form).toEqual({
      type: 'report',
      reported: 'Portal member',
      what: 'Spam',
    });
    expect((await e.detail(byOlga.id, e.cookies.dax)).body).toMatchObject({
      author: 'Portal member',
      claimedBy: 'Dax',
    });
  });

  it('shows the reason of the close as the bell does: names from the cache, never a snowflake or a uuid', async () => {
    const e = await setup();
    const ticket = await e.open();
    const gone = '200000000000000099';
    const reason = `**Solved** by <@${PERSONAS.dax.id}> and <@!${gone}> in <#${e.idOf('general')}> <:pepe:123456789012345678> ||secret|| ${randomUUID()}`;
    await e.tickets.close.close(await e.actorOf(DAX), ticket.id, reason, e.clock.now);
    await e.settle();
    const page = (await e.detail(ticket.id, e.cookies.sasha)).body.closeReason;
    expect(page).toBe('Solved by @Dax and @member in #channel :pepe: secret …');
    const bell = await e.get<PortalNotificationList>('/api/portal/notifications', e.cookies.sasha);
    expect(bell.body.notifications.map((n) => [n.type, n.params.reason])).toEqual([['ticket_closed', page]]);
  });

  it('offers no action on a ticket being closed, to its author or to its staff', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.tickets.repo.beginClose(ticket.id);
    for (const cookie of [e.cookies.sasha, e.cookies.dax]) {
      expect((await e.detail(ticket.id, cookie)).body).toMatchObject({
        status: 'closing',
        closeReason: null,
        channel: { id: ticket.channelId },
        can: { close: false, claim: false, addUser: false },
      });
    }
  });

  it('shows a report on a Moderator to the Admins only, any other report to the Moderators', async () => {
    const e = await setup();
    const moderator = await e.role('moderator', null);
    await e.gw.addRoles(PERSONAS.dax.id, [moderator]);
    await e.gw.addRoles(PERSONAS.vik.id, [moderator]);
    const onModerator = await e.open({ type: 'report', reportedUserId: PERSONAS.vik.id, what: 'Abuse' });
    expect((await e.list(e.cookies.root)).body.tickets.map((t) => t.role)).toEqual(['staff']);
    expect((await e.detail(onModerator.id, e.cookies.root)).body).toMatchObject({
      role: 'staff',
      form: { type: 'report', reported: 'Vik', what: 'Abuse' },
      can: { close: true, claim: true, addUser: true },
    });
    // The Moderators (the reported one too), the R4 and R5, another alliance, another member.
    for (const cookie of [e.cookies.dax, e.cookies.vik, e.cookies.pavel, e.cookies.mira, e.cookies.olga]) {
      expect((await e.list(cookie)).body.tickets).toEqual([]);
      expect(await e.detail(onModerator.id, cookie)).toEqual({ status: 403, body: FORBIDDEN });
    }
    const plain = await e.open({ type: 'report', reportedUserId: PERSONAS.mira.id, what: 'Spam' }, e.olga.id);
    for (const cookie of [e.cookies.dax, e.cookies.vik, e.cookies.root]) {
      expect((await e.detail(plain.id, cookie)).body).toMatchObject({ role: 'staff', can: { claim: true } });
    }
    // An R4 without the Moderator role does not handle reports.
    expect(await e.detail(plain.id, e.cookies.pavel)).toEqual({ status: 403, body: FORBIDDEN });
  });

  it('asks Discord for one webhook, however many pages of a ticket whose link failed load at once', async () => {
    const e = await setup();
    e.gw.failOn = 'createWebhook';
    const ticket = await e.open();
    const original = e.gw.createWebhook.bind(e.gw);
    const create = vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return original(...args);
    });
    const burst = () => Promise.all(Array.from({ length: 10 }, () => e.detail(ticket.id, e.cookies.sasha)));
    const early = await burst();
    expect(create).not.toHaveBeenCalled();
    expect(early.map((r) => [r.status, r.body.channel])).toEqual(Array(10).fill([200, null]));
    e.later(LINK_RETRY_MS);
    const late = await burst();
    expect(create).toHaveBeenCalledTimes(1);
    expect(late.map((r) => r.body.channel?.id)).toEqual(Array(10).fill(ticket.channelId));
    // Linked: the next pages do not ask for the link again.
    const linkTicket = vi.spyOn(e.bridge.links, 'linkTicket');
    await burst();
    expect(linkTicket).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('links again the channel of a ticket whose link failed, at most every LINK_RETRY_MS', async () => {
    const e = await setup();
    e.gw.failOn = 'createWebhook';
    const ticket = await e.open();
    expect(e.bridge.linked.has(ticket.channelId)).toBe(false);
    const create = vi.spyOn(e.gw, 'createWebhook');
    const first = (await e.detail(ticket.id, e.cookies.sasha)).body;
    expect(first).toMatchObject({ role: 'author', channel: null, unread: 0 });
    expect(create).not.toHaveBeenCalled();
    e.later(LINK_RETRY_MS);
    const second = (await e.detail(ticket.id, e.cookies.sasha)).body;
    expect(create).toHaveBeenCalledTimes(1);
    expect(second.channel).toMatchObject({ id: ticket.channelId, kind: 'ticket' });
    expect(e.bridge.linked.has(ticket.channelId)).toBe(true);
  });

  it('gives the page without its conversation when the link fails in the database, and links it on the next visit', async () => {
    const e = await setup();
    e.gw.failOn = 'createWebhook';
    const ticket = await e.open();
    e.later(LINK_RETRY_MS);
    const read = vi.spyOn(e.bridge.repo, 'ticketClosed').mockRejectedValueOnce(new Error('db down'));
    const first = await e.detail(ticket.id, e.cookies.sasha);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ role: 'author', channel: null });
    expect(read).toHaveBeenCalled();
    expect((await e.detail(ticket.id, e.cookies.sasha)).body.channel).toMatchObject({
      id: ticket.channelId,
      kind: 'ticket',
    });
  });
});

describe('without the tickets or the chat', () => {
  it.each([
    ['tickets', { tickets: null }],
    ['chat', { chat: null }],
  ] as const)('answers 404 without the %s module, before the validation of the path', async (_name, over) => {
    const e = await setup(over);
    for (const path of ['/api/portal/tickets', '/api/portal/tickets/1', '/api/portal/tickets/abc']) {
      const res = await e.get(path, e.cookies.sasha);
      expect(res).toEqual({
        status: 404,
        body: { error: { code: 'not_found', message: 'This part of the bot is turned off.' } },
      });
    }
    const me = await e.me(e.cookies.sasha);
    expect(me.modules.tickets).toBe(false);
    expect(me.tickets).toBe(0);
  });
});

describe('tickets: the own open tickets with unread messages', () => {
  it('counts the ticket of the author while a message is unread, and not after the channel is marked read', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.readAll(ticket.channelId, e.cookies.sasha);
    expect((await e.me(e.cookies.sasha)).tickets).toBe(0);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Fixed it');
    expect((await e.me(e.cookies.sasha)).tickets).toBe(1);
    expect((await e.list(e.cookies.sasha)).body.tickets[0]?.unread).toBe(1);
    await e.readAll(ticket.channelId, e.cookies.sasha);
    expect((await e.me(e.cookies.sasha)).tickets).toBe(0);
  });

  it('does not count a muted ticket, as the `me` route does not count a muted channel of the chat', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.readAll(ticket.channelId, e.cookies.sasha);
    const mute = (muted: boolean) =>
      e.portalSend('PUT', `/api/portal/channels/${ticket.channelId}/mute`, { muted }, e.cookies.sasha);
    expect((await mute(true)).status).toBe(204);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'News');
    expect((await e.me(e.cookies.sasha)).tickets).toBe(0);
    // Still unread in the list and on the page.
    expect((await e.list(e.cookies.sasha)).body.tickets[0]?.unread).toBe(1);
    expect((await e.detail(ticket.id, e.cookies.sasha)).body.channel).toMatchObject({
      muted: true,
      unread: 1,
    });
    expect((await mute(false)).status).toBe(204);
    expect((await e.me(e.cookies.sasha)).tickets).toBe(1);
  });

  it('counts for the staff only the tickets they took, and only while they still see them', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.discordSays(ticket.channelId, PERSONAS.vik.id, 'Looking');
    // Seen as staff but not taken: not one of the own tickets of Dax.
    expect((await e.list(e.cookies.dax)).body.tickets[0]?.unread).toBeGreaterThan(0);
    expect((await e.me(e.cookies.dax)).tickets).toBe(0);
    await e.tickets.service.claim(await e.actorOf(DAX), ticket.id);
    await e.discordSays(ticket.channelId, PERSONAS.vik.id, 'Dax has it');
    expect((await e.me(e.cookies.dax)).tickets).toBe(1);
    // The R4 role taken away on Discord: the channel is hidden from Dax, so it does not count any more.
    await e.gw.removeRoles(PERSONAS.dax.id, [await e.role('r4', e.elm.id)]);
    expect((await e.me(e.cookies.dax)).tickets).toBe(0);
    expect((await e.list(e.cookies.dax)).body.tickets).toEqual([]);
  });

  it('counts the tickets a person without Discord was added to, and none for a person who is not approved', async () => {
    const e = await setup();
    const ticket = await e.open();
    await e.tickets.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    await e.settle();
    await e.readAll(ticket.channelId, e.cookies.olga);
    expect((await e.me(e.cookies.olga)).tickets).toBe(0);
    await e.discordSays(ticket.channelId, PERSONAS.dax.id, 'Hi Olga');
    expect((await e.me(e.cookies.olga)).tickets).toBe(1);
    // Left the alliance: no longer an approved member, so the tickets route is closed to her and the `me` route counts nothing.
    await e.members.markLeft([e.olga.id]);
    expect((await e.me(e.cookies.olga)).tickets).toBe(0);
    expect((await e.list(e.cookies.olga)).status).toBe(403);
  });
});
