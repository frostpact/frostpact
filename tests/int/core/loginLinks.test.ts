import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loginLinks } from '../../../src/core/db/schema.ts';
import { LoginLinks } from '../../../src/core/web/loginLinks.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
const links = new LoginLinks(db);
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const DAY = 86_400_000;

describe('LoginLinks', () => {
  it('gives a code once and lets it in once, for 7 days', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const { code, expiresAt } = await links.create(p.id, null, now);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime() - now.getTime()).toBe(7 * DAY);
    const [row] = await db.select().from(loginLinks);
    expect(row!.tokenHash).toBe(hashToken(code));
    expect(await links.consume(code, new Date(now.getTime() + DAY))).toBe(p.id);
    expect(await links.consume(code, new Date(now.getTime() + DAY))).toBeNull();
  });

  it('refuses an expired code and keeps one live link per person', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const first = await links.create(p.id, null, now);
    const second = await links.create(p.id, null, now);
    expect(await links.consume(first.code, now)).toBeNull();
    expect(await links.consume(second.code, new Date(now.getTime() + 7 * DAY))).toBeNull();
    expect(await links.live(p.id, now)).toEqual({ expiresAt: second.expiresAt });
  });

  it('lets two clicks on the same code open one session only', async () => {
    const p = await portalPerson(db, 'ana');
    const { code } = await links.create(p.id, null);
    const results = await Promise.all([links.consume(code), links.consume(code)]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });

  it('refuses a code of the wrong shape', async () => {
    expect(await links.consume('short')).toBeNull();
    expect(await links.consume('!'.repeat(43))).toBeNull();
  });

  it('has no live link once used, expired or revoked', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const { code } = await links.create(p.id, null, now);
    expect(await links.live(p.id, new Date(now.getTime() + 8 * DAY))).toBeNull();
    await links.consume(code, now);
    expect(await links.live(p.id, now)).toBeNull();
    await links.create(p.id, null, now);
    expect(await links.revokeIdentity(p.id)).toBe(2); // the used link and the new one
    expect(await links.live(p.id, now)).toBeNull();
  });

  it('purges the links used or expired for more than a day, and keeps the others', async () => {
    const a = await portalPerson(db, 'ana');
    const b = await portalPerson(db, 'bea');
    const c = await portalPerson(db, 'cleo');
    const t0 = new Date('2026-12-01T10:00:00Z');
    const used = await links.create(a.id, null, t0);
    await links.consume(used.code, t0);
    await links.create(b.id, null, t0); // expires at t0 + 7 days
    await links.create(c.id, null, new Date(t0.getTime() + 6 * DAY));
    // At t0 + 2 days: the used link was used more than a day ago; the others are live.
    expect(await links.purge(new Date(t0.getTime() + 2 * DAY))).toBe(1);
    // At t0 + 9 days: the second expired two days ago; the third is live.
    expect(await links.purge(new Date(t0.getTime() + 9 * DAY))).toBe(1);
    expect(await db.select().from(loginLinks)).toHaveLength(1);
  });
});

describe('the hand-off to the panel', () => {
  it('gives a code of 60 seconds that lets in once', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const { code, expiresAt } = await links.createHandoff(p.id, now);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime() - now.getTime()).toBe(60_000);
    const [row] = await db.select().from(loginLinks);
    expect(row).toMatchObject({ purpose: 'staff', createdBy: p.id });
    expect(row!.tokenHash).toBe(hashToken(code));
    expect(await links.consumeHandoff(code, new Date(now.getTime() + 59_000))).toBe(p.id);
    expect(await links.consumeHandoff(code, new Date(now.getTime() + 59_000))).toBeNull();
  });

  it('refuses a code after 60 seconds', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const { code } = await links.createHandoff(p.id, now);
    expect(await links.consumeHandoff(code, new Date(now.getTime() + 60_000))).toBeNull();
  });

  it('never mixes with the personal links', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const personal = await links.create(p.id, null, now);
    const handoff = await links.createHandoff(p.id, now);
    // A personal link is not a hand-off and the other way round.
    expect(await links.consumeHandoff(personal.code, now)).toBeNull();
    expect(await links.consume(handoff.code, now)).toBeNull();
    // The hand-off does not show as the live link of the member portal route, and a new personal link does not delete it.
    expect(await links.live(p.id, now)).toEqual({ expiresAt: personal.expiresAt });
    await links.create(p.id, null, now);
    expect(await links.consumeHandoff(handoff.code, now)).toBe(p.id);
  });

  it('keeps two codes made one after the other (two taps, two tabs)', async () => {
    const p = await portalPerson(db, 'ana');
    const now = new Date('2026-12-01T10:00:00Z');
    const first = await links.createHandoff(p.id, now);
    const second = await links.createHandoff(p.id, now);
    expect(await links.consumeHandoff(first.code, now)).toBe(p.id);
    expect(await links.consumeHandoff(second.code, now)).toBe(p.id);
  });

  it('is refused by the database for an unknown purpose', async () => {
    const p = await portalPerson(db, 'ana');
    await expect(
      db.execute(
        sql`insert into login_links (token_hash, identity_id, purpose, expires_at) values ('x', ${p.id}, 'other', now())`,
      ),
    ).rejects.toMatchObject({ cause: { constraint: 'login_links_purpose' } });
  });
});
