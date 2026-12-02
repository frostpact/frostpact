import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identityLinkRequests, jobs } from '../../../src/core/db/schema.ts';
import { messageLink } from '../../../src/modules/members/deps.ts';
import {
  PENDING_REMINDER_JOB,
  RegistrationService,
} from '../../../src/modules/members/registrationService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { unix } from '../../../src/modules/structure/duration.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const HOUR = 3_600_000;
const at = (ms: number) => new Date(t0.getTime() + ms);

async function env() {
  const e = await membersEnv(db);
  const staff = await e.channel('staff', e.elm.id);
  const cards = () => e.posts(staff).map((p) => p.payload);
  const cardIds = () => e.posts(staff).map((p) => p.id);
  return { ...e, service: new RegistrationService(e.deps), staff, cards, cardIds };
}

describe('RegistrationService', () => {
  it('registers with looked-up data and posts the card to the alliance staff', async () => {
    const { service, provider, members, elm, role, cards, cardIds } = await env();
    provider.add({ fid: '123456789', nickname: 'FrostyChief' });
    expect(await service.start(testIdentity('u1'), elm.id, ' 123456789 ', t0)).toMatchObject({
      kind: 'confirm',
      fid: '123456789',
      player: { nickname: 'FrostyChief' },
    });
    expect(await service.confirm(testIdentity('u1'), elm.id, '123456789', t0)).toEqual({
      allianceTag: 'ELM',
    });
    expect(provider.calls).toEqual(['123456789']);
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'pending',
      allianceId: elm.id,
      rank: 'R1',
      previouslyApproved: false,
      reviewMessageId: cardIds()[0],
    });
    expect(await members.accounts(testIdentity('u1'))).toMatchObject([
      { fid: '123456789', kind: 'main', nickname: 'FrostyChief', dataSource: 'whiteoutstats', kid: 1234 },
    ]);
    const r4 = await role('r4', elm.id);
    const [card] = cards();
    expect(card?.content).toBe(`<@&${r4}> ${s.cardContent('<@u1>')}`);
    expect(card?.allowedMentions).toEqual({ roles: [r4] });
    expect(card?.embeds?.[0]?.toJSON().description).toBe(s.cardNoFlags);
    expect(customIdsOf(card)).toEqual([
      `members:approve:v1:${testIdentity('u1')}`,
      `members:reject:v1:${testIdentity('u1')}`,
    ]);
    const reminders = await db.select().from(jobs).where(eq(jobs.type, PENDING_REMINDER_JOB));
    expect(reminders.map((j) => j.runAt)).toEqual([at(48 * HOUR)]);
    expect(reminders[0]?.payload).toEqual({ identityId: testIdentity('u1'), requestedAt: t0.toISOString() });
  });

  it('falls back to the manual form when the Player ID is unknown or the lookup fails', async () => {
    const { service, provider, members, elm, cards } = await env();
    expect(await service.start(testIdentity('u1'), elm.id, '123456789', t0)).toEqual({
      kind: 'manual',
      fid: '123456789',
      reason: 'not_found',
    });
    await service.submitManual(
      testIdentity('u1'),
      elm.id,
      '123456789',
      { nickname: ' Frosty ', furnace: 'fc5' },
      t0,
    );
    expect(await members.accounts(testIdentity('u1'))).toMatchObject([
      { nickname: 'Frosty', furnaceLevel: 55, kid: null, dataSource: 'manual', lastSyncedAt: null },
    ]);
    expect(cards()[0]?.embeds?.[0]?.toJSON().description).toBe(s.flagManual);
    provider.unavailable = 'HTTP 503';
    expect(await service.start(testIdentity('u2'), elm.id, '223456789', t0)).toEqual({
      kind: 'manual',
      fid: '223456789',
      reason: 'unavailable',
    });
  });

  it('flags another alliance, another state and a returning member', async () => {
    const { service, provider, members, elm, cards } = await env();
    provider.add({ fid: '123456789', allianceTag: 'XYZ', kid: 999 });
    await service.confirm(testIdentity('u1'), elm.id, '123456789', t0);
    await members.approve(testIdentity('u1'), 'R2', testIdentity('staff'), t0);
    await members.markLeft([testIdentity('u1')]);
    await service.confirm(testIdentity('u1'), elm.id, '123456789', at(HOUR));
    expect(cards().at(-1)?.embeds?.[0]?.toJSON().description).toBe(
      [s.flagOtherAlliance('XYZ'), s.flagOtherState(999, 1234), s.flagReturning].join('\n'),
    );
  });

  it('blocks a Player ID registered by someone else and repeated requests', async () => {
    const { service, provider, members, elm } = await env();
    provider.add({ fid: '123456789' });
    await service.confirm(testIdentity('u1'), elm.id, '123456789', t0);
    await expect(service.start(testIdentity('u2'), elm.id, '123456789', t0)).rejects.toThrow(s.fidTaken);
    await expect(service.start(testIdentity('u1'), elm.id, '123456789', t0)).rejects.toThrow(
      s.alreadyPending,
    );
    await members.approve(testIdentity('u1'), 'R1', testIdentity('staff'), t0);
    await expect(service.start(testIdentity('u1'), elm.id, '123456789', t0)).rejects.toThrow(s.alreadyMember);
    expect(provider.calls).toEqual(['123456789']);
  });

  it('blocks a new request for 24 hours after a rejection', async () => {
    const { service, provider, members, elm } = await env();
    provider.add({ fid: '123456789' });
    await service.confirm(testIdentity('u1'), elm.id, '123456789', t0);
    await members.reject(testIdentity('u1'), 'Not in ELM', t0);
    await expect(service.start(testIdentity('u1'), elm.id, '123456789', at(23 * HOUR))).rejects.toThrow(
      s.tryAgainAfter(unix(at(24 * HOUR))),
    );
    await expect(
      service.start(testIdentity('u1'), elm.id, '123456789', at(25 * HOUR)),
    ).resolves.toMatchObject({
      kind: 'confirm',
    });
  });

  it('refuses bad input and closed alliances before any lookup', async () => {
    const { service, provider, repo, elm, abc } = await env();
    await expect(service.start(testIdentity('u1'), elm.id, '12345', t0)).rejects.toThrow(s.invalidFid);
    await expect(service.start(testIdentity('u1'), Number.NaN, '123456789', t0)).rejects.toThrow(
      s.allianceUnavailable,
    );
    await repo.archive(abc.id);
    await expect(service.start(testIdentity('u1'), abc.id, '123456789', t0)).rejects.toThrow(
      s.allianceUnavailable,
    );
    await expect(
      service.submitManual(
        testIdentity('u1'),
        elm.id,
        '123456789',
        { nickname: 'Frosty', furnace: 'F99' },
        t0,
      ),
    ).rejects.toThrow(s.invalidFurnace);
    expect(provider.calls).toEqual([]);
  });

  it('looks the player up again after a restart, and expires when that fails', async () => {
    const { deps, provider, elm } = await env();
    provider.add({ fid: '123456789' });
    await new RegistrationService(deps).start(testIdentity('u1'), elm.id, '123456789', t0);
    provider.unavailable = 'timeout';
    await expect(
      new RegistrationService(deps).confirm(testIdentity('u1'), elm.id, '123456789', t0),
    ).rejects.toThrow(s.lookupExpired);
    provider.unavailable = null;
    await expect(
      new RegistrationService(deps).confirm(testIdentity('u1'), elm.id, '123456789', t0),
    ).resolves.toEqual({
      allianceTag: 'ELM',
    });
    expect(provider.calls).toEqual(['123456789', '123456789', '123456789']);
  });

  it('reminds the staff after 48 hours only while the same request is pending', async () => {
    const { service, provider, members, elm, role, staff, cards, cardIds } = await env();
    provider.add({ fid: '123456789' });
    await service.confirm(testIdentity('u1'), elm.id, '123456789', t0);
    await service.handlePendingReminder({
      identityId: testIdentity('u1'),
      requestedAt: at(-1).toISOString(),
    });
    expect(cards()).toHaveLength(1);
    await service.handlePendingReminder({ identityId: testIdentity('u1'), requestedAt: t0.toISOString() });
    const r4 = await role('r4', elm.id);
    const reminder = cards().at(-1);
    expect(reminder?.content).toBe(
      s.pendingReminder(r4, '<@u1>', messageLink('guild-1', staff, cardIds()[0] ?? '')),
    );
    expect(reminder?.allowedMentions).toEqual({ roles: [r4] });
    await members.approve(testIdentity('u1'), 'R1', testIdentity('staff'), t0);
    await service.handlePendingReminder({ identityId: testIdentity('u1'), requestedAt: t0.toISOString() });
    expect(cards()).toHaveLength(2);
  });

  it('posts one review card when Yes is clicked again while the first card is being posted', async () => {
    const e = await membersEnv(db);
    const registration = new RegistrationService(e.deps);
    const staff = await e.channel('staff', e.elm.id);
    e.provider.add({ fid: '123456789' });
    e.gw.addMember('u1', { roleIds: [await e.role('guest', null)] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const atGate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const send = e.gw.sendMessage.bind(e.gw);
    let sends = 0;
    e.gw.sendMessage = async (...args: Parameters<typeof send>) => {
      if (++sends === 1) {
        reached();
        await gate;
      }
      return send(...args);
    };
    const when = new Date('2026-11-17T10:00:00Z');
    const first = registration.confirm(testIdentity('u1'), e.elm.id, '123456789', when);
    await atGate;
    await expect(registration.confirm(testIdentity('u1'), e.elm.id, '123456789', when)).rejects.toThrow(
      s.alreadyPending,
    );
    release();
    await first;
    expect(e.posts(staff)).toHaveLength(1);
  });

  it('lets the user send the request again after a send that failed', async () => {
    const { service, provider, gw, role, elm, cards, members } = await env();
    provider.add({ fid: '123456789' });
    gw.addMember('u1', { roleIds: [await role('guest', null)] });
    gw.failOn = 'sendMessage';
    await expect(service.confirm(testIdentity('u1'), elm.id, '123456789', t0)).rejects.toThrow(
      /simulated sendMessage/,
    );
    expect(cards()).toEqual([]);
    await expect(service.confirm(testIdentity('u1'), elm.id, '123456789', t0)).resolves.toEqual({
      allianceTag: 'ELM',
    });
    expect(cards()).toHaveLength(1);
    expect((await members.get(testIdentity('u1')))?.status).toBe('pending');
  });
});

/** The error a call throws, with its detail. */
async function failure(run: () => Promise<unknown>): Promise<UserFacingError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof UserFacingError) return err;
    throw err;
  }
  throw new Error('the call did not fail');
}

describe('RegistrationService from the portal', () => {
  it('looks a player up with no identity', async () => {
    const { service, provider, elm } = await env();
    provider.add({ fid: '411111199', nickname: 'Sasha' });
    expect(await service.portalLookup(null, elm.id, '411111199', t0)).toMatchObject({
      kind: 'confirm',
      player: { nickname: 'Sasha' },
    });
  });

  it('sends a player of a member with Discord to Discord', async () => {
    const { service, provider, members, elm } = await env();
    provider.add({ fid: '411111199' });
    await service.confirm(testIdentity('u1'), elm.id, '411111199', t0);
    await members.approve(testIdentity('u1'), 'R1', testIdentity('staff'), t0);
    const err = await failure(() => service.portalLookup(null, elm.id, '411111199', t0));
    expect(err.message).toBe('This player is already registered. Sign in with Discord.');
    expect(err.detail).toEqual({ key: 'register.signInWithDiscord' });
  });

  it('says to ask the staff when the Player ID is held by a portal member', async () => {
    const { service, members, elm } = await env();
    const other = await portalPerson(db, 'other');
    await members.submitRequest(other.id, elm.id, lookedUp('411111199'), t0);
    const err = await failure(() => service.portalLookup(null, elm.id, '411111199', t0));
    expect(err.message).toBe('This Player ID is already registered. Ask your alliance staff for help.');
    expect(err.detail).toEqual({ key: 'register.fidTaken' });
  });

  it('keeps the Discord text of the taken Player ID for Discord', async () => {
    const { service, members, elm } = await env();
    const other = await portalPerson(db, 'other');
    await members.submitRequest(other.id, elm.id, lookedUp('411111199'), t0);
    await expect(service.start(testIdentity('u1'), elm.id, '411111199', t0)).rejects.toThrow(s.fidTaken);
  });

  it('saves a link request when a Discord user asks for the Player ID of an approved portal member', async () => {
    const { service, members, elm, cards } = await env();
    const other = await portalPerson(db, 'other');
    await members.submitRequest(other.id, elm.id, lookedUp('411111199'), t0);
    await members.approve(other.id, 'R1', testIdentity('staff'), t0);
    await expect(service.start(testIdentity('u1'), elm.id, '411111199', t0)).rejects.toThrow(
      s.portalMemberLink,
    );
    expect(await db.select().from(identityLinkRequests)).toMatchObject([
      { identityId: other.id, discordUserId: 'u1' },
    ]);
    expect(await members.get(testIdentity('u1'))).toBeNull();
    // A link request, not a registration: no card for the staff, no reminder.
    expect(cards()).toEqual([]);
    expect(await db.select().from(jobs).where(eq(jobs.type, PENDING_REMINDER_JOB))).toEqual([]);
  });

  it('keeps the taken text for an approved member who has Discord', async () => {
    const { service, members, elm } = await env();
    await members.submitRequest(testIdentity('u2'), elm.id, lookedUp('411111199'), t0);
    await members.approve(testIdentity('u2'), 'R1', testIdentity('staff'), t0);
    await expect(service.start(testIdentity('u1'), elm.id, '411111199', t0)).rejects.toThrow(s.fidTaken);
    expect(await db.select().from(identityLinkRequests)).toEqual([]);
  });

  it('keeps the taken text for a portal member still waiting for the staff', async () => {
    const { service, members, elm } = await env();
    const other = await portalPerson(db, 'other');
    await members.submitRequest(other.id, elm.id, lookedUp('411111199'), t0);
    await expect(service.start(testIdentity('u1'), elm.id, '411111199', t0)).rejects.toThrow(s.fidTaken);
    expect(await db.select().from(identityLinkRequests)).toEqual([]);
  });

  it('asks a person rejected 2 hours ago to wait, with the time in the detail', async () => {
    const { service, members, elm } = await env();
    const p = await portalPerson(db, 'sasha');
    await members.submitRequest(p.id, elm.id, lookedUp('411111199'), t0);
    await members.reject(p.id, 'Not in ELM', t0);
    const err = await failure(() => service.portalLookup(p.id, elm.id, '411111199', at(2 * HOUR)));
    expect(err.detail).toEqual({
      key: 'register.tryAgainAfter',
      params: { at: at(24 * HOUR).toISOString() },
    });
  });

  it('sends the request with the data of Whiteout Stats: pending, card with the portal notice', async () => {
    const { service, provider, members, elm, cards, cardIds } = await env();
    const p = await portalPerson(db, 'sasha');
    provider.add({ fid: '411111199', nickname: 'Sasha' });
    await service.portalLookup(p.id, elm.id, '411111199', t0);
    expect(await service.portalSubmit(p.id, elm.id, '411111199', { kind: 'found' }, t0)).toEqual({
      allianceTag: 'ELM',
    });
    expect(await members.get(p.id)).toMatchObject({ status: 'pending', reviewMessageId: cardIds()[0] });
    expect(await members.accounts(p.id)).toMatchObject([
      { fid: '411111199', kind: 'main', nickname: 'Sasha', dataSource: 'whiteoutstats' },
    ]);
    const [card] = cards();
    const embed = card?.embeds?.[0]?.toJSON();
    expect(embed?.description?.split('\n')[0]).toBe('📱 Portal member (no Discord)');
    expect(embed?.fields?.[0]).toMatchObject({ name: 'Discord', value: 'Sasha (portal)' });
    expect(JSON.stringify(card)).not.toContain('<portal:');
    const reminders = await db.select().from(jobs).where(eq(jobs.type, PENDING_REMINDER_JOB));
    expect(reminders).toHaveLength(1);
  });

  it('sends the request with the data typed by hand', async () => {
    const { service, members, elm } = await env();
    const p = await portalPerson(db, 'sasha');
    await service.portalSubmit(
      p.id,
      elm.id,
      '411111199',
      { kind: 'manual', nickname: 'Sasha', furnace: 'FC5' },
      t0,
    );
    expect(await members.accounts(p.id)).toMatchObject([
      { fid: '411111199', nickname: 'Sasha', furnaceLevel: 55, dataSource: 'manual' },
    ]);
  });

  it('refuses a second request while the first is being sent', async () => {
    const { service, provider, elm } = await env();
    const p = await portalPerson(db, 'sasha');
    provider.add({ fid: '411111199' });
    await service.portalSubmit(p.id, elm.id, '411111199', { kind: 'found' }, t0);
    await expect(service.portalSubmit(p.id, elm.id, '411111199', { kind: 'found' }, t0)).rejects.toThrow(
      s.alreadyPending,
    );
  });

  it('refuses a second request sent while the first is on its way (the lock)', async () => {
    const { service, provider, elm, cards } = await env();
    const p = await portalPerson(db, 'sasha');
    provider.add({ fid: '411111199' });
    const both = await Promise.allSettled([
      service.portalSubmit(p.id, elm.id, '411111199', { kind: 'found' }, t0),
      service.portalSubmit(p.id, elm.id, '411111199', { kind: 'found' }, t0),
    ]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((both[1] as PromiseRejectedResult).reason).toMatchObject({
      message: s.alreadyPending,
      detail: { key: 'register.alreadyPending' },
    });
    expect(cards()).toHaveLength(1);
  });
});
