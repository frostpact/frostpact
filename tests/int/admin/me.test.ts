import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AlliancesList, Me } from '../../../src/modules/admin/api/types.ts';
import { MemberRepo } from '../../../src/modules/members/memberRepo.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const me = async (res: Response) => (await res.json()) as Me;
const ok = { ok: true };

describe('GET /api/admin/me', () => {
  it('describes an R4: own alliance, ranks below R4, no Admin actions', async () => {
    const e = await adminEnv(db);
    const members = new MemberRepo(db);
    await members.submitRequest(testIdentity(PERSONAS.dax.id), e.elm.id, lookedUp('411111111'), NOW);
    const res = await e.get('/api/admin/me', await e.signIn('dax'));
    expect(res.status).toBe(200);
    const body = await me(res);
    expect(body).toMatchObject({
      subject: { kind: 'discord', id: PERSONAS.dax.id },
      discordName: 'Dax',
      username: 'dax',
      role: 'R4',
      memberId: testIdentity(PERSONAS.dax.id),
      alliance: {
        id: String(e.elm.id),
        tag: 'ELM',
        kind: 'main',
        state: 1234,
        status: 'active',
        approvedMembers: null,
      },
      scope: { all: false, allianceIds: [String(e.elm.id)] },
      capabilities: {
        addMembers: true,
        assignableRanks: { [String(e.elm.id)]: ['R1', 'R2', 'R3'] },
        assignDiplomat: { ok: false, reason: 'Only R5 and Admins can give the Diplomat role.' },
        manageStateEvents: { ok: false, reason: 'Only Admins manage state events.' },
        addGiftCodes: ok,
        pauseQueue: { ok: false, reason: 'Only Admins can pause or resume the queue.' },
        seeDonations: false,
        manageAlliances: false,
      },
      modules: {
        events: true,
        giftcodes: true,
        giftcodeRedeem: true,
        donations: false,
        portal: true,
        chat: true,
      },
      portalChatUrl: 'https://portal.test/portal/chat',
      sessionExpiresAt: '2026-12-01T15:00:00.000Z',
    });
  });

  it('describes an R5 and an Admin', async () => {
    const e = await adminEnv(db);
    const vik = await me(await e.get('/api/admin/me', await e.signIn('vik')));
    expect(vik.role).toBe('R5');
    expect(vik.memberId).toBeNull();
    expect(vik.capabilities.assignableRanks).toEqual({ [String(e.elm.id)]: ['R1', 'R2', 'R3', 'R4'] });
    expect(vik.capabilities.assignDiplomat).toEqual(ok);
    const root = await me(await e.get('/api/admin/me', await e.signIn('root')));
    expect(root).toMatchObject({
      role: 'admin',
      alliance: null,
      scope: { all: true, allianceIds: [String(e.elm.id), String(e.oak.id)] },
      capabilities: { manageStateEvents: ok, pauseQueue: ok, seeDonations: true, manageAlliances: true },
    });
    expect(root.capabilities.assignableRanks[String(e.oak.id)]).toEqual(['R1', 'R2', 'R3', 'R4', 'R5']);
  });
});

describe('GET /api/admin/me: portalChatUrl', () => {
  const chatUrl = async (opts: Parameters<typeof adminEnv>[2]) => {
    await truncateAll(db);
    const e = await adminEnv(db, {}, opts);
    return (await me(await e.get('/api/admin/me', await e.signIn('root')))).portalChatUrl;
  };

  it('is the chat of the portal when the portal and the chat are on', async () => {
    expect(await chatUrl({})).toBe('https://portal.test/portal/chat');
    expect(await chatUrl({ portalUrl: 'https://portal.example.org' })).toBe(
      'https://portal.example.org/portal/chat',
    );
  });

  it('is null when the portal or the chat is off', async () => {
    expect(await chatUrl({ portal: null })).toBeNull();
    expect(await chatUrl({ chat: false })).toBeNull();
    expect(await chatUrl({ portal: null, chat: false })).toBeNull();
  });
});

describe('GET /api/admin/alliances', () => {
  it('gives the Admin every alliance with the approved members, R4/R5 the active ones only', async () => {
    const e = await adminEnv(db);
    const members = new MemberRepo(db);
    await members.submitRequest(testIdentity('300000000000000001'), e.elm.id, lookedUp('411111112'), NOW);
    await members.approve(testIdentity('300000000000000001'), 'R2', testIdentity('seed'), NOW);
    const academy = await e.repo.create({ tag: 'OLD', name: 'Old academy', kind: 'academy', kid: 1234 });
    await e.repo.archive(academy.id);
    const admin = (await (
      await e.get('/api/admin/alliances', await e.signIn('root'))
    ).json()) as AlliancesList;
    expect(admin.alliances.map((a) => [a.tag, a.status, a.approvedMembers])).toEqual([
      ['ELM', 'active', 1],
      ['OAK', 'active', 0],
      ['OLD', 'archived', 0],
    ]);
    expect(admin.alliances[0]?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // By rank too, for the Alliances page.
    expect(admin.alliances[0]?.ranks).toEqual({ R1: 0, R2: 1, R3: 0, R4: 0, R5: 0 });
    const r4 = (await (await e.get('/api/admin/alliances', await e.signIn('mira'))).json()) as AlliancesList;
    expect(r4.alliances.map((a) => [a.tag, a.approvedMembers, a.ranks])).toEqual([
      ['ELM', null, null],
      ['OAK', null, null],
    ]);
  });
});
