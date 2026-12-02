import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, members } from '../../../src/core/db/schema.ts';
import { AttendanceRepo } from '../../../src/modules/events/attendanceRepo.ts';
import { AttendanceService } from '../../../src/modules/events/attendanceService.ts';
import { EventService, fieldsOf } from '../../../src/modules/events/eventService.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, eventsEnv, FIRST, HOUR, NOW, plus } from '../helpers/eventsEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const admin = actorOf(0, null, 'admin', true);
const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);
const CHANGES = ['event.create', 'event.edit', 'event.skip', 'event.skip', 'event.pause', 'event.resume'];

/** An event created, edited, skipped, cancelled, paused and resumed by an Admin, with the same service as /event. */
async function lifeOf(scope: 'alliance' | 'state') {
  const env = await eventsEnv(db);
  const service = new EventService(env.bot.deps, env.bot.occurrences);
  const { event } = await service.create(
    admin,
    {
      allianceId: scope === 'state' ? null : env.elm.id,
      presetKey: null,
      name: 'Bear Trap',
      emoji: '🐻',
      recurrence: { kind: 'every_n_days', intervalDays: 2 },
      startsAt: FIRST,
      durationMinutes: 30,
      reminderOffsetsMin: [10],
      postAheadHours: 24,
      mentionRole: false,
      rsvpOptions: ['Yes', 'No'],
    },
    NOW,
  );
  await service.update(admin, event.id, { ...fieldsOf(event), name: 'Bear Trap 2', schedule: null }, NOW);
  await service.skipNext(admin, event.id, NOW);
  const [next] = await env.eventRepo.upcoming(event.id, NOW);
  if (!next) throw new Error('no next occurrence');
  await service.cancelOccurrence(admin, event.id, next.id, NOW);
  await service.pause(admin, event.id);
  await service.resume(admin, event.id, NOW);
  return { env, service, event };
}

/** An event row is its event's alliance; a state event's row is the Admins'. */
describe('the alliance of the log rows of the events module', () => {
  it('gives every change to an alliance event and every mark of its attendance the alliance of the event', async () => {
    const { env, service, event } = await lifeOf('alliance');
    await db.insert(members).values({
      identityId: testIdentity('a'),
      allianceId: env.elm.id,
      status: 'approved',
      rank: 'R2',
      approvedAt: plus(FIRST, -10 * DAY),
    });
    const attendance = new AttendanceService(env.bot.deps, new AttendanceRepo(db));
    const first = (await env.eventRepo.occurrences(event.id)).find(
      (o) => o.startsAt.getTime() > NOW.getTime(),
    );
    if (!first) throw new Error('no occurrence');
    await env.eventRepo.closeOccurrence(first.id, 'done');
    await attendance.mark(admin, first.id, testIdentity('a'), true, plus(first.startsAt, HOUR));
    await attendance.markFromAnswers(admin, first.id, plus(first.startsAt, HOUR));
    await service.remove(admin, event.id);
    expect(await rows()).toEqual(
      [...CHANGES, 'event.attendance', 'event.attendance', 'event.delete'].map((a) => [a, env.elm.id]),
    );
  });

  it('gives no alliance to the rows of a state event: they are the Admins’', async () => {
    const { service, event } = await lifeOf('state');
    await service.remove(admin, event.id);
    expect(await rows()).toEqual([...CHANGES, 'event.delete'].map((a) => [a, null]));
  });
});
