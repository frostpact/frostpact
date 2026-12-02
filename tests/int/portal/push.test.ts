import { eq } from 'drizzle-orm';
import { afterEach, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { admission } from '../../../src/modules/portal/auth/portalAuth.ts';
import { FAKE_VAPID_PUBLIC_KEY } from '../../fakes/fakePushSender.ts';
import { portalPrefs, pushSubscriptions, webSessions } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import type { PortalLanguage, PortalPush } from '../../../src/modules/portal/api/types.ts';
import { PushService, type PushRender } from '../../../src/modules/portal/push/push.ts';
import type { Logger } from '../../../src/core/logger.ts';
import {
  portalPushSender,
  type PushOutcome,
  type PushSendOptions,
} from '../../../src/modules/portal/push/sender.ts';
import { browserKeys } from '../../fixtures/webPush.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { portalPerson, seedPeople, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const OPTS: PushSendOptions = { ttlSeconds: 3600, urgency: 'normal' };
const FCM = 'https://fcm.googleapis.com/fcm/send/';

let current: Awaited<ReturnType<typeof setup>> | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

async function setup(over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over, { pushes: true });
  const sasha = await portalPerson(db, 'sasha');
  const olga = await portalPerson(db, 'olga');
  const dax = testIdentity(PERSONAS.dax.id);
  const root = testIdentity(PERSONAS.root.id);
  const r = { ...e, sasha: sasha.id, olga: olga.id, dax, root };
  current = r;
  return r;
}

/** A render that records the languages it was asked for. */
function recorder() {
  const languages: PortalLanguage[] = [];
  const render: PushRender = (language) => {
    languages.push(language);
    return { type: 'mention', title: `t-${language}`, body: 'b', url: '/portal/chat' } satisfies PortalPush;
  };
  return { languages, render };
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

const rows = () => db.select().from(pushSubscriptions);

describe('PushService', () => {
  it('without a sender is off: subscribe says push.off and nothing is sent', async () => {
    const e = await setup();
    const off = new PushService({
      db,
      sender: null,
      publicKey: null,
      admitted: async () => true,
      logger: e.logger,
      now: () => e.clock.now,
    });
    expect(off.enabled).toBe(false);
    expect(off.publicKey).toBeNull();
    const keys = browserKeys();
    const err = await off
      .subscribe({
        identityId: e.sasha,
        sessionHash: 'x',
        endpoint: `${FCM}a`,
        p256dh: keys.p256dh,
        auth: keys.authText,
        language: 'en',
      })
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as UserFacingError).detail?.key).toBe('push.off');
    const { render, languages } = recorder();
    expect(await off.toPeople([e.sasha], 'request', render, OPTS)).toEqual({
      ok: 0,
      gone: 0,
      failed: 0,
      transient: 0,
      error: 0,
    });
    expect(languages).toEqual([]);
  });

  it('refuses an endpoint that is not a push service', async () => {
    const e = await setup();
    const { token } = await e.subscribeFor(e.sasha, 'ok');
    const keys = browserKeys();
    for (const endpoint of [
      'http://fcm.googleapis.com/x',
      'https://evil.test/x',
      'https://fcm.googleapis.com:444/x',
    ]) {
      const err = await e.portalDeps.push
        .subscribe({
          identityId: e.sasha,
          sessionHash: hashToken(token),
          endpoint,
          p256dh: keys.p256dh,
          auth: keys.authText,
          language: 'en',
        })
        .catch((x: unknown) => x);
      expect((err as UserFacingError).detail?.key).toBe('push.unsupported');
    }
    expect(await rows()).toHaveLength(1);
  });

  it('keeps one row per endpoint: the same keys on a new session take it over and failures go to 0', async () => {
    const e = await setup();
    const first = await e.subscribeFor(e.sasha, 'same');
    await db.update(pushSubscriptions).set({ failures: 3 });
    const token = await e.sessions.create('portal', { kind: 'portal_member', id: e.olga }, e.clock.now);
    await e.portalDeps.push.subscribe({
      identityId: e.olga,
      sessionHash: hashToken(token),
      endpoint: first.endpoint,
      p256dh: first.p256dh,
      auth: first.auth,
      language: 'tr',
    });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      identityId: e.olga,
      sessionHash: hashToken(token),
      p256dh: first.p256dh,
      auth: first.auth,
      language: 'tr',
      failures: 0,
    });
  });

  it('sends by type, in the language of the profile, else of the subscription, else English', async () => {
    const e = await setup();
    await e.subscribeFor(e.sasha, 'sasha');
    await e.subscribeFor(e.olga, 'olga1', 'tr');
    await e.subscribeFor(e.olga, 'olga2', 'tr');
    await e.portalDeps.prefs.setLanguage(e.sasha, 'ru', e.clock.now);
    await e.portalDeps.prefs.setPush(e.sasha, { mention: false }, e.clock.now);
    const { render, languages } = recorder();
    const out = await e.portalDeps.push.toPeople([e.sasha, e.olga], 'mention', render, OPTS);
    expect(out.ok).toBe(2);
    expect(e.pushSender.sent.map((s) => s.endpoint).sort()).toEqual([`${FCM}olga1`, `${FCM}olga2`]);
    expect(languages).toEqual(['tr', 'tr']);
    expect(e.pushSender.sent[0]?.opts).toEqual(OPTS);

    e.pushSender.clear();
    const all = recorder();
    await e.portalDeps.push.toPeople([e.sasha, e.olga], 'request', all.render, OPTS);
    expect(e.pushSender.sent).toHaveLength(3);
    expect(all.languages.sort()).toEqual(['ru', 'tr', 'tr']);

    // `staff` is off by default, with or without a row of preferences (Olga has none, Sasha has one).
    e.pushSender.clear();
    const staff = await e.portalDeps.push.toPeople([e.sasha, e.olga], 'staff', recorder().render, OPTS);
    expect(staff.ok).toBe(0);
    expect(e.pushSender.sent).toHaveLength(0);

    // Neither a profile language nor a subscription language: English.
    await db
      .update(pushSubscriptions)
      .set({ language: null })
      .where(eq(pushSubscriptions.endpoint, `${FCM}sasha`));
    await db.delete(portalPrefs).where(eq(portalPrefs.identityId, e.sasha));
    const none = recorder();
    await e.portalDeps.push.toPeople([e.sasha], 'event', none.render, OPTS);
    expect(none.languages).toEqual(['en']);
  });

  it('counts the outcomes: gone deletes, five failed in a row delete, ok resets, transient and error do not count', async () => {
    const e = await setup();
    const gone = await e.subscribeFor(e.sasha, 'gone');
    const bad = await e.subscribeFor(e.sasha, 'bad');
    const calm = await e.subscribeFor(e.sasha, 'calm');
    e.pushSender.outcomes.set(gone.endpoint, ['gone']);
    const push = (type: 'request' = 'request') =>
      e.portalDeps.push.toPeople([e.sasha], type, recorder().render, OPTS);
    expect(await push()).toEqual({ ok: 2, gone: 1, failed: 0, transient: 0, error: 0 });
    expect((await rows()).map((r) => r.endpoint).sort()).toEqual([bad.endpoint, calm.endpoint]);

    const row = async (endpoint: string) => {
      const [r] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
      return r;
    };
    e.pushSender.outcomes.set(bad.endpoint, ['failed', 'failed', 'failed', 'failed', 'ok', 'failed']);
    for (let i = 0; i < 4; i++) await push();
    expect((await row(bad.endpoint))?.failures).toBe(4);
    await push();
    expect(await row(bad.endpoint)).toMatchObject({ failures: 0 });
    expect((await row(bad.endpoint))?.lastOkAt).not.toBeNull();

    e.pushSender.outcomes.set(bad.endpoint, Array<PushOutcome>(5).fill('failed'));
    for (let i = 0; i < 4; i++) await push();
    expect(await row(bad.endpoint)).toBeDefined();
    const last = await push();
    expect(last.failed).toBe(1);
    expect(await row(bad.endpoint)).toBeUndefined();

    e.pushSender.outcomes.set(calm.endpoint, [
      ...Array<PushOutcome>(5).fill('transient'),
      ...Array<PushOutcome>(5).fill('error'),
    ]);
    const totals = { transient: 0, error: 0 };
    for (let i = 0; i < 10; i++) {
      const out = await push();
      totals.transient += out.transient;
      totals.error += out.error;
    }
    expect(totals).toEqual({ transient: 5, error: 5 });
    expect((await row(calm.endpoint))?.failures).toBe(0);
  });

  it('sends nothing to a session that has expired but is not purged yet', async () => {
    const e = await setup();
    const phone = await e.subscribeFor(e.sasha, 'phone');
    await e.subscribeFor(e.sasha, 'laptop');
    // The purge runs once a day: until then the row of an idle session is still there.
    await db
      .update(webSessions)
      .set({ expiresAt: new Date(e.clock.now.getTime() - 1000) })
      .where(eq(webSessions.tokenHash, hashToken(phone.token)));
    const out = await e.portalDeps.push.toPeople([e.sasha], 'mention', recorder().render, OPTS);
    expect(out.ok).toBe(1);
    expect(e.pushSender.sent.map((s) => s.endpoint)).toEqual([`${FCM}laptop`]);
    // The end is the injected clock: at exactly expires_at the session is over (as WebSessionStore.resolve).
    e.pushSender.clear();
    await db.update(webSessions).set({ expiresAt: e.clock.now });
    expect((await e.portalDeps.push.toPeople([e.sasha], 'mention', recorder().render, OPTS)).ok).toBe(0);
  });

  it('deletes the subscriptions of a session that ends, not those of other devices', async () => {
    const e = await setup();
    const a = await e.subscribeFor(e.sasha, 'phone');
    const b = await e.subscribeFor(e.sasha, 'laptop');
    await e.sessions.revoke(a.token);
    expect((await rows()).map((r) => r.endpoint)).toEqual([b.endpoint]);
  });

  it('later() does not block, idle() waits, and a work that throws goes to warn', async () => {
    const e = await setup();
    const warn = vi.spyOn(e.logger, 'warn');
    let finished = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    e.portalDeps.push.later(async () => {
      await gate;
      finished = true;
    });
    e.portalDeps.push.later(async () => {
      throw new Error('boom');
    });
    expect(finished).toBe(false);
    const idle = e.portalDeps.push.idle();
    // idle() really waits: with a work still going it does not settle.
    expect(await Promise.race([idle.then(() => 'idle'), tick().then(() => 'tick')])).toBe('tick');
    release();
    await idle;
    expect(finished).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps the choices of the pushes apart from the language', async () => {
    const e = await setup();
    expect(await e.portalDeps.prefs.push(e.sasha)).toEqual({
      mention: true,
      event: true,
      ticket: true,
      staff: false,
    });
    await e.portalDeps.prefs.setPush(e.sasha, { event: false }, e.clock.now);
    const [row] = await db.select().from(portalPrefs).where(eq(portalPrefs.identityId, e.sasha));
    expect(row?.language).toBeNull();
    expect(await e.portalDeps.prefs.push(e.sasha)).toEqual({
      mention: true,
      event: false,
      ticket: true,
      staff: false,
    });
    await e.portalDeps.prefs.setLanguage(e.sasha, 'ru', e.clock.now);
    expect(await e.portalDeps.prefs.push(e.sasha)).toEqual({
      mention: true,
      event: false,
      ticket: true,
      staff: false,
    });
    expect(await e.portalDeps.prefs.language(e.sasha)).toBe('ru');
  });

  it('with the portal closed pushes only the Admins; reopening brings the others back', async () => {
    const closed = await setup({ open: false });
    // An Admin with Discord, a bot that is an Admin, and a person with Discord who is not in the server.
    closed.gw.addMember('bot-admin', { bot: true, administrator: true });
    await seedPeople(db, ['bot-admin', 'ghost']);
    const botAdmin = testIdentity('bot-admin');
    const ghost = testIdentity('ghost');
    const everyone = [closed.sasha, closed.dax, closed.root, botAdmin, ghost];
    await closed.subscribeFor(closed.sasha, 'sasha');
    await closed.subscribeFor(closed.dax, 'dax');
    await closed.subscribeFor(closed.root, 'root');
    await closed.subscribeFor(botAdmin, 'bot-admin');
    await closed.subscribeFor(ghost, 'ghost');
    // The same id twice is asked once and gets one push.
    const out = await closed.portalDeps.push.toPeople(
      [...everyone, closed.root],
      'request',
      recorder().render,
      OPTS,
    );
    expect(out.ok).toBe(1);
    expect(closed.pushSender.sent.map((s) => s.endpoint)).toEqual([`${FCM}root`]);
    expect(await rows()).toHaveLength(5);
    await closed.settle();

    // Reopened: the same rows, the same fake service, the admission of an open portal (a second env would clash on the alliances).
    const reopened = new PushService({
      db,
      sender: closed.pushSender,
      publicKey: FAKE_VAPID_PUBLIC_KEY,
      admitted: admission(true, {
        identities: closed.identities,
        gateway: () => closed.gw,
        actors: closed.actors,
      }),
      logger: closed.logger,
      now: () => closed.clock.now,
    });
    const again = await reopened.toPeople(everyone, 'request', recorder().render, OPTS);
    // With the portal open everyone with a subscription gets it, the Admins or not.
    expect(again.ok).toBe(5);
  });

  it('does not log the endpoints or the keys of the subscriptions', async () => {
    const e = await setup();
    const calls: unknown[] = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(e.logger, level).mockImplementation(((...args: unknown[]) => void calls.push(args)) as never);
    }
    const a = await e.subscribeFor(e.sasha, 'secret-a');
    const b = await e.subscribeFor(e.sasha, 'secret-b');
    const c = await e.subscribeFor(e.sasha, 'secret-c');
    e.pushSender.outcomes.set(a.endpoint, ['failed']);
    e.pushSender.outcomes.set(b.endpoint, ['transient']);
    e.pushSender.outcomes.set(c.endpoint, ['error']);
    await e.portalDeps.push.toPeople([e.sasha], 'request', recorder().render, OPTS);
    const all = await rows();
    const text = JSON.stringify(calls);
    expect(calls.length).toBeGreaterThan(0);
    for (const r of all) {
      expect(text).not.toContain(r.endpoint);
      expect(text).not.toContain('secret-');
      expect(text).not.toContain(r.p256dh);
      expect(text).not.toContain(r.auth);
    }
  });

  it('a lane that fails counts as an error and the others finish before idle() settles', async () => {
    const e = await setup();
    const bad = await e.subscribeFor(e.sasha, 'bad');
    await e.subscribeFor(e.olga, 'slow');
    e.pushSender.outcomes.set(`${FCM}slow`, ['failed']);
    const warn = vi.spyOn(e.logger, 'warn');
    const slow = e.pushSender.send.bind(e.pushSender);
    e.pushSender.send = async (target, payload, opts) => {
      if (target.endpoint !== bad.endpoint) await tick();
      return slow(target, payload, opts);
    };
    const render: PushRender = (language) => {
      if (language === 'ru') throw new Error(`secret ${bad.endpoint}`);
      return { type: 'request', title: 't', body: 'b', url: '/portal' };
    };
    await e.portalDeps.prefs.setLanguage(e.sasha, 'ru', e.clock.now);
    let counts: Record<PushOutcome, number> | null = null;
    e.portalDeps.push.later(async () => {
      counts = await e.portalDeps.push.toPeople([e.sasha, e.olga], 'request', render, OPTS);
    });
    await e.portalDeps.push.idle();
    expect(counts).toEqual({ ok: 0, gone: 0, failed: 1, transient: 0, error: 1 });
    // Olga's slow send was recorded before idle() settled.
    const [olga] = await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, `${FCM}slow`));
    expect(olga?.failures).toBe(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(bad.endpoint);
  });

  it('later() takes a work that throws before its first await', async () => {
    const e = await setup();
    const warn = vi.spyOn(e.logger, 'warn');
    expect(() =>
      e.portalDeps.push.later(() => {
        throw new Error('sync boom');
      }),
    ).not.toThrow();
    await e.portalDeps.push.idle();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('asks admitted() only for who has a subscription, and leaves out who it cannot decide', async () => {
    const asked: string[] = [];
    const e = await setup({
      admitted: async (id) => {
        asked.push(id);
        if (id === testIdentity('portal:olga')) throw new Error('gateway down');
        return true;
      },
    });
    const warn = vi.spyOn(e.logger, 'warn');
    await e.subscribeFor(e.sasha, 'sasha');
    await e.subscribeFor(e.olga, 'olga');
    const out = await e.portalDeps.push.toPeople(
      [e.sasha, e.olga, e.dax, e.sasha],
      'request',
      recorder().render,
      OPTS,
    );
    expect(out.ok).toBe(1);
    expect(e.pushSender.sent.map((s) => s.endpoint)).toEqual([`${FCM}sasha`]);
    expect(asked.sort()).toEqual([e.olga, e.sasha].sort());
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('portalPushSender', () => {
  it('says once that the pushes are off without VAPID keys or with an http URL', () => {
    const info = vi.fn();
    const logger = { info } as unknown as Logger;
    const keys = { publicKey: FAKE_VAPID_PUBLIC_KEY, privateKey: 'x' };
    expect(portalPushSender(null, 'https://portal.test', logger)).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0]).toBe(
      'portal pushes off: no VAPID keys or PORTAL_PUBLIC_URL is not https',
    );
    expect(portalPushSender(keys, 'http://localhost:3000', logger)).toBeNull();
    expect(info).toHaveBeenCalledTimes(2);
  });
});
