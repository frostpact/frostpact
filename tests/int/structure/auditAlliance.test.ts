import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { AllianceService } from '../../../src/modules/structure/allianceService.ts';
import { DonationsService, registerDonationsPanel } from '../../../src/modules/structure/donations.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf, structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const admin = actorOf(0, null, 'admin', true);
const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);

/** An alliance added or archived is its own row; the #donations panel is the server's. */
describe('the alliance of the log rows of the structure module', () => {
  it('gives an alliance added or archived its own id, and none to the donations panel', async () => {
    const e = await structureEnv(db, { panelKinds: ['welcome', 'admin', 'staff'] });
    const donations = new DonationsService({ db, audit: e.audit, setup: e.setup });
    registerDonationsPanel(e.panels, donations, e.repo);
    const alliances = new AllianceService({
      repo: e.repo,
      setup: e.setup,
      audit: e.audit,
      gateway: () => e.gw,
      managed: e.managed,
    });
    const { alliance } = await alliances.add(admin, {
      tag: 'OAK',
      name: 'Oakwood',
      kind: 'sister',
      kid: 1234,
    });
    await alliances.archive(admin, 'OAK');
    await donations.update(admin, {
      description: 'Help us!',
      monthlyCosts: '',
      linksText: '',
      goalText: '',
      coffeeText: '',
    });
    expect(await rows()).toEqual([
      ['alliance.add', alliance.id],
      ['alliance.archive', alliance.id],
      ['donations.update', null],
    ]);
  });
});
