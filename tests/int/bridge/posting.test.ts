import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, portalUploads } from '../../../src/core/db/schema.ts';
import { webhookUsername } from '../../../src/modules/bridge/payload.ts';
import {
  PinFailedError,
  PostGoneError,
  PostNotCreatedError,
  type NewPost,
} from '../../../src/modules/bridge/posting.ts';
import { pngWithText } from '../../fixtures/images.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** #guides linked, with Events, Heroes and the moderated Staff; Sasha (R2 of ELM, no Discord) writes. */
async function setup() {
  const e = await forumEnv(db);
  const guides = await e.makeForum('guides', { replies: true });
  const [eventsTag, heroesTag, staffTag] = await e.gw.setForumTags(guides.id, [
    { id: guides.tags.get('Events') ?? '', name: 'Events', moderated: false },
    { id: guides.tags.get('Heroes') ?? '', name: 'Heroes', moderated: false },
    { name: 'Staff', moderated: true },
  ]);
  await e.linkForum(guides.id);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const events = eventsTag?.id ?? '';
  const heroes = heroesTag?.id ?? '';
  const staff = staffTag?.id ?? '';
  const post = (over: Partial<NewPost> = {}): NewPost => ({
    forumId: guides.id,
    authorIdentityId: sasha.id,
    title: 'Bear Trap',
    tagIds: [events],
    moderatedTagIds: [],
    content: 'Rally at 20:00',
    mentionedIdentityIds: [],
    uploadIds: [],
    username: webhookUsername('Sasha'),
    allowedMentions: { parse: [] },
    ...over,
  });
  return { e, guides, sasha, events, heroes, staff, post };
}

describe('ForumPosting.create', () => {
  it('makes the post with the webhook of the forum and keeps it in the portal as the post of the person', async () => {
    const { e, guides, sasha, events, post } = await setup();
    const { postId, tagsApplied, first } = await e.bridge.posting.create(post());
    expect(tagsApplied).toBe(true);
    expect(await e.gw.getPost(postId)).toMatchObject({
      forumId: guides.id,
      title: 'Bear Trap',
      tagIds: [events],
      archived: false,
    });
    expect(e.gw.joined.has(postId)).toBe(true);
    expect(await e.bridge.repo.forumPosts.get(postId)).toMatchObject({
      forumId: guides.id,
      title: 'Bear Trap',
      ownerIdentityId: sasha.id,
      ownerDiscordId: null,
      tagIds: [events],
      historyLoaded: true,
      searchText: 'bear trap\nrally at 20:00',
    });
    expect(first).toMatchObject({
      channelId: postId,
      discordMessageId: postId,
      authorIdentityId: sasha.id,
      viaPortal: true,
      status: 'sent',
      content: 'Rally at 20:00',
    });
    expect(await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, postId))).toHaveLength(
      1,
    );
    expect(await e.bridge.repo.follows.followed(sasha.id)).toEqual(new Set([postId]));
    expect((await e.gw.chatMessage(postId, postId))?.content).toBe('Rally at 20:00');
  });

  it('applies the moderated tags with the bot after, and says when it could not', async () => {
    const { e, events, staff, post } = await setup();
    const ok = await e.bridge.posting.create(post({ moderatedTagIds: [staff] }));
    expect(ok.tagsApplied).toBe(true);
    expect((await e.gw.getPost(ok.postId))?.tagIds).toEqual([events, staff]);
    expect((await e.bridge.repo.forumPosts.get(ok.postId))?.tagIds).toEqual([events, staff]);
    e.gw.failOn = 'updatePost';
    const ko = await e.bridge.posting.create(post({ title: 'Crazy Joe', moderatedTagIds: [staff] }));
    expect(ko.tagsApplied).toBe(false);
    expect((await e.gw.getPost(ko.postId))?.tagIds).toEqual([events]);
    expect((await e.bridge.repo.forumPosts.get(ko.postId))?.tagIds).toEqual([events]);
  });

  it('takes the post as the person’s when the event of Discord linked it first, with one first message', async () => {
    const { e, sasha, post } = await setup();
    const real = e.bridge.outbox.createPost.bind(e.bridge.outbox);
    vi.spyOn(e.bridge.outbox, 'createPost').mockImplementation(async (forum, payload) => {
      const sent = await real(forum, payload);
      const info = await e.gw.getPost(sent.channelId);
      if (!info) throw new Error('no post');
      await e.bridge.forumSync.created(info);
      return sent;
    });
    const { postId } = await e.bridge.posting.create(post());
    expect(await e.bridge.repo.forumPosts.get(postId)).toMatchObject({
      ownerIdentityId: sasha.id,
      ownerDiscordId: null,
    });
    const rows = await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, postId));
    expect(rows.map((r) => [r.discordMessageId, r.viaPortal, r.authorIdentityId])).toEqual([
      [postId, true, sasha.id],
    ]);
  });

  it('takes the post as the person’s when the event of Discord is still linking it, tags included', async () => {
    const { e, sasha, events, staff, post } = await setup();
    const real = e.bridge.outbox.createPost.bind(e.bridge.outbox);
    let event: Promise<unknown> = Promise.resolve();
    vi.spyOn(e.bridge.outbox, 'createPost').mockImplementation(async (forum, payload) => {
      const sent = await real(forum, payload);
      const info = await e.gw.getPost(sent.channelId);
      if (!info) throw new Error('no post');
      event = e.bridge.forumSync.created(info);
      return sent;
    });
    const { postId } = await e.bridge.posting.create(post({ moderatedTagIds: [staff] }));
    await event;
    expect(await e.bridge.repo.forumPosts.get(postId)).toMatchObject({
      ownerIdentityId: sasha.id,
      ownerDiscordId: null,
      tagIds: [events, staff],
    });
  });

  it('makes nothing when Discord refuses the post, and keeps the images for another try', async () => {
    const { e, sasha, guides, post } = await setup();
    const upload = await e.bridge.uploads.save(sasha.id, pngWithText());
    e.gw.failOn = 'executeWebhook';
    await expect(e.bridge.posting.create(post({ uploadIds: [upload.id] }))).rejects.toBeInstanceOf(
      PostNotCreatedError,
    );
    expect(await e.bridge.repo.forumPosts.ofForum(guides.id)).toEqual([]);
    expect(await db.select().from(portalUploads)).toHaveLength(1);
  });

  it('sends the images of the person with the first message, in the order given, and lets them go', async () => {
    const { e, sasha, post } = await setup();
    const a = await e.bridge.uploads.save(sasha.id, pngWithText());
    const b = await e.bridge.uploads.save(sasha.id, pngWithText());
    const { postId } = await e.bridge.posting.create(post({ uploadIds: [b.id, a.id] }));
    expect(e.gw.webhookFiles.get(postId)?.map((f) => f.name)).toEqual(['image-1.png', 'image-2.png']);
    expect(await db.select().from(portalUploads)).toEqual([]);
  });
});

describe('ForumPosting.change', () => {
  it('changes the title and the tags on Discord, then in the portal', async () => {
    const { e, heroes, post } = await setup();
    const { postId } = await e.bridge.posting.create(post());
    const info = await e.bridge.posting.change(postId, { name: 'Bear Trap 2', tagIds: [heroes] });
    expect(info).toMatchObject({ title: 'Bear Trap 2', tagIds: [heroes], archived: false });
    expect(await e.bridge.repo.forumPosts.get(postId)).toMatchObject({
      title: 'Bear Trap 2',
      tagIds: [heroes],
      searchText: 'bear trap 2\nrally at 20:00',
    });
  });

  it('keeps a closed post closed, and opens it only when asked', async () => {
    const { e, post } = await setup();
    const { postId } = await e.bridge.posting.create(post());
    await e.bridge.posting.change(postId, { archived: true });
    expect((await e.gw.getPost(postId))?.archived).toBe(true);
    await e.bridge.posting.change(postId, { name: 'Closed but renamed', locked: true });
    expect(await e.gw.getPost(postId)).toMatchObject({
      title: 'Closed but renamed',
      locked: true,
      archived: true,
    });
    expect(await e.bridge.repo.forumPosts.get(postId)).toMatchObject({
      title: 'Closed but renamed',
      locked: true,
      archived: true,
    });
    await e.bridge.posting.change(postId, { archived: false });
    expect((await e.bridge.repo.forumPosts.get(postId))?.archived).toBe(false);
  });

  it('takes a post deleted on Discord out of the portal', async () => {
    const { e, post } = await setup();
    const { postId } = await e.bridge.posting.create(post());
    await e.gw.deletePost(postId);
    await expect(e.bridge.posting.change(postId, { locked: true })).rejects.toBeInstanceOf(PostGoneError);
    expect(await e.bridge.repo.channel(postId)).toBeNull();
  });

  it('unpins the pinned post before pinning another, and says when only the first step passed', async () => {
    const { e, guides, post } = await setup();
    const bear = await e.bridge.posting.create(post());
    const joe = await e.bridge.posting.create(post({ title: 'Crazy Joe' }));
    await e.bridge.posting.change(bear.postId, { pinned: true });
    await e.bridge.posting.change(joe.postId, { pinned: true });
    expect((await e.gw.getPost(bear.postId))?.pinned).toBe(false);
    expect((await e.gw.getPost(joe.postId))?.pinned).toBe(true);
    expect((await e.bridge.repo.forumPosts.pinnedOf(guides.id)).map((p) => p.threadId)).toEqual([joe.postId]);
    const real = e.gw.updatePost.bind(e.gw);
    vi.spyOn(e.gw, 'updatePost')
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error('Discord is down'));
    await expect(e.bridge.posting.change(bear.postId, { pinned: true })).rejects.toBeInstanceOf(
      PinFailedError,
    );
    expect((await e.gw.getPost(joe.postId))?.pinned).toBe(false);
    expect(await e.bridge.repo.forumPosts.pinnedOf(guides.id)).toEqual([]);
  });
});

describe('ForumPosting.remove', () => {
  it('deletes the post on Discord and in the portal, with its follows', async () => {
    const { e, sasha, post } = await setup();
    const { postId } = await e.bridge.posting.create(post());
    await e.bridge.posting.remove(postId);
    expect(await e.gw.getPost(postId)).toBeNull();
    expect(await e.bridge.repo.channel(postId)).toBeNull();
    expect(await e.bridge.repo.follows.followed(sasha.id)).toEqual(new Set());
  });

  it('refuses an id that is not a post of the portal, and leaves a linked channel alone', async () => {
    const { e } = await setup();
    const id = e.idOf('elm-chat');
    await expect(e.bridge.posting.remove(id)).rejects.toBeInstanceOf(PostGoneError);
    expect(await e.bridge.repo.channel(id)).not.toBeNull();
  });
});
