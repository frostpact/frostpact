import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages } from '../../../src/core/db/schema.ts';
import type {
  CreatedPost,
  PortalForumPostDetail,
  PortalUpload,
} from '../../../src/modules/portal/api/types.ts';
import { pngWithText } from '../../fixtures/images.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';
import { PORTAL_ORIGIN } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const SECOND = 1000;

/**
 * #town (the members of ELM make posts with images, the R4 moderate) and #guides (the members read), linked; Sasha
 * (R2) and Olga (R4) of ELM, without Discord.
 */
async function setup(over: Parameters<typeof forumEnv>[1] = {}) {
  const e = await forumEnv(db, { messagesPerTenSeconds: 100, ...over });
  const town = await e.makeForum('town', { posts: true, moderators: true });
  const [eventsTag, heroesTag, staffTag] = await e.gw.setForumTags(town.id, [
    { id: town.tags.get('Events') ?? '', name: 'Events', moderated: false },
    { id: town.tags.get('Heroes') ?? '', name: 'Heroes', moderated: false },
    { name: 'Staff', moderated: true },
  ]);
  const guides = await e.makeForum('guides');
  await e.linkForum(town.id);
  await e.linkForum(guides.id);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R4', '411111121');
  const cookie = await e.portalCookie(sasha.id);
  const olgaCookie = await e.portalCookie(olga.id);
  const create = (forumId: string, body: unknown, c = cookie) =>
    e.portalSend('POST', `/api/portal/forums/${forumId}/posts`, body, c);
  const body = (over: Record<string, unknown> = {}) => ({
    title: 'Bear Trap',
    tags: [eventsTag?.id ?? ''],
    content: 'Rally at 20:00',
    ...over,
  });
  const errorOf = async (res: Response) =>
    ((await res.json()) as { error: { code: string; key?: string; params?: Record<string, unknown> } }).error;
  return {
    e,
    town,
    guides,
    sasha,
    olga,
    cookie,
    olgaCookie,
    create,
    body,
    errorOf,
    events: eventsTag?.id ?? '',
    heroes: heroesTag?.id ?? '',
    staff: staffTag?.id ?? '',
  };
}

describe('POST /api/portal/forums/:id/posts', () => {
  it('creates the post with its tags and text on Discord, and the portal opens it', async () => {
    const { e, town, cookie, create, body, events } = await setup();
    const res = await create(town.id, body());
    expect(res.status).toBe(201);
    const created = (await res.json()) as CreatedPost;
    expect(created.tagsApplied).toBe(true);
    expect(await e.gw.getPost(created.postId)).toMatchObject({ title: 'Bear Trap', tagIds: [events] });
    const detail = await e.portalGet(`/api/portal/forums/${town.id}/posts/${created.postId}`, cookie);
    expect(detail.status).toBe(200);
    expect(((await detail.json()) as PortalForumPostDetail).post).toMatchObject({
      title: 'Bear Trap',
      tags: ['Events'],
      author: { name: 'Sasha' },
      followed: true,
    });
  });

  it('takes 10,000 characters of 3 bytes each (30 KB of JSON), and refuses a body over 64 KB with 413', async () => {
    const { town, create, body } = await setup();
    const ok = await create(town.id, body({ content: '漢'.repeat(10_000) }));
    expect(ok.status).toBe(201);
    const big = await create(town.id, body({ content: 'x'.repeat(65 * 1024) }));
    expect(big.status).toBe(413);
  });

  it('keeps the other routes of a post at 16 KB of JSON', async () => {
    const { town, cookie, e, create, body } = await setup();
    const { postId } = (await (await create(town.id, body())).json()) as CreatedPost;
    const res = await e.portalSend(
      'PATCH',
      `/api/portal/forums/${town.id}/posts/${postId}`,
      { pad: 'x'.repeat(20 * 1024) },
      cookie,
    );
    expect(res.status).toBe(413);
  });

  it('splits a long text into messages of Discord, in order, at the paragraphs', async () => {
    const { e, town, create, body, sasha } = await setup();
    const p = (c: string) => `${c} `.repeat(450).trim();
    const res = await create(town.id, body({ content: [p('a'), p('b'), p('c')].join('\n\n') }));
    expect(res.status).toBe(201);
    const { postId } = (await res.json()) as CreatedPost;
    await e.bridge.outbox.idle();
    const sent = e.gw.messagesIn(postId).map((m) => m.content ?? '');
    expect(sent).toEqual([`${p('a')}\n\n${p('b')}`, p('c')]);
    const rows = await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, postId));
    expect(rows.map((r) => [r.viaPortal, r.authorIdentityId, r.status])).toEqual([
      [true, sasha.id, 'sent'],
      [true, sasha.id, 'sent'],
    ]);
  });

  it('refuses who cannot create posts, a tag the person may not use, a missing tag and a text too long', async () => {
    const { e, town, guides, create, body, errorOf, olgaCookie, staff, events } = await setup();
    expect((await create(guides.id, body({ tags: [] }))).status).toBe(403);
    const unknown = await create(town.id, body({ tags: ['999'] }));
    expect(unknown.status).toBe(422);
    expect((await errorOf(unknown)).key).toBe('forums.tagUnknown');
    expect((await errorOf(await create(town.id, body({ tags: [staff] })))).key).toBe('forums.tagUnknown');
    e.gw.forumSettings.set(town.id, { requireTag: true });
    expect((await errorOf(await create(town.id, body({ tags: [] })))).key).toBe('forums.tagRequired');
    // An R4 moderates: the moderated tag goes with an open one.
    const staffPost = await create(town.id, body({ tags: [staff, events] }), olgaCookie);
    expect(staffPost.status).toBe(201);
    expect((await create(town.id, body({ title: 'x'.repeat(101) }))).status).toBe(400);
    const long = await create(town.id, body({ content: 'x'.repeat(10_001) }));
    expect((await errorOf(long)).key).toBe('chat.tooLong');
  });

  it('keeps the slow mode of the forum from the last post of the person, and lifts it for who manages messages', async () => {
    const { e, town, create, body, errorOf, olgaCookie } = await setup();
    e.gw.forumSettings.set(town.id, { postSlowmode: 600 });
    expect((await create(town.id, body())).status).toBe(201);
    const slowed = await create(town.id, body({ title: 'Crazy Joe' }));
    expect(slowed.status).toBe(429);
    expect(slowed.headers.get('Retry-After')).toBe('600');
    expect(await errorOf(slowed)).toMatchObject({ code: 'slowmode', params: { seconds: 600 } });
    e.clock.now = new Date(e.clock.now.getTime() + 601 * SECOND);
    expect((await create(town.id, body({ title: 'Crazy Joe' }))).status).toBe(201);
    // The R4 manage the messages of #town: no slow mode.
    expect((await create(town.id, body({ title: 'One' }), olgaCookie)).status).toBe(201);
    expect((await create(town.id, body({ title: 'Two' }), olgaCookie)).status).toBe(201);
  });

  it('limits the posts of a person in an hour', async () => {
    const { town, create, body, errorOf } = await setup({ postsPerHour: 2 });
    expect((await create(town.id, body({ title: 'One' }))).status).toBe(201);
    expect((await create(town.id, body({ title: 'Two' }))).status).toBe(201);
    const third = await create(town.id, body({ title: 'Three' }));
    expect(third.status).toBe(429);
    expect((await errorOf(third)).code).toBe('rate_limited');
  });

  it('takes an image uploaded for the forum and sends it with the first message', async () => {
    const { e, town, guides, cookie, create, body } = await setup();
    const upload = async (channelId: string) => {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(pngWithText())], 'map.png', { type: 'image/png' }));
      form.set('channelId', channelId);
      return e.portal.request('/api/portal/uploads', {
        method: 'POST',
        body: form,
        headers: { 'X-Portal': '1', Origin: PORTAL_ORIGIN, cookie },
      });
    };
    expect((await upload(guides.id)).status).toBe(403);
    const res = await upload(town.id);
    expect(res.status).toBe(201);
    const { upload: saved } = (await res.json()) as { upload: PortalUpload };
    const made = await create(town.id, body({ content: '', uploadIds: [saved.id] }));
    expect(made.status).toBe(201);
    const { postId } = (await made.json()) as CreatedPost;
    expect(e.gw.webhookFiles.get(postId)?.map((f) => f.name)).toEqual(['image-1.png']);
  });

  it('masks the identity tokens of the first message that Discord would not take', async () => {
    const { e, town, create, body } = await setup();
    const gone = '00000000-0000-4000-8000-000000000000';
    const res = await create(town.id, body({ content: `Hello <portal:${gone}> and <@${gone}>` }));
    expect(res.status).toBe(201);
    const { postId } = (await res.json()) as CreatedPost;
    const sent = (await e.gw.chatMessage(postId, postId))?.content ?? '';
    expect(sent).not.toContain(gone);
    expect(sent).toContain('Hello');
  });

  it('answers 201 incomplete when the portal fails after Discord made the post, so it is never posted twice', async () => {
    const { e, town, create, body } = await setup();
    vi.spyOn(e.bridge.outbox, 'adopt').mockRejectedValueOnce(new Error('simulated failure'));
    const res = await create(town.id, body());
    expect(res.status).toBe(201);
    const created = (await res.json()) as CreatedPost;
    expect(created.incomplete).toBe(true);
    expect(await e.gw.getPost(created.postId)).toMatchObject({ title: 'Bear Trap' });
    expect(e.gw.posts.size).toBe(1);
  });

  it('answers 201 incomplete when a later message of a long text cannot be sent', async () => {
    const { e, town, create, body } = await setup();
    const p = (c: string) => `${c} `.repeat(450).trim();
    vi.spyOn(e.bridge.outbox, 'send').mockRejectedValueOnce(new Error('simulated failure'));
    const res = await create(town.id, body({ content: [p('a'), p('b'), p('c')].join('\n\n') }));
    expect(res.status).toBe(201);
    const created = (await res.json()) as CreatedPost;
    expect(created.incomplete).toBe(true);
    expect(e.gw.posts.size).toBe(1);
  });

  it('says when Discord does not create the post, and creates nothing in the portal', async () => {
    const { e, town, create, body, errorOf } = await setup();
    e.gw.failOn = 'executeWebhook';
    const res = await create(town.id, body());
    expect(res.status).toBe(422);
    expect((await errorOf(res)).key).toBe('forums.notCreated');
    expect(await e.bridge.repo.forumPosts.ofForum(town.id)).toEqual([]);
  });
});

describe('the slow mode of the posts', () => {
  it('counts from the last message of the person in the post, and lifts it for who manages messages', async () => {
    const { e, town, cookie, olgaCookie, errorOf } = await setup();
    e.gw.forumSettings.set(town.id, { replySlowmode: 30 });
    const info = await e.gw.getPost(e.post(town.id, 'Joining a rally', { content: 'Where?' }));
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    const say = (content: string, c = cookie) =>
      e.portalSend('POST', `/api/portal/channels/${info.id}/messages`, { content }, c);
    expect((await say('Here')).status).toBe(201);
    const slowed = await say('And here');
    expect(slowed.status).toBe(429);
    expect(await errorOf(slowed)).toMatchObject({ code: 'slowmode', params: { seconds: 30 } });
    e.clock.now = new Date(e.clock.now.getTime() + 31 * SECOND);
    expect((await say('And here')).status).toBe(201);
    expect((await say('One', olgaCookie)).status).toBe(201);
    expect((await say('Two', olgaCookie)).status).toBe(201);
  });
});
