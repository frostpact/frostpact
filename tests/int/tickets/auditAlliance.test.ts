import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { personOf } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { HOUR, NOW, plus, supportInput, ticketsEnv } from '../helpers/ticketsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);

/** A ticket row is the ticket's alliance; a ticket without one is the server's. */
describe('the alliance of the log rows of the tickets module', () => {
  it('gives every row of a ticket its alliance, and none to a ticket without one', async () => {
    const e = await ticketsEnv(db);
    e.provider.add({ fid: '123456789', nickname: 'FrostyChief', allianceRank: 'R3' });
    const r4 = await e.member('r4', e.elm.id, 'R4', '200000004');
    e.gw.addMember('helper');
    const application = await e.tickets.open(
      await e.guest('g1', 'Frosty'),
      { type: 'application', allianceId: e.elm.id, fid: '123456789', furnace: 'F25', why: 'Bears' },
      NOW,
    );
    await e.tickets.claim(r4, application.id);
    await e.tickets.addUser(r4, application.id, personOf('helper'));
    await e.accept.accept(r4, application.id, 'R3', '', NOW);
    await e.close.close(r4, application.id, 'Welcome', NOW);
    // A support ticket of a guest, whose channel is deleted by hand: the inactivity check closes it.
    const support = await e.tickets.open(await e.guest('g2'), supportInput, NOW);
    await e.gw.deleteChannel(support.channelId);
    await e.run(plus(NOW, 72 * HOUR));
    expect(await rows()).toEqual([
      ['ticket.open', e.elm.id],
      ['ticket.claim', e.elm.id],
      ['ticket.add_user', e.elm.id],
      ['member.approved', e.elm.id],
      ['ticket.accept', e.elm.id],
      ['ticket.close', e.elm.id],
      ['ticket.open', null],
      ['ticket.close', null],
    ]);
  });
});
