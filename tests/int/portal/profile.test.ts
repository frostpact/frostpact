import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  eventOccurrences,
  eventRsvps,
  events,
  giftCodeQueue,
  giftCodeRedemptions,
  giftCodes,
} from '../../../src/core/db/schema.ts';
import type {
  PortalDevice,
  PortalGiftCodes,
  PortalMe,
  PortalProfile,
} from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalStrings } from '../../../src/modules/portal/strings.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Sasha, a portal member approved as R2 in ELM, with a farm; Tim waits for the approval. */
async function setup(over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over);
  const ago = (ms: number) => new Date(e.clock.now.getTime() - ms);
  const sasha = await portalPerson(db, 'sasha');
  await e.members.submitRequest(sasha.id, e.elm.id, lookedUp('411111199', { nickname: 'Sasha' }), ago(DAY));
  await e.members.approve(sasha.id, 'R2', testIdentity('seed'), ago(DAY));
  await e.members.addFarm(sasha.id, lookedUp('411111198', { nickname: 'SashaFarm' }), 5, ago(DAY));
  const tim = await portalPerson(db, 'tim');
  await e.members.submitRequest(tim.id, e.elm.id, lookedUp('411111197', { nickname: 'Tim' }), ago(HOUR));
  return {
    ...e,
    ago,
    sasha,
    tim,
    cookie: await e.portalCookie(sasha.id),
    timCookie: await e.portalCookie(tim.id),
  };
}

describe('profile', () => {
  it('lists the accounts, main first, with the limit and the attendance of the member', async () => {
    const e = await setup();
    const [bear] = await db
      .insert(events)
      .values({
        allianceId: e.elm.id,
        name: 'Bear Trap',
        recurrenceKind: 'every_n_days',
        intervalDays: 2,
        anchorAt: e.ago(6 * HOUR),
        durationMinutes: 30,
        reminderOffsetsMin: [10],
        mentionRole: false,
        rsvpOptions: ['Going', 'Not going'],
        channelId: (await e.setup.channelId('events', e.elm.id)) ?? '',
        createdBy: testIdentity('seed'),
      })
      .returning();
    if (!bear) throw new Error('no event');
    const [occ] = await db
      .insert(eventOccurrences)
      .values({ eventId: bear.id, startsAt: e.ago(2 * HOUR), status: 'done' })
      .returning();
    if (!occ) throw new Error('no occurrence');
    await db
      .insert(eventRsvps)
      .values({ occurrenceId: occ.id, identityId: e.sasha.id, option: 'Going', updatedAt: e.clock.now });
    const res = await e.portalGet('/api/portal/profile', e.cookie);
    expect(res.status).toBe(200);
    const p = (await res.json()) as PortalProfile;
    expect(p.accounts.map((a) => [a.fid, a.kind, a.nickname])).toEqual([
      ['411111199', 'main', 'Sasha'],
      ['411111198', 'farm', 'SashaFarm'],
    ]);
    expect(p.accounts[0]).toMatchObject({
      furnaceLevel: 80,
      state: 1234,
      inGame: { allianceTag: 'ELM', rank: 'R3' },
      giftcodes: true,
    });
    expect(p.maxFarmAccounts).toBe(e.portalDeps.maxFarmAccounts);
    expect(p.attendance).toMatchObject({ rate30: 100 });
    expect(p.attendance?.dots).toEqual([
      { name: 'Bear Trap', startsAt: e.ago(2 * HOUR).toISOString(), state: 'going' },
    ]);
  });

  it('shows a pending person the account and no attendance', async () => {
    const e = await setup();
    const p = (await (await e.portalGet('/api/portal/profile', e.timCookie)).json()) as PortalProfile;
    expect(p.accounts.map((a) => a.nickname)).toEqual(['Tim']);
    expect(p.attendance).toBeNull();
  });

  it('leaves out the attendance when the events module is off', async () => {
    const e = await setup({ events: null });
    const p = (await (await e.portalGet('/api/portal/profile', e.cookie)).json()) as PortalProfile;
    expect(p.attendance).toBeNull();
  });
});

describe('language', () => {
  it('saves the language and /me shows it', async () => {
    const e = await setup();
    expect((await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'ru' }, e.cookie)).status).toBe(
      204,
    );
    expect((await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'tr' }, e.cookie)).status).toBe(
      204,
    );
    const me = (await (await e.portalGet('/api/portal/me', e.cookie)).json()) as PortalMe;
    expect(me.language).toBe('tr');
  });

  it('saves German and Brazilian Portuguese, and /me shows them', async () => {
    const e = await setup();
    for (const language of ['de', 'pt-BR'] as const) {
      expect((await e.portalSend('PUT', '/api/portal/me/prefs', { language }, e.cookie)).status).toBe(204);
      const me = (await (await e.portalGet('/api/portal/me', e.cookie)).json()) as PortalMe;
      expect(me.language).toBe(language);
    }
  });

  it('refuses a language the portal does not have', async () => {
    const e = await setup();
    const res = await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'pl' }, e.cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'invalid' } });
  });
});

describe('devices', () => {
  it('lists the sessions, marks the current one and signs out the others', async () => {
    const e = await setup();
    const otherAt = e.ago(HOUR);
    const other = await e.portalCookie(e.sasha.id, otherAt);
    const list = async (cookie: string) =>
      ((await (await e.portalGet('/api/portal/me/devices', cookie)).json()) as { devices: PortalDevice[] })
        .devices;
    const cases: [string, Date][] = [
      [e.cookie, e.clock.now],
      [other, otherAt],
    ];
    for (const [cookie, createdAt] of cases) {
      const devices = await list(cookie);
      expect(devices).toHaveLength(2);
      expect(devices.filter((d) => d.current).map((d) => d.createdAt)).toEqual([createdAt.toISOString()]);
    }
    const panel = await e.sessions.create('admin', { kind: 'portal_member', id: e.sasha.id }, e.clock.now);
    const res = await e.portalSend('DELETE', '/api/portal/me/devices/others', {}, e.cookie);
    expect(await res.json()).toEqual({ signedOut: 1 });
    expect(await e.sessions.resolve('admin', panel, e.clock.now)).toBeNull();
    const left = await list(e.cookie);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ current: true, createdAt: e.clock.now.toISOString() });
    expect((await e.portalGet('/api/portal/me', other)).status).toBe(401);
  });
});

describe('gift codes', () => {
  async function seedCodes(e: Awaited<ReturnType<typeof setup>>) {
    await db.insert(giftCodes).values([
      { code: 'FRESH', source: 'auto', status: 'active', firstSeenAt: e.ago(HOUR) },
      { code: 'CLOSED', source: 'auto', status: 'completed', firstSeenAt: e.ago(5 * DAY) },
      { code: 'OLD', source: 'auto', status: 'completed', firstSeenAt: e.ago(30 * DAY) },
    ]);
    await db.insert(giftCodeRedemptions).values([
      { code: 'FRESH', fid: '411111198', status: 'pending', updatedAt: e.ago(HOUR) },
      { code: 'FRESH', fid: '411111199', status: 'success', updatedAt: e.ago(HOUR) },
      { code: 'FRESH', fid: '411111197', status: 'success', updatedAt: e.ago(HOUR) },
      { code: 'CLOSED', fid: '411111199', status: 'already_claimed', updatedAt: e.ago(DAY) },
      { code: 'OLD', fid: '411111199', status: 'success', updatedAt: e.ago(29 * DAY) },
    ]);
  }
  const read = async (e: Awaited<ReturnType<typeof setup>>, cookie = e.cookie) =>
    (await (await e.portalGet('/api/portal/giftcodes', cookie)).json()) as PortalGiftCodes;

  it('shows the codes of the backfill window with the result of each account, and the queue state', async () => {
    const e = await setup();
    await seedCodes(e);
    await db
      .insert(giftCodeQueue)
      .values({ id: 1, paused: true, pausedReason: 'test', pausedAt: e.clock.now });
    const g = await read(e);
    expect(g.enabled).toBe(true);
    expect(g.paused).toBe(true);
    expect(g.codes.map((c) => c.code)).toEqual(['FRESH', 'CLOSED']);
    expect(g.codes[0]?.accounts).toEqual([
      { fid: '411111199', nickname: 'Sasha', status: 'success' },
      { fid: '411111198', nickname: 'SashaFarm', status: 'pending' },
    ]);
    expect(g.codes[1]?.accounts).toEqual([
      { fid: '411111199', nickname: 'Sasha', status: 'already_claimed' },
    ]);
  });

  it('answers disabled when the module is off', async () => {
    const e = await setup({ modules: { giftcodes: false } });
    await seedCodes(e);
    expect(await read(e)).toEqual({ enabled: false, paused: false, codes: [] });
  });

  it('is for approved members only', async () => {
    const e = await setup();
    const res = await e.portalGet('/api/portal/giftcodes', e.timCookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: { code: 'forbidden', message: portalStrings.onlyMembers },
    });
  });
});
