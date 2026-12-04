import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { auditLog, giftCodeRedemptions, giftCodes, jobs } from '../../../src/core/db/schema.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type {
  AddCodeResult,
  GiftCodeDetail,
  GiftCodeList,
  QueueResult,
} from '../../../src/modules/admin/api/types.ts';
import { POLL_JOB } from '../../../src/modules/giftcodes/giftCodeService.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ANA = '300000000000000001';
const NIA = '300000000000000006';

/** ELM: Ana with a farm; OAK: Nia. FROST2611 found by the bot an hour ago, WINTER25 added by Dax and done. */
async function seeded(over: Parameters<typeof adminEnv>[1] = {}) {
  const e = await adminEnv(db, over);
  await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
  await e.members.addFarm(testIdentity(ANA), lookedUp('411111117', { nickname: 'AnaFarm' }), 5, NOW);
  await e.approved(NIA, e.oak.id, 'R2', '411111116', { nickname: 'Nia' });
  await db.insert(giftCodes).values([
    { code: 'FROST2611', source: 'auto', status: 'active', firstSeenAt: ago(HOUR), validatedAt: ago(HOUR) },
    {
      code: 'WINTER25',
      source: 'manual',
      addedBy: testIdentity(PERSONAS.dax.id),
      status: 'completed',
      firstSeenAt: ago(5 * 24 * HOUR),
    },
  ]);
  await db.insert(giftCodeRedemptions).values([
    { code: 'FROST2611', fid: '411111111', status: 'success', attempts: 1, updatedAt: ago(HOUR) },
    { code: 'FROST2611', fid: '411111117', status: 'pending', attempts: 0, updatedAt: ago(HOUR) },
    { code: 'FROST2611', fid: '411111116', status: 'success', attempts: 1, updatedAt: ago(HOUR) },
    {
      code: 'WINTER25',
      fid: '411111111',
      status: 'already_claimed',
      attempts: 1,
      updatedAt: ago(4 * 24 * HOUR),
    },
    {
      code: 'WINTER25',
      fid: '411111116',
      status: 'failed',
      attempts: 3,
      lastError: 'wrong state',
      updatedAt: ago(4 * 24 * HOUR),
    },
  ]);
  await db
    .insert(jobs)
    .values({ type: POLL_JOB, runAt: new Date(NOW.getTime() + 600_000), dedupeKey: POLL_JOB });
  const json = async <T>(res: Response, status = 200) => {
    expect(res.status).toBe(status);
    return (await res.json()) as T;
  };
  return { ...e, json };
}

const none = { pending: 0, success: 0, already_claimed: 0, failed: 0, skipped: 0, total: 0 };

describe('GET /api/admin/giftcodes and /giftcodes/:code', () => {
  it('names the member of a farm by the main nickname, also without Discord', async () => {
    const e = await seeded();
    const sasha = await portalPerson(db, 'sasha');
    await e.members.addApproved(
      sasha.id,
      e.elm.id,
      lookedUp('411111140', { nickname: 'Sasha' }),
      'R2',
      testIdentity(PERSONAS.vik.id),
      NOW,
    );
    await e.members.addFarm(sasha.id, lookedUp('411111141', { nickname: 'SashaFarm' }), 5, NOW);
    await db.insert(giftCodeRedemptions).values([
      { code: 'FROST2611', fid: '411111140', status: 'success', attempts: 1, updatedAt: ago(HOUR) },
      { code: 'FROST2611', fid: '411111141', status: 'pending', attempts: 0, updatedAt: ago(HOUR) },
    ]);
    const detail = await e.json<GiftCodeDetail>(
      await e.get('/api/admin/giftcodes/FROST2611', await e.signIn('dax')),
    );
    const names = new Map(detail.redemptions.map((r) => [r.fid, [r.nickname, r.memberName]]));
    expect(names.get('411111140')).toEqual(['Sasha', 'Sasha']);
    expect(names.get('411111141')).toEqual(['SashaFarm', 'Sasha']);
  });

  it('shows the Admin every code with the results of every account, the queue and its next read', async () => {
    const e = await seeded();
    const list = await e.json<GiftCodeList>(await e.get('/api/admin/giftcodes', await e.signIn('root')));
    expect(list.codes.map((c) => [c.code, c.status, c.source, c.addedBy?.name ?? null])).toEqual([
      ['FROST2611', 'active', 'auto', null],
      ['WINTER25', 'completed', 'manual', 'Dax'],
    ]);
    expect(list.codes[0]?.counts).toEqual({ ...none, success: 2, pending: 1, total: 3 });
    expect(list.codes.map((c) => c.hidden)).toEqual([0, 0]);
    expect(list.queue).toEqual({
      paused: false,
      pausedAt: null,
      pausedReason: null,
      sourceFailures: 0,
      nextSourceReadAt: new Date(NOW.getTime() + 600_000).toISOString(),
    });
    expect(list.scopeTag).toBeNull();
  });

  it('shows an R4 every code with the results of the accounts of the own alliance only', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const list = await e.json<GiftCodeList>(await e.get('/api/admin/giftcodes', dax));
    expect(list.scopeTag).toBe('ELM');
    expect(list.codes.map((c) => [c.code, c.counts.total, c.hidden])).toEqual([
      ['FROST2611', 2, 1],
      ['WINTER25', 1, 1],
    ]);
    const detail = await e.json<GiftCodeDetail>(await e.get('/api/admin/giftcodes/frost2611', dax));
    expect(detail.code.code).toBe('FROST2611');
    expect(detail.redemptions.map((r) => [r.fid, r.accountKind, r.nickname, r.memberName, r.status])).toEqual(
      [
        ['411111111', 'main', 'Ana', 'Ana', 'success'],
        ['411111117', 'farm', 'AnaFarm', 'Ana', 'pending'],
      ],
    );
    const root = await e.json<GiftCodeDetail>(
      await e.get('/api/admin/giftcodes/WINTER25', await e.signIn('root')),
    );
    expect(root.redemptions.map((r) => [r.memberId, r.allianceId, r.attempts, r.lastError])).toEqual([
      [testIdentity(ANA), String(e.elm.id), 1, null],
      [testIdentity(NIA), String(e.oak.id), 3, 'wrong state'],
    ]);
  });

  it('shows an R5 of the own alliance the same scoped view as an R4', async () => {
    const e = await seeded();
    const view = async (persona: 'dax' | 'vik') => {
      const list = await e.json<GiftCodeList>(await e.get('/api/admin/giftcodes', await e.signIn(persona)));
      const detail = await e.json<GiftCodeDetail>(
        await e.get('/api/admin/giftcodes/FROST2611', await e.signIn(persona)),
      );
      return { list, detail };
    };
    const vik = await view('vik');
    expect(vik.list.scopeTag).toBe('ELM');
    expect(vik.list.codes.map((c) => [c.code, c.counts.total, c.hidden])).toEqual([
      ['FROST2611', 2, 1],
      ['WINTER25', 1, 1],
    ]);
    expect(vik.detail.redemptions.map((r) => r.fid)).toEqual(['411111111', '411111117']);
    // Same codes, counts and rows as the R4 of that alliance.
    expect(vik).toEqual(await view('dax'));
  });

  it('answers 404 for an unknown code and 400 for a text that is not a code', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const unknown = await e.get('/api/admin/giftcodes/NOPE123', root);
    expect(await e.json(unknown, 404)).toEqual({
      error: { code: 'not_found', message: 'Gift code not found.' },
    });
    expect((await e.get('/api/admin/giftcodes/a%21b', root)).status).toBe(400);
  });

  it('answers 404 while the giftcodes module is off', async () => {
    const off = await seeded({
      modules: {
        events: true,
        giftcodes: false,
        giftcodeRedeem: false,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    expect(await off.json(await off.get('/api/admin/giftcodes', await off.signIn('root')), 404)).toEqual({
      error: { code: 'not_found', message: 'This part of the bot is turned off.' },
    });
  });
});

describe('the giftcodes module off, on the changes', () => {
  it('answers 404 to add, pause and resume, even to an Admin', async () => {
    const off = await seeded({
      modules: {
        events: true,
        giftcodes: false,
        giftcodeRedeem: false,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    const root = await off.signIn('root');
    for (const [path, body] of [
      ['/api/admin/giftcodes', { code: 'NEW2026' }],
      ['/api/admin/giftcodes/queue/pause', { note: 'x' }],
      ['/api/admin/giftcodes/queue/resume', {}],
    ] as const) {
      expect(await off.json(await off.send('POST', path, root, body), 404), path).toEqual({
        error: { code: 'not_found', message: 'This part of the bot is turned off.' },
      });
    }
    expect(await db.select().from(giftCodes).where(eq(giftCodes.code, 'NEW2026'))).toEqual([]);
  });
});

describe('POST /api/admin/giftcodes', () => {
  it('adds a code from an R4 as /giftcode add does, and says when it is already known', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const added = await e.json<AddCodeResult>(
      await e.send('POST', '/api/admin/giftcodes', dax, { code: ' NEW2026 ' }),
    );
    expect(added).toMatchObject({
      added: true,
      paused: false,
      code: {
        code: 'NEW2026',
        status: 'validating',
        source: 'manual',
        addedBy: { id: testIdentity(PERSONAS.dax.id) },
      },
      notes: [],
    });
    expect(added.message).toBe(
      '✅ Code NEW2026 added. The bot tries it on one account first, then redeems it for everyone with gift codes on: follow it in #gift-codes.',
    );
    const [row] = await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1);
    expect(row).toMatchObject({
      action: 'giftcode.add',
      target: 'NEW2026',
      allianceId: e.elm.id,
      details: { via: 'panel' },
    });
    const known = await e.json<AddCodeResult>(
      await e.send('POST', '/api/admin/giftcodes', dax, { code: 'frost2611' }),
    );
    expect(known).toMatchObject({ added: false, code: { code: 'FROST2611' } });
    expect(known.message).toBe('Code FROST2611 is already known (being redeemed).');
    const bad = await e.send('POST', '/api/admin/giftcodes', dax, { code: 'a!' });
    expect(await e.json(bad, 422)).toEqual({ error: { code: 'rejected', message: s.invalidCode } });
  });
});

describe('POST /api/admin/giftcodes/queue/pause and /resume', () => {
  it('lets only an Admin pause the queue with a note and resume it, as /giftcode pause and resume', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const refused = await e.send('POST', '/api/admin/giftcodes/queue/pause', dax, { note: 'x' });
    expect(await e.json(refused, 403)).toEqual({
      error: { code: 'forbidden', message: 'Only Admins can pause or resume the queue.' },
    });
    const root = await e.signIn('root');
    const paused = await e.json<QueueResult>(
      await e.send('POST', '/api/admin/giftcodes/queue/pause', root, { note: '  Waiting for the reset  ' }),
    );
    expect(paused.message).toBe('The gift code queue is paused.');
    expect(paused.queue).toMatchObject({
      paused: true,
      pausedAt: NOW.toISOString(),
      pausedReason: 'paused by @Root: Waiting for the reset',
    });
    expect(e.posted.at(-1)).toBe(
      `📝 **giftcode.pause** by <@${PERSONAS.root.id}> → gift code queue (reason: Waiting for the reset, via: panel)`,
    );
    const again = await e.send('POST', '/api/admin/giftcodes/queue/pause', root, {});
    expect(await e.json(again, 422)).toEqual({
      error: {
        code: 'rejected',
        message: 'The gift code queue is already paused: paused by @Root: Waiting for the reset.',
      },
    });
    const resumed = await e.json<QueueResult>(
      await e.send('POST', '/api/admin/giftcodes/queue/resume', root),
    );
    expect(resumed.message).toBe('▶️ The gift code queue is running again.');
    expect(resumed.queue.paused).toBe(false);
    expect((await e.send('POST', '/api/admin/giftcodes/queue/resume', dax)).status).toBe(403);
    const notPaused = await e.send('POST', '/api/admin/giftcodes/queue/resume', root);
    expect(await e.json<{ error: ActionResult }>(notPaused, 422)).toEqual({
      error: { code: 'rejected', message: s.notPaused },
    });
  });

  it('refuses a note that is empty or longer than 200 characters', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    for (const note of ['   ', 'x'.repeat(201)]) {
      const res = await e.send('POST', '/api/admin/giftcodes/queue/pause', root, { note });
      expect(await e.json(res, 400)).toEqual({
        error: {
          code: 'invalid',
          message: 'Check the highlighted fields.',
          fields: { note: 'The note must be 1–200 characters.' },
        },
      });
    }
  });
});
