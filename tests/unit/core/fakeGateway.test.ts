import { AttachmentBuilder, EmbedBuilder, PermissionFlagsBits as P } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  ChannelGoneError,
  ThreadArchivedError,
  ThreadLockedError,
  TooManyWebhooksError,
  WebhookGoneError,
} from '../../../src/core/gateway/errors.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { IdentityLeakError } from '../../../src/core/gateway/userIds.ts';
import { testIdentity } from '../../helpers/people.ts';

/** The fake stands in for Discord in every service test: its ticket helpers must behave the same way. */
async function ticketChannel(gw: FakeGateway): Promise<string> {
  const parentId = await gw.createCategory('🎫 TICKETS', []);
  return gw.createChannel({
    name: 'ticket-0001-support',
    type: 'text',
    parentId,
    overwrites: [{ id: 'everyone', type: 'role', allow: 0n, deny: P.ViewChannel }],
  });
}

describe('FakeGateway ticket helpers', () => {
  it('adds to one member overwrite and keeps the others, like a Discord edit', async () => {
    const gw = new FakeGateway();
    const id = await ticketChannel(gw);
    await gw.allowMember(id, 'u1', P.ViewChannel);
    await gw.allowMember(id, 'u1', P.SendMessages);
    expect(gw.channels.get(id)?.overwrites).toEqual([
      { id: 'everyone', type: 'role', allow: 0n, deny: P.ViewChannel },
      { id: 'u1', type: 'member', allow: P.ViewChannel | P.SendMessages, deny: 0n },
    ]);
  });

  it('reads messages back oldest first, with authors, times, files and embeds', async () => {
    const gw = new FakeGateway();
    const id = await ticketChannel(gw);
    gw.addMember('u1', { displayName: 'Frosty' });
    gw.now = () => new Date('2026-12-01T10:00:00Z');
    const card = new EmbedBuilder().setTitle('Card').addFields({ name: 'Topic', value: 'Bug' });
    await gw.sendMessage(id, { embeds: [card], allowedMentions: { parse: [] } });
    gw.now = () => new Date('2026-12-01T10:05:00Z');
    gw.userMessage(id, 'u1', 'hello', ['shot.png']);
    const { messages, truncated } = await gw.fetchMessages(id, 10);
    expect(truncated).toBe(false);
    expect(messages.map((m) => [m.authorName, m.authorBot, m.createdAt.toISOString(), m.content])).toEqual([
      ['Test Bot', true, '2026-12-01T10:00:00.000Z', ''],
      ['Frosty', false, '2026-12-01T10:05:00.000Z', 'hello'],
    ]);
    expect(messages[0]?.embeds).toEqual([
      { title: 'Card', description: null, fields: [{ name: 'Topic', value: 'Bug' }] },
    ]);
    expect(messages[1]?.attachments).toEqual(['shot.png']);
    expect((await gw.fetchMessages(id, 1)).truncated).toBe(true);
    expect(await gw.lastMessageAt(id)).toEqual(new Date('2026-12-01T10:05:00Z'));
  });

  it('names the files the bot attaches, and has no last message without messages or channel', async () => {
    const gw = new FakeGateway();
    const id = await ticketChannel(gw);
    expect(await gw.lastMessageAt(id)).toBeNull();
    const file = new AttachmentBuilder(Buffer.from('x'), { name: 'ticket-0001-support.txt' });
    await gw.sendMessage(id, { files: [file], allowedMentions: { parse: [] } });
    expect((await gw.fetchMessages(id, 10)).messages[0]?.attachments).toEqual(['ticket-0001-support.txt']);
    expect(await gw.lastMessageAt('missing')).toBeNull();
  });
});

describe('FakeGateway roles', () => {
  it('creates roles at the bottom, with only permissions the bot has, like Discord', async () => {
    const gw = new FakeGateway();
    gw.botPermissions = P.ManageMessages;
    await expect(gw.createRole('Helper', P.KickMembers)).rejects.toThrow('Missing Permissions');
    const id = await gw.createRole('Helper', P.ManageMessages);
    expect(gw.roles.get(id)).toMatchObject({ position: 1, permissions: P.ManageMessages });
    await expect(gw.setRolePermissions(id, P.BanMembers)).rejects.toThrow('Missing Permissions');
    await gw.setRolePermissions(id, 0n);
    expect(gw.roles.get(id)?.permissions).toBe(0n);
    expect((await gw.snapshot()).botPermissions).toBe(P.ManageMessages);
  });
});

describe('FakeGateway replies', () => {
  it('replies to a message in its channel, with the names of its files, and not to a message that is gone', async () => {
    const gw = new FakeGateway();
    const id = await ticketChannel(gw);
    const original = gw.userMessage(id, 'u1', 'Hola');
    const payload = { content: 'Hello', allowedMentions: { parse: [], repliedUser: false } };
    const reply = await gw.replyTo(id, original, payload);
    expect(gw.messages.get(reply)).toMatchObject({
      channelId: id,
      authorId: 'bot',
      replyTo: original,
      payload,
      attachments: [],
    });
    const file = new AttachmentBuilder(Buffer.from('x'), { name: 'translation.txt' });
    const withFile = await gw.replyTo(id, original, { files: [file], allowedMentions: { parse: [] } });
    expect(gw.messages.get(withFile)?.attachments).toEqual(['translation.txt']);
    await gw.deleteMessage(id, original);
    await expect(gw.replyTo(id, original, payload)).rejects.toThrow(/Unknown message/);
  });
});

describe('FakeGateway forum helpers', () => {
  async function forum(gw: FakeGateway): Promise<string> {
    const parentId = await gw.createCategory('📢 COMMUNITY', []);
    return gw.createChannel({ name: 'suggestions', type: 'forum', parentId });
  }

  it('keeps the ids of the tags it is given and numbers the new ones', async () => {
    const gw = new FakeGateway();
    const id = await forum(gw);
    expect(await gw.forumTags(id)).toEqual([]);
    const [open] = await gw.setForumTags(id, [{ name: 'Open', moderated: true }]);
    const saved = await gw.setForumTags(id, [
      { id: open?.id, name: 'Open', moderated: true },
      { name: 'ELM', moderated: true },
    ]);
    expect(saved.map((t) => [t.id === open?.id, t.name])).toEqual([
      [true, 'Open'],
      [false, 'ELM'],
    ]);
    expect(gw.channels.get(id)?.tags).toEqual(saved);
    const tooMany = Array.from({ length: 21 }, (_, i) => ({ name: `t${i}`, moderated: true }));
    await expect(gw.setForumTags(id, tooMany)).rejects.toThrow(/at most 20/);
    const parentId = gw.channels.get(id)?.parentId ?? '';
    expect(
      await gw.forumTags(await gw.createChannel({ name: 'general', type: 'text', parentId })),
    ).toBeNull();
  });

  it('creates posts whose first message has the id of the post, outside the channel list', async () => {
    const gw = new FakeGateway();
    const id = await forum(gw);
    const [open] = await gw.setForumTags(id, [{ name: 'Open', moderated: true }]);
    const postId = await gw.createPost(id, {
      name: 'More bear traps',
      message: { content: 'hello', allowedMentions: { parse: [] } },
      tagIds: [open?.id ?? ''],
    });
    expect(gw.messages.get(postId)).toMatchObject({ channelId: postId, payload: { content: 'hello' } });
    expect(await gw.getPost(postId)).toEqual({
      id: postId,
      forumId: id,
      title: 'More bear traps',
      ownerId: gw.botUserId,
      createdAt: expect.any(Date),
      tagIds: [open?.id],
      locked: false,
      archived: false,
      pinned: false,
      archivedAt: null,
    });
    expect((await gw.snapshot()).channels.has(postId)).toBe(false);
    await expect(
      gw.createPost(id, { name: 'x', message: { allowedMentions: { parse: [] } }, tagIds: ['nope'] }),
    ).rejects.toThrow(/Unknown tag/);
  });

  it('unarchives a post when it is changed or written in, and forgets a deleted one', async () => {
    const gw = new FakeGateway();
    const postId = await gw.createPost(await forum(gw), {
      name: 'Panel',
      message: { allowedMentions: { parse: [] } },
      tagIds: [],
    });
    const post = gw.posts.get(postId);
    if (!post) throw new Error('fixture');
    post.archived = true;
    expect(await gw.updatePost(postId, { locked: true, pinned: true })).toBe(true);
    expect(await gw.getPost(postId)).toMatchObject({ locked: true, pinned: true, archived: false });
    post.archived = true;
    await gw.sendMessage(postId, { content: 'status', allowedMentions: { parse: [] } });
    expect(post.archived).toBe(false);
    expect(await gw.deletePost(postId)).toBe(true);
    expect(gw.messagesIn(postId)).toEqual([]);
    expect(await gw.getPost(postId)).toBeNull();
    expect(await gw.updatePost(postId, { locked: false })).toBe(false);
    expect(await gw.deletePost(postId)).toBe(false);
  });

  it('cannot create a forum without the Community feature', async () => {
    const gw = new FakeGateway();
    gw.community = false;
    await expect(forum(gw)).rejects.toThrow(/Community/);
    expect((await gw.snapshot()).community).toBe(false);
  });
});

describe('FakeGateway chat helpers', () => {
  const payload = (content: string, username = 'Sasha · portal') => ({
    content,
    username,
    files: [],
    allowedMentions: { parse: [] as never[] },
  });

  it('writes the messages of a webhook with its id and the username', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    const hook = await gw.createWebhook(channel, 'Test portal', new Uint8Array([1]));
    expect(gw.webhooks.get(hook.id)).toMatchObject({ channelId: channel, name: 'Test portal', avatar: true });
    const sent = await gw.executeWebhook(hook, {
      ...payload('hi'),
      files: [{ name: 'a.png', data: new Uint8Array([7]) }],
    });
    expect(sent).toMatchObject({
      channelId: channel,
      authorId: hook.id,
      authorName: 'Sasha · portal',
      authorBot: true,
      webhookId: hook.id,
      content: 'hi',
      kind: 'message',
    });
    expect(sent.attachments.map((a) => a.name)).toEqual(['a.png']);
    expect(gw.webhookFiles.get(sent.id)).toEqual([{ name: 'a.png', data: new Uint8Array([7]) }]);
    expect(gw.chatOf(sent.id)).toEqual(sent);
  });

  it('reads a webhook message back with the name of the webhook, as Discord does', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    const hook = await gw.createWebhook(channel, 'Test portal', null);
    await gw.executeWebhook(hook, payload('hi'));
    const { messages } = await gw.fetchMessages(channel, 10);
    expect(messages.at(-1)).toMatchObject({ authorName: 'Sasha · portal', authorBot: true });
  });

  it('refuses an identity id in the payload before anything is written', async () => {
    const gw = new FakeGateway();
    const hook = await gw.createWebhook(await ticketChannel(gw), 'n', null);
    await expect(gw.executeWebhook(hook, payload('x', testIdentity('u1')))).rejects.toThrow('executeWebhook');
    expect(gw.messages.size).toBe(0);
  });

  it('refuses an identity id in the name of a webhook before one is made', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    await expect(gw.createWebhook(channel, `${testIdentity('u1')} · portal`, null)).rejects.toThrow(
      IdentityLeakError,
    );
    expect(gw.webhooks.size).toBe(0);
  });

  it('fails the next executions with failWebhookTimes', async () => {
    const gw = new FakeGateway();
    const hook = await gw.createWebhook(await ticketChannel(gw), 'n', null);
    gw.failWebhookTimes = 2;
    await expect(gw.executeWebhook(hook, payload('a'))).rejects.toThrow('simulated webhook failure');
    await expect(gw.executeWebhook(hook, payload('b'))).rejects.toThrow('simulated webhook failure');
    await expect(gw.executeWebhook(hook, payload('c'))).resolves.toMatchObject({ content: 'c' });
  });

  it('says the webhook is gone when it is deleted, has another token or its channel is deleted', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    const hook = await gw.createWebhook(channel, 'n', null);
    await expect(gw.executeWebhook({ ...hook, token: 'other' }, payload('a'))).rejects.toBeInstanceOf(
      WebhookGoneError,
    );
    expect(await gw.deleteWebhook(hook.id)).toBe(true);
    expect(await gw.deleteWebhook(hook.id)).toBe(false);
    await expect(gw.executeWebhook(hook, payload('a'))).rejects.toBeInstanceOf(WebhookGoneError);
    const second = await gw.createWebhook(channel, 'n', null);
    await gw.deleteChannel(channel);
    await expect(gw.executeWebhook(second, payload('a'))).rejects.toBeInstanceOf(WebhookGoneError);
    await expect(gw.createWebhook(channel, 'n', null)).rejects.toBeInstanceOf(ChannelGoneError);
  });

  it('allows 15 webhooks in a channel and refuses the sixteenth', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    for (let i = 0; i < 15; i++) await gw.createWebhook(channel, `w${i}`, null);
    await expect(gw.createWebhook(channel, 'w15', null)).rejects.toBeInstanceOf(TooManyWebhooksError);
  });

  it('edits and deletes the message of a webhook', async () => {
    const gw = new FakeGateway();
    const hook = await gw.createWebhook(await ticketChannel(gw), 'n', null);
    const sent = await gw.executeWebhook(hook, payload('a'));
    const edited = await gw.editWebhookMessage(hook, sent.id, {
      content: 'b',
      allowedMentions: { parse: [] },
    });
    expect(edited).toMatchObject({ content: 'b' });
    expect(edited?.editedAt).toBeInstanceOf(Date);
    expect(await gw.deleteWebhookMessage(hook, sent.id)).toBe(true);
    expect(await gw.deleteWebhookMessage(hook, sent.id)).toBe(false);
    expect(
      await gw.editWebhookMessage(hook, sent.id, { content: 'c', allowedMentions: { parse: [] } }),
    ).toBeNull();
    expect(await gw.chatMessage('x', sent.id)).toBeNull();
  });

  it('writes a webhook of a forum into a post with its threadId, as Discord does', async () => {
    const gw = new FakeGateway();
    const parentId = await gw.createCategory('📢 COMMUNITY', []);
    const forumId = await gw.createChannel({ name: 'suggestions', type: 'forum', parentId });
    const postId = await gw.createPost(forumId, {
      name: 'Idea',
      message: { content: 'first', allowedMentions: { parse: [] } },
      tagIds: [],
    });
    const hook = await gw.createWebhook(forumId, 'Test portal', null);
    const inPost = { ...hook, threadId: postId };
    const sent = await gw.executeWebhook(inPost, payload('me too'));
    expect(sent.channelId).toBe(postId);
    expect(gw.messagesIn(postId).map((m) => m.content)).toEqual(['first', 'me too']);
    expect((await gw.latestMessages(postId, 10)).map((m) => m.content)).toEqual(['first', 'me too']);
    expect((await gw.messagesAfter(postId, postId, 10)).messages.map((m) => m.content)).toEqual(['me too']);
    expect((await gw.chatMessage(postId, sent.id))?.content).toBe('me too');
    // An archived post opens again on a write.
    gw.posts.get(postId)!.archived = true;
    await gw.executeWebhook(inPost, payload('again'));
    expect(gw.posts.get(postId)?.archived).toBe(false);
    // Refused as archived while archivedRefusals lasts.
    gw.archivedRefusals = 1;
    await expect(gw.executeWebhook(inPost, payload('x'))).rejects.toBeInstanceOf(ThreadArchivedError);
    await expect(gw.executeWebhook(inPost, payload('x'))).resolves.toMatchObject({ content: 'x' });
    // A locked post refuses; a post that is not there, or of another forum, is an Unknown Channel (a 404, permanent).
    gw.posts.get(postId)!.locked = true;
    await expect(gw.executeWebhook(inPost, payload('y'))).rejects.toBeInstanceOf(ThreadLockedError);
    await expect(gw.executeWebhook({ ...hook, threadId: 'nope' }, payload('z'))).rejects.toMatchObject({
      code: 10003,
      status: 404,
    });
  });

  it('is as strict as Discord: a forum webhook needs a thread_id, edits and deletes check the post', async () => {
    const gw = new FakeGateway();
    const parentId = await gw.createCategory('📢 COMMUNITY', []);
    const forumId = await gw.createChannel({ name: 'suggestions', type: 'forum', parentId });
    const mk = (name: string) =>
      gw.createPost(forumId, {
        name,
        message: { content: 'first', allowedMentions: { parse: [] } },
        tagIds: [],
      });
    const postId = await mk('Idea');
    const other = await mk('Other');
    const hook = await gw.createWebhook(forumId, 'Test portal', null);
    await expect(gw.executeWebhook(hook, payload('x'))).rejects.toMatchObject({ code: 220001 });
    const inPost = { ...hook, threadId: postId };
    const sent = await gw.executeWebhook(inPost, payload('a'));
    const edit = { content: 'b', allowedMentions: { parse: [] as never[] } };
    // A message of another post is not found.
    expect(await gw.deleteWebhookMessage({ ...hook, threadId: other }, sent.id)).toBe(false);
    const post = gw.posts.get(postId)!;
    post.archived = true;
    await expect(gw.editWebhookMessage(inPost, sent.id, edit)).rejects.toBeInstanceOf(ThreadArchivedError);
    expect(post.archived).toBe(true);
    post.locked = true;
    await expect(gw.editWebhookMessage(inPost, sent.id, edit)).rejects.toBeInstanceOf(ThreadLockedError);
    // Locked and archived: no delete; locked but active: the delete passes.
    await expect(gw.deleteWebhookMessage(inPost, sent.id)).rejects.toBeInstanceOf(ThreadLockedError);
    post.archived = false;
    expect(await gw.deleteWebhookMessage(inPost, sent.id)).toBe(true);
    // A post deleted on Discord: an edit or a delete with its thread_id is an Unknown Channel (404), as a send.
    const gone = await mk('Gone');
    const inGone = { ...hook, threadId: gone };
    const there = await gw.executeWebhook(inGone, payload('c'));
    expect(await gw.deletePost(gone)).toBe(true);
    await expect(gw.editWebhookMessage(inGone, there.id, edit)).rejects.toMatchObject({
      code: 10003,
      status: 404,
    });
    await expect(gw.deleteWebhookMessage(inGone, there.id)).rejects.toMatchObject({
      code: 10003,
      status: 404,
    });
  });

  it('gives the permission view from its maps', async () => {
    const gw = new FakeGateway();
    const category = await gw.createCategory('c', []);
    const text = await gw.createChannel({ name: 'news', type: 'text', parentId: category });
    gw.announcements.add(text);
    const second = await gw.createChannel({ name: 'chat', type: 'text', parentId: category });
    const view = await gw.permissionView();
    expect(view.everyoneRoleId).toBe('everyone');
    expect(view.roles.get('bot-role')).toMatchObject({ name: 'Test Bot' });
    expect([...view.channels.keys()]).toEqual([category, text, second]);
    // The position is the index among the channels of the same category, as in discord.js.
    expect(view.channels.get(text)).toMatchObject({ type: 'announcement', parentId: category, position: 0 });
    expect(view.channels.get(second)).toMatchObject({ parentId: category, position: 1 });
    expect(view.channels.get(category)).toMatchObject({ type: 'category', position: 0 });
    expect(view.bot).toEqual({ id: 'bot', roleIds: ['bot-role'], administrator: false });
  });

  it('reads messages: the latest, after an id oldest first, truncated past the maximum', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    gw.addMember('u1');
    const ids = [1, 2, 3, 4].map((n) => gw.addChatMessage(channel, 'u1', `m${n}`));
    expect(await gw.latestMessages(channel, 0)).toEqual([]);
    expect((await gw.latestMessages(channel, 2)).map((m) => m.content)).toEqual(['m3', 'm4']);
    const after = await gw.messagesAfter(channel, ids[0] as string, 10);
    expect(after.messages.map((m) => m.content)).toEqual(['m2', 'm3', 'm4']);
    expect(after.truncated).toBe(false);
    const cut = await gw.messagesAfter(channel, ids[0] as string, 2);
    expect(cut.messages.map((m) => m.content)).toEqual(['m3', 'm4']);
    expect(cut.truncated).toBe(true);
  });

  it('keeps the chat details of a message and the timeout of a member', async () => {
    const gw = new FakeGateway();
    const channel = await ticketChannel(gw);
    const until = new Date('2026-12-01T10:00:00Z');
    gw.addMember('u1', { timeoutUntil: until });
    expect((await gw.getMember('u1'))?.timeoutUntil).toEqual(until);
    gw.addMember('u2');
    expect((await gw.getMember('u2'))?.timeoutUntil).toBeNull();
    const first = gw.addChatMessage(channel, 'u1', 'hello');
    const reaction = { emoji: { id: null, name: '🔥', animated: false }, count: 2 };
    const id = gw.addChatMessage(channel, 'u2', 'hey', {
      replyTo: first,
      kind: 'system',
      chat: { attachments: [], embeds: [], reactions: [reaction], mentions: ['u1'] },
    });
    expect(gw.chatOf(id)).toMatchObject({
      replyToId: first,
      kind: 'system',
      reactions: [reaction],
      mentionedUserIds: ['u1'],
    });
  });
});

describe('the forums of the fake server', () => {
  const T0 = Date.parse('2026-12-01T10:00:00Z');
  const at = (ms: number) => new Date(T0 + ms);
  const VIK = '200000000000000002';

  /** A forum with A (active), B and C (archived, C later), one second apart. */
  async function forumWithPosts() {
    const gw = new FakeGateway();
    let now = T0;
    gw.now = () => new Date(now);
    const parentId = await gw.createCategory('📢 COMMUNITY', []);
    const forumId = await gw.createChannel({ name: 'guides', type: 'forum', parentId });
    const a = gw.addForumPost(forumId, { ownerId: VIK, title: 'A', content: 'first of A' });
    now += 1000;
    const b = gw.addForumPost(forumId, { ownerId: VIK, title: 'B', archived: true });
    now += 1000;
    const c = gw.addForumPost(forumId, { ownerId: VIK, title: 'C', archived: true });
    return { gw, forumId, a, b, c };
  }

  it('lets the webhook of a forum create a post, as Discord: tags of the forum, none moderated, one when required', async () => {
    const { gw, forumId } = await forumWithPosts();
    const [events, staff] = await gw.setForumTags(forumId, [
      { name: 'Events', moderated: false },
      { name: 'Staff', moderated: true },
    ]);
    const hook = await gw.createWebhook(forumId, 'Test portal', null);
    const base = {
      content: 'Rally at 20:00',
      username: 'Sasha · portal',
      files: [],
      allowedMentions: { parse: [] },
    };
    const sent = await gw.executeWebhook(hook, {
      ...base,
      post: { title: 'Bear Trap', tagIds: [events?.id ?? ''] },
    });
    expect(sent.id).toBe(sent.channelId);
    expect(await gw.getPost(sent.id)).toMatchObject({
      forumId,
      title: 'Bear Trap',
      ownerId: hook.id,
      tagIds: [events?.id],
      archived: false,
    });
    expect((await gw.chatMessage(sent.id, sent.id))?.content).toBe('Rally at 20:00');
    await expect(
      gw.executeWebhook(hook, { ...base, post: { title: 'X', tagIds: [staff?.id ?? ''] } }),
    ).rejects.toMatchObject({ code: 50035 });
    await expect(
      gw.executeWebhook(hook, { ...base, post: { title: 'X', tagIds: ['999'] } }),
    ).rejects.toMatchObject({
      code: 50035,
    });
    gw.forumSettings.set(forumId, { requireTag: true });
    await expect(
      gw.executeWebhook(hook, { ...base, post: { title: 'X', tagIds: [] } }),
    ).rejects.toMatchObject({
      code: 40067,
    });
    // Without a post and without a thread, a webhook of a forum still writes nowhere.
    await expect(gw.executeWebhook(hook, base)).rejects.toMatchObject({ code: 220001 });
  });

  it('makes the post of a user, whose first message has the id of the post', async () => {
    const { gw, forumId, a } = await forumWithPosts();
    expect(await gw.getPost(a)).toEqual({
      id: a,
      forumId,
      title: 'A',
      ownerId: VIK,
      createdAt: at(0),
      tagIds: [],
      locked: false,
      archived: false,
      pinned: false,
      archivedAt: null,
    });
    expect((await gw.chatMessage(a, a))?.content).toBe('first of A');
  });

  it('lists the active posts of the server and the archived ones of a forum, the latest archived first, by page', async () => {
    const { gw, forumId, a, b, c } = await forumWithPosts();
    expect((await gw.listActiveThreads()).map((p) => p.id)).toEqual([a]);
    expect(await gw.listArchivedPosts(forumId, { limit: 1 })).toMatchObject({
      posts: [{ id: c, archivedAt: at(2000) }],
      hasMore: true,
    });
    expect(await gw.listArchivedPosts(forumId, { limit: 1, before: at(2000) })).toMatchObject({
      posts: [{ id: b }],
      hasMore: false,
    });
    await expect(gw.listArchivedPosts('9999', { limit: 1 })).rejects.toBeInstanceOf(ChannelGoneError);
  });

  it('joins only an active post', async () => {
    const { gw, a, b } = await forumWithPosts();
    await gw.joinThread(a);
    await expect(gw.joinThread(b)).rejects.toBeInstanceOf(ThreadArchivedError);
    await expect(gw.joinThread('9999')).rejects.toBeInstanceOf(ChannelGoneError);
    expect([...gw.joined]).toEqual([a]);
  });

  it('opens a post unless told to close it, renames it, and archives one by hand', async () => {
    const { gw, a, b } = await forumWithPosts();
    expect(await gw.updatePost(b, {})).toBe(true);
    expect(await gw.getPost(b)).toMatchObject({ archived: false, archivedAt: null });
    expect(await gw.updatePost(a, { archived: true, name: 'A2' })).toBe(true);
    expect(await gw.getPost(a)).toMatchObject({ title: 'A2', archived: true, archivedAt: at(2000) });
    gw.archivePost(b, at(5000));
    expect(await gw.getPost(b)).toMatchObject({ archived: true, archivedAt: at(5000) });
  });

  it('reads the settings of a forum, and says media for a media channel', async () => {
    const { gw, forumId } = await forumWithPosts();
    const [events] = await gw.setForumTags(forumId, [{ name: 'Events', moderated: false }]);
    expect(gw.forumInfo(forumId)).toEqual({
      type: 'forum',
      guidelines: null,
      tags: [{ id: events?.id, name: 'Events', moderated: false, emoji: null }],
      requireTag: false,
      postSlowmode: 0,
      replySlowmode: 0,
      sortOrder: null,
      layout: null,
    });
    gw.forumSettings.set(forumId, {
      guidelines: 'Be kind',
      requireTag: true,
      sortOrder: 'created',
      layout: 'gallery',
      emojis: { [events?.id ?? '']: '🐻' },
    });
    expect(gw.forumInfo(forumId)).toMatchObject({
      guidelines: 'Be kind',
      requireTag: true,
      sortOrder: 'created',
      layout: 'gallery',
      tags: [{ emoji: '🐻' }],
    });
    gw.media.add(forumId);
    expect(gw.forumInfo(forumId)).toMatchObject({ type: 'media', layout: null });
    expect((await gw.permissionView()).channels.get(forumId)?.type).toBe('media');
    expect(gw.forumInfo('9999')).toBeNull();
  });
});
