import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { coreStrings } from '../../../src/core/strings.ts';
import { messageLink } from '../../../src/modules/members/deps.ts';
import { RegistrationService } from '../../../src/modules/members/registrationService.ts';
import { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import type { PlayerData } from '../../../src/adapters/playerData.ts';
import { unix } from '../../../src/modules/structure/duration.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { membersEnv } from '../helpers/membersEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { personOf, portalPerson, testIdentity } from '../../helpers/people.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-15T10:00:00Z');
const HOUR = 3_600_000;
const admin = actorOf(0, null, 'admin', true);

async function env() {
  const e = await membersEnv(db);
  const registration = new RegistrationService(e.deps);
  const staff = await e.channel('staff', e.elm.id);
  /** A pending request from `userId`, who is in the server with the Guest role. */
  const request = async (userId: string, fid: string, over: Partial<PlayerData> = {}, when = t0) => {
    e.provider.add({ fid, ...over });
    e.gw.addMember(userId, { roleIds: [await e.role('guest', null)] });
    await registration.confirm(personOf(userId).id, e.elm.id, fid, when);
  };
  const card = () => e.posts(staff)[0]?.payload;
  const r4 = actorOf(4, e.elm.id, 'r4');
  const r5 = actorOf(5, e.elm.id, 'r5');
  return { ...e, review: new ReviewService(e.deps), request, card, staff, r4, r5 };
}

const sorted = (ids: Iterable<string> | undefined) => [...(ids ?? [])].sort();

describe('ReviewService', () => {
  it('says in the approval DM that gift codes are on, when the giftcodes module is on', async () => {
    const { request, gw, r5, deps } = await env();
    await request('u1', '123456789');
    await new ReviewService({ ...deps, giftcodes: true }).approve(r5, testIdentity('u1'), 'R2', t0);
    expect(gw.dms.at(-1)?.payload.content).toBe(s.dmApproved('ELM', 'R2', true));
    expect(s.dmApproved('ELM', 'R2', true)).toContain('#gift-codes');
    expect(s.dmApproved('ELM', 'R2', false)).not.toContain('gift codes');
  });

  it('approves: roles, nickname, welcome, DM, closed card and audit', async () => {
    const { review, request, gw, members, elm, role, channel, posted, card, r5 } = await env();
    await request('u1', '123456789', { nickname: 'FrostyChief' });
    expect(await review.approve(r5, testIdentity('u1'), 'R4', t0)).toEqual({ allianceTag: 'ELM', notes: [] });
    const member = gw.members.get('u1');
    expect(sorted(member?.roleIds)).toEqual(sorted([await role('member', elm.id), await role('r4', elm.id)]));
    expect(member?.nickname).toBe('[ELM] FrostyChief');
    expect(gw.messagesIn(await channel('chat', elm.id)).at(-1)).toEqual({
      content: s.welcomeMember('<@u1>', 'ELM'),
      allowedMentions: { users: ['u1'] },
    });
    expect(gw.dms).toEqual([
      {
        userId: 'u1',
        payload: { content: s.dmApproved('ELM', 'R4', false), allowedMentions: { parse: [] } },
      },
    ]);
    expect(customIdsOf(card())).toEqual([]);
    expect(card()?.embeds?.[0]?.toJSON().fields?.at(-1)?.value).toBe(s.cardApproved('<@r5>', 'R4'));
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'approved',
      rank: 'R4',
      approvedBy: testIdentity('r5'),
    });
    expect(posted.at(-1)).toContain('member.approved');
  });

  it('approves even when roles, channels, card and audit fail after the approval is saved', async () => {
    const { request, deps, members, r5 } = await env();
    await request('u1', '123456789');
    const broken = <T extends object>(base: T, over: Partial<T>): T =>
      Object.assign(Object.create(base) as T, over);
    const down = async (): Promise<never> => {
      throw new Error('database down');
    };
    const review = new ReviewService({
      ...deps,
      roles: broken(deps.roles, { refs: down }),
      setup: broken(deps.setup, { channelId: down }),
      audit: broken(deps.audit, { record: down }),
    });
    expect(await review.approve(r5, testIdentity('u1'), 'R2', t0)).toEqual({
      allianceTag: 'ELM',
      notes: [s.noteRolesFailed, s.noteCardNotUpdated],
    });
    expect((await members.get(testIdentity('u1')))?.status).toBe('approved');
  });

  it('notes when the main account cannot be read, so the nickname is left as it is', async () => {
    const { request, deps, members, gw, r5 } = await env();
    await request('u1', '123456789', { nickname: 'FrostyChief' });
    const repo = Object.assign(Object.create(deps.repo) as typeof deps.repo, {
      mainAccount: async (): Promise<never> => {
        throw new Error('database down');
      },
    });
    const review = new ReviewService({ ...deps, repo });
    expect((await review.approve(r5, testIdentity('u1'), 'R2', t0)).notes).toEqual([s.noteNoMainAccount]);
    expect(gw.members.get('u1')?.nickname).not.toBe('[ELM] FrostyChief');
    expect((await members.get(testIdentity('u1')))?.status).toBe('approved');
  });

  it('notes when the review card cannot be updated, after an approval or a rejection', async () => {
    const { review, request, gw, r4, r5 } = await env();
    await request('u1', '123456789');
    gw.failOn = 'editMessage';
    expect((await review.approve(r5, testIdentity('u1'), 'R2', t0)).notes).toEqual([s.noteCardNotUpdated]);
    await request('u2', '223456789');
    gw.failOn = 'editMessage';
    expect((await review.reject(r4, testIdentity('u2'), 'Not in ELM', t0)).notes).toEqual([
      s.noteCardNotUpdated,
    ]);
  });

  it("announces the approved member's accounts with gift codes on, and a failing listener never fails the approval", async () => {
    const { review, request, accountEvents, members, r5 } = await env();
    const announced: string[] = [];
    accountEvents.onGiftcodesOn('test', async (userId) => void announced.push(userId));
    accountEvents.onGiftcodesOn('broken', async () => {
      throw new Error('db down');
    });
    await request('u1', '123456789');
    expect(await review.approve(r5, testIdentity('u1'), 'R2', t0)).toMatchObject({
      allianceTag: 'ELM',
      notes: [],
    });
    expect(announced).toEqual([testIdentity('u1')]);
    expect((await members.get(testIdentity('u1')))?.status).toBe('approved');
  });

  it('offers and accepts only the ranks below the reviewer', async () => {
    const { review, request, members, r4, r5 } = await env();
    await request('u1', '123456789', { allianceRank: 'R4' });
    expect(await review.approvalOptions(r4, testIdentity('u1'))).toEqual({
      ranks: ['R1', 'R2', 'R3'],
      suggested: 'R1',
    });
    await expect(review.approve(r4, testIdentity('u1'), 'R4', t0)).rejects.toThrow(coreStrings.noPermission);
    expect(await review.approvalOptions(r5, testIdentity('u1'))).toEqual({
      ranks: ['R1', 'R2', 'R3', 'R4'],
      suggested: 'R4',
    });
    await expect(review.approve(r5, testIdentity('u1'), 'R5', t0)).rejects.toThrow(coreStrings.noPermission);
    expect((await review.approvalOptions(admin, testIdentity('u1'))).ranks).toEqual([
      'R1',
      'R2',
      'R3',
      'R4',
      'R5',
    ]);
    await review.approve(admin, testIdentity('u1'), 'R5', t0);
    expect(await members.get(testIdentity('u1'))).toMatchObject({ status: 'approved', rank: 'R5' });
  });

  it('refuses reviewers from another alliance, plain members and the applicant', async () => {
    const { review, request, abc, elm } = await env();
    await request('u1', '123456789');
    await expect(review.approvalOptions(actorOf(5, abc.id, 'x'), testIdentity('u1'))).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(review.checkCanReview(actorOf(1, elm.id, 'y'), testIdentity('u1'))).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(review.checkCanReview(actorOf(4, elm.id, 'u1'), testIdentity('u1'))).rejects.toThrow(
      coreStrings.noPermission,
    );
    await expect(review.checkCanReview(admin, testIdentity('nobody'))).rejects.toThrow(s.notPending);
  });

  it('notes on the card when the user cannot be renamed or messaged', async () => {
    const { review, request, gw, card, r4 } = await env();
    await request('u1', '123456789');
    const member = gw.members.get('u1');
    if (!member) throw new Error('missing member');
    member.owner = true;
    member.dmOpen = false;
    expect((await review.approve(r4, testIdentity('u1'), 'R2', t0)).notes).toEqual([
      s.noteNotRenamed,
      s.noteNoDm,
    ]);
    expect(card()?.embeds?.[0]?.toJSON().fields?.at(-1)?.value).toBe(
      [s.cardApproved('<@r4>', 'R2'), s.noteNotRenamed, s.noteNoDm].join('\n'),
    );
  });

  it('marks the request as left when the user is no longer in the server', async () => {
    const { review, request, gw, members, r4 } = await env();
    await request('u1', '123456789');
    gw.members.delete('u1');
    await expect(review.approve(r4, testIdentity('u1'), 'R2', t0)).rejects.toThrow(s.userLeftServer);
    expect((await members.get(testIdentity('u1')))?.status).toBe('left');
  });

  it('rejects with a reason: DM, closed card, accounts deleted', async () => {
    const { review, request, gw, members, card, posted, r4 } = await env();
    await request('u1', '123456789');
    await expect(review.reject(r4, testIdentity('u1'), '   ', t0)).rejects.toThrow(s.invalidReason);
    expect(await review.reject(r4, testIdentity('u1'), '  Not in ELM  ', t0)).toEqual({
      notes: [],
      who: '<@u1>',
    });
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'rejected',
      rejectedReason: 'Not in ELM',
    });
    expect(await members.accounts(testIdentity('u1'))).toEqual([]);
    expect(gw.dms.at(-1)?.payload.content).toBe(
      s.dmRejected('ELM', 'Not in ELM', unix(new Date(t0.getTime() + 24 * HOUR))),
    );
    expect(customIdsOf(card())).toEqual([]);
    expect(card()?.embeds?.[0]?.toJSON().fields?.at(-1)?.value).toBe(s.cardRejected('<@r4>', 'Not in ELM'));
    expect(posted.at(-1)).toContain('member.rejected');
    await expect(review.reject(r4, testIdentity('u1'), 'again', t0)).rejects.toThrow(s.notPending);
  });

  it('rejects with a reason that has a typed <@uuid>: the DM goes, without the uuid', async () => {
    const { review, request, gw, r4 } = await env();
    await request('u1', '123456789');
    const typed = `see <@${testIdentity('ghost')}> please`;
    expect(await review.reject(r4, testIdentity('u1'), typed, t0)).toEqual({ notes: [], who: '<@u1>' });
    expect(gw.dms.at(-1)?.payload.content).toBe(
      s.dmRejected('ELM', 'see <@…> please', unix(new Date(t0.getTime() + 24 * HOUR))),
    );
  });

  it('rejects even when the card and the audit fail after the rejection is saved', async () => {
    const { request, deps, members, gw, r4 } = await env();
    await request('u1', '123456789');
    const audit = Object.assign(Object.create(deps.audit) as typeof deps.audit, {
      record: async (): Promise<never> => {
        throw new Error('database down');
      },
    });
    const review = new ReviewService({ ...deps, audit });
    gw.failOn = 'editMessage';
    expect(await review.reject(r4, testIdentity('u1'), 'Not in ELM', t0)).toEqual({
      notes: [s.noteCardNotUpdated],
      who: '<@u1>',
    });
    expect(await members.get(testIdentity('u1'))).toMatchObject({
      status: 'rejected',
      rejectedReason: 'Not in ELM',
    });
  });

  it('decides a request only once', async () => {
    const { review, request, r4, r5 } = await env();
    await request('u1', '123456789');
    await review.approve(r4, testIdentity('u1'), 'R2', t0);
    await expect(review.approve(r5, testIdentity('u1'), 'R3', t0)).rejects.toThrow(s.notPending);
    await expect(review.reject(r5, testIdentity('u1'), 'late', t0)).rejects.toThrow(s.notPending);
  });

  it('lists the pending requests to the staff of the alliance', async () => {
    const { review, request, members, staff, abc, r4 } = await env();
    await request('u1', '123456789');
    await request('u2', '223456789', {}, new Date(t0.getTime() + 60_000));
    const cardId = (await members.get(testIdentity('u1')))?.reviewMessageId ?? '';
    const list = await review.pending(r4, r4.allianceId ?? 0);
    expect(list.map((p) => p.identityId)).toEqual([testIdentity('u1'), testIdentity('u2')]);
    expect(list[0]).toEqual({
      identityId: testIdentity('u1'),
      who: '<@u1>',
      requestedAt: t0,
      link: messageLink('guild-1', staff, cardId),
    });
    await expect(review.pending(actorOf(5, abc.id, 'x'), r4.allianceId ?? 0)).rejects.toThrow(
      coreStrings.noPermission,
    );
  });

  it('names a person of the portal in the pending list by the nickname, with (portal)', async () => {
    const { review, members, elm, r4 } = await env();
    const ana = await portalPerson(db, 'ana');
    await members.submitRequest(ana.id, elm.id, lookedUp('323456789', { nickname: 'Ana' }), t0);
    expect(await review.pending(r4, elm.id)).toEqual([
      { identityId: ana.id, who: 'Ana (portal)', requestedAt: t0, link: null },
    ]);
  });
});
