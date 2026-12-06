import { inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages } from '../../../src/core/db/schema.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import type {
  ChatMessageEvent,
  PortalChannel,
  PortalMe,
  PortalMessagePage,
} from '../../../src/modules/portal/api/types.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** #guides (the members read), #help (they answer) and #screenshots (a media channel); Sasha, R2 of ELM, no Discord. */
async function setup() {
  const e = await forumEnv(db, { messagesPerTenSeconds: 100 });
  const guides = await e.makeForum('guides');
  const help = await e.makeForum('help', { replies: true });
  const shots = await e.makeForum('screenshots', { media: true });
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const channels = async (c = cookie) =>
    ((await (await e.portalGet('/api/portal/channels', c)).json()) as { channels: PortalChannel[] }).channels;
  const me = async (c = cookie) => (await (await e.portalGet('/api/portal/me', c)).json()) as PortalMe;
  const send = (postId: string, content: string, c = cookie) =>
    e.portalSend('POST', `/api/portal/channels/${postId}/messages`, { content }, c);
  return { e, guides, help, shots, cookie, channels, me, send };
}

describe('the forums in the Chat', () => {
  it('lists a forum once, with the sums of its posts and the writing of its threads', async () => {
    const { e, guides, help, shots, channels } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'Bring heroes, @Sasha');
    const hero = e.post(guides.id, 'Hero Skill List', { content: 'Skills' });
    e.post(help.id, 'How do I join?', { content: 'Where?' });
    e.post(shots.id, 'Trap map', { content: 'The map' });
    for (const id of [guides.id, help.id, shots.id]) await e.linkForum(id);
    const list = await channels();
    const newest = Math.max(
      ...(
        await db
          .select()
          .from(bridgeMessages)
          .where(inArray(bridgeMessages.channelId, [bear, hero]))
      ).map((m) => m.id),
    );
    expect(list.find((c) => c.id === guides.id)).toMatchObject({
      name: 'guides',
      kind: 'forum',
      forumType: 'forum',
      // The history the link loaded counts as read (see the next test for the sums).
      unread: 0,
      mentions: 0,
      lastMessageId: String(newest),
      can: { view: true, write: false },
    });
    expect(list.find((c) => c.id === help.id)).toMatchObject({ forumType: 'forum', can: { write: true } });
    expect(list.find((c) => c.id === shots.id)).toMatchObject({ kind: 'forum', forumType: 'media' });
    expect(list.find((c) => c.name === 'general')).toMatchObject({ kind: 'linked', forumType: null });
    // The posts are not in the list: the forum is one entry.
    expect(list.some((c) => c.id === bear || c.id === hero)).toBe(false);
  });

  it('counts in the posts of a forum only what came after their link; the channels of the chat as before', async () => {
    const { e, guides, channels, me } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally, @Sasha' });
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'Bring heroes, @Sasha');
    const old = e.post(guides.id, 'Old guide', { content: 'Read me, @Sasha' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'Older answer, @Sasha');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    // The history the link loaded, and the one an archived post loads when it is opened, count as read.
    expect(await e.bridge.links.loadHistory(old)).toBe(true);
    const forum = async () => (await channels()).find((c) => c.id === guides.id);
    expect(await forum()).toMatchObject({ unread: 0, mentions: 0 });
    expect((await me()).unread).toBe(0);
    // A minute later: an answer in Bear Trap, and a post made on Discord, which counts whole.
    e.clock.now = new Date(e.clock.now.getTime() + 60_000);
    const answer = e.gw.addChatMessage(bear, PERSONAS.vik.id, 'See you there, @Sasha');
    await e.bridge.inbox.created(e.gw.chatOf(answer));
    const hero = e.post(guides.id, 'Hero Skill List', { content: 'Read this, @Sasha' });
    e.gw.addChatMessage(hero, PERSONAS.vik.id, 'And this');
    const info = await e.gw.getPost(hero);
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    expect(await forum()).toMatchObject({ unread: 3, mentions: 2 });
    expect((await me()).unread).toBe(1);
    // A channel of the chat counts a message older than its link, as before.
    e.clock.now = new Date(e.clock.now.getTime() - 10 * 60_000);
    const before = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, 'Hello @Sasha');
    await e.bridge.inbox.created(e.gw.chatOf(before));
    expect((await channels()).find((c) => c.name === 'elm-chat')).toMatchObject({ unread: 1, mentions: 1 });
  });

  it('counts the unread messages and the mentions of each post in the list of the forum', async () => {
    const { e, guides, cookie } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    const hero = e.post(guides.id, 'Hero Skill List', { content: 'Skills' });
    await e.linkForum(guides.id);
    // Only what comes after the link counts: two messages in Bear Trap (one mentions Sasha), one in Hero Skill List.
    e.clock.now = new Date(e.clock.now.getTime() + 60_000);
    for (const [post, text] of [
      [bear, 'Bring heroes'],
      [bear, 'See you there, @Sasha'],
      [hero, 'Updated for the new patch'],
    ] as const) {
      const id = e.gw.addChatMessage(post, PERSONAS.vik.id, text);
      await e.bridge.inbox.created(e.gw.chatOf(id));
    }
    const res = await e.portalGet(`/api/portal/forums/${guides.id}/posts`, cookie);
    expect(res.status).toBe(200);
    const { posts } = (await res.json()) as { posts: { id: string; unread: number; mentions: number }[] };
    expect(posts.find((p) => p.id === bear)).toMatchObject({ unread: 2, mentions: 1 });
    expect(posts.find((p) => p.id === hero)).toMatchObject({ unread: 1, mentions: 0 });
  });

  it('counts a forum once on the tab of the Chat, and not when it is muted', async () => {
    const { e, guides, cookie, channels, me } = await setup();
    await e.linkForum(guides.id);
    // A post made on Discord after the link: it counts whole.
    const info = await e.gw.getPost(e.post(guides.id, 'Bear Trap', { content: 'Rally' }));
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    expect((await me()).unread).toBe(1);
    const res = await e.portalSend('PUT', `/api/portal/channels/${guides.id}/mute`, { muted: true }, cookie);
    expect(res.status).toBe(204);
    expect((await me()).unread).toBe(0);
    expect((await channels()).find((c) => c.id === guides.id)).toMatchObject({ muted: true, unread: 1 });
  });

  it('gives neither the forum nor its posts to a person who does not see it', async () => {
    const { e, guides, channels } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    await e.linkForum(guides.id);
    const olga = await e.approved('olga', 'R2', '411111121', e.oak);
    const oc = await e.portalCookie(olga.id);
    expect((await channels(oc)).some((c) => c.id === guides.id)).toBe(false);
    expect((await e.portalGet(`/api/portal/channels/${bear}/messages`, oc)).status).toBe(403);
    const mute = await e.portalSend('PUT', `/api/portal/channels/${guides.id}/mute`, { muted: true }, oc);
    expect(mute.status).toBe(403);
  });

  it('reads and writes a post as a channel, with the permissions of its forum', async () => {
    const { e, guides, help, cookie, channels, send } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    const join = e.post(help.id, 'How do I join?', { content: 'Where?' });
    await e.linkForum(guides.id);
    await e.linkForum(help.id);
    const page = (await (
      await e.portalGet(`/api/portal/channels/${bear}/messages`, cookie)
    ).json()) as PortalMessagePage;
    expect(page.messages.map((m) => m.content)).toEqual(['Rally']);
    expect((await send(bear, 'Can I write here?')).status).toBe(403);
    expect((await send(join, 'Tap the flag')).status).toBe(201);
    await e.bridge.outbox.idle();
    const [sent] = [...e.gw.messages.values()].filter(
      (m) => m.webhookId !== undefined && m.channelId === join,
    );
    expect(sent).toMatchObject({ username: 'Sasha · portal' });
    expect(sent?.payload.content).toBe('Tap the flag');
    const read = await e.portalSend(
      'PUT',
      `/api/portal/channels/${bear}/read`,
      { lastReadId: page.messages[0]?.id },
      cookie,
    );
    expect(read.status).toBe(204);
    expect((await channels()).find((c) => c.id === guides.id)?.unread).toBe(0);
  });

  it('keeps a locked post for reading only', async () => {
    const { e, help, cookie, send } = await setup();
    const join = e.post(help.id, 'How do I join?', { content: 'Where?', locked: true });
    await e.linkForum(help.id);
    expect((await send(join, 'Hello')).status).toBe(403);
    expect((await e.portalGet(`/api/portal/channels/${join}/messages`, cookie)).status).toBe(200);
  });

  it('opens a closed post before the message goes', async () => {
    const { e, help, send } = await setup();
    const join = e.post(help.id, 'How do I join?', { content: 'Where?' });
    e.gw.archivePost(join);
    await e.linkForum(help.id);
    const open = vi.spyOn(e.gw, 'updatePost');
    const execute = vi.spyOn(e.gw, 'executeWebhook');
    expect((await send(join, 'Tap the flag')).status).toBe(201);
    await e.bridge.outbox.idle();
    expect(open).toHaveBeenCalledWith(join, { archived: false });
    expect(open.mock.invocationCallOrder[0]).toBeLessThan(execute.mock.invocationCallOrder[0] ?? 0);
    expect((await e.gw.getPost(join))?.archived).toBe(false);
    expect(e.gw.messagesIn(join).map((m) => m.content)).toEqual(['Where?', 'Tap the flag']);
    // discord.js keeps an archived post in its cache for hours: the lock is read from Discord, not from the cache.
    expect(e.gw.freshPostReads).toContain(join);
  });

  it('does not open a closed post Discord locked meanwhile: the message fails and the post stays closed', async () => {
    const { e, help, send } = await setup();
    const join = e.post(help.id, 'How do I join?', { content: 'Where?' });
    e.gw.archivePost(join);
    await e.linkForum(help.id);
    const post = e.gw.posts.get(join);
    if (!post) throw new Error('no post');
    // Locked on Discord while the bot did not hear it: the portal still has the post closed and not locked.
    post.locked = true;
    const open = vi.spyOn(e.gw, 'updatePost');
    const res = await send(join, 'Hello');
    expect(res.status).toBe(201);
    const { message } = (await res.json()) as ChatMessageEvent;
    await e.bridge.outbox.idle();
    expect(open).not.toHaveBeenCalled();
    expect(await e.gw.getPost(join)).toMatchObject({ archived: true, locked: true });
    expect((await e.bridge.repo.message(Number(message.id)))?.status).toBe('failed');
    expect((await e.bridge.repo.forumPosts.get(join))?.locked).toBe(true);
  });

  it('makes the webhook of the forum again when it was deleted on Discord, for every post of the forum', async () => {
    const { e, help, send } = await setup();
    const join = e.post(help.id, 'How do I join?', { content: 'Where?' });
    const other = e.post(help.id, 'Other question', { content: 'Anyone?' });
    await e.linkForum(help.id);
    const before = (await e.bridge.repo.channel(help.id))?.webhookId ?? '';
    e.gw.webhooks.delete(before);
    expect((await send(join, 'Tap the flag')).status).toBe(201);
    await e.bridge.outbox.idle();
    const after = (await e.bridge.repo.channel(help.id))?.webhookId;
    expect(after).not.toBe(before);
    expect((await e.bridge.repo.channel(other))?.webhookId).toBe(after);
    expect(e.gw.messagesIn(join).map((m) => m.content)).toEqual(['Where?', 'Tap the flag']);
  });

  it('marks as locked a post Discord locked meanwhile: the message fails and the page reads the forum again', async () => {
    const { e, help, send } = await setup();
    const join = e.post(help.id, 'How do I join?', { content: 'Where?' });
    await e.linkForum(help.id);
    const post = e.gw.posts.get(join);
    if (!post) throw new Error('no post');
    // Locked on Discord; the event has not arrived yet.
    post.locked = true;
    const events: LiveEvent[] = [];
    e.live.subscribe((event) => void events.push(event));
    const res = await send(join, 'Hello');
    expect(res.status).toBe(201);
    const { message } = (await res.json()) as ChatMessageEvent;
    await e.bridge.outbox.idle();
    expect((await e.bridge.repo.message(Number(message.id)))?.status).toBe('failed');
    expect((await e.bridge.repo.forumPosts.get(join))?.locked).toBe(true);
    expect(events).toContainEqual({ kind: 'forum', forumId: help.id });
    expect((await send(join, 'Again')).status).toBe(403);
  });

  it('leaves a muted post out of the counts of its forum and of the tab of the Chat', async () => {
    const { e, guides, cookie, channels, me } = await setup();
    await e.linkForum(guides.id);
    const made = async (title: string) => {
      const info = await e.gw.getPost(e.post(guides.id, title, { content: 'Rally' }));
      if (!info) throw new Error('no post');
      await e.bridge.forumSync.created(info);
      return info.id;
    };
    const bear = await made('Bear Trap');
    const joe = await made('Crazy Joe');
    const forum = async () => (await channels()).find((c) => c.id === guides.id);
    expect(await forum()).toMatchObject({ unread: 2 });
    const mute = (id: string) =>
      e.portalSend('PUT', `/api/portal/channels/${id}/mute`, { muted: true }, cookie);
    expect((await mute(bear)).status).toBe(204);
    expect(await forum()).toMatchObject({ unread: 1, muted: false });
    expect((await me()).unread).toBe(1);
    expect((await mute(joe)).status).toBe(204);
    expect(await forum()).toMatchObject({ unread: 0 });
    expect((await me()).unread).toBe(0);
  });
});
