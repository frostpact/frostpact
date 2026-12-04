import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { desc } from 'drizzle-orm';
import {
  auditLog,
  eventAttendance,
  eventOccurrences,
  eventRsvps,
  events,
} from '../../../src/core/db/schema.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ANA = '300000000000000001';
const BO = '300000000000000002';
const NIA = '300000000000000006';

/** ELM: Ana (R3) and Bo (R2, nickname that a spreadsheet would read as a formula); OAK: Nia. A Bear Trap with two ended occurrences. */
async function seeded(over: Parameters<typeof adminEnv>[1] = {}) {
  const e = await adminEnv(db, over);
  await e.approved(ANA, e.elm.id, 'R3', '411111111', { nickname: 'Ana' }, ago(20 * DAY));
  await e.approved(
    BO,
    e.elm.id,
    'R2',
    '411111112',
    { nickname: '=HYPERLINK("x")', furnaceLevel: null },
    ago(20 * DAY),
  );
  await e.approved(NIA, e.oak.id, 'R2', '411111116', { nickname: 'Nia' }, ago(20 * DAY));
  const [bear] = await db
    .insert(events)
    .values({
      allianceId: e.elm.id,
      name: 'Bear Trap 1',
      emoji: '🐻',
      recurrenceKind: 'once',
      anchorAt: ago(4 * DAY),
      durationMinutes: 30,
      reminderOffsetsMin: [],
      mentionRole: false,
      rsvpOptions: ['Going', 'Not going'],
      channelId: (await e.setup.channelId('events', e.elm.id)) ?? '',
      createdBy: testIdentity(PERSONAS.vik.id),
    })
    .returning();
  if (!bear) throw new Error('no event');
  const occs = await db
    .insert(eventOccurrences)
    .values([
      { eventId: bear.id, startsAt: new Date('2026-11-20T18:00:00Z'), status: 'done' },
      { eventId: bear.id, startsAt: new Date('2026-11-22T18:00:00Z'), status: 'done' },
    ])
    .returning();
  const [first, second] = occs;
  if (!first || !second) throw new Error('no occurrences');
  await db.insert(eventRsvps).values([
    { occurrenceId: first.id, identityId: testIdentity(ANA), option: 'Going', updatedAt: NOW },
    { occurrenceId: second.id, identityId: testIdentity(BO), option: 'Not going', updatedAt: NOW },
  ]);
  await db.insert(eventAttendance).values({
    occurrenceId: second.id,
    identityId: testIdentity(ANA),
    present: false,
    markedBy: testIdentity(PERSONAS.vik.id),
    markedAt: NOW,
  });
  const lastAudit = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
  return { ...e, lastAudit };
}

/** The body as the file saved, BOM included (Response.text() drops it): Excel reads UTF-8 only after one. */
const lines = async (res: Response) =>
  new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer()).split('\r\n');
const BOM = '\uFEFF';

describe('GET /api/admin/exports/members.csv', () => {
  it('gives an R4 the members of the own alliance as CSV, with cells safe from formulas', async () => {
    const e = await seeded();
    const posted = e.posted.length;
    const res = await e.get('/api/admin/exports/members.csv?sort=member&dir=asc', await e.signIn('dax'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="members-elm-2026-11-24.csv"');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const csv = await lines(res);
    expect(csv[0]).toBe(
      BOM +
        'member_id,discord_user_id,discord_name,nickname,alliance,rank,status,player_id,furnace,state,in_game_alliance,in_game_rank,farm_accounts,gift_codes_on,gift_codes_total,attendance_30d_pct,diplomat,approved_at_utc',
    );
    // member_id is the identity, discord_user_id the snowflake.
    expect(csv.slice(1)).toEqual([
      `${testIdentity(BO)},${BO},"'=HYPERLINK(""x"")","'=HYPERLINK(""x"")",ELM,R2,approved,411111112,,1234,ELM,R3,0,1,1,0,no,2026-11-04 15:00`,
      `${testIdentity(ANA)},${ANA},Ana,Ana,ELM,R3,approved,411111111,80,1234,ELM,R3,0,1,1,50,no,2026-11-04 15:00`,
      '',
    ]);
    // A log row without a line in #bot-log, of the alliance of the export.
    expect(await e.lastAudit()).toMatchObject({
      action: 'export.members',
      target: 'members.csv',
      allianceId: e.elm.id,
      details: { rows: 2, alliance: 'ELM', via: 'panel' },
    });
    expect(e.posted).toHaveLength(posted);
  });

  it('follows the scope and the filters of the list', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const all = await e.get('/api/admin/exports/members.csv', root);
    expect(all.headers.get('Content-Disposition')).toBe('attachment; filename="members-all-2026-11-24.csv"');
    expect(await lines(all)).toHaveLength(5);
    expect(await e.lastAudit()).toMatchObject({ allianceId: null, details: { rows: 3, alliance: 'all' } });
    const r3 = await e.get(`/api/admin/exports/members.csv?alliance=${e.elm.id}&filter=R3`, root);
    expect((await lines(r3)).slice(1, -1).map((l) => l.split(',')[3])).toEqual(['Ana']);
    const other = await e.get(`/api/admin/exports/members.csv?alliance=${e.oak.id}`, await e.signIn('dax'));
    expect(other.status).toBe(403);
  });
});

describe('the export of every alliance', () => {
  it('is "all" for an Admin without ?alliance=, with no alliance in the log row, also on a server of one alliance', async () => {
    const e = await seeded();
    // The server knows ELM only: the Admin's scope has one alliance, the export is still of every one.
    vi.spyOn(e.repo, 'list').mockResolvedValue([e.elm]);
    const root = await e.signIn('root');
    for (const name of ['members', 'attendance']) {
      const all = await e.get(`/api/admin/exports/${name}.csv`, root);
      expect(all.status, name).toBe(200);
      expect(all.headers.get('Content-Disposition'), name).toBe(
        `attachment; filename="${name}-all-2026-11-24.csv"`,
      );
      expect(await e.lastAudit()).toMatchObject({
        action: `export.${name}`,
        allianceId: null,
        details: { alliance: 'all' },
      });
      // The same alliance asked for by name is that alliance's export.
      const one = await e.get(`/api/admin/exports/${name}.csv?alliance=${e.elm.id}`, root);
      expect(one.headers.get('Content-Disposition'), name).toBe(
        `attachment; filename="${name}-elm-2026-11-24.csv"`,
      );
      expect(await e.lastAudit()).toMatchObject({ allianceId: e.elm.id, details: { alliance: 'ELM' } });
    }
  });
});

describe('GET /api/admin/exports/attendance.csv', () => {
  it('gives the matrix as CSV: one column per occurrence with the state of each member', async () => {
    const e = await seeded();
    const res = await e.get('/api/admin/exports/attendance.csv', await e.signIn('dax'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="attendance-elm-2026-11-24.csv"',
    );
    const csv = await lines(res);
    expect(csv[0]).toBe(
      BOM +
        'member_id,discord_user_id,nickname,alliance,rank,attendance_pct,Bear Trap 1 2026-11-20 18:00 UTC,Bear Trap 1 2026-11-22 18:00 UTC',
    );
    // member_id is the identity, discord_user_id the snowflake, as in the members file.
    expect(csv.slice(1)).toEqual([
      `${testIdentity(ANA)},${ANA},Ana,ELM,R3,50,Going,Absent`,
      `${testIdentity(BO)},${BO},"'=HYPERLINK(""x"")",ELM,R2,0,No answer,Not going`,
      '',
    ]);
    expect(await e.lastAudit()).toMatchObject({ action: 'export.attendance', allianceId: e.elm.id });
    const r3 = await e.get('/api/admin/exports/attendance.csv?rank=R3', await e.signIn('dax'));
    expect((await lines(r3)).slice(1, -1)).toEqual([
      `${testIdentity(ANA)},${ANA},Ana,ELM,R3,50,Going,Absent`,
    ]);
    expect((await e.get('/api/admin/exports/attendance.csv?rank=R9', await e.signIn('dax'))).status).toBe(
      400,
    );
  });

  it('refuses the alliance of another alliance, and the event of another alliance, to an R4', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const [oakTrap] = await db
      .insert(events)
      .values({
        allianceId: e.oak.id,
        name: 'Oakwood Trap',
        recurrenceKind: 'once',
        anchorAt: ago(3 * DAY),
        durationMinutes: 30,
        reminderOffsetsMin: [],
        mentionRole: false,
        rsvpOptions: ['Going', 'Not going'],
        channelId: (await e.setup.channelId('events', e.oak.id)) ?? '',
        createdBy: testIdentity(PERSONAS.mira.id),
      })
      .returning();
    if (!oakTrap) throw new Error('no event');
    const forbidden = { error: { code: 'forbidden', message: 'This belongs to another alliance.' } };
    const audits = (await db.select().from(auditLog)).length;
    for (const query of [`alliance=${e.oak.id}`, `event=${oakTrap.id}`]) {
      const res = await e.get(`/api/admin/exports/attendance.csv?${query}`, dax);
      expect(res.status, query).toBe(403);
      expect(await res.json(), query).toEqual(forbidden);
    }
    // A refused export leaves no file and no row in the log; an unknown event is a 404.
    expect(await db.select().from(auditLog)).toHaveLength(audits);
    expect((await e.get('/api/admin/exports/attendance.csv?event=999', dax)).status).toBe(404);
  });

  it('gives an Admin without ?alliance= the file of every alliance, with an empty cell where an event is of another alliance', async () => {
    const e = await seeded();
    const res = await e.get('/api/admin/exports/attendance.csv', await e.signIn('root'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="attendance-all-2026-11-24.csv"',
    );
    expect(await e.lastAudit()).toMatchObject({
      action: 'export.attendance',
      allianceId: null,
      details: { rows: 3, alliance: 'all' },
    });
    const csv = await lines(res);
    // The Bear Trap is ELM's: for Nia (OAK) both of its cells are "na", empty in the file (and her rate too).
    expect(csv.slice(1, -1).map((l) => l.split(',').slice(2).join(','))).toEqual([
      'Ana,ELM,R3,50,Going,Absent',
      `"'=HYPERLINK(""x"")",ELM,R2,0,No answer,Not going`,
      'Nia,OAK,R2,,,',
    ]);
  });

  it('keeps the staff of the alliance with rank=staff', async () => {
    const e = await seeded();
    const FIVE = '300000000000000009';
    await e.approved(FIVE, e.elm.id, 'R4', '411111119', { nickname: 'Rex' }, ago(20 * DAY));
    const staff = await e.get('/api/admin/exports/attendance.csv?rank=staff', await e.signIn('dax'));
    expect((await lines(staff)).slice(1, -1)).toEqual([
      `${testIdentity(FIVE)},${FIVE},Rex,ELM,R4,0,No answer,No answer`,
    ]);
    expect(await e.lastAudit()).toMatchObject({ action: 'export.attendance', details: { rows: 1 } });
  });

  it('leaves discord_user_id empty for a member without Discord', async () => {
    const e = await seeded();
    const p = await portalPerson(db, 'ana');
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp('411111199', { nickname: 'AnaPortal' }),
      'R1',
      testIdentity(PERSONAS.vik.id),
      ago(20 * DAY),
    );
    const r1 = await e.get('/api/admin/exports/attendance.csv?rank=R1', await e.signIn('dax'));
    expect((await lines(r1)).slice(1, -1)).toEqual([`${p.id},,AnaPortal,ELM,R1,0,No answer,No answer`]);
  });

  it('answers 404 while the events module is off', async () => {
    const e = await seeded({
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
    const res = await e.get('/api/admin/exports/attendance.csv', await e.signIn('root'));
    expect(res.status).toBe(404);
  });
});
