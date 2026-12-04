import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  auditLog,
  eventOccurrences,
  eventRsvps,
  events,
  giftCodeRedemptions,
  giftCodes,
  playerAccounts,
} from '../../../src/core/db/schema.ts';
import type { Rank } from '../../../src/core/permissions.ts';
import type { MemberDetail, MembersPage } from '../../../src/modules/admin/api/types.ts';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import type { AccountData } from '../../../src/modules/members/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ID = {
  dax: PERSONAS.dax.id,
  ana: '300000000000000001',
  bo: '300000000000000002',
  cy: '300000000000000003',
  di: '300000000000000004',
  ed: '300000000000000005',
  nia: '300000000000000006',
};

/**
 * ELM: Dax (the R4 persona, R4), Ana (R3, answers Going), Bo (R2, other alliance in game for 3 days, a farm with gift
 * codes off), Cy (waiting 52 h with a card, in game in ABC), Di (left 3 days ago, out of the server), Ed (R1 by hand,
 * a former member, gift codes off). OAK: Nia. Three ended Bear Traps and a gift code redeemed by Ana.
 */
async function seeded(over: Parameters<typeof adminEnv>[1] = {}) {
  const e = await adminEnv(db, over);
  const repo = new MemberRepo(db);
  const approved = async (
    id: string,
    allianceId: number,
    rank: Rank,
    fid: string,
    at: Date,
    data: Partial<AccountData> = {},
  ) => {
    await repo.submitRequest(testIdentity(id), allianceId, lookedUp(fid, data), at);
    await repo.approve(testIdentity(id), rank, testIdentity(PERSONAS.vik.id), at);
    if (!e.gw.members.has(id)) e.gw.addMember(id, { displayName: `${data.nickname ?? id}-discord` });
  };
  await approved(ID.dax, e.elm.id, 'R4', '411111110', ago(30 * DAY), { nickname: 'DaxMain' });
  await approved(ID.ana, e.elm.id, 'R3', '411111111', ago(10 * DAY), { nickname: 'Ana' });
  await approved(ID.bo, e.elm.id, 'R2', '411111112', ago(20 * DAY), {
    nickname: 'Bo',
    ingameAllianceTag: 'XYZ',
  });
  await db.update(playerAccounts).set({ allianceMismatchDays: 3 }).where(eq(playerAccounts.fid, '411111112'));
  await repo.addFarm(testIdentity(ID.bo), lookedUp('411111117', { nickname: 'BoFarm' }), 5, ago(20 * DAY));
  await repo.setGiftcodes(testIdentity(ID.bo), false, '411111117');
  await repo.submitRequest(
    testIdentity(ID.cy),
    e.elm.id,
    lookedUp('411111113', { nickname: 'Cy', ingameAllianceTag: 'ABC' }),
    ago(52 * HOUR),
  );
  await repo.setReviewMessage(testIdentity(ID.cy), 'card-cy');
  e.gw.addMember(ID.cy, { displayName: 'Cy-discord' });
  await approved(ID.di, e.elm.id, 'R2', '411111114', ago(30 * DAY), { nickname: 'Di' });
  await repo.markLeft([testIdentity(ID.di)]);
  e.gw.members.delete(ID.di);
  await approved(ID.ed, e.elm.id, 'R1', '411111115', ago(40 * DAY), { nickname: 'Ed' });
  await repo.markLeft([testIdentity(ID.ed)]);
  await approved(ID.ed, e.elm.id, 'R1', '411111115', ago(5 * DAY), { nickname: 'Ed', dataSource: 'manual' });
  await repo.setGiftcodes(testIdentity(ID.ed), false);
  await approved(ID.nia, e.oak.id, 'R2', '411111116', ago(10 * DAY), { nickname: 'Nia' });
  await db.insert(auditLog).values({
    actorId: null,
    action: 'member.left',
    target: `<@${ID.di}>`,
    details: { alliance: 'ELM' },
    at: ago(3 * DAY),
  });

  const [bear] = await db
    .insert(events)
    .values({
      allianceId: e.elm.id,
      name: 'Bear Trap 1',
      recurrenceKind: 'every_n_days',
      intervalDays: 2,
      anchorAt: ago(6 * DAY),
      durationMinutes: 30,
      reminderOffsetsMin: [10],
      mentionRole: false,
      rsvpOptions: ['Going', 'Not going'],
      channelId: (await e.setup.channelId('events', e.elm.id)) ?? '',
      createdBy: testIdentity(PERSONAS.vik.id),
    })
    .returning();
  if (!bear) throw new Error('no event');
  for (const days of [6, 4, 2]) {
    const [occ] = await db
      .insert(eventOccurrences)
      .values({ eventId: bear.id, startsAt: ago(days * DAY), status: 'done' })
      .returning();
    if (!occ) throw new Error('no occurrence');
    await db
      .insert(eventRsvps)
      .values({ occurrenceId: occ.id, identityId: testIdentity(ID.ana), option: 'Going', updatedAt: NOW });
    if (days === 2) {
      await db.insert(eventRsvps).values({
        occurrenceId: occ.id,
        identityId: testIdentity(ID.bo),
        option: 'Not going',
        updatedAt: NOW,
      });
    }
  }
  await db
    .insert(giftCodes)
    .values({ code: 'NEWCODE', source: 'auto', status: 'active', firstSeenAt: ago(HOUR) });
  await db
    .insert(giftCodeRedemptions)
    .values({ code: 'NEWCODE', fid: '411111111', status: 'success', updatedAt: ago(HOUR) });
  return e;
}
const page = async (res: Response) => (await res.json()) as MembersPage;
const detail = async (res: Response) => (await res.json()) as MemberDetail;
const names = (p: MembersPage) => p.rows.map((r) => r.nickname);
const refused = (reason: string) => ({ ok: false, reason });

describe('GET /api/admin/members', () => {
  it('lists the approved members of the R4’s alliance, highest rank first, with dots, alerts and verdicts', async () => {
    const e = await seeded();
    const res = await e.get('/api/admin/members', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const p = await page(res);
    expect(names(p)).toEqual(['DaxMain', 'Ana', 'Bo', 'Ed']);
    expect(p.counts).toEqual({
      all: 4,
      R1: 1,
      R2: 1,
      R3: 1,
      R4: 1,
      R5: 0,
      attention: 1,
      giftoff: 2,
      farms: 1,
      manual: 1,
      returning: 1,
    });
    // Needs attention counts every status, as the Overview does: Bo (mismatch), Cy (waiting), Di (left 3 days ago).
    expect(p.summary).toMatchObject({ approved: 4, attention: 3, giftOff: 2, avgRate30: 25 });
    expect(p.summary.lastSyncAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const ana = p.rows[1];
    expect(ana?.member).toMatchObject({
      id: testIdentity(ID.ana),
      discordUserId: ID.ana,
      discordName: 'Ana-discord',
      inServer: true,
      rank: 'R3',
    });
    expect(ana?.main).toMatchObject({ fid: '411111111', kind: 'main', state: 1234, giftcodesEnabled: true });
    expect(ana?.last.map((d) => [d.eventName, d.state])).toEqual([
      ['Bear Trap 1', 'going'],
      ['Bear Trap 1', 'going'],
      ['Bear Trap 1', 'going'],
    ]);
    expect(ana?.rate30).toBe(100);
    expect(ana?.actions).toEqual({
      rank: { ok: true },
      rankOptions: ['R1', 'R2'],
      transfer: { ok: true },
      transferTo: [String(e.oak.id)],
      remove: { ok: true },
      diplomat: refused('Only R5 and Admins can give the Diplomat role.'),
    });
    const bo = p.rows[2];
    expect(bo?.farms.map((f) => [f.fid, f.giftcodesEnabled])).toEqual([['411111117', false]]);
    expect([bo?.giftOn, bo?.giftTotal, bo?.attention, bo?.rate30]).toEqual([1, 2, true, 0]);
    expect(bo?.alerts).toEqual([
      { kind: 'mismatch', detail: 'XYZ' },
      { kind: 'giftcodes_off', detail: '1 of 2 accounts' },
    ]);
    expect(p.rows[3]?.alerts).toEqual([{ kind: 'manual' }, { kind: 'returning' }, { kind: 'giftcodes_off' }]);
    expect(p.rows[0]?.actions.rank).toEqual(refused('You cannot change your own membership.'));
  });

  it('filters, searches and sorts on the server', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const list = async (query: string) => page(await e.get(`/api/admin/members?${query}`, dax));
    expect(names(await list('filter=attention'))).toEqual(['Bo']);
    expect(names(await list('filter=returning'))).toEqual(['Ed']);
    expect(names(await list('filter=R2'))).toEqual(['Bo']);
    expect(names(await list('q=411111117'))).toEqual(['Bo']);
    expect(names(await list('q=ANA'))).toEqual(['Ana']);
    expect(names(await list('q=bo-disc'))).toEqual(['Bo']);
    expect(names(await list('sort=member&dir=asc'))).toEqual(['Ana', 'Bo', 'DaxMain', 'Ed']);
    expect(names(await list('sort=attendance&dir=desc'))).toEqual(['Ana', 'DaxMain', 'Bo', 'Ed']);
    const any = await list('status=any');
    expect(names(any)).toEqual(['DaxMain', 'Ana', 'Bo', 'Di', 'Cy', 'Ed']);
    expect(any.counts.all).toBe(6);
    const pending = await list('status=pending');
    expect(names(pending)).toEqual(['Cy']);
    expect(pending.rows[0]?.alerts).toEqual([{ kind: 'waiting', detail: '52 h' }]);
    expect(pending.rows[0]?.actions.rank).toEqual(refused('Cy is not an approved member.'));
    expect(pending.summary.approved).toBe(4);
    const left = await list('status=left');
    expect(left.rows[0]?.member).toMatchObject({
      id: testIdentity(ID.di),
      inServer: false,
      discordName: 'Di',
    });
    expect(left.rows[0]?.alerts).toEqual([{ kind: 'left', detail: ago(3 * DAY).toISOString() }]);
    expect(names(await list('status=any&filter=attention'))).toEqual(['Bo', 'Di', 'Cy']);
  });

  it('gives the Admin every alliance or one, and refuses another alliance, an unknown one and a bad filter', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    expect(names(await page(await e.get('/api/admin/members', root)))).toContain('Nia');
    expect(names(await page(await e.get(`/api/admin/members?alliance=${e.oak.id}`, root)))).toEqual(['Nia']);
    const dax = await e.signIn('dax');
    const other = await e.get(`/api/admin/members?alliance=${e.oak.id}`, dax);
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({
      error: { code: 'forbidden', message: 'This belongs to another alliance.' },
    });
    expect((await e.get('/api/admin/members?alliance=999', dax)).status).toBe(404);
    const bad = await e.get('/api/admin/members?filter=R9', dax);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { fields: Record<string, string> } }).error.fields).toHaveProperty(
      'filter',
    );
    expect(names(await page(await e.get('/api/admin/members', await e.signIn('mira'))))).toEqual(['Nia']);
  });
});

describe('GET /api/admin/members/:id', () => {
  it('shows a member of the own alliance with attendance, gift codes and the log', async () => {
    const e = await seeded();
    const res = await e.get(`/api/admin/members/${testIdentity(ID.ana)}`, await e.signIn('dax'));
    expect(res.status).toBe(200);
    const d = await detail(res);
    expect(d.row.nickname).toBe('Ana');
    expect(d.flags).toEqual([]);
    expect(d.leftAt).toBeNull();
    expect(d.attendance.dots.map((x) => x.state)).toEqual(['going', 'going', 'going']);
    expect([d.attendance.rate30, d.attendance.rate8w]).toEqual([100, 100]);
    expect(d.giftCodes).toEqual([
      { code: 'NEWCODE', fid: '411111111', status: 'success', updatedAt: ago(HOUR).toISOString() },
    ]);
    expect(d.activity).toEqual([]);
    const cy = await detail(await e.get(`/api/admin/members/${testIdentity(ID.cy)}`, await e.signIn('dax')));
    expect(cy.flags).toEqual(['In game in another alliance (ABC)']);
  });

  it('gives the Admin the log and when a member left', async () => {
    const e = await seeded();
    const d = await detail(await e.get(`/api/admin/members/${testIdentity(ID.di)}`, await e.signIn('root')));
    expect(d.leftAt).toBe(ago(3 * DAY).toISOString());
    expect(d.row.member).toMatchObject({ status: 'left', inServer: false, discordName: 'Di' });
    expect(d.activity?.map((a) => [a.action, a.actor.name, a.targetMemberId])).toEqual([
      ['member.left', 'The bot', testIdentity(ID.di)],
    ]);
  });

  it('shows an R4 the rows about the member of the own alliance, the Admin every row', async () => {
    const e = await seeded();
    await db.insert(auditLog).values([
      // Before the migration 0011: no alliance, the Admins' row.
      { actorId: null, action: 'member.rank', target: `<@${ID.ana}>`, at: ago(4 * DAY) },
      {
        actorId: testIdentity(PERSONAS.vik.id),
        action: 'member.transferred',
        target: `<@${ID.ana}>`,
        details: { from: 'OAK', to: 'ELM' },
        allianceId: e.oak.id,
        at: ago(3 * DAY),
      },
      {
        actorId: testIdentity(PERSONAS.mira.id),
        action: 'member.diplomat_added',
        target: `<@${ID.ana}>`,
        allianceId: e.oak.id,
        at: ago(2 * DAY),
      },
      {
        actorId: testIdentity(PERSONAS.vik.id),
        action: 'member.rank',
        target: `<@${ID.ana}>`,
        details: { from: 'R2', to: 'R3', via: 'panel' },
        allianceId: e.elm.id,
        at: ago(DAY),
      },
    ]);
    const dax = await detail(
      await e.get(`/api/admin/members/${testIdentity(ID.ana)}`, await e.signIn('dax')),
    );
    expect(dax.activity?.map((a) => [a.action, a.allianceId, a.via])).toEqual([
      ['member.rank', String(e.elm.id), 'panel'],
      // Moved into ELM: the row is OAK's, ELM sees it through details.to.
      ['member.transferred', String(e.oak.id), 'discord'],
    ]);
    const root = await detail(
      await e.get(`/api/admin/members/${testIdentity(ID.ana)}`, await e.signIn('root')),
    );
    expect(root.activity?.map((a) => a.action)).toEqual([
      'member.rank',
      'member.diplomat_added',
      'member.transferred',
      'member.rank',
    ]);
  });

  it('refuses another alliance, an unknown member and a bad id', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const other = await e.get(`/api/admin/members/${testIdentity(ID.nia)}`, dax);
    expect(other.status).toBe(403);
    expect(await other.json()).toEqual({
      error: { code: 'forbidden', message: 'This belongs to another alliance.' },
    });
    const unknown = await e.get(`/api/admin/members/${testIdentity('999')}`, dax);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: { code: 'not_found', message: 'Member not found.' } });
    expect((await e.get('/api/admin/members/bad!id', dax)).status).toBe(400);
    // A Discord id is no member id since the identities.
    const snowflake = await e.get(`/api/admin/members/${ID.ana}`, dax);
    expect(snowflake.status).toBe(400);
    expect(await snowflake.json()).toMatchObject({
      error: { code: 'invalid', fields: { id: 'Not a valid id.' } },
    });
  });

  it('leaves out gift codes and attendance when their modules are off', async () => {
    const e = await seeded({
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
    const d = await detail(await e.get(`/api/admin/members/${testIdentity(ID.bo)}`, await e.signIn('dax')));
    expect(d.giftCodes).toBeNull();
    expect(d.attendance).toEqual({ dots: [], rate30: null, rate8w: null });
    expect(d.row.alerts).toEqual([{ kind: 'mismatch', detail: 'XYZ' }]);
  });

  it('raises no gift code alert when nothing redeems the codes', async () => {
    const e = await seeded({
      modules: {
        events: false,
        giftcodes: true,
        giftcodeRedeem: false,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    const d = await detail(await e.get(`/api/admin/members/${testIdentity(ID.bo)}`, await e.signIn('dax')));
    expect(d.giftCodes).not.toBeNull();
    expect(d.row.alerts).toEqual([{ kind: 'mismatch', detail: 'XYZ' }]);
  });
});

describe('the members of the panel are identities', () => {
  it('gives members an identity id and keeps the Discord id apart', async () => {
    const e = await adminEnv(db);
    await e.approved('300000000000000001', e.elm.id, 'R2', '411111111');
    const cookie = await e.signIn('vik');
    const one = await e.get(`/api/admin/members/${testIdentity('300000000000000001')}`, cookie);
    expect(one.status).toBe(200);
    const body = (await one.json()) as MemberDetail;
    expect(body.row.member.id).toBe(testIdentity('300000000000000001'));
    expect(body.row.member.discordUserId).toBe('300000000000000001');
  });

  it('shows a member without Discord by the nickname, with no Discord id nor Diplomat switch', async () => {
    const e = await adminEnv(db);
    const p = await portalPerson(db, 'ana');
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp('411111199', { nickname: 'AnaPortal' }),
      'R1',
      testIdentity(PERSONAS.vik.id),
      NOW,
    );
    const list = await page(await e.get('/api/admin/members', await e.signIn('vik')));
    expect(list.rows.map((r) => r.member)).toEqual([
      expect.objectContaining({
        id: p.id,
        discordUserId: null,
        discordName: 'AnaPortal',
        inServer: false,
        diplomat: false,
        approvedBy: { id: testIdentity(PERSONAS.vik.id), name: 'Vik' },
      }),
    ]);
    expect(list.rows[0]?.actions.diplomat).toEqual(refused('This member has no Discord account.'));
  });

  it('refuses the Diplomat switch for a member without Discord', async () => {
    const e = await adminEnv(db);
    const p = await portalPerson(db, 'ana');
    await e.members.addApproved(p.id, e.elm.id, lookedUp('411111199'), 'R1', testIdentity('seed'), NOW);
    const cookie = await e.signIn('vik');
    const res = await e.send('PUT', `/api/admin/members/${p.id}/diplomat`, cookie, { on: true });
    expect(res.status).toBe(422);
    // The API answers { error: { code, message } } (core/web/errors.ts).
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      'This member has no Discord account.',
    );
  });
});
