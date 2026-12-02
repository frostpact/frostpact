import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, identities, interactionSessions } from '../../../src/core/db/schema.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { SESSION_TTL_MS, SessionStore } from '../../../src/core/sessions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { MemberAddService, type AddInput } from '../../../src/modules/members/addService.ts';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import { RegistrationService } from '../../../src/modules/members/registrationService.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { portalStrings } from '../../../src/modules/portal/strings.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-24T10:00:00Z');
const HOUR = 3_600_000;
const admin = actorOf(0, null, 'admin', true);

/** u1 is in the server with the Guest role; Whiteout Stats knows 123456789 as FrostyChief (state 1234, ELM R3). */
async function env() {
  const e = await membersEnv(db);
  const sessions = new SessionStore(db);
  e.gw.addMember('u1', { roleIds: [await e.role('guest', null)] });
  e.provider.add({ fid: '123456789', nickname: 'FrostyChief' });
  const input = (over: Partial<AddInput> = {}): AddInput => ({
    userId: 'u1',
    fid: '123456789',
    rank: 'R2',
    allianceTag: null,
    ...over,
  });
  const audits = () => db.select().from(auditLog).where(eq(auditLog.action, 'member.added'));
  return {
    ...e,
    sessions,
    add: new MemberAddService(e.deps, sessions),
    registration: new RegistrationService(e.deps),
    input,
    audits,
    r4: actorOf(4, e.elm.id, 'r4'),
    r5: actorOf(5, e.elm.id, 'r5'),
  };
}

const sorted = (ids: Iterable<string> | undefined) => [...(ids ?? [])].sort();

describe('MemberAddService', () => {
  it('registers a player found on Whiteout Stats: approved row, main account, roles, nickname, welcome, DM, audit', async () => {
    const { add, r5, input, members, gw, elm, role, channel, posts, audits, provider } = await env();
    const preview = await add.start(r5, input({ fid: ' 123456789 ' }), t0);
    expect(preview).toMatchObject({
      kind: 'found',
      userId: 'u1',
      allianceTag: 'ELM',
      rank: 'R2',
      player: { fid: '123456789', nickname: 'FrostyChief' },
    });
    expect(await members.get(testIdentity('u1'))).toBeNull();
    expect(await add.confirm(preview.sessionId, r5, t0)).toEqual({
      userId: 'u1',
      identityId: testIdentity('u1'),
      allianceTag: 'ELM',
      rank: 'R2',
      notes: [],
    });
    expect(await members.get(testIdentity('u1'))).toEqual({
      identityId: testIdentity('u1'),
      discordUserId: 'u1',
      allianceId: elm.id,
      rank: 'R2',
      status: 'approved',
      reviewMessageId: null,
      requestedAt: t0,
      approvedBy: testIdentity('r5'),
      approvedAt: t0,
      rejectedReason: null,
      rejectedAt: null,
      previouslyApproved: false,
    });
    expect(await members.accounts(testIdentity('u1'))).toMatchObject([
      {
        fid: '123456789',
        kind: 'main',
        nickname: 'FrostyChief',
        dataSource: 'whiteoutstats',
        kid: 1234,
        giftcodesEnabled: true,
      },
    ]);
    // Guest is gone, the R2 gets the member role of ELM.
    expect(sorted(gw.members.get('u1')?.roleIds)).toEqual([await role('member', elm.id)]);
    expect(gw.members.get('u1')?.nickname).toBe('[ELM] FrostyChief');
    expect(gw.messagesIn(await channel('chat', elm.id)).at(-1)).toEqual({
      content: s.welcomeMember('<@u1>', 'ELM'),
      allowedMentions: { users: ['u1'] },
    });
    expect(gw.dms).toEqual([
      {
        userId: 'u1',
        payload: {
          content: s.dmAdded('ELM', 'R2', 'FrostyChief', '123456789', false),
          allowedMentions: { parse: [] },
        },
      },
    ]);
    expect(await audits()).toMatchObject([
      {
        actorId: testIdentity('r5'),
        target: '<@u1>',
        details: { alliance: 'ELM', rank: 'R2', fid: '123456789', source: 'whiteoutstats' },
      },
    ]);
    // No card for the staff and one lookup only.
    expect(posts(await channel('staff', elm.id))).toEqual([]);
    expect(provider.calls).toEqual(['123456789']);
  });

  it('says in the DM that gift codes are on, when the giftcodes module is on', async () => {
    const { deps, sessions, r5, input, gw } = await env();
    const add = new MemberAddService({ ...deps, giftcodes: true }, sessions);
    await add.confirm((await add.start(r5, input(), t0)).sessionId, r5, t0);
    expect(gw.dms.at(-1)?.payload.content).toBe(s.dmAdded('ELM', 'R2', 'FrostyChief', '123456789', true));
  });

  it('registers with the details entered by hand when the player is not found or Whiteout Stats is down', async () => {
    const { add, r5, input, members, gw, provider, audits } = await env();
    const missing = await add.start(r5, input({ fid: '987654321' }), t0);
    expect(missing).toEqual({
      kind: 'missing',
      sessionId: missing.sessionId,
      fid: '987654321',
      reason: 'not_found',
    });
    await add.checkSession(missing.sessionId, 'r5', t0);
    await expect(
      add.enterDetails(missing.sessionId, 'r5', { nickname: '   ', furnace: '' }, t0),
    ).rejects.toThrow(s.invalidNickname);
    expect(
      await add.enterDetails(missing.sessionId, 'r5', { nickname: ' Snowy ', furnace: 'fc5' }, t0),
    ).toEqual({
      kind: 'manual',
      sessionId: missing.sessionId,
      userId: 'u1',
      allianceTag: 'ELM',
      rank: 'R2',
      fid: '987654321',
      nickname: 'Snowy',
      furnaceLevel: 55,
    });
    await add.confirm(missing.sessionId, r5, t0);
    expect(await members.accounts(testIdentity('u1'))).toMatchObject([
      {
        fid: '987654321',
        nickname: 'Snowy',
        furnaceLevel: 55,
        kid: null,
        dataSource: 'manual',
        lastSyncedAt: null,
        giftcodesEnabled: true,
      },
    ]);
    expect(gw.members.get('u1')?.nickname).toBe('[ELM] Snowy');
    expect((await audits())[0]?.details).toEqual({
      alliance: 'ELM',
      rank: 'R2',
      fid: '987654321',
      source: 'manual',
    });
    provider.unavailable = 'HTTP 503';
    gw.addMember('u2');
    expect(await add.start(r5, input({ userId: 'u2', fid: '223456789' }), t0)).toMatchObject({
      kind: 'missing',
      fid: '223456789',
      reason: 'unavailable',
    });
  });

  it('refuses before the lookup and writes nothing: permission, rank, self, bot, not in the server, input', async () => {
    const { add, r4, r5, input, members, provider, gw, elm, abc, repo } = await env();
    gw.addMember('bot-1', { bot: true });
    await repo.archive(abc.id);
    const cases: [Actor, AddInput, string][] = [
      [actorOf(1, elm.id, 'm1'), input(), coreStrings.noPermission],
      // The staff gate comes before the Player ID and the alliance are read.
      [actorOf(1, elm.id, 'm1'), input({ fid: 'x' }), coreStrings.noPermission],
      [actorOf(1, abc.id, 'm1b'), input({ allianceTag: 'NOPE' }), coreStrings.noPermission],
      [actorOf(5, abc.id, 'x5'), input({ allianceTag: 'elm' }), coreStrings.noPermission],
      [r4, input({ rank: 'R4' }), coreStrings.noPermission],
      [r5, input({ rank: 'R5' }), coreStrings.noPermission],
      [actorOf(4, elm.id, 'u1'), input(), coreStrings.noPermission],
      [r5, input({ userId: 'bot-1' }), s.addBot],
      [r5, input({ userId: 'ghost' }), s.userNotInServer],
      [r5, input({ fid: '12ab' }), s.invalidFid],
      [r5, input({ allianceTag: 'XYZ' }), structureStrings.allianceNotFound('XYZ')],
      [admin, input({ allianceTag: 'abc' }), structureStrings.allianceNotFound('ABC')],
      [admin, input(), s.addPickAlliance],
    ];
    for (const [actor, value, message] of cases) {
      await expect(add.start(actor, value, t0)).rejects.toThrow(message);
    }
    expect(provider.calls).toEqual([]);
    expect(await members.listAll()).toEqual([]);
    expect(await db.select().from(interactionSessions)).toEqual([]);
  });

  it('lets an Admin register anyone, themselves too, in the alliance given and with any rank', async () => {
    const { add, input, members, gw, abc } = await env();
    gw.addMember('admin');
    const preview = await add.start(admin, input({ userId: 'admin', rank: 'R5', allianceTag: 'abc' }), t0);
    await add.confirm(preview.sessionId, admin, t0);
    expect(await members.get(testIdentity('admin'))).toMatchObject({
      status: 'approved',
      allianceId: abc.id,
      rank: 'R5',
    });
  });

  it('refuses a member, a request waiting with its card and a Player ID of another active member', async () => {
    const { add, r5, input, approved, registration, provider, gw, members, elm } = await env();
    await approved('u2', elm.id, 'R1', '223456789');
    await expect(add.start(r5, input({ userId: 'u2', fid: '323456789' }), t0)).rejects.toThrow(
      s.addAlreadyMember('<@u2>'),
    );
    gw.addMember('u3');
    provider.add({ fid: '423456789' });
    await registration.confirm(testIdentity('u3'), elm.id, '423456789', t0);
    await expect(add.start(r5, input({ userId: 'u3', fid: '523456789' }), t0)).rejects.toThrow(
      s.addAlreadyPending('<@u3>', 'ELM'),
    );
    await expect(add.start(r5, input({ fid: '223456789' }), t0)).rejects.toThrow(s.addFidTaken('223456789'));
    await expect(add.start(r5, input({ fid: '423456789' }), t0)).rejects.toThrow(s.addFidTaken('423456789'));
    expect(await members.get(testIdentity('u1'))).toBeNull();
  });

  it('registers a user rejected less than 24 hours ago: the staff decides', async () => {
    const { add, r4, r5, input, registration, deps, members, elm } = await env();
    await registration.confirm(testIdentity('u1'), elm.id, '123456789', t0);
    await new ReviewService(deps).reject(r4, testIdentity('u1'), 'Wrong alliance', t0);
    const later = new Date(t0.getTime() + HOUR);
    await add.confirm((await add.start(r5, input(), later)).sessionId, r5, later);
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'approved',
      rejectedReason: null,
      rejectedAt: null,
    });
  });

  it('brings back a member who left, and takes the Player ID of a user who left', async () => {
    const { add, r5, input, approved, members, gw, elm } = await env();
    await approved('u1', elm.id, 'R3', '111111111');
    await approved('u2', elm.id, 'R1', '123456789');
    await members.markLeft([testIdentity('u1'), testIdentity('u2')]);
    gw.members.delete('u2');
    await add.confirm((await add.start(r5, input(), t0)).sessionId, r5, t0);
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'approved',
      rank: 'R2',
      previouslyApproved: true,
    });
    expect(await members.fidOwner('123456789')).toEqual({
      identityId: testIdentity('u1'),
      status: 'approved',
      kind: 'main',
    });
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.fid)).toEqual(['123456789']);
    expect(await members.accounts(testIdentity('u2'))).toEqual([]);
  });

  it('checks again on Confirm: a request sent after the preview, or a role lost, stops it without writing', async () => {
    const { add, r5, input, registration, provider, members, gw, elm } = await env();
    const lost = await add.start(r5, input(), t0);
    await expect(add.confirm(lost.sessionId, actorOf(1, elm.id, 'r5'), t0)).rejects.toThrow(
      coreStrings.noPermission,
    );
    provider.add({ fid: '523456789' });
    await registration.confirm(testIdentity('u1'), elm.id, '523456789', t0);
    await expect(add.confirm(lost.sessionId, r5, t0)).rejects.toThrow(s.addAlreadyPending('<@u1>', 'ELM'));
    expect(await members.get(testIdentity('u1'))).toMatchObject({ status: 'pending', rank: 'R1' });
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.fid)).toEqual(['523456789']);
    expect(gw.dms).toEqual([]);
    // The preview is still there: Cancel closes it.
    await add.cancel(lost.sessionId, 'r5', t0);
  });

  it('writes nothing when a request arrives between the checks and the write', async () => {
    const { deps, sessions, r5, input, members, gw, elm, audits } = await env();
    const repo = Object.assign(Object.create(deps.repo) as MemberRepo, {
      addApproved: async (...args: Parameters<MemberRepo['addApproved']>) => {
        await members.submitRequest(testIdentity('u1'), elm.id, lookedUp('523456789'), t0);
        await members.setReviewMessage(testIdentity('u1'), 'card-1');
        return members.addApproved(...args);
      },
    });
    const add = new MemberAddService({ ...deps, repo }, sessions);
    const preview = await add.start(r5, input(), t0);
    await expect(add.confirm(preview.sessionId, r5, t0)).rejects.toThrow(s.addAlreadyPending('<@u1>', 'ELM'));
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'pending',
      reviewMessageId: 'card-1',
    });
    expect((await members.accounts(testIdentity('u1'))).map((a) => a.fid)).toEqual(['523456789']);
    expect(gw.dms).toEqual([]);
    expect(await audits()).toEqual([]);
  });

  it('answers an expired preview, or one of another user, without writing', async () => {
    const { add, r4, r5, input, members } = await env();
    const preview = await add.start(r5, input(), t0);
    const id = preview.sessionId;
    const expired = new Date(t0.getTime() + SESSION_TTL_MS);
    await expect(add.confirm(id, r4, t0)).rejects.toThrow(s.addExpired);
    await expect(add.cancel(id, 'r4', t0)).rejects.toThrow(s.addExpired);
    await expect(add.checkSession(id, 'r4', t0)).rejects.toThrow(s.addExpired);
    await expect(add.enterDetails(id, 'r4', { nickname: 'Snowy', furnace: '' }, t0)).rejects.toThrow(
      s.addExpired,
    );
    await expect(add.confirm(id, r5, expired)).rejects.toThrow(s.addExpired);
    await expect(add.confirm('not-a-session', r5, t0)).rejects.toThrow(s.addExpired);
    expect(await members.get(testIdentity('u1'))).toBeNull();
    // None of them used the session up: its author can still confirm it in time.
    await add.confirm(id, r5, t0);
    expect((await members.get(testIdentity('u1')))?.status).toBe('approved');
  });

  it('Cancel closes the preview, and a preview is confirmed once only', async () => {
    const { add, r5, input, members, audits } = await env();
    const cancelled = await add.start(r5, input(), t0);
    await add.cancel(cancelled.sessionId, 'r5', t0);
    await expect(add.confirm(cancelled.sessionId, r5, t0)).rejects.toThrow(s.addExpired);
    await expect(add.cancel(cancelled.sessionId, 'r5', t0)).rejects.toThrow(s.addExpired);
    expect(await members.get(testIdentity('u1'))).toBeNull();
    const preview = await add.start(r5, input(), t0);
    await add.confirm(preview.sessionId, r5, t0);
    await expect(add.confirm(preview.sessionId, r5, t0)).rejects.toThrow(s.addExpired);
    expect(await audits()).toHaveLength(1);
  });

  it('notes for the staff when the user cannot be renamed or messaged', async () => {
    const { add, r5, input, members, gw } = await env();
    const member = gw.members.get('u1');
    if (!member) throw new Error('missing member');
    member.owner = true;
    member.dmOpen = false;
    const preview = await add.start(r5, input(), t0);
    expect((await add.confirm(preview.sessionId, r5, t0)).notes).toEqual([s.noteNotRenamed, s.noteNoDm]);
    expect((await members.get(testIdentity('u1')))?.status).toBe('approved');
  });

  describe('a player without Discord (userId null)', () => {
    const noDiscord = (over: Partial<AddInput> = {}) => ({
      userId: null,
      fid: '123456789',
      rank: 'R2' as const,
      allianceTag: null,
      ...over,
    });

    it('previews, then registers a portal member: new identity, approved, main account, welcome, no gateway call', async () => {
      const { add, deps, r4, members, gw, elm, channel, posts, audits } = await env();
      const preview = await add.start(r4, noDiscord(), t0);
      expect(preview).toMatchObject({ kind: 'found', userId: null, allianceTag: 'ELM', rank: 'R2' });
      const before = await db.select().from(identities);
      const calls = gw.dms.length;
      // As watchPeopleCalls of portalPerson.test.ts: nothing about the new member reaches the gateway.
      const names = ['addRoles', 'removeRoles', 'setNickname', 'sendDm'] as const;
      const people = names.map((name) =>
        vi.spyOn(gw as unknown as Record<(typeof names)[number], never>, name),
      );
      const done = await add.confirm(preview.sessionId, r4, t0);
      expect(done).toMatchObject({ userId: null, allianceTag: 'ELM', rank: 'R2', notes: [] });
      expect((await db.select().from(identities)).length).toBe(before.length + 1);
      const row = await members.get(done.identityId);
      expect(row).toMatchObject({
        discordUserId: null,
        allianceId: elm.id,
        rank: 'R2',
        status: 'approved',
        approvedBy: r4.identityId,
      });
      expect(await members.accounts(done.identityId)).toMatchObject([{ fid: '123456789', kind: 'main' }]);
      expect(posts(await channel('chat', elm.id)).at(-1)?.payload.content).toBe(
        s.welcomePortalMember('FrostyChief', 'ELM'),
      );
      expect(gw.dms).toHaveLength(calls);
      for (const spy of people) expect(spy).not.toHaveBeenCalled();
      expect(await audits()).toMatchObject([{ target: `<portal:${done.identityId}>` }]);
      expect(deps.portal).not.toBeNull();
    });

    it('is refused while the portal is off or closed', async () => {
      const { add, deps, r4 } = await env();
      deps.portal = null;
      await expect(add.start(r4, noDiscord(), t0)).rejects.toThrow(s.addNoPortal);
      expect(s.addNoPortal).toBe('The portal is turned off: add a member with Discord.');
      deps.portal = { open: false };
      await expect(add.start(r4, noDiscord(), t0)).rejects.toThrow(portalStrings.closed);
    });

    it('takes the new identity away when the registration does not happen, and a failed cleanup does not hide why', async () => {
      const { add, deps, r4 } = await env();
      const before = (await db.select().from(identities)).length;
      vi.spyOn(deps.repo, 'addApproved').mockResolvedValue(null);
      const preview = await add.start(r4, noDiscord(), t0);
      await expect(add.confirm(preview.sessionId, r4, t0)).rejects.toThrow(s.addFidTaken('123456789'));
      expect((await db.select().from(identities)).length).toBe(before);
      // The cleanup fails too: the answer is still the Player ID taken, and the log says the cleanup failed.
      vi.spyOn(deps.identities, 'deleteIfUnused').mockRejectedValue(new Error('db down'));
      const warn = vi.spyOn(deps.logger, 'warn');
      await expect(add.confirm(preview.sessionId, r4, t0)).rejects.toThrow(s.addFidTaken('123456789'));
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        expect.stringContaining('failed'),
      );
    });

    it('leaves no identity behind when Confirm fails (the Player ID taken meanwhile)', async () => {
      const { add, r4, approved, elm } = await env();
      const preview = await add.start(r4, noDiscord(), t0);
      await approved('other', elm.id, 'R2', '123456789');
      const before = (await db.select().from(identities)).length;
      await expect(add.confirm(preview.sessionId, r4, t0)).rejects.toThrow(s.addFidTaken('123456789'));
      expect((await db.select().from(identities)).length).toBe(before);
    });

    it('refuses a Player ID that is already registered, as for a Discord user', async () => {
      const { add, r4, approved, elm } = await env();
      await approved('other', elm.id, 'R2', '123456789');
      await expect(add.start(r4, noDiscord(), t0)).rejects.toThrow(s.addFidTaken('123456789'));
    });
  });
});
