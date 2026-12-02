import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lookedUp } from '../../fakes/accountData.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import type { PortalPeople } from '../../../src/modules/portal/api/types.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, over);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  await e.approved('olga', 'R2', '411111121');
  const mirek = await portalPerson(db, 'mirek');
  await e.members.submitRequest(
    mirek.id,
    e.elm.id,
    lookedUp('411111130', { nickname: 'Mirek' }),
    e.clock.now,
  );
  const dax = await e.approvedPersona('dax', 'R4', '411111122');
  await e.approvedPersona('vik', 'R4', '411111123');
  e.gw.addMember('bot2', { displayName: 'Sabot', bot: true });
  const find = async (cookie: string, q: string) => {
    const res = await e.portalGet(`/api/portal/people?q=${encodeURIComponent(q)}`, cookie);
    const text = await res.text();
    return { res, text, body: res.ok ? (JSON.parse(text) as PortalPeople) : null };
  };
  return { ...e, sasha, mirek, dax, cookie: await e.portalCookie(sasha.id), find };
}

describe('GET /api/portal/people', () => {
  it('refuses a text that is too short or too long', async () => {
    const e = await setup();
    expect((await e.find(e.cookie, 's')).res.status).toBe(400);
    expect((await e.find(e.cookie, 'a'.repeat(33))).res.status).toBe(400);
  });

  it('gives name, alliance and an opaque token, nothing more', async () => {
    const e = await setup();
    const { body } = await e.find(e.cookie, 'da');
    expect(body?.people).toEqual([{ name: 'Dax', alliance: 'ELM', token: expect.any(String) }]);
    expect(Object.keys(body?.people[0] ?? {}).sort()).toEqual(['alliance', 'name', 'token']);
  });

  it('leaves out the bots, people who are pending, and the person who searches', async () => {
    const e = await setup();
    const { body, text } = await e.find(await e.portalCookie(e.dax), 'sa');
    expect(body?.people.map((p) => p.name)).toEqual(['Sasha']);
    expect(body?.people[0]?.alliance).toBe('ELM');
    expect(text).not.toContain('Sabot');
    expect((await e.find(e.cookie, 'sasha')).body?.people).toEqual([]);
    expect((await e.find(e.cookie, 'mirek')).body?.people).toEqual([]);
  });

  it('has no uuid and no snowflake in the answer', async () => {
    const e = await setup();
    for (const q of ['da', 'ol', 'vi']) {
      const { text } = await e.find(e.cookie, q);
      expect(text).not.toMatch(/\d{17,20}/);
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    }
  });

  it('gives 10 of 12, the names that start with the text first', async () => {
    const e = await setup();
    for (let i = 0; i < 6; i++) await e.approved(`zed${String(i).padStart(2, '0')}`, 'R2', `4111113${i}0`);
    for (let i = 0; i < 6; i++) await e.approved(`azed${String(i).padStart(2, '0')}`, 'R2', `4111114${i}0`);
    const { body } = await e.find(e.cookie, 'zed');
    expect(body?.people).toHaveLength(10);
    const names = body?.people.map((p) => p.name) ?? [];
    expect(names.slice(0, 6).every((n) => n.startsWith('Zed'))).toBe(true);
    expect(names.slice(6).every((n) => n.startsWith('Azed'))).toBe(true);
  });

  it('answers 429 with Retry-After on the 31st search of a minute', async () => {
    const e = await setup();
    for (let i = 0; i < 30; i++) expect((await e.find(e.cookie, 'da')).res.status).toBe(200);
    const last = await e.find(e.cookie, 'da');
    expect(last.res.status).toBe(429);
    expect(last.res.headers.get('Retry-After')).not.toBeNull();
    expect(last.text).toContain('rate_limited');
  });

  it('refuses a member who is pending', async () => {
    const e = await setup();
    expect((await e.find(await e.portalCookie(e.mirek.id), 'da')).res.status).toBe(403);
  });

  it('answers 404 without the chat', async () => {
    const e = await setup({ chat: null });
    const { res, text } = await e.find(e.cookie, 'da');
    expect(res.status).toBe(404);
    expect(text).toContain('not_found');
  });

  it('keeps the names that start with the text beyond 200 matches', async () => {
    const e = await setup();
    for (let i = 0; i < 205; i++) {
      const name = `Xda${String(i).padStart(3, '0')}`;
      e.gw.addMember(`3000000000000${String(i).padStart(5, '0')}`, { displayName: name, username: name });
    }
    e.gw.addMember('300000000000099999', { displayName: 'Daz', username: 'daz' });
    const names = (await e.find(e.cookie, 'da')).body?.people.map((p) => p.name);
    expect(names?.slice(0, 2)).toEqual(['Dax', 'Daz']);
    expect(names).toHaveLength(10);
  });

  it('refuses two combining accents, which fold to nothing', async () => {
    const e = await setup();
    expect((await e.find(e.cookie, '\u0301\u0301')).res.status).toBe(400);
  });

  it('gives no tag for an archived alliance, with Discord or without', async () => {
    const e = await setup();
    await e.members.addApproved(
      testIdentity(PERSONAS.mira.id),
      e.oak.id,
      lookedUp('411111140', { nickname: 'Mira' }),
      'R4',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    await e.approved('nina', 'R2', '411111141', e.oak);
    const before = (await e.find(e.cookie, 'mira')).body?.people;
    expect(before?.[0]?.alliance).toBe('OAK');
    await e.repo.archive(e.oak.id);
    expect((await e.find(e.cookie, 'mira')).body?.people[0]?.alliance).toBeNull();
    expect((await e.find(e.cookie, 'nina')).body?.people[0]?.alliance).toBeNull();
  });

  it('leaves out the person with Discord who searches, tags a server member who is not approved as null, and matches the username', async () => {
    const e = await setup();
    expect((await e.find(await e.portalCookie(e.dax), 'dax')).body?.people).toEqual([]);
    e.gw.addMember('300000000000000001', { displayName: 'Zorro', username: 'quillon' });
    expect((await e.find(e.cookie, 'quill')).body?.people).toEqual([
      { name: 'Zorro', alliance: null, token: expect.any(String) },
    ]);
  });

  it('orders alphabetically inside each group', async () => {
    const e = await setup();
    for (const [n, f] of [
      ['kalb', 0],
      ['kala', 1],
      ['xkal', 2],
      ['akal', 3],
    ] as const) {
      await e.approved(n, 'R2', `41111115${f}0`);
    }
    expect((await e.find(e.cookie, 'kal')).body?.people.map((p) => p.name)).toEqual([
      'Kala',
      'Kalb',
      'Akal',
      'Xkal',
    ]);
  });
});
