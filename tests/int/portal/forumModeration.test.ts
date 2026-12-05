import { DiscordAPIError } from 'discord.js';
import { like } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog } from '../../../src/core/db/schema.ts';
import type {
  CreatedPost,
  PortalForum,
  PortalForumPostDetail,
  PortalForumPostPage,
} from '../../../src/modules/portal/api/types.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/**
 * #town linked (the members of ELM make posts, the R4 moderate), with Events, Heroes and the moderated Staff; Sasha (R2)
 * made "Bear Trap" from the portal, Vik made "Crazy Joe" on Discord; Olga is R4.
 */
async function setup() {
  const e = await forumEnv(db, { messagesPerTenSeconds: 100 });
  const town = await e.makeForum('town', { posts: true, moderators: true });
  const [eventsTag, heroesTag, staffTag] = await e.gw.setForumTags(town.id, [
    { id: town.tags.get('Events') ?? '', name: 'Events', moderated: false },
    { id: town.tags.get('Heroes') ?? '', name: 'Heroes', moderated: false },
    { name: 'Staff', moderated: true },
  ]);
  const events = eventsTag?.id ?? '';
  const heroes = heroesTag?.id ?? '';
  const staff = staffTag?.id ?? '';
  const joe = e.post(town.id, 'Crazy Joe', { content: 'Joe comes at 18:00' });
  await e.linkForum(town.id);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R4', '411111121');
  const cookie = await e.portalCookie(sasha.id);
  const olgaCookie = await e.portalCookie(olga.id);
  const made = await e.portalSend(
    'POST',
    `/api/portal/forums/${town.id}/posts`,
    { title: 'Bear Trap', tags: [events], content: 'Rally at 20:00' },
    cookie,
  );
  expect(made.status).toBe(201);
  const { postId: bear } = (await made.json()) as CreatedPost;
  const patch = (postId: string, body: unknown, c = cookie) =>
    e.portalSend('PATCH', `/api/portal/forums/${town.id}/posts/${postId}`, body, c);
  const remove = (postId: string, c = cookie) =>
    e.portalSend('DELETE', `/api/portal/forums/${town.id}/posts/${postId}`, {}, c);
  const detail = async (postId: string, c = cookie) =>
    (await (
      await e.portalGet(`/api/portal/forums/${town.id}/posts/${postId}`, c)
    ).json()) as PortalForumPostDetail;
  const audits = async () =>
    (
      await db
        .select()
        .from(auditLog)
        .where(like(auditLog.action, 'portal.forum.post.%'))
        .orderBy(auditLog.id)
    ).map((a) => ({
      action: a.action,
      target: a.target,
      details: a.details,
    }));
  const errorOf = async (res: Response) => ((await res.json()) as { error: { key?: string } }).error;
  return {
    e,
    town,
    events,
    heroes,
    staff,
    joe,
    bear,
    sasha,
    olga,
    cookie,
    olgaCookie,
    patch,
    remove,
    detail,
    audits,
    errorOf,
  };
}

describe('PATCH /api/portal/forums/:id/posts/:postId', () => {
  it('lets the author change the title and the tags and close and open the post, Discord first, without an audit', async () => {
    const { e, bear, heroes, patch, detail, audits } = await setup();
    expect((await patch(bear, { title: 'Bear Trap 2', tags: [heroes] })).status).toBe(204);
    expect(await e.gw.getPost(bear)).toMatchObject({ title: 'Bear Trap 2', tagIds: [heroes] });
    expect((await detail(bear)).post).toMatchObject({ title: 'Bear Trap 2', tags: ['Heroes'] });
    expect((await patch(bear, { archived: true })).status).toBe(204);
    expect((await e.gw.getPost(bear))?.archived).toBe(true);
    expect((await detail(bear)).post.archived).toBe(true);
    expect((await patch(bear, { archived: false })).status).toBe(204);
    expect((await detail(bear)).post.archived).toBe(false);
    expect(await audits()).toEqual([]);
  });

  it('keeps the moderated tags of a post when its author changes the others, and refuses one they would add', async () => {
    const { e, bear, events, heroes, staff, patch, olgaCookie, errorOf } = await setup();
    const refused = await patch(bear, { tags: [events, staff] });
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).key).toBe('forums.tagUnknown');
    expect((await patch(bear, { tags: [events, staff] }, olgaCookie)).status).toBe(204);
    expect((await patch(bear, { tags: [heroes] })).status).toBe(204);
    expect((await e.gw.getPost(bear))?.tagIds).toEqual([heroes, staff]);
  });

  it('refuses a person who is not the author, a pin or a lock without Manage Threads, and a locked post to its author', async () => {
    const { joe, bear, patch, olgaCookie } = await setup();
    expect((await patch(joe, { title: 'Mine now' })).status).toBe(403);
    expect((await patch(bear, { pinned: true })).status).toBe(403);
    expect((await patch(bear, { locked: true }, olgaCookie)).status).toBe(204);
    expect((await patch(bear, { title: 'Still mine?' })).status).toBe(403);
    expect((await patch(bear, { archived: true })).status).toBe(403);
  });

  it('lets a moderator pin, lock, close and edit any post, each with its row in the audit', async () => {
    const { e, town, joe, bear, patch, olgaCookie, audits } = await setup();
    expect((await patch(joe, { pinned: true }, olgaCookie)).status).toBe(204);
    expect((await patch(joe, { locked: true }, olgaCookie)).status).toBe(204);
    expect((await patch(joe, { archived: true }, olgaCookie)).status).toBe(204);
    expect((await patch(bear, { title: 'Bear Trap (event)' }, olgaCookie)).status).toBe(204);
    expect(await e.gw.getPost(joe)).toMatchObject({ pinned: true, locked: true, archived: true });
    const forum = `<#${town.id}>`;
    expect(await audits()).toEqual([
      {
        action: 'portal.forum.post.pin',
        target: `<#${joe}>`,
        details: { forum, title: 'Crazy Joe', via: 'portal' },
      },
      {
        action: 'portal.forum.post.lock',
        target: `<#${joe}>`,
        details: { forum, title: 'Crazy Joe', via: 'portal' },
      },
      {
        action: 'portal.forum.post.close',
        target: `<#${joe}>`,
        details: { forum, title: 'Crazy Joe', via: 'portal' },
      },
      {
        action: 'portal.forum.post.edit',
        target: `<#${bear}>`,
        details: { forum, title: 'Bear Trap', via: 'portal' },
      },
    ]);
  });

  it('audits a moderator who changes their own locked post, and not their own open one', async () => {
    const { e, town, events, olgaCookie, patch, audits } = await setup();
    const made = await e.portalSend(
      'POST',
      `/api/portal/forums/${town.id}/posts`,
      { title: 'Rules', tags: [events], content: 'Be kind' },
      olgaCookie,
    );
    const { postId } = (await made.json()) as CreatedPost;
    expect((await patch(postId, { title: 'Rules v2' }, olgaCookie)).status).toBe(204);
    expect(await audits()).toEqual([]);
    expect((await patch(postId, { locked: true }, olgaCookie)).status).toBe(204);
    expect((await patch(postId, { title: 'Rules v3' }, olgaCookie)).status).toBe(204);
    expect((await audits()).map((a) => a.action)).toEqual([
      'portal.forum.post.lock',
      'portal.forum.post.edit',
    ]);
  });

  it('pins one post at a time: the post pinned before is unpinned', async () => {
    const { e, town, joe, bear, patch, olgaCookie, cookie } = await setup();
    expect((await patch(joe, { pinned: true }, olgaCookie)).status).toBe(204);
    expect((await patch(bear, { pinned: true }, olgaCookie)).status).toBe(204);
    expect((await e.gw.getPost(joe))?.pinned).toBe(false);
    const page = (await (
      await e.portalGet(`/api/portal/forums/${town.id}/posts`, cookie)
    ).json()) as PortalForumPostPage;
    expect(page.pinned?.id).toBe(bear);
  });

  it('says when Discord refuses a change, and the portal stays as it was', async () => {
    const { e, bear, patch, detail, errorOf } = await setup();
    vi.spyOn(e.gw, 'updatePost').mockRejectedValueOnce(
      new DiscordAPIError(
        { code: 50013, message: 'Missing Permissions' },
        50013,
        403,
        'PATCH',
        'channels',
        {},
      ),
    );
    const res = await patch(bear, { title: 'Nope' });
    expect(res.status).toBe(422);
    expect((await errorOf(res)).key).toBe('forums.refused');
    expect((await detail(bear)).post.title).toBe('Bear Trap');
  });

  it('answers 404 for a post of another forum or none, and 400 for an empty change', async () => {
    const { e, bear, patch, cookie } = await setup();
    const other = await e.makeForum('other', { posts: true });
    await e.linkForum(other.id);
    const elsewhere = await e.portalSend(
      'PATCH',
      `/api/portal/forums/${other.id}/posts/${bear}`,
      { archived: true },
      cookie,
    );
    expect(elsewhere.status).toBe(404);
    expect((await patch('999999999999999999', { archived: true })).status).toBe(404);
    expect((await patch(bear, {})).status).toBe(400);
  });
});

describe('DELETE /api/portal/forums/:id/posts/:postId', () => {
  it('lets only a moderator delete a post, on Discord and in the portal, with the audit', async () => {
    const { e, town, bear, remove, olgaCookie, audits, cookie } = await setup();
    expect((await remove(bear)).status).toBe(403);
    expect((await remove(bear, olgaCookie)).status).toBe(204);
    expect(await e.gw.getPost(bear)).toBeNull();
    expect((await e.portalGet(`/api/portal/forums/${town.id}/posts/${bear}`, cookie)).status).toBe(404);
    expect(await audits()).toEqual([
      {
        action: 'portal.forum.post.delete',
        target: `<#${bear}>`,
        details: { forum: `<#${town.id}>`, title: 'Bear Trap', via: 'portal' },
      },
    ]);
  });
});

describe('PUT /api/portal/channels/:id/follow', () => {
  it('follows a post or a forum the person sees, and nothing else', async () => {
    const { e, town, joe, cookie } = await setup();
    const follow = (id: string, followed: boolean) =>
      e.portalSend('PUT', `/api/portal/channels/${id}/follow`, { followed }, cookie);
    expect((await follow(joe, true)).status).toBe(204);
    expect((await follow(town.id, true)).status).toBe(204);
    const page = (await (
      await e.portalGet(`/api/portal/forums/${town.id}/posts`, cookie)
    ).json()) as PortalForumPostPage;
    expect(page.posts.find((p) => p.id === joe)?.followed).toBe(true);
    const forum = (await (await e.portalGet(`/api/portal/forums/${town.id}`, cookie)).json()) as PortalForum;
    expect(forum.followed).toBe(true);
    expect((await follow(joe, false)).status).toBe(204);
    expect((await follow(e.idOf('elm-chat'), true)).status).toBe(403);
    // A person of the other alliance does not see #town.
    const olga = await e.approved('olga2', 'R2', '411111129', e.oak);
    expect(
      (
        await e.portalSend(
          'PUT',
          `/api/portal/channels/${town.id}/follow`,
          { followed: true },
          await e.portalCookie(olga.id),
        )
      ).status,
    ).toBe(403);
  });
});
