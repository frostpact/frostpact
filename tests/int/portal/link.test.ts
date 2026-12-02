import { and, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identityLinkRequests, loginLinks, portalPrefs, webSessions } from '../../../src/core/db/schema.ts';
import { PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { createPortalApp } from '../../../src/modules/portal/app.ts';
import { portalPerson } from '../../helpers/people.ts';
import { setCookie } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ANA = '300000000000000001';
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36';

async function withLink(over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over);
  const row = await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
  const { code } = await e.portalDeps.links.create(row.identityId, null, e.clock.now);
  return { e, code, id: row.identityId };
}

describe('the personal link', () => {
  it('does not use the link on GET: it sends the browser to the page that does', async () => {
    const { e, code, id } = await withLink();
    const res = await e.portalGet(`/auth/link/${code}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`/portal/link#${code}`);
    expect(await e.portalDeps.links.live(id, e.clock.now)).not.toBeNull();
  });

  it('sends a code of the wrong shape to the sign-in page', async () => {
    const e = await portalEnv(db);
    const res = await e.portalGet('/auth/link/not-a-code');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/portal/signin?error=link_expired');
  });

  it('opens a session of the person on POST, once', async () => {
    const { e, code, id } = await withLink();
    const res = await e.portalSend('POST', '/api/portal/link', { code }, null, { 'User-Agent': UA });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const set = setCookie(res, PORTAL_SESSION_COOKIE);
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/Secure/);
    const rows = await db.select().from(webSessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      area: 'portal',
      subjectKind: 'portal_member',
      subjectId: id,
      device: 'Chrome · Android',
    });
    const cookie = (set ?? '').split(';')[0] ?? null;
    expect((await e.portalGet('/api/portal/me', cookie)).status).toBe(200);
    const again = await e.portalSend('POST', '/api/portal/link', { code });
    expect(again.status).toBe(410);
    expect(await again.json()).toEqual({
      error: {
        code: 'link_expired',
        message: 'This link has expired. Ask your alliance staff for a new one.',
      },
    });
  });

  it('refuses a body that is not a code', async () => {
    const e = await portalEnv(db);
    expect((await e.portalSend('POST', '/api/portal/link', { code: 'short' })).status).toBe(400);
    expect((await e.portalSend('POST', '/api/portal/link', {})).status).toBe(400);
  });

  it('answers 403 portal_closed without using the link, which works once the portal opens', async () => {
    const { e, code, id } = await withLink({ open: false });
    const res = await e.portalSend('POST', '/api/portal/link', { code });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('portal_closed');
    expect(await e.portalDeps.links.live(id, e.clock.now)).not.toBeNull();
    expect(await db.select().from(webSessions)).toHaveLength(0);
    const { app: opened } = createPortalApp({ ...e.portalDeps, open: true });
    const res2 = await opened.request('/api/portal/link', {
      method: 'POST',
      body: JSON.stringify({ code }),
      headers: { 'Content-Type': 'application/json', 'X-Portal': '1', Origin: 'https://portal.test' },
    });
    expect(res2.status).toBe(200);
  });

  it('answers 410 link_expired for a person who left the server, with the link used', async () => {
    const { e, code } = await withLink();
    e.gw.members.delete(ANA);
    const res = await e.portalSend('POST', '/api/portal/link', { code });
    expect(res.status).toBe(410);
    expect(await db.select().from(webSessions)).toHaveLength(0);
  });

  it('ends the session the browser already had, when it was of another person', async () => {
    const { e, code, id } = await withLink();
    const other = await portalPerson(db, 'bob');
    const oldCookie = await e.portalCookie(other.id);
    const res = await e.portalSend('POST', '/api/portal/link', { code }, oldCookie);
    expect(res.status).toBe(200);
    expect(await db.select().from(webSessions).where(eq(webSessions.subjectId, other.id))).toHaveLength(0);
    // The cookie of the answer is the new session of the person of the link, the only one left.
    const token = setCookie(res, PORTAL_SESSION_COOKIE)?.split(';')[0]?.split('=')[1] ?? '';
    expect(await db.select().from(webSessions)).toEqual([
      expect.objectContaining({ tokenHash: hashToken(token), subjectId: id }),
    ]);
  });

  it('takes the limit from linksPerMinute when the server gives one (the end-to-end server raises it)', async () => {
    const e = await portalEnv(db, { linksPerMinute: 25 });
    const ip = { 'CF-Connecting-IP': '203.0.113.9' };
    for (let n = 0; n < 25; n++) expect((await e.portalGet('/auth/link/x', null, ip)).status).toBe(302);
    expect((await e.portalGet('/auth/link/x', null, ip)).status).toBe(429);
  });

  it('limits the two routes together to 20 a minute per IP (the default)', async () => {
    const e = await portalEnv(db);
    const ip = { 'CF-Connecting-IP': '203.0.113.7' };
    for (let n = 0; n < 20; n++) {
      const res = await e.portalGet('/auth/link/x', null, ip);
      expect(res.status).toBe(302);
    }
    const res = await e.portalSend('POST', '/api/portal/link', { code: 'x'.repeat(43) }, null, ip);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).not.toBeNull();
    // Another IP is not affected.
    expect((await e.portalGet('/auth/link/x', null, { 'CF-Connecting-IP': '203.0.113.8' })).status).toBe(302);
  });
});

describe('Delete my data', () => {
  it('deletes sessions, links, preferences and the pending request of the person', async () => {
    const e = await portalEnv(db);
    const row = await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const id = row.identityId;
    const bob = await portalPerson(db, 'bob');
    await e.portalCookie(id);
    await e.portalCookie(id);
    await e.portalCookie(bob.id);
    await e.portalDeps.links.create(id, null, e.clock.now);
    await e.portalDeps.links.create(bob.id, null, e.clock.now);
    await db.insert(portalPrefs).values({ identityId: id, language: 'ru' });
    await db.insert(portalPrefs).values({ identityId: bob.id, language: 'tr' });
    await db.insert(identityLinkRequests).values({
      identityId: id,
      discordUserId: '300000000000000077',
      expiresAt: new Date(e.clock.now.getTime() + 3_600_000),
    });
    await new AccountService(e.membersDeps).unregister(id);
    const mine = <T extends { identityId: unknown }>(rows: T[]) => rows.filter((r) => r.identityId === id);
    expect(mine(await db.select().from(portalPrefs))).toHaveLength(0);
    expect(mine(await db.select().from(identityLinkRequests))).toHaveLength(0);
    expect(mine(await db.select().from(loginLinks))).toHaveLength(0);
    expect(
      await db
        .select()
        .from(webSessions)
        .where(and(eq(webSessions.subjectKind, 'portal_member'), eq(webSessions.subjectId, id))),
    ).toHaveLength(0);
    // The other person keeps everything.
    expect(await db.select().from(portalPrefs)).toHaveLength(1);
    expect(await db.select().from(loginLinks)).toHaveLength(1);
    expect(await db.select().from(webSessions)).toHaveLength(1);
  });
});
