import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type { DiscordUsersList, MembersPage } from '../../../src/modules/admin/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ID = {
  dax: PERSONAS.dax.id,
  vik: PERSONAS.vik.id,
  root: PERSONAS.root.id,
  ana: '300000000000000001',
  bo: '300000000000000002',
  cy: '300000000000000003',
  nia: '300000000000000006',
};

/** ELM: Vik R5, Dax R4, Ana R3, Bo R4, Cy waiting with a card; OAK: Nia R2. Every one in the server with the roles. */
async function seeded() {
  const e = await adminEnv(db);
  await e.approved(ID.vik, e.elm.id, 'R5', '411111100', { nickname: 'VikMain' });
  await e.approved(ID.dax, e.elm.id, 'R4', '411111110', { nickname: 'DaxMain' });
  await e.approved(ID.ana, e.elm.id, 'R3', '411111111', { nickname: 'Ana' });
  await e.approved(ID.bo, e.elm.id, 'R4', '411111112', { nickname: 'Bo' });
  await e.request(ID.cy, e.elm.id, '411111113', { nickname: 'Cy' });
  await e.approved(ID.nia, e.oak.id, 'R2', '411111116', { nickname: 'Nia' });
  const roleIds = (id: string) => [...(e.gw.members.get(id)?.roleIds ?? [])];
  const lastAudit = async () => (await db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(1))[0];
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string } }).error;
  return { ...e, roleIds, lastAudit, error };
}
const result = async (res: Response) => (await res.json()) as ActionResult;

describe('POST /api/admin/members/:id/rank', () => {
  it('lets an R4 change an R3 of the own alliance: roles on Discord, audit with via panel in #bot-log', async () => {
    const e = await seeded();
    const res = await e.send(
      'POST',
      `/api/admin/members/${testIdentity(ID.ana)}/rank`,
      await e.signIn('dax'),
      {
        rank: 'R2',
      },
    );
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: '✅ @Ana is now R2.', notes: [] });
    expect((await e.members.get(testIdentity(ID.ana)))?.rank).toBe('R2');
    expect(await e.lastAudit()).toMatchObject({
      actorId: testIdentity(ID.dax),
      action: 'member.rank',
      target: `<@${ID.ana}>`,
      details: { from: 'R3', to: 'R2', via: 'panel' },
    });
    expect(e.posted.at(-1)).toContain('via: panel');
    expect(e.roleIds(ID.ana)).toContain(await e.role('member', e.elm.id));
  });

  it('follows canChangeRank: an R4 gives up to R3, an R5 up to R4, never the own rank or above', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const vik = await e.signIn('vik');
    const rank = (cookie: string, id: string, to: string) =>
      e.send('POST', `/api/admin/members/${testIdentity(id)}/rank`, cookie, { rank: to });
    expect((await rank(dax, ID.ana, 'R1')).status).toBe(200);
    const r4 = await rank(dax, ID.ana, 'R4');
    expect(r4.status).toBe(403);
    expect(await e.error(r4)).toEqual({
      code: 'forbidden',
      message: "You don't have permission to do this.",
    });
    expect((await rank(vik, ID.ana, 'R4')).status).toBe(200);
    expect((await e.members.get(testIdentity(ID.ana)))?.rank).toBe('R4');
    expect((await rank(vik, ID.ana, 'R5')).status).toBe(403);
    expect(e.roleIds(ID.ana)).toContain(await e.role('r4', e.elm.id));
  });

  it('follows canActOnMember: an R4 not on an R4 nor on themselves, an Admin also on themselves', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    expect(
      (await e.send('POST', `/api/admin/members/${testIdentity(ID.bo)}/rank`, dax, { rank: 'R3' })).status,
    ).toBe(403);
    expect(
      (await e.send('POST', `/api/admin/members/${testIdentity(ID.dax)}/rank`, dax, { rank: 'R3' })).status,
    ).toBe(403);
    await e.approved(ID.root, e.elm.id, 'R3', '411111101', { nickname: 'RootMain' });
    const root = await e.signIn('root');
    expect(
      (await e.send('POST', `/api/admin/members/${testIdentity(ID.root)}/rank`, root, { rank: 'R5' })).status,
    ).toBe(200);
  });

  it('refuses the same rank, another alliance, an unknown member and a bad rank', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const same = await e.send('POST', `/api/admin/members/${testIdentity(ID.ana)}/rank`, vik, { rank: 'R3' });
    expect(same.status).toBe(422);
    expect(await e.error(same)).toEqual({ code: 'rejected', message: 'The member is already R3.' });
    const other = await e.send('POST', `/api/admin/members/${testIdentity(ID.nia)}/rank`, vik, {
      rank: 'R1',
    });
    expect(other.status).toBe(403);
    expect(await e.error(other)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    const unknown = await e.send('POST', `/api/admin/members/${testIdentity('999')}/rank`, vik, {
      rank: 'R1',
    });
    expect(unknown.status).toBe(404);
    expect(await e.error(unknown)).toEqual({ code: 'not_found', message: 'Member not found.' });
    expect(
      (await e.send('POST', `/api/admin/members/${testIdentity(ID.ana)}/rank`, vik, { rank: 'R9' })).status,
    ).toBe(400);
    // An error names users from the last read of the server (it never waits for Discord): the list read it.
    await e.get('/api/admin/members', vik);
    const pending = await e.send('POST', `/api/admin/members/${testIdentity(ID.cy)}/rank`, vik, {
      rank: 'R2',
    });
    expect(await e.error(pending)).toEqual({ code: 'rejected', message: '@Cy is not an approved member.' });
  });

  it('needs the CSRF header of the panel like every change', async () => {
    const e = await seeded();
    const res = await e.app.request(`/api/admin/members/${testIdentity(ID.ana)}/rank`, {
      method: 'POST',
      body: JSON.stringify({ rank: 'R2' }),
      headers: { 'Content-Type': 'application/json', cookie: await e.signIn('dax') },
    });
    expect(res.status).toBe(403);
    expect((await e.members.get(testIdentity(ID.ana)))?.rank).toBe('R3');
  });
});

describe('POST /api/admin/members/:id/transfer and /remove', () => {
  it('moves a member to the alliance of the id, rank back to R1, with the notice to its staff', async () => {
    const e = await seeded();
    const res = await e.send(
      'POST',
      `/api/admin/members/${testIdentity(ID.ana)}/transfer`,
      await e.signIn('dax'),
      {
        allianceId: String(e.oak.id),
      },
    );
    expect(res.status).toBe(200);
    // No read of the server before: the confirmation reads it after the move, with the nickname of the alliance.
    expect((await result(res)).message).toBe('✅ @[OAK] Ana moved to OAK (rank reset to R1).');
    expect(await e.members.get(testIdentity(ID.ana))).toMatchObject({ allianceId: e.oak.id, rank: 'R1' });
    expect(await e.lastAudit()).toMatchObject({
      action: 'member.transferred',
      details: { from: 'ELM', to: 'OAK', via: 'panel' },
    });
    const staff = (await e.setup.channelId('staff', e.oak.id)) ?? '';
    expect(e.gw.messagesIn(staff).at(-1)?.content).toContain('was moved from ELM to OAK');
  });

  it('refuses to move a member of another alliance, with the answer of the scope', async () => {
    const e = await seeded();
    const res = await e.send(
      'POST',
      `/api/admin/members/${testIdentity(ID.nia)}/transfer`,
      await e.signIn('vik'),
      {
        allianceId: String(e.elm.id),
      },
    );
    expect(res.status).toBe(403);
    expect(await e.error(res)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    expect(await e.members.get(testIdentity(ID.nia))).toMatchObject({ allianceId: e.oak.id, rank: 'R2' });
  });

  it('refuses an unknown alliance, an archived one and the same alliance', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const move = (allianceId: string) =>
      e.send('POST', `/api/admin/members/${testIdentity(ID.ana)}/transfer`, root, { allianceId });
    const unknown = await move('999');
    expect(unknown.status).toBe(404);
    expect(await e.error(unknown)).toEqual({ code: 'not_found', message: 'Alliance not found.' });
    const old = await e.repo.create({ tag: 'OLD', name: 'Old academy', kind: 'academy', kid: 1234 });
    await e.repo.archive(old.id);
    const archived = await move(String(old.id));
    expect(await e.error(archived)).toEqual({
      code: 'rejected',
      message: 'No active alliance with tag OLD.',
    });
    const same = await move(String(e.elm.id));
    expect(await e.error(same)).toEqual({
      code: 'rejected',
      message: 'The member is already in this alliance.',
    });
    expect((await move('OAK')).status).toBe(400);
  });

  it('removes an approved member from the alliance, never one waiting for review', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const res = await e.send('POST', `/api/admin/members/${testIdentity(ID.ana)}/remove`, dax);
    expect(res.status).toBe(200);
    expect((await result(res)).message).toBe('✅ @Ana was removed from the alliance.');
    expect((await e.members.get(testIdentity(ID.ana)))?.status).toBe('left');
    expect(await e.lastAudit()).toMatchObject({ action: 'member.removed', details: { via: 'panel' } });
    const pending = await e.send('POST', `/api/admin/members/${testIdentity(ID.cy)}/remove`, dax);
    expect(pending.status).toBe(422);
    expect(
      (await e.send('POST', `/api/admin/members/${testIdentity(ID.ana)}/remove`, dax, { extra: 1 })).status,
    ).toBe(400);
  });
});

describe('PUT /api/admin/members/:id/diplomat', () => {
  it('lets R5 and Admins give and take the role, never an R4; the list shows it at once', async () => {
    const e = await seeded();
    const diplomat = await e.role('diplomat', null);
    const r4 = await e.send(
      'PUT',
      `/api/admin/members/${testIdentity(ID.ana)}/diplomat`,
      await e.signIn('dax'),
      {
        on: true,
      },
    );
    expect(r4.status).toBe(403);
    const vik = await e.signIn('vik');
    const list = async () => (await (await e.get('/api/admin/members', vik)).json()) as MembersPage;
    expect((await list()).rows.find((r) => r.member.id === testIdentity(ID.ana))?.member.diplomat).toBe(
      false,
    );
    const on = await e.send('PUT', `/api/admin/members/${testIdentity(ID.ana)}/diplomat`, vik, { on: true });
    expect(on.status).toBe(200);
    expect((await result(on)).message).toBe('✅ @Ana is now a Diplomat.');
    expect(e.roleIds(ID.ana)).toContain(diplomat);
    expect((await list()).rows.find((r) => r.member.id === testIdentity(ID.ana))?.member.diplomat).toBe(true);
    expect(await e.lastAudit()).toMatchObject({ action: 'member.diplomat_added', details: { via: 'panel' } });
    const off = await e.send(
      'PUT',
      `/api/admin/members/${testIdentity(ID.ana)}/diplomat`,
      await e.signIn('root'),
      {
        on: false,
      },
    );
    expect(off.status).toBe(200);
    expect(e.roleIds(ID.ana)).not.toContain(diplomat);
  });

  it('refuses an R5 on a member of another alliance: ManageService does not check it, the route does', async () => {
    const e = await seeded();
    const res = await e.send(
      'PUT',
      `/api/admin/members/${testIdentity(ID.nia)}/diplomat`,
      await e.signIn('vik'),
      {
        on: true,
      },
    );
    expect(res.status).toBe(403);
    expect(await e.error(res)).toEqual({ code: 'forbidden', message: 'This belongs to another alliance.' });
    expect(e.roleIds(ID.nia)).not.toContain(await e.role('diplomat', null));
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'member.diplomat_added'))).toEqual([]);
  });

  it('refuses a member who is not in the server and a body out of the schema', async () => {
    const e = await seeded();
    e.gw.members.delete(ID.ana);
    const vik = await e.signIn('vik');
    const res = await e.send('PUT', `/api/admin/members/${testIdentity(ID.ana)}/diplomat`, vik, { on: true });
    expect(res.status).toBe(422);
    expect(await e.error(res)).toEqual({ code: 'rejected', message: 'This user is not in the server.' });
    expect(
      (await e.send('PUT', `/api/admin/members/${testIdentity(ID.ana)}/diplomat`, vik, { on: 'yes' })).status,
    ).toBe(400);
  });
});

describe('the answer of an action never waits for a full read of the server', () => {
  /** Counts the full reads of the server; `fail` makes them throw, as when Discord does not answer. */
  function countReads(e: Awaited<ReturnType<typeof seeded>>, fail = false) {
    const listMembers = e.gw.listMembers.bind(e.gw);
    const reads = { count: 0 };
    e.gw.listMembers = async () => {
      reads.count++;
      if (fail) throw new Error('Members did not arrive in time.');
      return listMembers();
    };
    return reads;
  }
  /** A minute and a second later: the last read of the server is too old. */
  const aMinuteLater = (e: Awaited<ReturnType<typeof seeded>>) => {
    e.clock.now = new Date(e.clock.now.getTime() + 61_000);
  };
  const diplomatIn = (page: MembersPage, id: string) =>
    page.rows.find((r) => r.member.id === testIdentity(id))?.member.diplomat;

  it('answers a rank change that worked with the names of the last read, when a new read fails', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    expect((await e.get('/api/admin/members', vik)).status).toBe(200);
    const reads = countReads(e, true);
    aMinuteLater(e);
    const res = await e.send('POST', `/api/admin/members/${testIdentity(ID.ana)}/rank`, vik, { rank: 'R4' });
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: '✅ @Ana is now R4.', notes: [] });
    expect(reads.count).toBe(0);
    expect((await e.members.get(testIdentity(ID.ana)))?.rank).toBe('R4');
    expect(e.roleIds(ID.ana)).toContain(await e.role('r4', e.elm.id));
  });

  it('names the member by id when the server was never read and the read fails', async () => {
    const e = await seeded();
    const reads = countReads(e, true);
    const res = await e.send(
      'POST',
      `/api/admin/members/${testIdentity(ID.ana)}/rank`,
      await e.signIn('vik'),
      {
        rank: 'R4',
      },
    );
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: `✅ @${ID.ana} is now R4.`, notes: [] });
    expect(reads.count).toBe(1);
    expect((await e.members.get(testIdentity(ID.ana)))?.rank).toBe('R4');
  });

  it('gives Diplomat reading again only that member: the list shows it, even when the server cannot be read', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const list = async () => (await (await e.get('/api/admin/members', vik)).json()) as MembersPage;
    expect(diplomatIn(await list(), ID.ana)).toBe(false);
    const reads = countReads(e, true);
    aMinuteLater(e);
    const res = await e.send('PUT', `/api/admin/members/${testIdentity(ID.ana)}/diplomat`, vik, { on: true });
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: '✅ @Ana is now a Diplomat.', notes: [] });
    expect(reads.count).toBe(0);
    expect(e.roleIds(ID.ana)).toContain(await e.role('diplomat', null));
    expect(await e.lastAudit()).toMatchObject({ action: 'member.diplomat_added', details: { via: 'panel' } });
    // The last read is too old and a new one fails: the list shows the last one, with the change.
    expect(diplomatIn(await list(), ID.ana)).toBe(true);
    expect(reads.count).toBe(1);
  });

  it('answers a Diplomat change that worked when that member cannot be read again; the next list reads the server', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const list = async () => (await (await e.get('/api/admin/members', vik)).json()) as MembersPage;
    expect(diplomatIn(await list(), ID.ana)).toBe(false);
    const reads = countReads(e);
    // The role is given, then Discord stops answering about the member.
    const addRoles = e.gw.addRoles.bind(e.gw);
    e.gw.addRoles = async (userId, roleIds) => {
      await addRoles(userId, roleIds);
      e.gw.failOn = 'getMember';
    };
    const res = await e.send('PUT', `/api/admin/members/${testIdentity(ID.ana)}/diplomat`, vik, { on: true });
    expect(res.status).toBe(200);
    expect(await result(res)).toEqual({ message: '✅ @Ana is now a Diplomat.', notes: [] });
    expect(e.gw.failOn).toBeNull();
    expect(reads.count).toBe(0);
    expect(e.roleIds(ID.ana)).toContain(await e.role('diplomat', null));
    expect(diplomatIn(await list(), ID.ana)).toBe(true);
    expect(reads.count).toBe(1);
  });
});

describe('GET /api/admin/discord-users', () => {
  it('finds users of the server by name or username, without bots, with their registration', async () => {
    const e = await seeded();
    e.gw.addMember('300000000000000009', { displayName: 'Frostbite', username: 'frostbite_new' });
    e.gw.addMember('300000000000000010', { displayName: 'FrostBot', username: 'frostbot', bot: true });
    const res = await e.get('/api/admin/discord-users?q=frost', await e.signIn('dax'));
    expect(res.status).toBe(200);
    expect(((await res.json()) as DiscordUsersList).users).toEqual([
      { id: '300000000000000009', discordName: 'Frostbite', username: 'frostbite_new', memberStatus: null },
    ]);
    const cy = (await (
      await e.get('/api/admin/discord-users?q=cy', await e.signIn('dax'))
    ).json()) as DiscordUsersList;
    expect(cy.users.map((u) => [u.discordName, u.memberStatus])).toEqual([['Cy', 'pending']]);
  });

  it('wants 2 characters and allows 30 searches a minute per session', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const short = await e.get('/api/admin/discord-users?q=a', dax);
    expect(short.status).toBe(400);
    expect(((await short.json()) as { error: { fields: Record<string, string> } }).error.fields).toEqual({
      q: 'Type at least 2 characters.',
    });
    // The refused search counts too: 1 + 29, then the 31st of the minute is refused.
    for (let i = 0; i < 29; i++) expect((await e.get('/api/admin/discord-users?q=an', dax)).status).toBe(200);
    const limited = await e.get('/api/admin/discord-users?q=an', dax);
    expect(limited.status).toBe(429);
    expect(await e.error(limited)).toEqual({
      code: 'rate_limited',
      message: 'Too many searches in a short time. Wait a minute and try again.',
    });
    expect((await e.get('/api/admin/discord-users?q=an', await e.signIn('vik'))).status).toBe(200);
  });
});
