import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, loginLinks as linksTable } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { auditOrigin } from '../../../src/core/audit.ts';
import { LoginLinks } from '../../../src/core/web/loginLinks.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type { ActivityPage, MemberPortal, PortalLinkResult } from '../../../src/modules/admin/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, NOW, PERSONAS, PORTAL_URL } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ANA = '300000000000000001';
const NIA = '300000000000000006';
const NEWDISCORD = '300000000000000009';
const OFF = 'This part of the bot is turned off.';

type Opts = { portal?: { open: boolean } | null };

/** ELM has the portal member Sasha (R2) and the Discord member Ana (R2); OAK has Nia. */
async function seeded(opts: Opts = {}) {
  const e = await adminEnv(db, {}, opts);
  const sasha = await portalPerson(db, 'sasha');
  await e.members.addApproved(
    sasha.id,
    e.elm.id,
    lookedUp('411111100', { nickname: 'Sasha' }),
    'R2',
    testIdentity(PERSONAS.vik.id),
    NOW,
  );
  await e.approved(ANA, e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
  await e.approved(NIA, e.oak.id, 'R2', '411111116', { nickname: 'Nia' });
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string } }).error;
  const path = (id: IdentityId, tail: string) => `/api/admin/members/${id}/${tail}`;
  return { ...e, sasha, error, path };
}

describe('Portal actions of a member', () => {
  it('the Discord link route refuses an R4 on an R5 (403) and a request still waiting (422)', async () => {
    const e = await seeded();
    e.gw.addMember(NEWDISCORD, { displayName: 'BossD', username: 'bossd' });
    const boss = await portalPerson(db, 'boss');
    await e.members.addApproved(
      boss.id,
      e.elm.id,
      lookedUp('411111130', { nickname: 'Boss' }),
      'R5',
      testIdentity('seed'),
      NOW,
    );
    const dax = await e.signIn('dax');
    expect((await e.send('PUT', e.path(boss.id, 'discord'), dax, { userId: NEWDISCORD })).status).toBe(403);
    const waiting = await portalPerson(db, 'wait');
    await e.members.submitRequest(waiting.id, e.elm.id, lookedUp('411111131', { nickname: 'Wait' }), NOW);
    const res = await e.send('PUT', e.path(waiting.id, 'discord'), dax, { userId: NEWDISCORD });
    expect(res.status).toBe(422);
    expect((await e.error(res)).message).toBe('Only approved members can do this.');
    expect((await e.members.get(boss.id))?.discordUserId).toBeNull();
  });

  it('the personal link route refuses a staff member on their own row even when Discord gives a higher rank', async () => {
    const e = await seeded();
    await e.approved(PERSONAS.dax.id, e.elm.id, 'R4', '411111132', { nickname: 'Dax' });
    // Discord says R5, the row says R4: only the rule "not on yourself" refuses.
    e.gw.members.get(PERSONAS.dax.id)?.roleIds.add(await e.role('r5', e.elm.id));
    const dax = await e.signIn('dax');
    expect((await e.send('POST', e.path(testIdentity(PERSONAS.dax.id), 'portal-link'), dax)).status).toBe(
      403,
    );
  });

  it('the personal link route gives a link to a request still waiting', async () => {
    const e = await seeded();
    const waiting = await portalPerson(db, 'wait');
    await e.members.submitRequest(waiting.id, e.elm.id, lookedUp('411111133', { nickname: 'Wait' }), NOW);
    expect((await e.send('POST', e.path(waiting.id, 'portal-link'), await e.signIn('dax'))).status).toBe(200);
  });

  it('the personal link route gives a personal link to a member of the scope, audited, and refuses the other alliance', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const res = await e.send('POST', e.path(e.sasha.id, 'portal-link'), dax);
    expect(res.status).toBe(200);
    const link = (await res.json()) as PortalLinkResult;
    expect(link.url.startsWith(`${PORTAL_URL}/auth/link/`)).toBe(true);
    expect(link.expiresAt).toBe(new Date(NOW.getTime() + 7 * 86_400_000).toISOString());
    const code = link.url.slice(`${PORTAL_URL}/auth/link/`.length);
    expect(await new LoginLinks(db).consume(code, NOW)).toBe(e.sasha.id);
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.link.created'));
    expect(row).toMatchObject({
      actorId: testIdentity(PERSONAS.dax.id),
      target: `<portal:${e.sasha.id}>`,
      allianceId: e.elm.id,
      details: { via: 'panel' },
    });
    expect(JSON.stringify(row)).not.toContain(code);
    // An ELM R4 on a member of OAK, and an unknown member.
    const nia = await e.send('POST', e.path(testIdentity(NIA), 'portal-link'), dax);
    expect(nia.status).toBe(403);
    expect((await e.send('POST', e.path(testIdentity('ghost'), 'portal-link'), dax)).status).toBe(404);
  });

  it('the personal link route only for a member the staff can act on: R4 not on an R5 nor on themselves, R5 on an R4, Admin on anyone', async () => {
    const e = await seeded();
    // Boss (R5) and Ben (R4) are portal members of ELM; Dax is an R4 and has a member row of his own.
    const boss = await portalPerson(db, 'boss');
    await e.members.addApproved(
      boss.id,
      e.elm.id,
      lookedUp('411111130', { nickname: 'Boss' }),
      'R5',
      testIdentity('seed'),
      NOW,
    );
    const ben = await portalPerson(db, 'ben');
    await e.members.addApproved(
      ben.id,
      e.elm.id,
      lookedUp('411111131', { nickname: 'Ben' }),
      'R4',
      testIdentity('seed'),
      NOW,
    );
    await e.approved(PERSONAS.dax.id, e.elm.id, 'R4', '411111132', { nickname: 'Dax' });
    const dax = await e.signIn('dax');
    const vik = await e.signIn('vik');
    const root = await e.signIn('root');
    const own = e.path(testIdentity(PERSONAS.dax.id), 'portal-link');
    expect((await e.send('POST', e.path(boss.id, 'portal-link'), dax)).status).toBe(403);
    expect((await e.send('POST', own, dax)).status).toBe(403);
    expect((await e.send('POST', e.path(ben.id, 'portal-link'), vik)).status).toBe(200);
    expect((await e.send('POST', e.path(boss.id, 'portal-link'), root)).status).toBe(200);
    expect((await e.send('POST', e.path(ben.id, 'portal-link'), root)).status).toBe(200);
    // the member portal route tells the panel whether the button is for the viewer.
    const seen = async (id: IdentityId, who: typeof dax) =>
      ((await (await e.get(e.path(id, 'portal'), who)).json()) as MemberPortal).canLink;
    expect(await seen(boss.id, dax)).toBe(false);
    expect(await seen(e.sasha.id, dax)).toBe(true);
    expect(await seen(boss.id, root)).toBe(true);
  });

  it('the personal link route answers 422 with the portal closed and 404 with the module off', async () => {
    const closed = await seeded({ portal: { open: false } });
    const res = await closed.send(
      'POST',
      closed.path(closed.sasha.id, 'portal-link'),
      await closed.signIn('dax'),
    );
    expect(res.status).toBe(422);
    expect((await closed.error(res)).message).toBe("The portal isn't open yet.");
    await truncateAll(db);
    const off = await seeded({ portal: null });
    const dax = await off.signIn('dax');
    for (const [method, tail] of [
      ['POST', 'portal-link'],
      ['GET', 'portal'],
      ['PUT', 'discord'],
      ['DELETE', 'portal-sessions'],
    ] as const) {
      const r =
        method === 'GET'
          ? await off.get(off.path(off.sasha.id, tail), dax)
          : await off.send(
              method,
              off.path(off.sasha.id, tail),
              dax,
              tail === 'discord' ? { userId: NEWDISCORD } : {},
            );
      expect(r.status, tail).toBe(404);
      expect((await off.error(r)).message).toBe(OFF);
    }
  });

  it('the member portal route shows the devices, the last use, the live link and whether the member has Discord', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const subject = { kind: 'portal_member', id: e.sasha.id } as const;
    const early = new Date(NOW.getTime() - 3_600_000);
    await e.sessions.create('portal', subject, early, 'Chrome on Android');
    await e.sessions.create('portal', subject, NOW);
    const none = (await (await e.get(e.path(e.sasha.id, 'portal'), dax)).json()) as MemberPortal;
    expect(none.hasDiscord).toBe(false);
    expect(none.link).toBeNull();
    expect(none.devices.map((d) => d.device)).toEqual(['Unknown device', 'Chrome on Android']);
    expect(none.lastSeenAt).toBe(NOW.toISOString());
    const made = (await (
      await e.send('POST', e.path(e.sasha.id, 'portal-link'), dax)
    ).json()) as PortalLinkResult;
    const shown = (await (await e.get(e.path(e.sasha.id, 'portal'), dax)).json()) as MemberPortal;
    expect(shown.link).toEqual({ expiresAt: made.expiresAt });
    const ana = (await (await e.get(e.path(testIdentity(ANA), 'portal'), dax)).json()) as MemberPortal;
    expect(ana).toEqual({
      hasDiscord: true,
      devices: [],
      lastSeenAt: null,
      link: null,
      canLink: true,
      silence: null,
      canSilence: false,
    });
    expect((await e.get(e.path(testIdentity(NIA), 'portal'), dax)).status).toBe(403);
  });

  it('the sign-out route signs the member out everywhere, drops the links and audits it; an R4 cannot on an R5', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const subject = { kind: 'portal_member', id: e.sasha.id } as const;
    await e.sessions.create('portal', subject, NOW);
    await e.sessions.create('portal', subject, NOW);
    const panel = await e.sessions.create('admin', subject, NOW);
    await e.send('POST', e.path(e.sasha.id, 'portal-link'), dax);
    const res = await e.send('DELETE', e.path(e.sasha.id, 'portal-sessions'), dax);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Signed out of the portal on 2 devices.', notes: [] });
    expect(await e.sessions.listSubject('portal', 'portal_member', e.sasha.id)).toEqual([]);
    expect(await e.sessions.resolve('admin', panel, NOW)).toBeNull();
    expect(await db.select().from(linksTable)).toEqual([]);
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.sessions.revoked'));
    expect(row).toMatchObject({
      actorId: testIdentity(PERSONAS.dax.id),
      target: `<portal:${e.sasha.id}>`,
      allianceId: e.elm.id,
    });
    // An R5 member of ELM: Dax (R4) cannot act on them.
    await e.approved('300000000000000020', e.elm.id, 'R5', '411111120', { nickname: 'Boss' });
    const boss = await e.send('DELETE', e.path(testIdentity('300000000000000020'), 'portal-sessions'), dax);
    expect(boss.status).toBe(403);
  });

  it('the Discord link route links a Discord account and answers with the notes; a taken account is a 422', async () => {
    const e = await seeded();
    e.gw.addMember(NEWDISCORD, { displayName: 'SashaD', username: 'sashad' });
    const dax = await e.signIn('dax');
    const res = await e.send('PUT', e.path(e.sasha.id, 'discord'), dax, { userId: NEWDISCORD });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: 'Discord account linked.', notes: [] });
    expect((await e.members.get(e.sasha.id))?.discordUserId).toBe(NEWDISCORD);
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.discord.linked'));
    expect(row).toMatchObject({ details: { via: 'panel' }, allianceId: e.elm.id });
    // Another portal member cannot take the same account.
    const lia = await portalPerson(db, 'lia');
    await e.members.addApproved(lia.id, e.elm.id, lookedUp('411111101'), 'R1', testIdentity('seed'), NOW);
    const taken = await e.send('PUT', e.path(lia.id, 'discord'), dax, { userId: NEWDISCORD });
    expect(taken.status).toBe(422);
    expect((await e.error(taken)).message).toBe('This Discord account already belongs to another member.');
    expect((await e.send('PUT', e.path(lia.id, 'discord'), dax, { userId: 'nope' })).status).toBe(400);
    // Another alliance, and a user who is not in the server.
    expect(
      (await e.send('PUT', e.path(testIdentity(NIA), 'discord'), dax, { userId: NEWDISCORD })).status,
    ).toBe(403);
    expect(
      (await e.send('PUT', e.path(lia.id, 'discord'), dax, { userId: '300000000000000099' })).status,
    ).toBe(422);
  });

  it('shows a row written by the portal as via portal, in the members group', async () => {
    const e = await seeded();
    await auditOrigin.run('portal', () =>
      e.audit.record({
        actorId: e.sasha.id,
        action: 'portal.link.created',
        target: `<portal:${e.sasha.id}>`,
        allianceId: e.elm.id,
      }),
    );
    const page = (await (
      await e.get('/api/admin/activity?group=members', await e.signIn('dax'))
    ).json()) as ActivityPage;
    expect(page.entries.map((x) => [x.action, x.via])).toEqual([['portal.link.created', 'portal']]);
    expect(page.counts.members).toBe(1);
    expect(page.counts.system).toBe(0);
    const system = (await (
      await e.get('/api/admin/activity?group=system', await e.signIn('root'))
    ).json()) as ActivityPage;
    expect(system.entries.map((x) => x.action)).not.toContain('portal.link.created');
  });

  it('GET /me reports the portal module', async () => {
    const e = await seeded();
    const me = (await (await e.get('/api/admin/me', await e.signIn('dax'))).json()) as {
      modules: { portal: boolean };
    };
    expect(me.modules.portal).toBe(true);
    await truncateAll(db);
    const off = await seeded({ portal: null });
    const me2 = (await (await off.get('/api/admin/me', await off.signIn('dax'))).json()) as {
      modules: { portal: boolean };
    };
    expect(me2.modules.portal).toBe(false);
  });

  it('names a person without Discord by the nickname of the main account, in results and in Activity', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    e.provider.add({ fid: '460987654', nickname: 'Sasha2', furnaceLevel: 42, allianceTag: 'ELM' });
    const p = (await (
      await e.send('POST', '/api/admin/members/add', dax, {
        userId: null,
        fid: '460987654',
        rank: 'R1',
        allianceId: null,
      })
    ).json()) as { sessionId: string };
    const done = (await (
      await e.send('POST', `/api/admin/members/add/${p.sessionId}/confirm`, dax)
    ).json()) as {
      message: string;
    };
    expect(done.message).toBe('✅ @Sasha2 (portal) registered in ELM as R1.');
    // Activity: a row about Sasha (with a main account) and one about a person with none.
    const bare = await portalPerson(db, 'bare');
    await db.insert(auditLog).values([
      {
        actorId: null,
        action: 'portal.link.created',
        target: `<portal:${e.sasha.id}>`,
        allianceId: e.elm.id,
        details: { note: `see <portal:${e.sasha.id}>` },
        at: new Date(NOW.getTime() - 1000),
      },
      {
        actorId: null,
        action: 'portal.link.created',
        target: `<portal:${bare.id}>`,
        allianceId: e.elm.id,
        at: new Date(NOW.getTime() - 2000),
      },
    ]);
    const page = (await (await e.get('/api/admin/activity', await e.signIn('root'))).json()) as ActivityPage;
    const rows = page.entries.filter((x) => x.action === 'portal.link.created');
    expect(rows.map((x) => x.targetText)).toContain('@Sasha (portal)');
    expect(rows.map((x) => x.targetText)).toContain('@Portal member (portal)');
    expect(rows.find((x) => x.targetText === '@Sasha (portal)')?.details).toEqual({
      note: 'see @Sasha (portal)',
    });
  });
});

describe('Silence of a member without Discord', () => {
  const body = (minutes: number | null, reason = 'Spam') => ({ minutes, reason });

  it('the silence route silences, replaces and lifts the silence, audited, and the member portal route shows it', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const res = await e.send('PUT', e.path(e.sasha.id, 'silence'), vik, body(60));
    expect(res.status).toBe(200);
    const until = new Date(NOW.getTime() + 3_600_000);
    expect(((await res.json()) as ActionResult).message).toBe(
      'Silenced in the portal until 2026-11-24 16:00 UTC.',
    );
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.silence'));
    expect(row).toMatchObject({ target: `<portal:${e.sasha.id}>` });
    const shown = (await (await e.get(e.path(e.sasha.id, 'portal'), vik)).json()) as MemberPortal;
    expect(shown.silence).toEqual({ until: until.toISOString(), reason: 'Spam' });
    expect(shown.canSilence).toBe(true);
    const lifted = await e.send('PUT', e.path(e.sasha.id, 'silence'), vik, body(null, ''));
    expect(((await lifted.json()) as ActionResult).message).toBe('The silence is lifted.');
    const after = (await (await e.get(e.path(e.sasha.id, 'portal'), vik)).json()) as MemberPortal;
    expect(after.silence).toBeNull();
  });

  it('the member portal route shows no silence once it is over', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    await e.send('PUT', e.path(e.sasha.id, 'silence'), vik, body(10));
    e.clock.now = new Date(NOW.getTime() + 11 * 60_000);
    const view = (await (await e.get(e.path(e.sasha.id, 'portal'), vik)).json()) as MemberPortal;
    expect(view.silence).toBeNull();
    expect(view.canSilence).toBe(true);
  });

  it('the silence route refuses another alliance, a member with Discord, a bad body and the module off', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const mira = await e.signIn('mira');
    expect((await e.send('PUT', e.path(e.sasha.id, 'silence'), mira, body(60))).status).toBe(403);
    const ana = await e.send('PUT', e.path(testIdentity(ANA), 'silence'), vik, body(60));
    expect(ana.status).toBe(422);
    expect((await e.send('PUT', e.path(e.sasha.id, 'silence'), vik, body(5))).status).toBe(400);
    expect((await e.send('PUT', e.path(e.sasha.id, 'silence'), vik, body(60, 'x'.repeat(201)))).status).toBe(
      400,
    );
    expect((await e.send('PUT', e.path(e.sasha.id, 'silence'), vik, body(60, ''))).status).toBe(400);
  });

  it('the silence route answers 404 with the portal module off', async () => {
    const e = await seeded({ portal: null });
    const res = await e.send('PUT', e.path(e.sasha.id, 'silence'), await e.signIn('vik'), body(60));
    expect(res.status).toBe(404);
  });

  it('the member portal route gives canSilence false to an R4 looking at an R4, and never for a member with Discord', async () => {
    const e = await seeded();
    const ben = await portalPerson(db, 'ben');
    await e.members.addApproved(
      ben.id,
      e.elm.id,
      lookedUp('411111122', { nickname: 'Ben' }),
      'R4',
      testIdentity(PERSONAS.vik.id),
      NOW,
    );
    const dax = await e.signIn('dax');
    const view = (await (await e.get(e.path(ben.id, 'portal'), dax)).json()) as MemberPortal;
    expect(view.canSilence).toBe(false);
    const ana = (await (
      await e.get(e.path(testIdentity(ANA), 'portal'), await e.signIn('vik'))
    ).json()) as MemberPortal;
    expect(ana.canSilence).toBe(false);
  });
});
