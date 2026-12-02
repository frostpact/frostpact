import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, webSessions } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { ADMIN_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import type { Me } from '../../../src/modules/admin/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { captureLogger } from '../helpers/logs.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

type Env = Awaited<ReturnType<typeof adminEnv>>;

/** A member of ELM without Discord with the given rank, approved by Vik. */
async function portalMember(
  e: Env,
  nickname: string,
  rank: 'R2' | 'R4' | 'R5',
  fid = '411111160',
): Promise<IdentityId> {
  const id = (await portalPerson(db, nickname.toLowerCase())).id;
  await e.members.submitRequest(id, e.elm.id, lookedUp(fid, { nickname }), NOW);
  const row = await e.members.approve(id, rank, testIdentity(PERSONAS.vik.id), NOW);
  if (!row) throw new Error('could not approve');
  return id;
}

const panelCookie = async (e: Env, id: string) =>
  `${ADMIN_SESSION_COOKIE}=${await e.sessions.create('admin', { kind: 'portal_member', id }, NOW)}`;

describe('the panel for a member of the portal', () => {
  it('lets an R4 without Discord in, with the rules of an R4 of the alliance', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const res = await e.get('/api/admin/me', await panelCookie(e, irina));
    expect(res.status).toBe(200);
    expect((await res.json()) as Me).toMatchObject({
      subject: { kind: 'portal_member', id: irina },
      discordName: 'Irina',
      username: null,
      role: 'R4',
      memberId: irina,
      scope: { all: false, allianceIds: [String(e.elm.id)] },
    });
  });

  it('refuses an R2 and ends the session', async () => {
    const e = await adminEnv(db);
    const cookie = await panelCookie(e, await portalMember(e, 'Sasha', 'R2'));
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
    expect(await db.$count(webSessions)).toBe(0);
  });

  it('refuses a member of the portal while the portal is closed, unless an Admin', async () => {
    const e = await adminEnv(db, {}, { portal: { open: false } });
    const irina = await portalMember(e, 'Irina', 'R4');
    expect((await e.get('/api/admin/me', await panelCookie(e, irina))).status).toBe(401);
    // Root is the Admin persona with Discord: their identity passes PortalAuth with the portal closed.
    const root = await e.identities.forDiscord(PERSONAS.root.id);
    expect((await e.get('/api/admin/me', await panelCookie(e, root))).status).toBe(200);
  });

  it('refuses every member of the portal without the portal module', async () => {
    const e = await adminEnv(db, {}, { portal: null });
    const root = await e.identities.forDiscord(PERSONAS.root.id);
    expect((await e.get('/api/admin/me', await panelCookie(e, root))).status).toBe(401);
  });

  it('refuses an erased identity', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    await e.identities.markErased(irina, NOW);
    expect((await e.get('/api/admin/me', await panelCookie(e, irina))).status).toBe(401);
  });

  it('approves a request: the actor is the identity and #bot-log names them "(portal)"', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const mirek = '300000000000000003';
    await e.request(mirek, e.elm.id, '411111113', { nickname: 'Mirek' });
    const res = await e.send(
      'POST',
      `/api/admin/requests/${testIdentity(mirek)}/approve`,
      await panelCookie(e, irina),
      { rank: 'R2' },
    );
    expect(res.status).toBe(200);
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'member.approved'));
    expect(row).toMatchObject({ actorId: irina });
    expect(row?.details).toMatchObject({ via: 'panel' });
    // e.posted: what the AuditLog of adminEnv sent to #bot-log.
    expect(e.posted.join('\n')).toContain('Irina (portal)');
    expect(e.posted.join('\n')).not.toContain(irina);
  });

  it('adds a member: the preview belongs to the identity', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const cookie = await panelCookie(e, irina);
    const start = await e.send('POST', '/api/admin/members/add', cookie, {
      userId: null,
      fid: '411111170',
      rank: 'R2',
      allianceId: String(e.elm.id),
    });
    expect(start.status).toBe(200);
    const preview = (await start.json()) as { sessionId: string };
    const cancel = await e.send('POST', `/api/admin/members/add/${preview.sessionId}/cancel`, cookie, {});
    expect(cancel.status).toBe(204);
  });

  it('keeps the preview of Irina hers: another staff member, with or without Discord, cannot cancel or confirm it', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const mine = await panelCookie(e, irina);
    const start = await e.send('POST', '/api/admin/members/add', mine, {
      userId: null,
      fid: '411111170',
      rank: 'R2',
      allianceId: String(e.elm.id),
    });
    const { sessionId } = (await start.json()) as { sessionId: string };
    const olga = await panelCookie(e, await portalMember(e, 'Olga', 'R4', '411111161'));
    const dax = await e.signIn('dax');
    for (const cookie of [olga, dax]) {
      for (const action of ['cancel', 'confirm']) {
        const res = await e.send('POST', `/api/admin/members/add/${sessionId}/${action}`, cookie, {});
        expect(res.status, action).toBe(422);
      }
    }
    // The preview is still there, and still Irina's.
    expect((await e.send('POST', `/api/admin/members/add/${sessionId}/cancel`, mine, {})).status).toBe(204);
  });

  it('ends a panel session whose portal_member id is not a uuid', async () => {
    const e = await adminEnv(db);
    const cookie = `${ADMIN_SESSION_COOKIE}=${await e.sessions.create('admin', { kind: 'portal_member', id: 'not-a-uuid' }, NOW)}`;
    expect((await e.get('/api/admin/me', cookie)).status).toBe(401);
    expect(await db.$count(webSessions)).toBe(0);
  });
});

describe('GET /auth/portal/:code', () => {
  const hand = async (e: Env, id: IdentityId) =>
    (await e.deps.portal!.loginLinks.createHandoff(id, NOW)).code;

  it('opens a panel session on the identity and goes to returnTo', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const res = await e.app.request(`/auth/portal/${await hand(e, irina)}?returnTo=%2Fadmin%2Frequests`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/admin/requests');
    const cookie = res.headers.get('Set-Cookie')!.split(';')[0]!;
    const me = (await (await e.get('/api/admin/me', cookie)).json()) as Me;
    expect(me.subject).toEqual({ kind: 'portal_member', id: irina });
  });

  it('goes to the overview when returnTo is missing or leaves /admin', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    for (const query of ['', '?returnTo=https%3A%2F%2Fevil.example', '?returnTo=%2Fadmin%2F..%2Fapi']) {
      const res = await e.app.request(`/auth/portal/${await hand(e, irina)}${query}`);
      expect(res.headers.get('Location')).toBe('/admin/overview');
    }
  });

  it('refuses a code used twice, an old one and a personal link', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const code = await hand(e, irina);
    await e.app.request(`/auth/portal/${code}`);
    const again = await e.app.request(`/auth/portal/${code}`);
    expect(again.headers.get('Location')).toBe('/admin/login?error=portal_expired');
    expect(again.headers.get('Set-Cookie')).toBeNull();
    const old = (await e.deps.portal!.loginLinks.createHandoff(irina, new Date(NOW.getTime() - 61_000))).code;
    expect((await e.app.request(`/auth/portal/${old}`)).headers.get('Location')).toBe(
      '/admin/login?error=portal_expired',
    );
    const personal = (await e.deps.portal!.loginLinks.create(irina, null, NOW)).code;
    expect((await e.app.request(`/auth/portal/${personal}`)).headers.get('Location')).toBe(
      '/admin/login?error=portal_expired',
    );
    expect((await e.app.request('/auth/portal/short')).headers.get('Location')).toBe(
      '/admin/login?error=portal_expired',
    );
  });

  it('refuses an R2 with not_staff', async () => {
    const e = await adminEnv(db);
    const sasha = await portalMember(e, 'Sasha', 'R2');
    expect((await e.app.request(`/auth/portal/${await hand(e, sasha)}`)).headers.get('Location')).toBe(
      '/admin/login?error=not_staff',
    );
  });

  it('refuses an R4 with portal_closed while the portal is closed', async () => {
    const e = await adminEnv(db, {}, { portal: { open: false } });
    const irina = await portalMember(e, 'Irina', 'R4');
    expect((await e.app.request(`/auth/portal/${await hand(e, irina)}`)).headers.get('Location')).toBe(
      '/admin/login?error=portal_closed',
    );
  });

  it('is not there without the portal module', async () => {
    const e = await adminEnv(db, {}, { portal: null });
    expect((await e.app.request('/auth/portal/' + 'a'.repeat(43))).status).toBe(404);
  });

  it('answers unavailable when the database fails, without the code in the log', async () => {
    const { logger, lines } = captureLogger();
    const e = await adminEnv(db, { logger });
    e.deps.portal!.loginLinks.consumeHandoff = () => Promise.reject(new Error('db down'));
    const code = 'b'.repeat(43);
    const res = await e.app.request(`/auth/portal/${code}`);
    expect(res.headers.get('Location')).toBe('/admin/login?error=unavailable');
    expect(lines.join('\n')).toContain('portal hand-off failed');
    expect(lines.join('\n')).not.toContain(code);
  });

  it('answers unavailable when the session cannot be written after the code was used', async () => {
    const { logger, lines } = captureLogger();
    const e = await adminEnv(db, { logger });
    const irina = await portalMember(e, 'Irina', 'R4');
    vi.spyOn(e.sessions, 'create').mockRejectedValue(new Error('db down'));
    const res = await e.app.request(`/auth/portal/${await hand(e, irina)}`);
    expect(res.headers.get('Location')).toBe('/admin/login?error=unavailable');
    expect(lines.join('\n')).toContain('admin sign-in failed');
  });

  it('reuses the panel session of the same person on a second tap, never one of someone else', async () => {
    const e = await adminEnv(db);
    const irina = await portalMember(e, 'Irina', 'R4');
    const first = await e.app.request(`/auth/portal/${await hand(e, irina)}`);
    const cookie = first.headers.get('Set-Cookie')!.split(';')[0]!;
    const again = await e.app.request(`/auth/portal/${await hand(e, irina)}?returnTo=%2Fadmin%2Frequests`, {
      headers: { cookie },
    });
    expect(again.status).toBe(302);
    expect(again.headers.get('Location')).toBe('/admin/requests');
    expect(again.headers.get('Set-Cookie')).toBeNull();
    expect(await db.$count(webSessions, eq(webSessions.subjectId, irina))).toBe(1);
    expect((await e.get('/api/admin/me', cookie)).status).toBe(200);
    // Another person taps Staff panel on the browser of Irina: a session of their own.
    const olga = await portalMember(e, 'Olga', 'R4', '411111161');
    const theirs = await e.app.request(`/auth/portal/${await hand(e, olga)}`, { headers: { cookie } });
    expect(theirs.headers.get('Set-Cookie')).not.toBeNull();
    expect(await db.$count(webSessions, eq(webSessions.subjectId, olga))).toBe(1);
    // The Discord session of the same person is another subject: the hand-off opens a portal_member session.
    const dax = await e.identities.forDiscord(PERSONAS.dax.id);
    const viaDiscord = await e.signIn('dax');
    const handed = await e.app.request(`/auth/portal/${await hand(e, dax)}`, {
      headers: { cookie: viaDiscord },
    });
    expect(handed.headers.get('Set-Cookie')).not.toBeNull();
    expect(await db.$count(webSessions, eq(webSessions.subjectId, dax))).toBe(1);
  });

  it('never writes the code in the log and writes no audit row', async () => {
    const { logger, lines } = captureLogger();
    const e = await adminEnv(db, { logger });
    const irina = await portalMember(e, 'Irina', 'R4');
    const code = await hand(e, irina);
    const res = await e.app.request(`/auth/portal/${code}`);
    // The success, not a refusal or a failure that also writes 'admin sign-in'.
    expect(res.headers.get('Location')).toBe('/admin/overview');
    expect(res.headers.get('Set-Cookie')).not.toBeNull();
    expect(lines.join('\n')).toContain('admin sign-in');
    expect(lines.join('\n')).not.toContain(code);
    expect(await db.$count(auditLog)).toBe(0);
  });

  it('refuses with not_in_server a person with Discord who left the server', async () => {
    const e = await adminEnv(db);
    const dax = await e.identities.forDiscord(PERSONAS.dax.id);
    const code = await hand(e, dax);
    e.gw.members.delete(PERSONAS.dax.id);
    expect((await e.app.request(`/auth/portal/${code}`)).headers.get('Location')).toBe(
      '/admin/login?error=not_in_server',
    );
  });

  it('allows 20 hand-offs a minute per IP, then 429; another IP goes on', async () => {
    const e = await adminEnv(db);
    const path = `/auth/portal/${'c'.repeat(43)}`;
    const ip = { 'CF-Connecting-IP': '198.51.100.9' };
    for (let i = 0; i < 20; i++) expect((await e.app.request(path, { headers: ip })).status).toBe(302);
    const over = await e.app.request(path, { headers: ip });
    expect(over.status).toBe(429);
    expect(over.headers.get('Retry-After')).not.toBeNull();
    expect((await e.app.request(path, { headers: { 'CF-Connecting-IP': '198.51.100.10' } })).status).toBe(
      302,
    );
  });

  it('Sign out everywhere ends the panel sessions of the person with both subjects', async () => {
    const e = await adminEnv(db);
    const dax = await e.identities.forDiscord(PERSONAS.dax.id);
    const viaPortal = await panelCookie(e, dax);
    const viaDiscord = await e.signIn('dax');
    const res = await e.send('POST', '/auth/logout', viaPortal, { everywhere: true });
    expect(res.status).toBe(204);
    expect((await e.get('/api/admin/me', viaDiscord)).status).toBe(401);
  });

  it('Sign out everywhere from the Discord session ends the portal_member session too (mirror)', async () => {
    const e = await adminEnv(db);
    const dax = await e.identities.forDiscord(PERSONAS.dax.id);
    const viaPortal = await panelCookie(e, dax);
    const viaDiscord = await e.signIn('dax');
    const res = await e.send('POST', '/auth/logout', viaDiscord, { everywhere: true });
    expect(res.status).toBe(204);
    expect((await e.get('/api/admin/me', viaPortal)).status).toBe(401);
    expect((await e.get('/api/admin/me', viaDiscord)).status).toBe(401);
  });

  it('Sign out everywhere of a Discord user without an identity ends only their session and creates no row', async () => {
    const e = await adminEnv(db);
    const stranger = '200000000000000999';
    expect(await e.identities.byDiscord(stranger)).toBeNull();
    const cookie = `${ADMIN_SESSION_COOKIE}=${await e.sessions.create('admin', { kind: 'discord', id: stranger }, NOW)}`;
    const res = await e.send('POST', '/auth/logout', cookie, { everywhere: true });
    expect(res.status).toBe(204);
    expect(await db.$count(webSessions, eq(webSessions.subjectId, stranger))).toBe(0);
    expect(await e.identities.byDiscord(stranger)).toBeNull();
  });
});
