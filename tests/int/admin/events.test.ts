import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { eventAttendance, eventOccurrences } from '../../../src/core/db/schema.ts';
import type {
  EventDetail,
  EventPresetsList,
  EventsList,
  OccurrencesPage,
  Overview,
} from '../../../src/modules/admin/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { NOW } from '../helpers/adminEnv.ts';
import { at, DAY, eventsSeeded, HOUR, ID } from '../helpers/adminEventsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const json = async <T>(res: Response) => (await res.json()) as T;
const iso = (ms: number) => at(ms).toISOString();
const noState = { ok: false, reason: 'Only Admins manage state events.' };

describe('GET /api/admin/events', () => {
  it('lists the events of an R4 and the state events, active first by the next start, with what each may do', async () => {
    const e = await eventsSeeded(db);
    const res = await e.get('/api/admin/events', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const { events } = await json<EventsList>(res);
    expect(events.map((i) => [i.event.name, i.event.status, i.alliance?.tag ?? null, i.manage])).toEqual([
      ['Bear Trap 1', 'active', 'ELM', { ok: true }],
      ['SvS', 'active', null, noState],
      ['Canyon Clash', 'paused', 'ELM', { ok: true }],
    ]);
    const [bear, svs, canyon] = events;
    expect(bear?.event).toMatchObject({
      recurrence: { kind: 'every_n_days', days: 2 },
      reminderOffsets: [30, 10, 0],
      channelName: 'elm-events',
      createdBy: { id: testIdentity(ID.vik), name: 'Vik' },
    });
    // The row of today, then the dates the recurrence gives until the end of the 7 days (from 00:00 UTC).
    expect(bear?.upcoming.map((o) => [o.startsAt, o.status, o.id === null])).toEqual([
      [iso(3 * HOUR), 'scheduled', false],
      [iso(2 * DAY + 3 * HOUR), 'projected', true],
      [iso(4 * DAY + 3 * HOUR), 'projected', true],
      [iso(6 * DAY + 3 * HOUR), 'projected', true],
    ]);
    expect(bear?.next).toMatchObject({ id: String(e.bearNext), options: ['Yes', 'No', 'Maybe'] });
    expect(bear?.nextCounts).toEqual({ going: 0, maybe: 0, notgoing: 0, noanswer: 4 });
    // A state event counts the members of every alliance, as its occurrence page shows them.
    expect(svs?.nextCounts).toEqual({ going: 0, maybe: 0, notgoing: 0, noanswer: 6 });
    expect([canyon?.next, canyon?.upcoming]).toEqual([null, []]);
  });

  it('filters the state events, an alliance or a status, within the scope of the staff member', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const names = async (query: string, cookie = dax) =>
      (await json<EventsList>(await e.get(`/api/admin/events${query}`, cookie))).events.map(
        (i) => i.event.name,
      );
    expect(await names('?alliance=state')).toEqual(['SvS']);
    expect(await names('?status=paused')).toEqual(['Canyon Clash']);
    expect(await names(`?alliance=${e.elm.id}&status=active`)).toEqual(['Bear Trap 1']);
    const other = await e.get(`/api/admin/events?alliance=${e.oak.id}`, dax);
    expect(other.status).toBe(403);
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    expect((await e.get('/api/admin/events?alliance=999', dax)).status).toBe(404);
    expect((await e.get('/api/admin/events?alliance=ELM', dax)).status).toBe(400);
    const root = await e.signIn('root');
    expect(await names('', root)).toEqual(['Bear Trap 1', 'Oakwood Trap', 'SvS', 'Canyon Clash']);
    expect(await names(`?alliance=${e.oak.id}`, root)).toEqual(['Oakwood Trap']);
    const all = await json<EventsList>(await e.get('/api/admin/events', root));
    expect(all.events.every((i) => i.manage.ok)).toBe(true);
  });

  it('answers 404 while the events module is off', async () => {
    const e = await eventsSeeded(db, {
      modules: {
        events: false,
        giftcodes: true,
        giftcodeRedeem: true,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    const dax = await e.signIn('dax');
    for (const path of ['/api/admin/events', '/api/admin/event-presets', `/api/admin/events/${e.bear.id}`]) {
      const res = await e.get(path, dax);
      expect(res.status, path).toBe(404);
      expect(await e.error(res)).toEqual({
        code: 'not_found',
        message: 'This part of the bot is turned off.',
      });
    }
  });
});

describe('a series without a queued occurrence', () => {
  it('is flagged in the list, on its page and in the Needs attention of the staff who can fix it', async () => {
    const e = await eventsSeeded(db);
    // The next Bear Trap is gone (the case of a series with no row left): the dates of the recurrence would hide it.
    await db.delete(eventOccurrences).where(eq(eventOccurrences.id, e.bearNext));
    await db.delete(eventOccurrences).where(eq(eventOccurrences.id, e.oakNext));
    const dax = await e.signIn('dax');
    const list = await json<EventsList>(await e.get('/api/admin/events', dax));
    expect(list.events.map((i) => [i.event.name, i.stalled])).toEqual([
      ['Bear Trap 1', true],
      ['SvS', false],
      ['Canyon Clash', false],
    ]);
    expect((await json<EventDetail>(await e.get(`/api/admin/events/${e.bear.id}`, dax))).stalled).toBe(true);
    expect((await json<EventDetail>(await e.get(`/api/admin/events/${e.svs.id}`, dax))).stalled).toBe(false);
    const overview = await json<Overview>(await e.get('/api/admin/overview', dax));
    expect(overview.stalledEvents).toEqual([
      { id: String(e.bear.id), name: 'Bear Trap 1', emoji: '🐻', allianceId: String(e.elm.id) },
    ]);
    // A series that ended (Oakwood Trap, once) is not stalled; OAK's staff has nothing of ELM to fix.
    const mira = await json<Overview>(await e.get('/api/admin/overview', await e.signIn('mira')));
    expect(mira.stalledEvents).toEqual([]);
  });
});

describe('GET /api/admin/event-presets', () => {
  it('offers the custom event and the alliance presets to an R4, the state ones to the Admin too', async () => {
    const e = await eventsSeeded(db);
    const keys = async (persona: 'dax' | 'root') =>
      (
        await json<EventPresetsList>(await e.get('/api/admin/event-presets', await e.signIn(persona)))
      ).presets.map((p) => [p.key, p.scope]);
    expect(await keys('dax')).toEqual([
      [null, 'alliance'],
      ['bear-trap-1', 'alliance'],
      ['bear-trap-2', 'alliance'],
      ['crazy-joe', 'alliance'],
      ['foundry-battle', 'alliance'],
      ['canyon-clash', 'alliance'],
      ['alliance-championship', 'alliance'],
    ]);
    expect((await keys('root')).slice(0, 2)).toEqual([
      [null, 'alliance'],
      [null, 'state'],
    ]);
    expect(await keys('root')).toContainEqual(['svs', 'state']);
    const { presets } = await json<EventPresetsList>(
      await e.get('/api/admin/event-presets', await e.signIn('dax')),
    );
    expect(presets[0]).toEqual({
      key: null,
      name: 'Custom event',
      emoji: '📅',
      description: 'Your own event: you choose the name and the duration',
      scope: 'alliance',
      recurrence: { kind: 'once' },
      durationMinutes: 30,
      reminderOffsets: [30, 10, 0],
      postAheadHours: 24,
      rsvpOptions: ['Yes', 'No', 'Maybe'],
    });
    expect(presets.find((p) => p.key === 'crazy-joe')?.recurrence).toEqual({
      kind: 'weekly',
      weekdays: [2, 4],
    });
    expect(presets.find((p) => p.key === 'alliance-championship')?.recurrence).toEqual({
      kind: 'weekly',
      weekdays: null,
    });
  });
});

describe('GET /api/admin/events/:id and its occurrences', () => {
  it('shows an event with its next occurrences and the last ended ones, with answers and marks', async () => {
    const e = await eventsSeeded(db);
    const last = e.bearDone[2] ?? 0;
    await db.insert(eventAttendance).values({
      occurrenceId: last,
      identityId: testIdentity(ID.ana),
      present: true,
      markedBy: testIdentity(ID.dax),
      markedAt: NOW,
    });
    const res = await e.get(`/api/admin/events/${e.bear.id}`, await e.signIn('dax'));
    expect(res.status).toBe(200);
    const detail = await json<EventDetail>(res);
    expect(detail.manage).toEqual({ ok: true });
    expect(detail.ended).toBe(3);
    // The open row, then the dates of the next 14 days.
    expect(detail.upcoming.map((o) => [o.startsAt, o.status])).toEqual([
      [iso(3 * HOUR), 'scheduled'],
      ...[2, 4, 6, 8, 10, 12].map((d) => [iso(d * DAY + 3 * HOUR), 'projected']),
    ]);
    expect(detail.recent.map((r) => [r.occurrence.startsAt, r.counts, r.marked, r.present])).toEqual([
      [iso(-2 * DAY + 3 * HOUR), { going: 1, maybe: 0, notgoing: 1, noanswer: 2 }, true, 1],
      [iso(-4 * DAY + 3 * HOUR), { going: 0, maybe: 0, notgoing: 0, noanswer: 4 }, false, 0],
      [iso(-6 * DAY + 3 * HOUR), { going: 0, maybe: 0, notgoing: 0, noanswer: 4 }, false, 0],
    ]);
  });

  it('opens a state event to an R4 read-only, with the members of every alliance', async () => {
    const e = await eventsSeeded(db);
    const res = await e.get(`/api/admin/events/${e.svs.id}`, await e.signIn('mira'));
    expect(res.status).toBe(200);
    const detail = await json<EventDetail>(res);
    expect([detail.manage, detail.alliance]).toEqual([noState, null]);
    expect(detail.recent[0]?.counts).toEqual({ going: 2, maybe: 0, notgoing: 0, noanswer: 4 });
  });

  it('refuses an event of another alliance, an unknown event and a bad id', async () => {
    const e = await eventsSeeded(db);
    const mira = await e.signIn('mira');
    const other = await e.get(`/api/admin/events/${e.bear.id}`, mira);
    expect(other.status).toBe(403);
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    expect((await e.get(`/api/admin/events/${e.bear.id}/occurrences`, mira)).status).toBe(403);
    const unknown = await e.get('/api/admin/events/9999', mira);
    expect(unknown.status).toBe(404);
    expect(await e.error(unknown)).toEqual({ code: 'not_found', message: 'Event not found.' });
    expect((await e.get('/api/admin/events/bear', mira)).status).toBe(400);
  });

  it('pages the occurrences of an event, newest first', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const first = await json<OccurrencesPage>(
      await e.get(`/api/admin/events/${e.bear.id}/occurrences?limit=2`, dax),
    );
    expect(first.occurrences.map((o) => [o.startsAt, o.status])).toEqual([
      [iso(3 * HOUR), 'scheduled'],
      [iso(-2 * DAY + 3 * HOUR), 'done'],
    ]);
    expect(first.next).toBe(iso(-2 * DAY + 3 * HOUR));
    const second = await json<OccurrencesPage>(
      await e.get(
        `/api/admin/events/${e.bear.id}/occurrences?limit=2&before=${encodeURIComponent(first.next ?? '')}`,
        dax,
      ),
    );
    expect(second.occurrences.map((o) => o.startsAt)).toEqual([
      iso(-4 * DAY + 3 * HOUR),
      iso(-6 * DAY + 3 * HOUR),
    ]);
    expect(second.next).toBeNull();
    expect((await e.get(`/api/admin/events/${e.bear.id}/occurrences?limit=51`, dax)).status).toBe(400);
    expect((await e.get(`/api/admin/events/${e.bear.id}/occurrences?before=yesterday`, dax)).status).toBe(
      400,
    );
  });
});
