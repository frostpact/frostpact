import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, tickets } from '../../../src/core/db/schema.ts';
import type { ActionResult } from '../../../src/core/web/apiTypes.ts';
import type { PortalChannelsList } from '../../../src/modules/admin/api/types.ts';
import { bridgeStrings } from '../../../src/modules/bridge/strings.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';
import { PermissionFlagsBits as P } from 'discord.js';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const OFF = 'This part of the bot is turned off.';

async function seeded(opts: Parameters<typeof adminEnv>[2] = {}) {
  const e = await adminEnv(db, {}, opts);
  const view = await e.gw.permissionView();
  const byName = (name: string): string => {
    const c = [...view.channels.values()].find((x) => x.name === name);
    if (!c) throw new Error(`no channel ${name}`);
    return c.id;
  };
  const error = async (res: Response) =>
    ((await res.json()) as { error: { code: string; message: string } }).error;
  const list = async (cookie: string | null) => {
    const res = await e.get('/api/admin/portal/channels', cookie);
    expect(res.status).toBe(200);
    return { list: (await res.clone().json()) as PortalChannelsList, text: await res.text() };
  };
  const put = (channelId: string, cookie: string | null, on: boolean) =>
    e.send('PUT', `/api/admin/portal/channels/${channelId}`, cookie, { on });
  return { ...e, view, byName, error, list, put };
}

describe('Portal channels', () => {
  it('the channels route groups the text channels by category in the order of Discord, without the token', async () => {
    const e = await seeded();
    e.gw.announcements.add(e.byName('elm-announcements'));
    const { list, text } = await e.list(await e.signIn('root'));
    const all = list.groups.flatMap((g) => g.channels);
    const names = new Set(all.map((c) => c.name));
    expect(names.has('elm-chat')).toBe(true);
    // #suggestions is listed, switched off: its own page shows it in the portal.
    expect(all.find((c) => c.name === 'suggestions')).toMatchObject({
      kind: 'forum',
      suggestions: true,
      linked: false,
      loading: null,
    });
    for (const c of e.view.channels.values()) {
      if (c.type === 'voice' || c.type === 'category') expect(names.has(c.name)).toBe(false);
    }
    expect(all.every((c) => !c.linked && c.linkedAt === null)).toBe(true);
    expect(all.filter((c) => !c.suggestions).every((c) => c.botCanLink)).toBe(true);
    expect(all.find((c) => c.name === 'elm-announcements')?.kind).toBe('announcement');
    expect(all.find((c) => c.name === 'elm-chat')?.kind).toBe('text');
    const categories = [...e.view.channels.values()]
      .filter((c) => c.type === 'category')
      .sort((a, b) => a.position - b.position)
      .map((c) => c.name);
    const shown = list.groups.flatMap((g) => (g.category ? [g.category.name] : []));
    expect(shown).toEqual(categories.filter((n) => shown.includes(n)));
    expect(shown.length).toBeGreaterThan(0);
    // The channels without a category come first.
    const nullAt = list.groups.findIndex((g) => g.category === null);
    if (nullAt >= 0) expect(nullAt).toBe(0);
    expect(text).not.toContain('webhookTokenEnc');
  });

  it('the channels route puts the channels without a category in the first group', async () => {
    const e = await seeded();
    const id = e.byName('general');
    const general = e.gw.channels.get(id);
    if (general) general.parentId = null;
    const { list } = await e.list(await e.signIn('root'));
    expect(list.groups[0]?.category).toBeNull();
    expect(list.groups[0]?.channels.map((c) => c.id)).toContain(id);
  });

  it('refuses everyone but an Admin on the channels routes', async () => {
    const e = await seeded();
    const vik = await e.signIn('vik');
    const get = await e.get('/api/admin/portal/channels', vik);
    expect(get.status).toBe(403);
    expect((await e.error(get)).message).toBe('Only Admins can see this.');
    const put = await e.put(e.byName('elm-chat'), vik, true);
    expect(put.status).toBe(403);
    expect((await e.error(put)).message).toBe('Only Admins can see this.');
  });

  it('the channel link route links and unlinks, audited, with the name of the channel and no token in the list', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const id = e.byName('elm-chat');
    const on = await e.put(id, root, true);
    expect(on.status).toBe(200);
    expect(((await on.json()) as ActionResult).message).toBe(
      'Linked to the portal: #elm-chat. 0 recent messages loaded.',
    );
    const { list, text } = await e.list(root);
    const row = list.groups.flatMap((g) => g.channels).find((c) => c.id === id);
    expect(row?.linked).toBe(true);
    expect(row?.linkedAt).toBe(e.clock.now.toISOString());
    expect(text).not.toContain('webhookTokenEnc');
    expect(text).not.toContain('webhookId');
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.link'))).toHaveLength(
      1,
    );

    const again = await e.put(id, root, true);
    expect(((await again.json()) as ActionResult).message).toBe('#elm-chat is already in the portal.');
    const off = await e.put(id, root, false);
    expect(off.status).toBe(200);
    expect(((await off.json()) as ActionResult).message).toMatch(/^Unlinked from the portal: #elm-chat/);
    const none = await e.put(id, root, false);
    expect(((await none.json()) as ActionResult).message).toBe('#elm-chat is not in the portal.');
  });

  it('the channel link route refuses a channel the bot cannot link, a voice channel and an unknown one', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const id = e.byName('elm-chat');
    const channel = e.view.channels.get(id);
    if (!channel) throw new Error('no chat');
    await e.gw.setOverwrites(id, [
      ...channel.overwrites,
      { id: 'bot-role', type: 'role', allow: 0n, deny: P.ManageWebhooks },
    ]);
    const { list } = await e.list(root);
    expect(list.groups.flatMap((g) => g.channels).find((c) => c.id === id)?.botCanLink).toBe(false);
    const blocked = await e.put(id, root, true);
    expect(blocked.status).toBe(422);
    expect((await e.error(blocked)).message).toBe('The bot needs Manage Webhooks in this channel.');
    const voice = [...e.view.channels.values()].find((c) => c.type === 'voice');
    if (!voice) throw new Error('no voice channel');
    const v = await e.put(voice.id, root, true);
    expect(v.status).toBe(422);
    expect((await e.error(v)).message).toBe(bridgeStrings.notTextChannel);
    const missing = await e.put('999999999999999999', root, true);
    expect(missing.status).toBe(404);
    expect((await e.error(missing)).message).toBe('Channel not found.');
  });

  it('the channels route leaves out the channels of the tickets and the channel link route refuses them; the channels of the chat as before', async () => {
    const e = await seeded();
    const root = await e.signIn('root');
    const bridge = e.bridge;
    if (!bridge) throw new Error('no chat');
    const category = (await e.setup.categoryId('tickets', null)) ?? '';
    const author = await portalPerson(db, 'sasha');
    const inTickets = (name: string) =>
      e.gw.createChannel({ name, type: 'text', parentId: category, overwrites: [] });
    const ticket = async (name: string, status: 'open' | 'closed') => {
      const channelId = await inTickets(name);
      await db.insert(tickets).values({
        type: 'support',
        authorId: author.id,
        allianceId: e.elm.id,
        channelId,
        status,
        formData: {},
        lastActivityAt: e.clock.now,
        createdAt: e.clock.now,
      });
      return channelId;
    };
    const linked = await ticket('ticket-0001-support', 'open');
    expect(await bridge.links.linkTicket(linked)).toBe('linked');
    // Not linked yet (Discord refused its webhook), closed, or in 🎫 TICKETS before its row is written.
    const notYet = await ticket('ticket-0002-support', 'closed');
    const fresh = await inTickets('ticket-0003-support');
    // Linked as a channel of the chat before this check: listed, so that the Admin can unlink it.
    const old = await inTickets('ticket-0004-support');
    const hook = await e.gw.createWebhook(old, 'Test Portal', null);
    await bridge.repo.insertChannel({
      channelId: old,
      kind: 'linked',
      parentId: null,
      webhookId: hook.id,
      webhookTokenEnc: bridge.vault.seal(old, hook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });

    // A row of another kind, whatever its channel: not a choice of the Admin either.
    const other = e.byName('elm-staff');
    const otherHook = await e.gw.createWebhook(other, 'Test Portal', null);
    await bridge.repo.insertChannel({
      channelId: other,
      kind: 'ticket',
      parentId: null,
      webhookId: otherHook.id,
      webhookTokenEnc: bridge.vault.seal(other, otherHook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });

    const { list } = await e.list(root);
    const all = list.groups.flatMap((g) => g.channels);
    const ids = new Set(all.map((c) => c.id));
    for (const id of [linked, notYet, fresh, other]) expect(ids.has(id)).toBe(false);
    expect(all.find((c) => c.id === old)?.linked).toBe(true);
    expect(ids.has(e.byName('elm-chat'))).toBe(true);
    expect(ids.has(e.byName('general'))).toBe(true);

    for (const id of [linked, notYet, fresh]) {
      const res = await e.put(id, root, true);
      expect(res.status).toBe(422);
      expect((await e.error(res)).message).toBe(bridgeStrings.ticketChannel);
    }
    expect((await bridge.repo.channel(linked))?.kind).toBe('ticket');
    expect(await bridge.repo.channel(notYet)).toBeNull();
    expect(await bridge.repo.channel(fresh)).toBeNull();
  });

  it('answers 404 while the chat is off, and Me says so', async () => {
    const e = await seeded({ chat: false });
    const root = await e.signIn('root');
    const get = await e.get('/api/admin/portal/channels', root);
    expect(get.status).toBe(404);
    expect((await e.error(get)).message).toBe(OFF);
    const put = await e.put(e.byName('elm-chat'), root, true);
    expect(put.status).toBe(404);
    expect((await e.error(put)).message).toBe(OFF);
    const me = (await (await e.get('/api/admin/me', root)).json()) as { modules: { chat: boolean } };
    expect(me.modules.chat).toBe(false);
  });

  it('Me tells whether the chat is on', async () => {
    const on = await seeded();
    const me = (await (await on.get('/api/admin/me', await on.signIn('root'))).json()) as {
      modules: { chat: boolean };
    };
    expect(me.modules.chat).toBe(true);
  });

  it('lists the forums and the media channels with their kind, and refuses #suggestions', async () => {
    const e = await seeded();
    const community = (await e.setup.categoryId('community', null)) ?? '';
    const guides = await e.gw.createChannel({ name: 'guides', type: 'forum', parentId: community });
    const shots = await e.gw.createChannel({ name: 'screenshots', type: 'forum', parentId: community });
    e.gw.media.add(shots);
    const root = await e.signIn('root');
    const all = (await e.list(root)).list.groups.flatMap((g) => g.channels);
    expect(all.find((c) => c.id === guides)).toMatchObject({
      kind: 'forum',
      suggestions: false,
      linked: false,
    });
    expect(all.find((c) => c.id === shots)).toMatchObject({
      kind: 'media',
      suggestions: false,
      linked: false,
    });
    const suggestions = (await e.setup.channelId('suggestions', null)) ?? '';
    const refused = await e.put(suggestions, root, true);
    expect(refused.status).toBe(422);
    expect((await e.error(refused)).message).toBe(bridgeStrings.suggestionsForum);
  });

  it('links a forum at once, shows how far its posts are, and unlinks it', async () => {
    const e = await seeded();
    if (!e.bridge) throw new Error('no bridge');
    const bridge = e.bridge;
    const community = (await e.setup.categoryId('community', null)) ?? '';
    const guides = await e.gw.createChannel({ name: 'guides', type: 'forum', parentId: community });
    e.gw.addForumPost(guides, { ownerId: PERSONAS.vik.id, title: 'Bear Trap' });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const join = e.gw.joinThread.bind(e.gw);
    vi.spyOn(e.gw, 'joinThread').mockImplementation(async (id) => {
      await gate;
      return join(id);
    });
    const root = await e.signIn('root');
    const on = await e.put(guides, root, true);
    expect(on.status).toBe(200);
    expect(((await on.json()) as ActionResult).message).toBe(
      'Linked to the portal: #guides, 1 post. They load in the background.',
    );
    const find = async () =>
      (await e.list(root)).list.groups.flatMap((g) => g.channels).find((c) => c.id === guides);
    expect(await find()).toMatchObject({ linked: true, loading: { done: 0, total: 1 } });
    release();
    await bridge.links.idle();
    expect(await find()).toMatchObject({ linked: true, loading: null });
    const off = await e.put(guides, root, false);
    expect(((await off.json()) as ActionResult).message).toBe(
      'Unlinked from the portal: #guides. The messages saved for the portal are deleted; on Discord nothing changes.',
    );
    expect(await find()).toMatchObject({ linked: false });
  });
});
