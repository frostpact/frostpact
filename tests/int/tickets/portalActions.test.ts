import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, members, playerAccounts, ticketParticipants } from '../../../src/core/db/schema.ts';
import { ERROR_KEYS } from '../../../src/core/errorKeys.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import type { MessagePayloadLike } from '../../../src/core/gateway/types.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { AUTHOR_ALLOW } from '../../../src/modules/tickets/access.ts';
import { personOf, seedPeople } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { HOUR, NOW, plus, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(async () => {
  await truncateAll(db);
  await seedPeople(db, ['dax', 'dax2', 'frost', 'nowhere', 'sasha-d']);
});

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CLOSED = plus(NOW, 2 * HOUR);
const fileText = (payload: MessagePayloadLike | undefined) =>
  (payload?.files?.[0]?.attachment as Buffer | undefined)?.toString('utf8') ?? '';
const keyOf = async (p: Promise<unknown>) => {
  const err = await p.catch((x: unknown) => x);
  expect(err).toBeInstanceOf(UserFacingError);
  return (err as UserFacingError).detail?.key;
};

async function setup() {
  const e = await ticketsEnv(db);
  const sasha = await e.portalMember('sasha', e.elm.id, 'Sasha');
  const olga = await e.portalMember('olga', e.elm.id, 'Olga');
  const mirek = await e.portalMember('mirek', e.elm.id, 'Mirek');
  await db.update(members).set({ status: 'pending' }).where(eq(members.identityId, mirek.id));
  const dax = await e.member('dax', e.elm.id, 'R4', '411111171', 'Dax');
  const actor = e.portalActor(sasha, e.elm.id);
  const ticket = await e.tickets.open(actor, supportInput, NOW);
  const logs = await e.channel('ticket-logs', null);
  const botLog = await e.channel('bot-log', null);
  e.told.length = 0;
  return { e, sasha, olga, mirek, dax, actor, ticket, logs, botLog };
}

const rowsOf = (ticketId: number) =>
  db.select().from(ticketParticipants).where(eq(ticketParticipants.ticketId, ticketId));

/** The people added by someone: the row of an author without Discord has no added_by. */
const addedOf = async (ticketId: number) => (await rowsOf(ticketId)).filter((r) => r.addedBy !== null);

describe('Add user from the portal', () => {
  it('adds a member without Discord with a row, a notice and no new overwrite', async () => {
    const { e, olga, dax, ticket } = await setup();
    const before = e.viewers(ticket.channelId);
    const target = { id: olga.id, discordUserId: null };
    await e.tickets.addUser(dax, ticket.id, target, NOW);
    expect(await addedOf(ticket.id)).toEqual([
      expect.objectContaining({ ticketId: ticket.id, identityId: olga.id, addedBy: personOf('dax').id }),
    ]);
    expect(e.gw.messagesIn(ticket.channelId).at(-1)).toMatchObject({
      content: '➕ Olga (portal) was added to this ticket by <@dax>.',
      allowedMentions: { parse: [] },
    });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.add_user'));
    expect(audit?.details).toEqual({ user: `<portal:${olga.id}>` });
    expect(e.told).toEqual([
      {
        kind: 'ticket.added',
        ticketId: ticket.id,
        channelId: ticket.channelId,
        identityId: olga.id,
        hasDiscord: false,
        by: 'Dax',
      },
    ]);
    expect(e.viewers(ticket.channelId)).toEqual(before);
  });

  it('refuses a person already in, the author, a pending member and an id outside the server', async () => {
    const { e, olga, mirek, sasha, dax, ticket } = await setup();
    await e.tickets.addUser(dax, ticket.id, { id: olga.id, discordUserId: null }, NOW);
    expect(await keyOf(e.tickets.addUser(dax, ticket.id, { id: olga.id, discordUserId: null }, NOW))).toBe(
      ERROR_KEYS.ticketAlreadyIn,
    );
    expect(await keyOf(e.tickets.addUser(dax, ticket.id, { id: sasha.id, discordUserId: null }, NOW))).toBe(
      ERROR_KEYS.ticketAlreadyIn,
    );
    expect(await keyOf(e.tickets.addUser(dax, ticket.id, { id: mirek.id, discordUserId: null }, NOW))).toBe(
      ERROR_KEYS.ticketNotMember,
    );
    expect(await keyOf(e.tickets.addUser(dax, ticket.id, personOf('nowhere'), NOW))).toBe(
      ERROR_KEYS.ticketNotMember,
    );
    expect(await addedOf(ticket.id)).toHaveLength(1);
  });

  it('adds a user of the server with the overwrite and a row, as before', async () => {
    const { e, dax, ticket } = await setup();
    e.gw.addMember('frost', { displayName: 'Frost' });
    const allow = vi.spyOn(e.gw, 'allowMember');
    await e.tickets.addUser(dax, ticket.id, personOf('frost'), NOW);
    expect(allow).toHaveBeenCalledWith(ticket.channelId, 'frost', AUTHOR_ALLOW);
    expect(e.viewers(ticket.channelId)).toContain('frost');
    expect((await addedOf(ticket.id)).map((r) => r.identityId)).toEqual([personOf('frost').id]);
    expect(e.told.at(-1)).toMatchObject({ kind: 'ticket.added', hasDiscord: true, by: 'Dax' });
  });

  it('refuses an R1', async () => {
    const { e, olga, ticket } = await setup();
    const r1 = actorOf(1, e.elm.id, 'm1');
    await expect(e.tickets.addUser(r1, ticket.id, { id: olga.id, discordUserId: null }, NOW)).rejects.toThrow(
      coreStrings.noPermission,
    );
    expect(await addedOf(ticket.id)).toHaveLength(0);
  });
});

describe('Add user, fix round 1', () => {
  it('records the row, the audit and the notice even if the channel message fails', async () => {
    const { e, olga, dax, ticket } = await setup();
    e.gw.failOn = 'sendMessage';
    await e.tickets.addUser(dax, ticket.id, { id: olga.id, discordUserId: null }, NOW);
    e.gw.failOn = null;
    expect(await addedOf(ticket.id)).toHaveLength(1);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.add_user'));
    expect(audits).toHaveLength(1);
    expect(e.told).toEqual([expect.objectContaining({ kind: 'ticket.added', identityId: olga.id })]);
    // A second try finds the person in, as they are.
    expect(await keyOf(e.tickets.addUser(dax, ticket.id, { id: olga.id, discordUserId: null }, NOW))).toBe(
      ERROR_KEYS.ticketAlreadyIn,
    );
  });

  it('adds a person with Discord once: the second time says already in, with no second message', async () => {
    const { e, dax, ticket } = await setup();
    e.gw.addMember('frost', { displayName: 'Frost' });
    await e.tickets.addUser(dax, ticket.id, personOf('frost'), NOW);
    const messages = e.gw.messagesIn(ticket.channelId).length;
    const told = e.told.length;
    expect(await keyOf(e.tickets.addUser(dax, ticket.id, personOf('frost'), NOW))).toBe(
      ERROR_KEYS.ticketAlreadyIn,
    );
    expect(e.gw.messagesIn(ticket.channelId)).toHaveLength(messages);
    expect(e.told).toHaveLength(told);
  });
});

describe('Close from the portal', () => {
  it('writes a transcript without uuids, tells the portal and clears the participants', async () => {
    const { e, actor, sasha, olga, dax, ticket, logs } = await setup();
    await e.tickets.addUser(dax, ticket.id, { id: olga.id, discordUserId: null }, NOW);
    const hook = await e.gw.createWebhook(ticket.channelId, 'Test Portal', null);
    for (const text of ['hello', 'anyone there?'])
      await e.gw.executeWebhook(hook, {
        content: text,
        username: 'Sasha · portal',
        files: [],
        allowedMentions: { parse: [] },
      });
    e.told.length = 0;
    const sendDm = vi.spyOn(e.gw, 'sendDm');
    await expect(e.close.close(actor, ticket.id, 'Solved', CLOSED)).resolves.toEqual({
      channelDeleted: true,
    });
    const post = e.posts(logs).at(-1)?.payload;
    const text = fileText(post);
    expect(text).toContain('Author: Sasha (portal)');
    expect(text).toContain('Closed by: Sasha (portal)');
    expect(text.match(/Sasha · portal \(/g)).toHaveLength(2);
    expect(text).not.toMatch(UUID);
    const embed = JSON.stringify(post?.embeds?.map((x) => x.toJSON()));
    expect(embed).not.toMatch(UUID);
    expect(post?.embeds?.[0]?.toJSON().fields?.find((f) => f.name === 'Author')?.value).toBe(
      'Sasha (portal)',
    );
    expect(sendDm).not.toHaveBeenCalled();
    expect(e.gw.channels.has(ticket.channelId)).toBe(false);
    expect(e.told).toEqual([
      {
        kind: 'ticket.closed',
        ticketId: ticket.id,
        channelId: ticket.channelId,
        authorId: sasha.id,
        authorHasDiscord: false,
        by: 'Sasha',
        reason: 'Solved',
      },
    ]);
    // Participants are gone with the close.
    expect(await rowsOf(ticket.id)).toHaveLength(0);
  });

  it('keeps the DM and tells the portal for an author with Discord', async () => {
    const e = await ticketsEnv(db);
    const author = await e.member('m1', e.elm.id, 'R2', '200000001', 'Frosty');
    const r4 = await e.member('r4', e.elm.id, 'R4', '200000004');
    const ticket = await e.tickets.open(author, supportInput, NOW);
    e.told.length = 0;
    const sendDm = vi.spyOn(e.gw, 'sendDm');
    await e.close.close(r4, ticket.id, 'Solved', CLOSED);
    expect(sendDm).toHaveBeenCalledWith('m1', expect.objectContaining({ content: expect.any(String) }));
    expect(e.told).toEqual([
      expect.objectContaining({ kind: 'ticket.closed', authorHasDiscord: true, reason: 'Solved' }),
    ]);
  });

  it('names a reported person without Discord in the transcript', async () => {
    const { e, actor, olga, botLog } = await setup();
    const report = await e.tickets.open(
      actor,
      { type: 'report', reportedUserId: null, reportedIdentityId: olga.id, what: 'Spam' },
      NOW,
    );
    await e.close.close(e.admin, report.id, 'Done', CLOSED);
    const text = fileText(e.posts(botLog).at(-1)?.payload);
    expect(text).toContain('Reported user: Olga (portal)');
    expect(text).not.toMatch(UUID);
  });

  it('refuses an empty reason and a transcript that fails, with their keys', async () => {
    const { e, actor, ticket } = await setup();
    expect(await keyOf(e.close.close(actor, ticket.id, '  ', CLOSED))).toBe(ERROR_KEYS.ticketReason);
    e.gw.failOn = 'fetchMessages';
    expect(await keyOf(e.close.close(actor, ticket.id, 'Solved', CLOSED))).toBe(
      ERROR_KEYS.ticketTranscriptFailed,
    );
    e.gw.failOn = null;
    expect(e.gw.channels.has(ticket.channelId)).toBe(true);
  });

  it('never writes the uuid of a person whose data was deleted', async () => {
    const e = await ticketsEnv(db);
    const pia = await e.portalMember('pia', e.elm.id, 'Pia');
    const ticket = await e.tickets.open(e.portalActor(pia, e.elm.id), supportInput, NOW);
    const logs = await e.channel('ticket-logs', null);
    // Delete my data: the main account goes, and so do the rows of ticket_participants.
    await db.delete(playerAccounts).where(eq(playerAccounts.identityId, pia.id));
    await e.ticketDeps.participants.eraseOf(pia.id);
    await e.close.close(e.admin, ticket.id, 'Gone', CLOSED);
    const post = e.posts(logs).at(-1)?.payload;
    const text = fileText(post);
    expect(text).toContain('Author: Portal member (portal)');
    expect(text).not.toMatch(UUID);
    expect(JSON.stringify(post?.embeds?.map((x) => x.toJSON()))).toContain('Portal member (portal)');
    expect(JSON.stringify(post?.embeds?.map((x) => x.toJSON()))).not.toMatch(UUID);
  });
});

describe('close, fix round 1', () => {
  it('names a closer who is not in the server and has no main account as Someone, never by snowflake', async () => {
    const { e, ticket } = await setup();
    // The Admin has Discord but no member of the server and no main account: the old closedBy.name was 'admin'.
    expect(await e.gw.getMember('admin')).toBeNull();
    e.told.length = 0;
    await e.close.close(e.admin, ticket.id, 'Solved', CLOSED);
    expect(e.told).toEqual([expect.objectContaining({ kind: 'ticket.closed', by: 'Someone' })]);
  });

  it('clears the participants of a ticket whose channel is gone', async () => {
    const { e, ticket } = await setup();
    await e.gw.deleteChannel(ticket.channelId);
    await e.run(plus(NOW, 72 * HOUR));
    expect(await e.ticketRepo.get(ticket.id)).toMatchObject({ status: 'closed' });
    expect(await rowsOf(ticket.id)).toHaveLength(0);
  });
});

describe('grantDiscord', () => {
  it('returns only the channels where the grant worked', async () => {
    const { e, sasha, ticket } = await setup();
    const bea = await e.portalMember('bea', e.elm.id, 'Bea');
    const beas = await e.tickets.open(e.portalActor(bea, e.elm.id), supportInput, NOW);
    await e.tickets.addUser(
      await e.member('dax2', e.elm.id, 'R4', '411111172'),
      beas.id,
      { id: sasha.id, discordUserId: null },
      NOW,
    );
    await e.gw.deleteChannel(beas.channelId);
    expect(await e.tickets.grantDiscord(sasha.id, 'sasha-d')).toEqual([ticket.channelId]);
  });

  it('gives the author overwrite on the open tickets of the person, authored or added', async () => {
    const { e, sasha, ticket } = await setup();
    const bea = await e.portalMember('bea', e.elm.id, 'Bea');
    const beas = await e.tickets.open(e.portalActor(bea, e.elm.id), supportInput, NOW);
    const dax = await e.member('dax2', e.elm.id, 'R4', '411111172', 'Dax2');
    await e.tickets.addUser(dax, beas.id, { id: sasha.id, discordUserId: null }, NOW);
    // A closed ticket of Sasha's and one of somebody else's.
    const other = await e.portalMember('other-p', e.elm.id, 'Other');
    const others = await e.tickets.open(e.portalActor(other, e.elm.id), supportInput, NOW);
    const channels = await e.tickets.grantDiscord(sasha.id, 'sasha-d');
    expect([...channels].sort()).toEqual([ticket.channelId, beas.channelId].sort());
    expect(e.viewers(ticket.channelId)).toContain('sasha-d');
    expect(e.viewers(beas.channelId)).toContain('sasha-d');
    expect(e.viewers(others.channelId)).not.toContain('sasha-d');
  });

  it('leaves a closed ticket alone', async () => {
    const { e, actor, sasha, ticket } = await setup();
    const channelId = ticket.channelId;
    await e.close.close(actor, ticket.id, 'Solved', CLOSED);
    expect(await e.tickets.grantDiscord(sasha.id, 'sasha-d')).toEqual([]);
    expect(e.gw.channels.has(channelId)).toBe(false);
  });
});
