import pino from 'pino';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, auditOrigin } from '../../../src/core/audit.ts';
import { alliances, auditLog } from '../../../src/core/db/schema.ts';
import { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { mention } from '../../../src/core/identity/types.ts';
import { LiveBus, type LiveEvent } from '../../../src/core/live.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
const logger = pino({ level: 'silent' });
const identities = new IdentityRepo(db);
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));
afterEach(() => vi.restoreAllMocks());

describe('AuditLog', () => {
  it('names the actor with actorName when the caller gives it', async () => {
    const posted: string[] = [];
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, identities);
    const p = await portalPerson(db, 'zed');
    await audit.record(
      { actorId: p.id, action: 'member.unregistered', target: 'Zed (portal)' },
      { actorName: 'Zed (portal)' },
    );
    expect(posted).toEqual(['📝 **member.unregistered** by Zed (portal) → Zed (portal)']);
  });

  it('stores the entry and posts it to #bot-log', async () => {
    const posted: string[] = [];
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, identities);
    await audit.record({
      actorId: testIdentity('u1'),
      action: 'setup.apply',
      target: 'server',
      details: { executed: 3 },
    });
    expect(await db.select().from(auditLog)).toMatchObject([
      { actorId: testIdentity('u1'), action: 'setup.apply', target: 'server', details: { executed: 3 } },
    ]);
    expect(posted).toEqual(['📝 **setup.apply** by <@u1> → server (executed: 3)']);
  });

  it('never fails because #bot-log is unreachable, and says the post did not go out', async () => {
    const audit = new AuditLog(
      db,
      async () => {
        throw new Error('missing channel');
      },
      logger,
      null,
      identities,
    );
    await expect(
      audit.record({ actorId: testIdentity('u2'), action: 'x', target: 'y' }),
    ).resolves.toBeUndefined();
    expect(await db.select().from(auditLog)).toHaveLength(1);
    expect(await audit.notify('budget alert')).toBe(false);
  });

  it('truncates notifications to the Discord limit, and says the post went out', async () => {
    const posted: string[] = [];
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, identities);
    expect(await audit.notify('x'.repeat(2500))).toBe(true);
    expect(posted[0]).toHaveLength(2000);
  });

  it('publishes every entry on the live bus, also when #bot-log is skipped', async () => {
    const posted: string[] = [];
    const live = new LiveBus(logger);
    const events: LiveEvent[] = [];
    live.subscribe((e) => events.push(e));
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, live, identities);
    const [elm] = await db
      .insert(alliances)
      .values({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1 })
      .returning();
    if (!elm) throw new Error('no alliance');
    await audit.record(
      { actorId: testIdentity('u1'), action: 'event.attendance', target: '<@7>' },
      { notify: false },
    );
    await audit.record({
      actorId: testIdentity('u1'),
      action: 'member.rank',
      target: '<@7>',
      allianceId: elm.id,
    });
    expect((await db.select().from(auditLog).orderBy(auditLog.id)).map((r) => r.allianceId)).toEqual([
      null,
      elm.id,
    ]);
    // The alliance is a column: #bot-log shows the same line as before.
    expect(posted).toEqual(['📝 **member.rank** by <@u1> → <@7>']);
    expect(events).toEqual([
      { kind: 'audit', action: 'event.attendance', allianceId: null },
      { kind: 'audit', action: 'member.rank', allianceId: elm.id },
    ]);
  });

  it('adds via: panel to the details of a write made inside a panel request', async () => {
    const posted: string[] = [];
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, identities);
    await auditOrigin.run('panel', async () => {
      await audit.record({
        actorId: testIdentity('u1'),
        action: 'member.rank',
        target: '<@7>',
        details: { to: 'R3' },
      });
    });
    await audit.record({
      actorId: testIdentity('u1'),
      action: 'member.rank',
      target: '<@8>',
      details: { to: 'R2' },
    });
    const rows = await db.select().from(auditLog).orderBy(auditLog.id);
    expect(rows.map((r) => r.details)).toEqual([{ to: 'R3', via: 'panel' }, { to: 'R2' }]);
    expect(posted[0]).toBe('📝 **member.rank** by <@u1> → <@7> (to: R3, via: panel)');
  });

  it('writes the bot as system and a portal person by nickname in #bot-log', async () => {
    const posted: string[] = [];
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, identities);
    const p = await portalPerson(db, 'ana');
    await audit.record({ actorId: null, action: 'giftcode.pause', target: 'gift code queue' });
    await audit.record({ actorId: testIdentity('u1'), action: 'member.rank', target: mention(p) });
    expect(posted).toEqual([
      '📝 **giftcode.pause** by system → gift code queue',
      '📝 **member.rank** by <@u1> → Portal member (portal)',
    ]);
    const rows = await db.select().from(auditLog).orderBy(auditLog.id);
    expect(rows.map((r) => r.actorId)).toEqual([null, testIdentity('u1')]);
    expect(rows[1]?.target).toBe(`<portal:${p.id}>`);
  });

  it('never fails after the row is written when the #bot-log text cannot be built', async () => {
    const posted: string[] = [];
    const warn = vi.spyOn(logger, 'warn');
    const broken = new IdentityRepo(db);
    vi.spyOn(broken, 'person').mockRejectedValue(new Error('db down'));
    vi.spyOn(broken, 'resolveTokens').mockRejectedValue(new Error('db down'));
    const audit = new AuditLog(db, async (t) => void posted.push(t), logger, null, broken);
    const p = await portalPerson(db, 'ana');
    await expect(
      audit.record({ actorId: testIdentity('u1'), action: 'member.rank', target: mention(p) }),
    ).resolves.toBeUndefined();
    await expect(
      audit.record({ actorId: null, action: 'giftcode.pause', target: 'gift code queue' }),
    ).resolves.toBeUndefined();
    expect(await db.select().from(auditLog)).toHaveLength(2);
    expect(warn.mock.calls).toEqual([
      [{ err: expect.any(Error) }, 'could not build the #bot-log text'],
      [{ err: expect.any(Error) }, 'could not build the #bot-log text'],
    ]);
    // The unresolved text: a neutral actor and the stored target.
    expect(posted).toEqual([
      '📝 **member.rank** by someone → <portal:…>',
      '📝 **giftcode.pause** by system → gift code queue',
    ]);
  });
});
