import { DiscordAPIError } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, suggestions } from '../../../src/core/db/schema.ts';
import { ThreadArchivedError } from '../../../src/core/gateway/errors.ts';
import { eraseBridgeData } from '../../../src/modules/bridge/erase.ts';
import type { ChatMessageEvent } from '../../../src/modules/portal/api/types.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** A post of #suggestions of Sasha (open), the row of the forum with its webhook and the row of the thread. */
async function setup() {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100 });
  const { bridge } = e;
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
  const threadId = await e.gw.createPost(forumId, {
    name: 'Idea',
    message: { content: 'card', allowedMentions: { parse: [] } },
    tagIds: [],
  });
  await db.insert(suggestions).values({
    allianceId: e.elm.id,
    authorId: sasha.id,
    anonymous: false,
    title: 'Idea',
    body: 'card',
    authorName: 'Sasha',
    status: 'open',
    threadId,
    createdAt: e.clock.now,
  });
  const hook = await e.gw.createWebhook(forumId, 'Test portal', null);
  await bridge.repo.insertChannel({
    channelId: forumId,
    kind: 'suggestion',
    parentId: null,
    webhookId: hook.id,
    webhookTokenEnc: bridge.vault.seal(forumId, hook.token),
    linkedBy: null,
    linkedAt: e.clock.now,
  });
  bridge.linked.add(forumId, { kind: 'suggestion', parentId: null });
  await bridge.repo.insertChannel({
    channelId: threadId,
    kind: 'suggestion',
    parentId: forumId,
    webhookId: hook.id,
    webhookTokenEnc: bridge.vault.seal(threadId, hook.token),
    linkedBy: null,
    linkedAt: e.clock.now,
  });
  bridge.linked.add(threadId, { kind: 'suggestion', parentId: forumId });
  const say = async (content: string) => {
    const res = await e.portalSend('POST', `/api/portal/channels/${threadId}/messages`, { content }, cookie);
    const body = (await res.json()) as { message: ChatMessageEvent['message'] };
    await bridge.outbox.idle();
    return { status: res.status, id: body.message.id };
  };
  const rowOf = async (id: string) => (await bridge.repo.message(Number(id))) ?? null;
  return { ...e, sasha, cookie, forumId, threadId, hook, say, rowOf };
}

describe('webhooks in the threads of #suggestions', () => {
  it('writes into the post as "Sasha · portal"', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    expect(sent.status).toBe(201);
    expect((await e.rowOf(sent.id))?.status).toBe('sent');
    const [m] = [...e.gw.messages.values()].filter((x) => x.webhookId !== undefined);
    expect(m).toMatchObject({ channelId: e.threadId, username: 'Sasha · portal' });
    expect(m?.payload.content).toBe('Me too');
  });

  it('opens an archived post and tries once more; the message is sent once', async () => {
    const e = await setup();
    e.gw.archivedRefusals = 1;
    const update = vi.spyOn(e.gw, 'updatePost');
    const sent = await e.say('Me too');
    expect((await e.rowOf(sent.id))?.status).toBe('sent');
    expect(update).toHaveBeenCalledWith(e.threadId, {});
    expect(e.gw.posts.get(e.threadId)?.archived).toBe(false);
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card', 'Me too']);
    expect(e.gw.archivedRefusals).toBe(0);
    // The lock is read from Discord, not from the cache of discord.js, which keeps an archived post for hours.
    expect(e.gw.freshPostReads).toContain(e.threadId);
  });

  it('tries only once more: a second refusal as archived fails the message, with no wait', async () => {
    const e = await setup();
    e.gw.archivedRefusals = 2;
    const update = vi.spyOn(e.gw, 'updatePost');
    const sent = await e.say('Me too');
    expect(update).toHaveBeenCalledTimes(1);
    expect((await e.rowOf(sent.id))?.status).toBe('failed');
    expect(e.sleeps).toEqual([]);
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card']);
  });

  it('fails at once in a post deleted on Discord (10003, a refusal): one attempt, no wait, the row stays', async () => {
    const e = await setup();
    await e.gw.deletePost(e.threadId);
    const exec = vi.spyOn(e.gw, 'executeWebhook');
    const sent = await e.say('Me too');
    expect(sent.status).toBe(201);
    expect((await e.rowOf(sent.id))?.status).toBe('failed');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(e.sleeps).toEqual([]);
    // ThreadDelete, or the first visit of the page of the suggestion, takes the thread out of the portal.
    expect(await e.bridge.repo.channel(e.threadId)).not.toBeNull();
  });

  it('in a post deleted on Discord, an edit is refused (10003) and a delete takes the row through the bot', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    const discordId = (await e.rowOf(sent.id))!.discordMessageId!;
    await e.gw.deletePost(e.threadId);
    const patched = await e.portalSend(
      'PATCH',
      `/api/portal/messages/${sent.id}`,
      { content: 'Me too!' },
      e.cookie,
    );
    expect(patched.status).toBe(422);
    expect(((await patched.json()) as { error: { key: string } }).error.key).toBe('chat.notEditable');
    expect(await e.rowOf(sent.id)).not.toBeNull();
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    const deleted = await e.portalSend('DELETE', `/api/portal/messages/${sent.id}`, {}, e.cookie);
    expect(deleted.status).toBe(204);
    expect(bot).toHaveBeenCalledWith(e.threadId, discordId);
    expect(await e.rowOf(sent.id)).toBeNull();
  });

  it('fails at once on a locked post (no reopening, no wait) while the suggestion is still open', async () => {
    const e = await setup();
    e.gw.posts.get(e.threadId)!.locked = true;
    const update = vi.spyOn(e.gw, 'updatePost');
    const sent = await e.say('Me too');
    expect(sent.status).toBe(201);
    expect((await e.rowOf(sent.id))?.status).toBe('failed');
    expect(e.sleeps).toEqual([]);
    expect(update).not.toHaveBeenCalled();
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card']);
  });

  it('edits and deletes a message of the portal in the post with the webhook and its thread_id', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    const edit = vi.spyOn(e.gw, 'editWebhookMessage');
    const del = vi.spyOn(e.gw, 'deleteWebhookMessage');
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    const patched = await e.portalSend(
      'PATCH',
      `/api/portal/messages/${sent.id}`,
      { content: 'Me too!' },
      e.cookie,
    );
    expect(patched.status).toBe(200);
    expect(edit.mock.calls[0]?.[0]).toMatchObject({ id: e.hook.id, threadId: e.threadId });
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card', 'Me too!']);
    const deleted = await e.portalSend('DELETE', `/api/portal/messages/${sent.id}`, {}, e.cookie);
    expect(deleted.status).toBe(204);
    expect(del.mock.calls[0]?.[0]).toMatchObject({ id: e.hook.id, threadId: e.threadId });
    expect(bot).not.toHaveBeenCalled();
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card']);
    expect(
      await db
        .select()
        .from(bridgeMessages)
        .where(eq(bridgeMessages.id, Number(sent.id))),
    ).toEqual([]);
  });

  it('"Delete my data": a locked post refuses the webhook and the bot deletes the message', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    const row = await e.rowOf(sent.id);
    const discordId = row!.discordMessageId!;
    // A suggestion closed and archived: locked and archived, the webhook cannot delete.
    e.gw.posts.get(e.threadId)!.locked = true;
    e.gw.posts.get(e.threadId)!.archived = true;
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    await eraseBridgeData(e.bridge, e.sasha.id);
    for (let i = 0; i < 6; i++) if ((await e.bridge.deps.scheduler.tick(e.clock.now)) === 0) break;
    expect(bot).toHaveBeenCalledWith(e.threadId, discordId);
    expect(e.gw.messages.has(discordId)).toBe(false);
  });

  it('"Delete my data": an archived post that refuses the webhook is deleted by the bot too', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    const discordId = (await e.rowOf(sent.id))!.discordMessageId!;
    // The fake refuses deletions only in a locked post: Discord's answer in an archived one is unverified.
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(new ThreadArchivedError(e.threadId));
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    await e.bridge.outbox.deleteOnDiscord(e.threadId, discordId, true);
    expect(bot).toHaveBeenCalledWith(e.threadId, discordId);
    expect(e.gw.messages.has(discordId)).toBe(false);
  });

  it('edits a message in an archived post: it opens once and the text changes', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    e.gw.posts.get(e.threadId)!.archived = true;
    const update = vi.spyOn(e.gw, 'updatePost');
    const res = await e.portalSend(
      'PATCH',
      `/api/portal/messages/${sent.id}`,
      { content: 'Me too!' },
      e.cookie,
    );
    expect(res.status).toBe(200);
    expect(update).toHaveBeenCalledTimes(1);
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card', 'Me too!']);
  });

  it('refuses to edit in a locked post as a message that cannot be edited', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    e.gw.posts.get(e.threadId)!.locked = true;
    const res = await e.portalSend(
      'PATCH',
      `/api/portal/messages/${sent.id}`,
      { content: 'Me too!' },
      e.cookie,
    );
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { key: string } }).error.key).toBe('chat.notEditable');
    expect(e.gw.messagesIn(e.threadId).map((m) => m.content)).toEqual(['card', 'Me too']);
  });

  it('a post locked and archived stays locked: send and edit fail at once, delete goes to the bot', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    const post = e.gw.posts.get(e.threadId)!;
    post.locked = true;
    post.archived = true;
    const update = vi.spyOn(e.gw, 'updatePost');
    // The fake answers a write in a locked post as locked; a real archived one may answer 50083 first: simulate it.
    const exec = vi.spyOn(e.gw, 'executeWebhook').mockRejectedValue(new ThreadArchivedError(e.threadId));
    const failed = await e.say('Again');
    expect((await e.rowOf(failed.id))?.status).toBe('failed');
    exec.mockRestore();
    const res = await e.portalSend('PATCH', `/api/portal/messages/${sent.id}`, { content: 'x' }, e.cookie);
    expect(res.status).toBe(422);
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    const deleted = await e.portalSend('DELETE', `/api/portal/messages/${sent.id}`, {}, e.cookie);
    expect(deleted.status).toBe(204);
    expect(bot).toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(e.gw.posts.get(e.threadId)?.archived).toBe(true);
  });

  it('a refusal of the webhook in a thread that is not a lock (a 50001) goes to the bot too', async () => {
    const e = await setup();
    const sent = await e.say('Me too');
    const discordId = (await e.rowOf(sent.id))!.discordMessageId!;
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(
      new DiscordAPIError({ code: 50001, message: 'Missing Access' }, 50001, 403, 'DELETE', 'webhook', {}),
    );
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    await e.bridge.outbox.deleteOnDiscord(e.threadId, discordId, true);
    expect(bot).toHaveBeenCalledWith(e.threadId, discordId);
    expect(e.gw.messages.has(discordId)).toBe(false);
  });
});
