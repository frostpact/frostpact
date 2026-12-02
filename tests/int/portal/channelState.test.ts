import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testIdentity } from '../../helpers/people.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import type {
  PortalChannel,
  PortalMe,
  PortalMentionCandidate,
} from '../../../src/modules/portal/api/types.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup() {
  const e = await chatEnv(db);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const channel = async (name: string) =>
    (
      (await (await e.portalGet('/api/portal/channels', cookie)).json()) as { channels: PortalChannel[] }
    ).channels.find((c) => c.name === name);
  const put = (name: string, action: 'read' | 'mute', body: unknown, c: string | null = cookie) =>
    e.portalSend('PUT', `/api/portal/channels/${e.idOf(name)}/${action}`, body, c);
  const mentions = async (name: string, q: string, c: string | null = cookie) => {
    const res = await e.portalGet(
      `/api/portal/channels/${e.idOf(name)}/mentions?q=${encodeURIComponent(q)}`,
      c,
    );
    return { status: res.status, body: (await res.json()) as { people: PortalMentionCandidate[] } };
  };
  const rowOf = async (discordId: string) => (await e.bridge.repo.byDiscordId(discordId))?.id ?? 0;
  return { ...e, sasha, cookie, channel, put, mentions, rowOf };
}

describe('marking a channel read', () => {
  it('brings unread to 0, and a lower id does not bring it back', async () => {
    const e = await setup();
    const a = await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    const b = await e.discordSays('elm-chat', PERSONAS.vik.id, 'two');
    const c = await e.discordSays('elm-chat', PERSONAS.vik.id, 'three');
    expect((await e.channel('elm-chat'))?.unread).toBe(3);
    expect((await e.put('elm-chat', 'read', { lastReadId: String(await e.rowOf(b)) })).status).toBe(204);
    expect((await e.channel('elm-chat'))?.unread).toBe(1);
    expect((await e.put('elm-chat', 'read', { lastReadId: String(await e.rowOf(c)) })).status).toBe(204);
    expect((await e.channel('elm-chat'))?.unread).toBe(0);
    expect((await e.put('elm-chat', 'read', { lastReadId: String(await e.rowOf(a)) })).status).toBe(204);
    expect((await e.channel('elm-chat'))?.unread).toBe(0);
  });

  it('refuses an id beyond the last message, from another channel, or of a hidden channel, and changes nothing', async () => {
    const e = await setup();
    const a = await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    const other = await e.discordSays('general', PERSONAS.vik.id, 'elsewhere');
    const staff = await e.discordSays('elm-staff', PERSONAS.vik.id, 'hidden');
    const last = await e.rowOf(a);
    expect((await e.put('elm-chat', 'read', { lastReadId: String(last + 1000) })).status).toBe(400);
    expect((await e.put('elm-chat', 'read', { lastReadId: String(await e.rowOf(other)) })).status).toBe(400);
    expect((await e.put('elm-staff', 'read', { lastReadId: String(await e.rowOf(staff)) })).status).toBe(403);
    expect((await e.channel('elm-chat'))?.unread).toBe(1);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'two');
    expect((await e.channel('elm-chat'))?.unread).toBe(2);
  });

  it('refuses a body that is not { lastReadId } and a person who is not signed in', async () => {
    const e = await setup();
    const a = await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    const id = String(await e.rowOf(a));
    expect((await e.put('elm-chat', 'read', { lastReadId: Number(id) })).status).toBe(400);
    expect((await e.put('elm-chat', 'read', { lastReadId: id, extra: 1 })).status).toBe(400);
    expect((await e.put('elm-chat', 'read', { lastReadId: id }, null)).status).toBe(401);
  });
});

describe('muting a channel', () => {
  it('takes the channel out of the count of /me and back', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    const unread = async () =>
      ((await (await e.portalGet('/api/portal/me', e.cookie)).json()) as PortalMe).unread;
    expect(await unread()).toBe(1);
    expect((await e.put('elm-chat', 'mute', { muted: true })).status).toBe(204);
    expect((await e.channel('elm-chat'))?.muted).toBe(true);
    expect(await unread()).toBe(0);
    expect((await e.put('elm-chat', 'mute', { muted: false })).status).toBe(204);
    expect((await e.channel('elm-chat'))?.muted).toBe(false);
    expect(await unread()).toBe(1);
  });

  it('answers 403 for a channel the person does not see and 400 for a wrong body', async () => {
    const e = await setup();
    expect((await e.put('elm-staff', 'mute', { muted: true })).status).toBe(403);
    expect((await e.put('elm-chat', 'mute', { muted: 'yes' })).status).toBe(400);
  });
});

describe('mentions', () => {
  async function people() {
    const e = await setup();
    const mirek = await e.approved('mirek', 'R2', '411111130');
    await e.approvedPersona('dax', 'R4', '411111121');
    // Mira is in OAK: she does not see #elm-chat.
    await e.members.addApproved(
      testIdentity(PERSONAS.mira.id),
      e.oak.id,
      lookedUp('411111131', { nickname: 'Mira' }),
      'R4',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    return { ...e, mirek };
  }

  it('finds people without Discord with a portal token and members with a Discord token, who see the channel', async () => {
    const e = await people();
    const mi = await e.mentions('elm-chat', 'mi');
    expect(mi.status).toBe(200);
    expect(mi.body.people).toEqual([{ token: `<portal:${e.mirek.id}>`, name: 'Mirek', portal: true }]);
    const da = await e.mentions('elm-chat', 'da');
    expect(da.body.people).toEqual([{ token: `<@${PERSONAS.dax.id}>`, name: 'Dax', portal: false }]);
  });

  it('leaves out the person, members that are not approved, and people who do not see the channel', async () => {
    const e = await people();
    expect((await e.mentions('elm-chat', 'sas')).body.people).toEqual([]);
    // Vik is on Discord and sees the channel, but has no registration: not a candidate.
    expect((await e.mentions('elm-chat', 'vik')).body.people).toEqual([]);
    expect((await e.mentions('elm-chat', 'mira')).body.people).toEqual([]);
  });

  it('is searched as plain text: % and _ and \\ match nothing and never everything', async () => {
    const e = await people();
    for (const q of ['%', '_', '\\', 'm%', 'd_x', '.*']) {
      expect((await e.mentions('elm-chat', q)).body.people).toEqual([]);
    }
  });

  it('puts the names that start with the text first, ignores case and accents, and gives at most 10', async () => {
    const e = await people();
    for (let i = 0; i < 12; i++)
      await e.approved(`zed${String(i).padStart(2, '0')}`, 'R2', `4111112${i + 10}`);
    const all = await e.mentions('elm-chat', 'zed');
    expect(all.body.people).toHaveLength(10);
    expect(all.body.people.map((p) => p.name)).toEqual([...all.body.people.map((p) => p.name)].sort());
    expect((await e.mentions('elm-chat', 'MÌ')).body.people.map((p) => p.name)).toEqual(['Mirek']);
  });

  it('gives 10 people when there are more than 10, even if the first names are not approved', async () => {
    const e = await people();
    const roles = e.gw.cachedMember(PERSONAS.dax.id)?.roleIds ?? [];
    for (let i = 0; i < 27; i++) {
      const approved = i >= 15;
      const discordId = `30000000000000${String(i).padStart(4, '0')}`;
      const name = `${approved ? 'yaz' : 'yan'}${String(i).padStart(2, '0')}`;
      e.gw.addMember(discordId, { displayName: name, username: name, roleIds: roles });
      if (approved) {
        await e.members.addApproved(
          await e.identities.forDiscord(discordId),
          e.elm.id,
          lookedUp(`4111114${String(i).padStart(2, '0')}`, { nickname: name }),
          'R2',
          testIdentity(PERSONAS.vik.id),
          e.clock.now,
        );
      }
    }
    const res = await e.mentions('elm-chat', 'ya');
    expect(res.body.people).toHaveLength(10);
    expect(res.body.people.every((p) => p.name.startsWith('yaz'))).toBe(true);
  });

  it('reads names from the cache of the gateway only, with no request to Discord', async () => {
    const e = await people();
    const list = vi.spyOn(e.gw, 'listMembers');
    const get = vi.spyOn(e.gw, 'getMember');
    await e.mentions('elm-chat', 'da');
    await e.mentions('elm-chat', 'mi');
    expect(list).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('answers 403 for a channel the person does not see', async () => {
    const e = await people();
    expect((await e.mentions('elm-staff', 'da')).status).toBe(403);
  });
});
