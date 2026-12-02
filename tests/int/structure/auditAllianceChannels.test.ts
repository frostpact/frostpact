import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { ChannelService } from '../../../src/modules/structure/channelService.ts';
import { DAY_MS } from '../../../src/modules/structure/duration.ts';
import { TEMP_ARCHIVE_JOB, TempService } from '../../../src/modules/structure/tempService.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf, structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const admin = actorOf(0, null, 'admin', true);
const rows = async () =>
  (await db.select().from(auditLog).orderBy(asc(auditLog.id))).map((r) => [r.action, r.allianceId]);

async function env() {
  const e = await structureEnv(db, {
    alliances: [
      { tag: 'ELM', kind: 'main' },
      { tag: 'ABC', kind: 'academy' },
    ],
  });
  const elm = e.created[0]?.id ?? 0;
  const deps = { gateway: () => e.gw, managed: e.managed, alliances: e.repo, audit: e.audit };
  const scheduler = new Scheduler(db, e.logger);
  const temp = new TempService({ ...deps, db, scheduler, identities: e.identities });
  scheduler.register(TEMP_ARCHIVE_JOB, (p) => temp.handleArchive(p));
  return { ...e, elm, channels: new ChannelService(deps), temp, scheduler };
}

/** A channel row is the alliance of who changed it, a temp channel row its channel's. */
describe('the alliance of the log rows of the channels', () => {
  it('gives a channel change the alliance of its staff, none to an Admin', async () => {
    const e = await env();
    const r4 = actorOf(4, e.elm, 'r4');
    const id = await e.channels.create(r4, { name: 'war', type: 'text', categoryId: null });
    await e.channels.rename(r4, id, 'war-plans');
    await e.channels.archive(r4, id);
    await e.channels.remove(admin, id);
    const community = (await e.managed.find({ kind: 'category', key: 'community', allianceId: null }))
      ?.discordId;
    const other = await e.channels.create(admin, {
      name: 'notes',
      type: 'text',
      categoryId: community ?? null,
    });
    const category = (await e.managed.find({ kind: 'category', key: 'alliance', allianceId: e.elm }))
      ?.discordId;
    await e.channels.move(admin, other, category ?? '');
    expect(await rows()).toEqual([
      ['channel.create', e.elm],
      ['channel.rename', e.elm],
      ['channel.archive', e.elm],
      ['channel.delete', null],
      ['channel.create', null],
      ['channel.move', null],
    ]);
  });

  it('gives no alliance to an Admin who also holds the roles of an alliance', async () => {
    const e = await env();
    const both = actorOf(5, e.elm, 'admin-r5', true);
    const category = (await e.managed.find({ kind: 'category', key: 'alliance', allianceId: e.elm }))
      ?.discordId;
    const community = (await e.managed.find({ kind: 'category', key: 'community', allianceId: null }))
      ?.discordId;
    const id = await e.channels.create(both, { name: 'war', type: 'text', categoryId: category ?? null });
    await e.channels.rename(both, id, 'war-plans');
    await e.channels.move(both, id, community ?? '');
    await e.channels.archive(both, id);
    await e.channels.remove(both, id);
    expect(await rows()).toEqual([
      ['channel.create', null],
      ['channel.rename', null],
      ['channel.move', null],
      ['channel.archive', null],
      ['channel.delete', null],
    ]);
  });

  it('gives a temporary channel the alliance it belongs to, none to a shared one', async () => {
    const e = await env();
    const r5 = actorOf(5, e.elm, 'r5');
    const own = await e.temp.create(r5, { name: 'plan', durationMs: DAY_MS, shared: false }, t0);
    await e.temp.create(r5, { name: 'svs', durationMs: DAY_MS, shared: true }, t0);
    await e.temp.extend(r5, own.channelId, 1, t0);
    // The archive job of the first channel, once its time has come.
    for (let i = 0; i < 5; i++)
      if ((await e.scheduler.tick(new Date(t0.getTime() + 3 * DAY_MS))) === 0) break;
    // The two channels expire together: their archive jobs run in either order.
    const archives = (await rows()).filter(([action]) => action === 'temp.archive').sort();
    expect((await rows()).slice(0, 3)).toEqual([
      ['temp.create', e.elm],
      ['temp.create', null],
      ['temp.extend', e.elm],
    ]);
    expect(archives).toEqual(
      [
        ['temp.archive', e.elm],
        ['temp.archive', null],
      ].sort(),
    );
  });
});
