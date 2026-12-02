import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, members } from '../../../src/core/db/schema.ts';
import type { AttendanceMatrix, MarkResult, OccurrenceDetail } from '../../../src/modules/admin/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { NOW, PERSONAS } from '../helpers/adminEnv.ts';
import { at, DAY, eventsSeeded, HOUR, ID } from '../helpers/adminEventsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const json = async <T>(res: Response) => (await res.json()) as T;
const lastAudit = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
const noState = { ok: false, reason: 'Only Admins manage state events.' };
const notEnded = { ok: false, reason: 'You can mark attendance once the occurrence has ended.' };

describe('GET /api/admin/occurrences/:occurrenceId', () => {
  it('shows the people of an occurrence with their answers, by rank, and whether it can be marked', async () => {
    const e = await eventsSeeded(db);
    const last = e.bearDone[2] ?? 0;
    const res = await e.get(`/api/admin/occurrences/${last}`, await e.signIn('dax'));
    expect(res.status).toBe(200);
    const detail = await json<OccurrenceDetail>(res);
    expect(
      detail.people.map((p) => [p.nickname, p.discordName, p.rank, p.option, p.answer, p.attendance]),
    ).toEqual([
      ['VikMain', 'Vik', 'R5', null, 'noanswer', 'noanswer'],
      ['DaxMain', 'Dax', 'R4', null, 'noanswer', 'noanswer'],
      ['Ana', 'Ana', 'R3', 'Yes', 'going', 'going'],
      ['Bo', 'Bo', 'R2', 'No', 'notgoing', 'notgoing'],
    ]);
    expect(detail).toMatchObject({
      event: { name: 'Bear Trap 1' },
      occurrence: { id: String(last), status: 'done', options: ['Yes', 'No', 'Maybe'] },
      postAt: at(-3 * DAY + 3 * HOUR).toISOString(),
      counts: { going: 1, maybe: 0, notgoing: 1, noanswer: 2 },
      present: 0,
      absent: 0,
      unmarked: 4,
      marked: false,
      markable: { ok: true },
    });
    const next = await json<OccurrenceDetail>(
      await e.get(`/api/admin/occurrences/${e.bearNext}`, await e.signIn('dax')),
    );
    expect(next.markable).toEqual(notEnded);
  });

  it('says whether the occurrence ended by the clock of the server: closed, or announced and past its end', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const ended = async (id: number) => {
      const detail = await json<OccurrenceDetail>(await e.get(`/api/admin/occurrences/${id}`, dax));
      return [detail.occurrence.status, detail.ended];
    };
    expect(await ended(e.bearDone[2] ?? 0)).toEqual(['done', true]);
    expect(await ended(e.bearNext)).toEqual(['scheduled', false]);
    // Announced (18:00–18:30 UTC), not closed yet: its job comes at 19:00.
    await e.eventRepo.markPosted(e.bearNext, 'm-next', ['Yes', 'No', 'Maybe']);
    e.clock.now = at(3 * HOUR + 10 * 60_000);
    expect(await ended(e.bearNext)).toEqual(['posted', false]);
    e.clock.now = at(3 * HOUR + 30 * 60_000);
    expect(await ended(e.bearNext)).toEqual(['posted', true]);
  });

  it('opens a state occurrence to every R4 with the members of every alliance, marks for the Admins only', async () => {
    const e = await eventsSeeded(db);
    const mira = await e.signIn('mira');
    const detail = await json<OccurrenceDetail>(await e.get(`/api/admin/occurrences/${e.svsDone}`, mira));
    expect(detail.people.map((p) => p.nickname).sort()).toEqual([
      'Ana',
      'Bo',
      'DaxMain',
      'MiraMain',
      'Nia',
      'VikMain',
    ]);
    expect([detail.counts.going, detail.markable]).toEqual([2, noState]);
    for (const [method, path, body] of [
      ['PUT', `/api/admin/occurrences/${e.svsDone}/attendance/${testIdentity(ID.nia)}`, { present: true }],
      ['POST', `/api/admin/occurrences/${e.svsDone}/attendance/from-answers`, {}],
    ] as const) {
      const res = await e.send(method, path, mira, body);
      expect(res.status, path).toBe(403);
      expect(await e.error(res)).toEqual({ code: 'forbidden', message: 'Only Admins manage state events.' });
    }
    const root = await e.signIn('root');
    const marked = await json<MarkResult>(
      await e.send('PUT', `/api/admin/occurrences/${e.svsDone}/attendance/${testIdentity(ID.nia)}`, root, {
        present: true,
      }),
    );
    expect(marked.row).toMatchObject({ memberId: testIdentity(ID.nia), attendance: 'present' });
  });

  it('refuses an occurrence of another alliance, an unknown one and a bad id', async () => {
    const e = await eventsSeeded(db);
    const mira = await e.signIn('mira');
    const other = await e.get(`/api/admin/occurrences/${e.bearDone[0]}`, mira);
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    const unknown = await e.get('/api/admin/occurrences/9999', mira);
    expect([unknown.status, (await e.error(unknown)).message]).toEqual([404, 'Occurrence not found.']);
    expect((await e.get('/api/admin/occurrences/first', mira)).status).toBe(400);
  });
});

describe('PUT …/attendance/:memberId and POST …/attendance/from-answers', () => {
  it('marks one member through AttendanceService: the row back at once, an audit row without #bot-log', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const last = e.bearDone[2] ?? 0;
    const posted = e.posted.length;
    const res = await e.send(
      'PUT',
      `/api/admin/occurrences/${last}/attendance/${testIdentity(ID.ana)}`,
      dax,
      {
        present: false,
      },
    );
    expect(res.status).toBe(200);
    expect(await json<MarkResult>(res)).toEqual({
      row: {
        memberId: testIdentity(ID.ana),
        nickname: 'Ana',
        discordName: 'Ana',
        rank: 'R3',
        option: 'Yes',
        answer: 'going',
        attendance: 'absent',
        mark: {
          present: false,
          markedBy: { id: testIdentity(PERSONAS.dax.id), name: 'Dax' },
          markedAt: NOW.toISOString(),
        },
      },
    });
    expect(await lastAudit()).toMatchObject({
      actorId: testIdentity(PERSONAS.dax.id),
      action: 'event.attendance',
      target: `<@${ID.ana}>`,
      details: { present: false, via: 'panel' },
    });
    expect(e.posted).toHaveLength(posted);
    const detail = await json<OccurrenceDetail>(await e.get(`/api/admin/occurrences/${last}`, dax));
    expect([detail.absent, detail.unmarked, detail.marked]).toEqual([1, 3, true]);
  });

  it('answers with the rules of AttendanceService', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const mark = (occurrence: number, member: string, body: unknown = { present: true }) =>
      e.send('PUT', `/api/admin/occurrences/${occurrence}/attendance/${testIdentity(member)}`, dax, body);
    const refused = async (res: Response) => [res.status, (await e.error(res)).message];
    expect(await refused(await mark(e.bearNext, ID.ana))).toEqual([
      422,
      'You can mark attendance once the occurrence has ended.',
    ]);
    expect(await refused(await mark(e.bearDone[2] ?? 0, ID.nia))).toEqual([
      422,
      'This member was not in the alliance when the occurrence started.',
    ]);
    await e.send('POST', `/api/admin/events/${e.bear.id}/skip-next`, dax);
    expect(await refused(await mark(e.bearNext, ID.ana))).toEqual([
      422,
      'This occurrence was cancelled, so there is no attendance to mark.',
    ]);
    const other = await e.send(
      'PUT',
      `/api/admin/occurrences/${e.bearDone[2]}/attendance/${testIdentity(ID.ana)}`,
      await e.signIn('mira'),
      {
        present: true,
      },
    );
    expect(await refused(other)).toEqual([403, 'This belongs to another alliance.']);
    expect((await mark(9999, ID.ana)).status).toBe(404);
    expect((await mark(e.bearDone[2] ?? 0, ID.ana, { present: 'yes' })).status).toBe(400);
  });

  it('marks from the answers and gives the occurrence back, with a line in #bot-log', async () => {
    const e = await eventsSeeded(db);
    const last = e.bearDone[2] ?? 0;
    const res = await e.send(
      'POST',
      `/api/admin/occurrences/${last}/attendance/from-answers`,
      await e.signIn('dax'),
    );
    expect(res.status).toBe(200);
    const detail = await json<OccurrenceDetail>(res);
    expect(detail.people.map((p) => [p.nickname, p.attendance])).toEqual([
      ['VikMain', 'absent'],
      ['DaxMain', 'absent'],
      ['Ana', 'present'],
      ['Bo', 'absent'],
    ]);
    expect([detail.present, detail.absent, detail.unmarked, detail.marked]).toEqual([1, 3, 0, true]);
    expect(await lastAudit()).toMatchObject({
      details: { present: 1, marked: 4, from: 'answers', via: 'panel' },
    });
    expect(e.posted.at(-1)).toContain('event.attendance');
  });

  it('answers a mark already saved when Discord cannot be read for the names: no 500 after the work is done', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const last = e.bearDone[2] ?? 0;
    // No read of the server yet, and Discord down: the members and the channel cannot be read.
    e.gw.listMembers = async () => {
      throw new Error('Discord is down');
    };
    e.gw.getChannel = async () => {
      throw new Error('500 Internal Server Error');
    };
    const one = await e.send(
      'PUT',
      `/api/admin/occurrences/${last}/attendance/${testIdentity(ID.ana)}`,
      dax,
      {
        present: false,
      },
    );
    expect(one.status).toBe(200);
    expect((await json<MarkResult>(one)).row).toMatchObject({
      memberId: testIdentity(ID.ana),
      attendance: 'absent',
    });
    const all = await e.send('POST', `/api/admin/occurrences/${last}/attendance/from-answers`, dax);
    expect(all.status).toBe(200);
    expect((await json<OccurrenceDetail>(all)).marked).toBe(true);
  });

  it('keeps on the occurrence a member gone since who was marked by hand, marked again from the answers', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const last = e.bearDone[2] ?? 0;
    await e.send('PUT', `/api/admin/occurrences/${last}/attendance/${testIdentity(ID.vik)}`, dax, {
      present: true,
    });
    await db
      .update(members)
      .set({ status: 'left' })
      .where(eq(members.identityId, testIdentity(ID.vik)));
    const res = await e.send('POST', `/api/admin/occurrences/${last}/attendance/from-answers`, dax);
    expect(res.status).toBe(200);
    const detail = await json<OccurrenceDetail>(res);
    expect(detail.people.map((p) => [p.nickname, p.attendance])).toEqual([
      ['VikMain', 'absent'],
      ['DaxMain', 'absent'],
      ['Ana', 'present'],
      ['Bo', 'absent'],
    ]);
  });
});

describe('GET /api/admin/attendance', () => {
  it('draws the members of an R4 over 4 weeks and the next 7 days, state events included', async () => {
    const e = await eventsSeeded(db);
    const res = await e.get('/api/admin/attendance', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const m = await json<AttendanceMatrix>(res);
    expect(m.period).toBe('4w');
    expect(
      m.columns.map((c) => [c.eventName, c.occurrence.startsAt, c.occurrence.status, c.ended, c.upcoming]),
    ).toEqual([
      ['Bear Trap 1', at(-6 * DAY + 3 * HOUR).toISOString(), 'done', true, false],
      ['Bear Trap 1', at(-4 * DAY + 3 * HOUR).toISOString(), 'done', true, false],
      ['SvS', at(-3 * DAY - 3 * HOUR).toISOString(), 'done', true, false],
      ['Bear Trap 1', at(-2 * DAY + 3 * HOUR).toISOString(), 'done', true, false],
      ['Bear Trap 1', at(3 * HOUR).toISOString(), 'scheduled', false, true],
      ['Bear Trap 1', at(2 * DAY + 3 * HOUR).toISOString(), 'projected', false, true],
      ['SvS', at(4 * DAY - 3 * HOUR).toISOString(), 'scheduled', false, true],
      ['Bear Trap 1', at(4 * DAY + 3 * HOUR).toISOString(), 'projected', false, true],
      ['Bear Trap 1', at(6 * DAY + 3 * HOUR).toISOString(), 'projected', false, true],
    ]);
    expect(m.columns.map((c) => c.markable)).toEqual([
      { ok: true },
      { ok: true },
      noState,
      { ok: true },
      notEnded,
      notEnded,
      noState,
      notEnded,
      notEnded,
    ]);
    expect(m.rows.map((r) => [r.nickname, r.rank, r.rate, r.attended, r.counted])).toEqual([
      ['VikMain', 'R5', 0, 0, 4],
      ['DaxMain', 'R4', 0, 0, 4],
      ['Ana', 'R3', 50, 2, 4],
      ['Bo', 'R2', 0, 0, 4],
    ]);
    expect(m.rows[2]?.cells).toEqual([
      'noanswer',
      'noanswer',
      'going',
      'going',
      'noanswer',
      'noanswer',
      'noanswer',
      'noanswer',
      'noanswer',
    ]);
    expect(m.kpis).toEqual({ avgRate: 12.5, perfect: 0, low: 3, unmarkedEnded: 4 });
  });

  it('counts the marks of the staff once an occurrence ended', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const last = e.bearDone[2] ?? 0;
    await e.send('PUT', `/api/admin/occurrences/${last}/attendance/${testIdentity(ID.ana)}`, dax, {
      present: false,
    });
    await e.send('PUT', `/api/admin/occurrences/${last}/attendance/${testIdentity(ID.bo)}`, dax, {
      present: true,
    });
    const m = await json<AttendanceMatrix>(await e.get('/api/admin/attendance', dax));
    expect(m.columns[3]?.marked).toBe(true);
    expect(m.rows.map((r) => [r.nickname, r.cells[3], r.rate])).toEqual([
      ['VikMain', 'noanswer', 0],
      ['DaxMain', 'noanswer', 0],
      ['Ana', 'absent', 25],
      ['Bo', 'present', 25],
    ]);
    expect(m.kpis.unmarkedEnded).toBe(3);
  });

  it('shows one event, keeps an R4 to the own alliance and the Admin to the alliance chosen', async () => {
    const e = await eventsSeeded(db);
    const dax = await e.signIn('dax');
    const svs = await json<AttendanceMatrix>(
      await e.get(`/api/admin/attendance?event=${e.svs.id}&period=8w`, dax),
    );
    expect([svs.period, svs.columns.map((c) => c.eventName), svs.rows.length]).toEqual([
      '8w',
      ['SvS', 'SvS'],
      4,
    ]);
    const oakTrap = await e.get(`/api/admin/attendance?event=${e.oakTrap.id}`, dax);
    expect(await e.error(oakTrap)).toEqual({
      code: 'forbidden',
      message: 'This belongs to another alliance.',
    });
    expect((await e.get(`/api/admin/attendance?alliance=${e.oak.id}`, dax)).status).toBe(403);
    expect((await e.get('/api/admin/attendance?event=9999', dax)).status).toBe(404);
    expect((await e.get('/api/admin/attendance?period=1y', dax)).status).toBe(400);
    const root = await e.signIn('root');
    const oak = await json<AttendanceMatrix>(await e.get(`/api/admin/attendance?alliance=${e.oak.id}`, root));
    expect(oak.rows.map((r) => r.nickname)).toEqual(['MiraMain', 'Nia']);
    expect([...new Set(oak.columns.map((c) => c.eventName))]).toEqual(['SvS', 'Oakwood Trap']);
    const all = await json<AttendanceMatrix>(await e.get('/api/admin/attendance', root));
    expect(all.rows).toHaveLength(6);
    const nia = all.rows.find((r) => r.nickname === 'Nia');
    expect(nia?.cells[all.columns.findIndex((c) => c.eventName === 'Bear Trap 1')]).toBe('na');
  });
});
