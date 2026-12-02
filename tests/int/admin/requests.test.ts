import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type { RequestsPage } from '../../../src/modules/admin/api/types.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { testIdentity } from '../../helpers/people.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ID = {
  dax: PERSONAS.dax.id,
  ana: '300000000000000001',
  cy: '300000000000000003',
  eve: '300000000000000007',
  nia: '300000000000000006',
};

/**
 * ELM: Cy waiting 52 h with a card (in game in ABC, R3), Eve waiting 2 h without a card, Dax (the R4) with a request
 * of their own, Ana approved. OAK: Nia waiting. Twelve decisions in the log, two of them OAK's.
 */
async function seeded() {
  const e = await adminEnv(db);
  const card = await e.request(
    ID.cy,
    e.elm.id,
    '411111113',
    { nickname: 'Cy', ingameAllianceTag: 'ABC' },
    ago(52 * HOUR),
  );
  await e.members.submitRequest(
    testIdentity(ID.eve),
    e.elm.id,
    lookedUp('411111117', { nickname: 'Eve' }),
    ago(2 * HOUR),
  );
  e.gw.addMember(ID.eve, { displayName: 'Eve' });
  await e.members.submitRequest(testIdentity(ID.dax), e.elm.id, lookedUp('411111110'), ago(HOUR));
  await e.approved(ID.ana, e.elm.id, 'R3', '411111111', { nickname: 'Ana' });
  await e.request(ID.nia, e.oak.id, '411111116', { nickname: 'Nia' }, ago(HOUR));
  await db.insert(auditLog).values(
    Array.from({ length: 12 }, (_, i) => ({
      actorId: testIdentity(PERSONAS.vik.id),
      action: i % 2 === 0 ? 'member.approved' : 'member.rejected',
      target: i === 11 ? `<@${ID.ana}>` : `<@40000000000000000${i % 10}>`,
      details:
        i < 2 ? { alliance: 'OAK', rank: 'R1' } : { alliance: 'ELM', rank: 'R2', reason: 'not in game' },
      allianceId: i < 2 ? e.oak.id : e.elm.id,
      at: ago((12 - i) * HOUR),
    })),
  );
  // The newest decision has no alliance, as the rows written before the migration 0011: its tag in the details.
  await db.insert(auditLog).values({
    actorId: testIdentity(PERSONAS.vik.id),
    action: 'member.approved',
    target: `<@${ID.ana}>`,
    details: { alliance: 'ELM', rank: 'R3' },
    at: ago(HOUR / 2),
  });
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string } }).error;
  const lastAudit = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
  return { ...e, card, error, lastAudit };
}
const page = async (res: Response) => (await res.json()) as RequestsPage;
const result = async (res: Response) => (await res.json()) as ActionResult;

describe('GET /api/admin/requests', () => {
  it('lists every pending request of the R4’s alliance, oldest first, with the ranks and the verdict', async () => {
    const e = await seeded();
    const res = await e.get('/api/admin/requests', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const p = await page(res);
    expect(p.requests.map((r) => [r.member.id, r.member.hasReviewCard, r.waitingHours])).toEqual([
      [testIdentity(ID.cy), true, 52],
      [testIdentity(ID.eve), false, 2],
      [testIdentity(ID.dax), false, 1],
    ]);
    expect(p.requests[0]).toMatchObject({
      account: { fid: '411111113', nickname: 'Cy', ingameAllianceTag: 'ABC', ingameRank: 'R3' },
      flags: ['In game in another alliance (ABC)'],
      ranks: ['R1', 'R2', 'R3'],
      suggested: 'R3',
      review: { ok: true },
    });
    expect(p.requests[2]?.review).toEqual({ ok: false, reason: 'You cannot review your own request.' });
  });

  it('shows the last 10 decisions, those of the own alliance for an R4, all of them for the Admin', async () => {
    const e = await seeded();
    const dax = await page(await e.get('/api/admin/requests', await e.signIn('dax')));
    expect(dax.decisions).toHaveLength(10);
    expect(dax.decisions.every((d) => d.details.alliance === 'ELM')).toBe(true);
    expect(dax.decisions[1]).toMatchObject({
      action: 'member.rejected',
      allianceId: String(e.elm.id),
      targetMemberId: testIdentity(ID.ana),
      targetText: '@Ana',
    });
    expect(dax.decisions[2]?.targetMemberId).toBeNull();
    const root = await page(await e.get('/api/admin/requests', await e.signIn('root')));
    expect(root.requests.map((r) => r.member.id)).toContain(testIdentity(ID.nia));
    expect(root.decisions).toHaveLength(10);
    expect(root.decisions[0]).toMatchObject({ action: 'member.approved', allianceId: null });
    const elmOnly = await page(
      await e.get(`/api/admin/requests?alliance=${e.elm.id}`, await e.signIn('root')),
    );
    expect(elmOnly.decisions.map((d) => d.details.alliance)).not.toContain('OAK');
    const oak = await page(await e.get(`/api/admin/requests?alliance=${e.oak.id}`, await e.signIn('root')));
    expect(oak.requests.map((r) => r.member.id)).toEqual([testIdentity(ID.nia)]);
    expect(oak.decisions.map((d) => d.details.alliance)).toEqual(['OAK', 'OAK']);
    expect((await e.get(`/api/admin/requests?alliance=${e.oak.id}`, await e.signIn('dax'))).status).toBe(403);
    expect((await e.get('/api/admin/requests?alliance=abc', await e.signIn('root'))).status).toBe(400);
  });

  it('keeps for R4/R5 the decisions written before 0011, by the tag in the details, without writing a row', async () => {
    const e = await seeded();
    const before = await db.select().from(auditLog).orderBy(desc(auditLog.id));
    // The newest decision of the seed: no alliance, `details.alliance` ELM.
    const dax = await page(await e.get('/api/admin/requests', await e.signIn('dax')));
    expect(dax.decisions[0]).toMatchObject({
      action: 'member.approved',
      allianceId: null,
      targetMemberId: testIdentity(ID.ana),
      details: { alliance: 'ELM', rank: 'R3' },
    });
    // OAK's R4 sees the two decisions of OAK and never the old one of ELM.
    const mira = await page(await e.get('/api/admin/requests', await e.signIn('mira')));
    expect(mira.decisions.map((d) => [d.allianceId, d.details.alliance])).toEqual([
      [String(e.oak.id), 'OAK'],
      [String(e.oak.id), 'OAK'],
    ]);
    // Only the decisions fall back on the tag: any other old row without an alliance stays the Admins'.
    await db.insert(auditLog).values({
      actorId: testIdentity(PERSONAS.vik.id),
      action: 'member.rank',
      target: `<@${ID.ana}>`,
      details: { alliance: 'ELM', from: 'R2', to: 'R3' },
      at: ago(HOUR / 4),
    });
    const again = await page(await e.get('/api/admin/requests', await e.signIn('dax')));
    expect(again.decisions.map((d) => d.action)).not.toContain('member.rank');
    // A read, not a backfill: the log is as it was, the old row still without an alliance.
    const after = await db.select().from(auditLog).orderBy(desc(auditLog.id));
    expect(after.slice(1)).toEqual(before);
  });
});

describe('POST /api/admin/requests/:id/approve', () => {
  it('approves like the card: roles, nickname, DM, the card closed and the audit with via panel', async () => {
    const e = await seeded();
    const res = await e.send(
      'POST',
      `/api/admin/requests/${testIdentity(ID.cy)}/approve`,
      await e.signIn('dax'),
      {
        rank: 'R2',
      },
    );
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: '✅ @[ELM] Cy approved in ELM as R2.', notes: [] });
    expect(await e.members.get(testIdentity(ID.cy))).toMatchObject({
      status: 'approved',
      rank: 'R2',
      approvedBy: testIdentity(ID.dax),
    });
    expect([...(e.gw.members.get(ID.cy)?.roleIds ?? [])]).toContain(await e.role('member', e.elm.id));
    expect(e.gw.messages.get(e.card)?.payload.components).toEqual([]);
    expect(await e.lastAudit()).toMatchObject({
      action: 'member.approved',
      details: { alliance: 'ELM', rank: 'R2', via: 'panel' },
    });
    expect(e.posted.at(-1)).toContain('member.approved');
    expect(e.posted.at(-1)).toContain('via: panel');
  });

  it('gives the notes of the welcome, as plain text', async () => {
    const e = await seeded();
    const cy = e.gw.members.get(ID.cy);
    if (cy) cy.dmOpen = false;
    const res = await e.send(
      'POST',
      `/api/admin/requests/${testIdentity(ID.cy)}/approve`,
      await e.signIn('dax'),
      {
        rank: 'R1',
      },
    );
    expect((await result(res)).notes).toEqual(["ℹ️ Couldn't DM the user (DMs closed)."]);
  });

  it('refuses another alliance, the own request, a rank from the own up and a reviewed request', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const approve = (id: string, rank = 'R1') =>
      e.send('POST', `/api/admin/requests/${testIdentity(id)}/approve`, dax, { rank });
    const other = await approve(ID.nia);
    expect(other.status).toBe(403);
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    const own = await approve(ID.dax);
    expect(own.status).toBe(403);
    expect(await e.error(own)).toEqual({
      code: 'forbidden',
      message: "You don't have permission to do this.",
    });
    expect((await approve(ID.cy, 'R4')).status).toBe(403);
    const reviewed = await approve(ID.ana);
    expect(await e.error(reviewed)).toEqual({
      code: 'rejected',
      message: 'This request is no longer pending (already reviewed or withdrawn).',
    });
    e.gw.members.delete(ID.eve);
    const gone = await approve(ID.eve);
    expect(await e.error(gone)).toEqual({
      code: 'rejected',
      message: 'This user is no longer in the server.',
    });
    expect((await e.members.get(testIdentity(ID.eve)))?.status).toBe('left');
    expect((await approve(ID.cy, 'R0')).status).toBe(400);
  });
});

describe('POST /api/admin/requests/:id/reject', () => {
  it('rejects with the reason: DM, card closed, audit with via panel', async () => {
    const e = await seeded();
    const res = await e.send(
      'POST',
      `/api/admin/requests/${testIdentity(ID.cy)}/reject`,
      await e.signIn('dax'),
      {
        reason: 'Not in our alliance in game.',
      },
    );
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: '❌ Request from @Cy rejected.', notes: [] });
    expect(await e.members.get(testIdentity(ID.cy))).toMatchObject({
      status: 'rejected',
      rejectedReason: 'Not in our alliance in game.',
    });
    expect(e.gw.dms.at(-1)?.payload.content).toContain('Reason: Not in our alliance in game.');
    expect(e.gw.messages.get(e.card)?.payload.components).toEqual([]);
    const [row] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'member.rejected'))
      .orderBy(desc(auditLog.id))
      .limit(1);
    expect(row?.details).toMatchObject({ reason: 'Not in our alliance in game.', via: 'panel' });
  });

  it('refuses a request of another alliance and an unknown id, with the answers of the scope', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const dms = e.gw.dms.length;
    const other = await e.send('POST', `/api/admin/requests/${testIdentity(ID.nia)}/reject`, dax, {
      reason: 'Not in game.',
    });
    expect(other.status).toBe(403);
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    expect((await e.members.get(testIdentity(ID.nia)))?.status).toBe('pending');
    expect(e.gw.dms).toHaveLength(dms);
    const unknown = await e.send('POST', `/api/admin/requests/${testIdentity('999')}/reject`, dax, {
      reason: 'Not in game.',
    });
    expect(unknown.status).toBe(404);
    expect(await e.error(unknown)).toEqual({ code: 'not_found', message: 'Member not found.' });
  });

  it('wants a reason of 1–300 characters and at most 400 in the body', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const empty = await e.send('POST', `/api/admin/requests/${testIdentity(ID.cy)}/reject`, dax, {
      reason: '  ',
    });
    expect(await e.error(empty)).toEqual({
      code: 'rejected',
      message: 'The reason must be 1–300 characters.',
    });
    expect(
      (
        await e.send('POST', `/api/admin/requests/${testIdentity(ID.cy)}/reject`, dax, {
          reason: 'x'.repeat(301),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await e.send('POST', `/api/admin/requests/${testIdentity(ID.cy)}/reject`, dax, {
          reason: 'x'.repeat(401),
        })
      ).status,
    ).toBe(400);
    expect((await e.members.get(testIdentity(ID.cy)))?.status).toBe('pending');
  });
});
