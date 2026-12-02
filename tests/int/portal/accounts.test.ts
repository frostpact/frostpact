import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { playerAccounts } from '../../../src/core/db/schema.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';
import { portalStrings } from '../../../src/modules/portal/strings.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup(over: Parameters<typeof portalEnv>[1] = {}) {
  const e = await portalEnv(db, over);
  const sasha = await portalPerson(db, 'sasha');
  await e.members.submitRequest(
    sasha.id,
    e.elm.id,
    lookedUp('411111199', { nickname: 'Sasha' }),
    e.clock.now,
  );
  await e.members.approve(sasha.id, 'R2', testIdentity('seed'), e.clock.now);
  const tim = await portalPerson(db, 'tim');
  await e.members.submitRequest(tim.id, e.elm.id, lookedUp('411111197', { nickname: 'Tim' }), e.clock.now);
  return {
    ...e,
    sasha,
    tim,
    cookie: await e.portalCookie(sasha.id),
    timCookie: await e.portalCookie(tim.id),
  };
}

describe('accounts', () => {
  it('adds a farm found on Whiteout Stats', async () => {
    const e = await setup();
    e.provider.add({ fid: '411111300', nickname: 'Found', kid: 5678 });
    const res = await e.portalSend('POST', '/api/portal/accounts', { fid: '411111300' }, e.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: 'added', nickname: 'Found', state: 5678 });
    expect((await e.members.accounts(e.sasha.id)).map((a) => a.fid)).toEqual(['411111199', '411111300']);
  });

  it('gives a null state to a farm found without one', async () => {
    const e = await setup();
    e.provider.add({ fid: '411111302', nickname: 'NoState', kid: null });
    const res = await e.portalSend('POST', '/api/portal/accounts', { fid: '411111302' }, e.cookie);
    expect(await res.json()).toEqual({ kind: 'added', nickname: 'NoState', state: null });
  });

  it('asks for the data of a farm that is not found, then adds it', async () => {
    const e = await setup();
    const res = await e.portalSend('POST', '/api/portal/accounts', { fid: '411111301' }, e.cookie);
    expect(await res.json()).toEqual({ kind: 'manual', fid: '411111301', reason: 'not_found' });
    const manual = await e.portalSend(
      'POST',
      '/api/portal/accounts/manual',
      { fid: '411111301', nickname: 'Typed', state: '1234' },
      e.cookie,
    );
    expect(manual.status).toBe(200);
    expect(await manual.json()).toEqual({ kind: 'added', nickname: 'Typed', state: 1234 });
    expect((await e.members.accounts(e.sasha.id)).map((a) => a.nickname)).toEqual(['Sasha', 'Typed']);
  });

  it('refuses a farm over the limit with the key and the maximum', async () => {
    const e = await setup();
    for (let i = 0; i < e.portalDeps.maxFarmAccounts; i++)
      await e.members.addFarm(
        e.sasha.id,
        lookedUp(`41111140${i}`),
        e.portalDeps.maxFarmAccounts,
        e.clock.now,
      );
    const res = await e.portalSend(
      'POST',
      '/api/portal/accounts/manual',
      {
        fid: '411111499',
        nickname: 'One more',
        state: '1234',
      },
      e.cookie,
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: 'rejected', key: 'account.tooManyFarms', params: { max: e.portalDeps.maxFarmAccounts } },
    });
  });

  it('removes a farm and refuses to remove the main account', async () => {
    const e = await setup();
    await e.members.addFarm(e.sasha.id, lookedUp('411111198'), 5, e.clock.now);
    expect((await e.portalSend('DELETE', '/api/portal/accounts/411111198', {}, e.cookie)).status).toBe(204);
    const res = await e.portalSend('DELETE', '/api/portal/accounts/411111199', {}, e.cookie);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { key: 'account.cannotRemoveMain' } });
  });

  it('turns the gift codes of a farm off and on', async () => {
    const e = await setup();
    await e.members.addFarm(e.sasha.id, lookedUp('411111198'), 5, e.clock.now);
    const off = await e.portalSend(
      'PUT',
      '/api/portal/accounts/411111198/giftcodes',
      { on: false },
      e.cookie,
    );
    expect(await off.json()).toEqual({ count: 1 });
    const [row] = await db.select().from(playerAccounts).where(eq(playerAccounts.fid, '411111198'));
    expect(row?.giftcodesEnabled).toBe(false);
    const on = await e.portalSend('PUT', '/api/portal/accounts/411111198/giftcodes', { on: true }, e.cookie);
    expect(await on.json()).toEqual({ count: 1 });
  });

  it('refuses the switch of gift codes when nothing redeems them', async () => {
    const e = await setup({ modules: { giftcodes: false } });
    const res = await e.portalSend(
      'PUT',
      '/api/portal/accounts/411111199/giftcodes',
      { on: false },
      e.cookie,
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      error: { code: 'not_found', message: portalStrings.moduleOff },
    });
    const [row] = await db.select().from(playerAccounts).where(eq(playerAccounts.fid, '411111199'));
    expect(row?.giftcodesEnabled).toBe(true);
  });

  it('is for approved members only', async () => {
    const e = await setup();
    const calls: [string, string, unknown][] = [
      ['POST', '/api/portal/accounts', { fid: '411111300' }],
      ['POST', '/api/portal/accounts/manual', { fid: '411111300', nickname: 'X', state: '1' }],
      ['DELETE', '/api/portal/accounts/411111197', {}],
      ['PUT', '/api/portal/accounts/411111197/giftcodes', { on: false }],
    ];
    for (const [m, path, body] of calls) {
      const res = await e.portalSend(m, path, body, e.timCookie);
      expect(res.status, path).toBe(403);
      expect(await res.json()).toMatchObject({
        error: { code: 'forbidden', message: 'Only approved members can do this.' },
      });
    }
  });

  it("never touches another person's farm: removing it or switching its gift codes is account.notFound", async () => {
    const e = await setup();
    await db.insert(playerAccounts).values({
      fid: '411111196',
      identityId: e.tim.id,
      kind: 'farm',
      nickname: 'TimFarm',
      dataSource: 'manual',
      giftcodesEnabled: true,
    });
    const removed = await e.portalSend('DELETE', '/api/portal/accounts/411111196', {}, e.cookie);
    const switched = await e.portalSend(
      'PUT',
      '/api/portal/accounts/411111196/giftcodes',
      { on: false },
      e.cookie,
    );
    for (const res of [removed, switched]) {
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: { key: 'account.notFound' } });
    }
    const [farm] = await db.select().from(playerAccounts).where(eq(playerAccounts.fid, '411111196'));
    expect(farm).toMatchObject({ identityId: e.tim.id, giftcodesEnabled: true });
  });
});
