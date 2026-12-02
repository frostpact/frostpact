import { count } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identities, members } from '../../../src/core/db/schema.ts';
import { PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import type { PortalMe, RegisterPreview } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { setCookie } from '../helpers/adminEnv.ts';
import { portalEnv } from '../helpers/portalEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FID = '411111199';
const HOUR = 3_600_000;

const identityCount = async () => (await db.select({ n: count() }).from(identities))[0]?.n ?? 0;
const cookieOf = (res: Response) => (setCookie(res, PORTAL_SESSION_COOKIE) ?? '').split(';')[0] ?? null;

async function setup(over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over);
  e.provider.add({ fid: FID, nickname: 'Sasha', allianceTag: 'ELM', allianceRank: 'R3' });
  return e;
}

describe('the alliances', () => {
  it('lists the active alliances, the main one first, with no session', async () => {
    const e = await setup();
    const res = await e.portalGet('/api/portal/register/alliances');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      alliances: [
        { id: String(e.elm.id), tag: 'ELM', name: expect.any(String) },
        { id: String(e.oak.id), tag: 'OAK', name: expect.any(String) },
      ],
    });
  });

  it('puts the main alliance first, then the sisters and then the academies, each by tag', async () => {
    const e = await setup();
    await e.repo.create({ tag: 'AAA', name: 'Academy A', kind: 'academy', kid: 5678 });
    await e.repo.create({ tag: 'BBB', name: 'Sister B', kind: 'sister', kid: 5678 });
    const res = await e.portalGet('/api/portal/register/alliances');
    const { alliances } = (await res.json()) as { alliances: { tag: string }[] };
    expect(alliances.map((a) => a.tag)).toEqual(['ELM', 'BBB', 'OAK', 'AAA']);
  });
});

describe('the registration through HTTP', () => {
  it('registers a player found on Whiteout Stats and opens the session', async () => {
    const e = await setup();
    const allianceId = String(e.elm.id);
    const lookup = await e.portalSend('POST', '/api/portal/register/lookup', { allianceId, fid: FID });
    expect(lookup.status).toBe(200);
    const preview = (await lookup.json()) as RegisterPreview;
    expect(preview).toMatchObject({ kind: 'found', player: { fid: FID, nickname: 'Sasha' } });
    const res = await e.portalSend(
      'POST',
      '/api/portal/register',
      { allianceId, fid: FID, choice: { kind: 'found' } },
      null,
      { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0 Mobile Safari/537.36' },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ allianceTag: 'ELM' });
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toMatch(/HttpOnly/);
    const me = (await (await e.portalGet('/api/portal/me', cookieOf(res))).json()) as PortalMe;
    expect(me).toMatchObject({ hasDiscord: false, name: 'Sasha', member: { status: 'pending' } });
  });

  it('registers a player typed by hand when Whiteout Stats does not know them', async () => {
    const e = await setup();
    const allianceId = String(e.elm.id);
    const lookup = await e.portalSend('POST', '/api/portal/register/lookup', {
      allianceId,
      fid: '411111200',
    });
    expect(await lookup.json()).toEqual({ kind: 'manual', reason: 'not_found' });
    const res = await e.portalSend('POST', '/api/portal/register', {
      allianceId,
      fid: '411111200',
      choice: { kind: 'manual', nickname: 'Sasha', furnace: 'FC5' },
    });
    expect(res.status).toBe(200);
    const me = (await (await e.portalGet('/api/portal/me', cookieOf(res))).json()) as PortalMe;
    expect(me.member?.status).toBe('pending');
    expect((await e.members.accounts(me.identityId as never))[0]).toMatchObject({ dataSource: 'manual' });
  });

  it('refuses a Player ID of a member with Discord, with the key to sign in', async () => {
    const e = await setup();
    await e.approved('300000000000000001', e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const res = await e.portalSend('POST', '/api/portal/register/lookup', {
      allianceId: String(e.elm.id),
      fid: '411111111',
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: {
        key: 'register.signInWithDiscord',
        message: 'This player is already registered. Sign in with Discord.',
      },
    });
  });

  it('leaves no identity behind when the request is refused', async () => {
    const e = await setup();
    const other = await portalPerson(db, 'other');
    await e.members.submitRequest(other.id, e.elm.id, lookedUp(FID), e.clock.now);
    const before = await identityCount();
    const res = await e.portalSend('POST', '/api/portal/register', {
      allianceId: String(e.elm.id),
      fid: FID,
      choice: { kind: 'found' },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { key: 'register.fidTaken' } });
    expect(await identityCount()).toBe(before);
    expect(setCookie(res, PORTAL_SESSION_COOKIE)).toBeNull();
  });

  it('leaves no identity or request behind when the card cannot be sent, and a second try works', async () => {
    const e = await setup();
    const body = { allianceId: String(e.elm.id), fid: FID, choice: { kind: 'found' } };
    const rows = async () => [
      await identityCount(),
      (await db.select({ n: count() }).from(members))[0]?.n ?? 0,
    ];
    const before = await rows();
    e.gw.failOn = 'sendMessage';
    const failed = await e.portalSend('POST', '/api/portal/register', body);
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(await rows()).toEqual(before);
    expect(setCookie(failed, PORTAL_SESSION_COOKIE)).toBeNull();
    const again = await e.portalSend('POST', '/api/portal/register', body);
    expect(again.status).toBe(200);
  });

  it('lets a rejected person with their session ask again after 24 hours, with the same identity', async () => {
    const e = await setup();
    const allianceId = String(e.elm.id);
    const first = await e.portalSend('POST', '/api/portal/register', {
      allianceId,
      fid: FID,
      choice: { kind: 'found' },
    });
    const cookie = cookieOf(first);
    const me = (await (await e.portalGet('/api/portal/me', cookie)).json()) as PortalMe;
    const id = me.identityId as never;
    await e.members.reject(id, 'Not in ELM', e.clock.now);
    const body = { allianceId, fid: FID, choice: { kind: 'found' } };
    const soon = await e.portalSend('POST', '/api/portal/register', body, cookie);
    expect(soon.status).toBe(422);
    expect(await soon.json()).toMatchObject({ error: { key: 'register.tryAgainAfter' } });
    e.clock.now = new Date(e.clock.now.getTime() + 25 * HOUR);
    const before = await identityCount();
    const again = await e.portalSend('POST', '/api/portal/register', body, cookie);
    expect(again.status).toBe(200);
    expect(await identityCount()).toBe(before);
    expect((await e.members.get(id))?.status).toBe('pending');
    // The person who is signed in already keeps their cookie: no new session.
    expect(setCookie(again, PORTAL_SESSION_COOKIE)?.split(';')[0]).toBe(cookie);
  });

  it('limits the register route to 5 an hour per IP, apart from the lookup route', async () => {
    const e = await setup();
    const body = { allianceId: String(e.elm.id), fid: '12345', choice: { kind: 'found' } };
    const ip = { 'CF-Connecting-IP': '203.0.113.9' };
    for (let i = 0; i < 5; i++) {
      expect((await e.portalSend('POST', '/api/portal/register', body, null, ip)).status).toBe(400);
    }
    const sixth = await e.portalSend('POST', '/api/portal/register', body, null, ip);
    expect(sixth.status).toBe(429);
    // The lookup route has its own counter.
    const lookup = await e.portalSend(
      'POST',
      '/api/portal/register/lookup',
      { allianceId: String(e.elm.id), fid: FID },
      null,
      ip,
    );
    expect(lookup.status).toBe(200);
  });

  it('limits the lookup route to 5 an hour per IP too', async () => {
    const e = await setup();
    const ip = { 'CF-Connecting-IP': '203.0.113.10' };
    const body = { allianceId: String(e.elm.id), fid: FID };
    for (let i = 0; i < 5; i++) {
      expect((await e.portalSend('POST', '/api/portal/register/lookup', body, null, ip)).status).toBe(200);
    }
    expect((await e.portalSend('POST', '/api/portal/register/lookup', body, null, ip)).status).toBe(429);
  });

  it('answers 403 portal_closed on the registration routes', async () => {
    const e = await setup({ open: false });
    const body = { allianceId: String(e.elm.id), fid: FID };
    const answers = [
      await e.portalGet('/api/portal/register/alliances'),
      await e.portalSend('POST', '/api/portal/register/lookup', body),
      await e.portalSend('POST', '/api/portal/register', { ...body, choice: { kind: 'found' } }),
    ];
    for (const res of answers) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: 'portal_closed' } });
    }
  });

  it('shows the member as approved, with staff level 1, once the staff approves', async () => {
    const e = await setup();
    const res = await e.portalSend('POST', '/api/portal/register', {
      allianceId: String(e.elm.id),
      fid: FID,
      choice: { kind: 'found' },
    });
    const cookie = cookieOf(res);
    const me = (await (await e.portalGet('/api/portal/me', cookie)).json()) as PortalMe;
    await new ReviewService(e.membersDeps).approve(
      actorOf(5, e.elm.id, 'r5'),
      me.identityId as never,
      'R1',
      e.clock.now,
    );
    const after = (await (await e.portalGet('/api/portal/me', cookie)).json()) as PortalMe;
    expect(after.member?.status).toBe('approved');
    expect(after.staff.level).toBe(1);
  });
});
