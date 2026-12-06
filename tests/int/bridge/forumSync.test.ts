import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, forumPosts, portalChannels } from '../../../src/core/db/schema.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;

async function setup() {
  const e = await forumEnv(db);
  const guides = await e.makeForum('guides');
  const events: LiveEvent[] = [];
  e.live.subscribe((event) => void events.push(event));
  const post = async (id: string) =>
    (await db.select().from(forumPosts).where(eq(forumPosts.threadId, id)))[0] ?? null;
  const messagesOf = async (channelId: string) =>
    (
      await db
        .select()
        .from(bridgeMessages)
        .where(eq(bridgeMessages.channelId, channelId))
        .orderBy(asc(bridgeMessages.id))
    ).map((m) => m.content);
  /** The post as Discord has it now. */
  const info = async (id: string) => {
    const p = await e.gw.getPost(id);
    if (!p) throw new Error(`no post ${id}`);
    return p;
  };
  return { e, guides, events, post, messagesOf, info };
}

describe('the posts of the linked forums, from the events of Discord', () => {
  it('links a post made on Discord at once, as newer than its link', async () => {
    const { e, guides, post, info, events } = await setup();
    await e.linkForum(guides.id);
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally at 20:00' });
    await e.bridge.forumSync.created(await info(bear));
    expect(await post(bear)).toMatchObject({
      title: 'Bear Trap',
      historyLoaded: true,
      searchText: 'bear trap\nrally at 20:00',
    });
    const [row] = await db.select().from(portalChannels).where(eq(portalChannels.channelId, bear));
    expect(row?.linkedAt.getTime()).toBe((await info(bear)).createdAt.getTime() - 1);
    expect(e.gw.joined.has(bear)).toBe(true);
    expect(events).toContainEqual({ kind: 'forum', forumId: guides.id });
  });

  it('leaves alone a post of a forum that is not linked', async () => {
    const { e, info } = await setup();
    const other = await e.makeForum('other');
    const lost = e.post(other.id, 'Lost');
    await e.bridge.forumSync.created(await info(lost));
    expect(e.bridge.linked.has(lost)).toBe(false);
  });

  it('follows the changes of a post: title, tags, pin, lock, archive, and the search text', async () => {
    const { e, guides, post, info, events } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    await e.linkForum(guides.id);
    events.length = 0;
    const p = e.gw.posts.get(bear);
    if (!p) throw new Error('no post');
    p.name = 'Bear Trap guide';
    p.tagIds = [guides.tags.get('Events') ?? ''];
    p.pinned = true;
    p.locked = true;
    e.gw.archivePost(bear);
    await e.bridge.forumSync.updated(await info(bear));
    expect(await post(bear)).toMatchObject({
      title: 'Bear Trap guide',
      tagIds: [guides.tags.get('Events')],
      pinned: true,
      locked: true,
      archived: true,
      searchText: 'bear trap guide\nrally',
    });
    expect((await post(bear))?.archivedAt).not.toBeNull();
    expect(events).toEqual([{ kind: 'forum', forumId: guides.id }]);
  });

  it('joins a post that comes back and loads the history it lacked', async () => {
    const { e, guides, post, info, messagesOf } = await setup();
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    await e.gw.updatePost(old, {});
    await e.bridge.forumSync.updated(await info(old));
    expect(e.gw.joined.has(old)).toBe(true);
    expect(await messagesOf(old)).toEqual(['first', 'second']);
    expect(await post(old)).toMatchObject({ archived: false, historyLoaded: true });
  });

  it('joins a post that comes back with its history, and reads what it got meanwhile', async () => {
    const { e, guides, info, messagesOf } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'first' });
    await e.linkForum(guides.id);
    e.gw.archivePost(bear);
    await e.bridge.forumSync.updated(await info(bear));
    e.gw.joined.clear();
    // Written on Discord while the post was archived and the bot did not hear it: the fake opens the post.
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'while the bot was away');
    await e.bridge.forumSync.updated(await info(bear));
    expect(e.gw.joined.has(bear)).toBe(true);
    expect(await messagesOf(bear)).toEqual(['first', 'while the bot was away']);
  });

  it('recovers a post reopened while the bot was off before the first live message it gets', async () => {
    const { e, guides, post, info, messagesOf } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'first' });
    await e.linkForum(guides.id);
    e.gw.archivePost(bear);
    await e.bridge.forumSync.updated(await info(bear));
    expect((await post(bear))?.archived).toBe(true);
    // Written while the bot was off: the fake opens the post. The start-up catch-up leaves the post alone (archived).
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'off one');
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'off two');
    await e.bridge.inbox.catchUp();
    // A live message arrives before the reading of the forums reaches the post.
    const live = e.gw.addChatMessage(bear, PERSONAS.vik.id, 'live');
    await e.bridge.inbox.created(e.gw.chatOf(live));
    await e.bridge.forumSync.sync('full');
    expect(await messagesOf(bear)).toEqual(['first', 'off one', 'off two', 'live']);
  });

  it('saves the history of an open post whose load failed at its link before its next live message', async () => {
    const { e, guides, post, messagesOf } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'first' });
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'second');
    e.gw.failOn = 'latestMessages';
    await e.linkForum(guides.id);
    expect((await post(bear))?.historyLoaded).toBe(false);
    const live = e.gw.addChatMessage(bear, PERSONAS.vik.id, 'live');
    await e.bridge.inbox.created(e.gw.chatOf(live));
    // Then the page of the post is opened.
    expect(await e.bridge.links.loadHistory(bear)).toBe(true);
    expect(await messagesOf(bear)).toEqual(['first', 'second', 'live']);
    expect((await post(bear))?.historyLoaded).toBe(true);
  });

  it('saves the history of an archived post before the message that opens it again', async () => {
    const { e, guides, post, info, messagesOf } = await setup();
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    expect(await messagesOf(old)).toEqual(['first']);
    // A message opens the post on Discord (the fake opens it); its event comes before the one of the post.
    const live = e.gw.addChatMessage(old, PERSONAS.vik.id, 'live');
    await e.bridge.inbox.created(e.gw.chatOf(live));
    await e.bridge.forumSync.updated(await info(old));
    expect(await messagesOf(old)).toEqual(['first', 'second', 'live']);
    expect(await post(old)).toMatchObject({ archived: false, historyLoaded: true });
  });

  it('keeps the search text on the first message: edited, then deleted on Discord', async () => {
    const { e, guides, post, events } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally at 20:00' });
    await e.linkForum(guides.id);
    const first = e.gw.messages.get(bear);
    if (!first) throw new Error('no first message');
    first.payload = { content: 'Rally at 21:00', allowedMentions: { parse: [] } };
    events.length = 0;
    await e.bridge.inbox.updated(e.gw.chatOf(bear));
    expect((await post(bear))?.searchText).toBe('bear trap\nrally at 21:00');
    expect(events).toContainEqual({ kind: 'forum', forumId: guides.id });
    await e.bridge.inbox.deleted(bear, [bear]);
    expect((await post(bear))?.searchText).toBe('bear trap\n');
  });
});

describe('the reading of the forums', () => {
  it('reads only the archived posts since the last reading, and links what is missing', async () => {
    const { e, guides, post } = await setup();
    const t0 = e.clock.now.getTime();
    for (const [title, m] of [
      ['A', 0],
      ['B', 1],
      ['C', 2],
    ] as const) {
      e.post(guides.id, title, { archived: true, archivedAt: new Date(t0 + m * MINUTE) });
    }
    e.clock.now = new Date(t0 + 10 * MINUTE);
    await e.linkForum(guides.id);
    e.gw.archivedPage = 1;
    await e.bridge.forumSync.sync('full');
    const archived = vi.spyOn(e.gw, 'listArchivedPosts');
    e.clock.now = new Date(t0 + 20 * MINUTE);
    const d = e.post(guides.id, 'D', { archived: true });
    await e.bridge.forumSync.sync('recent');
    // D, then C: archived before the last reading, so the rest is known.
    expect(archived).toHaveBeenCalledTimes(2);
    expect((await post(d))?.title).toBe('D');
  });

  it('joins an active post whose join failed when it was linked, at the next reading', async () => {
    const { e, guides, post } = await setup();
    const a = e.post(guides.id, 'A');
    e.gw.failOn = 'joinThread';
    await e.linkForum(guides.id);
    expect(await post(a)).not.toBeNull();
    expect(e.gw.joined.has(a)).toBe(false);
    await e.bridge.forumSync.sync('recent');
    expect(e.gw.joined.has(a)).toBe(true);
    e.gw.joined.delete(a);
    await e.bridge.forumSync.sync('full');
    expect(e.gw.joined.has(a)).toBe(true);
  });

  it('does not join again an active post the bot is already in', async () => {
    const { e, guides } = await setup();
    const a = e.post(guides.id, 'A');
    await e.linkForum(guides.id);
    expect(e.gw.joined.has(a)).toBe(true);
    const join = vi.spyOn(e.gw, 'joinThread');
    await e.bridge.forumSync.sync('recent');
    await e.bridge.forumSync.sync('full');
    expect(join).not.toHaveBeenCalled();
  });

  it('does not try to join an archived post', async () => {
    const { e, guides, post } = await setup();
    const a = e.post(guides.id, 'A', { archived: true, archivedAt: e.clock.now });
    await e.linkForum(guides.id);
    await e.bridge.forumSync.sync('full');
    expect(await post(a)).not.toBeNull();
    const join = vi.spyOn(e.gw, 'joinThread');
    await e.bridge.forumSync.sync('full');
    expect(join).not.toHaveBeenCalled();
    expect(e.gw.joined.has(a)).toBe(false);
  });

  it('at the start, takes a known post away only when Discord says it is gone', async () => {
    const { e, guides, post } = await setup();
    const a = e.post(guides.id, 'A');
    const b = e.post(guides.id, 'B');
    await e.linkForum(guides.id);
    // A was deleted while the bot was off; B is there, but the list of the active threads misses it this time.
    e.gw.posts.delete(a);
    const list = e.gw.listActiveThreads.bind(e.gw);
    vi.spyOn(e.gw, 'listActiveThreads').mockImplementation(async () =>
      (await list()).filter((p) => p.id !== b),
    );
    await e.bridge.forumSync.sync('full');
    expect(await post(a)).toBeNull();
    expect(e.bridge.linked.has(a)).toBe(false);
    expect(await post(b)).not.toBeNull();
  });

  it('changes nothing when Discord does not answer, and reads the whole forum the next time', async () => {
    const { e, guides, post } = await setup();
    await e.linkForum(guides.id);
    const a = e.post(guides.id, 'A');
    e.gw.failOn = 'listArchivedPosts';
    await e.bridge.forumSync.sync('recent');
    expect(await post(a)).toBeNull();
    await e.bridge.forumSync.sync('recent');
    expect(await post(a)).not.toBeNull();
  });

  it('completes at the start the link of a forum that a stop cut short', async () => {
    const { e, guides, post } = await setup();
    e.post(guides.id, 'A');
    const b = e.post(guides.id, 'B');
    await e.linkForum(guides.id);
    // As if the bot had stopped before B.
    await e.bridge.repo.deleteChannel(b);
    e.bridge.linked.delete(b);
    await e.bridge.forumSync.sync('full');
    expect(await post(b)).not.toBeNull();
    expect(e.bridge.linked.has(b)).toBe(true);
  });

  it('leaves the archived posts, and those with their first message only, out of the catch-up of a start', async () => {
    const { e, guides } = await setup();
    const active = e.post(guides.id, 'Active', { content: 'a' });
    const old = e.post(guides.id, 'Old', { content: 'o' });
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    const after = vi.spyOn(e.gw, 'messagesAfter');
    await e.bridge.inbox.catchUp();
    const read = after.mock.calls.map(([channelId]) => channelId);
    expect(read).toContain(active);
    expect(read).not.toContain(old);
    expect(read).not.toContain(guides.id);
  });
});
