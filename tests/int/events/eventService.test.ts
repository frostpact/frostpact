import { desc, isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, jobs } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { EventService } from '../../../src/modules/events/eventService.ts';
import { RsvpService } from '../../../src/modules/events/rsvpService.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { EventUpdate, NewEvent } from '../../../src/modules/events/types.ts';
import { unix } from '../../../src/modules/structure/duration.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { DAY, eventsEnv, FIRST, HOUR, MINUTE, NOW, plus } from '../helpers/eventsEnv.ts';
import { actorOf, moderatorOf } from '../helpers/structureEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const bearTrap = (allianceId: number | null, overrides: Partial<NewEvent> = {}): NewEvent => ({
  allianceId,
  presetKey: 'bear-trap-1',
  name: 'Bear Trap 1',
  emoji: '🐻',
  recurrence: { kind: 'every_n_days', intervalDays: 2 },
  startsAt: FIRST,
  durationMinutes: 30,
  reminderOffsetsMin: [30, 10, 0],
  postAheadHours: 24,
  mentionRole: true,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
  ...overrides,
});

async function setup() {
  const env = await eventsEnv(db);
  return {
    env,
    service: new EventService(env.bot.deps, env.bot.occurrences),
    admin: actorOf(0, null, 'admin', true),
    r4: actorOf(4, env.elm.id, 'r4-elm'),
    abcR5: actorOf(5, env.abc.id, 'r5-abc'),
    member: actorOf(1, env.elm.id, 'member'),
  };
}

const titleOf = (payload: { embeds?: { toJSON(): { title?: string } }[] } | undefined) =>
  payload?.embeds?.[0]?.toJSON().title;

describe('EventService', () => {
  it('creates an alliance event in its events channel and queues the first occurrence', async () => {
    const { env, service, r4 } = await setup();
    const { event, first } = await service.create(r4, bearTrap(env.elm.id), NOW);
    expect(event).toMatchObject({
      allianceId: env.elm.id,
      channelId: await env.channel('events', env.elm.id),
      createdBy: testIdentity('r4-elm'),
      status: 'active',
    });
    expect(first).toMatchObject({ startsAt: FIRST, status: 'scheduled' });
    const queued = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(queued.map((j) => j.type).sort()).toEqual([
      'events.cleanup',
      'events.post_occurrence',
      'events.remind',
      'events.remind',
      'events.remind',
    ]);
    expect(env.posted.some((t) => t.includes('event.create'))).toBe(true);
  });

  it('lets only the right people create events', async () => {
    const { env, service, admin, r4, abcR5, member } = await setup();
    await expect(service.create(abcR5, bearTrap(env.elm.id), NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.create(member, bearTrap(env.elm.id), NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.create(r4, bearTrap(null), NOW)).rejects.toThrow(coreStrings.noPermission);
    for (const allianceId of [null, env.elm.id]) {
      await expect(service.create(moderatorOf(), bearTrap(allianceId), NOW)).rejects.toThrow(
        coreStrings.noPermission,
      );
    }
    const { event } = await service.create(
      admin,
      bearTrap(null, { presetKey: 'svs', name: 'State vs State' }),
      NOW,
    );
    expect(event.channelId).toBe(await env.channel('events', null));
    await expect(
      service.create(r4, bearTrap(env.elm.id, { startsAt: plus(NOW, -MINUTE) }), NOW),
    ).rejects.toThrow(s.startInPast);
  });

  it('lists the events each person may manage', async () => {
    const { env, service, admin, r4, abcR5 } = await setup();
    await service.create(admin, bearTrap(null, { name: 'State vs State' }), NOW);
    await service.create(r4, bearTrap(env.elm.id), NOW);
    await service.create(abcR5, bearTrap(env.abc.id, { name: 'ABC trap' }), NOW);
    expect((await service.list(r4, env.elm.id, NOW)).map((x) => x.event.name)).toEqual(['Bear Trap 1']);
    const all = await service.list(admin, 'all', NOW);
    expect(all.map((x) => [x.event.name, x.allianceTag])).toEqual([
      ['State vs State', null],
      ['Bear Trap 1', 'ELM'],
      ['ABC trap', 'ABC'],
    ]);
    expect(all[1]?.next?.startsAt).toEqual(FIRST);
    await expect(service.list(r4, 'all', NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.list(r4, null, NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.list(abcR5, env.elm.id, NOW)).rejects.toThrow(coreStrings.noPermission);
  });

  it('moves the occurrences not announced yet when the schedule changes, and keeps the announced one', async () => {
    const { env, service, r4 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    const every3 = { kind: 'every_n_days', intervalDays: 3 } as const;
    const moved = await service.updateSchedule(
      r4,
      event.id,
      { startsAt: plus(FIRST, HOUR), recurrence: every3, mentionRole: false },
      NOW,
    );
    expect(moved.announced).toBeNull();
    expect(moved.summary.next?.startsAt).toEqual(plus(FIRST, HOUR));
    expect(moved.summary.event).toMatchObject({ recurrence: every3, mentionRole: false });
    expect((await env.eventRepo.occurrences(event.id)).map((o) => o.startsAt)).toEqual([plus(FIRST, HOUR)]);
    // The new occurrence is announced; the jobs of the old one do nothing.
    await env.run(plus(FIRST, -23 * HOUR));
    expect(env.posts(await env.channel('events', env.elm.id))).toHaveLength(1);
    const again = await service.updateSchedule(
      r4,
      event.id,
      { startsAt: plus(FIRST, 2 * HOUR), recurrence: every3, mentionRole: false },
      plus(FIRST, -23 * HOUR),
    );
    expect(again.announced?.startsAt).toEqual(plus(FIRST, HOUR));
    expect((await env.eventRepo.occurrences(event.id)).map((o) => [o.startsAt, o.status])).toEqual([
      [plus(FIRST, HOUR), 'posted'],
      [plus(FIRST, 2 * HOUR), 'scheduled'],
    ]);
  });

  it('pauses without new occurrences and resumes from the next date', async () => {
    const { env, service, r4 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    expect((await service.pause(r4, event.id)).status).toBe('paused');
    expect(await env.eventRepo.occurrences(event.id)).toEqual([]);
    await expect(service.pause(r4, event.id)).rejects.toThrow(s.alreadyPaused);
    await env.run(plus(FIRST, 2 * HOUR));
    expect(env.posts(await env.channel('events', env.elm.id))).toEqual([]);
    const { next } = await service.resume(r4, event.id, plus(FIRST, 2 * HOUR));
    expect(next?.startsAt).toEqual(plus(FIRST, 2 * DAY));
    await expect(service.resume(r4, event.id)).rejects.toThrow(s.notPaused);
  });

  it('skips exactly one occurrence', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    const result = await service.skipNext(r4, event.id, NOW);
    expect(result.skipped).toEqual(FIRST);
    expect(result.next?.startsAt).toEqual(plus(FIRST, 2 * DAY));
    for (const day of [0, 2, 4]) {
      const start = plus(FIRST, day * DAY);
      await env.run(plus(start, -24 * HOUR));
      await env.run(plus(start, HOUR));
    }
    expect(env.posts(channelId).map((p) => titleOf(p.payload))).toEqual([
      s.endedTitle('🐻 Bear Trap 1'),
      s.endedTitle('🐻 Bear Trap 1'),
    ]);
    expect((await env.eventRepo.occurrences(event.id)).map((o) => o.status)).toEqual([
      'skipped',
      'done',
      'done',
      'scheduled',
    ]);
  });

  it('deletes an event: the announcement says Cancelled and its jobs do nothing', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    await env.run(plus(FIRST, -30 * MINUTE));
    await service.remove(r4, event.id, plus(FIRST, -30 * MINUTE));
    const posts = env.posts(channelId);
    expect(posts).toHaveLength(1);
    expect(titleOf(posts[0]?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
    expect(await env.eventRepo.getEvent(event.id)).toBeNull();
    await env.run(plus(FIRST, 2 * HOUR));
    expect(env.posts(channelId)).toHaveLength(1);
    expect(env.posted.some((t) => t.includes('event.delete'))).toBe(true);
  });

  it('deletes an event after an occurrence ended and before its closing: the announcement says Ended', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    // Ended at FIRST + 30 min; its closing runs 30 minutes later.
    await env.run(plus(FIRST, 31 * MINUTE));
    await service.remove(r4, event.id, plus(FIRST, 40 * MINUTE));
    const posts = env.posts(channelId);
    expect(posts).toHaveLength(1);
    expect(titleOf(posts[0]?.payload)).toBe(s.endedTitle('🐻 Bear Trap 1'));
    // Its attendance goes with the event: no Attendance button that leads nowhere.
    expect(customIdsOf(posts[0]?.payload)).toEqual([]);
    await env.run(plus(FIRST, 2 * HOUR));
    expect(env.posts(channelId)).toHaveLength(1);
  });

  it('deletes an event while an occurrence is on: the announcement says Cancelled', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    await service.remove(r4, event.id, plus(FIRST, 29 * MINUTE));
    expect(titleOf(env.posts(channelId)[0]?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
  });

  it('refuses to manage the events of another alliance', async () => {
    const { env, service, r4, abcR5 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await expect(service.pause(abcR5, event.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.summary(abcR5, event.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.skipNext(r4, 9999, NOW)).rejects.toThrow(s.eventNotFound);
  });

  it('cancels the announced occurrence after Edit moved the event earlier, and only that one', async () => {
    const { env, service, r4, abcR5 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    const announcedAt = plus(FIRST, -23 * HOUR);
    await env.run(plus(FIRST, -24 * HOUR));
    // Edit moves the event from 18:00 to 12:00 of the same day: the 18:00 announcement stays.
    const earlier = plus(FIRST, -6 * HOUR);
    const edited = await service.updateSchedule(
      r4,
      event.id,
      { startsAt: earlier, recurrence: event.recurrence, mentionRole: true },
      announcedAt,
    );
    const stale = edited.announced;
    expect(stale?.startsAt).toEqual(FIRST);
    const other = await service.create(r4, bearTrap(env.elm.id, { startsAt: plus(FIRST, DAY) }), NOW);
    await expect(service.cancelOccurrence(r4, event.id, other.first.id, announcedAt)).rejects.toThrow(
      s.occurrenceGone,
    );
    await expect(service.cancelOccurrence(abcR5, event.id, stale?.id ?? 0, announcedAt)).rejects.toThrow(
      coreStrings.noPermission,
    );
    const result = await service.cancelOccurrence(r4, event.id, stale?.id ?? 0, announcedAt);
    expect(result.skipped).toEqual(FIRST);
    expect(result.next?.startsAt).toEqual(earlier);
    expect(titleOf(env.posts(channelId)[0]?.payload)).toBe(s.cancelledTitle('🐻 Bear Trap 1'));
    expect(
      (await env.eventRepo.occurrences(event.id)).map((o) => [o.startsAt.toISOString(), o.status]),
    ).toEqual([
      [earlier.toISOString(), 'scheduled'],
      [FIRST.toISOString(), 'skipped'],
      [plus(earlier, 2 * DAY).toISOString(), 'scheduled'],
    ]);
    await expect(service.cancelOccurrence(r4, event.id, stale?.id ?? 0, announcedAt)).rejects.toThrow(
      s.occurrenceGone,
    );
    expect(env.posted.some((m) => m.includes('event.skip'))).toBe(true);
  });

  it('refuses to cancel an occurrence that has already started', async () => {
    const { env, service, r4 } = await setup();
    const { event, first } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await expect(service.cancelOccurrence(r4, event.id, first.id, plus(FIRST, MINUTE))).rejects.toThrow(
      s.occurrenceGone,
    );
    await expect(service.cancelOccurrence(r4, event.id, first.id, FIRST)).rejects.toThrow(s.occurrenceGone);
  });
});

describe('EventService.update', () => {
  const edit = (over: Partial<EventUpdate> = {}): EventUpdate => ({
    name: 'Bear Trap 1',
    emoji: '🐻',
    durationMinutes: 30,
    reminderOffsetsMin: [30, 10, 0],
    postAheadHours: 24,
    mentionRole: true,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    schedule: null,
    ...over,
  });
  /** The jobs still waiting for an occurrence: [type, run_at, reminder offset]. */
  const pendingOf = async (occurrenceId: number) =>
    (await db.select().from(jobs).where(isNull(jobs.doneAt)))
      .filter((j) => (j.payload as { occurrenceId?: number }).occurrenceId === occurrenceId)
      .map((j) => [j.type, j.runAt.toISOString(), (j.payload as { offset?: number }).offset ?? null])
      .sort((a, b) => String(a).localeCompare(String(b)));
  const fieldsOf = (payload: { embeds?: { toJSON(): { fields?: { name: string; value: string }[] } }[] }) =>
    payload.embeds?.[0]?.toJSON().fields?.map((f) => [f.name, f.value]);

  it('redraws an announcement at once, keeps its answer buttons and moves its closing to the new end', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    const [posted] = await env.eventRepo.occurrences(event.id);
    if (!posted) throw new Error('not announced');
    await new RsvpService(env.bot.deps, env.bot.occurrences).answer(testIdentity('a'), posted.id, 2, NOW);
    const { summary, announced } = await service.update(
      r4,
      event.id,
      edit({ name: 'Bear Trap A', emoji: '🧸', durationMinutes: 45, rsvpOptions: ['Going', 'Not going'] }),
      plus(FIRST, -2 * HOUR),
    );
    expect(announced).toBeNull();
    expect(summary.event).toMatchObject({
      name: 'Bear Trap A',
      durationMinutes: 45,
      rsvpOptions: ['Going', 'Not going'],
    });
    const message = env.posts(channelId)[0]?.payload;
    expect(titleOf(message)).toBe('🧸 Bear Trap A');
    expect(message?.embeds?.[0]?.toJSON().description).toContain(s.announcementDuration(45));
    // The buttons of the message stay: Maybe keeps its answer.
    expect(message && fieldsOf(message)).toEqual([
      ['Yes', '0'],
      ['No', '0'],
      ['Maybe', '1'],
    ]);
    expect(customIdsOf(message)).toHaveLength(4);
    expect(await pendingOf(posted.id)).toContainEqual([
      'events.cleanup',
      plus(FIRST, 75 * MINUTE).toISOString(),
      null,
    ]);
    expect((await env.eventRepo.occurrences(event.id)).map((o) => o.status)).toEqual(['posted']);
    await env.run(plus(FIRST, 60 * MINUTE));
    expect((await env.eventRepo.occurrences(event.id)).map((o) => o.status)).toEqual(['posted']);
    await env.run(plus(FIRST, 75 * MINUTE));
    const [done, next] = await env.eventRepo.occurrences(event.id);
    expect([done?.status, next?.status]).toEqual(['done', 'scheduled']);
    // The next announcement has the new answers.
    await env.run(plus(next?.startsAt ?? FIRST, -24 * HOUR));
    const second = env.posts(channelId).at(-1)?.payload;
    expect(second && fieldsOf(second)?.map(([name]) => name)).toEqual(['Going', 'Not going']);
    expect(customIdsOf(second)).toHaveLength(3);
  });

  it('queues the new reminders still ahead of an announcement; a removed one does not run', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    const [posted] = await env.eventRepo.occurrences(event.id);
    await service.update(r4, event.id, edit({ reminderOffsetsMin: [30, 60] }), plus(FIRST, -2 * HOUR));
    expect(await pendingOf(posted?.id ?? 0)).toContainEqual([
      'events.remind',
      plus(FIRST, -60 * MINUTE).toISOString(),
      60,
    ]);
    for (const offset of [60, 30, 10, 0]) await env.run(plus(FIRST, -offset * MINUTE));
    const soon = s.reminderSoon('🐻 Bear Trap 1', unix(FIRST));
    expect(env.posts(channelId).map((p) => p.payload.content?.split('\n')[0])).toEqual([
      undefined,
      soon,
      soon,
    ]);
  });

  it('makes the next occurrence again with the new values when none is announced yet', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event, first } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await service.update(
      r4,
      event.id,
      edit({ durationMinutes: 60, reminderOffsetsMin: [15], postAheadHours: 2 }),
      NOW,
    );
    const [next, ...others] = await env.eventRepo.occurrences(event.id);
    expect(others).toEqual([]);
    expect(next).toMatchObject({ startsAt: FIRST, status: 'scheduled' });
    expect(next?.id).not.toBe(first.id);
    expect(await pendingOf(next?.id ?? 0)).toEqual([
      ['events.cleanup', plus(FIRST, 90 * MINUTE).toISOString(), null],
      ['events.post_occurrence', plus(FIRST, -2 * HOUR).toISOString(), null],
      ['events.remind', plus(FIRST, -15 * MINUTE).toISOString(), 15],
    ]);
    // The jobs of the occurrence made before the edit are gone with it.
    expect(await pendingOf(first.id)).toEqual([]);
    await env.run(plus(FIRST, -24 * HOUR));
    expect(env.posts(channelId)).toEqual([]);
    await env.run(plus(FIRST, -2 * HOUR));
    expect(env.posts(channelId)).toHaveLength(1);
  });

  it('leaves no job behind for the occurrences an edit or a pause takes away', async () => {
    const { env, service, r4 } = await setup();
    const { event, first } = await service.create(r4, bearTrap(env.elm.id), NOW);
    expect(await pendingOf(first.id)).toHaveLength(5);
    await service.update(r4, event.id, edit({ reminderOffsetsMin: [60] }), NOW);
    expect(await pendingOf(first.id)).toEqual([]);
    const [next] = await env.eventRepo.occurrences(event.id);
    expect((await pendingOf(next?.id ?? 0)).map(([type]) => type)).toEqual([
      'events.cleanup',
      'events.post_occurrence',
      'events.remind',
    ]);
    await service.pause(r4, event.id);
    expect(await pendingOf(next?.id ?? 0)).toEqual([]);
    expect(await db.select().from(jobs).where(isNull(jobs.doneAt))).toEqual([]);
  });

  it('with a new schedule keeps the announcement at another date, returns it and redraws it', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    // From Tuesday every 2 days to Wednesdays.
    const wednesday = plus(FIRST, DAY);
    const { summary, announced } = await service.update(
      r4,
      event.id,
      edit({
        name: 'Bear Trap W',
        schedule: { startsAt: wednesday, recurrence: { kind: 'weekly', weekdays: [3] } },
      }),
      plus(FIRST, -23 * HOUR),
    );
    expect(announced?.startsAt).toEqual(FIRST);
    expect(summary.event).toMatchObject({
      recurrence: { kind: 'weekly', weekdays: [3] },
      anchorAt: wednesday,
    });
    expect((await env.eventRepo.occurrences(event.id)).map((o) => [o.startsAt, o.status])).toEqual([
      [FIRST, 'posted'],
      [wednesday, 'scheduled'],
    ]);
    expect(titleOf(env.posts(channelId)[0]?.payload)).toBe('🐻 Bear Trap W');
  });

  /** The occurrences of an event as [start, status], oldest first. */
  const seriesOf = async (env: Awaited<ReturnType<typeof setup>>['env'], eventId: number) =>
    (await env.eventRepo.occurrences(eventId)).map((o) => [o.startsAt.toISOString(), o.status]);
  const iso = (ms: number) => plus(FIRST, ms).toISOString();

  it('keeps the series going when the duration grows right after an occurrence closed', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    await env.run(plus(FIRST, 60 * MINUTE));
    expect(await seriesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'scheduled'],
    ]);
    // With 120 minutes the closed occurrence would still be in progress: the next one must stay.
    await service.update(r4, event.id, edit({ durationMinutes: 120 }), plus(FIRST, 65 * MINUTE));
    expect(await seriesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'scheduled'],
    ]);
    await env.run(plus(FIRST, DAY));
    expect(env.posts(channelId)).toHaveLength(2);
    expect(await seriesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'posted'],
    ]);
  });

  it('makes the next occurrence again for a series left with closed occurrences only', async () => {
    const { env, service, r4 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    await env.run(plus(FIRST, 60 * MINUTE));
    // A series stalled by an earlier bot: nothing open is left, only the closed occurrence.
    await env.eventRepo.deleteScheduled(event.id);
    await service.update(r4, event.id, edit({ durationMinutes: 120 }), plus(FIRST, 65 * MINUTE));
    expect(await seriesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'scheduled'],
    ]);
  });

  it('keeps the next occurrence the closing job made when an edit lands before the close is written', async () => {
    const { env, service, r4 } = await setup();
    const channelId = await env.channel('events', env.elm.id);
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    const closing = plus(FIRST, 60 * MINUTE);
    // The closing job has made the next occurrence and is drawing Ended: the panel edit lands now.
    const editMessage = env.gw.editMessage.bind(env.gw);
    let beforeEdit: unknown[] | null = null;
    env.gw.editMessage = async (channel, id, payload) => {
      if (beforeEdit === null) {
        beforeEdit = await seriesOf(env, event.id);
        await service.update(r4, event.id, edit({ name: 'Renamed' }), closing);
      }
      return editMessage(channel, id, payload);
    };
    await env.run(closing);
    expect(beforeEdit).toEqual([
      [iso(0), 'posted'],
      [iso(2 * DAY), 'scheduled'],
    ]);
    expect(await seriesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'scheduled'],
    ]);
    await env.run(plus(FIRST, DAY));
    expect(titleOf(env.posts(channelId).at(-1)?.payload)).toBe('🐻 Renamed');
    expect((await seriesOf(env, event.id)).at(-1)).toEqual([iso(2 * DAY), 'posted']);
  });

  it('never opens a second occurrence while an announcement is still open after its end', async () => {
    const { env, service, r4 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await env.run(plus(FIRST, -24 * HOUR));
    // Ended at FIRST + 30 min, closed by its job at FIRST + 60 min: the next one is made then.
    await service.update(r4, event.id, edit({ name: 'Renamed' }), plus(FIRST, 40 * MINUTE));
    expect(await seriesOf(env, event.id)).toEqual([[iso(0), 'posted']]);
    await env.run(plus(FIRST, 60 * MINUTE));
    expect(await seriesOf(env, event.id)).toEqual([
      [iso(0), 'done'],
      [iso(2 * DAY), 'scheduled'],
    ]);
  });

  it('checks every field and the schedule before it changes anything', async () => {
    const { env, service, r4 } = await setup();
    const { event, first } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await expect(service.update(r4, event.id, edit({ emoji: ' ' }), NOW)).rejects.toThrow(s.invalidEmoji);
    await expect(service.update(r4, event.id, edit({ rsvpOptions: ['Yes', 'YES'] }), NOW)).rejects.toThrow(
      s.invalidOptions,
    );
    const once = { kind: 'once' } as const;
    await expect(
      service.update(
        r4,
        event.id,
        edit({ schedule: { startsAt: plus(NOW, -MINUTE), recurrence: once } }),
        NOW,
      ),
    ).rejects.toThrow(s.startInPast);
    await expect(
      service.update(
        r4,
        event.id,
        edit({ schedule: { startsAt: FIRST, recurrence: { kind: 'weekly', weekdays: [1] } } }),
        NOW,
      ),
    ).rejects.toThrow(s.firstDayNotInWeekdays('Tue', 'Mon'));
    expect(await env.eventRepo.getEvent(event.id)).toEqual(event);
    expect((await env.eventRepo.occurrences(event.id)).map((o) => o.id)).toEqual([first.id]);
  });

  it('gives a paused event no new occurrence, and lets only the managers of the event edit it', async () => {
    const { env, service, admin, r4, abcR5 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    await service.pause(r4, event.id);
    await service.update(r4, event.id, edit({ name: 'Paused trap' }), NOW);
    expect(await env.eventRepo.occurrences(event.id)).toEqual([]);
    await expect(service.update(abcR5, event.id, edit(), NOW)).rejects.toThrow(coreStrings.noPermission);
    const state = await service.create(admin, bearTrap(null, { name: 'State vs State' }), NOW);
    await expect(service.update(r4, state.event.id, edit(), NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(service.update(r4, 9999, edit(), NOW)).rejects.toThrow(s.eventNotFound);
  });

  it('writes event.edit in #bot-log with the fields it changed', async () => {
    const { env, service, r4 } = await setup();
    const { event } = await service.create(r4, bearTrap(env.elm.id), NOW);
    const last = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
    await service.update(r4, event.id, edit({ name: 'Trap', durationMinutes: 40, rsvpOptions: [] }), NOW);
    expect(await last()).toMatchObject({
      action: 'event.edit',
      target: `🐻 Trap (#${event.id})`,
      details: { changed: 'name,duration,answers', mention: true },
    });
    await service.update(
      r4,
      event.id,
      edit({
        name: 'Trap',
        durationMinutes: 40,
        rsvpOptions: [],
        mentionRole: false,
        schedule: { startsAt: FIRST, recurrence: { kind: 'once' } },
      }),
      NOW,
    );
    expect((await last())?.details).toEqual({
      changed: 'mention,schedule',
      first: FIRST.toISOString(),
      repeats: s.recurrenceOnce,
      mention: false,
    });
    expect(env.posted.at(-1)).toContain('event.edit');
  });
});
