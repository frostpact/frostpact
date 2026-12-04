import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  auditLog,
  eventAttendance,
  eventOccurrences,
  eventRsvps,
  events,
  giftCodeRedemptions,
  giftCodes,
} from '../../../src/core/db/schema.ts';
import type { Overview } from '../../../src/modules/admin/api/types.ts';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const later = (ms: number) => new Date(NOW.getTime() + ms);
const ID = {
  ana: '300000000000000001',
  bo: '300000000000000002',
  cy: '300000000000000003',
  di: '300000000000000004',
  ed: '300000000000000005',
  nia: '300000000000000006',
};

/** ELM: Ana (R3, 10 days), Bo (R2, 2 days), Cy (waiting 52 h), Di (left 3 days ago), Ed (by hand, gift codes off). OAK: Nia. */
async function seeded() {
  const e = await adminEnv(db);
  const repo = new MemberRepo(db);
  const approved = async (id: string, allianceId: number, fid: string, at: Date, data = {}) => {
    await repo.submitRequest(testIdentity(id), allianceId, lookedUp(fid, data), at);
    await repo.approve(testIdentity(id), id === ID.ana ? 'R3' : 'R2', testIdentity('seed'), at);
    e.gw.addMember(id, { displayName: `${id.slice(-1)}-name` });
  };
  await approved(ID.ana, e.elm.id, '411111111', ago(10 * DAY), { nickname: 'Ana' });
  await approved(ID.bo, e.elm.id, '411111112', ago(2 * DAY), { nickname: 'Bo' });
  await approved(ID.ed, e.elm.id, '411111115', ago(20 * DAY), { nickname: 'Ed', dataSource: 'manual' });
  await repo.setGiftcodes(testIdentity(ID.ed), false);
  await approved(ID.nia, e.oak.id, '411111116', ago(10 * DAY), { nickname: 'Nia' });
  await repo.submitRequest(
    testIdentity(ID.cy),
    e.elm.id,
    lookedUp('411111113', { nickname: 'Cy' }),
    ago(52 * HOUR),
  );
  await repo.setReviewMessage(testIdentity(ID.cy), 'card-1');
  await approved(ID.di, e.elm.id, '411111114', ago(30 * DAY), { nickname: 'Di' });
  await repo.markLeft([testIdentity(ID.di)]);
  e.gw.members.delete(ID.di);
  await db.insert(auditLog).values([
    {
      actorId: null,
      action: 'member.left',
      target: `<@${ID.di}>`,
      details: { alliance: 'ELM' },
      at: ago(3 * DAY),
    },
    {
      actorId: testIdentity('200000000000000003'),
      action: 'member.rank',
      target: `<@${ID.ana}>`,
      details: { from: 'R2', to: 'R3', via: 'panel' },
      at: ago(HOUR),
    },
  ]);

  const channel = (await e.setup.channelId('events', e.elm.id)) ?? '';
  const event = async (allianceId: number | null, name: string) => {
    const [row] = await db
      .insert(events)
      .values({
        allianceId,
        name,
        recurrenceKind: 'every_n_days',
        intervalDays: 2,
        anchorAt: ago(6 * DAY),
        durationMinutes: 30,
        reminderOffsetsMin: [10],
        mentionRole: false,
        rsvpOptions: ['Going', 'Not going'],
        channelId: channel,
        createdBy: testIdentity('200000000000000002'),
      })
      .returning();
    if (!row) throw new Error('no event');
    return row.id;
  };
  const occurrence = async (eventId: number, startsAt: Date, status: 'done' | 'scheduled') => {
    const [row] = await db.insert(eventOccurrences).values({ eventId, startsAt, status }).returning();
    if (!row) throw new Error('no occurrence');
    return row.id;
  };
  const answer = (occurrenceId: number, name: string, option: string) =>
    db.insert(eventRsvps).values({ occurrenceId, identityId: testIdentity(name), option, updatedAt: NOW });
  const bear = await event(e.elm.id, 'Bear Trap 1');
  for (const days of [6, 4]) await answer(await occurrence(bear, ago(days * DAY), 'done'), ID.ana, 'Going');
  const last = await occurrence(bear, ago(1 * DAY), 'done');
  await answer(last, ID.ana, 'Going');
  await answer(last, ID.bo, 'Not going');
  await answer(await occurrence(bear, later(DAY), 'scheduled'), ID.ana, 'Going');
  await occurrence(await event(null, 'SvS'), later(2 * DAY), 'scheduled');
  await answer(await occurrence(await event(e.oak.id, 'Oakwood Trap'), ago(DAY), 'done'), ID.nia, 'Going');

  await db.insert(giftCodes).values([
    { code: 'OLDCODE', source: 'auto', status: 'completed', firstSeenAt: ago(5 * DAY) },
    {
      code: 'NEWCODE',
      source: 'manual',
      addedBy: testIdentity('200000000000000003'),
      status: 'active',
      firstSeenAt: ago(HOUR),
    },
  ]);
  await db.insert(giftCodeRedemptions).values([
    { code: 'NEWCODE', fid: '411111111', status: 'success', updatedAt: ago(HOUR) },
    { code: 'NEWCODE', fid: '411111112', status: 'pending', updatedAt: ago(HOUR) },
    { code: 'NEWCODE', fid: '411111116', status: 'success', updatedAt: ago(HOUR) },
    { code: 'OLDCODE', fid: '411111111', status: 'success', updatedAt: ago(5 * DAY) },
  ]);
  return e;
}
const overview = async (res: Response) => (await res.json()) as Overview;

describe('GET /api/admin/overview', () => {
  it('sums up the alliance of an R4 from the members, the RSVPs and the gift codes', async () => {
    const e = await seeded();
    const res = await e.get('/api/admin/overview', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const o = await overview(res);
    expect(o.kpis).toEqual({
      approved: 3,
      newThisWeek: 1,
      pending: 1,
      oldestWaitingHours: 52,
      avgRate30: (100 + 0 + 0) / 3,
      redeemedThisMonth: 2,
    });
    // Needs attention as the members pages count it (Ed, entered by hand with gift codes off, is not in it).
    expect(o.attention.map((a) => [a.nickname, a.alerts])).toEqual([
      ['Cy', [{ kind: 'waiting', detail: '52 h' }]],
      ['Di', [{ kind: 'left', detail: ago(3 * DAY).toISOString() }]],
    ]);
    expect(o.attention[1]?.member).toMatchObject({
      id: testIdentity(ID.di),
      discordName: 'Di',
      inServer: false,
      status: 'left',
    });
    // A state event opens for an R4 too, read-only, and counts the members of the R4's alliance.
    expect(o.nextEvents.map((n) => [n.event.name, n.linked, n.counts])).toEqual([
      ['Bear Trap 1', true, { going: 1, maybe: 0, notgoing: 0, noanswer: 2 }],
      ['SvS', true, { going: 0, maybe: 0, notgoing: 0, noanswer: 3 }],
    ]);
    expect(o.nextEvents[0]?.occurrence).toMatchObject({
      status: 'scheduled',
      options: ['Going', 'Not going'],
    });
    expect(o.nextEvents[0]?.event).toMatchObject({
      channelName: 'elm-events',
      createdBy: { id: testIdentity('200000000000000002'), name: 'Vik' },
    });
    expect(o.latestGiftCode?.code).toMatchObject({
      code: 'NEWCODE',
      addedBy: { id: testIdentity('200000000000000003'), name: 'Dax' },
      counts: { success: 1, pending: 1, already_claimed: 0, failed: 0, skipped: 0, total: 2 },
      hidden: 1,
    });
    expect(o.latestGiftCode?.previous).toEqual([{ code: 'OLDCODE', redeemed: 1 }]);
    expect(o.leaders.top.map((l) => [l.nickname, l.rate, l.eligible])).toEqual([
      ['Ana', 100, 3],
      ['Ed', 0, 3],
      ['Bo', 0, 1],
    ]);
    expect(o.leaders.top[0]?.dots.map((d) => d.state)).toEqual(['going', 'going', 'going']);
    expect(o.leaders.low).toEqual([]);
    expect(o.activity).toBeNull();
  });

  it('shows the Admin the whole log as plain text, and every alliance or one', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const all = await overview(await e.get('/api/admin/overview', root));
    expect(all.kpis.approved).toBe(4);
    expect(all.nextEvents.every((n) => n.linked)).toBe(true);
    expect(all.activity?.map((a) => [a.action, a.actor.name, a.targetText, a.targetMemberId, a.via])).toEqual(
      [
        ['member.rank', 'Dax', '@1-name', testIdentity(ID.ana), 'panel'],
        ['member.left', 'The bot', `@${ID.di}`, testIdentity(ID.di), 'discord'],
      ],
    );
    expect(all.activity?.[0]?.details).toEqual({ from: 'R2', to: 'R3' });
    const oak = await overview(await e.get(`/api/admin/overview?alliance=${e.oak.id}`, root));
    expect(oak.kpis).toMatchObject({ approved: 1, pending: 0 });
    expect(oak.latestGiftCode?.code).toMatchObject({ counts: { success: 1, total: 1 }, hidden: 2 });
  });

  it('refuses another alliance to an R4, an unknown alliance and a bad id', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const other = await e.get(`/api/admin/overview?alliance=${e.oak.id}`, dax);
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({
      error: { code: 'forbidden', message: 'This belongs to another alliance.' },
    });
    expect((await e.get(`/api/admin/overview?alliance=${e.elm.id}`, dax)).status).toBe(200);
    const unknown = await e.get('/api/admin/overview?alliance=999', dax);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: { code: 'not_found', message: 'Alliance not found.' } });
    expect((await e.get('/api/admin/overview?alliance=abc', dax)).status).toBe(400);
  });

  it('leaves out events and gift codes when their modules are off', async () => {
    const e = await adminEnv(db, {
      modules: {
        events: false,
        giftcodes: false,
        giftcodeRedeem: false,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    const o = await overview(await e.get('/api/admin/overview', await e.signIn('root')));
    expect(o).toMatchObject({
      kpis: { approved: 0, avgRate30: null, redeemedThisMonth: null, oldestWaitingHours: null },
      nextEvents: [],
      latestGiftCode: null,
      leaders: { top: [], low: [] },
    });
  });

  it('counts Needs attention as the members pages do, and the staff marks in the rates', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    // A request without its card, waiting 3 days: Requests lists it, so it needs attention too.
    await new MemberRepo(db).submitRequest(
      testIdentity('300000000000000007'),
      e.elm.id,
      lookedUp('411111118', { nickname: 'Fay' }),
      ago(3 * DAY),
    );
    // Left 20 days ago: the status says it, it no longer needs attention.
    await db.insert(auditLog).values({
      actorId: null,
      action: 'member.left',
      target: '<@300000000000000004>',
      details: {},
      at: ago(20 * DAY),
    });
    const o = await overview(await e.get('/api/admin/overview', dax));
    const members = (await (await e.get('/api/admin/members?status=any&filter=attention', dax)).json()) as {
      rows: { member: { id: string } }[];
      summary: { attention: number };
    };
    expect(o.attention.map((a) => a.member.id).sort()).toEqual(members.rows.map((r) => r.member.id).sort());
    expect(members.summary.attention).toBe(o.attention.length);
    expect(o.attention.map((a) => a.nickname)).toEqual(['Cy', 'Fay', 'Di']);
    // A mark of the staff wins over the answer once the occurrence ended.
    const [ended] = await db
      .select()
      .from(eventOccurrences)
      .where(eq(eventOccurrences.startsAt, ago(DAY)));
    await db.insert(eventAttendance).values({
      occurrenceId: ended?.id ?? 0,
      identityId: testIdentity(ID.ana),
      present: false,
      markedBy: testIdentity('200000000000000003'),
      markedAt: NOW,
    });
    const marked = await overview(await e.get('/api/admin/overview', dax));
    expect(marked.leaders.top.find((l) => l.nickname === 'Ana')?.dots.map((d) => d.state)).toEqual([
      'going',
      'going',
      'absent',
    ]);
  });
});

describe('the stalled series of Needs attention', () => {
  it('shows an R4 and an R5 of the alliance their own stalled series, and not those of another alliance', async () => {
    const e = await seeded();
    const [bear] = await db.select().from(events).where(eq(events.name, 'Bear Trap 1'));
    // The next Bear Trap of ELM is gone: the series is active, repeats, and has nothing queued.
    await db
      .delete(eventOccurrences)
      .where(and(eq(eventOccurrences.eventId, bear?.id ?? 0), eq(eventOccurrences.status, 'scheduled')));
    const stalled = (persona: 'dax' | 'vik' | 'mira') =>
      e
        .signIn(persona)
        .then((c) => e.get('/api/admin/overview', c))
        .then(overview);
    const bearEntry = {
      id: String(bear?.id),
      name: 'Bear Trap 1',
      emoji: bear?.emoji,
      allianceId: String(e.elm.id),
    };
    expect((await stalled('dax')).stalledEvents).toEqual([bearEntry]);
    expect((await stalled('vik')).stalledEvents).toEqual([bearEntry]);
    // Oakwood Trap (OAK) has only an ended occurrence, so it is stalled too: for OAK's R4 alone, never Bear Trap.
    expect((await stalled('mira')).stalledEvents.map((x) => x.name)).toEqual(['Oakwood Trap']);
  });
});
