import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { GiftCodeService } from '../../../src/modules/giftcodes/giftCodeService.ts';
import { RedeemWorker } from '../../../src/modules/giftcodes/redeemWorker.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { giftcodesEnv } from '../helpers/giftcodesEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);

/** Codes are shared, a code added is its staff's alliance; the queue is the Admins'. */
describe('the alliance of the log rows of the gift code module', () => {
  it('gives a code the alliance of who added it, and no alliance to the pauses and resumes of the queue', async () => {
    const e = await giftcodesEnv(db);
    const service = new GiftCodeService(e.giftDeps());
    const admin = actorOf(0, null, 'admin', true);
    await service.add(actorOf(4, e.abc.id, 'r4-abc'), 'ABC2026');
    await service.add(admin, 'ADMIN2026');
    await service.pause(admin);
    await service.resume(admin);
    // The queue pauses itself: the game refuses the bot on the canary account.
    await e.member('u1', e.elm.id, '100000001');
    e.redeemer.answer = () => ({ kind: 'blocked', reason: 'captcha' });
    await e.drain(new RedeemWorker(e.giftDeps()));
    expect(await rows()).toEqual([
      ['giftcode.add', e.abc.id],
      ['giftcode.add', null],
      ['giftcode.pause', null],
      ['giftcode.resume', null],
      ['giftcode.pause', null],
    ]);
  });
});
