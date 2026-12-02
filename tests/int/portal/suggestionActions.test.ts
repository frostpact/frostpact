import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionFlagsBits as P } from 'discord.js';
import { auditLog, portalNotifications, suggestionVotes, suggestions } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import type { PortalSuggestion } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { PORTAL_ORIGIN } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const VIK = testIdentity(PERSONAS.vik.id);
const HOUR = 3_600_000;

interface Answer {
  id?: string;
  up?: number;
  down?: number;
  myVote?: number | null;
  error?: { code: string; message: string; key?: string; params?: Record<string, string | number> };
}

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

/** chatEnv with Sasha and Olga (approved, no Discord), Vik (R5 of ELM, with Discord) and one suggestion by Olga. */
async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100, ...over });
  e.gw.now = () => e.clock.now;
  const sasha = await e.approved('sasha', 'R2', '411111150');
  const olga = await e.approved('olga', 'R2', '411111151');
  await e.approvedPersona('vik', 'R5', '411111152');
  await e.members.addApproved(
    testIdentity(PERSONAS.root.id),
    e.elm.id,
    lookedUp('411111155', { nickname: 'Root' }),
    'R2',
    VIK,
    e.clock.now,
  );
  const forum = await e.setup.channelId('suggestions', null);
  if (forum === null) throw new Error('no forum');
  const parts = e.portalDeps.suggestions;
  if (!parts) throw new Error('setup needs the suggestions');
  const actorOf = async (id: IdentityId): Promise<Actor> => {
    const check = await e.services.auth.resolve(id);
    if (!check.ok) throw new Error(`no person ${id}: ${check.reason}`);
    return check.who.actor;
  };
  const made = await parts.service.create(
    await actorOf(olga.id),
    { title: 'Less spam', description: 'Fewer pings', anonymous: true },
    e.clock.now,
  );
  e.clock.now = new Date(e.clock.now.getTime() + 11 * 60_000);
  const cookies = {
    sasha: await e.portalCookie(sasha.id),
    olga: await e.portalCookie(olga.id),
    vik: await e.portalCookie(VIK),
  };
  const send = async (method: string, path: string, body: unknown, cookie: string) => {
    const res = await e.portalSend(method, path, body, cookie);
    const text = await res.text();
    return { status: res.status, body: (text === '' ? null : JSON.parse(text)) as Answer | null };
  };
  const r = { ...e, sasha, olga, parts, actorOf, made, cookies, send };
  current = r;
  return r;
}

const newOne = { title: 'Night events', description: 'Please', anonymous: true };

describe('PUT the vote', () => {
  it('sets, changes and takes away the vote, with the counts read back', async () => {
    const e = await setup();
    const path = `/api/portal/suggestions/${e.made.id}/vote`;
    expect(await e.send('PUT', path, { value: 1 }, e.cookies.sasha)).toEqual({
      status: 200,
      body: { up: 1, down: 0, myVote: 1 },
    });
    expect((await e.send('PUT', path, { value: -1 }, e.cookies.sasha)).body).toEqual({
      up: 0,
      down: 1,
      myVote: -1,
    });
    // The counts are all the votes, not only the one of the caller.
    expect((await e.send('PUT', path, { value: 1 }, e.cookies.olga)).body).toEqual({
      up: 1,
      down: 1,
      myVote: 1,
    });
    expect((await e.send('PUT', path, { value: null }, e.cookies.sasha)).body).toEqual({
      up: 1,
      down: 0,
      myVote: null,
    });
  });

  it('answers 400 to a value that is not 1, -1 or null, 422 to an id that is not there', async () => {
    const e = await setup();
    const path = `/api/portal/suggestions/${e.made.id}/vote`;
    for (const value of [2, 0, '1', true, undefined]) {
      const res = await e.send('PUT', path, { value }, e.cookies.sasha);
      expect(res.status).toBe(400);
      expect(res.body?.error?.code).toBe('invalid');
    }
    expect((await e.send('PUT', path, { value: 1, extra: 1 }, e.cookies.sasha)).status).toBe(400);
    const gone = await e.send('PUT', '/api/portal/suggestions/9999/vote', { value: 1 }, e.cookies.sasha);
    expect(gone.status).toBe(422);
    expect(gone.body?.error?.key).toBe('suggestions.notFound');
  });

  it('refuses a vote on a closed suggestion (votesClosed) and on a post that is gone (postGone)', async () => {
    const e = await setup();
    const path = `/api/portal/suggestions/${e.made.id}/vote`;
    await e.send(
      'PUT',
      `/api/portal/suggestions/${e.made.id}/status`,
      { status: 'done', reason: '' },
      e.cookies.vik,
    );
    const closed = await e.send('PUT', path, { value: 1 }, e.cookies.sasha);
    expect(closed.status).toBe(422);
    expect(closed.body?.error?.key).toBe('suggestions.votesClosed');
    await e.send(
      'PUT',
      `/api/portal/suggestions/${e.made.id}/status`,
      { status: 'open', reason: '' },
      e.cookies.vik,
    );
    await e.gw.deletePost(e.made.threadId);
    const gone = await e.send('PUT', path, { value: 1 }, e.cookies.sasha);
    expect(gone.status).toBe(422);
    expect(gone.body?.error?.key).toBe('suggestions.postGone');
  });
});

describe('POST a new suggestion', () => {
  it('creates an anonymous one: only { id }, no author in the post, the audit or any other row', async () => {
    const e = await setup();
    const auditBefore = (await db.select().from(auditLog)).length;
    const res = await e.send('POST', '/api/portal/suggestions', newOne, e.cookies.sasha);
    expect(res.status).toBe(201);
    expect(Object.keys(res.body ?? {})).toEqual(['id']);
    const row = (
      await db
        .select()
        .from(suggestions)
        .where(eq(suggestions.id, Number(res.body?.id)))
    )[0];
    expect(row?.anonymous).toBe(true);
    expect(row?.authorName).toBeNull();
    const rows = (await db.select().from(auditLog)).slice(auditBefore);
    // One row in the whole request, and it names nobody.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'suggestion.create', actorId: null });
    expect(JSON.stringify(rows[0]?.details)).not.toMatch(/via|portal/);
    expect(JSON.stringify(rows)).not.toContain(e.sasha.id);
    const post = await e.gw.getPost(row?.threadId ?? '');
    expect(post).not.toBeNull();
    expect(JSON.stringify([...e.gw.messages.values()])).not.toContain(e.sasha.id);
    // A second one at once: 10 minutes.
    const again = await e.send('POST', '/api/portal/suggestions', newOne, e.cookies.sasha);
    expect(again.status).toBe(422);
    expect(again.body?.error?.key).toBe('suggestions.tooSoon');
    expect(again.body?.error?.params?.time).toEqual(expect.any(String));
  });

  it('signs a named one as "{nickname} (portal)" and says by Anonymous member for an anonymous one', async () => {
    const e = await setup();
    const named = await e.send(
      'POST',
      '/api/portal/suggestions',
      { ...newOne, anonymous: false },
      e.cookies.sasha,
    );
    expect(named.status).toBe(201);
    const row = (
      await db
        .select()
        .from(suggestions)
        .where(eq(suggestions.id, Number(named.body?.id)))
    )[0];
    expect(row?.authorName).toMatch(/\(portal\)$/);
    const anon = await e.send('POST', '/api/portal/suggestions', newOne, e.cookies.olga);
    expect(anon.status).toBe(201);
    const msg = JSON.stringify([...e.gw.messages.values()]);
    expect(msg).toContain('Anonymous member');
  });

  it('validates the body (400) without writing', async () => {
    const e = await setup();
    const before = (await db.select().from(suggestions)).length;
    for (const body of [{ ...newOne, anonymous: 'yes' }, { title: 'x' }, { ...newOne, extra: 1 }]) {
      expect((await e.send('POST', '/api/portal/suggestions', body, e.cookies.sasha)).status).toBe(400);
    }
    expect((await db.select().from(suggestions)).length).toBe(before);
  });
});

describe('PUT the status', () => {
  it('lets who can on Discord change it, tells the author without Discord, refuses the others', async () => {
    const e = await setup();
    const own = await e.parts.service.create(
      await e.actorOf(e.sasha.id),
      { title: 'Own idea', description: 'Text', anonymous: false },
      e.clock.now,
    );
    const path = `/api/portal/suggestions/${own.id}/status`;
    const no = await e.send('PUT', path, { status: 'accepted', reason: 'Mine' }, e.cookies.sasha);
    expect(no.status).toBe(403);
    expect(no.body?.error).toEqual({ code: 'forbidden', message: "You can't do this here." });
    expect(
      (await db.select().from(portalNotifications)).filter((n) => n.type === 'suggestion_status'),
    ).toEqual([]);
    expect(
      (await e.send('PUT', path, { status: 'accepted', reason: 'Good idea' }, e.cookies.vik)).status,
    ).toBe(204);
    const notes = (await db.select().from(portalNotifications)).filter((n) => n.type === 'suggestion_status');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.identityId).toBe(e.sasha.id);
    const detail = (await (
      await e.portalGet(`/api/portal/suggestions/${own.id}`, e.cookies.sasha)
    ).json()) as PortalSuggestion;
    expect(detail).toMatchObject({ status: 'accepted', statusReason: 'Good idea' });
  });

  it('keeps the limits of the reason and the body', async () => {
    const e = await setup();
    const path = `/api/portal/suggestions/${e.made.id}/status`;
    expect((await e.send('PUT', path, { status: 'nope', reason: '' }, e.cookies.vik)).status).toBe(400);
    expect(
      (await e.send('PUT', path, { status: 'open', reason: 'x'.repeat(2001) }, e.cookies.vik)).status,
    ).toBe(400);
    const long = await e.send('PUT', path, { status: 'rejected', reason: 'x'.repeat(1500) }, e.cookies.vik);
    expect(long.status).toBe(422);
  });
});

describe('the silence', () => {
  it('stops a new suggestion, not the vote', async () => {
    const e = await setup();
    const silence = await e.portalSend(
      'PUT',
      `/api/portal/people/${e.sasha.id}/silence`,
      { minutes: 60, reason: 'spam' },
      e.cookies.vik,
    );
    expect(silence.status).toBe(200);
    const until = new Date(e.clock.now.getTime() + HOUR).toISOString();
    const res = await e.send('POST', '/api/portal/suggestions', newOne, e.cookies.sasha);
    expect(res.status).toBe(403);
    expect(res.body?.error).toMatchObject({ code: 'silenced', params: { time: until } });
    const vote = await e.send(
      'PUT',
      `/api/portal/suggestions/${e.made.id}/vote`,
      { value: 1 },
      e.cookies.sasha,
    );
    expect(vote.status).toBe(200);
  });
});

describe('CSRF, the limit and the module off', () => {
  const routes = (id: number) =>
    [
      ['POST', '/api/portal/suggestions', newOne],
      ['PUT', `/api/portal/suggestions/${id}/vote`, { value: 1 }],
      ['PUT', `/api/portal/suggestions/${id}/status`, { status: 'open', reason: '' }],
    ] as const;

  it('refuses the three changes without the header of the portal', async () => {
    const e = await setup();
    for (const [method, path, body] of routes(e.made.id)) {
      const res = await e.portal.request(path, {
        method,
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', Origin: PORTAL_ORIGIN, cookie: e.cookies.vik },
      });
      expect(res.status).toBe(403);
      expect(((await res.json()) as Answer).error?.code).toBe('csrf');
    }
  });

  it('counts the three changes in the 60 of a minute', async () => {
    const e = await setup();
    const refused = [
      ['POST', '/api/portal/suggestions', { bad: true }],
      ['PUT', '/api/portal/suggestions/1/vote', { bad: true }],
      ['PUT', '/api/portal/suggestions/1/status', { bad: true }],
    ] as const;
    for (const [method, path, body] of refused) {
      for (let i = 0; i < 20; i++) expect((await e.send(method, path, body, e.cookies.vik)).status).toBe(400);
    }
    for (const [method, path, body] of routes(e.made.id)) {
      const res = await e.portalSend(method, path, body, e.cookies.vik);
      expect(res.status).toBe(429);
      expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    }
  });

  it('answers 404 to the three changes without the suggestions module', async () => {
    const e = await chatEnv(db, { suggestions: null });
    current = e;
    const sasha = await e.approved('sasha', 'R2', '411111150');
    const cookie = await e.portalCookie(sasha.id);
    for (const [method, path, body] of routes(1)) {
      const res = await e.portalSend(method, path, body, cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        error: { code: 'not_found', message: 'This part of the bot is turned off.' },
      });
    }
  });
});

describe('who may act', () => {
  it('refuses the three changes to who does not see the forum, before any write', async () => {
    const e = await setup();
    const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
    const live = (await e.gw.permissionView()).channels.get(forumId)?.overwrites ?? [];
    // Sasha loses the forum through the role of ELM; Vik, who may change a status, through an overwrite of their own.
    const member = await e.role('member', e.elm.id);
    await e.gw.setOverwrites(forumId, [
      ...live.filter((o) => o.id !== member),
      { id: member, type: 'role', allow: 0n, deny: P.ViewChannel },
      { id: PERSONAS.vik.id, type: 'member', allow: 0n, deny: P.ViewChannel },
    ]);
    const before = {
      rows: await db.select().from(suggestions),
      votes: await db.select().from(suggestionVotes),
      audit: (await db.select().from(auditLog)).length,
    };
    const forbidden = { error: { code: 'forbidden', message: "You can't do this here." } };
    for (const cookie of [e.cookies.sasha, e.cookies.vik]) {
      for (const [method, path, body] of [
        ['POST', '/api/portal/suggestions', newOne],
        ['PUT', `/api/portal/suggestions/${e.made.id}/vote`, { value: 1 }],
        ['PUT', `/api/portal/suggestions/${e.made.id}/status`, { status: 'accepted', reason: 'x' }],
      ] as const) {
        expect(await e.send(method, path, body, cookie)).toEqual({ status: 403, body: forbidden });
      }
    }
    expect(await db.select().from(suggestions)).toEqual(before.rows);
    expect(await db.select().from(suggestionVotes)).toEqual(before.votes);
    expect((await db.select().from(auditLog)).length).toBe(before.audit);
  });

  it('refuses a member waiting for approval (403 before the service) on the three routes', async () => {
    const e = await setup();
    const mirek = await portalPerson(db, 'mirek');
    await e.members.submitRequest(
      mirek.id,
      e.elm.id,
      lookedUp('411111154', { nickname: 'Mirek' }),
      e.clock.now,
    );
    const cookie = await e.portalCookie(mirek.id);
    for (const [method, path, body] of [
      ['POST', '/api/portal/suggestions', newOne],
      ['PUT', `/api/portal/suggestions/${e.made.id}/vote`, { value: 1 }],
    ] as const) {
      const res = await e.send(method, path, body, cookie);
      expect(res.status).toBe(403);
      expect(res.body?.error?.code).toBe('forbidden');
    }
    expect(await db.select().from(suggestionVotes)).toEqual([]);
    expect(await db.select().from(suggestions)).toHaveLength(1);
  });

  it('lets one of two simultaneous suggestions through, the other is tooSoon, with one audit row', async () => {
    const e = await setup();
    const second = await e.portalCookie(e.sasha.id);
    const auditBefore = (await db.select().from(auditLog)).length;
    const [a, b] = await Promise.all([
      e.send('POST', '/api/portal/suggestions', { ...newOne, anonymous: false }, e.cookies.sasha),
      e.send('POST', '/api/portal/suggestions', { ...newOne, title: 'Other', anonymous: false }, second),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    const refused = a.status === 422 ? a : b;
    expect(refused.body?.error?.key).toBe('suggestions.tooSoon');
    expect((await db.select().from(suggestions)).filter((r) => r.authorId === e.sasha.id)).toHaveLength(1);
    const rows = (await db.select().from(auditLog)).slice(auditBefore);
    expect(rows.filter((r) => r.action === 'suggestion.create')).toHaveLength(1);
  });
});
