import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  aiCalls,
  auditLog,
  bridgeMessages,
  identities,
  loginLinks,
  members,
  calendarTokens,
  playerAccounts,
  portalNotifications,
  portalPrefs,
  pushSubscriptions,
  webSessions,
} from '../../../src/core/db/schema.ts';
import type { AiCallRecord } from '../../../src/core/ai/ledger.ts';
import { PORTAL_SESSION_COOKIE } from '../../../src/core/web/cookies.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { allowedMentionsFor } from '../../../src/modules/bridge/payload.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FID = '411111199';
const del = (
  e: Awaited<ReturnType<typeof portalEnv>>,
  cookie: string,
  body: unknown = { confirm: 'DELETE' },
) => e.portalSend('DELETE', '/api/portal/me', body, cookie);

/** Every table that holds data of the person is empty. */
async function expectGone(id: string) {
  expect(
    await db
      .select()
      .from(members)
      .where(eq(members.identityId, id as never)),
  ).toEqual([]);
  expect(
    await db
      .select()
      .from(playerAccounts)
      .where(eq(playerAccounts.identityId, id as never)),
  ).toEqual([]);
  expect(await db.select().from(webSessions).where(eq(webSessions.subjectId, id))).toEqual([]);
  expect(
    await db
      .select()
      .from(loginLinks)
      .where(eq(loginLinks.identityId, id as never)),
  ).toEqual([]);
  expect(
    await db
      .select()
      .from(portalPrefs)
      .where(eq(portalPrefs.identityId, id as never)),
  ).toEqual([]);
  for (const table of [pushSubscriptions, calendarTokens, portalNotifications]) {
    expect(
      await db
        .select()
        .from(table)
        .where(eq(table.identityId, id as never)),
    ).toEqual([]);
  }
}
const erasedAt = async (id: string) =>
  (
    await db
      .select()
      .from(identities)
      .where(eq(identities.id, id as never))
  )[0]?.erasedAt;

/** A translation of the person, in the log of the AI calls. */
const translationOf = (identityId: AiCallRecord['identityId'], at: Date): AiCallRecord => ({
  at,
  feature: 'translate',
  model: 'claude-haiku-5-5',
  effort: 'low',
  identityId,
  outcome: 'ok',
  usage: null,
  durationMs: 400,
  details: { mode: 'portal', source: 'Spanish', target: 'English', cached: false },
});

describe('Delete my data', () => {
  it('erases the messages a member without Discord wrote from the portal, in the database and on Discord', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
    await e.members.approve(p.id, 'R2', testIdentity('seed'), e.clock.now);
    const chat =
      [...(await e.gw.permissionView()).channels.values()].find((c) => c.name === 'elm-chat')?.id ?? '';
    const hook = await e.gw.createWebhook(chat, 'Test portal', null);
    const bridge = e.bridge!;
    await bridge.repo.insertChannel({
      channelId: chat,
      kind: 'linked',
      parentId: null,
      webhookId: hook.id,
      webhookTokenEnc: bridge.vault.seal(chat, hook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });
    bridge.linked.add(chat);
    const row = await bridge.outbox.send(
      {
        channelId: chat,
        authorIdentityId: p.id,
        content: 'hello',
        replyToId: null,
        mentionedIdentityIds: [],
        createdAt: e.clock.now,
      },
      {
        username: 'Sasha',
        prefix: '',
        allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
      },
    );
    await bridge.outbox.idle();
    expect(e.gw.messagesIn(chat)).toHaveLength(1);
    expect((await del(e, await e.portalCookie(p.id))).status).toBe(204);
    expect(await db.select().from(bridgeMessages).where(eq(bridgeMessages.id, row.id))).toEqual([]);
    await e.bridge!.deps.scheduler.tick(e.clock.now);
    expect(e.gw.messagesIn(chat)).toEqual([]);
  });

  it('needs the word DELETE', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    const cookie = await e.portalCookie(p.id);
    expect((await del(e, cookie, {})).status).toBe(400);
    expect((await del(e, cookie, { confirm: 'delete' })).status).toBe(400);
  });

  it('erases a member without Discord, clears the cookie and closes the identity', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
    await e.members.approve(p.id, 'R2', testIdentity('seed'), e.clock.now);
    const cookie = await e.portalCookie(p.id);
    const panel = await e.sessions.create('admin', { kind: 'portal_member', id: p.id }, e.clock.now);
    await e.portalDeps.links.create(p.id, null, e.clock.now);
    await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'ru' }, cookie);
    const res = await del(e, cookie);
    expect(res.status).toBe(204);
    expect(await e.sessions.resolve('admin', panel, e.clock.now)).toBeNull();
    expect(res.headers.get('set-cookie')).toContain(`${PORTAL_SESSION_COOKIE}=;`);
    await expectGone(p.id);
    expect(await erasedAt(p.id)).toEqual(e.clock.now);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'member.unregistered'));
    expect(rows).toHaveLength(1);
    expect((await e.portalGet('/api/portal/me', cookie)).status).toBe(401);
  });

  it('erases a member with Discord like /unregister and keeps the identity open', async () => {
    const e = await portalEnv(db);
    const row = await e.approved('300000000000000001', e.elm.id, 'R2', FID, { nickname: 'Ana' });
    const cookie = await e.portalCookie(row.identityId);
    expect([...(e.gw.members.get('300000000000000001')?.roleIds ?? [])]).not.toEqual([]);
    const res = await del(e, cookie);
    expect(res.status).toBe(204);
    await expectGone(row.identityId);
    expect([...(e.gw.members.get('300000000000000001')?.roleIds ?? [])]).toEqual([]);
    expect(await erasedAt(row.identityId)).toBeNull();
  });

  it('refuses a person rejected less than 24 hours ago', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(FID), e.clock.now);
    await e.members.reject(p.id, 'no', e.clock.now);
    const cookie = await e.portalCookie(p.id);
    const res = await del(e, cookie);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: {
        key: 'account.unregisterRejected',
        params: { at: new Date(e.clock.now.getTime() + 24 * 3_600_000).toISOString() },
      },
    });
    expect(await db.select().from(members).where(eq(members.identityId, p.id))).toHaveLength(1);
    // Nothing was erased: the identity stays open and the session works, so the person can try again later.
    expect(await erasedAt(p.id)).toBeNull();
    expect((await e.portalGet('/api/portal/me', cookie)).status).toBe(200);
  });

  it('closes the identity first: a notification that comes while the data goes is not written', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
    await e.members.approve(p.id, 'R2', testIdentity('seed'), e.clock.now);
    // A notice that arrives after the eraser of the portal, while the others run.
    e.membersDeps.userData.onErase('probe', async (id) => {
      await e.services.notifications.add(id, 'unsilenced', {});
    });
    expect((await del(e, await e.portalCookie(p.id))).status).toBe(204);
    expect(
      await db.select().from(portalNotifications).where(eq(portalNotifications.identityId, p.id)),
    ).toEqual([]);
    expect(await erasedAt(p.id)).toEqual(e.clock.now);
  });

  it('opens the identity again when an eraser fails, so the person can try again', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
    await e.members.approve(p.id, 'R2', testIdentity('seed'), e.clock.now);
    let fail = true;
    e.membersDeps.userData.onErase('probe', async () => {
      if (fail) throw new Error('database down');
    });
    const res = await del(e, await e.portalCookie(p.id));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { key: 'account.eraseFailed' } });
    expect(await erasedAt(p.id)).toBeNull();
    // The eraser of the portal ended the sessions: the person signs in again (a new session) and tries again.
    const again = await e.portalCookie(p.id);
    expect((await e.portalGet('/api/portal/me', again)).status).toBe(200);
    fail = false;
    expect((await del(e, again)).status).toBe(204);
    expect(await erasedAt(p.id)).toEqual(e.clock.now);
  });

  it('erases a person whose registration never finished', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'sasha');
    const cookie = await e.portalCookie(p.id);
    await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'tr' }, cookie);
    expect((await del(e, cookie)).status).toBe(204);
    await expectGone(p.id);
    expect(await erasedAt(p.id)).toEqual(e.clock.now);
  });

  it('also erases the push subscriptions, the calendar token and the notifications, through the real route', async () => {
    const e = await portalEnv(db, {}, { pushes: true });
    const sasha = await portalPerson(db, 'sasha');
    const olga = await portalPerson(db, 'olga');
    await e.members.submitRequest(sasha.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
    await e.members.approve(sasha.id, 'R2', testIdentity('seed'), e.clock.now);
    await e.members.submitRequest(
      olga.id,
      e.elm.id,
      lookedUp('411111122', { nickname: 'Olga' }),
      e.clock.now,
    );
    await e.members.approve(olga.id, 'R2', testIdentity('seed'), e.clock.now);
    const cookie = await e.portalCookie(sasha.id);
    await e.subscribeFor(sasha.id, 'sasha-phone');
    await e.subscribeFor(olga.id, 'olga-phone');
    const made = (await (
      await e.portalSend('POST', '/api/portal/calendar/reset', { language: 'en' }, cookie)
    ).json()) as { url: string };
    const token = /\/cal\/([^/]+)\.ics$/.exec(made.url)?.[1] ?? '';
    await e.portalSend(
      'POST',
      '/api/portal/calendar/reset',
      { language: 'en' },
      await e.portalCookie(olga.id),
    );
    await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'ru' }, cookie);
    await e.services.notifications.add(sasha.id, 'silenced', { reason: 'x' });
    await e.services.notifications.add(olga.id, 'unsilenced', {});
    expect((await e.portalGet(`/cal/${token}.ics`)).status).toBe(200);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(2);

    expect((await del(e, cookie)).status).toBe(204);

    await expectGone(sasha.id);
    expect((await e.portalGet(`/cal/${token}.ics`)).status).toBe(404);
    // Olga keeps hers.
    expect((await db.select().from(pushSubscriptions)).map((r) => r.identityId)).toEqual([olga.id]);
    expect((await db.select().from(calendarTokens)).map((r) => r.identityId)).toEqual([olga.id]);
    expect((await db.select().from(portalNotifications)).map((r) => r.identityId)).toEqual([olga.id]);
    await e.settle();
  });

  it('erases the data of the portal of a person with Discord and no request, and keeps the identity open', async () => {
    const e = await portalEnv(db);
    e.gw.addMember('300000000000000088', { displayName: 'Ana' });
    const id = await e.identities.forDiscord('300000000000000088');
    const cookie = await e.portalCookie(id);
    expect((await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'tr' }, cookie)).status).toBe(204);
    expect((await del(e, cookie)).status).toBe(204);
    await expectGone(id);
    expect(await erasedAt(id)).toBeNull();
  });

  it('takes the person out of the log of the AI calls, and leaves the others there', async () => {
    const e = await portalEnv(db);
    const sasha = await portalPerson(db, 'sasha');
    await e.members.submitRequest(sasha.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
    await e.members.approve(sasha.id, 'R2', testIdentity('seed'), e.clock.now);
    await e.ai.ledger.record(translationOf(sasha.id, e.clock.now));
    await e.ai.ledger.record(translationOf(testIdentity('seed'), e.clock.now));
    expect((await del(e, await e.portalCookie(sasha.id))).status).toBe(204);
    expect((await db.select().from(aiCalls).orderBy(aiCalls.id)).map((r) => r.identityId)).toEqual([
      null,
      testIdentity('seed'),
    ]);
  });

  it('takes a person with Discord and no registration out of the log of the AI calls too', async () => {
    const e = await portalEnv(db);
    e.gw.addMember('300000000000000088', { displayName: 'Ana' });
    const id = await e.identities.forDiscord('300000000000000088');
    await e.ai.ledger.record(translationOf(id, e.clock.now));
    expect((await del(e, await e.portalCookie(id))).status).toBe(204);
    expect((await db.select().from(aiCalls)).map((r) => r.identityId)).toEqual([null]);
  });
});
