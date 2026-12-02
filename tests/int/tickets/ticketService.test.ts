import { and, DrizzleQueryError, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, jobs, tickets } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import { INACTIVITY_JOB } from '../../../src/modules/tickets/ticketService.ts';
import type { OpenInput } from '../../../src/modules/tickets/types.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { HOUR, NOW, plus, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const applyTo = (allianceId: number, fid = '123456789'): OpenInput => ({
  type: 'application',
  allianceId,
  fid,
  furnace: 'F25',
  why: 'We like bears',
});
const contentOf = (payload: { content?: string } | undefined) => payload?.content;

describe('TicketService.open', () => {
  it('opens an application to the R4 and R5 of the alliance chosen, with the lookup on the card', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1', 'Frosty');
    e.provider.add({ fid: '123456789', nickname: 'FrostyChief', allianceTag: 'ZZZ' });
    const ticket = await e.tickets.open(g1, applyTo(e.elm.id), NOW);
    expect(ticket).toMatchObject({
      id: 1,
      type: 'application',
      authorId: testIdentity('g1'),
      allianceId: e.elm.id,
      status: 'open',
    });
    expect(ticket.form).toMatchObject({
      fid: '123456789',
      furnaceLevel: 25,
      discordName: 'Frosty',
      lookup: 'found',
      player: { nickname: 'FrostyChief', allianceTag: 'ZZZ' },
      previouslyApproved: false,
    });
    const channel = e.gw.channels.get(ticket.channelId);
    expect(channel).toMatchObject({ name: 'ticket-0001-application', parentId: e.category });
    const [r4, r5] = [await e.role('r4', e.elm.id), await e.role('r5', e.elm.id)];
    expect(e.viewers(ticket.channelId)).toEqual(['bot', 'g1', r4, r5].sort());
    expect(channel?.overwrites.find((o) => o.id === 'everyone')?.deny).not.toBe(0n);
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    expect(card?.allowedMentions).toEqual({ roles: [r4, r5], users: ['g1'] });
    expect(card?.embeds?.[0]?.toJSON().description).toContain(membersStrings.flagOtherAlliance('ZZZ'));
    expect(e.provider.calls).toEqual(['123456789']);
    expect(e.posted.at(-1)).toContain('ticket.open');
  });

  it('gives each type exactly the access of the table', async () => {
    const e = await ticketsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    const g1 = await e.guest('g1');
    const diplomatRole = await e.role('diplomat', null);
    e.gw.addMember('d1', { roleIds: [diplomatRole] });
    const d1 = actorOf(0, null, 'd1');
    const role = (key: string, id: number) => e.role(key, id);

    const memberSupport = await e.tickets.open(m1, supportInput, NOW);
    expect(memberSupport.allianceId).toBe(e.elm.id);
    expect(e.viewers(memberSupport.channelId)).toEqual(
      ['bot', 'm1', await role('r4', e.elm.id), await role('r5', e.elm.id)].sort(),
    );

    const moderators = await e.role('moderator', null);
    const guestSupport = await e.tickets.open(g1, supportInput, NOW);
    expect(guestSupport.allianceId).toBeNull();
    expect(e.viewers(guestSupport.channelId)).toEqual(['bot', 'g1', moderators].sort());
    expect(e.gw.messages.get(guestSupport.cardMessageId)?.payload.allowedMentions).toEqual({
      roles: [moderators, 'admin'],
      users: ['g1'],
    });

    const diplomacy = await e.tickets.open(
      d1,
      { type: 'diplomacy', allianceState: 'XYZ 99', topic: 'NAP', message: 'Hi' },
      NOW,
    );
    const r5s = [await role('r5', e.elm.id), await role('r5', e.abc.id)];
    expect(e.viewers(diplomacy.channelId)).toEqual(['bot', 'd1', ...r5s].sort());
    expect(e.gw.messages.get(diplomacy.cardMessageId)?.payload.allowedMentions).toEqual({
      roles: r5s,
      users: ['d1'],
    });

    const report = await e.tickets.open(m1, { type: 'report', reportedUserId: 'g1', what: 'Spam' }, NOW);
    expect(report.form).toEqual({ type: 'report', reportedUserId: 'g1', what: 'Spam' });
    expect(e.viewers(report.channelId)).toEqual(['bot', 'm1', moderators].sort());
    expect(e.gw.messages.get(report.cardMessageId)?.payload.allowedMentions).toEqual({
      roles: [moderators, 'admin'],
      users: ['m1'],
    });
  });

  it('leaves a report on a Moderator to the Admins only, decided at opening', async () => {
    const e = await ticketsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    const reported = await e.moderator('mod1');
    const other = await e.moderator('mod2');
    const report = await e.tickets.open(m1, { type: 'report', reportedUserId: 'mod1', what: 'Rude' }, NOW);
    expect((await e.ticketRepo.get(report.id))?.form).toEqual({
      type: 'report',
      reportedUserId: 'mod1',
      what: 'Rude',
      reportedModerator: true,
    });
    expect(e.viewers(report.channelId)).toEqual(['bot', 'm1']);
    expect(e.gw.messages.get(report.cardMessageId)?.payload.allowedMentions).toEqual({
      roles: ['admin'],
      users: ['m1'],
    });
    for (const moderator of [reported, other]) {
      await expect(e.tickets.claim(moderator, report.id)).rejects.toThrow(coreStrings.noPermission);
      await expect(e.tickets.addUser(moderator, report.id, personOf('mod2'))).rejects.toThrow(
        coreStrings.noPermission,
      );
      await expect(e.close.close(moderator, report.id, 'x', plus(NOW, HOUR))).rejects.toThrow(
        coreStrings.noPermission,
      );
    }
    await e.run(plus(NOW, 72 * HOUR));
    expect(e.gw.messagesIn(report.channelId).at(-1)).toEqual({
      content: s.inactivityReminder(['<@&admin>']),
      allowedMentions: { roles: ['admin'] },
    });
    await expect(e.tickets.claim(e.admin, report.id)).resolves.toMatchObject({
      claimedBy: testIdentity('admin'),
    });
    // A user who is not in the server is not a Moderator: the Moderators handle that report.
    const g1 = await e.guest('g1');
    const onGhost = await e.tickets.open(g1, { type: 'report', reportedUserId: 'ghost', what: 'Spam' }, NOW);
    expect(onGhost.form).toEqual({ type: 'report', reportedUserId: 'ghost', what: 'Spam' });
    expect(e.viewers(onGhost.channelId)).toEqual(['bot', 'g1', await e.role('moderator', null)].sort());
    await expect(e.tickets.claim(other, onGhost.id)).resolves.toMatchObject({
      claimedBy: testIdentity('mod2'),
    });
  });

  it('leaves a report to the Admins when the Moderator role does not exist', async () => {
    const e = await ticketsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    await e.moderator('mod1');
    // As before /setup apply creates it: the role is not in the managed objects.
    const roleId = e.setup.roleId.bind(e.setup);
    vi.spyOn(e.setup, 'roleId').mockImplementation(async (key, allianceId) =>
      key === 'moderator' ? null : roleId(key, allianceId),
    );
    const report = await e.tickets.open(m1, { type: 'report', reportedUserId: 'mod1', what: 'Rude' }, NOW);
    expect(report.form).toEqual({ type: 'report', reportedUserId: 'mod1', what: 'Rude' });
    expect(e.viewers(report.channelId)).toEqual(['bot', 'm1']);
    expect(e.gw.messages.get(report.cardMessageId)?.payload.allowedMentions).toEqual({
      roles: ['admin'],
      users: ['m1'],
    });
  });

  it('keeps one open ticket per type, pointing to the one already open', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1');
    const first = await e.tickets.open(g1, supportInput, NOW);
    await expect(e.tickets.prepareOpen(g1, 'support')).rejects.toThrow(s.alreadyOpen(first.channelId));
    await expect(e.tickets.open(g1, supportInput, NOW)).rejects.toThrow(s.alreadyOpen(first.channelId));
    await expect(
      e.tickets.open(g1, { type: 'report', reportedUserId: 'x', what: 'y' }, NOW),
    ).resolves.toMatchObject({
      type: 'report',
    });
    // Two submits of the same form at once: one ticket.
    const g2 = await e.guest('g2');
    const both = await Promise.allSettled([
      e.tickets.open(g2, supportInput, NOW),
      e.tickets.open(g2, supportInput, NOW),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect([...e.gw.channels.values()].filter((c) => c.parentId === e.category)).toHaveLength(3);
  });

  it('forgets a ticket whose channel was deleted by hand: the form opens, the submit closes it', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1');
    const first = await e.tickets.open(g1, supportInput, NOW);
    await e.gw.deleteChannel(first.channelId);
    // Before the form the check only reads: the ticket is still open, nothing is posted.
    await expect(e.tickets.prepareOpen(g1, 'support')).resolves.toEqual([]);
    expect((await e.ticketRepo.get(first.id))?.status).toBe('open');
    expect(e.posted.filter((line) => line.includes('ticket.close'))).toEqual([]);
    const second = await e.tickets.open(g1, supportInput, NOW);
    expect(second.id).toBe(2);
    expect(await e.ticketRepo.get(first.id)).toMatchObject({
      status: 'closed',
      closedBy: null,
      closedAt: NOW,
    });
    expect(e.posted.filter((line) => line.includes('ticket.close'))).toHaveLength(1);
  });

  it('lets in members, Guests, Diplomats, Moderators and Admins only', async () => {
    const e = await ticketsEnv(db);
    e.gw.addMember('nobody');
    await expect(e.tickets.prepareOpen(actorOf(0, null, 'nobody'), 'support')).rejects.toThrow(
      s.needsVisitor,
    );
    await expect(e.tickets.open(actorOf(0, null, 'nobody'), supportInput, NOW)).rejects.toThrow(
      s.needsVisitor,
    );
    await expect(e.tickets.prepareOpen(e.admin, 'support')).rejects.toThrow(coreStrings.guildOnly);
    e.gw.addMember('admin');
    await expect(e.tickets.prepareOpen(e.admin, 'support')).resolves.toEqual([]);
    await expect(e.tickets.prepareOpen(await e.moderator('mod1'), 'support')).resolves.toEqual([]);
  });

  it('checks the application: active alliance, Player ID, not already a member', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1');
    expect((await e.tickets.prepareOpen(g1, 'application')).map((a) => a.tag)).toEqual(['ELM', 'ABC']);
    await expect(e.tickets.open(g1, applyTo(e.elm.id, '12ab'), NOW)).rejects.toThrow(
      membersStrings.invalidFid,
    );
    await e.repo.archive(e.abc.id);
    await expect(e.tickets.open(g1, applyTo(e.abc.id), NOW)).rejects.toThrow(
      membersStrings.allianceUnavailable,
    );
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    await expect(e.tickets.prepareOpen(m1, 'application')).rejects.toThrow(s.alreadyMemberApply('ELM'));
    e.provider.unavailable = 'timeout';
    const ticket = await e.tickets.open(g1, applyTo(e.elm.id), NOW);
    expect(ticket.form).toMatchObject({ lookup: 'unavailable', player: null });
  });

  it('opens a ticket whose field has a typed <@uuid>: the card shows it without the uuid', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1');
    const typed = `see <@${testIdentity('ghost')}> please`;
    const ticket = await e.tickets.open(g1, { type: 'support', topic: 'Nickname', description: typed }, NOW);
    expect(ticket.form).toMatchObject({ description: typed });
    const card = JSON.stringify(e.gw.messages.get(ticket.cardMessageId)?.payload.embeds?.[0]?.toJSON());
    expect(card).toContain('see <@…> please');
    expect(card).not.toContain(testIdentity('ghost'));
  });

  it('says when the TICKETS category is full', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1');
    for (let i = 0; i < 50; i++)
      await e.gw.createChannel({ name: `old-${i}`, type: 'text', parentId: e.category });
    await expect(e.tickets.open(g1, supportInput, NOW)).rejects.toThrow(s.ticketsFull);
  });

  it('leaves no ticket and no channel when Discord fails, so the user can try again', async () => {
    const e = await ticketsEnv(db);
    const g1 = await e.guest('g1');
    e.gw.failOn = 'createChannel';
    await expect(e.tickets.open(g1, supportInput, NOW)).rejects.toThrow(/simulated createChannel/);
    e.gw.failOn = 'sendMessage';
    await expect(e.tickets.open(g1, supportInput, NOW)).rejects.toThrow(/simulated sendMessage/);
    expect([...e.gw.channels.values()].filter((c) => c.parentId === e.category)).toEqual([]);
    expect(await e.ticketRepo.openOf(testIdentity('g1'), 'support')).toBeNull();
    expect((await e.tickets.open(g1, supportInput, NOW)).id).toBe(3);
  });

  it('deletes the new channel and gives back the error when saving the ticket breaks another unique rule', async () => {
    const e = await ticketsEnv(db);
    const old = await e.tickets.open(await e.guest('g2'), supportInput, NOW);
    const g1 = await e.guest('g1');
    const createChannel = e.gw.createChannel.bind(e.gw);
    let created = '';
    vi.spyOn(e.gw, 'createChannel').mockImplementationOnce(async (input) => {
      created = await createChannel(input);
      // An older ticket holds this channel id already: saving the new one breaks tickets_channel.
      await db.update(tickets).set({ channelId: created }).where(eq(tickets.id, old.id));
      return created;
    });
    const err = await e.tickets.open(g1, supportInput, NOW).then(
      () => null,
      (x: unknown) => x,
    );
    expect(err).toBeInstanceOf(DrizzleQueryError);
    expect(e.gw.channels.has(created)).toBe(false);
    expect(await e.ticketRepo.openOf(testIdentity('g1'), 'support')).toBeNull();
  });

  it('queues the inactivity check 72 hours after the opening', async () => {
    const e = await ticketsEnv(db);
    const ticket = await e.tickets.open(await e.guest('g1'), supportInput, NOW);
    const pending = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, INACTIVITY_JOB), isNull(jobs.doneAt)));
    expect(pending.map((j) => [j.runAt, j.payload])).toEqual([
      [plus(NOW, 72 * HOUR), { ticketId: ticket.id, dueAt: plus(NOW, 72 * HOUR).toISOString() }],
    ]);
  });

  it('adds a person with Discord at their snowflake and audits them as a mention', async () => {
    const e = await ticketsEnv(db);
    const ticket = await e.tickets.open(await e.guest('g1'), supportInput, NOW);
    e.gw.addMember('u2');
    await e.tickets.addUser(e.admin, ticket.id, personOf('u2'));
    expect(e.viewers(ticket.channelId)).toContain('u2');
    const [entry] = await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.add_user'));
    expect(entry).toMatchObject({ actorId: testIdentity('admin'), details: { user: '<@u2>' } });
  });

  it('finds the ticket of a channel and checks who may act on it', async () => {
    const e = await ticketsEnv(db);
    const ticket = await e.tickets.open(await e.guest('g1'), supportInput, NOW);
    expect((await e.tickets.inChannel(ticket.channelId)).id).toBe(ticket.id);
    await expect(e.tickets.inChannel('random')).rejects.toThrow(s.notATicket);
    await expect(e.tickets.inChannel(null)).rejects.toThrow(s.notATicket);
    const moderators = await e.role('moderator', null);
    expect(contentOf(e.gw.messages.get(ticket.cardMessageId)?.payload)).toBe(
      s.openNotice([`<@&${moderators}>`, '<@&admin>'], 'Member support', '<@g1>'),
    );
    const elmR5 = await e.member('r5', e.elm.id, 'R5', '200000005');
    await expect(e.tickets.handled(elmR5, ticket.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(e.tickets.handled(e.admin, ticket.id)).resolves.toMatchObject({ id: ticket.id });
    await expect(e.tickets.closable(actorOf(0, null, 'g1'), ticket.id)).resolves.toMatchObject({
      id: ticket.id,
    });
    await expect(e.tickets.handled(e.admin, 999)).rejects.toThrow(s.ticketNotFound);
  });
});
