import { and, eq, isNull } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, jobs } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { AUTHOR_ALLOW, STAFF_ALLOW } from '../../../src/modules/tickets/access.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import { INACTIVITY_JOB, TicketService } from '../../../src/modules/tickets/ticketService.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { HOUR, NOW, plus, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** ELM staff, an ELM member with a support ticket, and the messages of that ticket after its card. */
async function setup() {
  const e = await ticketsEnv(db);
  const author = await e.member('m1', e.elm.id, 'R2', '200000001');
  const r4 = await e.member('r4', e.elm.id, 'R4', '200000004');
  const r5 = await e.member('r5', e.elm.id, 'R5', '200000005');
  const abcR5 = await e.member('abc-r5', e.abc.id, 'R5', '200000006');
  const ticket = await e.tickets.open(author, supportInput, NOW);
  const after = (since: string) =>
    [...e.gw.messages]
      .filter(([id, m]) => m.channelId === ticket.channelId && BigInt(id) > BigInt(since))
      .map(([, m]) => m.payload);
  return { e, author, r4, r5, abcR5, ticket, after: () => after(ticket.cardMessageId) };
}

const pendingChecks = () =>
  db
    .select()
    .from(jobs)
    .where(and(eq(jobs.type, INACTIVITY_JOB), isNull(jobs.doneAt)));

describe('Claim and Add user', () => {
  it('Claim saves who handles the ticket, updates the card and says it in the channel', async () => {
    const { e, r4, r5, ticket, after } = await setup();
    expect((await e.tickets.claim(r4, ticket.id)).claimedBy).toBe(testIdentity('r4'));
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    expect(card?.embeds?.[0]?.toJSON().fields?.find((f) => f.name === 'Claimed by')?.value).toBe('<@r4>');
    expect(card?.content).toBeUndefined();
    expect(after()).toEqual([{ content: s.claimNotice('<@r4>'), allowedMentions: { parse: [] } }]);
    await expect(e.tickets.claim(r4, ticket.id)).rejects.toThrow(s.alreadyClaimed);
    expect((await e.tickets.claim(r5, ticket.id)).claimedBy).toBe(testIdentity('r5'));
    expect(e.posted.filter((t) => t.includes('ticket.claim'))).toHaveLength(2);
  });

  it('only the staff of the ticket can claim it or add users', async () => {
    const { e, author, abcR5, ticket } = await setup();
    await expect(e.tickets.claim(author, ticket.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(e.tickets.claim(abcR5, ticket.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(e.tickets.addUser(author, ticket.id, personOf('abc-r5'))).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(e.tickets.claim(e.admin, ticket.id)).resolves.toMatchObject({
      claimedBy: testIdentity('admin'),
    });
  });

  it('Add user lets one more user in and pings only them', async () => {
    const { e, r4, ticket, after } = await setup();
    e.gw.addMember('u9');
    await e.tickets.addUser(r4, ticket.id, personOf('u9'));
    expect(e.gw.channels.get(ticket.channelId)?.overwrites.find((o) => o.id === 'u9')).toEqual({
      id: 'u9',
      type: 'member',
      allow: AUTHOR_ALLOW,
      deny: 0n,
    });
    expect(after()).toEqual([{ content: s.userAdded('<@u9>', '<@r4>'), allowedMentions: { users: ['u9'] } }]);
    expect(e.posted.at(-1)).toContain('ticket.add_user');
    e.gw.addMember('a-bot', { bot: true });
    await expect(e.tickets.addUser(r4, ticket.id, personOf('a-bot'))).rejects.toThrow(s.cannotAddBot);
    await expect(e.tickets.addUser(r4, ticket.id, personOf('ghost'))).rejects.toThrow(
      membersStrings.userNotInServer,
    );
    await expect(e.tickets.addUser(r4, ticket.id, personOf('m1'))).rejects.toThrow(s.alreadyInTicket);
  });

  it('does not add the reported user of a report', async () => {
    const { e, author } = await setup();
    const report = await e.tickets.open(author, { type: 'report', reportedUserId: 'r4', what: 'Rude' }, NOW);
    expect(e.viewers(report.channelId)).toEqual(['bot', 'm1', await e.role('moderator', null)].sort());
    const r4 = actorOf(4, e.elm.id, 'r4');
    await expect(e.tickets.addUser(r4, report.id, personOf('u9'))).rejects.toThrow(coreStrings.noPermission);
  });
});

describe('Moderators', () => {
  it('see, claim, add users to and close reports and Guest support, and no other ticket', async () => {
    const { e, author, ticket } = await setup();
    const moderator = await e.moderator('mod1');
    const moderators = await e.role('moderator', null);
    const report = await e.tickets.open(author, { type: 'report', reportedUserId: 'r4', what: 'Rude' }, NOW);
    const guestSupport = await e.tickets.open(await e.guest('g1'), supportInput, NOW);
    for (const t of [report, guestSupport]) {
      expect(e.gw.channels.get(t.channelId)?.overwrites.find((o) => o.id === moderators)).toEqual({
        id: moderators,
        type: 'role',
        allow: STAFF_ALLOW,
        deny: 0n,
      });
    }
    expect((await e.tickets.claim(moderator, report.id)).claimedBy).toBe(testIdentity('mod1'));
    e.gw.addMember('u9');
    await e.tickets.addUser(moderator, guestSupport.id, personOf('u9'));
    await expect(e.close.close(moderator, report.id, 'Warned', plus(NOW, HOUR))).resolves.toEqual({
      channelDeleted: true,
    });
    // The support of an alliance member stays with the staff of the alliance.
    expect(e.viewers(ticket.channelId)).not.toContain(moderators);
    await expect(e.tickets.claim(moderator, ticket.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(e.close.close(moderator, ticket.id, 'x', plus(NOW, HOUR))).rejects.toThrow(
      coreStrings.noPermission,
    );
  });
});

describe('inactivity reminder (job tickets.inactivity)', () => {
  it('waits 72 hours from the last message, then reminds the staff roles, and again 72 hours later', async () => {
    const { e, ticket, after } = await setup();
    const roles = [await e.role('r4', e.elm.id), await e.role('r5', e.elm.id)];
    e.at(plus(NOW, 10 * HOUR));
    e.gw.userMessage(ticket.channelId, 'm1', 'any news?');
    await e.run(plus(NOW, 72 * HOUR));
    expect(after()).toHaveLength(1);
    expect((await e.ticketRepo.get(ticket.id))?.lastActivityAt).toEqual(plus(NOW, 10 * HOUR));
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(NOW, 82 * HOUR)]);
    await e.run(plus(NOW, 82 * HOUR));
    expect(after().at(-1)).toEqual({
      content: s.inactivityReminder(roles.map((id) => `<@&${id}>`)),
      allowedMentions: { roles },
    });
    await e.run(plus(NOW, 120 * HOUR));
    expect(after()).toHaveLength(2);
    await e.run(plus(NOW, 154 * HOUR));
    expect(after()).toHaveLength(3);
    expect(await pendingChecks()).toHaveLength(1);
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
  });

  it('reminds the Moderators and the Admins of a report', async () => {
    const { e, author } = await setup();
    const report = await e.tickets.open(author, { type: 'report', reportedUserId: 'r4', what: 'Rude' }, NOW);
    const roles = [await e.role('moderator', null), 'admin'];
    await e.run(plus(NOW, 72 * HOUR));
    expect(e.gw.messagesIn(report.channelId).at(-1)).toEqual({
      content: s.inactivityReminder(roles.map((id) => `<@&${id}>`)),
      allowedMentions: { roles },
    });
  });

  it('a stale check does nothing', async () => {
    const { e, ticket, after } = await setup();
    e.at(plus(NOW, 10 * HOUR));
    e.gw.userMessage(ticket.channelId, 'm1', 'any news?');
    await e.run(plus(NOW, 72 * HOUR));
    const stale = plus(NOW, 60 * HOUR);
    await e.scheduler.enqueue(INACTIVITY_JOB, stale, { ticketId: ticket.id, dueAt: stale.toISOString() });
    await e.run(plus(NOW, 81 * HOUR));
    expect(after()).toHaveLength(1);
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(NOW, 82 * HOUR)]);
  });

  it('two checks with the same dueAt send one reminder', async () => {
    const { e, ticket, after } = await setup();
    const due = plus(NOW, 72 * HOUR);
    await e.scheduler.enqueue(INACTIVITY_JOB, due, { ticketId: ticket.id, dueAt: due.toISOString() });
    expect(await pendingChecks()).toHaveLength(2);
    await e.run(plus(NOW, 73 * HOUR));
    expect(after()).toHaveLength(1);
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(NOW, 145 * HOUR)]);
  });

  it('saves the pending check with 10 attempts', async () => {
    await setup();
    expect((await pendingChecks()).map((j) => j.maxAttempts)).toEqual([10]);
  });

  it('reminds who claimed the ticket', async () => {
    const { e, r4, ticket, after } = await setup();
    await e.tickets.claim(r4, ticket.id);
    await e.run(plus(NOW, 72 * HOUR));
    expect(after().at(-1)).toEqual({
      content: s.inactivityReminder(['<@r4>']),
      allowedMentions: { users: ['r4'] },
    });
  });

  it('survives a restart: a new scheduler runs the check saved in the database', async () => {
    const { e, ticket, after } = await setup();
    const restarted = new Scheduler(db, pino({ level: 'silent' }));
    const service = new TicketService(e.ticketDeps);
    restarted.register(INACTIVITY_JOB, (payload, job) => service.handleInactivity(payload, job.now));
    e.at(plus(NOW, 72 * HOUR));
    expect(await restarted.tick(plus(NOW, 72 * HOUR))).toBe(1);
    expect(after().map((p) => p.content)).toEqual([
      s.inactivityReminder([`<@&${await e.role('r4', e.elm.id)}>`, `<@&${await e.role('r5', e.elm.id)}>`]),
    ]);
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(NOW, 144 * HOUR)]);
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
  });

  it('re-arms the check of a ticket that has none', async () => {
    const { e, ticket, after } = await setup();
    await db.update(jobs).set({ doneAt: NOW }).where(eq(jobs.type, INACTIVITY_JOB));
    expect(await pendingChecks()).toHaveLength(0);
    const now = plus(NOW, 100 * HOUR);
    expect(await e.tickets.recoverInactivity(now)).toBe(1);
    const dueAt = plus(NOW, 72 * HOUR);
    const pending = await pendingChecks();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.payload).toEqual({ ticketId: ticket.id, dueAt: dueAt.toISOString() });
    expect(pending[0]?.runAt).toEqual(now);
    expect(pending[0]?.maxAttempts).toBe(10);
    expect((await e.ticketRepo.get(ticket.id))?.lastActivityAt).toEqual(NOW);
    await e.run(now);
    expect(after()).toHaveLength(1);
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(now, 72 * HOUR)]);
  });

  it('runs the recovered check at its dueAt when that is still in the future', async () => {
    const { e } = await setup();
    await db.update(jobs).set({ doneAt: NOW }).where(eq(jobs.type, INACTIVITY_JOB));
    expect(await e.tickets.recoverInactivity(plus(NOW, HOUR))).toBe(1);
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(NOW, 72 * HOUR)]);
  });

  it('does not add a second check', async () => {
    const { e } = await setup();
    expect(await e.tickets.recoverInactivity(plus(NOW, HOUR))).toBe(0);
    expect(await pendingChecks()).toHaveLength(1);
  });

  it('ignores closed tickets', async () => {
    const { e, r4, ticket } = await setup();
    await e.close.close(r4, ticket.id, 'Solved', plus(NOW, HOUR));
    await db.update(jobs).set({ doneAt: NOW }).where(eq(jobs.type, INACTIVITY_JOB));
    expect(await e.tickets.recoverInactivity(plus(NOW, 2 * HOUR))).toBe(0);
    expect(await pendingChecks()).toHaveLength(0);
  });

  it('looks again a minute later while a Close is running', async () => {
    const { e, ticket, after } = await setup();
    await e.ticketRepo.beginClose(ticket.id);
    await e.run(plus(NOW, 72 * HOUR));
    expect(after()).toEqual([]);
    expect((await pendingChecks()).map((j) => j.runAt)).toEqual([plus(NOW, 72 * HOUR + 60_000)]);
    await e.ticketRepo.abortClose(ticket.id);
    await e.run(plus(NOW, 72 * HOUR + 60_000));
    expect(after()).toHaveLength(1);
  });

  it('does nothing for a closed ticket and closes a ticket whose channel is gone', async () => {
    const { e, author, ticket, after } = await setup();
    const report = await e.tickets.open(author, { type: 'report', reportedUserId: 'x', what: 'y' }, NOW);
    await e.ticketRepo.finishClose(ticket.id, {
      closedBy: testIdentity('r4'),
      reason: 'done',
      closedAt: NOW,
      transcriptMessageId: null,
    });
    await e.gw.deleteChannel(report.channelId);
    await e.run(plus(NOW, 72 * HOUR));
    expect(after()).toEqual([]);
    expect(await e.ticketRepo.get(report.id)).toMatchObject({
      status: 'closed',
      closeReason: s.orphanReason,
    });
    expect(await pendingChecks()).toEqual([]);
    // The bot closed it: no actor in the log.
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.close'))).toEqual([
      expect.objectContaining({ actorId: null, details: { reason: s.orphanReason } }),
    ]);
  });
});

describe('people without Discord', () => {
  /** A ticket of a member, handled by an Admin who has no Discord: nothing about them reaches the gateway. */
  async function portalSetup() {
    const { e, ticket, after } = await setup();
    const portal = await e.portalMember('portal-admin', e.elm.id, 'Snowy');
    const actor = {
      identityId: portal.id,
      discordUserId: null,
      isAdmin: true,
      isModerator: false,
      allianceId: null,
      level: 0,
    } as const;
    return { e, ticket, after, portal, actor };
  }

  it('claims by nickname: no ping, no mention, and the card names them', async () => {
    const { e, ticket, after, portal, actor } = await portalSetup();
    const claimed = await e.tickets.claim(actor, ticket.id);
    expect(claimed.claimedBy).toBe(portal.id);
    expect(after()).toEqual([{ content: s.claimNotice('Snowy (portal)'), allowedMentions: { parse: [] } }]);
    const card = e.gw.messages.get(ticket.cardMessageId)?.payload;
    expect(card?.embeds?.[0]?.toJSON().fields?.find((f) => f.name === 'Claimed by')?.value).toBe(
      'Snowy (portal)',
    );
    // The audit keeps the identity as actor; #bot-log names them by nickname, never by the uuid.
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.claim'));
    expect(row?.actorId).toBe(portal.id);
    expect(e.posted.at(-1)).toContain('ticket.claim');
    expect(e.posted.at(-1)).toContain('Snowy (portal)');
    expect(e.posted.at(-1)).not.toContain(portal.id);
  });

  it('reminds the claimer by nickname with nobody to ping', async () => {
    const { e, ticket, after, actor } = await portalSetup();
    await e.tickets.claim(actor, ticket.id);
    await e.run(plus(NOW, 72 * HOUR));
    expect(after().at(-1)).toEqual({
      content: s.inactivityReminder(['Snowy (portal)']),
      allowedMentions: { users: [] },
    });
  });

  it('cannot open a ticket without being an approved member', async () => {
    const { e, actor } = await portalSetup();
    const getMember = vi.spyOn(e.gw, 'getMember');
    await expect(e.tickets.open(actor, supportInput, NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(e.tickets.prepareOpen(actor, 'support')).rejects.toThrow(coreStrings.noPermission);
    // The refusal comes before any gateway lookup: nothing was asked about them.
    expect(getMember).not.toHaveBeenCalled();
  });

  it('is added to a ticket through ticket_participants', async () => {
    const { e, ticket, portal } = await portalSetup();
    const getMember = vi.spyOn(e.gw, 'getMember');
    const allowMember = vi.spyOn(e.gw, 'allowMember');
    await e.tickets.addUser(e.admin, ticket.id, { id: portal.id, discordUserId: null });
    // Only the name of the Admin is asked, for the notice: never the person added.
    expect(getMember.mock.calls).toEqual([['admin']]);
    expect(allowMember).not.toHaveBeenCalled();
    expect(await e.ticketDeps.participants.openTicketIdsOf(portal.id)).toEqual([ticket.id]);
  });
});
