import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, bridgeMessages, forumPosts, portalChannels } from '../../../src/core/db/schema.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import { bridgeStrings } from '../../../src/modules/bridge/strings.ts';
import { testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;

async function setup() {
  const e = await forumEnv(db);
  const guides = await e.makeForum('guides');
  const events: LiveEvent[] = [];
  e.live.subscribe((event) => void events.push(event));
  /** The rows of the forum and of its posts in portal_channels. */
  const forumRows = async (forumId: string) =>
    (await db.select().from(portalChannels)).filter((r) => r.channelId === forumId || r.parentId === forumId);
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
  const hooksIn = (channelId: string) => [...e.gw.webhooks.values()].filter((w) => w.channelId === channelId);
  /** joinThread waits until `release` is called. */
  const holdJoins = () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const join = e.gw.joinThread.bind(e.gw);
    const joined: string[] = [];
    vi.spyOn(e.gw, 'joinThread').mockImplementation(async (id) => {
      joined.push(id);
      await gate;
      return join(id);
    });
    return { release: () => release(), joined };
  };
  return { e, guides, events, forumRows, post, messagesOf, hooksIn, holdJoins };
}

describe('linking a forum from the panel', () => {
  it('answers at once with the number of posts, then links each post with the webhook of the forum', async () => {
    const { e, guides, events, forumRows, post, messagesOf, hooksIn } = await setup();
    const old = e.post(guides.id, 'Battle Mechanics', { content: 'How a battle works' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'Troops first');
    e.gw.archivePost(old);
    const bear = e.post(guides.id, 'Bear Trap', {
      content: 'Rally at the trap',
      tagIds: [guides.tags.get('Events') ?? ''],
      pinned: true,
    });
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'Bring heroes');
    const root = await e.root();

    expect(await e.bridge.links.link(root, guides.id)).toEqual({ kind: 'forum', posts: 2 });
    await e.bridge.links.idle();

    const rows = await forumRows(guides.id);
    const forum = rows.find((r) => r.channelId === guides.id);
    expect(forum).toMatchObject({ kind: 'forum', parentId: null, linkedBy: root.identityId });
    for (const id of [old, bear]) {
      expect(rows.find((r) => r.channelId === id)).toMatchObject({
        kind: 'forum',
        parentId: guides.id,
        webhookId: forum?.webhookId,
        linkedBy: null,
      });
    }
    // One webhook, the forum's: its posts share it.
    expect(hooksIn(guides.id)).toHaveLength(1);
    expect(await post(bear)).toMatchObject({
      forumId: guides.id,
      title: 'Bear Trap',
      ownerDiscordId: PERSONAS.vik.id,
      ownerIdentityId: testIdentity(PERSONAS.vik.id),
      pinned: true,
      archived: false,
      historyLoaded: true,
      tagIds: [guides.tags.get('Events')],
      searchText: 'bear trap\nrally at the trap',
    });
    expect(await post(old)).toMatchObject({ archived: true, historyLoaded: false });
    expect((await post(old))?.archivedAt).not.toBeNull();
    expect(await messagesOf(bear)).toEqual(['Rally at the trap', 'Bring heroes']);
    expect(await messagesOf(old)).toEqual(['How a battle works']);
    // The bot joins the active post only: Discord refuses to join an archived one.
    expect([...e.gw.joined]).toEqual([bear]);
    expect(e.bridge.linked.place(bear)).toEqual({ kind: 'forum', parentId: guides.id });
    expect(events).toContainEqual({ kind: 'forum', forumId: guides.id });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.link'));
    expect(audit).toMatchObject({ target: `<#${guides.id}>`, details: { forum: true, posts: 2 } });
  });

  it('links the newest posts first and says how far it is', async () => {
    const { e, guides, holdJoins } = await setup();
    const first = e.post(guides.id, 'First');
    e.clock.now = new Date(e.clock.now.getTime() + HOUR);
    const second = e.post(guides.id, 'Second');
    const { release, joined } = holdJoins();
    await e.bridge.links.link(await e.root(), guides.id);
    expect(e.bridge.links.forumProgress(guides.id)).toEqual({ done: 0, total: 2 });
    release();
    await e.bridge.links.idle();
    expect(joined).toEqual([second, first]);
    expect(e.bridge.links.forumProgress(guides.id)).toBeNull();
  });

  it('refuses the forum of the suggestions with its own text, and makes no webhook', async () => {
    const { e, hooksIn } = await setup();
    const suggestions = (await e.setup.channelId('suggestions', null)) ?? '';
    await expect(e.bridge.links.link(await e.root(), suggestions)).rejects.toThrow(
      bridgeStrings.suggestionsForum,
    );
    expect(hooksIn(suggestions)).toEqual([]);
  });

  it('does not link a forum whose posts Discord does not list: no row, no webhook, a text to try again', async () => {
    const { e, guides, forumRows, hooksIn } = await setup();
    e.post(guides.id, 'Bear Trap');
    e.gw.failOn = 'listActiveThreads';
    await expect(e.bridge.links.link(await e.root(), guides.id)).rejects.toThrow(
      bridgeStrings.forumListFailed,
    );
    expect(await forumRows(guides.id)).toEqual([]);
    expect(hooksIn(guides.id)).toEqual([]);
    expect(e.bridge.linked.has(guides.id)).toBe(false);
  });

  it('leaves out a post that fails, links the others and tells #bot-log at the end', async () => {
    const { e, guides, forumRows } = await setup();
    e.post(guides.id, 'A');
    e.post(guides.id, 'B');
    // The owner of the first post to link cannot be looked up: that post fails, the other links.
    const lookup = e.identities.byDiscord.bind(e.identities);
    let failed = false;
    vi.spyOn(e.identities, 'byDiscord').mockImplementation(async (id) => {
      if (id === PERSONAS.vik.id && !failed) {
        failed = true;
        throw new Error('simulated lookup failure');
      }
      return lookup(id);
    });
    await e.linkForum(guides.id);
    expect(await forumRows(guides.id)).toHaveLength(2);
    expect(e.posted).toContain(bridgeStrings.postsNotLoaded(guides.id, 2, 1));
  });

  it('links a post whose bot cannot join it: the join failure is a warning', async () => {
    const { e, guides, forumRows } = await setup();
    const a = e.post(guides.id, 'A');
    e.gw.failOn = 'joinThread';
    await e.linkForum(guides.id);
    expect((await forumRows(guides.id)).map((r) => r.channelId).sort()).toEqual([guides.id, a].sort());
    expect(e.posted).not.toContain(bridgeStrings.postsNotLoaded(guides.id, 1, 1));
  });

  it('loads the messages of an archived post once, when asked', async () => {
    const { e, guides, post, messagesOf } = await setup();
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    const latest = vi.spyOn(e.gw, 'latestMessages');
    expect(await e.bridge.links.loadHistory(old)).toBe(true);
    expect(await e.bridge.links.loadHistory(old)).toBe(true);
    expect(latest).toHaveBeenCalledOnce();
    expect(await messagesOf(old)).toEqual(['first', 'second']);
    expect((await post(old))?.historyLoaded).toBe(true);
  });

  it('publishes no chat event for the history it loads, only for a message that came after the link', async () => {
    const { e, guides, events } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'Bring heroes');
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    expect(events.filter((x) => x.kind === 'chat')).toEqual([]);
    expect(events).toContainEqual({ kind: 'forum', forumId: guides.id });
    // Written on Discord a minute after the link, in the archived post the bot does not hear: it comes with the
    // history.
    e.clock.now = new Date(e.clock.now.getTime() + 60_000);
    const laterId = e.gw.addChatMessage(old, PERSONAS.vik.id, 'later');
    expect(await e.bridge.links.loadHistory(old)).toBe(true);
    const later = await e.bridge.repo.byDiscordId(laterId);
    expect(later?.content).toBe('later');
    expect(events.filter((x) => x.kind === 'chat')).toEqual([
      { kind: 'chat', type: 'message', channelId: old, messageId: later?.id, onlyFor: null },
    ]);
  });

  it('says false when the messages of an archived post cannot be loaded, and keeps its first one', async () => {
    const { e, guides, post, messagesOf } = await setup();
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    e.gw.failOn = 'latestMessages';
    expect(await e.bridge.links.loadHistory(old)).toBe(false);
    expect((await post(old))?.historyLoaded).toBe(false);
    expect(await messagesOf(old)).toEqual(['first']);
  });

  it('unlinks a forum with its posts, their messages and its webhook', async () => {
    const { e, guides, forumRows, messagesOf, hooksIn } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    await e.linkForum(guides.id);
    expect(await e.bridge.links.unlink(await e.root(), guides.id)).toEqual({ unlinked: true, notes: [] });
    expect(await forumRows(guides.id)).toEqual([]);
    expect(await db.select().from(forumPosts)).toEqual([]);
    expect(await messagesOf(bear)).toEqual([]);
    expect(hooksIn(guides.id)).toEqual([]);
    expect(e.bridge.linked.has(bear)).toBe(false);
    expect(e.bridge.linked.has(guides.id)).toBe(false);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.unlink'));
    expect(audit).toMatchObject({ details: { webhookDeleted: true, posts: 1 } });
    // On Discord nothing else changes.
    expect(await e.gw.getPost(bear)).not.toBeNull();
  });

  it('stops loading when the forum is unlinked meanwhile, and leaves no post behind', async () => {
    const { e, guides, forumRows, holdJoins } = await setup();
    e.post(guides.id, 'A');
    e.post(guides.id, 'B');
    const { release, joined } = holdJoins();
    await e.bridge.links.link(await e.root(), guides.id);
    const unlinking = e.bridge.links.unlink(await e.root(), guides.id);
    release();
    await unlinking;
    await e.bridge.links.idle();
    expect(await forumRows(guides.id)).toEqual([]);
    expect(await db.select().from(forumPosts)).toEqual([]);
    // Cancelling is what stops the second post: only the one on its way was joined.
    expect(joined).toHaveLength(1);
    expect(e.posted.filter((p) => p.includes('not loaded'))).toEqual([]);
  });

  it('leaves no forum and no webhook behind when the forum is unlinked while a post of it is being linked', async () => {
    const { e, guides, forumRows, hooksIn } = await setup();
    await e.linkForum(guides.id);
    const bear = e.post(guides.id, 'Bear Trap');
    const info = await e.gw.getPost(bear);
    if (!info) throw new Error('no post');
    // The unlink lands right after the post has seen its forum, before it asks for the webhook of the forum.
    const channel = e.bridge.repo.channel.bind(e.bridge.repo);
    let unlinked = false;
    vi.spyOn(e.bridge.repo, 'channel').mockImplementation(async (id) => {
      const row = await channel(id);
      if (id === guides.id && row && !unlinked) {
        unlinked = true;
        await e.bridge.links.unlink(await e.root(), guides.id);
      }
      return row;
    });
    expect(await e.bridge.links.linkPost(guides.id, info)).toBe('failed');
    expect(unlinked).toBe(true);
    expect(await forumRows(guides.id)).toEqual([]);
    expect(hooksIn(guides.id)).toEqual([]);
    expect(e.bridge.linked.has(guides.id)).toBe(false);
    expect(e.bridge.linked.has(bear)).toBe(false);
  });

  it('says nothing in #bot-log of the posts it did not load when the load was cancelled', async () => {
    const { e, guides, holdJoins } = await setup();
    e.post(guides.id, 'A');
    const { release } = holdJoins();
    await e.bridge.links.link(await e.root(), guides.id);
    // The only post fails, and the load was cancelled meanwhile.
    vi.spyOn(e.bridge.repo.forumPosts, 'setHistoryLoaded').mockRejectedValue(new Error('db down'));
    const unlinking = e.bridge.links.unlink(await e.root(), guides.id);
    release();
    await unlinking;
    await e.bridge.links.idle();
    expect(e.posted.filter((p) => p.includes('not loaded'))).toEqual([]);
  });

  it('drops a forum deleted on Discord with its posts and tells #bot-log; a deleted post goes without a note', async () => {
    const { e, guides, events, forumRows } = await setup();
    const a = e.post(guides.id, 'A');
    e.post(guides.id, 'B');
    await e.linkForum(guides.id);
    const notes = e.posted.length;
    await e.bridge.links.dropDeleted(a);
    expect((await forumRows(guides.id)).map((r) => r.channelId)).not.toContain(a);
    expect(e.posted).toHaveLength(notes);
    expect(events.at(-1)).toEqual({ kind: 'forum', forumId: guides.id });
    await e.bridge.links.dropDeleted(guides.id);
    expect(await forumRows(guides.id)).toEqual([]);
    expect(e.posted).toContain(bridgeStrings.channelDeleted(guides.id));
    const unlinks = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.unlink'));
    expect(unlinks.map((u) => u.details)).toEqual([{ reason: 'deleted' }]);
  });

  it('drops at the start a forum deleted while the bot was off, with its posts', async () => {
    const { e, guides, forumRows } = await setup();
    const other = await e.makeForum('tips');
    e.post(guides.id, 'A');
    await e.linkForum(guides.id);
    await e.linkForum(other.id);
    e.gw.channels.delete(guides.id);
    e.posted.length = 0;
    expect(await e.bridge.links.dropMissing()).toEqual([guides.id]);
    expect(await forumRows(guides.id)).toEqual([]);
    expect(await forumRows(other.id)).toHaveLength(1);
    expect(e.posted).toContain(bridgeStrings.channelDeleted(guides.id));
  });

  it('counts the forums linked by an Admin in the share of missing channels at the start', async () => {
    const { e, guides, forumRows } = await setup();
    const other = await e.makeForum('tips');
    await e.linkForum(guides.id);
    await e.linkForum(other.id);
    e.gw.channels.delete(guides.id);
    e.gw.channels.delete(other.id);
    // Two of the five channels of the chat too: 4 of 7 places are missing, but 2 of 5 without the forums.
    const view = await e.gw.permissionView();
    for (const name of ['elm-chat', 'general']) {
      e.gw.channels.delete([...view.channels.values()].find((c) => c.name === name)?.id ?? '');
    }
    e.posted.length = 0;
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    expect(await forumRows(guides.id)).toHaveLength(1);
    expect(e.posted).toEqual([bridgeStrings.dropMissingTooMany(4, 7)]);
  });
});
