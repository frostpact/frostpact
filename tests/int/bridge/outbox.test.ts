import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { DiscordAPIError, SnowflakeUtil } from 'discord.js';
import { bridgeMessages, portalChannels } from '../../../src/core/db/schema.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { ERROR_KEYS } from '../../../src/core/errorKeys.ts';
import {
  ChannelGoneError,
  TooManyWebhooksError,
  WebhookGoneError,
} from '../../../src/core/gateway/errors.ts';
import type { WebhookFile, WebhookPayload } from '../../../src/core/gateway/types.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import { BridgeOutbox, SEND_ATTEMPTS, type DeliveryOptions } from '../../../src/modules/bridge/outbox.ts';
import { DiscordUnavailableError } from '../../../src/modules/bridge/errors.ts';
import { allowedMentionsFor, webhookUsername } from '../../../src/modules/bridge/payload.ts';
import { WebhookVault } from '../../../src/modules/bridge/vault.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { bridgeEnv } from '../helpers/bridgeEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const UUID = '123e4567-e89b-42d3-a456-426614174000';

async function setup() {
  const e = await bridgeEnv(db);
  const logged: string[] = [];
  const errors: unknown[][] = [];
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
    vi.spyOn(e.logger, level).mockImplementation(((...args: unknown[]) => {
      if (level === 'error' || level === 'fatal') errors.push(args);
      logged.push(
        JSON.stringify(args, (_k, v: unknown) => (v instanceof Error ? `${v.name}: ${v.message}` : v)),
      );
    }) as never);
  }
  const view = await e.gw.permissionView();
  const chat = [...view.channels.values()].find((c) => c.name === 'elm-chat')?.id ?? '';
  if (chat === '') throw new Error('no #elm-chat');
  const { hook } = await e.linkRow(chat);
  const sasha = await e.identities.createPortal();
  const outbox = e.bridge.outbox;
  const opts = (over: Partial<DeliveryOptions> = {}): DeliveryOptions => ({
    username: webhookUsername('Sasha'),
    prefix: '',
    allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
    ...over,
  });
  const newMessage = (content: string, replyToId: number | null = null) => ({
    channelId: chat,
    authorIdentityId: sasha,
    content,
    replyToId,
    mentionedIdentityIds: [] as IdentityId[],
    createdAt: e.clock.now,
  });
  const rowOf = async (id: number) =>
    (await db.select().from(bridgeMessages).where(eq(bridgeMessages.id, id)))[0];
  const chatEvents = (type?: string) =>
    e.events.filter((x: LiveEvent) => x.kind === 'chat' && (type === undefined || x.type === type));
  const contents = () => e.gw.messagesIn(chat).map((m) => m.content);
  return { e, chat, hook, sasha, outbox, opts, newMessage, rowOf, chatEvents, contents, logged, errors };
}

describe('BridgeOutbox.send', () => {
  it('writes a row sending, then sends through the webhook and saves the Discord message', async () => {
    const { e, chat, sasha, outbox, opts, newMessage, rowOf, chatEvents } = await setup();
    const allowed = allowedMentionsFor('', { users: ['200000000000000002'], mentionEveryone: false });
    const row = await outbox.send(newMessage('hello'), opts({ allowedMentions: allowed }));
    expect(row.status).toBe('sending');
    expect(chatEvents('message')).toMatchObject([{ messageId: row.id, onlyFor: sasha }]);
    await outbox.idle();
    const saved = await rowOf(row.id);
    expect(saved?.status).toBe('sent');
    expect(saved?.discordMessageId).not.toBeNull();
    const [m] = [...e.gw.messages.values()].filter((x) => x.channelId === chat);
    expect(m).toMatchObject({
      username: 'Sasha · portal',
      payload: { content: 'hello', allowedMentions: allowed },
    });
    expect(chatEvents('message').at(-1)).toMatchObject({ messageId: row.id, onlyFor: null });
    expect((await e.bridge.repo.channel(chat))?.lastMessageId).toBe(saved?.discordMessageId);
  });

  it('keeps the order of a channel when the first message is slow', async () => {
    const { e, outbox, opts, newMessage, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let first = true;
    vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      if (first) {
        first = false;
        await new Promise((r) => setTimeout(r, 40));
      }
      return real(h, p);
    });
    await outbox.send(newMessage('1'), opts());
    await outbox.send(newMessage('2'), opts());
    await outbox.send(newMessage('3'), opts());
    await outbox.idle();
    expect(contents()).toEqual(['1', '2', '3']);
  });

  it('tries three times with waits of 2 and 8 seconds, then fails with a warning and a Retry', async () => {
    const { e, chat, hook, sasha, outbox, opts, newMessage, rowOf, chatEvents, logged } = await setup();
    e.gw.failWebhookTimes = 2;
    const ok = await outbox.send(newMessage('late'), opts());
    await outbox.idle();
    expect((await rowOf(ok.id))?.status).toBe('sent');
    expect(e.sleeps).toEqual([2000, 8000]);

    e.sleeps.length = 0;
    e.gw.failWebhookTimes = SEND_ATTEMPTS;
    const bad = await outbox.send(newMessage('never'), opts());
    await outbox.idle();
    expect((await rowOf(bad.id))?.status).toBe('failed');
    expect(chatEvents('edit').at(-1)).toMatchObject({ messageId: bad.id, onlyFor: sasha });
    const warning = logged.filter((l) => l.includes('portal message not sent'));
    expect(warning).toHaveLength(1);
    const stored = await e.bridge.repo.channel(chat);
    for (const secret of [hook.token, stored?.webhookTokenEnc ?? '']) {
      expect(secret.length).toBeGreaterThan(8);
      expect(logged.join('\n')).not.toContain(secret);
    }

    await outbox.retry(bad.id, opts());
    await outbox.idle();
    expect((await rowOf(bad.id))?.status).toBe('sent');
  });

  it('does not retry a refusal of Discord (a 400)', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    const spy = vi
      .spyOn(e.gw, 'executeWebhook')
      .mockRejectedValue(Object.assign(new Error('Invalid Form Body'), { status: 400 }));
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(e.sleeps).toEqual([]);
    expect((await rowOf(row.id))?.status).toBe('failed');
  });

  it('retry of a message that is not failed says so', async () => {
    const { outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    await expect(outbox.retry(row.id, opts())).rejects.toMatchObject({
      detail: { key: ERROR_KEYS.chatNotFailed },
    });
  });

  it('makes a new webhook once when it was deleted by hand, and tells #bot-log', async () => {
    const { e, chat, hook, outbox, opts, newMessage, rowOf, contents } = await setup();
    e.gw.webhooks.delete(hook.id);
    const row = await outbox.send(newMessage('after'), opts());
    await outbox.idle();
    expect((await rowOf(row.id))?.status).toBe('sent');
    expect(contents()).toEqual(['after']);
    expect([...e.gw.webhooks.values()].filter((w) => w.channelId === chat)).toHaveLength(1);
    expect(e.posted.filter((t) => t.includes('stopped working'))).toHaveLength(1);
  });

  it('fails when the new webhook cannot be made either', async () => {
    const { e, hook, outbox, opts, newMessage, rowOf } = await setup();
    e.gw.webhooks.delete(hook.id);
    vi.spyOn(e.gw, 'createWebhook').mockRejectedValue(new Error('nope'));
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    expect((await rowOf(row.id))?.status).toBe('failed');
  });

  it('treats a rejected token (50027, a WebhookGoneError) as a webhook to recreate', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let first = true;
    vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      if (first) {
        first = false;
        throw new WebhookGoneError(h.id);
      }
      return real(h, p);
    });
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    expect((await rowOf(row.id))?.status).toBe('sent');
    expect(contents()).toEqual(['x']);
  });

  it('makes a new webhook when the token no longer opens (a rotated secret)', async () => {
    const { e, chat, hook, outbox, opts, newMessage, rowOf, contents } = await setup();
    const other = new WebhookVault(Buffer.alloc(32, 7));
    await db
      .update(portalChannels)
      .set({ webhookTokenEnc: other.seal(chat, hook.token) })
      .where(eq(portalChannels.channelId, chat));
    const row = await outbox.send(newMessage('rotated'), opts());
    await outbox.idle();
    expect((await rowOf(row.id))?.status).toBe('sent');
    expect(contents()).toEqual(['rotated']);
    expect(e.posted.some((t) => t.includes('stopped working'))).toBe(true);
  });

  it('drops a channel that was deleted on Discord: the row is gone', async () => {
    const { e, chat, outbox, opts, newMessage, rowOf } = await setup();
    vi.spyOn(e.gw, 'executeWebhook').mockRejectedValue(new ChannelGoneError(chat));
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    expect(await rowOf(row.id)).toBeUndefined();
    expect(await e.bridge.repo.channel(chat)).toBeNull();
  });

  it('ends quietly when the channel is unlinked while the message waits to get a new webhook', async () => {
    const { e, chat, hook, outbox, opts, newMessage, rowOf, errors } = await setup();
    e.gw.webhooks.delete(hook.id);
    vi.spyOn(e.bridge.links, 'recreateWebhook').mockImplementation(async () => {
      await e.bridge.repo.deleteChannel(chat);
      throw new Error(`channel ${chat} is not in the portal`);
    });
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    expect(await rowOf(row.id)).toBeUndefined();
    expect(e.sleeps).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('puts the reply line on Discord only', async () => {
    const { outbox, opts, newMessage, rowOf, contents } = await setup();
    const prefix = '> ↪ Vik: hi\n> https://discord.com/channels/1/2/3\n';
    const row = await outbox.send(newMessage('answer'), opts({ prefix }));
    await outbox.idle();
    expect(contents()).toEqual([`${prefix}answer`]);
    expect((await rowOf(row.id))?.content).toBe('answer');
  });

  it('sends a hand-typed token masked, without its uuid, a failure or a retry', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const typed = `a <portal:${UUID}> <@${UUID}> <@!${UUID}> <@&${UUID}> z`;
    const row = await outbox.send(newMessage(typed), opts());
    await outbox.idle();
    expect((await rowOf(row.id))?.status).toBe('sent');
    expect(e.sleeps).toEqual([]);
    expect(contents()).toEqual(['a <portal:…> <@…> <@…> <@&…> z']);
    expect((await rowOf(row.id))?.content).toBe(typed);
  });

  it('fails at once, without a retry, when the guard refuses an identity (a uuid in the username)', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const row = await outbox.send(newMessage('x'), opts({ username: `${UUID} · portal` }));
    await outbox.idle();
    expect((await rowOf(row.id))?.status).toBe('failed');
    expect(e.sleeps).toEqual([]);
    expect(contents()).toEqual([]);
  });

  it('never sends parse users together with users', async () => {
    const { e, outbox, opts, newMessage } = await setup();
    const spy = vi.spyOn(e.gw, 'executeWebhook');
    await outbox.send(
      newMessage('@everyone hi'),
      opts({ allowedMentions: allowedMentionsFor('@everyone hi', { users: ['1'], mentionEveryone: true }) }),
    );
    await outbox.idle();
    const sent = spy.mock.calls[0]?.[1] as WebhookPayload;
    expect(sent.allowedMentions.parse).toEqual(['everyone']);
    expect(sent.allowedMentions.users).toEqual(['1']);
  });

  it('does not send twice when the event of Discord saved the message before markSent: our row stays, the twin goes', async () => {
    const { e, chat, sasha, outbox, opts, newMessage, rowOf, chatEvents, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let twinId = 0;
    const spy = vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      const m = await real(h, p);
      const twin = await e.bridge.repo.insertFromDiscord({
        channelId: chat,
        discordMessageId: m.id,
        authorIdentityId: null,
        authorDiscordId: null,
        authorName: 'Sasha · portal',
        content: m.content,
        replyToId: null,
        embeds: [],
        attachments: [],
        reactions: [],
        mentionedIdentityIds: [],
        createdAt: m.createdAt,
        editedAt: null,
      });
      twinId = twin!.id;
      return m;
    });
    const row = await outbox.send(newMessage('once'), opts());
    await outbox.idle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(contents()).toEqual(['once']);
    expect(e.sleeps).toEqual([]);
    const rows = await db.select().from(bridgeMessages);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: row.id, status: 'sent', authorIdentityId: sasha, viaPortal: true });
    expect(await rowOf(twinId)).toBeUndefined();
    expect(chatEvents('delete')).toMatchObject([{ messageId: twinId }]);
    expect(chatEvents('message').at(-1)).toMatchObject({ messageId: row.id, onlyFor: null });
  });

  it('looks for the message when the answer is lost, even when the event of Discord already moved last_message_id', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let first = true;
    const spy = vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      const m = await real(h, p);
      if (first) {
        first = false;
        // The gateway tells the inbox about our own message before the error reaches the outbox.
        await e.bridge.inbox.created(e.gw.chatOf(m.id));
        throw new Error('socket hang up'); // no status: the message is on Discord
      }
      return m;
    });
    await outbox.send(newMessage('earlier'), opts());
    await outbox.idle();
    first = true;
    const row = await outbox.send(newMessage('lost answer'), opts());
    await outbox.idle();
    expect(spy).toHaveBeenCalledTimes(2); // each message once, both answers lost
    expect(contents()).toEqual(['earlier', 'lost answer']);
    expect(e.sleeps).toEqual([]);
    const saved = await rowOf(row.id);
    expect(saved?.status).toBe('sent');
    expect(saved?.discordMessageId).not.toBeNull();
  });

  it('does not take the message of another person for the lost one (same text, other name)', async () => {
    const { e, outbox, opts, newMessage, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let first = true;
    vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      if (first) {
        first = false;
        await real(h, { ...p, username: 'Other · portal' });
        throw new Error('socket hang up');
      }
      return real(h, p);
    });
    await outbox.send(newMessage('hello'), opts());
    await outbox.idle();
    expect(contents()).toEqual(['hello', 'hello']);
  });

  it('a message deleted in flight whose answer was lost is deleted on Discord when found', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      await real(h, p);
      await gate;
      throw new Error('socket hang up');
    });
    const row = await outbox.send(newMessage('x'), opts());
    await vi.waitFor(() => expect(contents()).toEqual(['x']), { interval: 1 });
    const removing = outbox.remove(row.id);
    release();
    await removing;
    await outbox.idle();
    expect(contents()).toEqual([]);
    expect(await rowOf(row.id)).toBeUndefined();
  });

  it('stop() ends the wait between attempts: the row stays sending, nothing is sent again, no crash is logged', async () => {
    const { e, opts, newMessage, rowOf, errors } = await setup();
    let waiting: () => void = () => undefined;
    const started = new Promise<void>((r) => (waiting = r));
    const slow = new BridgeOutbox({
      deps: {
        ...e.bridge.deps,
        sleep: () => {
          waiting();
          return new Promise<void>(() => undefined); // never ends by itself
        },
      },
      repo: e.bridge.repo,
      vault: e.bridge.vault,
      links: e.bridge.links,
      files: { filesFor: async () => [], release: async () => {} },
    });
    const spy = vi.spyOn(e.gw, 'executeWebhook');
    e.gw.failWebhookTimes = 1;
    const row = await slow.send(newMessage('x'), opts());
    await started;
    slow.stop();
    await slow.idle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await rowOf(row.id))?.status).toBe('sending');
    expect(errors).toEqual([]);
  });

  it('sends again when the lost answer was a real failure (nothing on Discord)', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    e.gw.failWebhookTimes = 1;
    const row = await outbox.send(newMessage('same text'), opts());
    await outbox.idle();
    expect(contents()).toEqual(['same text']);
    expect((await rowOf(row.id))?.status).toBe('sent');
    expect(e.sleeps).toEqual([2000]);
  });

  it('does not take an older identical message of the same webhook for the lost one', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const first = await outbox.send(newMessage('ok'), opts());
    await outbox.idle();
    e.gw.failWebhookTimes = 1;
    const second = await outbox.send(newMessage('ok'), opts());
    await outbox.idle();
    expect(contents()).toEqual(['ok', 'ok']);
    expect((await rowOf(first.id))?.discordMessageId).not.toBe((await rowOf(second.id))?.discordMessageId);
  });

  it('does not take for the lost one an identical message of the webhook older than the attempt', async () => {
    const { e, chat, hook, outbox, opts, newMessage, rowOf } = await setup();
    // An identical message of our webhook, written a minute before the attempt on the clock of the bridge and never
    // saved. It goes straight into the fake Discord with the id of that minute: its ids only grow, and the setup already
    // wrote messages with later ids.
    const at = new Date(e.clock.now.getTime() - 60_000);
    const oldId = SnowflakeUtil.generate({ timestamp: at }).toString();
    e.gw.messages.set(oldId, {
      channelId: chat,
      payload: { content: 'same', allowedMentions: { parse: [] } },
      authorId: hook.id,
      at,
      attachments: [],
      webhookId: hook.id,
      username: webhookUsername('Sasha'),
    });
    e.gw.failWebhookTimes = 1;
    const row = await outbox.send(newMessage('same'), opts());
    await outbox.idle();
    const saved = await rowOf(row.id);
    expect(saved?.status).toBe('sent');
    expect(saved?.discordMessageId).not.toBe(oldId);
  });

  it('fails at once when the channel has too many webhooks for a new one', async () => {
    const { e, hook, outbox, opts, newMessage, rowOf } = await setup();
    e.gw.webhooks.delete(hook.id);
    const spy = vi.spyOn(e.gw, 'createWebhook').mockRejectedValue(new TooManyWebhooksError('x'));
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(e.sleeps).toEqual([]);
    expect((await rowOf(row.id))?.status).toBe('failed');
  });

  it('hands the files to the webhook and releases them once sent; the before hook failing deletes the row', async () => {
    const { e, opts, newMessage, rowOf, chat } = await setup();
    const files: WebhookFile[] = [{ name: 'a.png', data: new Uint8Array([1, 2, 3]) }];
    const released: number[] = [];
    const withFiles = new BridgeOutbox({
      deps: e.bridge.deps,
      repo: e.bridge.repo,
      vault: e.bridge.vault,
      links: e.bridge.links,
      files: { filesFor: async () => files, release: async (id) => void released.push(id) },
    });
    const row = await withFiles.send(newMessage('pic'), opts());
    await withFiles.idle();
    expect(released).toEqual([row.id]);
    const [id] = [...e.gw.webhookFiles.keys()];
    expect(e.gw.webhookFiles.get(id!)?.[0]?.name).toBe('a.png');

    await expect(
      withFiles.send(newMessage('boom'), opts(), async () => {
        throw new Error('upload gone');
      }),
    ).rejects.toThrow('upload gone');
    expect(await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, chat))).toHaveLength(1);
    expect(await rowOf(row.id)).toBeDefined();

    const guarded = new BridgeOutbox({
      deps: e.bridge.deps,
      repo: e.bridge.repo,
      vault: e.bridge.vault,
      links: e.bridge.links,
      files: {
        filesFor: async () => [{ name: `${UUID}.png`, data: new Uint8Array() }],
        release: async () => {},
      },
    });
    const bad = await guarded.send(newMessage('x'), opts());
    await guarded.idle();
    expect((await rowOf(bad.id))?.status).toBe('failed');
  });

  it('lets the next message of the channel go when one delivery hangs, and says so', async () => {
    const { e, opts, newMessage, rowOf, logged } = await setup();
    let first = true;
    const slow = new BridgeOutbox({
      deps: e.bridge.deps,
      repo: e.bridge.repo,
      vault: e.bridge.vault,
      links: e.bridge.links,
      // The images of the first message never come (a query that hangs); the second has none.
      files: {
        filesFor: () => {
          if (!first) return Promise.resolve([]);
          first = false;
          return new Promise<WebhookFile[]>(() => undefined);
        },
        release: async () => {},
      },
      jobTimeoutMs: 50,
    });
    const stuck = await slow.send(newMessage('stuck'), opts());
    const next = await slow.send(newMessage('next'), opts());
    await vi.waitFor(async () => expect((await rowOf(next.id))?.status).toBe('sent'));
    expect((await rowOf(stuck.id))?.status).toBe('sending');
    expect(logged.some((l) => l.includes('took too long'))).toBe(true);
    slow.stop();
  });
});

describe('BridgeOutbox.edit', () => {
  it('edits the message on Discord with the prefix and the row with the new text', async () => {
    const { e, outbox, opts, newMessage, rowOf, chatEvents } = await setup();
    const row = await outbox.send(newMessage('old'), opts());
    await outbox.idle();
    const prefix = '> ↪ Vik: hi\n> link\n';
    const edited = await outbox.edit(row.id, 'new', [], {
      prefix,
      allowedMentions: allowedMentionsFor('new', { users: [], mentionEveryone: false }),
    });
    const saved = await rowOf(row.id);
    expect(saved?.content).toBe('new');
    expect(saved?.editedAt).not.toBeNull();
    expect(edited.content).toBe('new');
    const sent = e.gw.messages.get(saved!.discordMessageId!);
    expect(sent?.payload.content).toBe(`${prefix}new`);
    expect(chatEvents('edit').at(-1)).toMatchObject({ messageId: row.id, onlyFor: null });
  });

  it('a message deleted on Discord leaves the portal and the person is told', async () => {
    const { e, outbox, opts, newMessage, rowOf, chatEvents } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    e.gw.messages.delete((await rowOf(row.id))!.discordMessageId!);
    const err = await outbox
      .edit(row.id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('y', { users: [], mentionEveryone: false }),
      })
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as UserFacingError).detail?.key).toBe(ERROR_KEYS.chatMessageGone);
    expect(await rowOf(row.id)).toBeUndefined();
    expect(chatEvents('delete')).toHaveLength(1);
  });

  it('a Discord that does not answer is DiscordUnavailableError and the row stays as it was', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    const spy = vi.spyOn(e.gw, 'editWebhookMessage').mockRejectedValue(new Error('no answer'));
    await expect(
      outbox.edit(row.id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('y', { users: [], mentionEveryone: false }),
      }),
    ).rejects.toBeInstanceOf(DiscordUnavailableError);
    expect(spy).toHaveBeenCalledTimes(2); // one new attempt, then the person is told
    expect((await rowOf(row.id))?.content).toBe('x');
  });

  it('an edit that fails once goes through on the new attempt', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    e.gw.failOn = 'editWebhookMessage';
    await outbox.edit(row.id, 'y', [], {
      prefix: '',
      allowedMentions: allowedMentionsFor('y', { users: [], mentionEveryone: false }),
    });
    expect((await rowOf(row.id))?.content).toBe('y');
  });

  it('a refusal while checking that a message exists (403) is not "try again"', async () => {
    const { e, outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    vi.spyOn(e.gw, 'editWebhookMessage').mockResolvedValue(null);
    vi.spyOn(e.gw, 'chatMessage').mockRejectedValue(
      Object.assign(new Error('Missing Access'), { status: 403 }),
    );
    await expect(
      outbox.edit(row.id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('y', { users: [], mentionEveryone: false }),
      }),
    ).rejects.toMatchObject({ detail: { key: ERROR_KEYS.chatNotEditable } });
  });

  it('a message that is not sent, or came from Discord, cannot be edited', async () => {
    const { e, chat, outbox, opts, newMessage } = await setup();
    const edit = (id: number) =>
      outbox.edit(id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('y', { users: [], mentionEveryone: false }),
      });
    e.gw.failWebhookTimes = SEND_ATTEMPTS;
    const failed = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    await expect(edit(failed.id)).rejects.toMatchObject({ detail: { key: ERROR_KEYS.chatNotEditable } });
    const { id } = await e.discordSays(chat, PERSONAS.vik.id, 'from discord');
    const fromDiscord = await e.bridge.repo.byDiscordId(id);
    await expect(edit(fromDiscord!.id)).rejects.toMatchObject({
      detail: { key: ERROR_KEYS.chatNotEditable },
    });
  });

  it('a message of a webhook that was recreated cannot be edited: the row and Discord stay as they were', async () => {
    const { e, hook, outbox, opts, newMessage, rowOf } = await setup();
    const old = await outbox.send(newMessage('old'), opts());
    await outbox.idle();
    const oldDiscordId = (await rowOf(old.id))!.discordMessageId!;
    e.gw.webhooks.delete(hook.id);
    await outbox.send(newMessage('new'), opts());
    await outbox.idle();
    const err = await outbox
      .edit(old.id, 'edited', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
      })
      .catch((x: unknown) => x);
    expect((err as UserFacingError).detail?.key).toBe(ERROR_KEYS.chatNotEditable);
    expect((await rowOf(old.id))?.content).toBe('old');
    expect(e.gw.messages.get(oldDiscordId)?.payload.content).toBe('old');
  });

  it('a webhook that is gone on an edit is not recreated, the message is not editable', async () => {
    const { e, hook, outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    e.gw.webhooks.delete(hook.id);
    const create = vi.spyOn(e.gw, 'createWebhook');
    await expect(
      outbox.edit(row.id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
      }),
    ).rejects.toMatchObject({ detail: { key: ERROR_KEYS.chatNotEditable } });
    expect(create).not.toHaveBeenCalled();
  });

  it('a refusal of Discord on an edit (a 400) is not "try again": it is not editable', async () => {
    const { e, outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    vi.spyOn(e.gw, 'editWebhookMessage').mockRejectedValue(Object.assign(new Error('bad'), { status: 400 }));
    await expect(
      outbox.edit(row.id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
      }),
    ).rejects.toMatchObject({ detail: { key: ERROR_KEYS.chatNotEditable } });
  });

  it('a 5xx on an edit is DiscordUnavailableError with its own text', async () => {
    const { e, outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    vi.spyOn(e.gw, 'editWebhookMessage').mockRejectedValue(Object.assign(new Error('bad'), { status: 503 }));
    const err = await outbox
      .edit(row.id, 'y', [], {
        prefix: '',
        allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
      })
      .catch((x: unknown) => x);
    expect(err).toBeInstanceOf(DiscordUnavailableError);
    expect((err as Error).message).toBe("Discord isn't answering. Try again in a minute.");
  });
});

describe('BridgeOutbox.remove', () => {
  it('deletes a portal message with the webhook', async () => {
    const { e, outbox, opts, newMessage, rowOf, chat } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    const gone = await outbox.remove(row.id);
    expect(gone?.id).toBe(row.id);
    expect(await rowOf(row.id)).toBeUndefined();
    expect(e.gw.messagesIn(chat)).toEqual([]);
  });

  it('deletes a message of Discord with the bot', async () => {
    const { e, chat, outbox } = await setup();
    const { id } = await e.discordSays(chat, PERSONAS.vik.id, 'hello');
    const spy = vi.spyOn(e.gw, 'deleteMessage');
    const row = await e.bridge.repo.byDiscordId(id);
    await outbox.remove(row!.id);
    expect(spy).toHaveBeenCalledWith(chat, id);
    expect(e.gw.messages.has(id)).toBe(false);
  });

  it('a delete during a slow send leaves nothing on Discord and no row', async () => {
    const { e, outbox, opts, newMessage, rowOf, chat } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      await new Promise((r) => setTimeout(r, 40));
      return real(h, p);
    });
    const row = await outbox.send(newMessage('x'), opts());
    const removing = outbox.remove(row.id);
    await removing;
    await outbox.idle();
    expect(e.gw.messagesIn(chat)).toEqual([]);
    expect(await rowOf(row.id)).toBeUndefined();
  });

  it('a Discord that does not answer is DiscordUnavailableError and the row stays', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    const spy = vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(new Error('no answer'));
    await expect(outbox.remove(row.id)).rejects.toBeInstanceOf(DiscordUnavailableError);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await rowOf(row.id)).toBeDefined();
  });

  it('a delete that fails once goes through on the new attempt', async () => {
    const { e, outbox, opts, newMessage, rowOf, chat } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    e.gw.failOn = 'deleteWebhookMessage';
    await outbox.remove(row.id);
    expect(await rowOf(row.id)).toBeUndefined();
    expect(e.gw.messagesIn(chat)).toEqual([]);
  });

  it('a 403 of the webhook and of the bot on a delete is notDeletable with its key', async () => {
    const { e, outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    vi.spyOn(e.gw, 'deleteMessage').mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    await expect(outbox.remove(row.id)).rejects.toMatchObject({
      detail: { key: ERROR_KEYS.chatNotDeletable },
    });
  });

  it('deletes with the bot when the webhook refuses outside a thread (a 50001)', async () => {
    const { e, chat, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    const discordId = (await rowOf(row.id))!.discordMessageId!;
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(
      new DiscordAPIError({ code: 50001, message: 'Missing Access' }, 50001, 403, 'DELETE', 'webhook', {}),
    );
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    await outbox.remove(row.id);
    expect(bot).toHaveBeenCalledWith(chat, discordId);
    expect(await rowOf(row.id)).toBeUndefined();
    expect(e.gw.messages.has(discordId)).toBe(false);
  });

  it('a row that got its Discord id after the read goes through the queue and is deleted on Discord (race)', async () => {
    const { e, hook, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    // Back to "not delivered", as the read of remove will see it, while the delivery saves its id before the DELETE.
    const real = await e.gw.executeWebhook(
      { id: hook.id, token: hook.token },
      { content: 'raced', username: 'Sasha · portal', files: [], allowedMentions: { parse: [] } },
    );
    await db
      .update(bridgeMessages)
      .set({ discordMessageId: null, status: 'sending' })
      .where(eq(bridgeMessages.id, row.id));
    const readOnce = vi.spyOn(e.bridge.repo, 'message');
    const original = e.bridge.repo.message.bind(e.bridge.repo);
    readOnce.mockImplementationOnce(async (id) => {
      const r = await original(id);
      await db
        .update(bridgeMessages)
        .set({ discordMessageId: real.id, status: 'sent' })
        .where(eq(bridgeMessages.id, id));
      return r;
    });
    await outbox.remove(row.id);
    expect(await rowOf(row.id)).toBeUndefined();
    expect(e.gw.messages.has(real.id)).toBe(false);
  });

  it('a message already gone on Discord is not an error', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    e.gw.messages.delete((await rowOf(row.id))!.discordMessageId!);
    await expect(outbox.remove(row.id)).resolves.toBeTruthy();
    expect(await rowOf(row.id)).toBeUndefined();
  });

  it('a message that never reached Discord only loses its row', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    e.gw.failWebhookTimes = SEND_ATTEMPTS;
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    await outbox.remove(row.id);
    expect(await rowOf(row.id)).toBeUndefined();
  });
  it('a message of a webhook that was recreated is deleted on Discord too, with the bot', async () => {
    const { e, hook, chat, outbox, opts, newMessage, rowOf } = await setup();
    const old = await outbox.send(newMessage('old'), opts());
    await outbox.idle();
    const oldDiscordId = (await rowOf(old.id))!.discordMessageId!;
    e.gw.webhooks.delete(hook.id);
    await outbox.send(newMessage('new'), opts());
    await outbox.idle();
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    await outbox.remove(old.id);
    expect(bot).toHaveBeenCalledWith(chat, oldDiscordId);
    expect(e.gw.messages.has(oldDiscordId)).toBe(false);
    expect(await rowOf(old.id)).toBeUndefined();
  });

  it('a message deleted while it waits in the queue is never sent, and does not wait for the one in front', async () => {
    const { e, outbox, opts, newMessage, rowOf, contents } = await setup();
    const real = e.gw.executeWebhook.bind(e.gw);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let first = true;
    vi.spyOn(e.gw, 'executeWebhook').mockImplementation(async (h, p) => {
      if (first) {
        first = false;
        await gate;
      }
      return real(h, p);
    });
    await outbox.send(newMessage('slow first'), opts());
    const second = await outbox.send(newMessage('deleted before delivery'), opts());
    // The first one is still held: if remove waited behind it, this would never finish.
    await outbox.remove(second.id);
    expect(await rowOf(second.id)).toBeUndefined();
    release();
    await outbox.idle();
    expect(contents()).toEqual(['slow first']);
  });

  it('a channel deleted on Discord during a delete drops the channel', async () => {
    const { e, chat, outbox, opts, newMessage } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(new ChannelGoneError(chat));
    await outbox.remove(row.id);
    expect(await e.bridge.repo.channel(chat)).toBeNull();
  });

  it('a refusal of Discord on a delete (a 403) is not "try again"', async () => {
    const { e, outbox, opts, newMessage, rowOf } = await setup();
    const row = await outbox.send(newMessage('x'), opts());
    await outbox.idle();
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    vi.spyOn(e.gw, 'deleteMessage').mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));
    const err = await outbox.remove(row.id).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect(err).not.toBeInstanceOf(DiscordUnavailableError);
    expect(await rowOf(row.id)).toBeDefined();
  });
});

describe('BridgeOutbox.failStuck', () => {
  it('turns the rows sending into failed, one edit event each', async () => {
    const { sasha, outbox, newMessage, rowOf, chatEvents, e } = await setup();
    const a = await e.bridge.repo.insertFromPortal(newMessage('a'));
    const b = await e.bridge.repo.insertFromPortal(newMessage('b'));
    expect(await outbox.failStuck()).toBe(2);
    expect((await rowOf(a.id))?.status).toBe('failed');
    expect((await rowOf(b.id))?.status).toBe('failed');
    expect(chatEvents('edit').map((x) => (x.kind === 'chat' ? x.onlyFor : null))).toEqual([sasha, sasha]);
  });
});
