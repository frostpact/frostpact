import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { portalNotifications } from '../../../src/core/db/schema.ts';
import { createLogger } from '../../../src/core/logger.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import {
  PURGE_NOTIFICATIONS_JOB,
  PortalNotifications,
  registerNotificationPurge,
} from '../../../src/modules/portal/notify/notifications.ts';
import { portalPerson, seedPeople, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const DAY = 86_400_000;

async function setup() {
  const e = await portalEnv(db);
  await seedPeople(db, ['sasha', 'mirek']);
  const sasha = testIdentity('sasha');
  const mirek = testIdentity('mirek');
  const service = new PortalNotifications({ db, live: e.live, now: () => e.clock.now });
  const heard: LiveEvent[] = [];
  e.live.subscribe((event) => void heard.push(event));
  return { ...e, sasha, mirek, service, heard };
}

describe('PortalNotifications', () => {
  it('writes a row and tells the bus', async () => {
    const e = await setup();
    const params = { time: '2026-11-28T10:00:00.000Z', reason: 'spam' };
    const id = await e.service.add(e.sasha, 'silenced', params);
    const rows = await db.select().from(portalNotifications);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, identityId: e.sasha, type: 'silenced', params, readAt: null });
    expect(e.heard).toEqual([{ kind: 'notice', identityId: e.sasha, notificationId: id }]);
  });

  it('writes nothing for a person who deleted their data, and tells the bus nothing', async () => {
    const e = await setup();
    // Only a person without Discord is closed for good.
    const gone = (await portalPerson(db, 'gone')).id;
    await e.identities.markErased(gone, e.clock.now);
    expect(await e.identities.erased(gone)).toBe(true);
    expect(await e.service.add(gone, 'unsilenced', {})).toBeNull();
    expect(await db.select().from(portalNotifications)).toEqual([]);
    expect(e.heard).toEqual([]);
  });

  it('lists the newest first, only the own, only the last 30 days, at most 50', async () => {
    const e = await setup();
    const realNow = e.clock.now;
    e.clock.now = new Date(realNow.getTime() - 31 * DAY);
    await e.service.add(e.sasha, 'approved', { allianceTag: 'ELM', rank: 'R2' });
    e.clock.now = realNow;
    const first = await e.service.add(e.sasha, 'approved', { allianceTag: 'ELM', rank: 'R2' });
    const second = (await e.service.add(e.sasha, 'unsilenced', {}))!;
    await e.service.add(e.mirek, 'unsilenced', {});
    const list = await e.service.list(e.sasha);
    expect(list.notifications.map((n) => n.id)).toEqual([String(second), String(first)]);
    expect(list.notifications.every((n) => !n.read)).toBe(true);
    expect(list.unread).toBe(2);
    expect(await e.service.unread(e.sasha)).toBe(2);
    for (let i = 0; i < 55; i++) await e.service.add(e.sasha, 'unsilenced', {});
    expect((await e.service.list(e.sasha)).notifications).toHaveLength(50);
  });

  it('reads up to an id, leaves the newer unread and does not touch other people', async () => {
    const e = await setup();
    await e.service.add(e.sasha, 'unsilenced', {});
    const second = (await e.service.add(e.sasha, 'unsilenced', {}))!;
    const newest = (await e.service.add(e.sasha, 'unsilenced', {}))!;
    const others = (await e.service.add(e.mirek, 'unsilenced', {}))!;
    expect(await e.service.markRead(e.sasha, second)).toBe(1);
    const list = await e.service.list(e.sasha);
    expect(list.notifications.map((n) => [n.id, n.read])).toEqual([
      [String(newest), false],
      [String(second), true],
      [String(second - 1), true],
    ]);
    expect((await e.service.get(e.mirek, others))?.read).toBe(false);
    expect(await e.service.unread(e.mirek)).toBe(1);
  });

  it('purges what is older than 30 days and gives the PortalNotification shape', async () => {
    const e = await setup();
    const realNow = e.clock.now;
    e.clock.now = new Date(realNow.getTime() - 31 * DAY);
    await e.service.add(e.sasha, 'unsilenced', {});
    await e.service.add(e.mirek, 'unsilenced', {});
    e.clock.now = realNow;
    const id = (await e.service.add(e.sasha, 'discord_linked', { discordName: 'Sasha' }))!;
    expect(await e.service.purge()).toBe(2);
    expect(await db.select().from(portalNotifications)).toHaveLength(1);
    expect(await e.service.get(e.sasha, id)).toEqual({
      id: String(id),
      type: 'discord_linked',
      params: { discordName: 'Sasha' },
      createdAt: realNow.toISOString(),
      read: false,
    });
    expect(await e.service.get(e.sasha, id + 100)).toBeNull();
    // Another person's row is never given (get is by identity).
    expect(await e.service.get(e.mirek, id)).toBeNull();
    expect(await db.select().from(portalNotifications).where(eq(portalNotifications.id, id))).toHaveLength(1);
  });

  it('registers the daily job portal.purge_notifications: it removes the rows older than 30 days and logs how many', async () => {
    const e = await setup();
    const lines: string[] = [];
    const logger = createLogger('debug', { write: (s: string) => void lines.push(s) });
    const scheduler = new Scheduler(db, logger);
    registerNotificationPurge(scheduler, e.service, logger);
    const realNow = e.clock.now;
    e.clock.now = new Date(realNow.getTime() - 31 * DAY);
    await e.service.add(e.sasha, 'unsilenced', {});
    e.clock.now = realNow;
    await e.service.add(e.sasha, 'unsilenced', {});
    expect(PURGE_NOTIFICATIONS_JOB).toBe('portal.purge_notifications');
    await scheduler.ensureRecurring(realNow);
    expect(await scheduler.tick(realNow)).toBe(1);
    expect(await db.select().from(portalNotifications)).toHaveLength(1);
    const purged = lines
      .map((l) => JSON.parse(l) as { msg?: string; removed?: number })
      .filter((l) => l.msg === 'portal notifications purged');
    expect(purged.map((l) => l.removed)).toEqual([1]);
  });
});
