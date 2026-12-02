import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, identities, identityLinkRequests } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Notice } from '../../../src/core/notices.ts';
import { IdentityLinkRequests } from '../../../src/core/identity/linkRequests.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import type { PortalLinkRequest, PortalMe } from '../../../src/modules/portal/api/types.ts';
import { DiscordLinkService } from '../../../src/modules/portal/discordLink.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FID = '411111199';
const DAY = 24 * 3_600_000;

/** Sasha, a portal member approved as R2 in ELM; the Discord user u1 has asked for her Player ID. */
async function setup() {
  const e = await portalEnv(db);
  const sasha = await portalPerson(db, 'sasha');
  await e.members.submitRequest(sasha.id, e.elm.id, lookedUp(FID, { nickname: 'Sasha' }), e.clock.now);
  await e.members.approve(sasha.id, 'R2', testIdentity('seed'), e.clock.now);
  e.gw.addMember('u1', { displayName: 'SashaOnDiscord' });
  await expect(
    e.portalDeps.registration.start(testIdentity('u1'), e.elm.id, FID, e.clock.now),
  ).rejects.toThrow(membersStrings.portalMemberLink);
  const cookie = await e.portalCookie(sasha.id);
  const requests = new IdentityLinkRequests(db);
  const service = new DiscordLinkService({
    requests,
    identities: e.identities,
    members: e.members,
    accounts: e.portalDeps.accounts,
    audit: e.audit,
    gateway: () => e.gw,
    notices: e.notices,
    logger: e.logger,
  });
  const pending = async () =>
    (
      (await (await e.portalGet('/api/portal/link-requests', cookie)).json()) as {
        request: PortalLinkRequest;
      }
    ).request;
  return { ...e, sasha, cookie, requests, service, pending };
}

const rowOf = async (id: IdentityId) => (await db.select().from(identities).where(eq(identities.id, id)))[0];

describe('the link requests of the portal', () => {
  it('shows the Discord name of the request', async () => {
    const { pending } = await setup();
    expect(await pending()).toMatchObject({ discordName: 'SashaOnDiscord', discordUsername: 'u1' });
  });

  it('shows nothing to a member without a request', async () => {
    const e = await portalEnv(db);
    const p = await portalPerson(db, 'nobody');
    const res = await e.portalGet('/api/portal/link-requests', await e.portalCookie(p.id));
    expect(await res.json()).toEqual({ request: null });
  });

  it('asks for a session', async () => {
    const e = await portalEnv(db);
    expect((await e.portalGet('/api/portal/link-requests')).status).toBe(401);
    expect((await e.portalSend('POST', '/api/portal/link-requests/x', { answer: 'confirm' })).status).toBe(
      401,
    );
  });

  it('deny removes the request and links nothing', async () => {
    const { portalSend, cookie, sasha, pending, requests, clock } = await setup();
    const open = await pending();
    const res = await portalSend('POST', `/api/portal/link-requests/${open.id}`, { answer: 'deny' }, cookie);
    expect(res.status).toBe(204);
    expect(await requests.open(sasha.id, clock.now)).toBeNull();
    expect((await rowOf(sasha.id))?.discordUserId).toBeNull();
  });

  it('confirm links the Discord account: roles, nickname and audit row', async () => {
    const { portalSend, cookie, sasha, pending, gw, role, elm, identities: repo } = await setup();
    const open = await pending();
    // Warm: the cache of the repo must not keep the identity that is deleted.
    expect(await repo.byDiscord('u1')).toBe(testIdentity('u1'));
    const res = await portalSend(
      'POST',
      `/api/portal/link-requests/${open.id}`,
      { answer: 'confirm' },
      cookie,
    );
    expect(res.status).toBe(204);
    expect((await rowOf(sasha.id))?.discordUserId).toBe('u1');
    expect(await repo.byDiscord('u1')).toBe(sasha.id);
    expect(
      await db
        .select()
        .from(identities)
        .where(eq(identities.id, testIdentity('u1'))),
    ).toEqual([]);
    expect([...(gw.members.get('u1')?.roleIds ?? [])]).toEqual([await role('member', elm.id)]);
    expect(gw.members.get('u1')?.nickname).toBe('[ELM] Sasha');
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.discord.linked'));
    expect(row).toMatchObject({ target: '<@u1>', actorId: sasha.id, allianceId: elm.id });
    expect(await db.select().from(identityLinkRequests)).toEqual([]);
  });

  it('after the link the member is a Discord member', async () => {
    const { portalSend, portalGet, cookie, pending } = await setup();
    const open = await pending();
    await portalSend('POST', `/api/portal/link-requests/${open.id}`, { answer: 'confirm' }, cookie);
    const me = (await (await portalGet('/api/portal/me', cookie)).json()) as PortalMe;
    expect(me).toMatchObject({ hasDiscord: true, name: '[ELM] Sasha', member: { status: 'approved' } });
  });

  it('refuses a Discord account that already has data, and changes nothing', async () => {
    const { portalSend, cookie, sasha, pending, gw } = await setup();
    await db.insert(auditLog).values({ actorId: testIdentity('u1'), action: 'x', target: 'y', details: {} });
    const open = await pending();
    const res = await portalSend(
      'POST',
      `/api/portal/link-requests/${open.id}`,
      { answer: 'confirm' },
      cookie,
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { key: 'link.discordTaken' } });
    expect((await rowOf(sasha.id))?.discordUserId).toBeNull();
    expect(await rowOf(testIdentity('u1'))).toBeDefined();
    expect(gw.members.get('u1')?.nickname).toBeNull();
  });

  it('refuses an expired request', async () => {
    const { portalSend, portalGet, cookie, pending, clock } = await setup();
    const open = await pending();
    clock.now = new Date(clock.now.getTime() + DAY + 1000);
    expect(await (await portalGet('/api/portal/link-requests', cookie)).json()).toEqual({ request: null });
    const res = await portalSend(
      'POST',
      `/api/portal/link-requests/${open.id}`,
      { answer: 'confirm' },
      cookie,
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { key: 'link.requestGone' } });
  });

  it('refuses an id that is not a request of the member', async () => {
    const { portalSend, cookie } = await setup();
    for (const id of ['not-a-uuid', '00000000-0000-4000-8000-000000000000']) {
      const res = await portalSend('POST', `/api/portal/link-requests/${id}`, { answer: 'confirm' }, cookie);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: { key: 'link.requestGone' } });
    }
  });
});

describe('the fixes of the review', () => {
  const failFromSecondCall = (gw: { getMember: (id: string) => Promise<unknown> }) => {
    const original = gw.getMember.bind(gw);
    let calls = 0;
    gw.getMember = async (id: string) => {
      if (++calls > 1) throw new Error('discord down');
      return original(id);
    };
  };
  const linkedAudits = () => db.select().from(auditLog).where(eq(auditLog.action, 'portal.discord.linked'));

  it('shows and links nothing when the Discord user has left the server', async () => {
    const { portalSend, portalGet, cookie, pending, gw, sasha } = await setup();
    const open = await pending();
    gw.members.delete('u1');
    expect(await (await portalGet('/api/portal/link-requests', cookie)).json()).toEqual({ request: null });
    const res = await portalSend(
      'POST',
      `/api/portal/link-requests/${open.id}`,
      { answer: 'confirm' },
      cookie,
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { key: 'link.requestGone' } });
    expect((await rowOf(sasha.id))?.discordUserId).toBeNull();
    expect((await portalGet('/api/portal/me', cookie)).status).toBe(200);
  });

  it('links and writes one audit row even when Discord fails afterwards', async () => {
    const { portalSend, cookie, pending, gw, sasha } = await setup();
    const open = await pending();
    failFromSecondCall(gw);
    const res = await portalSend(
      'POST',
      `/api/portal/link-requests/${open.id}`,
      { answer: 'confirm' },
      cookie,
    );
    expect(res.status).toBe(204);
    expect((await rowOf(sasha.id))?.discordUserId).toBe('u1');
    expect(await linkedAudits()).toHaveLength(1);
  });

  it('does not write a second audit row when the account is already linked', async () => {
    const { service, sasha, elm } = await setup();
    await service.link(actorOf(4, elm.id), sasha.id, 'u1');
    await service.link(actorOf(4, elm.id), sasha.id, 'u1');
    expect(await linkedAudits()).toHaveLength(1);
  });

  it('returns notes for the Discord link route when Discord fails after the link', async () => {
    const { service, sasha, elm, gw } = await setup();
    failFromSecondCall(gw);
    expect((await service.link(actorOf(4, elm.id), sasha.id, 'u1')).length).toBeGreaterThan(0);
    expect((await rowOf(sasha.id))?.discordUserId).toBe('u1');
    expect(await linkedAudits()).toHaveLength(1);
  });

  it('keeps the request of a member when another member sends its id', async () => {
    const { portalSend, pending, portalCookie, requests, sasha, clock } = await setup();
    const open = await pending();
    const other = await portalPerson(db, 'other');
    const res = await portalSend(
      'POST',
      `/api/portal/link-requests/${open.id}`,
      { answer: 'confirm' },
      await portalCookie(other.id),
    );
    expect(res.status).toBe(422);
    expect(await requests.open(sasha.id, clock.now)).toMatchObject({ id: open.id });
  });
});

describe('DiscordLinkService.link', () => {
  it('links a member of the staff alliance and drops their request', async () => {
    const { service, sasha, elm, requests, clock } = await setup();
    expect(await service.link(actorOf(4, elm.id), sasha.id, 'u1')).toEqual([]);
    expect((await rowOf(sasha.id))?.discordUserId).toBe('u1');
    expect(await requests.open(sasha.id, clock.now)).toBeNull();
  });

  it('refuses the R4 of another alliance', async () => {
    const { service, sasha, oak } = await setup();
    await expect(service.link(actorOf(4, oak.id), sasha.id, 'u1')).rejects.toThrow(coreStrings.noPermission);
    expect((await rowOf(sasha.id))?.discordUserId).toBeNull();
  });

  it('refuses a user who is not in the server', async () => {
    const { service, sasha, elm } = await setup();
    await expect(service.link(actorOf(4, elm.id), sasha.id, 'u2')).rejects.toThrow(
      membersStrings.userNotInServer,
    );
    expect((await rowOf(sasha.id))?.discordUserId).toBeNull();
  });
});

describe('the tickets of a person who links Discord', () => {
  const linkedAudits = () => db.select().from(auditLog).where(eq(auditLog.action, 'portal.discord.linked'));
  const attached = (told: Notice[]) => told.filter((n) => n.kind === 'portal.discordAttached');

  it('the Discord link route tells portal.discordAttached for a new link, not for `already`', async () => {
    const { service, sasha, elm, notices } = await setup();
    const told: Notice[] = [];
    notices.on('test', async (n) => void told.push(n));
    await service.link(actorOf(4, elm.id), sasha.id, 'u1');
    await service.link(actorOf(4, elm.id), sasha.id, 'u1');
    expect(attached(told)).toEqual([
      { kind: 'portal.discordAttached', identityId: sasha.id, discordUserId: 'u1' },
    ]);
  });

  it('keeps the link and the audit row when a listener of the notice throws', async () => {
    const { service, sasha, elm, notices } = await setup();
    notices.on('broken', () => Promise.reject(new Error('listener down')));
    await service.link(actorOf(4, elm.id), sasha.id, 'u1');
    expect((await rowOf(sasha.id))?.discordUserId).toBe('u1');
    expect(await linkedAudits()).toHaveLength(1);
  });

  it('the Discord link request route tells it when the person confirms, not when they deny', async () => {
    const { portalSend, cookie, pending, sasha, notices, requests, clock } = await setup();
    const told: Notice[] = [];
    notices.on('test', async (n) => void told.push(n));
    const first = await pending();
    const denied = await portalSend(
      'POST',
      `/api/portal/link-requests/${first.id}`,
      { answer: 'deny' },
      cookie,
    );
    expect(denied.status).toBe(204);
    expect(attached(told)).toEqual([]);
    await requests.request(sasha.id, 'u1', clock.now);
    const second = await pending();
    const confirmed = await portalSend(
      'POST',
      `/api/portal/link-requests/${second.id}`,
      { answer: 'confirm' },
      cookie,
    );
    expect(confirmed.status).toBe(204);
    expect(attached(told)).toEqual([
      { kind: 'portal.discordAttached', identityId: sasha.id, discordUserId: 'u1' },
    ]);
  });
});
