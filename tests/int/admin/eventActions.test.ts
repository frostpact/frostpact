import { desc, isNull } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, events, jobs } from '../../../src/core/db/schema.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type {
  EventCreateBody,
  EventDetail,
  EventSaveResult,
  EventStatusResult,
} from '../../../src/modules/admin/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { NOW, PERSONAS } from '../helpers/adminEnv.ts';
import { at, DAY, eventsSeeded, HOUR } from '../helpers/adminEventsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const json = async <T>(res: Response) => (await res.json()) as T;
const lastAudit = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
/** Bear Trap 2 of ELM in 2 hours: the bot posts it at once (24 h ahead). */
const body = (over: Partial<EventCreateBody> = {}): EventCreateBody => ({
  name: 'Bear Trap 2',
  emoji: '🐻',
  durationMinutes: 30,
  reminderOffsets: [30, 10, 0],
  postAheadHours: 24,
  mentionRole: true,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
  allianceId: null,
  presetKey: 'bear-trap-2',
  startsAt: at(2 * HOUR).toISOString(),
  recurrence: { kind: 'every_n_days', days: 2 },
  ...over,
});
const fieldsOf = (b: EventCreateBody) => ({
  name: b.name,
  emoji: b.emoji,
  durationMinutes: b.durationMinutes,
  reminderOffsets: b.reminderOffsets,
  postAheadHours: b.postAheadHours,
  mentionRole: b.mentionRole,
  rsvpOptions: b.rsvpOptions,
});

describe('POST /api/admin/events', () => {
  it('creates an event of the own alliance with EventService: first occurrence queued, event.create via panel', async () => {
    const e = await eventsSeeded(db);
    const res = await e.send(
      'POST',
      '/api/admin/events',
      await e.signIn('dax'),
      body({ allianceId: String(e.elm.id) }),
    );
    expect(res.status).toBe(200);
    const saved = await json<EventSaveResult>(res);
    expect(saved.message).toBe(
      '✅ 🐻 Bear Trap 2 created in #elm-events. First occurrence: 2026-11-24 17:00 UTC.',
    );
    expect(saved).toMatchObject({
      notes: [],
      announcedKept: null,
      event: {
        allianceId: String(e.elm.id),
        presetKey: 'bear-trap-2',
        recurrence: { kind: 'every_n_days', days: 2 },
        channelName: 'elm-events',
        createdBy: { name: 'Dax' },
      },
    });
    const queued = await db.select().from(jobs).where(isNull(jobs.doneAt));
    expect(queued.map((j) => j.type)).toContain('events.post_occurrence');
    expect(await lastAudit()).toMatchObject({ action: 'event.create', details: { via: 'panel' } });
    expect(e.posted.at(-1)).toContain('via: panel');
    // The bot announces it: the panel acts on Discord at once.
    await e.run(NOW);
    const channel = (await e.setup.channelId('events', e.elm.id)) ?? '';
    const posts = [...e.gw.messages.values()].filter((m) => m.channelId === channel);
    expect(posts.at(-1)?.payload.embeds?.[0]?.toJSON().title).toBe('🐻 Bear Trap 2');
  });

  it('answers the event it created when Discord cannot be read for the names: a retry would create it twice', async () => {
    const e = await eventsSeeded(db);
    const created = async () => (await db.select().from(events)).length;
    const before = await created();
    // No read of the server yet, and Discord down: the members and the channel cannot be read.
    e.gw.listMembers = async () => {
      throw new Error('Discord is down');
    };
    e.gw.getChannel = async () => {
      throw new Error('500 Internal Server Error');
    };
    const res = await e.send(
      'POST',
      '/api/admin/events',
      await e.signIn('dax'),
      body({ allianceId: String(e.elm.id) }),
    );
    expect(res.status).toBe(200);
    const saved = await json<EventSaveResult>(res);
    expect(saved.message).toBe(
      '✅ 🐻 Bear Trap 2 created in #channel. First occurrence: 2026-11-24 17:00 UTC.',
    );
    expect(saved.event).toMatchObject({
      name: 'Bear Trap 2',
      createdBy: { id: testIdentity(PERSONAS.dax.id) },
    });
    expect(await created()).toBe(before + 1);
  });

  it('lets only an Admin create a state event, and an R4 only for the own alliance', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const state = await e.send('POST', '/api/admin/events', dax, body());
    expect(state.status).toBe(403);
    expect(await e.error(state)).toEqual({ code: 'forbidden', message: 'Only Admins manage state events.' });
    const other = await e.send('POST', '/api/admin/events', dax, body({ allianceId: String(e.oak.id) }));
    expect(await e.error(other)).toEqual({
      code: 'forbidden',
      message: 'This event belongs to another alliance.',
    });
    const unknown = await e.send('POST', '/api/admin/events', dax, body({ allianceId: '999' }));
    expect([unknown.status, (await e.error(unknown)).message]).toEqual([404, 'Alliance not found.']);
    const root = await e.send(
      'POST',
      '/api/admin/events',
      await e.signIn('root'),
      body({ name: 'SvS 2', presetKey: 'svs' }),
    );
    expect(root.status).toBe(200);
    expect((await json<EventSaveResult>(root)).event).toMatchObject({
      allianceId: null,
      channelName: 'events',
    });
  });

  it('answers with the rules of EventService, and 400 on a body out of shape', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const elm = String(e.elm.id);
    const refused = async (over: Partial<EventCreateBody>) => {
      const res = await e.send('POST', '/api/admin/events', dax, body({ allianceId: elm, ...over }));
      expect(res.status).toBe(422);
      return (await e.error(res)).message;
    };
    expect(await refused({ emoji: ' ' })).toBe('Pick one emoji (up to 10 characters).');
    expect(await refused({ reminderOffsets: [10, 10] })).toBe(
      'Use up to 5 different reminders, each 0–1440 minutes before the start.',
    );
    expect(await refused({ postAheadHours: 200 })).toBe(
      'Post the announcement 0–168 hours before the start.',
    );
    expect(await refused({ rsvpOptions: ['Yes', 'yes'] })).toBe(
      'Use up to 4 different answers, each 1–80 characters.',
    );
    expect(await refused({ startsAt: at(-HOUR).toISOString() })).toBe(
      'That time has already passed. Pick a future date and time (UTC).',
    );
    expect(await refused({ recurrence: { kind: 'weekly', weekdays: [1] } })).toBe(
      'The first date is a Tue, but the event repeats on Mon. Pick a date on one of those days.',
    );
    expect(await refused({ presetKey: 'svs-2' })).toBe('This event is not in the catalog.');
    // The rule of the wizard: a state preset makes a state event, an alliance preset an alliance one.
    expect(await refused({ presetKey: 'svs' })).toBe(
      'This event of the catalog is for the whole state: choose Whole state.',
    );
    const state = await e.send(
      'POST',
      '/api/admin/events',
      await e.signIn('root'),
      body({ allianceId: null }),
    );
    expect([state.status, (await e.error(state)).message]).toEqual([
      422,
      'This event of the catalog is for one alliance: choose an alliance.',
    ]);
    const long = await e.send(
      'POST',
      '/api/admin/events',
      dax,
      body({ allianceId: elm, name: 'x'.repeat(65) }),
    );
    expect(long.status).toBe(400);
    expect(Object.keys((await json<{ error: { fields: object } }>(long)).error.fields)).toEqual(['name']);
    expect((await db.select().from(events)).map((r) => r.name)).not.toContain('Bear Trap 2');
  });
});

describe('PUT /api/admin/events/:id and the announcement kept', () => {
  it('edits every field of an announced event: the message on Discord is drawn again, its buttons stay', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const created = await json<EventSaveResult>(
      await e.send('POST', '/api/admin/events', dax, body({ allianceId: String(e.elm.id) })),
    );
    await e.run(NOW);
    const edit = {
      ...fieldsOf(body()),
      name: 'Bear Trap B',
      durationMinutes: 45,
      rsvpOptions: ['Going', 'Not going'],
    };
    const res = await e.send('PUT', `/api/admin/events/${created.event.id}`, dax, {
      ...edit,
      schedule: null,
    });
    expect(res.status).toBe(200);
    const saved = await json<EventSaveResult>(res);
    expect(saved.message).toBe('✅ 🐻 Bear Trap B updated. Next occurrence: 2026-11-24 17:00 UTC.');
    expect(saved.event).toMatchObject({
      name: 'Bear Trap B',
      durationMinutes: 45,
      rsvpOptions: ['Going', 'Not going'],
    });
    const [occurrence] = await e.eventRepo.occurrences(Number(created.event.id));
    const message = e.gw.messages.get(occurrence?.messageId ?? '')?.payload;
    expect(message?.embeds?.[0]?.toJSON().title).toBe('🐻 Bear Trap B');
    expect(message?.embeds?.[0]?.toJSON().fields?.map((f) => f.name)).toEqual(['Yes', 'No', 'Maybe']);
    expect(await lastAudit()).toMatchObject({
      action: 'event.edit',
      details: { changed: 'name,duration,answers', via: 'panel' },
    });
  });

  it('moves the schedule, keeps the announcement at the old date and cancels it on request', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const created = await json<EventSaveResult>(
      await e.send('POST', '/api/admin/events', dax, body({ allianceId: String(e.elm.id) })),
    );
    await e.run(NOW);
    const id = created.event.id;
    const res = await e.send('PUT', `/api/admin/events/${id}`, dax, {
      ...fieldsOf(body()),
      schedule: { startsAt: at(DAY).toISOString(), recurrence: { kind: 'once' } },
    });
    const saved = await json<EventSaveResult>(res);
    expect(saved.announcedKept).toMatchObject({ startsAt: at(2 * HOUR).toISOString(), status: 'posted' });
    const kept = saved.announcedKept?.id ?? '';
    const cancel = await e.send('POST', `/api/admin/events/${id}/occurrences/${kept}/cancel`, dax);
    expect(cancel.status).toBe(200);
    expect((await json<ActionResult>(cancel)).message).toBe(
      '⏭️ Skipped 🐻 Bear Trap 2 on 2026-11-24 17:00 UTC. Next occurrence: 2026-11-25 15:00 UTC.',
    );
    expect((await e.eventRepo.getOccurrence(Number(kept)))?.status).toBe('skipped');
    const again = await e.send('POST', `/api/admin/events/${id}/occurrences/${kept}/cancel`, dax);
    expect([again.status, (await e.error(again)).message]).toEqual([
      422,
      'This occurrence is no longer upcoming. Open the event again to see its current schedule.',
    ]);
  });
});

describe('POST pause, resume, skip-next and DELETE', () => {
  it('pauses, resumes, skips and deletes an event of the own alliance, each with its audit row', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const path = `/api/admin/events/${e.bear.id}`;
    const paused = await json<EventStatusResult>(await e.send('POST', `${path}/pause`, dax));
    expect([paused.event.status, paused.message]).toEqual([
      'paused',
      '⏸️ 🐻 Bear Trap 1 paused. An occurrence that was already announced still takes place.',
    ]);
    const twice = await e.send('POST', `${path}/pause`, dax);
    expect([twice.status, (await e.error(twice)).message]).toEqual([422, 'This event is already paused.']);
    const resumed = await json<EventStatusResult>(await e.send('POST', `${path}/resume`, dax));
    expect(resumed.event.status).toBe('active');
    // The pause dropped the occurrence of today at 18:00: resuming makes it again.
    expect(resumed.next?.startsAt).toBe(at(3 * HOUR).toISOString());
    const skipped = await e.send('POST', `${path}/skip-next`, dax);
    expect((await json<ActionResult>(skipped)).message).toBe(
      '⏭️ Skipped 🐻 Bear Trap 1 on 2026-11-24 18:00 UTC. Next occurrence: 2026-11-26 18:00 UTC.',
    );
    expect(await lastAudit()).toMatchObject({ action: 'event.skip', details: { via: 'panel' } });
    const removed = await e.send('DELETE', path, dax);
    expect((await json<ActionResult>(removed)).message).toBe('🗑️ Deleted 🐻 Bear Trap 1.');
    expect((await e.get(path, dax)).status).toBe(404);
    const none = await e.send('POST', `/api/admin/events/${e.canyon.id}/skip-next`, dax);
    expect((await e.error(none)).message).toBe('This event has no upcoming occurrence to skip.');
  });

  it('keeps every change of a state event to the Admins, and the events of another alliance to their staff', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const svs = `/api/admin/events/${e.svs.id}`;
    const changes: [string, string, unknown][] = [
      ['PUT', svs, { ...fieldsOf(body()), schedule: null }],
      ['POST', `${svs}/pause`, {}],
      ['POST', `${svs}/resume`, {}],
      ['POST', `${svs}/skip-next`, {}],
      ['POST', `${svs}/occurrences/${e.svsNext}/cancel`, {}],
      ['DELETE', svs, {}],
    ];
    for (const [method, path, payload] of changes) {
      const res = await e.send(method, path, dax, payload);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await e.error(res)).toEqual({ code: 'forbidden', message: 'Only Admins manage state events.' });
    }
    expect((await e.get(svs, dax)).status).toBe(200);
    expect((await e.eventRepo.getEvent(e.svs.id))?.status).toBe('active');
    expect((await e.send('POST', `${svs}/pause`, await e.signIn('root'))).status).toBe(200);
    const other = await e.send('POST', `/api/admin/events/${e.bear.id}/pause`, await e.signIn('mira'));
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    expect((await e.send('POST', '/api/admin/events/9999/pause', dax)).status).toBe(404);
    expect((await e.send('POST', `/api/admin/events/${e.bear.id}/pause`, dax, { now: true })).status).toBe(
      400,
    );
  });

  it('shows the changes on the event page right after', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    await e.send('POST', `/api/admin/events/${e.bear.id}/skip-next`, dax);
    const detail = await json<EventDetail>(await e.get(`/api/admin/events/${e.bear.id}`, dax));
    expect(detail.recent[0]).toMatchObject({
      occurrence: { startsAt: at(3 * HOUR).toISOString(), status: 'skipped' },
    });
  });
});
