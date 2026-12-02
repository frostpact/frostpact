import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { jobs, tempChannels } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { DAY_MS, HOUR_MS } from '../../../src/modules/structure/duration.ts';
import {
  TEMP_ARCHIVE_JOB,
  TEMP_WARNING_JOB,
  TempService,
} from '../../../src/modules/structure/tempService.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf, structureEnv } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const at = (ms: number) => new Date(t0.getTime() + ms);

async function env() {
  const e = await structureEnv(db, {
    alliances: [
      { tag: 'ELM', kind: 'main' },
      { tag: 'ABC', kind: 'academy' },
    ],
  });
  const deps = {
    db,
    gateway: () => e.gw,
    managed: e.managed,
    alliances: e.repo,
    audit: e.audit,
    identities: e.identities,
  };
  /** A fresh scheduler + service pair, as after a bot restart. */
  const boot = () => {
    const scheduler = new Scheduler(db, e.logger);
    const service = new TempService({ ...deps, scheduler });
    scheduler.register(TEMP_WARNING_JOB, (p) => service.handleWarning(p));
    scheduler.register(TEMP_ARCHIVE_JOB, (p) => service.handleArchive(p));
    return { scheduler, service };
  };
  const id = async (kind: 'category' | 'role', key: string, allianceId: number | null) =>
    (await e.managed.find({ kind, key, allianceId }))?.discordId ?? '';
  return { ...e, boot, id, elm: e.created[0]?.id ?? 0, abc: e.created[1]?.id ?? 0 };
}

describe('TempService', () => {
  it('creates an alliance temp channel and schedules warning and archive', async () => {
    const { boot, gw, elm, id } = await env();
    const { service } = boot();
    const { channelId, expiresAt } = await service.create(
      actorOf(4, elm),
      { name: 'SvS Plan', durationMs: 3 * DAY_MS, shared: false },
      t0,
    );
    expect(gw.channels.get(channelId)).toMatchObject({
      name: 'svs-plan',
      parentId: await id('category', 'alliance', elm),
    });
    expect(expiresAt).toEqual(at(3 * DAY_MS));
    const scheduled = (await db.select().from(jobs)).map((j) => [j.type, j.runAt.toISOString()]).sort();
    expect(scheduled).toEqual([
      [TEMP_ARCHIVE_JOB, at(3 * DAY_MS).toISOString()],
      [TEMP_WARNING_JOB, at(2 * DAY_MS).toISOString()],
    ]);
  });

  it('stores the creator as an identity and pings them by snowflake in the warning', async () => {
    const { boot, gw, elm } = await env();
    const { service, scheduler } = boot();
    const { channelId } = await service.create(
      actorOf(4, elm, 'creator'),
      { name: 'plan', durationMs: 3 * DAY_MS, shared: false },
      t0,
    );
    const [row] = await db.select().from(tempChannels);
    expect(row?.createdBy).toBe(testIdentity('creator'));
    await scheduler.tick(at(2 * DAY_MS));
    const warning = gw.messagesIn(channelId).at(-1);
    expect(warning?.content).toContain('<@creator>');
    expect(warning?.allowedMentions).toEqual({ users: ['creator'] });
  });

  it('warns without a mention when the creator has no Discord', async () => {
    const { boot, gw, elm } = await env();
    const { service, scheduler } = boot();
    const p = await portalPerson(db, 'ana');
    const { channelId } = await service.create(
      { ...actorOf(4, elm), identityId: p.id, discordUserId: null },
      { name: 'plan', durationMs: 3 * DAY_MS, shared: false },
      t0,
    );
    const [row] = await db.select().from(tempChannels);
    expect(row?.createdBy).toBe(p.id);
    await scheduler.tick(at(2 * DAY_MS));
    const warning = gw.messagesIn(channelId).at(-1);
    expect(warning?.content).toMatch(/^⏳ This channel will be archived/);
    expect(warning?.content).not.toContain('<@');
    expect(warning?.allowedMentions).toEqual({ users: [] });
  });

  it('enforces who can create which kind of temp channel', async () => {
    const { boot, elm } = await env();
    const { service } = boot();
    const input = { name: 'x', durationMs: HOUR_MS, shared: false };
    await expect(service.create(actorOf(1, elm), input, t0)).rejects.toThrow(/Only R4s and R5s/);
    await expect(service.create(actorOf(0, null, 'a', true), input, t0)).rejects.toThrow(/Only R4s and R5s/);
    await expect(service.create(actorOf(4, elm), { ...input, shared: true }, t0)).rejects.toThrow(
      /Only R5s and Admins/,
    );
  });

  it('opens shared WAR ROOM channels only to the chosen alliances', async () => {
    const { boot, gw, elm, abc, id } = await env();
    const { service } = boot();
    const { channelId } = await service.create(
      actorOf(5, elm),
      { name: 'joint-svs', durationMs: DAY_MS, shared: true, allianceIds: [elm] },
      t0,
    );
    const channel = gw.channels.get(channelId);
    expect(channel?.parentId).toBe(await id('category', 'war-room', null));
    const targets = channel?.overwrites.map((o) => o.id) ?? [];
    expect(targets).toContain(await id('role', 'member', elm));
    expect(targets).not.toContain(await id('role', 'member', abc));
  });

  it('warns, then archives at expiry even after a restart', async () => {
    const { boot, gw, elm, id } = await env();
    const { service, scheduler } = boot();
    const { channelId } = await service.create(
      actorOf(4, elm, 'creator'),
      { name: 'plan', durationMs: 3 * DAY_MS, shared: false },
      t0,
    );
    await scheduler.tick(at(2 * DAY_MS));
    const warning = gw.messagesIn(channelId).at(-1);
    expect(warning?.content).toContain('<@creator>');
    expect(warning?.allowedMentions).toEqual({ users: ['creator'] });
    expect(warning?.components?.[0]?.components).toHaveLength(3);

    const restarted = boot();
    await restarted.scheduler.tick(at(3 * DAY_MS));
    expect(gw.channels.get(channelId)?.parentId).toBe(await id('category', 'archive', null));
    expect(await db.select().from(tempChannels)).toEqual([]);
  });

  it('ignores jobs made obsolete by an extension', async () => {
    const { boot, gw, elm, id } = await env();
    const { service, scheduler } = boot();
    const r4 = actorOf(4, elm);
    const { channelId } = await service.create(r4, { name: 'plan', durationMs: DAY_MS, shared: false }, t0);
    const extended = await service.extend(r4, channelId, 3, at(HOUR_MS));
    expect(extended).toEqual(at(4 * DAY_MS));
    await scheduler.tick(at(DAY_MS));
    expect(gw.channels.get(channelId)?.parentId).toBe(await id('category', 'alliance', elm));
    await scheduler.tick(at(4 * DAY_MS));
    expect(gw.channels.get(channelId)?.parentId).toBe(await id('category', 'archive', null));
  });

  it('only lets the creator, alliance staff or admins extend', async () => {
    const { boot, elm, abc } = await env();
    const { service } = boot();
    const { channelId } = await service.create(
      actorOf(4, elm, 'creator'),
      { name: 'plan', durationMs: DAY_MS, shared: false },
      t0,
    );
    await expect(service.extend(actorOf(1, elm), channelId, 1, t0)).rejects.toThrow(/permission/);
    await expect(service.extend(actorOf(5, abc), channelId, 1, t0)).rejects.toThrow(/permission/);
    await expect(service.extend(actorOf(5, elm), channelId, 1, t0)).resolves.toBeInstanceOf(Date);
  });

  it('lets the creator extend after a demotion, and a creator without Discord too', async () => {
    const { boot, elm } = await env();
    const { service } = boot();
    const input = { name: 'plan', durationMs: DAY_MS, shared: false };
    const { channelId } = await service.create(actorOf(4, elm, 'creator'), input, t0);
    // The same person, now R1: only being the creator lets them in.
    await expect(service.extend(actorOf(1, elm, 'creator'), channelId, 1, t0)).resolves.toEqual(
      at(2 * DAY_MS),
    );
    const ana = await portalPerson(db, 'ana');
    const creator = { ...actorOf(4, elm), identityId: ana.id, discordUserId: null };
    const own = await service.create(creator, { ...input, name: 'ana-plan' }, t0);
    await expect(service.extend({ ...creator, level: 1 }, own.channelId, 1, t0)).resolves.toEqual(
      at(2 * DAY_MS),
    );
  });

  it('forgets temp channels deleted by hand', async () => {
    const { boot, gw, elm } = await env();
    const { service, scheduler } = boot();
    const { channelId } = await service.create(
      actorOf(4, elm),
      { name: 'plan', durationMs: HOUR_MS, shared: false },
      t0,
    );
    await gw.deleteChannel(channelId);
    await scheduler.tick(at(HOUR_MS));
    expect(await db.select().from(tempChannels).where(eq(tempChannels.channelId, channelId))).toEqual([]);
  });

  it('lets an Admin without an alliance target one, but not an R4 of another', async () => {
    const { boot, gw, elm, abc, id } = await env();
    const { service } = boot();
    const admin = actorOf(0, null, 'admin', true);
    const { channelId } = await service.create(
      admin,
      { name: 'plan', durationMs: HOUR_MS, shared: false, allianceId: elm },
      t0,
    );
    expect(gw.channels.get(channelId)?.parentId).toBe(await id('category', 'alliance', elm));
    await expect(
      service.create(
        actorOf(4, abc),
        { name: 'plan', durationMs: HOUR_MS, shared: false, allianceId: elm },
        t0,
      ),
    ).rejects.toThrow(/Only R4s and R5s/);
  });
});
