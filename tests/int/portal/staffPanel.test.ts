import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { PortalMe, StaffHandoff } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { NOW, ORIGIN, PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
let fidSeq = 0;
beforeEach(async () => {
  fidSeq = 0;
  await truncateAll(db);
});

type Env = Awaited<ReturnType<typeof portalEnv>>;

/** A member of ELM without Discord with the given rank, approved by Vik. */
async function approvedPortalMember(e: Env, nickname: string, rank: 'R2' | 'R4' | 'R5'): Promise<IdentityId> {
  const id = (await portalPerson(db, nickname.toLowerCase())).id;
  await e.members.submitRequest(id, e.elm.id, lookedUp(String(411111160 + fidSeq++), { nickname }), NOW);
  const row = await e.members.approve(id, rank, testIdentity(PERSONAS.vik.id), NOW);
  if (!row) throw new Error('could not approve');
  return id;
}

describe('POST /api/portal/staff/handoff', () => {
  it('gives an R4 without Discord a link that opens the panel on the requests', async () => {
    const e = await portalEnv(db);
    const irina = await approvedPortalMember(e, 'Irina', 'R4');
    const cookie = await e.portalCookie(irina);
    const res = await e.portalSend('POST', '/api/portal/staff/handoff', { to: 'requests' }, cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as StaffHandoff;
    expect(body.url).toMatch(
      new RegExp(
        `^${ORIGIN.replace(/[.]/g, '\\.')}/auth/portal/[A-Za-z0-9_-]{43}\\?returnTo=%2Fadmin%2Frequests$`,
      ),
    );
    expect(new Date(body.expiresAt).getTime() - e.clock.now.getTime()).toBe(60_000);
    const url = new URL(body.url);
    const panel = await e.app.request(url.pathname + url.search);
    expect(panel.status).toBe(302);
    expect(panel.headers.get('Location')).toBe('/admin/requests');
  });

  it('goes to the overview by default', async () => {
    const e = await portalEnv(db);
    const cookie = await e.portalCookie(await approvedPortalMember(e, 'Irina', 'R5'));
    const body = (await (
      await e.portalSend('POST', '/api/portal/staff/handoff', {}, cookie)
    ).json()) as StaffHandoff;
    expect(body.url).toMatch(/\?returnTo=%2Fadmin%2Foverview$/);
  });

  it('refuses who is not staff with 403 forbidden, and a body with other fields with 400', async () => {
    const e = await portalEnv(db);
    const cookie = await e.portalCookie(await approvedPortalMember(e, 'Sasha', 'R2'));
    const res = await e.portalSend('POST', '/api/portal/staff/handoff', {}, cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: 'forbidden', message: "You can't do this here." } });
    const irina = await e.portalCookie(await approvedPortalMember(e, 'Irina', 'R4'));
    expect((await e.portalSend('POST', '/api/portal/staff/handoff', { to: 'members' }, irina)).status).toBe(
      400,
    );
    expect(
      (await e.portalSend('POST', '/api/portal/staff/handoff', { returnTo: '/admin' }, irina)).status,
    ).toBe(400);
  });

  it('answers 401 without a session and portal_closed to an R4 with the portal closed', async () => {
    const e = await portalEnv(db, { open: false }, { portal: { open: false } });
    expect((await e.portalSend('POST', '/api/portal/staff/handoff', {})).status).toBe(401);
    const cookie = await e.portalCookie(await approvedPortalMember(e, 'Irina', 'R4'));
    const closed = await e.portalSend('POST', '/api/portal/staff/handoff', {}, cookie);
    expect(closed.status).toBe(403);
    expect(await closed.json()).toMatchObject({ error: { code: 'portal_closed' } });
  });

  it('gives an Admin the hand-off even with the portal closed (the only path active in production)', async () => {
    const e = await portalEnv(db, { open: false }, { portal: { open: false } });
    const root = await e.identities.forDiscord(PERSONAS.root.id);
    const res = await e.portalSend('POST', '/api/portal/staff/handoff', {}, await e.portalCookie(root));
    expect(res.status).toBe(200);
  });

  it('gives the `me` route panelUrl to an R4 and an R5 without Discord, not to an R2 (Admins and Discord in alerts.test.ts)', async () => {
    const e = await portalEnv(db);
    const me = async (id: IdentityId) =>
      (await (await e.portalGet('/api/portal/me', await e.portalCookie(id))).json()) as PortalMe;
    expect((await me(await approvedPortalMember(e, 'Irina', 'R4'))).panelUrl).toBe(ORIGIN);
    expect((await me(await approvedPortalMember(e, 'Ugo', 'R5'))).panelUrl).toBe(ORIGIN);
    expect((await me(await approvedPortalMember(e, 'Sasha', 'R2'))).panelUrl).toBeNull();
  });
});
