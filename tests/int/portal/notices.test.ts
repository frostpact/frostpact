import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { members as memberRows, portalNotifications, portalPrefs } from '../../../src/core/db/schema.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import type { Logger } from '../../../src/core/logger.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { DiscordLinkService } from '../../../src/modules/portal/discordLink.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;
const FCM = 'https://fcm.googleapis.com/fcm/send/';
const DAX = testIdentity(PERSONAS.dax.id);
const MIRA = testIdentity(PERSONAS.mira.id);
const ROOT = testIdentity(PERSONAS.root.id);

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

type Env = Awaited<ReturnType<typeof setup>>;

async function setup(pushes = true, over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over, { pushes });
  const heard: LiveEvent[] = [];
  e.live.subscribe((event) => void heard.push(event));
  const dax = actorOf(4, e.elm.id, PERSONAS.dax.id);
  const review = new ReviewService(e.membersDeps);
  /** A person of the portal waiting in ELM. */
  const pending = async (name: string, fid: string, nickname: string) => {
    const p = await portalPerson(db, name);
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(fid, { nickname }), e.clock.now);
    return p.id;
  };
  /** An approved member of the portal. */
  const member = async (name: string, nickname: string, fid: string) => {
    const p = await portalPerson(db, name);
    await e.members.addApproved(p.id, e.elm.id, lookedUp(fid, { nickname }), 'R2', DAX, e.clock.now);
    return p.id;
  };
  const rows = (id: IdentityId) =>
    db.select().from(portalNotifications).where(eq(portalNotifications.identityId, id));
  const names = () => e.pushSender.sent.map((s) => s.endpoint.replace(FCM, '')).sort();
  const r = { ...e, heard, dax, review, pending, member, rows, names };
  current = r;
  return r;
}

describe('approval and rejection of a person without Discord', () => {
  it('approves: a notification, a bus event and a push request even with every preference off', async () => {
    const e = await setup();
    const mirek = await e.pending('mirek', '411111101', 'Mirek');
    await e.subscribeFor(mirek, 'mirek');
    await db.insert(portalPrefs).values({
      identityId: mirek,
      pushMention: false,
      pushEvent: false,
      pushTicket: false,
      pushStaff: false,
    });
    await e.review.approve(e.dax, mirek, 'R2', e.clock.now);
    await e.settle();
    const rows = await e.rows(mirek);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'approved', params: { alliance: 'ELM', rank: 'R2' } });
    expect(e.heard).toContainEqual({ kind: 'notice', identityId: mirek, notificationId: rows[0]?.id });
    expect(e.pushSender.sent).toHaveLength(1);
    expect(e.pushSender.sent[0]?.payload).toEqual({
      type: 'request',
      title: 'Welcome to ELM!',
      body: 'Your request was approved. Open the portal to start.',
      url: '/portal/',
    });
    expect(e.pushSender.sent[0]?.opts).toMatchObject({ ttlSeconds: 604800 });
  });

  it('does nothing more for a member with Discord (the DM is there)', async () => {
    const e = await setup();
    await e.request('300000000000000007', e.elm.id, '411111102', { nickname: 'Ana' });
    const ana = testIdentity('300000000000000007');
    await e.subscribeFor(ana, 'ana');
    await e.review.approve(e.dax, ana, 'R2', e.clock.now);
    await e.settle();
    expect(await e.rows(ana)).toHaveLength(0);
    expect(e.pushSender.sent).toHaveLength(0);
  });

  it('rejects with the reason: the push is cut at 160 characters, the notification is whole', async () => {
    const e = await setup();
    const mirek = await e.pending('mirek', '411111101', 'Mirek');
    await e.subscribeFor(mirek, 'mirek');
    await e.review.reject(e.dax, mirek, 'Wrong alliance', e.clock.now);
    await e.settle();
    expect((await e.rows(mirek))[0]).toMatchObject({
      type: 'rejected',
      params: { alliance: 'ELM', reason: 'Wrong alliance' },
    });
    expect(e.pushSender.sent[0]?.payload).toEqual({
      type: 'request',
      title: 'Your request to join ELM',
      body: 'It was not accepted: Wrong alliance',
      url: '/portal/',
    });
    e.pushSender.clear();
    const olga = await e.pending('olga', '411111103', 'Olga');
    await e.subscribeFor(olga, 'olga');
    const long = 'x'.repeat(300);
    await e.review.reject(e.dax, olga, long, e.clock.now);
    await e.settle();
    expect((await e.rows(olga))[0]?.params).toEqual({ alliance: 'ELM', reason: long });
    const body = e.pushSender.sent[0]?.payload.body ?? '';
    expect(Array.from(body)).toHaveLength(160);
    expect(body.endsWith('…')).toBe(true);
  });

  it('puts the reason in the push as plain text: no mention, timestamp, uuid or markdown of Discord', async () => {
    const e = await setup();
    const mirek = await e.pending('mirek', '411111101', 'Mirek');
    await e.subscribeFor(mirek, 'mirek');
    const reason =
      'ask <@200000000000000003> in <#123456789012345678> before <t:1764400000:F>, ref 3f2504e0-4f89-11d3-9a0c-0305e82c3301 **now**';
    await e.review.reject(e.dax, mirek, reason, e.clock.now);
    await e.settle();
    // The notification has the reason as the bell shows it: names from the cache, dates in UTC, no uuid or markdown.
    expect((await e.rows(mirek))[0]?.params).toEqual({
      alliance: 'ELM',
      reason: 'ask @Dax in #channel before 2025-11-29 07:06 UTC, ref … now',
    });
    const body = e.pushSender.sent[0]?.payload.body ?? '';
    expect(body.startsWith('It was not accepted: ask @')).toBe(true);
    for (const raw of ['<@', '<#', '<t:', '**', '3f2504e0-4f89-11d3-9a0c-0305e82c3301']) {
      expect(body).not.toContain(raw);
    }
    expect(body).toContain('2025-11-29');
  });

  it('writes the notification with the pushes off, and sends no push', async () => {
    const e = await setup(false);
    const mirek = await e.pending('mirek', '411111101', 'Mirek');
    await e.review.approve(e.dax, mirek, 'R2', e.clock.now);
    await e.settle();
    expect((await e.rows(mirek))[0]).toMatchObject({ type: 'approved' });
    expect(e.pushSender.sent).toHaveLength(0);
  });
});

describe('the push staff of a new request', () => {
  const on = (identityId: IdentityId) => db.insert(portalPrefs).values({ identityId, pushStaff: true });

  async function staffSetup(over: Parameters<typeof portalEnv>[1] = {}) {
    const e = await setup(true, over);
    for (const [id, name] of [
      [DAX, 'dax'],
      [MIRA, 'mira'],
      [ROOT, 'root'],
    ] as const) {
      await e.subscribeFor(id, name);
    }
    e.provider.add({ fid: '411111104', nickname: 'Olga', allianceTag: 'ELM', allianceRank: 'R3' });
    return e;
  }
  const register = (e: Env) =>
    e.portalSend('POST', '/api/portal/register', {
      allianceId: String(e.elm.id),
      fid: '411111104',
      choice: { kind: 'found' },
    });

  it('goes to the staff of the alliance who turned it on, and to the Admins, not to others', async () => {
    const e = await staffSetup();
    await on(DAX);
    await on(MIRA);
    await on(ROOT);
    expect((await register(e)).status).toBe(200);
    await e.settle();
    expect(e.names()).toEqual(['dax', 'root']);
    for (const sent of e.pushSender.sent) {
      expect(sent.payload).toEqual({
        type: 'staff',
        title: 'New request for ELM',
        body: 'Olga is waiting for the staff.',
        url: '/portal/staff/requests',
      });
      expect(sent.opts).toMatchObject({ ttlSeconds: 604800 });
    }
    expect(await db.select().from(portalNotifications)).toHaveLength(0);
  });

  it('goes to an R4 without Discord too: the panel opens from the portal', async () => {
    const e = await staffSetup();
    const vera = (await portalPerson(db, 'vera')).id;
    await e.members.addApproved(
      vera,
      e.elm.id,
      lookedUp('411111150', { nickname: 'Vera' }),
      'R4',
      DAX,
      e.clock.now,
    );
    expect(await e.services.auth.resolve(vera)).toMatchObject({ ok: true, who: { actor: { level: 4 } } });
    await e.subscribeFor(vera, 'vera');
    await on(vera);
    await on(DAX);
    await register(e);
    await e.settle();
    expect(e.names().sort()).toEqual(['dax', 'vera']);
  });

  it('does not go to who left it off (the default)', async () => {
    const e = await staffSetup();
    await on(ROOT);
    await register(e);
    await e.settle();
    expect(e.names()).toEqual(['root']);
  });

  it('is the same for a request from Discord', async () => {
    const e = await staffSetup();
    await on(DAX);
    e.provider.add({ fid: '411111105', nickname: 'Olga', allianceTag: 'ELM', allianceRank: 'R3' });
    e.gw.addMember('300000000000000009', { displayName: 'Olga' });
    await e.portalDeps.registration.confirm(
      testIdentity('300000000000000009'),
      e.elm.id,
      '411111105',
      e.clock.now,
    );
    await e.settle();
    expect(e.names()).toEqual(['dax']);
    expect(e.pushSender.sent[0]?.payload.body).toBe('Olga is waiting for the staff.');
    expect(await db.select().from(portalNotifications)).toHaveLength(0);
  });

  it('with the portal closed goes only to the Admins', async () => {
    const e = await staffSetup({ open: false });
    await on(DAX);
    await on(ROOT);
    e.provider.add({ fid: '411111105', nickname: 'Olga', allianceTag: 'ELM', allianceRank: 'R3' });
    e.gw.addMember('300000000000000009', { displayName: 'Olga' });
    await e.portalDeps.registration.confirm(
      testIdentity('300000000000000009'),
      e.elm.id,
      '411111105',
      e.clock.now,
    );
    await e.settle();
    expect(e.names()).toEqual(['root']);
  });
});

describe('silence and the link of Discord', () => {
  const body = (minutes: number | null, reason = 'Spam') => ({ minutes, reason });
  async function silenceSetup() {
    const e = await setup();
    const sasha = await e.member('sasha', 'Sasha', '411111110');
    await db
      .insert(memberRows)
      .values({
        identityId: DAX,
        allianceId: e.elm.id,
        status: 'approved',
        rank: 'R4',
        approvedAt: e.clock.now,
      })
      .onConflictDoNothing();
    await e.subscribeFor(sasha, 'sasha');
    const cookie = await e.portalCookie(DAX);
    const silence = (id: IdentityId, b: unknown) =>
      e.portalSend('PUT', `/api/portal/people/${id}/silence`, b, cookie);
    return { ...e, sasha, silence };
  }

  it('the silence route writes the reason of the silence as the bell shows it: a spoiler opens, a mention is a name', async () => {
    const e = await silenceSetup();
    expect((await e.silence(e.sasha, body(60, `ask <@${PERSONAS.dax.id}> ||why||`))).status).toBe(200);
    expect((await e.rows(e.sasha))[0]?.params).toMatchObject({ reason: 'ask @Dax why' });
  });

  it('the silence route silences and lifts: silenced, then unsilenced, nothing for a second lift, no push', async () => {
    const e = await silenceSetup();
    expect((await e.silence(e.sasha, body(60))).status).toBe(200);
    const until = new Date(e.clock.now.getTime() + 60 * MINUTE).toISOString();
    expect((await e.rows(e.sasha)).map((r) => [r.type, r.params])).toEqual([
      ['silenced', { time: until, reason: 'Spam' }],
    ]);
    expect((await e.silence(e.sasha, body(null, ''))).status).toBe(200);
    expect((await e.rows(e.sasha)).map((r) => r.type).sort()).toEqual(['silenced', 'unsilenced']);
    expect((await e.silence(e.sasha, body(null, ''))).status).toBe(200);
    expect(await e.rows(e.sasha)).toHaveLength(2);
    await e.settle();
    expect(e.pushSender.sent).toHaveLength(0);
  });

  it('the silence route from the panel does the same, with its own service', async () => {
    const e = await silenceSetup();
    const vik = await e.signIn('vik');
    const path = `/api/admin/members/${e.sasha}/silence`;
    expect((await e.send('PUT', path, vik, body(60))).status).toBe(200);
    expect((await e.send('PUT', path, vik, body(null, ''))).status).toBe(200);
    expect((await e.rows(e.sasha)).map((r) => r.type).sort()).toEqual(['silenced', 'unsilenced']);
  });

  it('does not say the silence is over to who linked Discord in the meantime', async () => {
    const e = await silenceSetup();
    await e.silence(e.sasha, body(60));
    e.gw.addMember('u9', { displayName: 'Sasha D', username: 'sashad' });
    await e.identities.linkDiscord(e.sasha, 'u9');
    expect((await e.silence(e.sasha, body(null, ''))).status).toBe(200);
    expect((await e.rows(e.sasha)).map((r) => r.type)).toEqual(['silenced']);
  });

  it('the Discord link route tells the person once; `already` and the confirmation of the person tell nothing', async () => {
    const e = await silenceSetup();
    e.gw.addMember('u1', { displayName: 'Sasha D', username: 'sashad' });
    const service = new DiscordLinkService({
      requests: e.membersDeps.linkRequests,
      identities: e.identities,
      members: e.members,
      accounts: e.portalDeps.accounts,
      audit: e.audit,
      gateway: () => e.gw,
      notices: e.notices,
      logger: e.logger,
    });
    await service.link(e.dax, e.sasha, 'u1');
    expect((await e.rows(e.sasha)).map((r) => [r.type, r.params])).toEqual([
      ['discord_linked', { name: 'Sasha D', username: 'sashad' }],
    ]);
    await service.link(e.dax, e.sasha, 'u1');
    expect(await e.rows(e.sasha)).toHaveLength(1);
    await e.settle();
    expect(e.pushSender.sent).toHaveLength(0);
  });

  it('the Discord link route through the route of the panel tells the person once, with no push', async () => {
    const e = await silenceSetup();
    e.gw.addMember('300000000000000011', { displayName: 'Sasha D', username: 'sashad' });
    const vik = await e.signIn('vik');
    const res = await e.send('PUT', `/api/admin/members/${e.sasha}/discord`, vik, {
      userId: '300000000000000011',
    });
    expect(res.status).toBe(200);
    expect((await e.rows(e.sasha)).map((r) => [r.type, r.params])).toEqual([
      ['discord_linked', { name: 'Sasha D', username: 'sashad' }],
    ]);
    await e.settle();
    expect(e.pushSender.sent).toHaveLength(0);
  });

  it('the Discord link request route confirmation by the person writes nothing', async () => {
    const e = await silenceSetup();
    e.gw.addMember('u2', { displayName: 'Sasha D', username: 'sashad' });
    await e.membersDeps.linkRequests.request(e.sasha, 'u2', e.clock.now);
    const open = await e.membersDeps.linkRequests.open(e.sasha, e.clock.now);
    expect(open).not.toBeNull();
    await e.services.discordLink.answer(e.sasha, open?.id ?? '', true, e.clock.now);
    expect(await e.rows(e.sasha)).toHaveLength(0);
  });
});

describe('a failing listener', () => {
  it('never fails the sender, and the log says so', async () => {
    const e = await setup(false);
    const warn = vi.fn();
    const logger = { warn } as unknown as Logger;
    await expect(
      e.notices.send({ kind: 'portal.unsilenced', identityId: testIdentity('nobody-at-all') }, logger),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ module: 'portal', kind: 'portal.unsilenced' }),
      'a notice listener failed',
    );
  });

  it('does not fail an approval, a rejection, a silence or a link (the fact is saved first)', async () => {
    const e = await setup(false);
    e.notices.on('boom', async () => {
      throw new Error('boom');
    });
    const mirek = await e.pending('mirek', '411111101', 'Mirek');
    await e.review.approve(e.dax, mirek, 'R2', e.clock.now);
    expect((await e.members.get(mirek))?.status).toBe('approved');
    const olga = await e.pending('olga', '411111103', 'Olga');
    await e.review.reject(e.dax, olga, 'No', e.clock.now);
    expect((await e.members.get(olga))?.status).toBe('rejected');
    await expect(e.portalDeps.silences.set(e.dax, mirek, 10, 'Spam', e.clock.now)).resolves.toEqual({
      until: expect.any(Date),
    });
    await expect(e.portalDeps.silences.set(e.dax, mirek, null, '', e.clock.now)).resolves.toEqual({
      until: null,
    });
    e.gw.addMember('u3', { displayName: 'M', username: 'm' });
    const service = new DiscordLinkService({
      requests: e.membersDeps.linkRequests,
      identities: e.identities,
      members: e.members,
      accounts: e.portalDeps.accounts,
      audit: e.audit,
      gateway: () => e.gw,
      notices: e.notices,
      logger: e.logger,
    });
    await expect(service.link(e.dax, mirek, 'u3')).resolves.toEqual(expect.any(Array));
    expect((await e.members.get(mirek))?.discordUserId).toBe('u3');
  });
});
