import { PermissionFlagsBits as P } from 'discord.js';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { bridgeMessages, portalSilences } from '../../../src/core/db/schema.ts';
import type { PortalChannel, PortalMe, PortalMessagePage } from '../../../src/modules/portal/api/types.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FORBIDDEN = "You can't do this here.";

async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, over);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const get = async <T>(path: string, c: string | null = cookie) => {
    const res = await e.portalGet(path, c);
    return { status: res.status, body: (await res.json()) as T };
  };
  const channels = async (c: string | null = cookie) =>
    get<{ channels: PortalChannel[] }>('/api/portal/channels', c);
  const page = (name: string, query = '', c: string | null = cookie) =>
    get<PortalMessagePage>(`/api/portal/channels/${e.idOf(name)}/messages${query}`, c);
  return { ...e, sasha, cookie, get, channels, page };
}

describe('the list of channels', () => {
  it('lists the channels in the order of Discord with what the person can do and the unread counts', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'two');
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'three for @Sasha');
    const { status, body } = await e.channels();
    expect(status).toBe(200);
    expect(body.channels.map((c) => c.name)).toEqual(['general', 'elm-announcements', 'elm-chat']);
    const announcements = body.channels.find((c) => c.name === 'elm-announcements');
    expect(announcements?.can).toMatchObject({ view: true, write: false });
    const chat = body.channels.find((c) => c.name === 'elm-chat');
    expect(chat).toMatchObject({
      id: e.idOf('elm-chat'),
      kind: 'linked',
      unread: 3,
      mentions: 1,
      muted: false,
      can: { write: true },
    });
    expect(chat?.lastMessageId).not.toBeNull();
    const me = await e.get<PortalMe>('/api/portal/me');
    expect(me.body.modules.chat).toBe(true);
    expect(me.body.unread).toBe(1);
    expect(me.body.silencedUntil).toBeNull();
  });

  it('does not count a muted channel in the unread of the `me` route', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    await e.bridge.repo.setMuted(e.sasha.id, e.idOf('elm-chat'), true);
    expect((await e.get<PortalMe>('/api/portal/me')).body.unread).toBe(0);
    const chat = (await e.channels()).body.channels.find((c) => c.name === 'elm-chat');
    expect(chat).toMatchObject({ muted: true, unread: 1 });
  });

  it('shows the staff channel to Dax, and hides a channel an overwrite takes from him', async () => {
    const e = await setup();
    await e.approvedPersona('dax', 'R4', '411111121');
    const dax = await e.portalCookie(testIdentity(PERSONAS.dax.id));
    expect((await e.channels(dax)).body.channels.map((c) => c.name)).toContain('elm-staff');
    const chat = e.idOf('elm-chat');
    const overwrites = (await e.gw.permissionView()).channels.get(chat)?.overwrites ?? [];
    await e.gw.setOverwrites(chat, [
      ...overwrites,
      { id: PERSONAS.dax.id, type: 'member', allow: 0n, deny: P.ViewChannel },
    ]);
    expect((await e.channels(dax)).body.channels.map((c) => c.name)).not.toContain('elm-chat');
    const hidden = await e.page('elm-chat', '', dax);
    expect(hidden.status).toBe(403);
    expect(hidden.body).toMatchObject({ error: { code: 'forbidden', message: FORBIDDEN } });
  });

  it('answers 403 to a person who is not approved', async () => {
    const e = await setup();
    const mirek = await portalPerson(db, 'mirek');
    await e.members.submitRequest(
      mirek.id,
      e.elm.id,
      lookedUp('411111122', { nickname: 'Mirek' }),
      e.clock.now,
    );
    const cookie = await e.portalCookie(mirek.id);
    const res = await e.channels(cookie);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      error: { code: 'forbidden', message: 'Only approved members can do this.' },
    });
    const me = await e.get<PortalMe>('/api/portal/me', cookie);
    expect(me.body.unread).toBe(0);
  });

  it('turns the chat off with no bridge: the `me` route says so and the channels route answers 404', async () => {
    const e = await setup({ chat: null });
    const me = await e.get<PortalMe>('/api/portal/me');
    expect(me.body.modules.chat).toBe(false);
    const res = await e.channels();
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { message: 'This part of the bot is turned off.' } });
  });

  it('reflects a timeout of Discord in can.write, except for the Administrator', async () => {
    const e = await setup();
    await e.approvedPersona('dax', 'R4', '411111121');
    const until = new Date(e.clock.now.getTime() + 3_600_000);
    const dax = e.gw.members.get(PERSONAS.dax.id);
    if (!dax) throw new Error('no dax');
    dax.timeoutUntil = until;
    const cookie = await e.portalCookie(testIdentity(PERSONAS.dax.id));
    const chat = (await e.channels(cookie)).body.channels.find((c) => c.name === 'elm-chat');
    expect(chat?.can).toMatchObject({ view: true, write: false, attach: false, mentionEveryone: false });
    const me = await e.get<PortalMe>('/api/portal/me', cookie);
    expect(me.body.silencedUntil).toBe(until.toISOString());
    // The Administrator is not subject to the timeout of Discord.
    dax.administrator = true;
    const admin = (await e.channels(cookie)).body.channels.find((c) => c.name === 'elm-chat');
    expect(admin?.can.write).toBe(true);
    expect((await e.get<PortalMe>('/api/portal/me', cookie)).body.silencedUntil).toBeNull();
  });

  it('gives the `me` route the end of a silence', async () => {
    const e = await setup();
    const until = new Date(e.clock.now.getTime() + 3_600_000);
    await db.insert(portalSilences).values({ identityId: e.sasha.id, until, reason: 'noise' });
    expect((await e.get<PortalMe>('/api/portal/me')).body.silencedUntil).toBe(until.toISOString());
  });
});

describe('messages', () => {
  it('pages 50 at a time, oldest first, and refuses a limit over 50', async () => {
    const e = await setup();
    for (let i = 1; i <= 120; i++) await e.discordSays('elm-chat', PERSONAS.vik.id, `m${i}`);
    const first = await e.page('elm-chat');
    expect(first.status).toBe(200);
    expect(first.body.messages).toHaveLength(50);
    expect(first.body.messages[0]?.content).toBe('m71');
    expect(first.body.messages[49]?.content).toBe('m120');
    expect(first.body.hasMore).toBe(true);
    const oldest = first.body.messages[0]?.id;
    const second = await e.page('elm-chat', `?before=${oldest}`);
    expect(second.body.messages.map((m) => m.content)).toEqual(
      Array.from({ length: 50 }, (_, i) => `m${21 + i}`),
    );
    expect(second.body.hasMore).toBe(true);
    const bad = await e.page('elm-chat', '?limit=51');
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ error: { code: 'invalid' } });
  });

  it('shows a sending or failed message only to its author', async () => {
    const e = await setup();
    const mirek = await e.approved('mirek', 'R2', '411111122');
    const chat = e.idOf('elm-chat');
    const mine = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: e.sasha.id,
      content: 'mine',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    await e.bridge.repo.markFailed(mine.id);
    await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: mirek.id,
      content: 'his',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    const own = await e.page('elm-chat');
    expect(own.body.messages.map((m) => [m.content, m.status])).toEqual([['mine', 'failed']]);
    const his = await e.page('elm-chat', '', await e.portalCookie(mirek.id));
    expect(his.body.messages.map((m) => [m.content, m.status])).toEqual([['his', 'sending']]);
  });

  it('names the authors and the mentions', async () => {
    const e = await setup();
    const chat = e.idOf('elm-chat');
    const vik = PERSONAS.vik.id;
    await e.discordSays('elm-chat', vik, `hi <@${vik}>`);
    const own = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: e.sasha.id,
      content: 'from the portal',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    await e.bridge.repo.markSent(own.id, {
      discordMessageId: '900000000000000001',
      attachments: [],
      embeds: [],
    });
    e.gw.addChatMessage(chat, '999999999999999999', 'gone');
    await e.bridge.inbox.created(e.gw.chatOf([...e.gw.messages.keys()].at(-1) ?? ''));
    e.gw.addChatMessage(chat, e.gw.botUserId, 'bot says');
    await e.bridge.inbox.created(e.gw.chatOf([...e.gw.messages.keys()].at(-1) ?? ''));
    const other = e.gw.addChatMessage(chat, 'hook-user', 'from another webhook', {
      webhookId: 'other-hook',
      username: 'Relay',
    });
    await e.bridge.inbox.created(e.gw.chatOf(other));
    const { body } = await e.page('elm-chat');
    const by = (content: string) => body.messages.find((m) => m.content === content);
    expect(body.names.users[vik]).toBe('Vik');
    expect(by(`hi <@${vik}>`)?.author).toMatchObject({ name: 'Vik', kind: 'discord', discord: true });
    expect(by('from the portal')?.author).toMatchObject({
      id: e.sasha.id,
      name: 'Sasha',
      kind: 'portal',
      discord: false,
    });
    expect(by('gone')?.author).toMatchObject({ name: null, kind: 'discord' });
    expect(by('bot says')?.author.kind).toBe('bot');
    expect(by('from another webhook')?.author).toMatchObject({
      name: 'Relay',
      kind: 'webhook',
      discord: false,
    });
  });

  it('gives the media of the proxy, never the URL of Discord', async () => {
    const e = await setup();
    const chat = e.idOf('elm-chat');
    const png = {
      id: '111111111111111111',
      name: 'a.png',
      size: 1000,
      contentType: 'image/png',
      width: 10,
      height: 10,
      url: 'https://cdn.discordapp.com/attachments/1/2/a.png',
      description: 'The map of the rally',
    };
    const big = {
      ...png,
      id: '222222222222222222',
      name: 'big.zip',
      size: 30 * 1024 * 1024,
      contentType: 'application/zip',
      description: null,
    };
    const id = e.gw.addChatMessage(chat, PERSONAS.vik.id, 'files', {
      chat: {
        attachments: [png, big],
        embeds: [],
        reactions: [
          { emoji: { id: '333333333333333333', name: 'party', animated: false }, count: 2 },
          { emoji: { id: null, name: '👍', animated: false }, count: 1 },
        ],
        mentions: [],
      },
    });
    await e.bridge.inbox.created(e.gw.chatOf(id));
    const reply = e.gw.addChatMessage(chat, PERSONAS.vik.id, 'an answer', { replyTo: id });
    await e.bridge.inbox.created(e.gw.chatOf(reply));
    const { body } = await e.page('elm-chat');
    const files = body.messages.find((m) => m.content === 'files');
    expect(files).toBeDefined();
    expect(files?.attachments[0]).toMatchObject({
      id: png.id,
      image: true,
      url: `/media/a/${files?.id}/${png.id}`,
      alt: 'The map of the rally',
    });
    expect(files?.attachments[1]).toMatchObject({ image: false, url: null, size: big.size, alt: null });
    expect(files?.reactions[0]?.emoji.url).toBe('/media/e/333333333333333333');
    expect(files?.reactions[1]?.emoji.url).toBeNull();
    const answer = body.messages.find((m) => m.content === 'an answer');
    expect(answer?.replyTo).toMatchObject({ id: files?.id, author: 'Vik', excerpt: 'files' });
    expect(JSON.stringify(body)).not.toContain('cdn.discordapp.com');
  });

  it('gives no alt text for an attachment saved before the field existed', async () => {
    const e = await setup();
    const png = {
      id: '111111111111111111',
      name: 'old.png',
      size: 1000,
      contentType: 'image/png',
      width: 10,
      height: 10,
      url: 'https://cdn.discordapp.com/attachments/1/2/old.png',
      description: 'The map of the rally',
    };
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, 'old files', {
      chat: { attachments: [png], embeds: [], reactions: [], mentions: [] },
    });
    await e.bridge.inbox.created(e.gw.chatOf(id));
    // The jsonb of a row written by an earlier release: the attachments have no `description`.
    await db.execute(
      sql`UPDATE bridge_messages SET attachments = (SELECT jsonb_agg(a - 'description') FROM jsonb_array_elements(attachments) a) WHERE content = 'old files'`,
    );
    const [row] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.content, 'old files'));
    expect(row?.attachments[0]).not.toHaveProperty('description');
    const { body } = await e.page('elm-chat');
    const old = body.messages.find((m) => m.content === 'old files');
    expect(old?.attachments[0]).toMatchObject({ id: png.id, name: 'old.png', image: true, alt: null });
  });

  it('marks a message forwarded on Discord, and only that one', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'plain');
    const id = e.gw.addChatMessage(e.idOf('elm-chat'), PERSONAS.vik.id, 'Rally at 20:00', {
      forwarded: true,
    });
    await e.bridge.inbox.created(e.gw.chatOf(id));
    const { status, body } = await e.page('elm-chat');
    expect(status).toBe(200);
    expect(
      body.messages
        .filter((m) => m.content === 'plain' || m.content === 'Rally at 20:00')
        .map((m) => [m.content, m.forwarded]),
    ).toEqual([
      ['plain', false],
      ['Rally at 20:00', true],
    ]);
  });
});

/** A row of #elm-events that is the announcement of an occurrence of an ELM event; plus a plain one. */
async function announce(e: Awaited<ReturnType<typeof setup>>) {
  await e.link('elm-events');
  const event = await e.eventRepo.insertEvent({
    allianceId: e.elm.id,
    presetKey: null,
    name: 'Bear Trap',
    emoji: '🐻',
    recurrence: { kind: 'once' },
    startsAt: new Date(e.clock.now.getTime() + 2 * 3_600_000),
    durationMinutes: 30,
    reminderOffsetsMin: [],
    postAheadHours: 24,
    mentionRole: false,
    rsvpOptions: ['Yes', 'No'],
    channelId: e.idOf('elm-events'),
    createdBy: testIdentity('seed'),
  });
  const occurrence = await e.eventRepo.upsertOccurrence(event.id, event.anchorAt);
  await e.eventRepo.markPosted(occurrence.id, '910000000000000001', ['Yes', 'No']);
  const row = (discordMessageId: string) =>
    e.bridge.repo.insertFromDiscord({
      channelId: e.idOf('elm-events'),
      discordMessageId,
      authorIdentityId: null,
      authorDiscordId: null,
      authorName: 'Test bot',
      content: '',
      replyToId: null,
      embeds: [],
      attachments: [],
      reactions: [],
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
      editedAt: null,
    });
  const card = await row('910000000000000001');
  const plain = await row('910000000000000002');
  if (!card || !plain) throw new Error('not saved');
  return { occurrence, card, plain };
}

describe('the announcements of the events in the chat', () => {
  it('carries the occurrence of an announcement and null for any other message', async () => {
    const e = await setup();
    const { occurrence, card, plain } = await announce(e);
    const { body } = await e.page('elm-events');
    const byId = new Map(body.messages.map((m) => [m.id, m]));
    expect(byId.get(String(card.id))?.eventOccurrenceId).toBe(String(occurrence.id));
    expect(byId.get(String(plain.id))?.eventOccurrenceId).toBeNull();
  });
});
