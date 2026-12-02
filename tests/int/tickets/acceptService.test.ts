import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, jobs } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { RegistrationService } from '../../../src/modules/members/registrationService.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import type { OpenInput } from '../../../src/modules/tickets/types.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { HOUR, NOW, plus, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FID = '123456789';
const sorted = (ids: Iterable<string> | undefined) => [...(ids ?? [])].sort();

/** A Guest with an application ticket to ELM, the ELM staff, and the ELM channels to check. */
async function setup(found = true) {
  const e = await ticketsEnv(db);
  if (found) e.provider.add({ fid: FID, nickname: 'FrostyChief', allianceRank: 'R3' });
  const applicant = await e.guest('g1', 'Frosty');
  const r4 = await e.member('r4', e.elm.id, 'R4', '200000004');
  const input: OpenInput = {
    type: 'application',
    allianceId: e.elm.id,
    fid: FID,
    furnace: 'F25',
    why: 'Bears',
  };
  const ticket = await e.tickets.open(applicant, input, NOW);
  return {
    e,
    applicant,
    r4,
    ticket,
    staff: await e.channel('staff', e.elm.id),
    chat: await e.channel('chat', e.elm.id),
  };
}

describe('AcceptService (Accept & register)', () => {
  it('approves the applicant inside the ticket, like Approve on a registration card', async () => {
    const { e, r4, ticket, staff, chat } = await setup();
    expect(await e.accept.form(r4, ticket.id)).toEqual({
      ranks: ['R1', 'R2', 'R3'],
      suggested: 'R3',
      nickname: null,
    });
    expect(await e.accept.accept(r4, ticket.id, 'R3', '', NOW)).toEqual({
      who: '<@g1>',
      allianceTag: 'ELM',
      notes: [],
    });
    expect(await e.members.get(testIdentity('g1'))).toMatchObject({
      status: 'approved',
      allianceId: e.elm.id,
      rank: 'R3',
      approvedBy: testIdentity('r4'),
      reviewMessageId: null,
    });
    expect(await e.members.mainAccount(testIdentity('g1'))).toMatchObject({
      fid: FID,
      nickname: 'FrostyChief',
      dataSource: 'whiteoutstats',
    });
    const member = e.gw.members.get('g1');
    expect(sorted(member?.roleIds)).toEqual([await e.role('member', e.elm.id)]);
    expect(member?.nickname).toBe('[ELM] FrostyChief');
    expect(e.gw.messagesIn(chat).at(-1)?.content).toBe(membersStrings.welcomeMember('<@g1>', 'ELM'));
    expect(e.gw.dms.at(-1)?.payload.content).toBe(membersStrings.dmApproved('ELM', 'R3', false));
    expect(e.gw.messagesIn(ticket.channelId).at(-1)).toEqual({
      content: s.acceptedNotice('R3', '<@r4>'),
      allowedMentions: { parse: [] },
    });
    // No card in #elm-staff and no 48-hour reminder: the staff decided in the ticket.
    expect(e.posts(staff)).toEqual([]);
    const reminders = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.type, 'members.pending_reminder'), isNull(jobs.doneAt)));
    expect(reminders).toEqual([]);
    expect(e.posted.some((t) => t.includes('member.approved'))).toBe(true);
    expect(e.posted.at(-1)).toContain('ticket.accept');
    expect((await e.ticketRepo.get(ticket.id))?.status).toBe('open');
  });

  it('asks the staff for the nickname when Whiteout Stats did not find the player', async () => {
    const { e, r4, ticket } = await setup(false);
    expect(await e.accept.form(r4, ticket.id)).toEqual({
      ranks: ['R1', 'R2', 'R3'],
      suggested: 'R1',
      nickname: 'Frosty',
    });
    await expect(e.accept.accept(r4, ticket.id, 'R1', '  ', NOW)).rejects.toThrow(
      membersStrings.invalidNickname,
    );
    await e.accept.accept(r4, ticket.id, 'R1', 'Frosty King', NOW);
    expect(await e.members.mainAccount(testIdentity('g1'))).toMatchObject({
      nickname: 'Frosty King',
      furnaceLevel: 25,
      kid: null,
      dataSource: 'manual',
    });
  });

  it('approves once when Accept is clicked twice', async () => {
    const { e, r4, ticket, chat } = await setup();
    const results = await Promise.allSettled([
      e.accept.accept(r4, ticket.id, 'R2', '', NOW),
      e.accept.accept(r4, ticket.id, 'R2', '', NOW),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    // The second finds the request approved: "no longer pending", or "already registered".
    expect(results.find((r) => r.status === 'rejected')?.reason).toBeInstanceOf(UserFacingError);
    expect(
      e.gw.messagesIn(chat).filter((m) => m.content === membersStrings.welcomeMember('<@g1>', 'ELM')),
    ).toHaveLength(1);
    expect(e.posted.filter((t) => t.includes('member.approved'))).toHaveLength(1);
    await expect(e.accept.form(r4, ticket.id)).rejects.toThrow(s.acceptAlreadyMember('<@g1>', 'ELM'));
  });

  it('ignores the 24 hours after a rejection, but not a registration waiting for the staff', async () => {
    const { e, r4, ticket } = await setup();
    const registration = new RegistrationService(e.deps);
    await registration.confirm(testIdentity('g1'), e.elm.id, FID, NOW);
    await expect(e.accept.accept(r4, ticket.id, 'R1', '', NOW)).rejects.toThrow(s.acceptPending('<@g1>'));
    await e.members.reject(testIdentity('g1'), 'Wrong state', NOW);
    await expect(e.accept.accept(r4, ticket.id, 'R1', '', plus(NOW, HOUR))).resolves.toMatchObject({
      allianceTag: 'ELM',
    });
  });

  it('refuses a Player ID of another member, an applicant who left, ranks above the staff', async () => {
    const { e, r4, ticket } = await setup();
    await e.member('u2', e.abc.id, 'R1', FID);
    await expect(e.accept.accept(r4, ticket.id, 'R1', '', NOW)).rejects.toThrow(s.fidTakenStaff('<@u2>'));
    await e.members.markLeft([testIdentity('u2')]);
    await expect(e.accept.accept(r4, ticket.id, 'R4', '', NOW)).rejects.toThrow(coreStrings.noPermission);
    e.gw.members.delete('g1');
    await expect(e.accept.accept(r4, ticket.id, 'R1', '', NOW)).rejects.toThrow(
      membersStrings.userLeftServer,
    );
  });

  it('works only on application tickets, for their staff', async () => {
    const { e, applicant, ticket } = await setup();
    const abcR5 = await e.member('abc-r5', e.abc.id, 'R5', '200000006');
    await expect(e.accept.form(abcR5, ticket.id)).rejects.toThrow(coreStrings.noPermission);
    const support = await e.tickets.open(applicant, supportInput, NOW);
    await expect(e.accept.form(e.admin, support.id)).rejects.toThrow(s.notApplication);
    await e.repo.archive(e.elm.id);
    await expect(e.accept.accept(e.admin, ticket.id, 'R1', '', NOW)).rejects.toThrow(s.allianceInactive);
  });

  it('approves an applicant without Discord with no gateway call for them', async () => {
    const { e, r4 } = await setup();
    const portal = await portalPerson(db, 'portal-applicant');
    const created = await e.ticketRepo.create(
      {
        type: 'application',
        authorId: portal.id,
        allianceId: e.elm.id,
        form: {
          type: 'application',
          fid: '987654321',
          furnaceLevel: 25,
          why: 'Bears',
          discordName: 'Snowy',
          lookup: 'not_found',
          player: null,
          previouslyApproved: false,
        },
        now: NOW,
      },
      async (id) => ({
        channelId: await e.gw.createChannel({
          name: `ticket-${id}`,
          type: 'text',
          parentId: e.category,
          overwrites: [],
        }),
        cardMessageId: 'card-portal',
      }),
    );
    if (created.kind !== 'created') throw new Error('duplicate');
    const sendDm = vi.spyOn(e.gw, 'sendDm');
    const getMember = vi.spyOn(e.gw, 'getMember');
    const result = await e.accept.accept(r4, created.ticket.id, 'R1', 'Snowy', NOW);
    expect(result).toMatchObject({ who: 'Snowy (portal)', allianceTag: 'ELM' });
    expect(await e.members.get(portal.id)).toMatchObject({ status: 'approved', rank: 'R1' });
    // No lookup, role, nickname, welcome or DM went to the gateway for them.
    expect(getMember.mock.calls.map(([id]) => id)).not.toContain(portal.id);
    expect(sendDm).not.toHaveBeenCalled();
    expect(e.gw.messagesIn(created.ticket.channelId).at(-1)).toEqual({
      content: s.acceptedNotice('R1', '<@r4>'),
      allowedMentions: { parse: [] },
    });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'ticket.accept'));
    expect(audit?.details).toMatchObject({ member: `<portal:${portal.id}>`, alliance: 'ELM', rank: 'R1' });
  });
});
