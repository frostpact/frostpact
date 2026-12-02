import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pushSubscriptions } from '../../../src/core/db/schema.ts';
import { hashToken } from '../../../src/core/web/sessions.ts';
import type { PortalMe, PortalNotificationList, PushPrefs } from '../../../src/modules/portal/api/types.ts';
import { FAKE_VAPID_PUBLIC_KEY } from '../../fakes/fakePushSender.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { browserKeys } from '../../fixtures/webPush.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FCM = 'https://fcm.googleapis.com/fcm/send/';
const PANEL = 'https://admin.example.org';

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

async function setup(pushes = true) {
  const e = await chatEnv(db, {}, { pushes });
  current = e;
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R2', '411111130');
  await e.approvedPersona('dax', 'R4', '411111121');
  const mirek = await portalPerson(db, 'mirek');
  await e.members.submitRequest(
    mirek.id,
    e.elm.id,
    lookedUp('411111140', { nickname: 'Mirek' }),
    e.clock.now,
  );
  return {
    ...e,
    sasha,
    olga,
    mirek,
    cookie: await e.portalCookie(sasha.id),
    mirekCookie: await e.portalCookie(mirek.id),
    daxCookie: await e.portalCookie(testIdentity(PERSONAS.dax.id)),
    rootCookie: await e.portalCookie(testIdentity(PERSONAS.root.id)),
  };
}
type Env = Awaited<ReturnType<typeof setup>>;

const tokenOf = (cookie: string) => cookie.split('=')[1] ?? '';
const me = async (e: Env, cookie: string) =>
  (await (await e.portalGet('/api/portal/me', cookie)).json()) as PortalMe;
const body = (endpoint: string) => {
  const k = browserKeys();
  return { endpoint, keys: { p256dh: k.p256dh, auth: k.authText }, language: 'en' };
};
const rows = () => db.select().from(pushSubscriptions);
const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string; key?: string } }).error;

describe('push subscriptions', () => {
  it('gives the key of the server', async () => {
    const e = await setup();
    const res = await e.portalGet('/api/portal/push/key', e.cookie);
    expect(await res.json()).toEqual({ key: FAKE_VAPID_PUBLIC_KEY });
  });

  it('gives key null with the pushes off, where a subscription is refused with push.off', async () => {
    const off = await setup(false);
    expect(await (await off.portalGet('/api/portal/push/key', off.cookie)).json()).toEqual({ key: null });
    const refused = await off.portalSend(
      'POST',
      '/api/portal/push/subscriptions',
      body(`${FCM}a`),
      off.cookie,
    );
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).key).toBe('push.off');
  });

  it('subscribes the person of the session, even one waiting for the approval, bound to that session', async () => {
    const e = await setup();
    const res = await e.portalSend(
      'POST',
      '/api/portal/push/subscriptions',
      body(`${FCM}mirek`),
      e.mirekCookie,
    );
    expect(res.status).toBe(204);
    const [row] = await rows();
    expect(row?.identityId).toBe(e.mirek.id);
    expect(row?.sessionHash).toBe(hashToken(tokenOf(e.mirekCookie)));
    expect(row?.endpoint).toBe(`${FCM}mirek`);
  });

  it('takes the identity and the session only from the session, never from the body', async () => {
    const e = await setup();
    const res = await e.portalSend(
      'POST',
      '/api/portal/push/subscriptions',
      { ...body(`${FCM}x`), identityId: e.olga.id, sessionHash: 'x' },
      e.cookie,
    );
    expect(res.status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });

  it('refuses a host that is not a push service, bad keys and extra fields', async () => {
    const e = await setup();
    const post = (b: unknown) => e.portalSend('POST', '/api/portal/push/subscriptions', b, e.mirekCookie);
    const evil = await post(body('https://evil.test/x'));
    expect(evil.status).toBe(422);
    expect((await errorOf(evil)).key).toBe('push.unsupported');
    const ok = body(`${FCM}k`);
    const short = { ...ok, keys: { ...ok.keys, p256dh: Buffer.alloc(64, 4).toString('base64url') } };
    const auth15 = { ...ok, keys: { ...ok.keys, auth: Buffer.alloc(15, 1).toString('base64url') } };
    const extra = { ...ok, expirationTime: null };
    // 65 bytes starting with 0x04 that are not a point of the curve P-256: every send would fail.
    const offCurve = {
      ...ok,
      keys: {
        ...ok.keys,
        p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'),
      },
    };
    for (const b of [short, auth15, extra, offCurve]) {
      const res = await post(b);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('invalid');
    }
    expect(await rows()).toHaveLength(0);
  });

  it('needs the CSRF header and a session', async () => {
    const e = await setup();
    const noHeader = await e.portal.request('/api/portal/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify(body(`${FCM}c`)),
      headers: { 'Content-Type': 'application/json', Origin: 'https://portal.test', cookie: e.cookie },
    });
    expect(noHeader.status).toBe(403);
    expect((await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}c`))).status).toBe(401);
    expect((await e.portalGet('/api/portal/push/key')).status).toBe(401);
  });

  it('deletes only a subscription of the person', async () => {
    const e = await setup();
    const mine = `${FCM}mirek`;
    await e.portalSend('POST', '/api/portal/push/subscriptions', body(mine), e.mirekCookie);
    const other = await e.portalSend(
      'DELETE',
      '/api/portal/push/subscriptions',
      { endpoint: mine },
      e.cookie,
    );
    expect(other.status).toBe(204);
    expect(await rows()).toHaveLength(1);
    const own = await e.portalSend(
      'DELETE',
      '/api/portal/push/subscriptions',
      { endpoint: mine },
      e.mirekCookie,
    );
    expect(own.status).toBe(204);
    expect(await rows()).toHaveLength(0);
  });

  it('loses the subscription of a session that signs out, and of the others on "Sign out other devices"', async () => {
    const e = await setup();
    const second = await e.portalCookie(e.sasha.id);
    await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}one`), e.cookie);
    await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}two`), second);
    expect((await e.portalSend('DELETE', '/api/portal/me/devices/others', {}, e.cookie)).status).toBe(200);
    expect((await rows()).map((r) => r.endpoint)).toEqual([`${FCM}one`]);
    expect((await e.portalSend('POST', '/api/portal/logout', {}, e.cookie)).status).toBe(204);
    expect(await rows()).toHaveLength(0);
  });

  it('limits the changes of a session per minute like the other writes', async () => {
    const e = await setup();
    let last = 0;
    for (let i = 0; i < 200 && last !== 429; i++) {
      last = (
        await e.portalSend('DELETE', '/api/portal/push/subscriptions', { endpoint: `${FCM}${i}` }, e.cookie)
      ).status;
    }
    expect(last).toBe(429);
  });
});

describe('limits on the subscriptions', () => {
  it('keeps one subscription per session: a second endpoint replaces the first', async () => {
    const e = await setup();
    await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}a`), e.cookie);
    await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}b`), e.cookie);
    expect((await rows()).map((r) => r.endpoint)).toEqual([`${FCM}b`]);
  });

  it('gives at most one row per session to a person with many sessions', async () => {
    const e = await setup();
    for (let i = 0; i < 12; i++) {
      const cookie = await e.portalCookie(e.mirek.id);
      for (const n of ['x', 'y']) {
        await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}${i}${n}`), cookie);
      }
    }
    // Two endpoints from each of 12 sessions: never more rows than live sessions of the person (the store caps them).
    const sessions = await e.sessions.listSubject('portal', 'portal_member', e.mirek.id);
    expect((await rows()).length).toBeLessThanOrEqual(sessions.length);
    expect(await rows()).not.toHaveLength(0);
  });

  it('does not let another person take an endpoint with other keys, but lets the same keys through', async () => {
    const e = await setup();
    const mine = body(`${FCM}shared`);
    await e.portalSend('POST', '/api/portal/push/subscriptions', mine, e.cookie);
    const stolen = await e.portalSend(
      'POST',
      '/api/portal/push/subscriptions',
      body(`${FCM}shared`),
      e.mirekCookie,
    );
    expect(stolen.status).toBe(204);
    const [row] = await rows();
    expect(row?.identityId).toBe(e.sasha.id);
    expect(row?.p256dh).toBe(mine.keys.p256dh);
    expect(row?.sessionHash).toBe(hashToken(tokenOf(e.cookie)));
    const shared = await e.portalSend('POST', '/api/portal/push/subscriptions', mine, e.mirekCookie);
    expect(shared.status).toBe(204);
    const [after] = await rows();
    expect(after?.identityId).toBe(e.mirek.id);
    expect(after?.sessionHash).toBe(hashToken(tokenOf(e.mirekCookie)));
  });

  it('serializes concurrent subscriptions of one session: one row is left', async () => {
    const e = await setup();
    const token = tokenOf(e.cookie);
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => {
        const k = browserKeys();
        return e.portalDeps.push.subscribe({
          identityId: e.sasha.id,
          sessionHash: hashToken(token),
          endpoint: `${FCM}race${i}`,
          p256dh: k.p256dh,
          auth: k.authText,
          language: 'en',
        });
      }),
    );
    expect(await rows()).toHaveLength(1);
  });

  it('writes nothing for a session that is gone', async () => {
    const e = await setup();
    const k = browserKeys();
    await e.portalDeps.push.subscribe({
      identityId: e.sasha.id,
      sessionHash: hashToken('no-such-session'),
      endpoint: `${FCM}gone`,
      p256dh: k.p256dh,
      auth: k.authText,
      language: 'en',
    });
    expect(await rows()).toHaveLength(0);
  });

  it('lets the same person renew an endpoint with new keys', async () => {
    const e = await setup();
    await e.portalSend('POST', '/api/portal/push/subscriptions', body(`${FCM}renew`), e.cookie);
    const fresh = body(`${FCM}renew`);
    await e.portalSend('POST', '/api/portal/push/subscriptions', fresh, e.cookie);
    const [row] = await rows();
    expect(row?.p256dh).toBe(fresh.keys.p256dh);
    expect(row?.auth).toBe(fresh.keys.auth);
  });

  it('validates the endpoint after the normalization', async () => {
    const e = await setup();
    const res = await e.portalSend(
      'POST',
      '/api/portal/push/subscriptions',
      body('https://FCM.googleapis.com:443/fcm/send/n'),
      e.cookie,
    );
    expect(res.status).toBe(204);
    expect((await rows())[0]?.endpoint).toBe(`${FCM}n`);
  });

  it('treats the spellings of one endpoint as one, also on DELETE', async () => {
    const e = await setup();
    const variants = [`${FCM}v?x=1`, `https://FCM.googleapis.com:443/fcm/send/v?x=1#f`, `${FCM}v?x=1#g`];
    for (const v of variants) {
      const cookie = await e.portalCookie(e.sasha.id);
      const b = body(v);
      await e.portalSend('POST', '/api/portal/push/subscriptions', b, cookie);
    }
    expect((await rows()).map((r) => r.endpoint)).toEqual([`${FCM}v?x=1`]);
    const res = await e.portalSend(
      'DELETE',
      '/api/portal/push/subscriptions',
      { endpoint: 'https://FCM.googleapis.com:443/fcm/send/v?x=1#z' },
      e.cookie,
    );
    expect(res.status).toBe(204);
    expect(await rows()).toHaveLength(0);
  });
});

describe('CSRF and limit on the other writes', () => {
  it('needs the header on the notifications route read and the preferences route, and limits them', async () => {
    const e = await setup();
    for (const [path, b] of [
      ['/api/portal/notifications/read', { upTo: '1' }],
      ['/api/portal/me/prefs', { push: { event: false } }],
    ] as const) {
      const res = await e.portal.request(path, {
        method: 'PUT',
        body: JSON.stringify(b),
        headers: { 'Content-Type': 'application/json', Origin: 'https://portal.test', cookie: e.cookie },
      });
      expect(res.status).toBe(403);
    }
    for (const [path, b] of [
      ['/api/portal/notifications/read', { upTo: '1' }],
      ['/api/portal/me/prefs', { push: { event: false } }],
    ] as const) {
      const e2 = await e.portalCookie(e.olga.id);
      let last = 0;
      for (let i = 0; i < 200 && last !== 429; i++) last = (await e.portalSend('PUT', path, b, e2)).status;
      expect(last).toBe(429);
    }
  });
});

describe('preferences', () => {
  it('changes the pushes by type and leaves the language', async () => {
    const e = await setup();
    await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'tr' }, e.cookie);
    const res = await e.portalSend('PUT', '/api/portal/me/prefs', { push: { event: false } }, e.cookie);
    expect(res.status).toBe(204);
    const m = await me(e, e.cookie);
    expect(m.push).toEqual({ mention: true, event: false, ticket: true, staff: false } satisfies PushPrefs);
    expect(m.language).toBe('tr');
    expect((await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'ru' }, e.cookie)).status).toBe(
      204,
    );
    expect((await me(e, e.cookie)).language).toBe('ru');
    expect((await me(e, e.cookie)).push.event).toBe(false);
  });

  it('refuses an empty change and a push type that does not exist', async () => {
    const e = await setup();
    for (const b of [{}, { push: {} }, { push: { other: true } }, { push: { event: 'yes' } }]) {
      const res = await e.portalSend('PUT', '/api/portal/me/prefs', b, e.cookie);
      expect(res.status).toBe(400);
    }
  });
});

describe('notifications', () => {
  it('lists the ones of the person, counts the unread and marks them read up to one', async () => {
    const e = await setup();
    const a = (await e.services.notifications.add(e.sasha.id, 'unsilenced', {}))!;
    const b = (await e.services.notifications.add(e.sasha.id, 'unsilenced', {}))!;
    const c = await e.services.notifications.add(e.sasha.id, 'unsilenced', {});
    const other = await e.services.notifications.add(e.olga.id, 'unsilenced', {});
    const list = (await (
      await e.portalGet('/api/portal/notifications', e.cookie)
    ).json()) as PortalNotificationList;
    expect(list.unread).toBe(3);
    expect(list.notifications).toHaveLength(3);
    expect(list.notifications.map((n) => n.id)).not.toContain(String(other));
    expect(list.notifications.map((n) => Number(n.id))).toEqual([c, b, a].map(Number));
    expect(typeof list.notifications[0]?.id).toBe('string');
    expect((await me(e, e.cookie)).notifications).toBe(3);
    const read = await e.portalSend('PUT', '/api/portal/notifications/read', { upTo: String(b) }, e.cookie);
    expect(await read.json()).toEqual({ unread: 1 });
    expect(a).toBeLessThan(b);
  });

  it('never marks the notifications of someone else, whatever id arrives', async () => {
    const e = await setup();
    const theirs = await e.services.notifications.add(e.olga.id, 'unsilenced', {});
    const res = await e.portalSend(
      'PUT',
      '/api/portal/notifications/read',
      { upTo: String(theirs) },
      e.cookie,
    );
    expect(await res.json()).toEqual({ unread: 0 });
    expect((await me(e, await e.portalCookie(e.olga.id))).notifications).toBe(1);
  });

  it('refuses an upTo that is not a positive integer within the limits', async () => {
    const e = await setup();
    for (const upTo of ['x', '', '0', '-1', '1.5', '99999999999999999', '9007199254740992', 5, null]) {
      const res = await e.portalSend('PUT', '/api/portal/notifications/read', { upTo }, e.cookie);
      expect(res.status).toBe(400);
    }
  });

  it('is open to a person waiting for the approval', async () => {
    const e = await setup();
    await e.services.notifications.add(e.mirek.id, 'unsilenced', {});
    const res = await e.portalGet('/api/portal/notifications', e.mirekCookie);
    expect(((await res.json()) as PortalNotificationList).unread).toBe(1);
    const read = await e.portalSend(
      'PUT',
      '/api/portal/notifications/read',
      { upTo: '999999' },
      e.mirekCookie,
    );
    expect(await read.json()).toEqual({ unread: 0 });
  });
});

describe('the panelUrl of the profile answer', () => {
  it('gives the panel to R4, R5 and the Admins, and null to the others', async () => {
    const e = await setup();
    expect((await me(e, e.daxCookie)).panelUrl).toBe(PANEL);
    expect((await me(e, e.rootCookie)).panelUrl).toBe(PANEL);
    await e.approvedPersona('vik', 'R5', '411111122');
    expect((await me(e, await e.portalCookie(testIdentity(PERSONAS.vik.id)))).panelUrl).toBe(PANEL);
    expect((await me(e, e.cookie)).panelUrl).toBeNull();
    expect((await me(e, e.mirekCookie)).panelUrl).toBeNull();
    const m = await me(e, e.cookie);
    expect(m.push).toEqual({ mention: true, event: true, ticket: true, staff: false });
    expect(m.notifications).toBe(0);
  });

  it('gives the panel to an R4 or R5 without Discord too: it opens from the portal', async () => {
    const e = await setup();
    for (const [name, rank, fid] of [
      ['vera', 'R4', '411111150'],
      ['ugo', 'R5', '411111151'],
    ] as const) {
      const p = await e.approved(name, rank, fid);
      const m = await me(e, await e.portalCookie(p.id));
      expect(m.hasDiscord).toBe(false);
      expect(m.staff.level).toBe(Number(rank.slice(1)));
      expect(m.panelUrl).toBe(PANEL);
    }
  });

  it('with the portal closed only an Admin has a session, and gets the panel', async () => {
    const e = await portalEnv(db, { open: false });
    const root = await e.portalCookie(testIdentity(PERSONAS.root.id));
    expect(((await (await e.portalGet('/api/portal/me', root)).json()) as PortalMe).panelUrl).toBe(PANEL);
  });
});

describe('push.staff is for the staff only', () => {
  const put = (e: Env, cookie: string, push: Partial<PushPrefs>) =>
    e.portalSend('PUT', '/api/portal/me/prefs', { push }, cookie);

  it('refuses staff: true from a person who is not staff and leaves the preference off', async () => {
    const e = await setup();
    const res = await put(e, e.cookie, { staff: true });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe('forbidden');
    expect((await me(e, e.cookie)).push.staff).toBe(false);
  });

  it('lets everyone turn it off, and the staff turn it on', async () => {
    const e = await setup();
    expect((await put(e, e.cookie, { staff: false, ticket: false })).status).toBe(204);
    expect((await me(e, e.cookie)).push).toMatchObject({ staff: false, ticket: false });
    for (const cookie of [e.daxCookie, e.rootCookie]) {
      expect((await put(e, cookie, { staff: true })).status).toBe(204);
      expect((await me(e, cookie)).push.staff).toBe(true);
    }
  });
});

describe('push.staff and the staff of the tickets', () => {
  it('lets an R4 without Discord turn it on', async () => {
    const e = await setup();
    const rita = await e.approved('rita', 'R4', '411111150');
    const cookie = await e.portalCookie(rita.id);
    expect(
      (await e.portalSend('PUT', '/api/portal/me/prefs', { push: { staff: true } }, cookie)).status,
    ).toBe(204);
    expect((await me(e, cookie)).push.staff).toBe(true);
  });

  it('tells a Moderator and lets her turn it on', async () => {
    const e = await setup();
    const id = '300000000000000099';
    e.gw.addMember(id, { displayName: 'Moda', username: 'moda', roleIds: [await e.role('moderator', null)] });
    const identity = testIdentity(id);
    await e.members.addApproved(
      identity,
      e.elm.id,
      lookedUp('411111151', { nickname: 'Moda' }),
      'R2',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    const cookie = await e.portalCookie(identity);
    expect((await me(e, cookie)).staff.isModerator).toBe(true);
    expect(
      (await e.portalSend('PUT', '/api/portal/me/prefs', { push: { staff: true } }, cookie)).status,
    ).toBe(204);
  });
});

describe('modules of the tickets and the suggestions', () => {
  it('says what is on, and whether the person is a Moderator', async () => {
    const e = await setup();
    const dax = await me(e, e.daxCookie);
    expect(dax.staff.isModerator).toBe(false);
    expect(dax.modules).toMatchObject({ tickets: true, suggestions: true });
  });

  it('turns tickets off without their services or without the chat, suggestions without theirs', async () => {
    const e = await setup();
    const { createPortalApp } = await import('../../../src/modules/portal/app.ts');
    const get = async (over: Record<string, unknown>) => {
      const { app, closeStreams } = createPortalApp({ ...e.portalDeps, ...over });
      const res = await app.request('/api/portal/me', { headers: { cookie: e.cookie } });
      await closeStreams();
      return ((await res.json()) as PortalMe).modules;
    };
    expect(await get({ tickets: null })).toMatchObject({ tickets: false, suggestions: true });
    expect(await get({ chat: null })).toMatchObject({ tickets: false, chat: false });
    expect(await get({ suggestions: null })).toMatchObject({ tickets: true, suggestions: false });
  });
});
