import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WritingResult } from '../../../src/adapters/writing.ts';
import type { CreditsService } from '../../../src/core/credits/service.ts';
import { AiLedger } from '../../../src/core/ai/ledger.ts';
import { aiCalls, bridgeMessages, portalSilences, writingDrafts } from '../../../src/core/db/schema.ts';
import type { PortalMe, PortalWritingDraft } from '../../../src/modules/portal/api/types.ts';
import { usage } from '../../fakes/fakeTranslator.ts';
import { pngWithText } from '../../fixtures/images.ts';
import { creditsEnv } from '../helpers/creditsEnv.ts';
import { forumEnv } from '../helpers/forumEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { writingEnv } from '../helpers/writingEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const DRAFTS = '/api/portal/writing/drafts';
const A = 'a'.repeat(1500);
const B = 'b'.repeat(1500);

/** An answer of the model to an update, with these messages. */
const update = (messages: string[]): WritingResult => ({
  kind: 'written',
  answer: { kind: 'update', messages, changes: ['Changed the post.'], questions: [] },
  usage: usage(0.01),
});

async function setup(credits: CreditsService | null = null) {
  const clock = { now: new Date('2026-12-06T10:00:00Z') };
  const w = writingEnv(db, clock, credits);
  const e = await forumEnv(db, { messagesPerTenSeconds: 100, writing: w.service });
  clock.now = e.clock.now;
  const town = await e.makeForum('town', { posts: true, moderators: true });
  const guides = await e.makeForum('guides');
  await e.linkForum(town.id);
  await e.linkForum(guides.id);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R4', '411111121');
  const cookie = await e.portalCookie(sasha.id);
  const olgaCookie = await e.portalCookie(olga.id);
  const ask = (body: Record<string, unknown>, c = cookie) => e.portalSend('POST', DRAFTS, body, c);
  const create = (over: Record<string, unknown> = {}, c = cookie) =>
    ask({ kind: 'create', forumId: town.id, notes: 'bear trap at 12:00 UTC', language: 'en', ...over }, c);
  const draftOf = async (res: Response) => ((await res.json()) as { draft: PortalWritingDraft }).draft;
  const errorOf = async (res: Response) =>
    ((await res.json()) as { error: { code: string; key?: string; params?: Record<string, unknown> } }).error;
  /** A post of Sasha from the portal, with two messages. */
  const ownPost = async () => {
    const res = await e.portalSend(
      'POST',
      `/api/portal/forums/${town.id}/posts`,
      { title: 'Bear Trap', tags: [town.tags.get('Events')], content: `${A}\n\n${B}` },
      cookie,
    );
    const { postId } = (await res.json()) as { postId: string };
    await e.bridge.outbox.idle();
    return postId;
  };
  /** A message in a post, from the portal, on Discord when it returns. */
  const say = async (postId: string, content: string, c = cookie) => {
    const res = await e.portalSend('POST', `/api/portal/channels/${postId}/messages`, { content }, c);
    expect(res.status).toBe(201);
    await e.bridge.outbox.idle();
  };
  const askUpdate = (postId: string, c = cookie) =>
    ask({ kind: 'update', forumId: town.id, postId, notes: 'Trap 2 at 20:00', language: 'en' }, c);
  const save = (id: string, c = cookie) => e.portalSend('POST', `${DRAFTS}/${id}/save`, {}, c);
  /** The texts of the post on Discord, in order. */
  const onDiscord = (postId: string) => e.gw.messagesIn(postId).map((m) => m.content ?? '');
  return {
    e,
    w,
    clock,
    town,
    guides,
    sasha,
    olga,
    cookie,
    olgaCookie,
    ask,
    create,
    draftOf,
    errorOf,
    ownPost,
    say,
    askUpdate,
    save,
    onDiscord,
  };
}

describe('POST /api/portal/writing/drafts: a new post', () => {
  it('writes a draft with the tags of the forum, in the language asked', async () => {
    const { w, town, create, draftOf } = await setup();
    const res = await create({ language: 'it', title: 'Trappola' });
    expect(res.status).toBe(201);
    const draft = await draftOf(res);
    expect(draft).toMatchObject({
      kind: 'create',
      forumId: town.id,
      language: 'it',
      title: 'Trappola',
      saveable: false,
    });
    expect(draft.tagIds).toEqual([town.tags.get('Events')]);
    const req = w.writer.calls[0]?.req;
    expect(req).toMatchObject({ kind: 'create', language: 'Italian' });
    expect(req?.kind === 'create' ? req.tags.map((t) => t.name) : null).toEqual(['Events', 'Heroes']);
  });

  it('refuses who cannot create posts in the forum', async () => {
    const { guides, create } = await setup();
    expect((await create({ forumId: guides.id })).status).toBe(403);
  });

  it('turns each outcome of the assistant into its error', async () => {
    const { w, create, errorOf } = await setup();
    w.writer.queue.push({ kind: 'refused', category: null, usage: usage(0.01) });
    let res = await create();
    expect([res.status, (await errorOf(res)).code]).toEqual([422, 'ai_refused']);
    w.writer.queue.push({ kind: 'truncated', usage: usage(0.01) });
    res = await create();
    expect([res.status, (await errorOf(res)).code]).toEqual([422, 'ai_invalid']);
    w.writer.queue.push({ kind: 'unavailable', reason: 'timeout' });
    res = await create();
    expect([res.status, (await errorOf(res)).code]).toEqual([503, 'ai_unavailable']);
  });

  it('says how long to wait at the hourly limit', async () => {
    const { create, errorOf } = await setup();
    for (let i = 0; i < 10; i++) expect((await create()).status).toBe(201);
    const res = await create();
    expect(res.status).toBe(429);
    expect(await errorOf(res)).toMatchObject({ code: 'ai_limit', params: { minutes: 60 } });
    expect(res.headers.get('Retry-After')).toBe('3600');
  });

  it('gives the model a screenshot of the person, and refuses an upload of someone else', async () => {
    const { e, w, sasha, olga, create, errorOf } = await setup();
    const mine = await e.bridge.uploads.save(sasha.id, pngWithText());
    expect((await create({ uploadIds: [mine.id] })).status).toBe(201);
    expect(w.writer.calls[0]?.req.images.map((i) => i.mediaType)).toEqual(['image/png']);
    const theirs = await e.bridge.uploads.save(olga.id, pngWithText());
    const res = await create({ uploadIds: [theirs.id] });
    expect([res.status, (await errorOf(res)).key]).toEqual([422, 'chat.uploadGone']);
    expect(w.writer.calls).toHaveLength(1);
  });
});

describe('the screenshots and the checks before them', () => {
  it('gives the model five screenshots, and refuses six', async () => {
    const { e, w, sasha, create, errorOf } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await e.bridge.uploads.save(sasha.id, pngWithText())).id);
    const res = await create({ uploadIds: ids });
    expect(res.status).toBe(201);
    expect(w.writer.calls[0]?.req.images).toHaveLength(5);
    const six = await create({ uploadIds: [...ids, '00000000-0000-4000-8000-000000000000'] });
    expect([six.status, (await errorOf(six)).code]).toEqual([400, 'invalid']);
  });

  it('reads no screenshot for a request it refuses', async () => {
    const { e, guides, sasha, create } = await setup();
    const mine = await e.bridge.uploads.save(sasha.id, pngWithText());
    const read = vi.spyOn(e.bridge.uploads, 'filesOf');
    expect((await create({ forumId: guides.id, uploadIds: [mine.id] })).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });

  it('says until when the writing help is paused when the budget of the month is spent', async () => {
    const { w, sasha, clock, create, errorOf } = await setup();
    await new AiLedger(db).record({
      at: clock.now,
      feature: 'writing',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      identityId: sasha.id,
      outcome: 'ok',
      usage: usage(10),
      durationMs: 1,
      details: {},
    });
    const res = await create();
    const next = new Date(Date.UTC(clock.now.getUTCFullYear(), clock.now.getUTCMonth() + 1, 1));
    expect(res.status).toBe(503);
    expect(await errorOf(res)).toMatchObject({
      code: 'ai_paused',
      params: { date: next.toISOString().slice(0, 10) },
    });
    expect(w.writer.calls).toHaveLength(0);
  });
});

describe('the writing help paid in credits', () => {
  it('answers 402 ai_no_credits, without calling the model, with no credits', async () => {
    const c = await creditsEnv(db, 0);
    const { w, create, errorOf } = await setup(c.credits);
    const res = await create();
    expect([res.status, (await errorOf(res)).code]).toEqual([402, 'ai_no_credits']);
    expect(w.writer.calls).toHaveLength(0);
    expect(await db.select().from(aiCalls)).toEqual([]);
  });

  it('spends a credit on a draft and gives it back when the model refuses', async () => {
    const c = await creditsEnv(db, 2);
    const { w, create } = await setup(c.credits);
    w.writer.queue.push({ kind: 'refused', category: null, usage: usage(0.01) });
    expect((await create()).status).toBe(422);
    expect(await c.store.balance()).toMatchObject({ balance: 2, reserved: 0 });
    expect((await create()).status).toBe(201);
    expect(await c.store.balance()).toMatchObject({ balance: 1, reserved: 0 });
  });
});

describe('GET /api/portal/writing/drafts/:id', () => {
  it('opens a draft only for its person, and says when it expired', async () => {
    const { e, clock, create, draftOf, cookie, olgaCookie, errorOf } = await setup();
    const draft = await draftOf(await create());
    expect((await e.portalGet(`${DRAFTS}/${draft.id}`, cookie)).status).toBe(200);
    expect((await e.portalGet(`${DRAFTS}/${draft.id}`, olgaCookie)).status).toBe(404);
    const gone = await e.portalGet(`${DRAFTS}/00000000-0000-4000-8000-000000000000`, cookie);
    expect([gone.status, (await errorOf(gone)).code]).toEqual([410, 'draft_expired']);
    clock.now = new Date(clock.now.getTime() + 86_400_000);
    e.clock.now = clock.now;
    expect((await e.portalGet(`${DRAFTS}/${draft.id}`, cookie)).status).toBe(410);
  });
});

describe('publishing a draft', () => {
  it('marks the draft and its call when the post is made from it', async () => {
    const { e, town, create, draftOf, cookie } = await setup();
    const draft = await draftOf(await create());
    const res = await e.portalSend(
      'POST',
      `/api/portal/forums/${town.id}/posts`,
      { title: draft.title, tags: draft.tagIds, content: draft.messages.join('\n\n'), draftId: draft.id },
      cookie,
    );
    const { postId } = (await res.json()) as { postId: string };
    const [row] = await db.select().from(writingDrafts).where(eq(writingDrafts.id, draft.id));
    expect(row?.publishedPostId).toBe(postId);
    expect((await db.select().from(aiCalls))[0]?.details).toMatchObject({ published: true });
  });

  it('does not mark the draft of someone else', async () => {
    const { e, town, create, draftOf, cookie, olgaCookie } = await setup();
    const theirs = await draftOf(await create({}, olgaCookie));
    const res = await e.portalSend(
      'POST',
      `/api/portal/forums/${town.id}/posts`,
      { title: 'Bear Trap', tags: theirs.tagIds, content: 'Rally at 20:00', draftId: theirs.id },
      cookie,
    );
    expect(res.status).toBe(201);
    const [row] = await db.select().from(writingDrafts).where(eq(writingDrafts.id, theirs.id));
    expect(row?.publishedPostId).toBeNull();
    expect((await db.select().from(aiCalls))[0]?.details).not.toHaveProperty('published');
  });
});

describe('Update with AI', () => {
  it('gives the author of a portal post an update that Save writes on Discord', async () => {
    const { e, askUpdate, draftOf, ownPost, save } = await setup();
    const postId = await ownPost();
    const draft = await draftOf(await askUpdate(postId));
    expect(draft).toMatchObject({
      kind: 'update',
      postId,
      saveable: true,
      changes: ['Added the notes at the end.'],
    });
    expect(draft.current).toEqual([A, B]);
    const saved = await save(draft.id);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({});
    await e.bridge.outbox.idle();
    const edited = [...e.gw.messages.values()].filter((m) => m.channelId === postId && m.editedAt);
    expect(edited).toHaveLength(1);
    expect(edited.at(-1)?.payload.content).toContain('Trap 2 at 20:00');
    expect((await db.select().from(writingDrafts))[0]?.publishedPostId).toBe(postId);
  });

  it('gives a moderator of a post written on Discord a draft to copy, not to save', async () => {
    const { e, town, askUpdate, draftOf, olgaCookie, errorOf, save } = await setup();
    const info = await e.gw.getPost(e.post(town.id, 'Crazy Joe', { content: 'Crazy Joe at 19:00' }));
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    const draft = await draftOf(await askUpdate(info.id, olgaCookie));
    expect(draft.saveable).toBe(false);
    expect(draft.current).toEqual(['Crazy Joe at 19:00']);
    const res = await save(draft.id, olgaCookie);
    expect([res.status, (await errorOf(res)).key]).toEqual([422, 'writing.notSaveable']);
  });

  it('refuses to save over a post that changed since the draft', async () => {
    const { e, sasha, askUpdate, draftOf, ownPost, cookie, errorOf, save } = await setup();
    const postId = await ownPost();
    const draft = await draftOf(await askUpdate(postId));
    const [first] = await e.bridge.repo.after([postId], 0, sasha.id, 10);
    await e.portalSend('PATCH', `/api/portal/messages/${first?.id}`, { content: 'changed' }, cookie);
    await e.bridge.outbox.idle();
    const res = await save(draft.id);
    expect([res.status, (await errorOf(res)).key]).toEqual([422, 'writing.postChanged']);
  });

  it('refuses a post with more messages than a draft holds', async () => {
    const { w, askUpdate, ownPost, say, errorOf } = await setup();
    const postId = await ownPost();
    for (let i = 3; i <= 11; i++) await say(postId, `part ${i}`);
    const res = await askUpdate(postId);
    expect([res.status, (await errorOf(res)).key]).toEqual([422, 'writing.postTooLong']);
    expect(w.writer.calls).toHaveLength(0);
  });

  it('writes the messages of an update once when two Saves of the same draft come together', async () => {
    const { e, askUpdate, draftOf, ownPost, save, errorOf, onDiscord } = await setup();
    const postId = await ownPost();
    const draft = await draftOf(await askUpdate(postId));
    expect(draft.saveable).toBe(true);
    const [one, two] = await Promise.all([save(draft.id), save(draft.id)]);
    await e.bridge.outbox.idle();
    expect([one.status, two.status].sort()).toEqual([200, 422]);
    const refused = one.status === 200 ? two : one;
    expect((await errorOf(refused)).key).toBe('writing.postChanged');
    expect(onDiscord(postId).filter((t) => t.includes('Trap 2 at 20:00'))).toHaveLength(1);
    expect(onDiscord(postId)).toHaveLength(2);
  });

  it('refuses the second of two drafts of the same post saved together', async () => {
    const { e, w, askUpdate, draftOf, ownPost, save, errorOf, onDiscord } = await setup();
    const postId = await ownPost();
    w.writer.queue.push(update([A, B, 'Trap 3 at 21:00']));
    const first = await draftOf(await askUpdate(postId));
    w.writer.queue.push(update([A, B, 'Trap 4 at 22:00']));
    const second = await draftOf(await askUpdate(postId));
    const [one, two] = await Promise.all([save(first.id), save(second.id)]);
    await e.bridge.outbox.idle();
    // Both reach the queue after their own await: either one may go first.
    expect([one.status, two.status].sort()).toEqual([200, 422]);
    const refused = one.status === 200 ? two : one;
    expect((await errorOf(refused)).key).toBe('writing.postChanged');
    const onPost = onDiscord(postId);
    expect(onPost.slice(0, 2)).toEqual([A, B]);
    expect(onPost).toHaveLength(3);
    expect(['Trap 3 at 21:00', 'Trap 4 at 22:00']).toContain(onPost[2]);
  });

  it('does not add a message after the answers of others, and adds it at the end when there are none', async () => {
    const { e, w, sasha, olgaCookie, askUpdate, draftOf, ownPost, say, save, onDiscord } = await setup();
    const answered = await ownPost();
    await say(answered, 'See you there', olgaCookie);
    w.writer.queue.push(update([A, B, 'Trap 3 at 21:00']));
    expect((await draftOf(await askUpdate(answered))).saveable).toBe(false);

    const quiet = await ownPost();
    w.writer.queue.push(update([A, B, 'Trap 3 at 21:00']));
    const draft = await draftOf(await askUpdate(quiet));
    expect(draft.saveable).toBe(true);
    expect((await save(draft.id)).status).toBe(200);
    await e.bridge.outbox.idle();
    expect(onDiscord(quiet)).toEqual([A, B, 'Trap 3 at 21:00']);
    const rows = await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, quiet));
    expect(rows.map((r) => [r.authorIdentityId, r.viaPortal, r.status])).toEqual([
      [sasha.id, true, 'sent'],
      [sasha.id, true, 'sent'],
      [sasha.id, true, 'sent'],
    ]);
  });

  it('deletes the last message of the post when the update has one less', async () => {
    const { e, w, askUpdate, draftOf, ownPost, save, onDiscord } = await setup();
    const postId = await ownPost();
    w.writer.queue.push(update([`${A} and the rest`]));
    const draft = await draftOf(await askUpdate(postId));
    expect(draft.saveable).toBe(true);
    expect((await save(draft.id)).status).toBe(200);
    await e.bridge.outbox.idle();
    expect(onDiscord(postId)).toEqual([`${A} and the rest`]);
    expect(await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, postId))).toHaveLength(
      1,
    );
  });
});

describe('Save keeps the messages of the post in place', () => {
  const LONG = 'c'.repeat(1950);
  const TRAP = 'Trap 1 at 12:00 UTC: be in the rally a few minutes before it starts.';

  /** A post of Sasha from the portal: a first message, then the others, each of them an image when `image` is set. */
  async function postOf(
    s: Awaited<ReturnType<typeof setup>>,
    first: string,
    rest: { content: string; image?: true }[],
  ) {
    const { e, town, sasha, cookie } = s;
    const res = await e.portalSend(
      'POST',
      `/api/portal/forums/${town.id}/posts`,
      { title: 'Bear Trap', tags: [town.tags.get('Events')], content: first },
      cookie,
    );
    const { postId } = (await res.json()) as { postId: string };
    await e.bridge.outbox.idle();
    for (const m of rest) {
      const uploadIds = m.image ? [(await e.bridge.uploads.save(sasha.id, pngWithText())).id] : [];
      const sent = await e.portalSend(
        'POST',
        `/api/portal/channels/${postId}/messages`,
        { content: m.content, uploadIds },
        cookie,
      );
      expect(sent.status).toBe(201);
      await e.bridge.outbox.idle();
    }
    return postId;
  }

  /** The messages of the post on Discord: their text, their files, whether they were edited. */
  const messagesOf = (e: Awaited<ReturnType<typeof setup>>['e'], postId: string) =>
    [...e.gw.messages.values()]
      .filter((m) => m.channelId === postId)
      .map((m) => ({
        content: m.payload.content ?? '',
        attachments: m.attachments,
        edited: m.editedAt !== undefined,
      }));

  it('keeps a message of up to 2,000 characters whole, and edits only the message that changed', async () => {
    const s = await setup();
    const { e, w, askUpdate, draftOf, save } = s;
    // New post splits at 2,000 characters: the long message stays one.
    const postId = await postOf(s, `${LONG}\n\n${TRAP}`, []);
    expect(s.onDiscord(postId)).toEqual([LONG, TRAP]);
    w.writer.queue.push(update([LONG, `${TRAP}\n\nTrap 2 at 20:00`]));
    const draft = await draftOf(await askUpdate(postId));
    expect(draft.messages).toEqual([LONG, `${TRAP}\n\nTrap 2 at 20:00`]);
    expect(draft.saveable).toBe(true);
    expect((await save(draft.id)).status).toBe(200);
    await e.bridge.outbox.idle();
    expect(messagesOf(e, postId)).toEqual([
      { content: LONG, attachments: [], edited: false },
      { content: `${TRAP}\n\nTrap 2 at 20:00`, attachments: [], edited: true },
    ]);
  });

  it('saves an update only when it keeps a message of only images empty in its place', async () => {
    const s = await setup();
    const { e, w, askUpdate, draftOf, save, errorOf } = s;
    const postId = await postOf(s, 'Trap 1 at 12:00', [
      { content: '', image: true },
      { content: 'Map above' },
    ]);
    w.writer.queue.push(update(['Trap 1 at 12:00', 'Map above, Trap 2 at 20:00']));
    const dropped = await draftOf(await askUpdate(postId));
    expect(dropped.current).toEqual(['Trap 1 at 12:00', '', 'Map above']);
    expect(dropped.saveable).toBe(false);
    const refused = await save(dropped.id);
    expect([refused.status, (await errorOf(refused)).key]).toEqual([422, 'writing.notSaveable']);

    w.writer.queue.push(update(['Trap 1 at 12:00', '', 'Map above, Trap 2 at 20:00']));
    const kept = await draftOf(await askUpdate(postId));
    expect(kept.messages).toEqual(['Trap 1 at 12:00', '', 'Map above, Trap 2 at 20:00']);
    expect(kept.saveable).toBe(true);
    expect((await save(kept.id)).status).toBe(200);
    await e.bridge.outbox.idle();
    expect(messagesOf(e, postId)).toEqual([
      { content: 'Trap 1 at 12:00', attachments: [], edited: false },
      { content: '', attachments: ['image-1.png'], edited: false },
      { content: 'Map above, Trap 2 at 20:00', attachments: [], edited: true },
    ]);
  });

  it('says which messages of the post have images, and nothing for a new post or an unsaveable update', async () => {
    const s = await setup();
    const { w, askUpdate, draftOf, create } = s;
    const postId = await postOf(s, 'Trap 1 at 12:00', [
      { content: '', image: true },
      { content: 'Map above' },
    ]);
    w.writer.queue.push(update(['Trap 1 at 12:00', '', 'Map above, Trap 2 at 20:00']));
    const draft = await draftOf(await askUpdate(postId));
    expect(draft.saveable).toBe(true);
    expect(draft.currentFiles).toEqual([false, true, false]);
    const fresh = await draftOf(await s.e.portalGet(`${DRAFTS}/${draft.id}`, s.cookie));
    expect(fresh.currentFiles).toEqual([false, true, false]);

    w.writer.queue.push(update(['Trap 1 at 12:00', 'Map above, Trap 2 at 20:00']));
    const unsaveable = await draftOf(await askUpdate(postId));
    expect(unsaveable.saveable).toBe(false);
    expect(unsaveable.currentFiles).toBeNull();

    expect((await draftOf(await create())).currentFiles).toBeNull();
  });

  it('does not save an update that would empty a message of text or add an empty one', async () => {
    const s = await setup();
    const { w, askUpdate, draftOf, ownPost } = s;
    const postId = await ownPost();
    w.writer.queue.push(update([A, '', 'Trap 3 at 21:00']));
    expect((await draftOf(await askUpdate(postId))).saveable).toBe(false);
    w.writer.queue.push(update([A, B, '']));
    expect((await draftOf(await askUpdate(postId))).saveable).toBe(false);
  });

  it('does not shift the messages of a post with files, and shifts those of a post of only text', async () => {
    const s = await setup();
    const { w, askUpdate, draftOf } = s;
    const withMap = await postOf(s, 'Trap 1 at 12:00', [
      { content: 'The map', image: true },
      { content: 'Trap 2 at 20:00' },
    ]);
    w.writer.queue.push(update(['Trap 1 at 12:00', 'Trap 2 at 21:00']));
    expect((await draftOf(await askUpdate(withMap))).saveable).toBe(false);

    const textOnly = await postOf(s, 'Trap 1 at 12:00', [
      { content: 'The map' },
      { content: 'Trap 2 at 20:00' },
    ]);
    w.writer.queue.push(update(['Trap 1 at 12:00', 'Trap 2 at 21:00']));
    expect((await draftOf(await askUpdate(textOnly))).saveable).toBe(true);
  });

  it('does not save an update that would delete a message with files', async () => {
    const s = await setup();
    const { e, w, askUpdate, draftOf, save, errorOf } = s;
    const postId = await postOf(s, 'Trap 1 at 12:00', [{ content: 'The map', image: true }]);
    w.writer.queue.push(update(['Trap 1 at 12:00, map below']));
    const draft = await draftOf(await askUpdate(postId));
    expect(draft.saveable).toBe(false);
    const res = await save(draft.id);
    expect([res.status, (await errorOf(res)).key]).toEqual([422, 'writing.notSaveable']);
    expect(messagesOf(e, postId)).toEqual([
      { content: 'Trap 1 at 12:00', attachments: [], edited: false },
      { content: 'The map', attachments: ['image-1.png'], edited: false },
    ]);
  });
});

describe('who may ask for an update, and when Save may write it', () => {
  it('refuses who is neither the author nor a moderator, and the author of a locked post', async () => {
    const { e, w, askUpdate, ownPost, errorOf } = await setup();
    const postId = await ownPost();
    const nina = await e.approved('nina', 'R2', '411111122');
    const other = await askUpdate(postId, await e.portalCookie(nina.id));
    expect([other.status, (await errorOf(other)).code]).toEqual([403, 'forbidden']);
    await e.bridge.repo.forumPosts.setLocked(postId);
    const locked = await askUpdate(postId);
    expect([locked.status, (await errorOf(locked)).code]).toEqual([403, 'forbidden']);
    expect(w.writer.calls).toHaveLength(0);
  });

  it('refuses a silenced person before the model, and a draft made before the silence cannot be saved', async () => {
    const { e, w, sasha, cookie, askUpdate, draftOf, ownPost, save, errorOf } = await setup();
    const postId = await ownPost();
    const draft = await draftOf(await askUpdate(postId));
    expect(draft.saveable).toBe(true);
    const until = new Date(e.clock.now.getTime() + 3_600_000);
    await db.insert(portalSilences).values({ identityId: sasha.id, until, reason: 'noise' });
    const res = await askUpdate(postId);
    expect([res.status, (await errorOf(res)).code]).toEqual([403, 'silenced']);
    expect(w.writer.calls).toHaveLength(1);
    const again = await e.portalGet(`${DRAFTS}/${draft.id}`, cookie);
    expect(((await again.json()) as { draft: PortalWritingDraft }).draft.saveable).toBe(false);
    const saved = await save(draft.id);
    expect([saved.status, (await errorOf(saved)).key]).toEqual([422, 'writing.notSaveable']);
  });

  it('says Discord is not answering when the messages of the post cannot be loaded, before the model', async () => {
    const { e, w, town, olgaCookie, askUpdate, errorOf } = await setup();
    const info = await e.gw.getPost(e.post(town.id, 'Old', { content: 'first', archived: true }));
    if (!info) throw new Error('no post');
    await e.bridge.forumSync.created(info);
    e.gw.failOn = 'latestMessages';
    const res = await askUpdate(info.id, olgaCookie);
    expect([res.status, (await errorOf(res)).code]).toEqual([503, 'discord_unavailable']);
    expect(w.writer.calls).toHaveLength(0);
  });

  it('calls a post that grew past what a draft holds changed', async () => {
    const { e, cookie, askUpdate, draftOf, ownPost, say, save, errorOf } = await setup();
    const postId = await ownPost();
    const draft = await draftOf(await askUpdate(postId));
    for (let i = 3; i <= 11; i++) await say(postId, `part ${i}`);
    const again = await e.portalGet(`${DRAFTS}/${draft.id}`, cookie);
    expect(((await again.json()) as { draft: PortalWritingDraft }).draft.saveable).toBe(false);
    const res = await save(draft.id);
    expect([res.status, (await errorOf(res)).key]).toEqual([422, 'writing.postChanged']);
  });

  it('does not hide a failure of the database behind "cannot be saved"', async () => {
    const { e, cookie, askUpdate, draftOf, ownPost } = await setup();
    const postId = await ownPost();
    const draft = await draftOf(await askUpdate(postId));
    vi.spyOn(e.bridge.repo.forumPosts, 'get').mockRejectedValueOnce(new Error('simulated failure'));
    expect((await e.portalGet(`${DRAFTS}/${draft.id}`, cookie)).status).toBe(500);
  });

  it('reads the mentions of the post once for the messages Save adds', async () => {
    const { e, w, askUpdate, draftOf, ownPost, save, onDiscord } = await setup();
    const postId = await ownPost();
    w.writer.queue.push(update([A, B, 'Trap 3 at 21:00', 'Trap 4 at 22:00']));
    const draft = await draftOf(await askUpdate(postId));
    const writer = e.services.chat?.writer;
    if (!writer) throw new Error('no chat');
    const mentions = vi.spyOn(writer, 'mentionContext');
    expect((await save(draft.id)).status).toBe(200);
    expect(mentions).toHaveBeenCalledTimes(1);
    await e.bridge.outbox.idle();
    expect(onDiscord(postId)).toEqual([A, B, 'Trap 3 at 21:00', 'Trap 4 at 22:00']);
  });
});

describe('the session and Delete my data', () => {
  it('tells the portal the writing help is on', async () => {
    const { e, cookie } = await setup();
    const me = (await (await e.portalGet('/api/portal/me', cookie)).json()) as PortalMe;
    expect(me.modules.writing).toBe(true);
  });

  it('tells the portal the writing help is off, and its routes answer 404', async () => {
    const e = await forumEnv(db);
    const nina = await e.approved('nina', 'R2', '411111130');
    const cookie = await e.portalCookie(nina.id);
    const me = (await (await e.portalGet('/api/portal/me', cookie)).json()) as PortalMe;
    expect(me.modules.writing).toBe(false);
    const body = { kind: 'create', forumId: '1', notes: 'bear trap', language: 'en' };
    const res = await e.portalSend('POST', DRAFTS, body, cookie);
    expect(res.status).toBe(404);
  });

  it('deletes the drafts of a person without Discord', async () => {
    const { e, create, cookie } = await setup();
    expect((await create()).status).toBe(201);
    expect(await db.select().from(writingDrafts)).toHaveLength(1);
    const res = await e.portalSend('DELETE', '/api/portal/me', { confirm: 'DELETE' }, cookie);
    expect(res.status).toBe(204);
    expect(await db.select().from(writingDrafts)).toEqual([]);
  });
});
