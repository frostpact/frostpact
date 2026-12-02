import { desc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, eventAttendance, members } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { AttendanceRepo } from '../../../src/modules/events/attendanceRepo.ts';
import { AttendanceService } from '../../../src/modules/events/attendanceService.ts';
import { RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { NewEvent } from '../../../src/modules/events/types.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, eventsEnv, FIRST, HOUR, MINUTE, NOW, plus } from '../helpers/eventsEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NAMES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'p', 'r', 't', 'u', 'w', 'z'];

/** ELM: a, b, c, d approved before FIRST, e gone after answering, f approved after FIRST; ABC: z. */
async function setup(overrides: Partial<NewEvent> = {}) {
  const env = await eventsEnv(db);
  const before = plus(FIRST, -10 * DAY);
  const row = (
    id: string,
    allianceId: number,
    status: 'approved' | 'left' | 'pending',
    approvedAt: Date | null,
  ) => ({
    identityId: testIdentity(id),
    allianceId,
    status,
    rank: 'R2' as const,
    approvedAt,
  });
  await db
    .insert(members)
    .values([
      row('a', env.elm.id, 'approved', before),
      row('b', env.elm.id, 'approved', before),
      row('c', env.elm.id, 'approved', before),
      row('d', env.elm.id, 'approved', before),
      row('e', env.elm.id, 'left', before),
      row('f', env.elm.id, 'approved', plus(FIRST, HOUR)),
      row('p', env.elm.id, 'pending', null),
      row('z', env.abc.id, 'approved', before),
    ]);
  const event = await env.seed(overrides);
  const rsvp = new RsvpService(env.bot.deps, env.bot.occurrences);
  const service = new AttendanceService(env.bot.deps, new AttendanceRepo(db));
  await env.run(plus(FIRST, -24 * HOUR));
  const [occurrence] = await env.eventRepo.occurrences(event.id);
  if (!occurrence) throw new Error('no occurrence');
  const ended = plus(FIRST, 2 * HOUR);
  const names = new Map(NAMES.map((n) => [testIdentity(n), n]));
  const marks = async () =>
    (await db.select().from(eventAttendance))
      .map((m) => [names.get(m.identityId) ?? m.identityId, m.present] as const)
      .sort((x, y) => x[0].localeCompare(y[0]));
  const lastAudit = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
  return {
    env,
    event,
    occurrence,
    rsvp,
    service,
    ended,
    marks,
    lastAudit,
    r4: actorOf(4, env.elm.id, 'r4-elm'),
    admin: actorOf(0, null, 'admin', true),
  };
}

describe('AttendanceService', () => {
  it('marks a member of the alliance at an ended occurrence, once per member, without a line in #bot-log', async () => {
    const { env, event, occurrence, service, ended, marks, lastAudit, r4 } = await setup();
    await env.run(plus(FIRST, HOUR));
    const posted = env.posted.length;
    expect(await service.mark(r4, occurrence.id, testIdentity('a'), true, ended)).toEqual({
      occurrenceId: occurrence.id,
      identityId: testIdentity('a'),
      present: true,
      markedBy: testIdentity('r4-elm'),
      markedAt: ended,
    });
    await service.mark(r4, occurrence.id, testIdentity('a'), false, ended);
    await service.mark(r4, occurrence.id, testIdentity('e'), true, ended);
    expect(await marks()).toEqual([
      ['a', false],
      ['e', true],
    ]);
    expect(await lastAudit()).toMatchObject({
      actorId: testIdentity('r4-elm'),
      action: 'event.attendance',
      target: '<@e>',
      details: { event: `🐻 Bear Trap 1 (#${event.id})`, occurrence: FIRST.toISOString(), present: true },
    });
    expect(env.posted).toHaveLength(posted);
  });

  it('marks a member without Discord: stored by identity, the log names them as a portal token, nothing goes to Discord', async () => {
    const { env, service, ended, marks, lastAudit, r4, occurrence } = await setup();
    const portal = await portalPerson(db, 'web-1');
    await env.memberOf(portal, env.elm.id, 'Portal Nick');
    const posted = env.posted.length;
    await service.mark(r4, occurrence.id, portal.id, true, ended);
    expect((await marks()).map(([, present]) => present)).toEqual([true]);
    expect((await db.select().from(eventAttendance))[0]?.identityId).toBe(portal.id);
    expect(await lastAudit()).toMatchObject({ target: `<portal:${portal.id}>` });
    expect(env.gw.dms).toEqual([]);
    expect(env.posted).toHaveLength(posted);
  });

  it('marks after the end only, also before the closing job, and never a cancelled occurrence', async () => {
    const { env, event, occurrence, service, r4 } = await setup();
    await expect(
      service.mark(r4, occurrence.id, testIdentity('a'), true, plus(FIRST, 10 * MINUTE)),
    ).rejects.toThrow(s.markNotEnded);
    // Announced and past its end: the closing comes 30 minutes later.
    await service.mark(r4, occurrence.id, testIdentity('a'), true, plus(FIRST, 30 * MINUTE));
    expect(await env.bot.occurrences.skipNext(event, plus(FIRST, HOUR))).toMatchObject({
      skipped: plus(FIRST, 2 * DAY),
    });
    const cancelled = (await env.eventRepo.occurrences(event.id)).find((o) => o.status === 'skipped');
    await expect(
      service.mark(r4, cancelled?.id ?? 0, testIdentity('a'), true, plus(FIRST, 5 * DAY)),
    ).rejects.toThrow(s.markCancelled);
    // Never announced (the bot was down): nothing took place to mark.
    const unposted = await env.eventRepo.upsertOccurrence(event.id, plus(FIRST, 4 * DAY));
    await expect(
      service.mark(r4, unposted.id, testIdentity('a'), true, plus(FIRST, 5 * DAY)),
    ).rejects.toThrow(s.markNotEnded);
    await expect(service.mark(r4, 9999, testIdentity('a'), true, NOW)).rejects.toThrow(s.occurrenceNotFound);
  });

  it('refuses a member who was not in the alliance when the occurrence started', async () => {
    const { occurrence, service, ended, marks, r4 } = await setup();
    for (const id of ['f', 'p', 'z', 'nobody']) {
      await expect(service.mark(r4, occurrence.id, testIdentity(id), true, ended)).rejects.toThrow(
        s.markNotMember,
      );
    }
    expect(await marks()).toEqual([]);
  });

  it('lets only the managers of the event mark: the R4+ of the alliance, Admins for a state event', async () => {
    const { env, occurrence, service, ended, r4, admin } = await setup();
    await expect(
      service.mark(actorOf(5, env.abc.id, 'r5-abc'), occurrence.id, testIdentity('a'), true, ended),
    ).rejects.toThrow(coreStrings.noPermission);
    const state = await env.seed({ allianceId: null, name: 'State vs State', startsAt: plus(FIRST, HOUR) });
    await env.run(plus(FIRST, -23 * HOUR));
    const [stateOccurrence] = await env.eventRepo.occurrences(state.id);
    const later = plus(FIRST, 3 * HOUR);
    await expect(service.mark(r4, stateOccurrence?.id ?? 0, testIdentity('a'), true, later)).rejects.toThrow(
      coreStrings.noPermission,
    );
    // A state event: the members of every alliance.
    await service.mark(admin, stateOccurrence?.id ?? 0, testIdentity('z'), true, later);
  });

  it('marks from the answers: going present, everyone else absent, replacing the marks, in #bot-log', async () => {
    const { env, event, occurrence, rsvp, service, ended, marks, lastAudit, r4 } = await setup();
    for (const [id, index] of [
      ['a', 0],
      ['b', 1],
      ['c', 2],
      ['e', 0],
      ['z', 0],
    ] as const) {
      await rsvp.answer(testIdentity(id), occurrence.id, index, NOW);
    }
    await service.mark(r4, occurrence.id, testIdentity('d'), true, ended);
    expect(await service.markFromAnswers(r4, occurrence.id, ended)).toEqual({
      present: 2,
      marked: 5,
      kept: 0,
    });
    expect(await marks()).toEqual([
      ['a', true],
      ['b', false],
      ['c', false],
      ['d', false],
      ['e', true],
    ]);
    expect(await lastAudit()).toMatchObject({
      action: 'event.attendance',
      target: `🐻 Bear Trap 1 (#${event.id})`,
      details: { occurrence: FIRST.toISOString(), present: 2, marked: 5, from: 'answers' },
    });
    expect(env.posted.at(-1)).toContain('event.attendance');
  });

  it('marks from the answers the members gone since who answered or were marked, and keeps the marks of who moved', async () => {
    const { env, occurrence, rsvp, service, ended, marks, lastAudit, r4 } = await setup();
    const before = plus(FIRST, -10 * DAY);
    const elm = (id: string) => ({
      identityId: testIdentity(id),
      allianceId: env.elm.id,
      status: 'approved' as const,
      rank: 'R2' as const,
      approvedAt: before,
    });
    await db.insert(members).values([elm('g'), elm('t'), elm('u'), elm('w')]);
    await rsvp.answer(testIdentity('a'), occurrence.id, 0, NOW);
    await rsvp.answer(testIdentity('g'), occurrence.id, 0, NOW);
    await rsvp.answer(testIdentity('t'), occurrence.id, 0, NOW);
    // e left without answering, g after answering; t (who answered) and u were marked, then moved to ABC with w.
    await service.mark(r4, occurrence.id, testIdentity('e'), true, ended);
    await service.mark(r4, occurrence.id, testIdentity('u'), true, ended);
    await service.mark(r4, occurrence.id, testIdentity('t'), false, ended);
    await db
      .update(members)
      .set({ status: 'left' })
      .where(eq(members.identityId, testIdentity('g')));
    await db
      .update(members)
      .set({ allianceId: env.abc.id, rank: 'R1' })
      .where(
        inArray(
          members.identityId,
          ['t', 'u', 'w'].map((n) => testIdentity(n)),
        ),
      );
    // t and u are in ABC now: attendance follows the current alliance, and their marks stay as the staff saved them.
    expect(await service.markFromAnswers(r4, occurrence.id, ended)).toEqual({
      present: 2,
      marked: 6,
      kept: 2,
    });
    expect(await marks()).toEqual([
      ['a', true],
      ['b', false],
      ['c', false],
      ['d', false],
      ['e', false],
      ['g', true],
      ['t', false],
      ['u', true],
    ]);
    expect((await lastAudit())?.details).toMatchObject({ present: 2, marked: 6, kept: 2, from: 'answers' });
  });

  it('keeps the mark of a member who left and came back after the occurrence', async () => {
    const { env, occurrence, rsvp, service, ended, marks, r4 } = await setup();
    await db.insert(members).values({
      identityId: testIdentity('r'),
      allianceId: env.elm.id,
      status: 'approved',
      rank: 'R2',
      approvedAt: plus(FIRST, -10 * DAY),
    });
    await rsvp.answer(testIdentity('r'), occurrence.id, 1, NOW);
    await service.mark(r4, occurrence.id, testIdentity('r'), true, ended);
    // Gone and approved again after the occurrence: not a member when it started any more, the mark stays.
    await db
      .update(members)
      .set({ approvedAt: plus(FIRST, 5 * DAY) })
      .where(eq(members.identityId, testIdentity('r')));
    expect(await service.markFromAnswers(r4, occurrence.id, ended)).toMatchObject({ kept: 1 });
    expect((await marks()).find(([id]) => id === 'r')).toEqual(['r', true]);
  });

  it('refuses to mark from the answers an occurrence posted without answer buttons', async () => {
    const { occurrence, service, ended, marks, r4 } = await setup({ rsvpOptions: [] });
    await expect(service.markFromAnswers(r4, occurrence.id, ended)).rejects.toThrow(s.markNoButtons);
    await service.mark(r4, occurrence.id, testIdentity('a'), true, ended);
    expect(await marks()).toEqual([['a', true]]);
  });
});
