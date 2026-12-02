import { desc, like } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type { DiplomatsPage } from '../../../src/modules/admin/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, ORIGIN, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ID = {
  vik: PERSONAS.vik.id,
  dax: PERSONAS.dax.id,
  ana: '300000000000000001',
  cy: '300000000000000003',
  nia: '300000000000000006',
  zed: '300000000000000020',
  bot: '300000000000000030',
  gone: '300000000000000099',
};

/**
 * ELM: Vik R5, Dax R4, Ana R3, Cy waiting; OAK: Nia R2; Zed in the server without a registration; a bot. Nia, Cy, Zed
 * and the bot hold the Diplomat role.
 */
async function seeded() {
  const e = await adminEnv(db);
  await e.approved(ID.vik, e.elm.id, 'R5', '411111100', { nickname: 'VikMain' });
  await e.approved(ID.dax, e.elm.id, 'R4', '411111110', { nickname: 'DaxMain' });
  await e.approved(ID.ana, e.elm.id, 'R3', '411111111', { nickname: 'Ana' });
  await e.request(ID.cy, e.elm.id, '411111113', { nickname: 'Cy' });
  await e.approved(ID.nia, e.oak.id, 'R2', '411111116', { nickname: 'Nia' });
  e.gw.addMember(ID.zed, { displayName: 'Zed', username: 'zed_of_frost' });
  e.gw.addMember(ID.bot, { displayName: 'Atlas', username: 'atlas_bot', bot: true });
  const diplomat = await e.role('diplomat', null);
  for (const id of [ID.nia, ID.cy, ID.zed, ID.bot]) await e.gw.addRoles(id, [diplomat]);
  const hasRole = (id: string) => e.gw.members.get(id)?.roleIds.has(diplomat) ?? false;
  const diplomatAudit = () =>
    db.select().from(auditLog).where(like(auditLog.action, 'member.diplomat_%')).orderBy(desc(auditLog.id));
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string; fields?: Record<string, string> } })
      .error;
  const page = async (cookie: string) => {
    const res = await e.get('/api/admin/diplomats', cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as DiplomatsPage;
  };
  return { ...e, diplomat, hasRole, diplomatAudit, error, page };
}
const result = async (res: Response) => (await res.json()) as ActionResult;

describe('GET /api/admin/diplomats', () => {
  it('lists every Diplomat of the server by name for an R4, members or not, without bots, read-only', async () => {
    const e = await seeded();
    const body = await e.page(await e.signIn('dax'));
    expect(body).toEqual({
      diplomats: [
        { id: ID.cy, discordName: 'Cy', username: ID.cy, memberStatus: 'pending', alliance: null },
        {
          id: ID.nia,
          discordName: 'Nia',
          username: ID.nia,
          memberStatus: 'approved',
          alliance: { id: String(e.oak.id), tag: 'OAK' },
        },
        { id: ID.zed, discordName: 'Zed', username: 'zed_of_frost', memberStatus: null, alliance: null },
      ],
      assign: { ok: false, reason: 'Only R5 and Admins can give the Diplomat role.' },
    });
  });

  it('lets R5 of any alliance and Admins give the role', async () => {
    const e = await seeded();
    expect((await e.page(await e.signIn('vik'))).assign).toEqual({ ok: true });
    expect((await e.page(await e.signIn('root'))).assign).toEqual({ ok: true });
    const mira = await e.page(await e.signIn('mira'));
    expect(mira.diplomats.map((d) => d.id)).toEqual([ID.cy, ID.nia, ID.zed]);
    expect(mira.assign.ok).toBe(false);
  });

  it('needs a staff session', async () => {
    const e = await seeded();
    expect((await e.get('/api/admin/diplomats', null)).status).toBe(401);
  });
});

describe('PUT /api/admin/diplomats/:userId', () => {
  it('lets an R5 of ELM give and take the role of a user who is not a member, with via panel in the log', async () => {
    const e = await seeded();
    await e.gw.removeRoles(ID.zed, [e.diplomat]);
    const vik = await e.signIn('vik');
    expect((await e.page(vik)).diplomats.map((d) => d.id)).toEqual([ID.cy, ID.nia]);
    const on = await e.send('PUT', `/api/admin/diplomats/${ID.zed}`, vik, { on: true });
    expect(on.status).toBe(200);
    expect(await result(on)).toEqual({ message: '✅ @Zed is now a Diplomat.', notes: [] });
    expect(e.hasRole(ID.zed)).toBe(true);
    expect((await e.diplomatAudit())[0]).toMatchObject({
      actorId: testIdentity(ID.vik),
      action: 'member.diplomat_added',
      target: `<@${ID.zed}>`,
      details: { via: 'panel' },
    });
    expect(e.posted.at(-1)).toContain('via: panel');
    expect((await e.page(vik)).diplomats.find((d) => d.id === ID.zed)).toEqual({
      id: ID.zed,
      discordName: 'Zed',
      username: 'zed_of_frost',
      memberStatus: null,
      alliance: null,
    });
    const off = await e.send('PUT', `/api/admin/diplomats/${ID.zed}`, vik, { on: false });
    expect(off.status).toBe(200);
    expect(await result(off)).toEqual({ message: '✅ @Zed is no longer a Diplomat.', notes: [] });
    expect(e.hasRole(ID.zed)).toBe(false);
    expect((await e.diplomatAudit())[0]).toMatchObject({
      action: 'member.diplomat_removed',
      details: { via: 'panel' },
    });
    expect((await e.page(vik)).diplomats.map((d) => d.id)).toEqual([ID.cy, ID.nia]);
  });

  it('has no alliance scope: an R5 of ELM takes and gives the role of a member of OAK', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const off = await e.send('PUT', `/api/admin/diplomats/${ID.nia}`, vik, { on: false });
    expect(off.status).toBe(200);
    expect(e.hasRole(ID.nia)).toBe(false);
    const on = await e.send('PUT', `/api/admin/diplomats/${ID.nia}`, vik, { on: true });
    expect(on.status).toBe(200);
    expect(await result(on)).toEqual({ message: '✅ @Nia is now a Diplomat.', notes: [] });
    expect(e.hasRole(ID.nia)).toBe(true);
    expect((await e.diplomatAudit()).map((r) => [r.action, r.details])).toEqual([
      ['member.diplomat_added', { via: 'panel' }],
      ['member.diplomat_removed', { via: 'panel' }],
    ]);
  });

  it('shows the change at once reading only that user again, even when the server cannot be read', async () => {
    const e = await seeded();
    await e.gw.removeRoles(ID.zed, [e.diplomat]);
    const vik = await e.signIn('vik');
    await e.page(vik);
    const listMembers = e.gw.listMembers.bind(e.gw);
    const reads = { count: 0 };
    e.gw.listMembers = async () => {
      reads.count++;
      throw new Error('Members did not arrive in time.');
    };
    e.clock.now = new Date(e.clock.now.getTime() + 61_000);
    const on = await e.send('PUT', `/api/admin/diplomats/${ID.zed}`, vik, { on: true });
    expect(on.status).toBe(200);
    expect(reads.count).toBe(0);
    expect((await e.page(vik)).diplomats.map((d) => d.id)).toEqual([ID.cy, ID.nia, ID.zed]);
    expect(reads.count).toBe(1);
    e.gw.listMembers = listMembers;
  });

  it('refuses an R4: the role and the log do not change', async () => {
    const e = await seeded();
    const res = await e.send('PUT', `/api/admin/diplomats/${ID.zed}`, await e.signIn('dax'), { on: false });
    expect(res.status).toBe(403);
    expect(await e.error(res)).toEqual({
      code: 'forbidden',
      message: "You don't have permission to do this.",
    });
    expect(e.hasRole(ID.zed)).toBe(true);
    expect(await e.diplomatAudit()).toEqual([]);
  });

  it("refuses a bot, with the text of /member diplomat: Bots can't be Diplomats.", async () => {
    const e = await seeded();
    await e.gw.removeRoles(ID.bot, [e.diplomat]);
    const res = await e.send('PUT', `/api/admin/diplomats/${ID.bot}`, await e.signIn('root'), { on: true });
    expect(res.status).toBe(422);
    expect(await e.error(res)).toEqual({ code: 'rejected', message: "Bots can't be Diplomats." });
    expect(e.hasRole(ID.bot)).toBe(false);
    expect(await e.diplomatAudit()).toEqual([]);
  });

  it('refuses a user who is not in the server, an id that is not a Discord user and a body out of the schema', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const gone = await e.send('PUT', `/api/admin/diplomats/${ID.gone}`, root, { on: true });
    expect(gone.status).toBe(422);
    expect(await e.error(gone)).toEqual({ code: 'rejected', message: 'This user is not in the server.' });
    const bad = await e.send('PUT', '/api/admin/diplomats/zed_of_frost', root, { on: true });
    expect(bad.status).toBe(400);
    expect((await e.error(bad)).fields).toEqual({ userId: 'Not a Discord user.' });
    expect((await e.send('PUT', `/api/admin/diplomats/${ID.zed}`, root, { on: 'yes' })).status).toBe(400);
    expect((await e.send('PUT', `/api/admin/diplomats/${ID.zed}`, root, { on: false, x: 1 })).status).toBe(
      400,
    );
    expect(e.hasRole(ID.zed)).toBe(true);
    expect(await e.diplomatAudit()).toEqual([]);
  });

  it('needs the CSRF header of the panel like every change', async () => {
    const e = await seeded();
    const res = await e.app.request(`/api/admin/diplomats/${ID.zed}`, {
      method: 'PUT',
      body: JSON.stringify({ on: false }),
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, cookie: await e.signIn('root') },
    });
    expect(res.status).toBe(403);
    expect((await e.error(res)).code).toBe('csrf');
    expect(e.hasRole(ID.zed)).toBe(true);
  });
});
