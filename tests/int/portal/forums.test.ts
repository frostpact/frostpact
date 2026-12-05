import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PortalForum,
  PortalForumPostDetail,
  PortalForumPostPage,
  PortalMessagePage,
} from '../../../src/modules/portal/api/types.ts';
import { HISTORY_RETRY_MS } from '../../../src/modules/bridge/links.ts';
import { testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const MINUTE = 60_000;

/** #guides (the members of ELM read) and #help (they answer); Sasha, R2 of ELM without Discord, reads them. */
async function setup() {
  const e = await forumEnv(db);
  const guides = await e.makeForum('guides');
  const help = await e.makeForum('help', { replies: true });
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const getJson = async <T>(path: string, c = cookie): Promise<T> => {
    const res = await e.portalGet(path, c);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  const list = (forumId: string, query = '') =>
    getJson<PortalForumPostPage>(`/api/portal/forums/${forumId}/posts${query}`);
  const events = guides.tags.get('Events') ?? '';
  const heroes = guides.tags.get('Heroes') ?? '';
  return { e, sasha, guides, help, cookie, getJson, list, events, heroes };
}

describe('GET /api/portal/forums/:id', () => {
  it('gives the forum with its settings, the mute and what the person can do', async () => {
    const { e, guides, help, getJson, events, heroes } = await setup();
    e.gw.forumSettings.set(guides.id, {
      guidelines: 'Read **first**',
      requireTag: true,
      postSlowmode: 600,
      replySlowmode: 30,
      sortOrder: 'created',
      layout: 'gallery',
      emojis: { [events]: '🐻' },
    });
    await e.linkForum(guides.id);
    await e.linkForum(help.id);
    expect(await getJson<PortalForum>(`/api/portal/forums/${guides.id}`)).toEqual({
      id: guides.id,
      name: 'guides',
      type: 'forum',
      guidelines: 'Read **first**',
      tags: [
        { id: events, name: 'Events', emoji: '🐻', moderated: false },
        { id: heroes, name: 'Heroes', emoji: null, moderated: false },
      ],
      requireTag: true,
      slowmode: { post: 600, reply: 30 },
      defaultSort: 'created',
      defaultView: 'gallery',
      muted: false,
      followed: false,
      can: { read: true, write: false, createPost: false, attach: false, moderate: false },
    });
    expect((await getJson<PortalForum>(`/api/portal/forums/${help.id}`)).can).toEqual({
      read: true,
      write: true,
      createPost: false,
      attach: false,
      moderate: false,
    });
  });

  it('answers 404 alike for a forum the person does not see, #suggestions, a channel and a forum not linked', async () => {
    const { e, guides, cookie } = await setup();
    await e.linkForum(guides.id);
    const olga = await e.approved('olga', 'R2', '411111121', e.oak);
    const oc = await e.portalCookie(olga.id);
    const suggestions = (await e.setup.channelId('suggestions', null)) ?? '';
    const unlinked = await e.makeForum('unlinked');
    for (const [path, c] of [
      [`/api/portal/forums/${guides.id}`, oc],
      [`/api/portal/forums/${guides.id}/posts`, oc],
      [`/api/portal/forums/${suggestions}`, cookie],
      [`/api/portal/forums/${e.idOf('general')}`, cookie],
      [`/api/portal/forums/${unlinked.id}`, cookie],
    ] as const) {
      expect((await e.portalGet(path, c)).status).toBe(404);
    }
  });

  it('says who creates posts, with images, and who moderates, and what the person follows', async () => {
    const { e, sasha, getJson } = await setup();
    const town = await e.makeForum('town', { posts: true, moderators: true });
    await e.linkForum(town.id);
    expect((await getJson<PortalForum>(`/api/portal/forums/${town.id}`)).can).toEqual({
      read: true,
      write: true,
      createPost: true,
      attach: true,
      moderate: false,
    });
    const olga = await e.approved('olga', 'R4', '411111121');
    const oc = await e.portalCookie(olga.id);
    expect((await getJson<PortalForum>(`/api/portal/forums/${town.id}`, oc)).can.moderate).toBe(true);
    await e.bridge.repo.follows.set(sasha.id, town.id, true);
    expect((await getJson<PortalForum>(`/api/portal/forums/${town.id}`)).followed).toBe(true);
  });
});

describe('GET /api/portal/forums/:id/posts', () => {
  it('puts the pinned post on top of the first page only, and the others by activity, page after page', async () => {
    const { e, guides, list } = await setup();
    const t0 = e.clock.now.getTime();
    const at = (minutes: number) => (e.clock.now = new Date(t0 + minutes * MINUTE));
    at(0);
    const a = e.post(guides.id, 'A', { content: 'a' });
    at(1);
    e.post(guides.id, 'B', { content: 'b' });
    at(2);
    e.post(guides.id, 'C', { content: 'c' });
    at(3);
    e.post(guides.id, 'Pinned', { content: 'p', pinned: true });
    at(4);
    e.gw.addChatMessage(a, PERSONAS.vik.id, 'A is active again');
    await e.linkForum(guides.id);
    const first = await list(guides.id, '?limit=2');
    expect(first.pinned?.title).toBe('Pinned');
    expect(first.posts.map((p) => p.title)).toEqual(['A', 'C']);
    expect(first.posts[0]?.lastActivityAt).toBe(new Date(t0 + 4 * MINUTE).toISOString());
    expect(first.nextCursor).not.toBeNull();
    const second = await list(guides.id, `?limit=2&cursor=${first.nextCursor}`);
    expect(second.pinned).toBeNull();
    expect(second.posts.map((p) => p.title)).toEqual(['B']);
    expect(second.nextCursor).toBeNull();
    const created = await list(guides.id, '?sort=created');
    expect(created.posts.map((p) => p.title)).toEqual(['C', 'B', 'A']);
    expect(created.posts[0]?.createdAt).toBe(new Date(t0 + 2 * MINUTE).toISOString());
  });

  it('follows the order of the forum when none is asked', async () => {
    const { e, guides, list } = await setup();
    const t0 = e.clock.now.getTime();
    const old = e.post(guides.id, 'Old', { content: 'o' });
    e.clock.now = new Date(t0 + MINUTE);
    e.post(guides.id, 'New', { content: 'n' });
    e.clock.now = new Date(t0 + 2 * MINUTE);
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'still here');
    await e.linkForum(guides.id);
    expect((await list(guides.id)).posts.map((p) => p.title)).toEqual(['Old', 'New']);
    e.gw.forumSettings.set(guides.id, { sortOrder: 'created' });
    expect((await list(guides.id)).posts.map((p) => p.title)).toEqual(['New', 'Old']);
  });

  it('filters by tags (any of them) and searches the title and the first message without case or accents', async () => {
    const { e, guides, list, events, heroes } = await setup();
    e.post(guides.id, 'Bear Trap', { content: 'Rally at the trap', tagIds: [events], pinned: true });
    e.post(guides.id, 'Héro Skills', { content: 'Every skill', tagIds: [heroes] });
    const both = e.post(guides.id, 'Joiners', { content: 'Who joins the BEAR', tagIds: [events, heroes] });
    e.post(guides.id, 'Untagged', { content: 'Nothing' });
    await e.linkForum(guides.id);
    const titles = async (query: string) => {
      const page = await list(guides.id, query);
      return [...(page.pinned ? [page.pinned] : []), ...page.posts].map((p) => p.title).sort();
    };
    expect(await titles(`?tags=${heroes}`)).toEqual(['Héro Skills', 'Joiners']);
    expect(await titles(`?tags=${events},${heroes}`)).toEqual(['Bear Trap', 'Héro Skills', 'Joiners']);
    expect(await titles('?q=HERO')).toEqual(['Héro Skills']);
    expect(await titles('?q=bear')).toEqual(['Bear Trap', 'Joiners']);
    expect(await titles(`?q=bear&tags=${heroes}`)).toEqual(['Joiners']);
    expect(await titles('?q=%25')).toEqual([]);
    expect((await list(guides.id, `?tags=${heroes}`)).pinned).toBeNull();
    const joiners = (await list(guides.id, `?tags=${heroes}`)).posts.find((p) => p.id === both);
    expect(joiners?.tags).toEqual(['Events', 'Heroes']);
  });

  it('describes a post: author, dates, state, tags, counts, excerpt and image', async () => {
    const { e, guides, list, events } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', {
      content: '**Rally** at the trap',
      tagIds: [events],
      chat: {
        attachments: [
          {
            id: '1100000000000000001',
            name: 'map.png',
            size: 10,
            contentType: 'image/png',
            width: 1,
            height: 1,
            url: 'https://cdn.discordapp.com/attachments/1/1100000000000000001/map.png',
            description: null,
          },
        ],
        embeds: [],
        reactions: [],
        mentions: [],
      },
    });
    e.gw.addChatMessage(bear, PERSONAS.vik.id, 'Bring heroes, @Sasha');
    await e.linkForum(guides.id);
    const first = await e.bridge.repo.byDiscordId(bear);
    const now = e.clock.now.toISOString();
    expect((await list(guides.id)).posts).toEqual([
      {
        id: bear,
        title: 'Bear Trap',
        author: { id: testIdentity(PERSONAS.vik.id), name: 'Vik' },
        createdAt: now,
        lastActivityAt: now,
        pinned: false,
        archived: false,
        locked: false,
        tags: ['Events'],
        // The history the link loaded counts as read.
        unread: 0,
        mentions: 0,
        excerpt: 'Rally at the trap',
        image: `/media/a/${first?.id}/1100000000000000001`,
        followed: false,
        muted: false,
      },
    ]);
    // Vik left the server: a former member.
    e.gw.members.delete(PERSONAS.vik.id);
    expect((await list(guides.id)).posts[0]?.author).toEqual({
      id: testIdentity(PERSONAS.vik.id),
      name: null,
    });
  });

  it('refuses a cursor it did not write and a query out of bounds', async () => {
    const { e, guides, cookie } = await setup();
    await e.linkForum(guides.id);
    for (const query of [
      '?cursor=abc',
      '?cursor=253402300800000.1',
      '?q=%00',
      '?q=a%01b',
      '?limit=51',
      '?sort=newest',
      '?tags=a,b',
      `?q=${'x'.repeat(101)}`,
    ]) {
      expect((await e.portalGet(`/api/portal/forums/${guides.id}/posts${query}`, cookie)).status).toBe(400);
    }
  });

  it('marks the posts the person follows and those they muted', async () => {
    const { e, sasha, guides, list } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    const joe = e.post(guides.id, 'Crazy Joe', { content: 'Joe' });
    await e.linkForum(guides.id);
    await e.bridge.repo.follows.set(sasha.id, bear, true);
    await e.bridge.repo.setMuted(sasha.id, joe, true);
    const posts = (await list(guides.id)).posts;
    expect(posts.find((p) => p.id === bear)).toMatchObject({ followed: true, muted: false });
    expect(posts.find((p) => p.id === joe)).toMatchObject({ followed: false, muted: true });
  });
});

describe('GET /api/portal/forums/:id/posts/:postId', () => {
  it('opens a post as a conversation named after its title; 404 for a post of another forum or none', async () => {
    const { e, guides, help, cookie, getJson } = await setup();
    const bear = e.post(guides.id, 'Bear Trap', { content: 'Rally' });
    const join = e.post(help.id, 'How do I join?', { content: 'Where?' });
    await e.linkForum(guides.id);
    await e.linkForum(help.id);
    expect(
      await getJson<PortalForumPostDetail>(`/api/portal/forums/${guides.id}/posts/${bear}`),
    ).toMatchObject({
      post: { id: bear, title: 'Bear Trap' },
      place: {
        id: bear,
        name: 'Bear Trap',
        kind: 'forum',
        forumType: null,
        can: { view: true, write: false },
      },
      historyFailed: false,
    });
    expect((await e.portalGet(`/api/portal/forums/${guides.id}/posts/${join}`, cookie)).status).toBe(404);
    expect(
      (await e.portalGet(`/api/portal/forums/${guides.id}/posts/1300000000000000099`, cookie)).status,
    ).toBe(404);
  });

  it('loads the older messages of an archived post when it is opened, and says when it cannot', async () => {
    const { e, guides, getJson } = await setup();
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    const messages = async () =>
      (await getJson<PortalMessagePage>(`/api/portal/channels/${old}/messages`)).messages.map(
        (m) => m.content,
      );
    e.gw.failOn = 'latestMessages';
    const failed = await getJson<PortalForumPostDetail>(`/api/portal/forums/${guides.id}/posts/${old}`);
    expect(failed.historyFailed).toBe(true);
    expect(failed.post.archived).toBe(true);
    expect(await messages()).toEqual(['first']);
    e.clock.now = new Date(e.clock.now.getTime() + HISTORY_RETRY_MS);
    const loaded = await getJson<PortalForumPostDetail>(`/api/portal/forums/${guides.id}/posts/${old}`);
    expect(loaded.historyFailed).toBe(false);
    expect(await messages()).toEqual(['first', 'second']);
  });

  it('asks Discord again for a failed history only after a minute, and answers historyFailed meanwhile', async () => {
    const { e, guides, getJson } = await setup();
    const old = e.post(guides.id, 'Old', { content: 'first' });
    e.gw.addChatMessage(old, PERSONAS.vik.id, 'second');
    e.gw.archivePost(old);
    await e.linkForum(guides.id);
    const latest = vi.spyOn(e.gw, 'latestMessages');
    const open = () => getJson<PortalForumPostDetail>(`/api/portal/forums/${guides.id}/posts/${old}`);
    e.gw.failOn = 'latestMessages';
    expect((await open()).historyFailed).toBe(true);
    expect(latest).toHaveBeenCalledTimes(1);
    // Discord would answer now, but the page waits.
    e.gw.failOn = null;
    e.clock.now = new Date(e.clock.now.getTime() + 30_000);
    expect((await open()).historyFailed).toBe(true);
    expect(latest).toHaveBeenCalledTimes(1);
    e.clock.now = new Date(e.clock.now.getTime() + 31_000);
    expect((await open()).historyFailed).toBe(false);
    expect(latest).toHaveBeenCalledTimes(2);
    expect((await open()).historyFailed).toBe(false);
    expect(latest).toHaveBeenCalledTimes(2);
  });

  it('says what the person may do to the post: its author edits, a moderator moderates, a locked post is theirs only', async () => {
    const { e, sasha, getJson } = await setup();
    const town = await e.makeForum('town', { posts: true, moderators: true });
    const bear = e.post(town.id, 'Bear Trap', { content: 'Rally' });
    await e.linkForum(town.id);
    const path = `/api/portal/forums/${town.id}/posts/${bear}`;
    expect((await getJson<PortalForumPostDetail>(path)).can).toEqual({ edit: false, moderate: false });
    // Vik made it on Discord: with his account he is its author.
    const vik = await e.approvedPersona('vik', 'R2', '411111122');
    const vc = await e.portalCookie(vik);
    // (Only `edit`: what the R5 role of Vik may do on the whole server is not this test's.)
    expect((await getJson<PortalForumPostDetail>(path, vc)).can.edit).toBe(true);
    // Made from the portal by Sasha: hers, and no longer Vik's.
    await e.bridge.repo.forumPosts.setOwner(bear, sasha.id);
    expect((await getJson<PortalForumPostDetail>(path)).can).toEqual({ edit: true, moderate: false });
    expect((await getJson<PortalForumPostDetail>(path, vc)).can.edit).toBe(false);
    await e.bridge.repo.forumPosts.setLocked(bear);
    expect((await getJson<PortalForumPostDetail>(path)).can).toEqual({ edit: false, moderate: false });
    const olga = await e.approved('olga', 'R4', '411111121');
    const oc = await e.portalCookie(olga.id);
    expect((await getJson<PortalForumPostDetail>(path, oc)).can).toEqual({ edit: true, moderate: true });
  });
});
