import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, bridgeMessages, portalChannels, suggestions } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { LINK_RETRY_MS } from '../../../src/modules/bridge/links.ts';
import { bridgeStrings } from '../../../src/modules/bridge/strings.ts';
import { WebhookVault } from '../../../src/modules/bridge/vault.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/**
 * chatEnv (the five channels of the chat linked) with two posts of #suggestions as the bot makes them, each with its row
 * of suggestions: the anonymous one of Sasha and the one of Olga (no Discord, both). No row of portal_channels for the
 * forum nor for the threads: the link writes them.
 */
async function setup() {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100 });
  // The messages of the fake on the clock of the tests, the clock of the bridge.
  e.gw.now = () => e.clock.now;
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const olga = await e.approved('olga', 'R2', '411111121');
  const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
  if (forumId === '') throw new Error('no forum');

  /** A post as the bot makes it: the card is its first message, with the id of the post. */
  const post = async (authorId: IdentityId, title: string, anonymous: boolean) => {
    const threadId = await e.gw.createPost(forumId, {
      name: title,
      message: { content: `card of ${title}`, allowedMentions: { parse: [] } },
      tagIds: [],
    });
    await db.insert(suggestions).values({
      allianceId: e.elm.id,
      authorId,
      anonymous,
      title,
      body: `about ${title}`,
      authorName: anonymous ? null : 'Olga',
      status: 'open',
      threadId,
      createdAt: e.clock.now,
    });
    return threadId;
  };
  const post1 = await post(sasha.id, 'Idea of Sasha', true);
  const post2 = await post(olga.id, 'Idea of Olga', false);

  const hooksIn = (channelId: string) =>
    [...e.gw.webhooks.entries()]
      .filter(([, w]) => w.channelId === channelId)
      .map(([id, w]) => ({ id, token: w.token }));
  const row = async (channelId: string) =>
    (await db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId)))[0];
  const mustRow = async (channelId: string) => {
    const r = await row(channelId);
    if (!r) throw new Error(`no row for ${channelId}`);
    return r;
  };
  const messagesIn = (channelId: string) =>
    db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.channelId, channelId))
      .orderBy(bridgeMessages.id);
  const contentsOnDiscord = (channelId: string) => e.gw.messagesIn(channelId).map((m) => m.content);
  /** The send route in a thread. */
  const say = (cookie: string, threadId: string, content: string) =>
    e.portalSend('POST', `/api/portal/channels/${threadId}/messages`, { content }, cookie);
  const linkBoth = async () => {
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('linked');
    expect(await e.bridge.links.linkThread(post2, forumId)).toBe('linked');
  };
  // What the setup of the server wrote in #bot-log is not the business of these tests.
  e.posted.length = 0;
  return {
    e,
    sasha,
    olga,
    forumId,
    post1,
    post2,
    hooksIn,
    row,
    mustRow,
    messagesIn,
    contentsOnDiscord,
    say,
    linkBoth,
  };
}

describe('ChannelLinks.linkThread', () => {
  it('links two posts with one webhook of the forum: its row, and a row with a copy of it for each thread', async () => {
    const { e, forumId, post1, post2, hooksIn, mustRow, messagesIn } = await setup();
    // Vik answered in the post of Sasha before anyone opened its page.
    const reply = e.gw.addChatMessage(post1, PERSONAS.vik.id, 'Agreed');
    const create = vi.spyOn(e.gw, 'createWebhook');
    // Both threads ask for the forum together: its row is read only after both threads found no row of their own.
    const realChannel = e.bridge.repo.channel.bind(e.bridge.repo);
    let threadsChecked = 0;
    const channel = vi.spyOn(e.bridge.repo, 'channel').mockImplementation(async (id) => {
      if (id === forumId) {
        await vi.waitFor(() => expect(threadsChecked).toBeGreaterThanOrEqual(2), { interval: 1 });
      }
      const found = await realChannel(id);
      if (id === post1 || id === post2) threadsChecked++;
      return found;
    });

    expect(
      await Promise.all([
        e.bridge.links.linkThread(post1, forumId),
        e.bridge.links.linkThread(post2, forumId),
      ]),
    ).toEqual(['linked', 'linked']);
    channel.mockRestore();

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toBe(forumId);
    const hooks = hooksIn(forumId);
    expect(hooks).toHaveLength(1);
    const forum = await mustRow(forumId);
    expect(forum).toMatchObject({
      kind: 'suggestion',
      parentId: null,
      linkedBy: null,
      webhookId: hooks[0]?.id,
    });
    expect(e.bridge.vault.open(forum)).toEqual({ id: hooks[0]?.id, token: hooks[0]?.token });
    expect(e.bridge.linked.place(forumId)).toEqual({ kind: 'suggestion', parentId: null });
    for (const threadId of [post1, post2]) {
      const thread = await mustRow(threadId);
      expect(thread).toMatchObject({
        kind: 'suggestion',
        parentId: forumId,
        linkedBy: null,
        webhookId: forum.webhookId,
      });
      // Sealed for the row of the thread: the token of the forum, opened with the thread to write into.
      expect(thread.webhookTokenEnc).not.toBe(forum.webhookTokenEnc);
      expect(e.bridge.vault.open(thread)).toEqual({ id: hooks[0]?.id, token: hooks[0]?.token, threadId });
      expect(e.bridge.linked.place(threadId)).toEqual({ kind: 'suggestion', parentId: forumId });
    }
    // The card of the post (the id of the post) is not saved, the answer of Vik is.
    expect((await messagesIn(post1)).map((m) => m.discordMessageId)).toEqual([reply]);
    expect(await messagesIn(post2)).toEqual([]);
    // Live: the card again is ignored, a new answer is saved.
    expect(await e.bridge.inbox.created(e.gw.chatOf(post2))).toBe('ignored');
    const live = e.gw.addChatMessage(post2, PERSONAS.dax.id, 'Me too');
    expect(await e.bridge.inbox.created(e.gw.chatOf(live))).toBe('saved');
    expect((await messagesIn(post2)).map((m) => m.discordMessageId)).toEqual([live]);
    // The row of the forum has no messages of its own: one said to be there is not saved.
    expect(await e.bridge.inbox.created({ ...e.gw.chatOf(live), id: '999', channelId: forumId })).toBe(
      'ignored',
    );
    expect(await messagesIn(forumId)).toEqual([]);
    // A second visit: already linked, no new webhook. No note and no audit at any step.
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('already');
    expect(hooksIn(forumId)).toHaveLength(1);
    expect(e.posted).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('takes the webhook of the forum from its row for a thread linked later', async () => {
    const { e, forumId, post1, post2, hooksIn, mustRow } = await setup();
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('linked');
    const create = vi.spyOn(e.gw, 'createWebhook');
    expect(await e.bridge.links.linkThread(post2, forumId)).toBe('linked');
    expect(create).not.toHaveBeenCalled();
    expect(hooksIn(forumId)).toHaveLength(1);
    expect((await mustRow(post2)).webhookId).toBe((await mustRow(forumId)).webhookId);
  });

  it('fails without a webhook of the forum: no row, and no thread of the forum asks again before LINK_RETRY_MS', async () => {
    const { e, forumId, post1, post2, row } = await setup();
    const create = vi.spyOn(e.gw, 'createWebhook');
    e.gw.failOn = 'createWebhook';
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('failed');
    expect(await row(forumId)).toBeUndefined();
    expect(await row(post1)).toBeUndefined();
    expect(e.bridge.linked.has(post1)).toBe(false);
    // Discord would answer now: a burst of visits, of this thread and of another of the forum, asks nothing.
    expect(
      await Promise.all([
        e.bridge.links.linkThread(post1, forumId),
        e.bridge.links.linkThread(post2, forumId),
      ]),
    ).toEqual(['failed', 'failed']);
    e.clock.now = new Date(e.clock.now.getTime() + LINK_RETRY_MS - 1);
    expect(await e.bridge.links.linkThread(post2, forumId)).toBe('failed');
    expect(create).toHaveBeenCalledTimes(1);
    e.clock.now = new Date(e.clock.now.getTime() + 1);
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('linked');
    expect(await e.bridge.links.linkThread(post2, forumId)).toBe('linked');
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('waits LINK_RETRY_MS also when the row of the forum could not be written, its webhook deleted', async () => {
    const { e, forumId, post1, hooksIn, row } = await setup();
    const create = vi.spyOn(e.gw, 'createWebhook');
    const insert = vi.spyOn(e.bridge.repo, 'insertChannel').mockRejectedValueOnce(new Error('db down'));
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('failed');
    insert.mockRestore();
    expect(hooksIn(forumId)).toEqual([]);
    expect(await row(forumId)).toBeUndefined();
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('failed');
    expect(create).toHaveBeenCalledTimes(1);
    e.clock.now = new Date(e.clock.now.getTime() + LINK_RETRY_MS);
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('linked');
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('makes a new webhook for the forum and its threads when the token of the forum no longer opens', async () => {
    const { e, forumId, post1, post2, hooksIn, mustRow } = await setup();
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('linked');
    const old = await mustRow(forumId);
    // A rotated DISCORD_CLIENT_SECRET: the token was sealed with another key.
    const otherKey = new WebhookVault(Buffer.alloc(32, 7));
    await db
      .update(portalChannels)
      .set({ webhookTokenEnc: otherKey.seal(forumId, 'token') })
      .where(eq(portalChannels.channelId, forumId));

    expect(await e.bridge.links.linkThread(post2, forumId)).toBe('linked');

    const hooks = hooksIn(forumId);
    expect(hooks.map((h) => h.id)).not.toContain(old.webhookId);
    expect(hooks).toHaveLength(1);
    for (const id of [forumId, post1, post2]) expect((await mustRow(id)).webhookId).toBe(hooks[0]?.id);
    expect(e.bridge.vault.open(await mustRow(post2))).toEqual({
      id: hooks[0]?.id,
      token: hooks[0]?.token,
      threadId: post2,
    });
    expect(e.posted).toEqual([bridgeStrings.webhookRecreated(forumId)]);
  });

  it('stores nothing that tells who wrote an anonymous suggestion', async () => {
    const { e, sasha, forumId, post1, messagesIn } = await setup();
    e.gw.addChatMessage(post1, PERSONAS.vik.id, 'Agreed');
    await e.bridge.links.linkThread(post1, forumId);
    const rows = await db
      .select()
      .from(portalChannels)
      .where(inArray(portalChannels.channelId, [forumId, post1]));
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.linkedBy).toBeNull();
    const stored = JSON.stringify([rows, await messagesIn(post1), await db.select().from(auditLog)]);
    expect(stored).not.toContain(sasha.id);
    expect(stored).not.toContain('Sasha');
    expect(e.posted).toEqual([]);
  });
});

describe('the webhook of the forum, recreated', () => {
  it('once for the forum and its threads when two threads ask at once: one webhook, one note', async () => {
    const { e, sasha, olga, forumId, post1, post2, hooksIn, mustRow, contentsOnDiscord, say, linkBoth } =
      await setup();
    await linkBoth();
    const old = (await mustRow(forumId)).webhookId;
    e.gw.webhooks.delete(old);
    const sashaCookie = await e.portalCookie(sasha.id);
    const olgaCookie = await e.portalCookie(olga.id);
    // The new webhook is made only after both messages were refused with the old one: both ask during the recreation.
    const exec = vi.spyOn(e.gw, 'executeWebhook');
    const real = e.gw.createWebhook.bind(e.gw);
    const create = vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (...args) => {
      await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(2), { interval: 1 });
      return real(...args);
    });

    const [a, b] = await Promise.all([
      say(sashaCookie, post1, 'From Sasha'),
      say(olgaCookie, post2, 'From Olga'),
    ]);
    await e.bridge.outbox.idle();

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(contentsOnDiscord(post1)).toEqual(['card of Idea of Sasha', 'From Sasha']);
    expect(contentsOnDiscord(post2)).toEqual(['card of Idea of Olga', 'From Olga']);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toBe(forumId);
    const hooks = hooksIn(forumId);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]?.id).not.toBe(old);
    for (const id of [forumId, post1, post2]) expect((await mustRow(id)).webhookId).toBe(hooks[0]?.id);
    expect(e.bridge.vault.open(await mustRow(post2))).toEqual({
      id: hooks[0]?.id,
      token: hooks[0]?.token,
      threadId: post2,
    });
    expect(e.posted.filter((t) => t.includes('stopped working'))).toEqual([
      bridgeStrings.webhookRecreated(forumId),
    ]);
  });

  it('a thread that read the old webhook before the recreation ended takes the new one: no second webhook', async () => {
    const { e, sasha, olga, forumId, post1, post2, hooksIn, mustRow, contentsOnDiscord, say, linkBoth } =
      await setup();
    await linkBoth();
    const old = (await mustRow(forumId)).webhookId;
    e.gw.webhooks.delete(old);
    const sashaCookie = await e.portalCookie(sasha.id);
    const olgaCookie = await e.portalCookie(olga.id);
    // The message of Olga reads the row of its thread (the old webhook), then waits until the recreation asked by the
    // message of Sasha is over before Discord refuses it.
    const real = e.gw.executeWebhook.bind(e.gw);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const exec = vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (hook, payload) => {
      if (hook.threadId === post2 && hook.id === old) await gate;
      return real(hook, payload);
    });
    const create = vi.spyOn(e.gw, 'createWebhook');

    expect((await say(olgaCookie, post2, 'From Olga')).status).toBe(201);
    await vi.waitFor(
      () =>
        expect(exec).toHaveBeenCalledWith(expect.objectContaining({ threadId: post2 }), expect.anything()),
      {
        interval: 1,
      },
    );
    expect((await say(sashaCookie, post1, 'From Sasha')).status).toBe(201);
    await vi.waitFor(() => expect(contentsOnDiscord(post1)).toContain('From Sasha'), { interval: 1 });
    release();
    await e.bridge.outbox.idle();

    expect(contentsOnDiscord(post2)).toEqual(['card of Idea of Olga', 'From Olga']);
    expect(create).toHaveBeenCalledTimes(1);
    const hooks = hooksIn(forumId);
    expect(hooks).toHaveLength(1);
    for (const id of [forumId, post1, post2]) expect((await mustRow(id)).webhookId).toBe(hooks[0]?.id);
    expect(e.posted.filter((t) => t.includes('stopped working'))).toEqual([
      bridgeStrings.webhookRecreated(forumId),
    ]);
  });

  it('moves to the new webhook, at its first message, a thread linked during a recreation with the old one', async () => {
    const { e, sasha, olga, forumId, post1, post2, hooksIn, mustRow, contentsOnDiscord, say } = await setup();
    expect(await e.bridge.links.linkThread(post1, forumId)).toBe('linked');
    const w1 = (await mustRow(forumId)).webhookId;
    e.gw.webhooks.delete(w1);
    const sashaCookie = await e.portalCookie(sasha.id);
    const olgaCookie = await e.portalCookie(olga.id);
    // The link of post2 reads the row of the forum (W1), then writes its own row only after a message of Sasha in post1
    // has recreated the webhook of the forum (W2).
    const realInsert = e.bridge.repo.insertChannel.bind(e.bridge.repo);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let reached = false;
    const insert = vi.spyOn(e.bridge.repo, 'insertChannel').mockImplementation(async (r) => {
      if (r.channelId === post2) {
        reached = true;
        await gate;
      }
      return realInsert(r);
    });
    const linking = e.bridge.links.linkThread(post2, forumId);
    await vi.waitFor(() => expect(reached).toBe(true), { interval: 1 });
    expect((await say(sashaCookie, post1, 'From Sasha')).status).toBe(201);
    await e.bridge.outbox.idle();
    const w2 = (await mustRow(forumId)).webhookId;
    expect(w2).not.toBe(w1);
    release();
    expect(await linking).toBe('linked');
    insert.mockRestore();
    // The race: the row of post2 holds the copy of the deleted webhook.
    expect((await mustRow(post2)).webhookId).toBe(w1);

    // The first message of Olga: refused with W1, sent with W2, and the row of post2 passes to W2.
    const exec = vi.spyOn(e.gw, 'executeWebhook');
    const first = await say(olgaCookie, post2, 'From Olga');
    const { message } = (await first.json()) as { message: { id: string } };
    await e.bridge.outbox.idle();
    expect((await e.bridge.repo.message(Number(message.id)))?.status).toBe('sent');
    expect(exec.mock.calls.map((c) => c[0].id)).toEqual([w1, w2]);
    expect((await mustRow(post2)).webhookId).toBe(w2);
    expect(e.bridge.vault.open(await mustRow(post2))).toEqual({
      id: w2,
      token: e.gw.webhooks.get(w2)?.token,
      threadId: post2,
    });
    // Its message can be edited: only the webhook that wrote it can, and the row now opens that one.
    const edited = await e.portalSend(
      'PATCH',
      `/api/portal/messages/${message.id}`,
      { content: 'From Olga!' },
      olgaCookie,
    );
    expect(edited.status).toBe(200);
    // The next message goes with one call.
    exec.mockClear();
    expect((await say(olgaCookie, post2, 'Again')).status).toBe(201);
    await e.bridge.outbox.idle();
    expect(exec.mock.calls.map((c) => c[0])).toEqual([expect.objectContaining({ id: w2, threadId: post2 })]);
    // W2 deleted too: post2 itself asks for a new webhook of the forum, which takes the whole family.
    e.gw.webhooks.delete(w2);
    const create = vi.spyOn(e.gw, 'createWebhook');
    e.posted.length = 0;
    expect((await say(olgaCookie, post2, 'Third')).status).toBe(201);
    await e.bridge.outbox.idle();
    expect(create).toHaveBeenCalledTimes(1);
    const hooks = hooksIn(forumId);
    expect(hooks).toHaveLength(1);
    for (const id of [forumId, post1, post2]) expect((await mustRow(id)).webhookId).toBe(hooks[0]?.id);
    expect(contentsOnDiscord(post2)).toEqual(['card of Idea of Olga', 'From Olga!', 'Again', 'Third']);
    expect(e.posted).toEqual([bridgeStrings.webhookRecreated(forumId)]);
  });

  it('gives the ref of a thread with its thread_id, and of the forum without', async () => {
    const { e, forumId, post1, mustRow, linkBoth } = await setup();
    await linkBoth();
    const current = async () => {
      const id = (await mustRow(forumId)).webhookId;
      return { id, token: e.gw.webhooks.get(id)?.token };
    };
    const thread = await e.bridge.links.recreateWebhook(post1);
    expect(thread).toEqual({ ...(await current()), threadId: post1 });
    const forum = await e.bridge.links.recreateWebhook(forumId);
    expect(forum).toEqual(await current());
    expect(forum).not.toHaveProperty('threadId');
  });
});

describe('the threads leave the portal', () => {
  it('with their forum: dropDeleted of the forum takes its threads and their messages, with no note', async () => {
    const { e, forumId, post1, post2, row, messagesIn, linkBoth } = await setup();
    e.gw.addChatMessage(post1, PERSONAS.vik.id, 'Agreed');
    await linkBoth();
    expect(await messagesIn(post1)).toHaveLength(1);

    await e.bridge.links.dropDeleted(forumId);

    for (const id of [forumId, post1, post2]) {
      expect(await row(id)).toBeUndefined();
      expect(e.bridge.linked.has(id)).toBe(false);
    }
    expect(await messagesIn(post1)).toEqual([]);
    expect(e.posted).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('one by one: dropDeleted of a thread (ThreadDelete) leaves the forum and the other thread', async () => {
    const { e, forumId, post1, post2, row, linkBoth } = await setup();
    await linkBoth();
    await e.bridge.links.dropDeleted(post1);
    expect(await row(post1)).toBeUndefined();
    expect(e.bridge.linked.has(post1)).toBe(false);
    expect(await row(post2)).toBeDefined();
    expect(await row(forumId)).toBeDefined();
    expect(e.posted).toEqual([]);
  });

  it('not at the start: dropMissing keeps the threads (not in the view), and drops them with a forum gone', async () => {
    const { e, forumId, post1, post2, row, linkBoth } = await setup();
    await linkBoth();
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    for (const id of [forumId, post1, post2]) expect(await row(id)).toBeDefined();
    expect(e.bridge.linked.has(post1)).toBe(true);

    e.gw.channels.delete(forumId);
    expect(await e.bridge.links.dropMissing()).toEqual([forumId]);
    for (const id of [forumId, post1, post2]) expect(await row(id)).toBeUndefined();
    expect(e.posted).toEqual([]);
  });
});

describe('the recovery of a thread after a restart', () => {
  it('saves what was written in the post meanwhile, never its first message, and never reads the forum', async () => {
    const { e, forumId, post1, row, mustRow, messagesIn } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    const one = e.gw.addChatMessage(post1, PERSONAS.vik.id, 'one');
    const two = e.gw.addChatMessage(post1, PERSONAS.dax.id, 'two');
    // The recovery starts before the card of the post.
    await db
      .update(portalChannels)
      .set({ lastMessageId: (BigInt(post1) - 1n).toString() })
      .where(eq(portalChannels.channelId, post1));
    const after = vi.spyOn(e.gw, 'messagesAfter');

    await e.bridge.inbox.catchUp();

    expect((await messagesIn(post1)).map((m) => m.discordMessageId)).toEqual([one, two]);
    expect((await mustRow(post1)).lastMessageId).toBe(two);
    expect(after.mock.calls.map((c) => c[0])).toContain(post1);
    expect(after.mock.calls.map((c) => c[0])).not.toContain(forumId);
    expect((await row(forumId))?.lastMessageId).toBeNull();
  });

  it('does not read the threads of the suggestions that are closed, and still reads the open ones', async () => {
    const { e, forumId, post1, post2 } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    await e.bridge.links.linkThread(post2, forumId);
    await db.update(suggestions).set({ status: 'rejected' }).where(eq(suggestions.threadId, post1));
    const after = vi.spyOn(e.gw, 'messagesAfter');
    await e.bridge.inbox.catchUp();
    const read = after.mock.calls.map((c) => c[0]);
    expect(read).not.toContain(post1);
    expect(read).toContain(post2);
  });

  it('drops the row of a post deleted while the bot was off, with no warning', async () => {
    const { e, forumId, post1, post2, row } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    await e.bridge.links.linkThread(post2, forumId);
    await e.gw.deletePost(post1);
    const warn = vi.spyOn(e.logger, 'warn');
    await e.bridge.inbox.catchUp();
    expect(await row(post1)).toBeUndefined();
    expect(await row(post2)).toBeDefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('never reads the forum, even with a position in its row (a forum has no messages of its own)', async () => {
    const { e, forumId, post1 } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    await db.update(portalChannels).set({ lastMessageId: '1' }).where(eq(portalChannels.channelId, forumId));
    const after = vi.spyOn(e.gw, 'messagesAfter');
    const warn = vi.spyOn(e.logger, 'warn');
    await e.bridge.inbox.catchUp();
    expect(after.mock.calls.map((c) => c[0])).not.toContain(forumId);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the row of a closed suggestion it does not read', async () => {
    const { e, forumId, post1, row } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    await db.update(suggestions).set({ status: 'rejected' }).where(eq(suggestions.threadId, post1));
    await e.bridge.inbox.catchUp();
    expect(await row(post1)).toBeDefined();
  });

  it('keeps the row and warns when the read of a post fails for a moment', async () => {
    const { e, forumId, post1, row } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    vi.spyOn(e.gw, 'messagesAfter').mockRejectedValueOnce(new Error('Discord did not answer'));
    const warn = vi.spyOn(e.logger, 'warn');
    await e.bridge.inbox.catchUp();
    expect(await row(post1)).toBeDefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: post1 }),
      'portal chat: catch-up failed',
    );
  });

  it('keeps the row and warns when Discord cannot say whether the post exists', async () => {
    const { e, forumId, post1, row } = await setup();
    await e.bridge.links.linkThread(post1, forumId);
    vi.spyOn(e.gw, 'messagesAfter').mockRejectedValueOnce(new Error('Discord did not answer'));
    vi.spyOn(e.gw, 'getPost').mockRejectedValueOnce(new Error('Discord did not answer'));
    const warn = vi.spyOn(e.logger, 'warn');
    await e.bridge.inbox.catchUp();
    expect(await row(post1)).toBeDefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: post1 }),
      'portal chat: catch-up failed',
    );
  });
});
