import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { auditLog, identities, members, playerAccounts, alliances } from '../../../src/core/db/schema.ts';
import { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { plain } from '../../../src/core/text.ts';
import { isIdentityId } from '../../../src/core/identity/types.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const h = openTestDb();

/** Waits until a session of this database waits on a lock (the second link behind the first), at most 5 seconds. */
async function someoneWaitsOnALock(): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const { rows } = await h.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('the second link never waited on the first');
}

describe('IdentityRepo', () => {
  let repo: IdentityRepo;
  beforeEach(async () => {
    await truncateAll(h.db);
    repo = new IdentityRepo(h.db);
  });

  it('creates an identity for a new Discord user once, and finds it after', async () => {
    const a = await repo.forDiscord('900000000000000001');
    expect(isIdentityId(a)).toBe(true);
    expect(await repo.forDiscord('900000000000000001')).toBe(a);
    expect(await new IdentityRepo(h.db).byDiscord('900000000000000001')).toBe(a);
    expect(await repo.byDiscord('900000000000000002')).toBeNull();
  });

  it('gives the same identity to two first calls at the same time', async () => {
    const [a, b] = await Promise.all([
      repo.forDiscord('900000000000000003'),
      repo.forDiscord('900000000000000003'),
    ]);
    expect(a).toBe(b);
  });

  it('reads people with and without Discord', async () => {
    const p = await portalPerson(h.db, 'ana');
    const map = await repo.people([testIdentity('u1'), p.id]);
    expect(map.get(testIdentity('u1'))).toEqual({ id: testIdentity('u1'), discordUserId: 'u1' });
    expect(map.get(p.id)).toEqual(p);
    expect(await repo.person(testIdentity('nobody'))).toBeNull();
  });

  it('resolves stored arguments written before and after the migration', async () => {
    expect(await repo.resolveArg('u1')).toBe(testIdentity('u1'));
    expect(await repo.resolveArg(testIdentity('u1'))).toBe(testIdentity('u1'));
    expect(await repo.resolveArg('nobody-known')).toBeNull();
  });

  it('writes Discord text: a mention, or the main nickname with (portal)', async () => {
    const p = await portalPerson(h.db, 'ana');
    const [a] = await h.db
      .insert(alliances)
      .values({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1 })
      .returning();
    await h.db.insert(members).values({ identityId: p.id, allianceId: a!.id, status: 'approved' });
    await h.db.insert(playerAccounts).values({
      fid: '1',
      identityId: p.id,
      kind: 'main',
      nickname: 'Ana',
      dataSource: 'manual',
    });
    expect(await repo.discordText({ id: testIdentity('u1'), discordUserId: 'u1' })).toBe('<@u1>');
    expect(await repo.discordText(p)).toBe('Ana (portal)');
    expect(await repo.resolveTokens(`by <portal:${p.id}> for <@u1>`)).toBe('by Ana (portal) for <@u1>');
  });

  it('finds an identity given in uppercase, and answers in lowercase', async () => {
    const id = testIdentity('u1');
    const upper = id.toUpperCase() as typeof id;
    expect(await repo.person(upper)).toEqual({ id, discordUserId: 'u1' });
    expect((await repo.people([upper])).get(id)).toEqual({ id, discordUserId: 'u1' });
    expect(await repo.resolveArg(upper)).toBe(id);
  });

  it('refuses an identity id where a Discord user id is expected', async () => {
    const id = testIdentity('u1');
    await expect(repo.forDiscord(id)).rejects.toThrow('forDiscord');
    await expect(repo.byDiscord(id)).rejects.toThrow('byDiscord');
  });

  it('escapes the markdown of a nickname in Discord text', async () => {
    const p = await portalPerson(h.db, 'md');
    const [a] = await h.db
      .insert(alliances)
      .values({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1 })
      .returning();
    await h.db.insert(members).values({ identityId: p.id, allianceId: a!.id, status: 'approved' });
    await h.db.insert(playerAccounts).values({
      fid: '2',
      identityId: p.id,
      kind: 'main',
      nickname: '**b** [x](https://e.com)',
      dataSource: 'manual',
    });
    const expected = `${plain('**b** [x](https://e.com)')} (portal)`;
    expect(expected).not.toContain('**b**');
    expect(await repo.discordText(p)).toBe(expected);
    expect(await repo.resolveTokens(`<portal:${p.id}>`)).toBe(expected);
  });

  it('names a portal person without a main account "Portal member"', async () => {
    const p = await portalPerson(h.db, 'ghost');
    expect(await repo.discordText(p)).toBe('Portal member (portal)');
  });
});

describe('IdentityRepo for the portal', () => {
  const SF = '900000000000000011';
  const SF2 = '900000000000000012';
  let repo: IdentityRepo;
  beforeEach(async () => {
    await truncateAll(h.db);
    repo = new IdentityRepo(h.db);
  });

  it('creates a person without Discord', async () => {
    const id = await repo.createPortal();
    expect(await repo.person(id)).toEqual({ id, discordUserId: null });
  });

  it('gives a person of the portal a Discord account nobody used', async () => {
    const id = await repo.createPortal();
    expect(await repo.linkDiscord(id, SF)).toBe('linked');
    expect(await repo.byDiscord(SF)).toBe(id);
    expect(await repo.linkDiscord(id, SF)).toBe('already');
  });

  it('takes the snowflake of an identity nothing points to, and forgets it in the cache', async () => {
    const empty = await repo.forDiscord(SF);
    expect(await repo.byDiscord(SF)).toBe(empty); // now in the cache
    const id = await repo.createPortal();
    expect(await repo.linkDiscord(id, SF)).toBe('linked');
    expect(await repo.person(empty)).toBeNull();
    expect(await repo.byDiscord(SF)).toBe(id);
  });

  it('refuses a snowflake whose identity has data, and changes nothing', async () => {
    const other = await repo.forDiscord(SF);
    await h.db.insert(auditLog).values({ actorId: other, action: 'x.test', target: 'x' });
    const id = await repo.createPortal();
    expect(await repo.linkDiscord(id, SF)).toBe('conflict');
    expect(await repo.person(id)).toEqual({ id, discordUserId: null });
    expect(await repo.byDiscord(SF)).toBe(other);
  });

  it('never replaces the Discord account of a person', async () => {
    const id = await repo.forDiscord(SF);
    expect(await repo.linkDiscord(id, SF2)).toBe('has_discord');
  });

  it('marks erased only a person without Discord, and deletes an identity only when nothing points to it', async () => {
    const portal = await repo.createPortal();
    const discord = await repo.forDiscord(SF);
    await repo.markErased(portal);
    await repo.markErased(discord);
    expect(await repo.erased(portal)).toBe(true);
    expect(await repo.erased(discord)).toBe(false);
    const used = await repo.createPortal();
    await h.db.insert(auditLog).values({ actorId: used, action: 'x.test', target: 'x' });
    expect(await repo.deleteIfUnused(used)).toBe(false);
    expect(await repo.deleteIfUnused(await repo.createPortal())).toBe(true);
  });

  it('reads nothing for no ids, nobody for an unknown uuid, and names an unknown or repeated token', async () => {
    const select = vi.spyOn(h.db, 'select');
    expect(await repo.people([])).toEqual(new Map());
    expect(select).not.toHaveBeenCalled();
    select.mockRestore();
    expect(await repo.resolveArg(testIdentity('nobody'))).toBeNull();
    const p = await portalPerson(h.db, 'ana');
    const [a] = await h.db
      .insert(alliances)
      .values({ tag: 'ELM', name: 'ELM', kind: 'main', kid: 1 })
      .returning();
    await h.db.insert(members).values({ identityId: p.id, allianceId: a!.id, status: 'approved' });
    await h.db
      .insert(playerAccounts)
      .values({ fid: '1', identityId: p.id, kind: 'main', nickname: 'Ana', dataSource: 'manual' });
    const ghost = testIdentity('nobody');
    expect(
      await repo.resolveTokens(`<portal:${p.id}> to <portal:${ghost}>, again <portal:${p.id.toUpperCase()}>`),
    ).toBe('Ana (portal) to Portal member (portal), again Ana (portal)');
    // A token in capitals alone: no token in lower case gives its name a key.
    expect(await repo.resolveTokens(`by <portal:${p.id.toUpperCase()}>`)).toBe('by Ana (portal)');
  });

  it('answers conflict to a link that loses the snowflake to one running at the same time', async () => {
    // The first link is held open (its UPDATE done, not committed) while the second one runs, so the overlap is certain.
    for (const existing of [false, true]) {
      await truncateAll(h.db);
      if (existing) await repo.forDiscord(SF);
      const a = await repo.createPortal();
      const b = await repo.createPortal();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const holding = new Promise<void>((r) => (held = r));
      const first = h.db.transaction(async (tx) => {
        if (existing) await tx.delete(identities).where(eq(identities.discordUserId, SF));
        await tx.update(identities).set({ discordUserId: SF }).where(eq(identities.id, a));
        held();
        await gate;
      });
      await holding;
      const second = repo.linkDiscord(b, SF);
      await someoneWaitsOnALock(); // the second one is now waiting on the first
      release();
      await first;
      expect(await second).toBe('conflict');
      expect(await new IdentityRepo(h.db).byDiscord(SF)).toBe(a);
      expect(await repo.person(b)).toEqual({ id: b, discordUserId: null });
    }
  });
});
