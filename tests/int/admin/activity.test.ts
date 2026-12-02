import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { EMPTY_SNAPSHOT } from '../../../src/modules/admin/directory.ts';
import { ActivityReader } from '../../../src/modules/admin/read/activity.ts';
import { staffScope } from '../../../src/modules/admin/scope.ts';
import type { ActivityPage } from '../../../src/modules/admin/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ANA = '300000000000000001';
const NIA = '300000000000000006';

/** Ten rows of the log, one an hour, newest last: of ELM, of OAK, of the whole server, and one written before 0011. */
async function seeded() {
  const e = await adminEnv(db);
  await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
  await e.approved(NIA, e.oak.id, 'R2', '411111116', { nickname: 'Nia' });
  const { vik, dax, mira, root } = PERSONAS;
  const row = (
    hours: number,
    actorId: IdentityId | null,
    action: string,
    target: string,
    allianceId: number | null,
    details = {},
  ) => ({
    actorId,
    action,
    target,
    allianceId,
    details,
    at: ago(hours * HOUR),
  });
  await db.insert(auditLog).values([
    row(10, testIdentity(root.id), 'setup.apply', 'server', null),
    row(9, testIdentity(vik.id), 'member.rank', `<@${ANA}>`, e.elm.id, {
      from: 'R1',
      to: 'R2',
      via: 'panel',
    }),
    row(8, testIdentity(mira.id), 'member.rank', `<@${NIA}>`, e.oak.id, { from: 'R1', to: 'R2' }),
    row(7, testIdentity(mira.id), 'member.transferred', `<@${ANA}>`, e.oak.id, { from: 'OAK', to: 'ELM' }),
    row(6, testIdentity(vik.id), 'event.create', '🐻 Bear Trap (#1)', e.elm.id),
    row(5, testIdentity(dax.id), 'giftcode.add', 'FROST2611', e.elm.id),
    row(4, testIdentity(root.id), 'donations.update', '#donations', null, { links: 2 }),
    row(3, testIdentity(root.id), 'alliance.add', 'OAK', e.oak.id, { kind: 'sister', state: 1234 }),
    row(2, null, 'ticket.open', 'ticket-support-1', e.elm.id),
    row(1, testIdentity(dax.id), 'event.attendance', `<@${ANA}>`, e.elm.id, { present: true }),
  ]);
  const page = async (path: string, persona: 'root' | 'vik' | 'dax' | 'mira') => {
    const res = await e.get(path, await e.signIn(persona));
    expect(res.status, path).toBe(200);
    return (await res.json()) as ActivityPage;
  };
  return { ...e, page };
}

const actions = (p: ActivityPage) => p.entries.map((x) => x.action);

describe('GET /api/admin/activity', () => {
  it('shows the Admin every row, newest first, with the counts of the groups and the actors', async () => {
    const e = await seeded();
    const p = await e.page('/api/admin/activity', 'root');
    expect(actions(p)).toEqual([
      'event.attendance',
      'ticket.open',
      'alliance.add',
      'donations.update',
      'giftcode.add',
      'event.create',
      'member.transferred',
      'member.rank',
      'member.rank',
      'setup.apply',
    ]);
    expect(p.counts).toEqual({
      all: 10,
      members: 3,
      events: 2,
      giftcodes: 1,
      donations: 1,
      alliances: 1,
      system: 2,
    });
    expect(p.actors.map((a) => a.name)).toEqual(['Dax', 'Mira', 'Root', 'The bot', 'Vik']);
    expect(p.next).toBeNull();
    expect(p.entries[0]).toMatchObject({
      actor: { id: testIdentity(PERSONAS.dax.id), name: 'Dax' },
      targetText: '@Ana',
      targetMemberId: testIdentity(ANA),
      allianceId: String(e.elm.id),
      details: { present: true },
      via: 'discord',
    });
    expect(p.entries.at(-1)?.allianceId).toBeNull();
  });

  it('shows an R4 the rows of the own alliance and the transfers into it, never those without an alliance', async () => {
    const e = await seeded();
    const dax = await e.page('/api/admin/activity', 'dax');
    expect(actions(dax)).toEqual([
      'event.attendance',
      'ticket.open',
      'giftcode.add',
      'event.create',
      'member.transferred',
      'member.rank',
    ]);
    expect(dax.counts).toEqual({
      all: 6,
      members: 2,
      events: 2,
      giftcodes: 1,
      donations: 0,
      alliances: 0,
      system: 1,
    });
    expect(dax.actors.map((a) => a.name)).toEqual(['Dax', 'Mira', 'The bot', 'Vik']);
    // OAK sees its own rows and the transfer out of it, without a link to a member who is now in ELM.
    const mira = await e.page('/api/admin/activity', 'mira');
    expect(actions(mira)).toEqual(['alliance.add', 'member.transferred', 'member.rank']);
    expect(mira.entries[1]?.targetMemberId).toBeNull();
    expect(mira.entries[2]?.targetMemberId).toBe(testIdentity(NIA));
  });

  it('counts the portal chat actions in the Members group', async () => {
    const e = await seeded();
    await db.insert(auditLog).values({
      actorId: testIdentity(PERSONAS.vik.id),
      action: 'chat.delete',
      target: '<@' + ANA + '>',
      allianceId: null,
      details: {},
      at: ago(0),
    });
    const members = await e.page('/api/admin/activity?group=members', 'root');
    expect(actions(members)).toContain('chat.delete');
    expect(actions(await e.page('/api/admin/activity?group=system', 'root'))).not.toContain('chat.delete');
  });

  it('filters by group, actor and text, and keeps the counts of the other filters', async () => {
    const e = await seeded();
    const members = await e.page(
      `/api/admin/activity?group=members&actor=${testIdentity(PERSONAS.mira.id)}`,
      'root',
    );
    expect(actions(members)).toEqual(['member.transferred', 'member.rank']);
    // The pills count what the other filters leave: Dax's rows of every group.
    const dax = await e.page(
      `/api/admin/activity?group=events&actor=${testIdentity(PERSONAS.dax.id)}`,
      'root',
    );
    expect(actions(dax)).toEqual(['event.attendance']);
    expect(dax.counts).toEqual({
      all: 2,
      members: 0,
      events: 1,
      giftcodes: 1,
      donations: 0,
      alliances: 0,
      system: 0,
    });
    expect(actions(await e.page('/api/admin/activity?group=system', 'root'))).toEqual([
      'ticket.open',
      'setup.apply',
    ]);
    expect(actions(await e.page('/api/admin/activity?actor=system', 'dax'))).toEqual(['ticket.open']);
    // A name of the server finds the rows about that member; any other text the action, the target or the details.
    expect(actions(await e.page('/api/admin/activity?q=ana', 'dax'))).toEqual([
      'event.attendance',
      'member.transferred',
      'member.rank',
    ]);
    expect(actions(await e.page('/api/admin/activity?q=FROST', 'dax'))).toEqual(['giftcode.add']);
    expect(actions(await e.page('/api/admin/activity?q=sister', 'root'))).toEqual(['alliance.add']);
    expect(actions(await e.page('/api/admin/activity?q=100%25', 'root'))).toEqual([]);
  });

  it('keeps the search of an R4 inside the own scope: a name that belongs to rows of another alliance finds nothing', async () => {
    const e = await seeded();
    // Nia is only in OAK: her rows are the Admin's and Mira's, never Dax's.
    expect(actions(await e.page('/api/admin/activity?q=nia', 'root'))).toEqual(['member.rank']);
    const hidden = await e.page('/api/admin/activity?q=nia', 'dax');
    expect(hidden.entries).toEqual([]);
    expect(hidden.counts.all).toBe(0);
    // Mira did rows in both alliances: Dax finds the transfer into ELM, not the rank change of OAK.
    expect(actions(await e.page('/api/admin/activity?q=mira', 'dax'))).toEqual(['member.transferred']);
    expect(actions(await e.page('/api/admin/activity?q=mira', 'root'))).toEqual([
      'member.transferred',
      'member.rank',
    ]);
  });

  it('gives an R5 without an alliance an empty page with zero counts, whatever the search', async () => {
    const e = await seeded();
    // Not reachable by a request (an R4 or R5 always has an alliance): the reader is asked directly.
    const r5: Actor = {
      identityId: testIdentity(PERSONAS.vik.id),
      discordUserId: PERSONAS.vik.id,
      isAdmin: false,
      isModerator: false,
      allianceId: null,
      level: 5,
    };
    const scope = staffScope(r5, await e.repo.list());
    expect(scope).toEqual({ all: false, allianceIds: [] });
    const reader = new ActivityReader({ db, identities: e.identities });
    for (const q of [undefined, 'ana']) {
      const p = await reader.page(scope, await e.repo.list(), { q, limit: 40 }, EMPTY_SNAPSHOT);
      expect(p, String(q)).toEqual({
        entries: [],
        next: null,
        counts: { all: 0, members: 0, events: 0, giftcodes: 0, donations: 0, alliances: 0, system: 0 },
        actors: [],
      });
    }
  });

  it('reads the log a page at a time with the cursor of the page before', async () => {
    const e = await seeded();
    const first = await e.page('/api/admin/activity?limit=4', 'root');
    expect(actions(first)).toHaveLength(4);
    expect(first.next).not.toBeNull();
    const second = await e.page(`/api/admin/activity?limit=4&before=${first.next ?? ''}`, 'root');
    const third = await e.page(`/api/admin/activity?limit=4&before=${second.next ?? ''}`, 'root');
    expect([...actions(first), ...actions(second), ...actions(third)]).toEqual(
      actions(await e.page('/api/admin/activity', 'root')),
    );
    expect(third.next).toBeNull();
    // Two rows at the same time are told apart by the id.
    await db.update(auditLog).set({ at: ago(HOUR) });
    const a = await e.page('/api/admin/activity?limit=6', 'root');
    const b = await e.page(`/api/admin/activity?limit=6&before=${a.next ?? ''}`, 'root');
    expect(new Set([...a.entries, ...b.entries].map((x) => x.id)).size).toBe(10);
  });

  it('keeps a row in the same millisecond as the last row of a page, a few microseconds earlier', async () => {
    const e = await adminEnv(db);
    // The log keeps microseconds (now() of Postgres): A and B in the same millisecond, B 500 µs earlier; C before both.
    await db.execute(
      sql`insert into audit_log (actor_id, action, target, at) values
        (null, 'probe.row', 'A', '2026-11-24 14:00:00.123900+00'),
        (null, 'probe.row', 'B', '2026-11-24 14:00:00.123400+00'),
        (null, 'probe.row', 'C', '2026-11-24 14:00:00.100000+00')`,
    );
    const root = await e.signIn('root');
    const seen: string[] = [];
    let before = '';
    for (let i = 0; i < 4; i++) {
      const res = await e.get(`/api/admin/activity?limit=1${before === '' ? '' : `&before=${before}`}`, root);
      expect(res.status).toBe(200);
      const p = (await res.json()) as ActivityPage;
      seen.push(...p.entries.map((x) => x.targetText));
      if (p.next === null) break;
      before = p.next;
    }
    expect(seen).toEqual(['A', 'B', 'C']);
  });

  it('refuses a cursor, a group or a limit that is not one', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const bad = await e.get('/api/admin/activity?before=nope', root);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({
      error: {
        code: 'invalid',
        message: 'Check the highlighted fields.',
        fields: { before: 'Not a valid page of the log.' },
      },
    });
    // A cursor of the right shape on a day that does not exist (the year 0 neither, for Postgres), or a time without
    // its microseconds.
    for (const text of [
      '2026-02-30T10:00:00.000000Z|5',
      '0000-01-01T00:00:00.000000Z|5',
      '2026-11-24T10:00:00.123Z|5',
      '2026-11-24T10:00:00.123456Z|x',
    ]) {
      const res = await e.get(`/api/admin/activity?before=${Buffer.from(text).toString('base64url')}`, root);
      expect(res.status, text).toBe(400);
    }
    // A Discord id is no actor since the identities: the actors are uuids or 'system'.
    for (const q of [
      'group=chat',
      'limit=0',
      'limit=101',
      'actor=123',
      `actor=${PERSONAS.dax.id}`,
      `q=${'x'.repeat(65)}`,
    ]) {
      expect((await e.get(`/api/admin/activity?${q}`, root)).status, q).toBe(400);
    }
  });

  it('names a member without Discord by the main nickname and links the rows about them', async () => {
    const e = await adminEnv(db);
    const p = await portalPerson(db, 'ana');
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp('411111199', { nickname: 'AnaPortal' }),
      'R1',
      testIdentity('seed'),
      NOW,
    );
    await db.insert(auditLog).values([
      {
        actorId: p.id,
        action: 'member.account',
        target: `<portal:${p.id}>`,
        allianceId: e.elm.id,
        at: ago(HOUR),
      },
      {
        actorId: null,
        action: 'member.left',
        target: `<portal:${p.id.toUpperCase()}>`,
        allianceId: e.elm.id,
        at: ago(2 * HOUR),
      },
    ]);
    const res = await e.get('/api/admin/activity', await e.signIn('dax'));
    const page = (await res.json()) as ActivityPage;
    expect(page.entries.map((x) => [x.actor, x.targetText, x.targetMemberId])).toEqual([
      [{ id: p.id, name: 'AnaPortal' }, '@AnaPortal (portal)', p.id],
      [{ id: 'system', name: 'The bot' }, '@AnaPortal (portal)', p.id],
    ]);
    expect(page.actors).toContainEqual({ id: p.id, name: 'AnaPortal' });
    const mine = await e.get(`/api/admin/activity?actor=${p.id}`, await e.signIn('dax'));
    expect(((await mine.json()) as ActivityPage).entries.map((x) => x.action)).toEqual(['member.account']);
  });

  it('finds the rows of a member without Discord by the main nickname, as actor and as target', async () => {
    const e = await adminEnv(db);
    const p = await portalPerson(db, 'sasha');
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp('411111198', { nickname: 'Sasha' }),
      'R1',
      testIdentity('seed'),
      NOW,
    );
    await db.insert(auditLog).values([
      {
        actorId: p.id,
        action: 'member.account',
        target: 'FID 411111198',
        allianceId: e.elm.id,
        at: ago(HOUR),
      },
      {
        actorId: null,
        action: 'member.left',
        target: `<portal:${p.id.toUpperCase()}>`,
        allianceId: e.elm.id,
        at: ago(2 * HOUR),
      },
      { actorId: null, action: 'setup.apply', target: 'server', allianceId: e.elm.id, at: ago(3 * HOUR) },
    ]);
    const res = await e.get('/api/admin/activity?q=sash', await e.signIn('dax'));
    expect(((await res.json()) as ActivityPage).entries.map((x) => x.action)).toEqual([
      'member.account',
      'member.left',
    ]);
  });

  it('writes the text of the details as plain text, with the mentions as names, like the target', async () => {
    const e = await adminEnv(db);
    await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const p = await portalPerson(db, 'ana');
    await db.insert(auditLog).values([
      {
        // A pause written by an older version: the reason starts with the author.
        actorId: testIdentity(PERSONAS.root.id),
        action: 'giftcode.pause',
        target: 'gift code queue',
        allianceId: null,
        details: { reason: `paused by <@${PERSONAS.root.id}>: **Manual** check` },
        at: ago(HOUR),
      },
      {
        actorId: testIdentity(PERSONAS.root.id),
        action: 'ticket.accept',
        target: 'ticket-join-1',
        allianceId: e.elm.id,
        details: { member: `<@${ANA}>`, user: `<portal:${p.id}>`, rank: 'R2', present: true },
        at: ago(2 * HOUR),
      },
    ]);
    const res = await e.get('/api/admin/activity', await e.signIn('root'));
    const page = (await res.json()) as ActivityPage;
    expect(page.entries.map((x) => x.details)).toEqual([
      { reason: 'paused by @Root: Manual check' },
      { member: '@Ana', user: '@Portal member (portal)', rank: 'R2', present: true },
    ]);
  });
});
