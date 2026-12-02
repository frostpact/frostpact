import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bridgeMessages,
  identities,
  portalChannels,
  ticketParticipants,
  tickets as ticketsTable,
} from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { LINK_RETRY_MS } from '../../../src/modules/bridge/links.ts';
import { PeoplePicks } from '../../../src/modules/portal/people.ts';
import type {
  PortalNotificationList,
  PortalPeople,
  PortalTicket,
  PortalTicketList,
} from '../../../src/modules/portal/api/types.ts';
import type { OpenInput } from '../../../src/modules/tickets/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { PORTAL_ORIGIN } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DAX = testIdentity(PERSONAS.dax.id);
const VIK = testIdentity(PERSONAS.vik.id);
const MIRA = testIdentity(PERSONAS.mira.id);
/** A ticket the person does not reach, or that does not exist: the 403 of the page (IDOR). */
const FORBIDDEN = { error: { code: 'forbidden', message: "You can't do this here." } };
/** A ticket the person reaches, an action that is not theirs: the refusal of the services, with the text of the portal. */
const NO_PERMISSION = { error: { code: 'forbidden', message: "You can't do this here." } };
const GONE = {
  error: {
    code: 'rejected',
    message: 'This person can no longer be picked. Search again.',
    key: 'people.gone',
  },
};
const HOUR = 3_600_000;
/** A member of the server with no identity yet (not one of the people truncateAll seeds). */
const ZORRO = '310000000000000077';

const support = { type: 'support', topic: 'Nickname', description: 'Wrong name' } as const;
const supportInput: OpenInput = support;

interface Answer {
  id?: string;
  error?: { code: string; message: string; key?: string; params?: Record<string, string | number> };
}

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

/**
 * chatEnv with the people of the tickets: Sasha, Olga and Pavel (R4) approved in ELM without Discord; Dax (R4)
 * and Vik (R5) of ELM and Mira (R4 of OAK) approved with Discord; Mirek, a request of ELM still pending.
 */
async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100, ...over });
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
  const mirek = await portalPerson(db, 'mirek');
  await e.members.submitRequest(
    mirek.id,
    e.elm.id,
    lookedUp('411111146', { nickname: 'Mirek' }),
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
    mira: await e.portalCookie(MIRA),
  };
  const post = async (path: string, body: unknown, cookie: string) => {
    const res = await e.portalSend('POST', path, body, cookie);
    const text = await res.text();
    return { status: res.status, body: text === '' ? null : (JSON.parse(text) as Answer) };
  };
  const get = async <T>(path: string, cookie: string) => {
    const res = await e.portalGet(path, cookie);
    return { status: res.status, body: (await res.json()) as T };
  };
  const list = (cookie: string) => get<PortalTicketList>('/api/portal/tickets', cookie);
  const detail = (id: number | string, cookie: string) =>
    get<PortalTicket>(`/api/portal/tickets/${id}`, cookie);
  /** The token of a person, from the search of the portal. */
  const tokenOf = async (cookie: string, name: string) => {
    const { body } = await get<PortalPeople>(`/api/portal/people?q=${encodeURIComponent(name)}`, cookie);
    const found = body.people.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (!found) throw new Error(`no ${name} in the search`);
    return found.token;
  };
  /** A ticket opened with the service, its channel linked by the notice of the opening. */
  const open = async (input: OpenInput = supportInput, author: IdentityId = sasha.id) => {
    const ticket = await tickets.service.open(await actorOf(author), input, e.clock.now);
    await e.settle();
    return ticket;
  };
  const later = (ms = 1000) => {
    e.clock.now = new Date(e.clock.now.getTime() + ms);
  };
  /** A field of the card of a ticket as Discord shows it now. */
  const cardField = (cardMessageId: string, name: string) =>
    e.gw.messages
      .get(cardMessageId)
      ?.payload.embeds?.[0]?.toJSON()
      .fields?.find((f) => f.name === name)?.value;
  /** Everything the bot put on Discord: texts, embeds, the files of the transcripts, DMs, #bot-log. */
  const onDiscord = () =>
    JSON.stringify([
      ...[...e.gw.messages.values()].map((m) => ({
        content: m.payload.content,
        username: m.username,
        embeds: m.payload.embeds?.map((x) => x.toJSON()),
        files: m.payload.files?.map((f) => [f.name, (f.attachment as Buffer | undefined)?.toString('utf8')]),
      })),
      ...e.gw.dms.map((d) => d.payload.content),
      ...e.posted,
    ]);
  const r = {
    ...e,
    sasha,
    olga,
    pavel,
    mirek,
    tickets,
    actorOf,
    cookies,
    post,
    get,
    list,
    detail,
    tokenOf,
    open,
    later,
    cardField,
    onDiscord,
  };
  current = r;
  return r;
}

const channelRows = (channelId: string) =>
  db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId));

describe('POST: a ticket opened from the portal', () => {
  it('answers 201 once the channel, its row in the portal with a webhook and the row of the author exist', async () => {
    const e = await setup();
    // A slow webhook: the answer has to wait for the link, not leave it to the notice in the background.
    const original = e.gw.createWebhook.bind(e.gw);
    vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return original(...args);
    });
    const res = await e.post('/api/portal/tickets', support, e.cookies.sasha);
    expect(res).toEqual({ status: 201, body: { id: '1' } });
    // Read before any settle(): what the answer waited for.
    const ticket = await e.tickets.repo.get(1);
    if (!ticket) throw new Error('no ticket');
    expect(e.gw.channels.get(ticket.channelId)?.name).toBe('ticket-0001-support');
    const [row] = await channelRows(ticket.channelId);
    expect(row).toMatchObject({ kind: 'ticket', parentId: null });
    expect(e.gw.webhooks.get(row?.webhookId ?? '')?.channelId).toBe(ticket.channelId);
    expect(e.bridge.linked.has(ticket.channelId)).toBe(true);
    expect(await db.select().from(ticketParticipants)).toEqual([
      expect.objectContaining({ ticketId: 1, identityId: e.sasha.id, addedBy: null }),
    ]);
    expect(ticket.form).toEqual({ type: 'support', topic: 'Nickname', description: 'Wrong name' });
    expect((await e.detail(1, e.cookies.sasha)).body.channel).toMatchObject({
      id: ticket.channelId,
      kind: 'ticket',
    });
  });

  it('answers 201 when the link fails: the ticket is there, and its page links it after LINK_RETRY_MS', async () => {
    const e = await setup();
    e.gw.failOn = 'createWebhook';
    expect(await e.post('/api/portal/tickets', support, e.cookies.sasha)).toEqual({
      status: 201,
      body: { id: '1' },
    });
    const ticket = await e.tickets.repo.get(1);
    if (!ticket) throw new Error('no ticket');
    expect(ticket.status).toBe('open');
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
    expect(await channelRows(ticket.channelId)).toEqual([]);
    expect((await e.detail(1, e.cookies.sasha)).body).toMatchObject({
      id: '1',
      role: 'author',
      channel: null,
    });
    e.later(LINK_RETRY_MS);
    expect((await e.detail(1, e.cookies.sasha)).body.channel).toMatchObject({ id: ticket.channelId });
  });

  it.each(['channel', 'ticketClosed'] as const)(
    'answers 201 with the id when the first read of the link fails (%s): the ticket exists',
    async (read) => {
      const e = await setup();
      // The database fails in the link only: the ticket is made before it.
      vi.spyOn(e.bridge.repo, read).mockRejectedValue(new Error('db down'));
      expect(await e.post('/api/portal/tickets', support, e.cookies.sasha)).toEqual({
        status: 201,
        body: { id: '1' },
      });
      expect(await e.tickets.repo.get(1)).not.toBeNull();
    },
  );

  it('answers people.gone to the token of a bot, even if the member in the cache is a bot now', async () => {
    const e = await setup();
    const mira = await e.tokenOf(e.cookies.sasha, 'mira');
    const member = e.gw.members.get(PERSONAS.mira.id);
    if (!member) throw new Error('no mira');
    member.bot = true;
    expect(
      await e.post('/api/portal/tickets', { type: 'report', person: mira, what: 'Spam' }, e.cookies.sasha),
    ).toEqual({
      status: 422,
      body: GONE,
    });
    expect(await db.select().from(ticketsTable)).toEqual([]);
  });

  it('opens a report on the person of a token of the search, by name on the card', async () => {
    const e = await setup();
    const olga = await e.tokenOf(e.cookies.sasha, 'olga');
    expect(
      await e.post('/api/portal/tickets', { type: 'report', person: olga, what: 'Spam' }, e.cookies.sasha),
    ).toEqual({ status: 201, body: { id: '1' } });
    const ticket = await e.tickets.repo.get(1);
    if (!ticket) throw new Error('no ticket');
    expect(ticket.form).toMatchObject({ type: 'report', reportedUserId: '', reportedIdentityId: e.olga.id });
    expect(e.cardField(ticket.cardMessageId, 'Reported user')).toBe('Olga (portal)');
    expect(e.onDiscord()).not.toMatch(UUID);
    // A member of the server: the mention, as a report opened on Discord.
    const mira = await e.tokenOf(e.cookies.olga, 'mira');
    expect(
      (await e.post('/api/portal/tickets', { type: 'report', person: mira, what: 'Abuse' }, e.cookies.olga))
        .status,
    ).toBe(201);
    const byOlga = await e.tickets.repo.get(2);
    expect(e.cardField(byOlga?.cardMessageId ?? '', 'Reported user')).toBe(`<@${PERSONAS.mira.id}>`);
  });

  it('answers people.gone to a token that does not open, of a pending person, or of someone who left the server', async () => {
    const e = await setup();
    const olga = await e.tokenOf(e.cookies.sasha, 'olga');
    const mira = await e.tokenOf(e.cookies.sasha, 'mira');
    // One character of the IV changed: the token does not open.
    const altered = `${olga.slice(0, 10)}${olga[10] === 'A' ? 'B' : 'A'}${olga.slice(11)}`;
    const mirek = e.services.picks.seal({ kind: 'portal', id: e.mirek.id });
    e.gw.members.delete(PERSONAS.mira.id);
    for (const person of [altered, mirek, mira, 'not-a-token']) {
      const res = await e.post(
        '/api/portal/tickets',
        { type: 'report', person, what: 'Spam' },
        e.cookies.sasha,
      );
      expect(res).toEqual({ status: 422, body: GONE });
    }
    expect(await db.select().from(ticketsTable)).toEqual([]);
  });

  it('answers people.gone to a token sealed with another key and to one of a person who deleted their data', async () => {
    const e = await setup();
    const foreign = new PeoplePicks(Buffer.alloc(32, 9)).seal({ kind: 'portal', id: e.olga.id });
    const olga = await e.tokenOf(e.cookies.sasha, 'olga');
    await new AccountService(e.membersDeps).unregister(e.olga.id);
    for (const person of [foreign, olga]) {
      expect(
        await e.post('/api/portal/tickets', { type: 'report', person, what: 'Spam' }, e.cookies.sasha),
      ).toEqual({ status: 422, body: GONE });
    }
    expect(await db.select().from(ticketsTable)).toEqual([]);
  });

  it('masks a portal token typed in a field: no uuid reaches Discord, on the card or in the transcript', async () => {
    const e = await setup();
    const typed = `<portal:${e.olga.id}>`;
    const res = await e.post(
      '/api/portal/tickets',
      { type: 'support', topic: `Name ${typed}`, description: `Ask ${typed.toUpperCase()} now` },
      e.cookies.sasha,
    );
    expect(res.status).toBe(201);
    // One ticket every 10 minutes from the portal.
    e.later(10 * 60_000);
    const olga = await e.tokenOf(e.cookies.sasha, 'olga');
    const report = await e.post(
      '/api/portal/tickets',
      { type: 'report', person: olga, what: `By ${typed}` },
      e.cookies.sasha,
    );
    expect(report.status).toBe(201);
    const ticket = await e.tickets.repo.get(1);
    if (!ticket) throw new Error('no ticket');
    expect(ticket.form).toEqual({
      type: 'support',
      topic: 'Name <portal:…>',
      description: 'Ask <portal:…> now',
    });
    expect(e.cardField(ticket.cardMessageId, 'Topic')).toBe('Name <portal:…>');
    // The reason of the close goes to the transcript: masked too.
    expect(
      (await e.post('/api/portal/tickets/1/close', { reason: `Done ${typed}` }, e.cookies.sasha)).status,
    ).toBe(204);
    expect((await e.tickets.repo.get(1))?.closeReason).toBe('Done <portal:…>');
    const shown = e.onDiscord();
    expect(shown).toContain('Done <portal:…>');
    expect(shown).not.toMatch(UUID);
    expect(JSON.stringify((await e.detail(2, e.cookies.sasha)).body)).not.toMatch(UUID);
  });
});

describe('POST: one ticket every 10 minutes from the portal', () => {
  it('refuses a second opening within 10 minutes, of any type, and lets it through after', async () => {
    const e = await setup();
    const first = e.clock.now;
    expect((await e.post('/api/portal/tickets', support, e.cookies.sasha)).status).toBe(201);
    expect((await e.post('/api/portal/tickets/1/close', { reason: 'Solved' }, e.cookies.sasha)).status).toBe(
      204,
    );
    e.later(9 * 60_000);
    const olga = await e.tokenOf(e.cookies.sasha, 'olga');
    for (const body of [support, { type: 'report', person: olga, what: 'Spam' }]) {
      const res = await e.post('/api/portal/tickets', body, e.cookies.sasha);
      expect(res.status).toBe(422);
      expect(res.body?.error).toMatchObject({
        code: 'rejected',
        key: 'tickets.tooSoon',
        params: { time: new Date(first.getTime() + 10 * 60_000).toISOString() },
      });
    }
    expect(await db.select().from(ticketsTable)).toHaveLength(1);
    e.later(60_000);
    expect((await e.post('/api/portal/tickets', support, e.cookies.sasha)).status).toBe(201);
  });

  it('leaves Discord as it is: the service opens again at once', async () => {
    const e = await setup();
    expect((await e.post('/api/portal/tickets', support, e.cookies.sasha)).status).toBe(201);
    const report = await e.tickets.service.open(
      await e.actorOf(e.sasha.id),
      { type: 'report', reportedUserId: null, reportedIdentityId: e.olga.id, what: 'Spam' },
      e.clock.now,
    );
    expect(report.id).toBe(2);
  });
});

describe('POST claim', () => {
  it('lets the staff take the ticket, the card says who; not the author, not twice', async () => {
    const e = await setup();
    const ticket = await e.open();
    expect(await e.post(`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.dax)).toEqual({
      status: 204,
      body: null,
    });
    expect(e.cardField(ticket.cardMessageId, 'Claimed by')).toBe(`<@${PERSONAS.dax.id}>`);
    expect((await e.tickets.repo.get(ticket.id))?.claimedBy).toBe(DAX);
    expect(await e.post(`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.sasha)).toEqual({
      status: 403,
      body: NO_PERMISSION,
    });
    const again = await e.post(`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.dax);
    expect(again.status).toBe(422);
    expect(again.body?.error).toMatchObject({ code: 'rejected', key: 'tickets.alreadyClaimed' });
    // Without Discord: Pavel (R4) takes it over, the card names him.
    expect((await e.post(`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.pavel)).status).toBe(204);
    expect(e.cardField(ticket.cardMessageId, 'Claimed by')).toBe('Pavel (portal)');
  });

  it('answers the same 403 to an action on a ticket that does not exist and on one the person does not reach', async () => {
    const e = await setup();
    const ticket = await e.open();
    const olga = await e.tokenOf(e.cookies.mira, 'olga');
    const actions = (id: number) =>
      [
        [`/api/portal/tickets/${id}/claim`, {}],
        [`/api/portal/tickets/${id}/close`, { reason: 'Done' }],
        [`/api/portal/tickets/${id}/add-user`, { person: olga }],
      ] as const;
    for (const [path, body] of [...actions(999), ...actions(ticket.id)]) {
      // Mira, R4 of OAK, does not see a support ticket of ELM.
      expect(await e.post(path, body, e.cookies.mira)).toEqual({ status: 403, body: FORBIDDEN });
    }
    // A closed ticket: only its author reaches it, and learns it is closed.
    await e.tickets.close.close(await e.actorOf(DAX), ticket.id, 'Solved', e.clock.now);
    await e.settle();
    expect(await e.post(`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.dax)).toEqual({
      status: 403,
      body: FORBIDDEN,
    });
    const closed = await e.post(
      `/api/portal/tickets/${ticket.id}/close`,
      { reason: 'Again' },
      e.cookies.sasha,
    );
    expect(closed.body?.error).toMatchObject({ code: 'rejected', key: 'tickets.closed' });
  });
});

describe('POST add-user', () => {
  it('adds a member without Discord: the ticket in her list, its page, the bell', async () => {
    const e = await setup();
    const ticket = await e.open();
    const olga = await e.tokenOf(e.cookies.dax, 'olga');
    expect(
      await e.post(`/api/portal/tickets/${ticket.id}/add-user`, { person: olga }, e.cookies.dax),
    ).toEqual({
      status: 204,
      body: null,
    });
    expect((await e.list(e.cookies.olga)).body.tickets.map((t) => [t.id, t.role])).toEqual([
      [String(ticket.id), 'added'],
    ]);
    const page = await e.detail(ticket.id, e.cookies.olga);
    expect(page.status).toBe(200);
    expect(page.body.channel?.can.write).toBe(true);
    const bell = await e.get<PortalNotificationList>('/api/portal/notifications', e.cookies.olga);
    expect(bell.body.notifications.map((n) => [n.type, n.params.id])).toEqual([
      ['ticket_added', String(ticket.id)],
    ]);
    const again = await e.post(`/api/portal/tickets/${ticket.id}/add-user`, { person: olga }, e.cookies.dax);
    expect(again.body?.error).toMatchObject({ code: 'rejected', key: 'tickets.alreadyIn' });
  });

  it('adds a member of the server with the permission on the channel, making the identity only then', async () => {
    const e = await setup();
    const ticket = await e.open();
    e.gw.addMember(ZORRO, { displayName: 'Zorro', username: 'zorro' });
    const zorro = await e.tokenOf(e.cookies.dax, 'zorro');
    const forDiscord = vi.spyOn(e.identities, 'forDiscord');
    expect(await db.select().from(identities).where(eq(identities.discordUserId, ZORRO))).toEqual([]);
    expect(
      (await e.post(`/api/portal/tickets/${ticket.id}/add-user`, { person: zorro }, e.cookies.dax)).status,
    ).toBe(204);
    expect(forDiscord).toHaveBeenCalledWith(ZORRO);
    const overwrites = (await e.gw.permissionView()).channels.get(ticket.channelId)?.overwrites ?? [];
    expect(overwrites.some((o) => o.id === ZORRO)).toBe(true);
    const [made] = await db.select().from(identities).where(eq(identities.discordUserId, ZORRO));
    expect(
      await db.select().from(ticketParticipants).where(eq(ticketParticipants.ticketId, ticket.id)),
    ).toContainEqual(expect.objectContaining({ identityId: made?.id, addedBy: DAX }));
  });

  it('checks the permission before the token: who may not add makes no identity and learns nothing', async () => {
    const e = await setup();
    const ticket = await e.open();
    e.gw.addMember(ZORRO, { displayName: 'Zorro', username: 'zorro' });
    const zorro = await e.tokenOf(e.cookies.sasha, 'zorro');
    const forDiscord = vi.spyOn(e.identities, 'forDiscord');
    const open = vi.spyOn(e.services.picks, 'open');
    // Sasha, the author: not the staff. A valid token and a broken one, the same 403.
    for (const person of [zorro, 'not-a-token']) {
      expect(await e.post(`/api/portal/tickets/${ticket.id}/add-user`, { person }, e.cookies.sasha)).toEqual({
        status: 403,
        body: NO_PERMISSION,
      });
    }
    expect(open).not.toHaveBeenCalled();
    expect(forDiscord).not.toHaveBeenCalled();
    expect(await db.select().from(identities).where(eq(identities.discordUserId, ZORRO))).toEqual([]);
  });

  it('answers people.gone to a pending person, to one who left the server, to a token that does not open', async () => {
    const e = await setup();
    const ticket = await e.open();
    const mira = await e.tokenOf(e.cookies.dax, 'mira');
    e.gw.members.delete(PERSONAS.mira.id);
    const mirek = e.services.picks.seal({ kind: 'portal', id: e.mirek.id });
    for (const person of [mirek, mira, 'not-a-token']) {
      const res = await e.post(`/api/portal/tickets/${ticket.id}/add-user`, { person }, e.cookies.dax);
      expect(res).toEqual({ status: 422, body: GONE });
    }
    expect(
      await db.select().from(ticketParticipants).where(eq(ticketParticipants.ticketId, ticket.id)),
    ).toEqual([expect.objectContaining({ identityId: e.sasha.id })]);
  });
});

describe('POST close', () => {
  it('answers tickets.closing to Close and Claim on a ticket being closed', async () => {
    const e = await setup();
    const ticket = await e.open();
    await db.update(ticketsTable).set({ status: 'closing' }).where(eq(ticketsTable.id, ticket.id));
    const actions = [
      [`/api/portal/tickets/${ticket.id}/close`, { reason: 'Again' }, e.cookies.sasha],
      [`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.dax],
    ] as const;
    for (const [path, body, cookie] of actions) {
      const res = await e.post(path, body, cookie);
      expect(res.status, path).toBe(422);
      expect(res.body?.error).toMatchObject({ code: 'rejected', key: 'tickets.closing' });
    }
  });

  it('closes with a reason: the channel, its row in the portal and its messages go; an empty reason is refused', async () => {
    const e = await setup();
    const ticket = await e.open();
    e.later();
    const id = e.gw.addChatMessage(ticket.channelId, PERSONAS.dax.id, 'Looking');
    await e.bridge.inbox.created(e.gw.chatOf(id));
    expect(
      await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, ticket.channelId)),
    ).not.toEqual([]);
    expect(
      await e.post(`/api/portal/tickets/${ticket.id}/close`, { reason: 'Solved' }, e.cookies.sasha),
    ).toEqual({
      status: 204,
      body: null,
    });
    expect(e.gw.channels.has(ticket.channelId)).toBe(false);
    expect(await channelRows(ticket.channelId)).toEqual([]);
    expect(
      await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, ticket.channelId)),
    ).toEqual([]);
    expect(await e.tickets.repo.get(ticket.id)).toMatchObject({
      status: 'closed',
      closeReason: 'Solved',
      closedBy: e.sasha.id,
    });
    // Another ticket: the first one is closed, so the author may open a support ticket again.
    const other = await e.open();
    const empty = await e.post(`/api/portal/tickets/${other.id}/close`, { reason: '  ' }, e.cookies.sasha);
    expect(empty.status).toBe(422);
    expect(empty.body?.error).toMatchObject({ code: 'rejected', key: 'tickets.reason' });
    expect(
      (await e.post(`/api/portal/tickets/${other.id}/close`, { reason: '' }, e.cookies.sasha)).body?.error
        ?.key,
    ).toBe('tickets.reason');
    expect((await e.tickets.repo.get(other.id))?.status).toBe('open');
    // A person added to the ticket reaches it but does not close it.
    await e.tickets.service.addUser(await e.actorOf(DAX), other.id, e.olga, e.clock.now);
    await e.settle();
    expect(await e.post(`/api/portal/tickets/${other.id}/close`, { reason: 'x' }, e.cookies.olga)).toEqual({
      status: 403,
      body: NO_PERMISSION,
    });
  });
});

describe('POST and the silence', () => {
  it('stops a silenced person from opening, not from closing', async () => {
    const e = await setup();
    const silence = await e.portalSend(
      'PUT',
      `/api/portal/people/${e.sasha.id}/silence`,
      { minutes: 60, reason: 'spam' },
      e.cookies.dax,
    );
    expect(silence.status).toBe(200);
    const until = new Date(e.clock.now.getTime() + HOUR).toISOString();
    const olga = await e.tokenOf(e.cookies.sasha, 'olga');
    for (const body of [support, { type: 'report', person: olga, what: 'Spam' }]) {
      const res = await e.post('/api/portal/tickets', body, e.cookies.sasha);
      expect(res.status).toBe(403);
      expect(res.body?.error).toMatchObject({ code: 'silenced', params: { time: until } });
      expect(res.body?.error?.message).toMatch(/^You can't write until /);
    }
    expect(await db.select().from(ticketsTable)).toEqual([]);
    // A ticket opened before: its author still closes it.
    const ticket = await e.open();
    expect(
      (await e.post(`/api/portal/tickets/${ticket.id}/close`, { reason: 'Solved' }, e.cookies.sasha)).status,
    ).toBe(204);
  });

  it('stops a timeout of Discord from opening, not from claiming, adding or closing', async () => {
    const e = await setup();
    const ticket = await e.open();
    const member = e.gw.members.get(PERSONAS.dax.id);
    if (!member) throw new Error('no dax');
    const until = new Date(e.clock.now.getTime() + HOUR);
    member.timeoutUntil = until;
    const res = await e.post('/api/portal/tickets', support, e.cookies.dax);
    expect(res).toMatchObject({
      status: 403,
      body: { error: { code: 'silenced', params: { time: until.toISOString() } } },
    });
    const olga = await e.tokenOf(e.cookies.dax, 'olga');
    expect((await e.post(`/api/portal/tickets/${ticket.id}/claim`, {}, e.cookies.dax)).status).toBe(204);
    expect(
      (await e.post(`/api/portal/tickets/${ticket.id}/add-user`, { person: olga }, e.cookies.dax)).status,
    ).toBe(204);
    expect(
      (await e.post(`/api/portal/tickets/${ticket.id}/close`, { reason: 'Done' }, e.cookies.dax)).status,
    ).toBe(204);
  });
});

describe('POST: the rules of every change', () => {
  const routes = [
    ['/api/portal/tickets', support],
    ['/api/portal/tickets/1/close', { reason: 'Done' }],
    ['/api/portal/tickets/1/claim', {}],
    ['/api/portal/tickets/1/add-user', { person: 'token' }],
  ] as const;

  it('refuses a type the portal does not open and a body that is not the form', async () => {
    const e = await setup();
    for (const body of [
      { type: 'application', allianceId: e.elm.id, fid: '411111150', furnace: '30', why: 'Hi' },
      { type: 'diplomacy', allianceState: 'X', topic: 'Y', message: 'Z' },
      { ...support, extra: 1 },
      { type: 'report', person: '', what: 'Spam' },
    ]) {
      const res = await e.post('/api/portal/tickets', body, e.cookies.sasha);
      expect(res.status).toBe(400);
      expect(res.body?.error?.code).toBe('invalid');
    }
    expect((await e.post('/api/portal/tickets/1/close', {}, e.cookies.sasha)).body?.error?.code).toBe(
      'invalid',
    );
    expect((await e.post('/api/portal/tickets/abc/claim', {}, e.cookies.sasha)).body?.error?.code).toBe(
      'invalid',
    );
    expect(
      (await e.post('/api/portal/tickets/1/add-user', { person: '' }, e.cookies.sasha)).body?.error?.code,
    ).toBe('invalid');
  });

  it('refuses the four changes without the header of the portal (CSRF)', async () => {
    const e = await setup();
    for (const [path, body] of routes) {
      const res = await e.portal.request(path, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Origin: PORTAL_ORIGIN, cookie: e.cookies.sasha },
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as Answer).error?.code).toBe('csrf');
    }
    expect(await db.select().from(ticketsTable)).toEqual([]);
  });

  it('counts the four changes in the 60 of a minute', async () => {
    const e = await setup();
    const cookie = await e.portalCookie(e.sasha.id);
    // 15 of each, refused by the validation (the limit counts before it); then the 61st is over, on any of them.
    const refused = [
      ['/api/portal/tickets', { bad: true }],
      ['/api/portal/tickets/1/close', { bad: true }],
      ['/api/portal/tickets/abc/claim', {}],
      ['/api/portal/tickets/1/add-user', { bad: true }],
    ] as const;
    for (const [path, body] of refused) {
      for (let i = 0; i < 15; i++) expect((await e.post(path, body, cookie)).status).toBe(400);
    }
    for (const [path, body] of routes) {
      const res = await e.portalSend('POST', path, body, cookie);
      expect(res.status).toBe(429);
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    }
  });

  it('answers 404 to the four changes without the tickets module, before the validation', async () => {
    const e = await setup({ tickets: null });
    for (const [path, body] of [...routes, ['/api/portal/tickets/abc/claim', {}] as const]) {
      expect(await e.post(path, body, e.cookies.sasha)).toEqual({
        status: 404,
        body: { error: { code: 'not_found', message: 'This part of the bot is turned off.' } },
      });
    }
  });
});
