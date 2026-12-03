import { eq } from 'drizzle-orm';
import { SnowflakeUtil } from 'discord.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, portalChannels } from '../../../src/core/db/schema.ts';
import { MissingPermissionsError } from '../../../src/core/gateway/errors.ts';
import type { ChatEmbed } from '../../../src/core/gateway/types.ts';
import type { ChatLiveEvent } from '../../../src/core/live.ts';
import { BridgeInbox, CATCH_UP_MAX } from '../../../src/modules/bridge/inbox.ts';
import { bridgeStrings } from '../../../src/modules/bridge/strings.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { bridgeEnv } from '../helpers/bridgeEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const VIK = PERSONAS.vik.id;
const DAX = PERSONAS.dax.id;

async function setup() {
  const e = await bridgeEnv(db);
  const chat = await e.channelOf('chat', e.elm.id);
  const hook = await e.linkRow(chat);
  const rows = () => db.select().from(bridgeMessages).orderBy(bridgeMessages.id);
  const chatEvents = () => e.events.filter((x): x is ChatLiveEvent => x.kind === 'chat');
  const link = async () => {
    const [row] = await db.select().from(portalChannels).where(eq(portalChannels.channelId, chat));
    return row;
  };
  return { e, chat, hook, rows, chatEvents, link };
}

const embed = (title: string): ChatEmbed => ({
  title,
  description: null,
  url: null,
  color: null,
  fields: [],
  footer: null,
  imageAttachment: null,
});

const person = async (
  e: Awaited<ReturnType<typeof setup>>['e'],
  name: string,
  fid: string,
  approved: boolean,
) => {
  const p = await portalPerson(db, name);
  if (approved) {
    await e.members.addApproved(
      p.id,
      e.elm.id,
      lookedUp(fid, { nickname: name }),
      'R2',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
  } else {
    await e.members.submitRequest(p.id, e.elm.id, lookedUp(fid, { nickname: name }), e.clock.now);
    await e.members.reject(p.id, 'no', e.clock.now);
  }
  return p;
};

describe('BridgeInbox.created', () => {
  it('saves a message of a linked channel with its author, attachments, embeds and reactions', async () => {
    const { e, chat, rows, chatEvents, link } = await setup();
    const attachment = {
      id: 'a1',
      name: 'map.png',
      size: 10,
      contentType: 'image/png',
      width: 4,
      height: 4,
      url: 'https://cdn.discordapp.com/attachments/1/a1/map.png',
      description: 'The map of the rally',
    };
    const reaction = { emoji: { id: null, name: '👍', animated: false }, count: 2 };
    const { id, result } = await e.discordSays(chat, VIK, 'hello portal', {
      chat: { attachments: [attachment], embeds: [embed('Hi')], reactions: [reaction], mentions: [] },
    });
    expect(result).toBe('saved');
    const [row] = await rows();
    expect(row).toMatchObject({
      channelId: chat,
      discordMessageId: id,
      authorDiscordId: VIK,
      authorIdentityId: testIdentity(VIK),
      content: 'hello portal',
      viaPortal: false,
      status: 'sent',
      attachments: [attachment],
      reactions: [reaction],
    });
    expect(row?.embeds).toEqual([embed('Hi')]);
    expect(chatEvents()).toEqual([
      { kind: 'chat', type: 'message', channelId: chat, messageId: row?.id, onlyFor: null },
    ]);
    expect((await link())?.lastMessageId).toBe(id);
  });

  it('ignores a channel that is not linked and a system message', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    const other = await e.channelOf('chat', e.oak.id);
    expect((await e.discordSays(other, VIK, 'elsewhere')).result).toBe('ignored');
    expect((await e.discordSays(chat, VIK, 'joined', { kind: 'system' })).result).toBe('ignored');
    expect(await rows()).toEqual([]);
    expect(chatEvents()).toEqual([]);
  });

  it('leaves the message of our own webhook to the queue, refreshing attachments and embeds of a saved row', async () => {
    const { e, chat, hook, rows } = await setup();
    const ours = e.gw.addChatMessage(chat, 'bot', 'text with prefix', {
      webhookId: hook.hook.id,
      username: 'Sasha · portal',
    });
    expect(await e.bridge.inbox.created(e.gw.chatOf(ours))).toBe('own');
    expect(await rows()).toEqual([]);

    // The queue writes the row from the answer of the webhook; the event then brings what Discord added.
    const sending = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: testIdentity(VIK),
      content: 'text of the portal',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    await e.bridge.repo.markSent(sending.id, { discordMessageId: ours, attachments: [], embeds: [] });
    const embedded = e.gw.addChatMessage(chat, 'bot', 'prefix text', {
      webhookId: hook.hook.id,
      chat: { attachments: [], embeds: [embed('Preview')], reactions: [], mentions: [] },
    });
    await e.bridge.repo.markSent(
      (
        await e.bridge.repo.insertFromPortal({
          channelId: chat,
          authorIdentityId: testIdentity(VIK),
          content: 'second',
          replyToId: null,
          mentionedIdentityIds: [],
          createdAt: e.clock.now,
        })
      ).id,
      { discordMessageId: embedded, attachments: [], embeds: [] },
    );
    expect(await e.bridge.inbox.created(e.gw.chatOf(embedded))).toBe('own');
    const saved = (await rows()).find((r) => r.discordMessageId === embedded);
    expect(saved?.content).toBe('second');
    expect(saved?.embeds).toEqual([embed('Preview')]);
  });

  it('saves the message of another webhook with its name and no Discord author', async () => {
    const { e, chat, rows } = await setup();
    const { result } = await e.discordSays(chat, 'hook-user', 'from a relay', {
      webhookId: 'other-hook',
      username: 'Relay',
    });
    expect(result).toBe('saved');
    expect(await rows()).toMatchObject([
      { authorName: 'Relay', authorDiscordId: null, authorIdentityId: null },
    ]);
  });

  it('records who a message answers or mentions', async () => {
    const { e, chat, rows } = await setup();
    const sasha = await person(e, 'Sasha', '411111199', true);
    const olga = await person(e, 'Olga', '411111198', false);
    const mine = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: sasha.id,
      content: 'from the portal',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    const sentId = e.gw.addChatMessage(chat, 'bot', 'x', { webhookId: 'w' });
    await e.bridge.repo.markSent(mine.id, { discordMessageId: sentId, attachments: [], embeds: [] });

    await e.discordSays(chat, VIK, 'answer', { replyTo: sentId });
    await e.discordSays(chat, VIK, 'hey', {
      chat: { attachments: [], embeds: [], reactions: [], mentions: [DAX] },
    });
    await e.discordSays(chat, VIK, 'hello @Sasha, and @Olga');
    const all = await rows();
    const byContent = (c: string) => all.find((r) => r.content === c);
    const answer = byContent('answer');
    expect(answer?.replyToId).toBe(mine.id);
    expect(answer?.mentionedIdentityIds).toEqual([sasha.id]);
    expect(byContent('hey')?.mentionedIdentityIds).toEqual([testIdentity(DAX)]);
    expect(byContent('hello @Sasha, and @Olga')?.mentionedIdentityIds).toEqual([sasha.id]);
    expect(olga.id).toBeDefined();
  });

  it('saves the same message once and publishes one event', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    const { id } = await e.discordSays(chat, VIK, 'once');
    expect(await e.bridge.inbox.created(e.gw.chatOf(id))).toBe('ignored');
    expect(await rows()).toHaveLength(1);
    expect(chatEvents()).toHaveLength(1);
  });

  it('saves a message forwarded on Discord with the text and the files of the original, mentioning nobody', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    await person(e, 'Sasha', '411111197', true);
    const image = {
      id: 'a9',
      name: 'rally.png',
      size: 10,
      contentType: 'image/png',
      width: 4,
      height: 4,
      url: 'https://cdn.discordapp.com/attachments/1/a9/rally.png',
      description: null,
    };
    const { result } = await e.discordSays(chat, VIK, 'Rally at 20:00, @Sasha', {
      forwarded: true,
      chat: { attachments: [image], embeds: [], reactions: [], mentions: [DAX] },
    });
    expect(result).toBe('saved');
    const [row] = await rows();
    expect(row).toMatchObject({
      content: 'Rally at 20:00, @Sasha',
      forwarded: true,
      mentionedIdentityIds: [],
    });
    expect(row?.attachments.map((a) => a.name)).toEqual(['rally.png']);
    expect(chatEvents()).toHaveLength(1);
  });

  it('saves a message that is not forwarded as not forwarded', async () => {
    const { e, chat, rows } = await setup();
    await e.discordSays(chat, VIK, 'plain');
    expect((await rows())[0]?.forwarded).toBe(false);
  });
});

describe('BridgeInbox.updated, deleted, reacted', () => {
  it('applies an edit of Discord with the new mentions and an edit event', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    const sasha = await person(e, 'Sasha', '411111199', true);
    const { id } = await e.discordSays(chat, VIK, 'before');
    const m = e.gw.messages.get(id);
    if (!m) throw new Error('no message');
    m.payload = { ...m.payload, content: 'after @Sasha' };
    m.editedAt = new Date('2026-11-27T11:00:00Z');
    await e.bridge.inbox.updated(e.gw.chatOf(id));
    const [row] = await rows();
    expect(row).toMatchObject({ content: 'after @Sasha', editedAt: new Date('2026-11-27T11:00:00Z') });
    expect(row?.mentionedIdentityIds).toEqual([sasha.id]);
    expect(chatEvents().map((x) => x.type)).toEqual(['message', 'edit']);
  });

  it('ignores the edit of a message never saved', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    const id = e.gw.addChatMessage(chat, VIK, 'unknown');
    await e.bridge.inbox.updated(e.gw.chatOf(id));
    expect(await rows()).toEqual([]);
    expect(chatEvents()).toEqual([]);
  });

  it('refreshes only attachments and embeds of a message of the portal, and keeps the text', async () => {
    const { e, chat, rows } = await setup();
    const mine = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: testIdentity(VIK),
      content: 'portal text',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    const id = e.gw.addChatMessage(chat, 'bot', 'prefix portal text', {
      webhookId: 'w',
      chat: { attachments: [], embeds: [embed('Card')], reactions: [], mentions: [] },
    });
    await e.bridge.repo.markSent(mine.id, { discordMessageId: id, attachments: [], embeds: [] });
    await e.bridge.inbox.updated(e.gw.chatOf(id));
    expect(await rows()).toMatchObject([{ content: 'portal text', embeds: [embed('Card')] }]);
  });

  it('deletes one message and three at once, one event per row', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    const ids: string[] = [];
    for (const t of ['a', 'b', 'c', 'd']) ids.push((await e.discordSays(chat, VIK, t)).id);
    await e.bridge.inbox.deleted(chat, [ids[0] as string]);
    expect((await rows()).map((r) => r.content)).toEqual(['b', 'c', 'd']);
    await e.bridge.inbox.deleted(chat, ids.slice(1));
    expect(await rows()).toEqual([]);
    expect(chatEvents().filter((x) => x.type === 'delete')).toHaveLength(4);
  });

  it('applies reactions: with a count, without one, removed and cleared', async () => {
    const { e, chat, rows, chatEvents } = await setup();
    const { id } = await e.discordSays(chat, VIK, 'react');
    const up = { id: null, name: '👍', animated: false };
    const heart = { id: null, name: '❤️', animated: false };
    const reactions = async () => (await rows())[0]?.reactions;
    await e.bridge.inbox.reacted({ kind: 'add', discordMessageId: id, emoji: up, count: 3 });
    expect(await reactions()).toEqual([{ emoji: up, count: 3 }]);
    await e.bridge.inbox.reacted({ kind: 'add', discordMessageId: id, emoji: up, count: null });
    expect(await reactions()).toEqual([{ emoji: up, count: 4 }]);
    await e.bridge.inbox.reacted({ kind: 'add', discordMessageId: id, emoji: heart, count: 1 });
    await e.bridge.inbox.reacted({ kind: 'remove', discordMessageId: id, emoji: heart, count: 0 });
    expect(await reactions()).toEqual([{ emoji: up, count: 4 }]);
    await e.bridge.inbox.reacted({ kind: 'add', discordMessageId: id, emoji: heart, count: 2 });
    await e.bridge.inbox.reacted({ kind: 'clearEmoji', discordMessageId: id, emoji: up });
    expect(await reactions()).toEqual([{ emoji: heart, count: 2 }]);
    await e.bridge.inbox.reacted({ kind: 'clear', discordMessageId: id });
    expect(await reactions()).toEqual([]);
    expect(chatEvents().filter((x) => x.type === 'reaction')).toHaveLength(7);
  });
});

describe('BridgeInbox catch-up and load', () => {
  it('saves the messages written while the bot was off', async () => {
    const { e, chat, rows, link } = await setup();
    const { id: first } = await e.discordSays(chat, VIK, 'seen');
    let lastId = '';
    for (const t of ['one', 'two', 'three']) lastId = e.gw.addChatMessage(chat, VIK, t);
    await e.bridge.inbox.catchUp();
    expect((await rows()).map((r) => r.content)).toEqual(['seen', 'one', 'two', 'three']);
    expect(first).toBeDefined();
    expect((await link())?.lastMessageId).toBe(lastId);
  });

  it('keeps 500 and warns in #bot-log when 501 were written', async () => {
    const { e, chat, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    for (let i = 0; i < CATCH_UP_MAX + 1; i++) e.gw.addChatMessage(chat, VIK, `m${i}`);
    e.posted.length = 0;
    await e.bridge.inbox.catchUp();
    expect(await rows()).toHaveLength(CATCH_UP_MAX + 1);
    expect(e.posted).toEqual([
      `⚠️ More than ${CATCH_UP_MAX} messages were written in <#${chat}> while the bot was offline: the portal misses the oldest of them.`,
    ]);
  });

  it('saves a message of our webhook without a row as a message of a webhook', async () => {
    const { e, chat, hook, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    const lost = e.gw.addChatMessage(chat, 'bot', 'lost on restart', {
      webhookId: hook.hook.id,
      username: 'Sasha · portal',
    });
    // Started an hour after the message: it is a lost one, not one still on its way.
    await e.inboxStartedAt(new Date(SnowflakeUtil.timestampFrom(lost) + 3_600_000)).catchUp();
    expect((await rows()).at(-1)).toMatchObject({
      content: 'lost on restart',
      authorName: 'Sasha · portal',
      authorDiscordId: null,
    });
  });

  it('skips a channel that has no last message yet', async () => {
    const { e, chat, rows } = await setup();
    e.gw.addChatMessage(chat, VIK, 'before the link');
    await e.bridge.inbox.catchUp();
    expect(await rows()).toEqual([]);
  });

  it('loads the recent messages of a channel just linked', async () => {
    const { e, chat, rows, link } = await setup();
    for (let i = 0; i < 100; i++) e.gw.addChatMessage(chat, VIK, `m${i}`);
    const all = await e.gw.latestMessages(chat, 100);
    expect(await e.bridge.inbox.load(chat, all)).toBe(100);
    expect(await rows()).toHaveLength(100);
    expect((await link())?.lastMessageId).toBe(all.at(-1)?.id);
  });

  it('tells #bot-log when it can no longer read a linked channel', async () => {
    const { e, chat } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    vi.spyOn(e.gw, 'messagesAfter').mockRejectedValueOnce(new MissingPermissionsError(chat));
    e.posted.length = 0;
    await e.bridge.inbox.catchUp();
    expect(e.posted).toEqual([bridgeStrings.catchUpNoAccess(chat)]);
  });
});

describe('BridgeInbox fix round 1', () => {
  it('keeps the order of the events of a channel: a delete or an edit waits for the creation in progress', async () => {
    const { e, chat, rows } = await setup();
    const gone = e.gw.addChatMessage(chat, VIK, 'deleted by a bot');
    const creating = e.bridge.inbox.created(e.gw.chatOf(gone));
    await e.bridge.inbox.deleted(chat, [gone]);
    expect(await creating).toBe('saved');
    expect(await rows()).toEqual([]);

    const edited = e.gw.addChatMessage(chat, VIK, '');
    const creating2 = e.bridge.inbox.created(e.gw.chatOf(edited));
    const m = e.gw.messages.get(edited);
    if (!m) throw new Error('no message');
    m.payload = { ...m.payload, content: 'the real answer' };
    await e.bridge.inbox.updated(e.gw.chatOf(edited));
    await creating2;
    expect((await rows()).map((r) => r.content)).toEqual(['the real answer']);
  });

  it('goes on with the next events when one fails', async () => {
    const { e, chat, rows } = await setup();
    const bad = e.gw.addChatMessage(chat, testIdentity('x'), 'author is an identity id');
    const failing = e.bridge.inbox.created(e.gw.chatOf(bad));
    const next = e.discordSays(chat, VIK, 'after the failure');
    await expect(failing).rejects.toThrow();
    expect((await next).result).toBe('saved');
    expect((await rows()).map((r) => r.content)).toEqual(['after the failure']);
  });

  it('moves the last message also for a system message, which is not saved', async () => {
    const { e, chat, link, rows } = await setup();
    const { id } = await e.discordSays(chat, VIK, 'joined', { kind: 'system' });
    expect(await rows()).toEqual([]);
    expect((await link())?.lastMessageId).toBe(id);
  });

  it('publishes an edit when our webhook message gets its attachments and embeds', async () => {
    const { e, chat, hook, chatEvents } = await setup();
    const mine = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: testIdentity(VIK),
      content: 'portal text',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    const id = e.gw.addChatMessage(chat, 'bot', 'x', {
      webhookId: hook.hook.id,
      chat: { attachments: [], embeds: [embed('Card')], reactions: [], mentions: [] },
    });
    await e.bridge.repo.markSent(mine.id, { discordMessageId: id, attachments: [], embeds: [] });
    expect(await e.bridge.inbox.created(e.gw.chatOf(id))).toBe('own');
    expect(chatEvents().map((x) => x.type)).toEqual(['edit']);
  });

  it('does not delete the rows of a linked channel for the ids of another channel', async () => {
    const { e, chat, rows } = await setup();
    const { id } = await e.discordSays(chat, VIK, 'stays');
    await e.bridge.inbox.deleted(await e.channelOf('chat', e.oak.id), [id]);
    expect(await rows()).toHaveLength(1);
  });

  it('saves the answer of a bot to a command as a normal message of the bot', async () => {
    const { e, chat, rows } = await setup();
    // The gateway gives webhookId null for it (application id = webhook id): the author is the bot.
    const id = e.gw.addChatMessage(chat, e.gw.botUserId, 'pong', { kind: 'message' });
    expect(await e.bridge.inbox.created(e.gw.chatOf(id))).toBe('saved');
    expect(await rows()).toMatchObject([{ authorDiscordId: e.gw.botUserId, authorName: null }]);
  });

  it('does not mention a person of another alliance who does not see the channel', async () => {
    const { e, chat } = await setup();
    const nadia = await portalPerson(db, 'Nadia');
    await e.members.addApproved(
      nadia.id,
      e.oak.id,
      lookedUp('411111197', { nickname: 'Nadia' }),
      'R2',
      testIdentity(VIK),
      e.clock.now,
    );
    const sasha = await person(e, 'Sasha', '411111199', true);
    const { id } = await e.discordSays(chat, VIK, 'hi @Nadia and @Sasha');
    expect((await e.bridge.repo.byDiscordId(id))?.mentionedIdentityIds).toEqual([sasha.id]);
  });

  it('chooses the longest nickname at the same place', async () => {
    const { e, chat } = await setup();
    const big = await person(e, 'Big', '411111196', true);
    const boss = await person(e, 'Big Boss', '411111195', true);
    const { id } = await e.discordSays(chat, VIK, 'look @Big Boss, and @Big');
    expect((await e.bridge.repo.byDiscordId(id))?.mentionedIdentityIds.sort()).toEqual(
      [big.id, boss.id].sort(),
    );
    const { id: only } = await e.discordSays(chat, VIK, 'look @Big Boss');
    expect((await e.bridge.repo.byDiscordId(only))?.mentionedIdentityIds).toEqual([boss.id]);
  });
});

describe('BridgeInbox catch-up fix round 1', () => {
  it('keeps the newest 500 and loses the oldest', async () => {
    const { e, chat, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    for (let i = 0; i < CATCH_UP_MAX + 3; i++) e.gw.addChatMessage(chat, VIK, `m${i}`);
    await e.bridge.inbox.catchUp();
    const contents = (await rows()).map((r) => r.content);
    expect(contents).toHaveLength(CATCH_UP_MAX + 1);
    expect(contents.slice(0, 2)).toEqual(['seen', 'm3']);
    expect(contents.at(-1)).toBe(`m${CATCH_UP_MAX + 2}`);
    expect(contents).not.toContain('m2');
  });

  it('puts a live message after the recovered ones', async () => {
    const { e, chat, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    for (let i = 0; i < 5; i++) e.gw.addChatMessage(chat, VIK, `offline ${i}`);
    const read = e.gw.messagesAfter.bind(e.gw);
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    e.gw.messagesAfter = async (...args) => {
      const got = await read(...args);
      await held;
      return got;
    };
    const catching = e.bridge.inbox.catchUp();
    const live = e.discordSays(chat, VIK, 'LIVE newest');
    await new Promise((r) => setTimeout(r, 30));
    release();
    await Promise.all([catching, live]);
    expect((await rows()).map((r) => r.content)).toEqual([
      'seen',
      'offline 0',
      'offline 1',
      'offline 2',
      'offline 3',
      'offline 4',
      'LIVE newest',
    ]);
  });

  it('treats our message without a row as still on its way when it is newer than the start, and saves an older one', async () => {
    const { e, chat, hook, rows } = await setup();
    const { id: seen } = await e.discordSays(chat, VIK, 'seen');
    const sending = e.gw.addChatMessage(chat, 'bot', 'sending', {
      webhookId: hook.hook.id,
      username: 'Vik · portal',
    });
    const sentAt = SnowflakeUtil.timestampFrom(sending);
    // The ids of the fake server are snowflakes of its clock: the start is placed around the time of the message.
    const startedBefore = e.inboxStartedAt(new Date(sentAt - 3_600_000));
    await startedBefore.catchUp();
    expect((await rows()).map((r) => r.content)).toEqual(['seen']);
    // The first run moved the last message past ours: the second starts again from the same place.
    await db.update(portalChannels).set({ lastMessageId: seen }).where(eq(portalChannels.channelId, chat));
    const startedAfter = e.inboxStartedAt(new Date(sentAt + 3_600_000));
    await startedAfter.catchUp();
    expect((await rows()).map((r) => r.content)).toEqual(['seen', 'sending']);
  });
});

describe('BridgeInbox with an event that hangs', () => {
  it('lets the next event of the channel go, and says so', async () => {
    const { e, chat, rows } = await setup();
    const warn = vi.spyOn(e.bridge.deps.logger, 'warn');
    const inbox = new BridgeInbox({
      repo: e.bridge.repo,
      access: e.bridge.access,
      linked: e.bridge.linked,
      identities: e.bridge.deps.identities,
      allianceRoles: e.bridge.deps.allianceRoles,
      gateway: e.bridge.deps.gateway,
      live: e.bridge.deps.live,
      audit: e.bridge.deps.audit,
      logger: e.bridge.deps.logger,
      now: e.bridge.deps.now,
      startedAt: e.clock.now,
      jobTimeoutMs: 50,
    });
    // The first read of the link never answers (a query that hangs); the next ones do.
    vi.spyOn(e.bridge.repo, 'channel').mockImplementationOnce(() => new Promise(() => undefined));
    const hung = e.gw.addChatMessage(chat, VIK, 'hung');
    const next = e.gw.addChatMessage(chat, VIK, 'next');
    void inbox.created(e.gw.chatOf(hung));
    expect(await inbox.created(e.gw.chatOf(next))).toBe('saved');
    expect((await rows()).map((r) => r.content)).toEqual(['next']);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: chat, ms: 50 }),
      'portal chat: a job of the channel took too long, the next one starts',
    );
  });
});

describe('the events of Discord before the catch-up', () => {
  it('a message heard live before the catch-up does not move where the recovery starts', async () => {
    const { e, chat, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    for (const t of ['off one', 'off two']) e.gw.addChatMessage(chat, VIK, t);
    // The bot is back: the listener holds the inbox (bridge module, listen) and a message arrives before the catch-up.
    e.bridge.inbox.hold();
    const liveId = e.gw.addChatMessage(chat, VIK, 'live');
    const live = e.bridge.inbox.created(e.gw.chatOf(liveId));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await rows()).map((r) => r.content)).toEqual(['seen']);
    await e.bridge.inbox.catchUp();
    expect(await live).toBe('ignored');
    expect((await rows()).map((r) => r.content)).toEqual(['seen', 'off one', 'off two', 'live']);
  });

  it('a reaction held before the catch-up on a message written while the bot was off is counted once', async () => {
    const { e, chat, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    const up = { id: null, name: '👍', animated: false };
    // Written while the bot was off; the live 👍 of the hold is already in what Discord answers to the recovery (2).
    const offId = e.gw.addChatMessage(chat, VIK, 'off', {
      chat: { attachments: [], embeds: [], reactions: [{ emoji: up, count: 2 }], mentions: [] },
    });
    e.bridge.inbox.hold();
    // Not cached after a restart: the reaction event is partial, count null.
    const live = e.bridge.inbox.reacted(
      { kind: 'add', discordMessageId: offId, emoji: up, count: null },
      chat,
    );
    await e.bridge.inbox.catchUp();
    await live;
    const after = async () => (await rows()).find((r) => r.content === 'off')?.reactions;
    expect(await after()).toEqual([{ emoji: up, count: 2 }]);
    await e.bridge.inbox.reacted({ kind: 'add', discordMessageId: offId, emoji: up, count: null }, chat);
    expect(await after()).toEqual([{ emoji: up, count: 3 }]);
  });

  it('a reaction that comes after the recovery of its channel started reading is counted, also while a thread of the list is still read', async () => {
    const { e, chat, hook, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    const up = { id: null, name: '👍', animated: false };
    const offId = e.gw.addChatMessage(chat, VIK, 'off', {
      chat: { attachments: [], embeds: [], reactions: [{ emoji: up, count: 1 }], mentions: [] },
    });
    // A post of #suggestions listed after the channel: the catch-up asks whether it is closed before going on, and the
    // live events are still held meanwhile.
    const thread = 'thread-after-the-chat';
    await e.bridge.repo.insertChannel({
      channelId: thread,
      kind: 'suggestion',
      parentId: 'forum-of-the-thread',
      webhookId: hook.hook.id,
      webhookTokenEnc: e.bridge.vault.seal(thread, hook.hook.token),
      linkedBy: null,
      linkedAt: new Date(e.clock.now.getTime() + 60_000),
    });
    await e.bridge.repo.advance(thread, '1');
    let closedAsked: () => void = () => undefined;
    const asked = new Promise<void>((r) => (closedAsked = r));
    let answerClosed: (closed: boolean) => void = () => undefined;
    vi.spyOn(e.bridge.repo, 'threadClosed').mockImplementationOnce(() => {
      closedAsked();
      return new Promise<boolean>((r) => (answerClosed = r));
    });
    // Discord answers the read with the count of that moment (1), and the answer reaches the bot later.
    const read = e.gw.messagesAfter.bind(e.gw);
    let readSent: () => void = () => undefined;
    const reading = new Promise<void>((r) => (readSent = r));
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    e.gw.messagesAfter = async (...args) => {
      const got = await read(...args);
      readSent();
      await held;
      return got;
    };
    e.bridge.inbox.hold();
    const catching = e.bridge.inbox.catchUp();
    await Promise.all([asked, reading]);
    // The 👍 after the read: Discord did not count it in the answer.
    const live = e.bridge.inbox.reacted(
      { kind: 'add', discordMessageId: offId, emoji: up, count: null },
      chat,
    );
    answerClosed(true);
    release();
    await Promise.all([catching, live]);
    expect((await rows()).find((r) => r.content === 'off')?.reactions).toEqual([{ emoji: up, count: 2 }]);
  });

  it('a reaction held before the catch-up on a message saved before the restart is counted', async () => {
    const { e, chat, rows } = await setup();
    const { id: seenId } = await e.discordSays(chat, VIK, 'seen');
    e.gw.addChatMessage(chat, VIK, 'off');
    const up = { id: null, name: '👍', animated: false };
    e.bridge.inbox.hold();
    // The recovery reads only after 'seen': its row does not take the count of Discord, the event is the only news.
    const live = e.bridge.inbox.reacted(
      { kind: 'add', discordMessageId: seenId, emoji: up, count: null },
      chat,
    );
    await e.bridge.inbox.catchUp();
    await live;
    expect((await rows()).find((r) => r.content === 'seen')?.reactions).toEqual([{ emoji: up, count: 1 }]);
  });

  it('a reaction held before the catch-up on our own message read by the recovery is counted', async () => {
    const { e, chat, hook, rows } = await setup();
    await e.discordSays(chat, VIK, 'seen');
    // Sent from the portal while the last message was 'seen': the recovery reads it, but keeps the row of the portal
    // (only attachments and embeds come from Discord), so the count of Discord is not saved.
    const mine = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: testIdentity(VIK),
      content: 'portal text',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    const up = { id: null, name: '👍', animated: false };
    const ownId = e.gw.addChatMessage(chat, 'bot', 'portal text', {
      webhookId: hook.hook.id,
      chat: { attachments: [], embeds: [], reactions: [{ emoji: up, count: 1 }], mentions: [] },
    });
    await e.bridge.repo.markSent(mine.id, { discordMessageId: ownId, attachments: [], embeds: [] });
    e.bridge.inbox.hold();
    const live = e.bridge.inbox.reacted(
      { kind: 'add', discordMessageId: ownId, emoji: up, count: null },
      chat,
    );
    await e.bridge.inbox.catchUp();
    await live;
    expect((await rows()).find((r) => r.content === 'portal text')?.reactions).toEqual([
      { emoji: up, count: 1 },
    ]);
  });
});
