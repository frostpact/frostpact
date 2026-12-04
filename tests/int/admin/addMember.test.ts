import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import { plainText } from '../../../src/core/web/errors.ts';
import type { AddPreview, AddResult } from '../../../src/modules/admin/api/types.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NEW = '300000000000000009';
const ADD = '/api/admin/members/add';

/** Frostbite is in the server with the Guest role, not registered; Whiteout Stats knows 460987654 (ELM R2). */
async function seeded(over: Parameters<typeof adminEnv>[1] = {}) {
  const e = await adminEnv(db, over);
  e.gw.addMember(NEW, {
    displayName: 'Frostbite',
    username: 'frostbite_new',
    roleIds: [await e.role('guest', null)],
  });
  e.provider.add({
    fid: '460987654',
    nickname: 'FrostWolf',
    furnaceLevel: 42,
    allianceTag: 'ELM',
    allianceRank: 'R2',
  });
  const body = (over: Record<string, unknown> = {}) => ({
    userId: NEW,
    fid: '460987654',
    rank: 'R1',
    allianceId: null,
    ...over,
  });
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string } }).error;
  return { ...e, body, error };
}
const preview = async (res: Response) => (await res.json()) as AddPreview;

describe('Add member', () => {
  it('previews a player found on Whiteout Stats and registers them on Confirm, like /member add', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const res = await e.send('POST', ADD, dax, e.body());
    expect(res.status).toBe(200);
    const p = await preview(res);
    expect(p).toMatchObject({
      kind: 'found',
      userId: NEW,
      allianceTag: 'ELM',
      rank: 'R1',
      flags: [],
      player: { fid: '460987654', nickname: 'FrostWolf', furnaceLevel: 42, state: 1234, allianceTag: 'ELM' },
    });
    if (p.kind !== 'found') throw new Error('not found');
    expect(p.dm?.split('\n')[0]).toBe(
      '✅ The staff of ELM registered you as a member (rank R1) with the player account FrostWolf (460987654). Welcome!',
    );
    const confirm = await e.send('POST', `${ADD}/${p.sessionId}/confirm`, dax);
    expect(confirm.status).toBe(200);
    expect((await confirm.json()) as AddResult).toEqual({
      message: '✅ @[ELM] FrostWolf registered in ELM as R1.',
      notes: [],
      portalLink: null,
      memberId: testIdentity(NEW),
      allianceTag: 'ELM',
      rank: 'R1',
    });
    expect(await e.members.get(testIdentity(NEW))).toMatchObject({
      status: 'approved',
      rank: 'R1',
      allianceId: e.elm.id,
    });
    // The DM the player got is the one of the preview.
    expect(p.dm).toBe(
      plainText(e.gw.dms.at(-1)?.payload.content ?? '', { user: () => null, channel: () => null }),
    );
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'member.added'));
    expect(audit).toMatchObject({
      actorId: testIdentity(PERSONAS.dax.id),
      details: { alliance: 'ELM', rank: 'R1', via: 'panel' },
    });
  });

  it('enters the details by hand when the player is missing, with the warning of the review card', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const missing = await preview(await e.send('POST', ADD, dax, e.body({ fid: '900123456' })));
    expect(missing).toMatchObject({ kind: 'missing', fid: '900123456', reason: 'not_found' });
    const long = { nickname: 'x'.repeat(65), furnace: '' };
    expect((await e.send('POST', `${ADD}/${missing.sessionId}/details`, dax, long)).status).toBe(400);
    const bad = await e.send('POST', `${ADD}/${missing.sessionId}/details`, dax, {
      nickname: ' ',
      furnace: '',
    });
    expect(await e.error(bad)).toEqual({
      code: 'rejected',
      key: 'register.invalidNickname',
      message: 'The nickname must be 1–32 characters.',
    });
    const manual = await preview(
      await e.send('POST', `${ADD}/${missing.sessionId}/details`, dax, { nickname: 'Snowy', furnace: 'FC5' }),
    );
    expect(manual).toMatchObject({
      kind: 'manual',
      nickname: 'Snowy',
      furnaceLevel: 55,
      flags: ['Data entered by hand (not found on Whiteout Stats)'],
    });
    expect((await e.send('POST', `${ADD}/${missing.sessionId}/confirm`, dax)).status).toBe(200);
    expect((await e.members.accounts(testIdentity(NEW)))[0]).toMatchObject({
      fid: '900123456',
      dataSource: 'manual',
    });
  });

  it('follows the rules of /member add: no other alliance for an R4, no rank from the own up', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const other = await e.send('POST', ADD, dax, e.body({ allianceId: String(e.oak.id) }));
    expect(other.status).toBe(403);
    expect(await e.error(other)).toEqual({
      code: 'forbidden',
      message: "You don't have permission to do this.",
    });
    expect((await e.send('POST', ADD, dax, e.body({ rank: 'R4' }))).status).toBe(403);
    expect((await e.send('POST', ADD, await e.signIn('mira'), e.body({ rank: 'R3' }))).status).toBe(200);
    expect((await e.send('POST', ADD, dax, e.body({ allianceId: '999' }))).status).toBe(404);
    const fid = await e.send('POST', ADD, dax, e.body({ fid: '12' }));
    expect(await e.error(fid)).toEqual({
      code: 'rejected',
      key: 'register.invalidFid',
      message: membersStrings.invalidFid,
    });
    expect((await e.send('POST', ADD, dax, e.body({ userId: 'frostbite' }))).status).toBe(400);
  });

  it('flags a former member coming back with the rule of the registration (wasApprovedBefore)', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    await e.members.submitRequest(
      testIdentity(NEW),
      e.elm.id,
      lookedUp('460987654'),
      new Date('2026-10-01T00:00:00Z'),
    );
    await e.members.approve(
      testIdentity(NEW),
      'R2',
      testIdentity(PERSONAS.vik.id),
      new Date('2026-10-02T00:00:00Z'),
    );
    await e.members.markLeft([testIdentity(NEW)]);
    const p = await preview(await e.send('POST', ADD, dax, e.body()));
    expect(p.kind === 'found' && p.flags).toEqual(['Former member coming back']);
  });

  it('writes for the panel the texts that point to Discord', async () => {
    const e = await seeded();
    const pick = await e.send('POST', ADD, await e.signIn('root'), e.body());
    expect(await e.error(pick)).toEqual({
      code: 'rejected',
      message: 'You are not in an alliance: choose one.',
    });
    await e.request('300000000000000003', e.elm.id, '411111113', { nickname: 'Cy' });
    await e.get('/api/admin/members?status=any', await e.signIn('vik'));
    const pending = await e.send(
      'POST',
      ADD,
      await e.signIn('vik'),
      e.body({ userId: '300000000000000003' }),
    );
    expect(await e.error(pending)).toEqual({
      code: 'rejected',
      message: '@Cy already has a pending request: the staff of its alliance can review it in Requests.',
    });
  });

  it('keeps the preview to its author: Confirm and Cancel of another user, or after Cancel, have expired', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const p = await preview(await e.send('POST', ADD, dax, e.body()));
    const expired = { code: 'rejected', message: 'This preview has expired: start again.' };
    const vik = await e.signIn('vik');
    expect(await e.error(await e.send('POST', `${ADD}/${p.sessionId}/confirm`, vik))).toEqual(expired);
    expect(await e.error(await e.send('POST', `${ADD}/${p.sessionId}/cancel`, vik))).toEqual(expired);
    const cancel = await e.send('POST', `${ADD}/${p.sessionId}/cancel`, dax);
    expect(cancel.status).toBe(204);
    expect(await e.error(await e.send('POST', `${ADD}/${p.sessionId}/confirm`, dax))).toEqual(expired);
    expect(await e.members.get(testIdentity(NEW))).toBeNull();
    expect((await e.send('POST', `${ADD}/not-a-uuid/confirm`, dax)).status).toBe(400);
    expect((await e.send('POST', `${ADD}/not-a-uuid/cancel`, dax)).status).toBe(400);
  });

  it('adds a player without Discord: preview without DM, a personal link in the result (the Add member route with userId null)', async () => {
    const e = await seeded();
    const dax = await e.signIn('dax');
    const p = await preview(await e.send('POST', ADD, dax, e.body({ userId: null })));
    expect(p).toMatchObject({ kind: 'found', userId: null, dm: null, allianceTag: 'ELM', rank: 'R1' });
    if (p.kind !== 'found') throw new Error('not found');
    expect(p.flags).toEqual(['📱 Portal member (no Discord)']);
    const dms = e.gw.dms.length;
    const confirm = await e.send('POST', `${ADD}/${p.sessionId}/confirm`, dax);
    expect(confirm.status).toBe(200);
    const done = (await confirm.json()) as AddResult;
    expect(done.portalLink?.url.startsWith('https://portal.test/auth/link/')).toBe(true);
    expect(done.memberId).toMatch(/^[0-9a-f-]{36}$/);
    expect(e.gw.dms).toHaveLength(dms);
    expect(await e.members.get(done.memberId as never)).toMatchObject({
      discordUserId: null,
      status: 'approved',
    });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'portal.link.created'))).toHaveLength(
      1,
    );
  });

  it('refuses an add without Discord with the portal off or closed', async () => {
    const off = await seeded();
    off.membersDeps.portal = null;
    const res = await off.send('POST', ADD, await off.signIn('dax'), off.body({ userId: null }));
    expect(res.status).toBe(422);
    expect((await off.error(res)).message).toBe('The portal is turned off: add a member with Discord.');
  });

  it('refuses an add without Discord while the portal is closed', async () => {
    const closed = await seeded();
    closed.membersDeps.portal = { open: false };
    const res = await closed.send('POST', ADD, await closed.signIn('dax'), closed.body({ userId: null }));
    expect(res.status).toBe(422);
    expect((await closed.error(res)).message).toBe("The portal isn't open yet.");
  });

  it('says in the private message that gift codes are on only when the bot redeems them', async () => {
    for (const giftcodeRedeem of [true, false]) {
      await truncateAll(db);
      const e = await seeded({
        modules: {
          events: true,
          giftcodes: true,
          giftcodeRedeem,
          donations: false,
          portal: true,
          chat: true,
          ai: false,
        },
      });
      const p = await preview(await e.send('POST', ADD, await e.signIn('dax'), e.body()));
      if (p.kind !== 'found') throw new Error('not found');
      expect(
        p.dm?.includes('The bot redeems gift codes for your accounts automatically'),
        String(giftcodeRedeem),
      ).toBe(giftcodeRedeem);
    }
  });
});
