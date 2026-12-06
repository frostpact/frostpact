import {
  AttachmentBuilder,
  Collection,
  DiscordAPIError,
  EmbedBuilder,
  GatewayRateLimitError,
  MessageReferenceType,
  MessageType,
  type APIMessage,
  ChannelFlags,
  ChannelFlagsBitField,
  ChannelType,
  ForumLayoutType,
  OverwriteType,
  SnowflakeUtil,
  SortOrderType,
  type Guild,
  type Message,
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import {
  chatMessageFromApi,
  DiscordGuildGateway,
  toChatMessage,
  toPostInfo,
} from '../../../src/core/gateway/discord.ts';
import {
  ChannelGoneError,
  MembersBusyError,
  MissingPermissionsError,
  ThreadArchivedError,
  ThreadLockedError,
  TooManyWebhooksError,
  WebhookGoneError,
} from '../../../src/core/gateway/errors.ts';
import { IdentityLeakError, neutralizeIdentityTokens } from '../../../src/core/gateway/userIds.ts';
import { testIdentity } from '../../helpers/people.ts';
import { rateLimitedGuild } from '../../fakes/fakeMembersGuild.ts';

const BASE = Date.parse('2026-12-01T10:00:00Z');

/** A message as discord.js gives it, with only what the gateway reads; ids 1, 2, 3… from the oldest. */
function message(n: number) {
  return {
    id: String(n),
    author: { id: 'u1', displayName: 'Frosty', bot: false },
    member: null,
    createdAt: new Date(BASE + n * 1000),
    content: `message ${n}`,
    attachments: new Collection<string, { name: string }>(),
    embeds: [],
  };
}

/**
 * A guild with one text channel of `count` messages. A page holds up to `limit` messages after the id `after`,
 * newest first: the gateway has to put them in order.
 */
function guildWith(count: number) {
  const all = Array.from({ length: count }, (_, i) => message(i + 1));
  const fetch = vi.fn(async (options: { limit: number; after: string; cache: boolean }) => {
    const page = all.filter((m) => BigInt(m.id) > BigInt(options.after)).slice(0, options.limit);
    return new Collection(page.reverse().map((m) => [m.id, m]));
  });
  const channel = { id: 'ticket-ch', isTextBased: () => true, messages: { fetch } };
  const guild = { channels: { fetch: async (id: string) => (id === 'ticket-ch' ? channel : null) } };
  return { gateway: new DiscordGuildGateway(guild as unknown as Guild), fetch };
}

const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe('DiscordGuildGateway.fetchMessages', () => {
  it('reads more than 100 messages in pages of 100 from the oldest, and gives them oldest first', async () => {
    const { gateway, fetch } = guildWith(250);
    const { messages, truncated } = await gateway.fetchMessages('ticket-ch', 5000);
    expect(truncated).toBe(false);
    expect(messages.map((m) => m.id)).toEqual(ids(1, 250));
    expect(fetch.mock.calls.map(([options]) => options)).toEqual([
      { limit: 100, after: '0', cache: false },
      { limit: 100, after: '100', cache: false },
      { limit: 100, after: '200', cache: false },
    ]);
    expect(messages[0]).toEqual({
      id: '1',
      authorId: 'u1',
      authorName: 'Frosty',
      authorBot: false,
      createdAt: new Date(BASE + 1000),
      content: 'message 1',
      attachments: [],
      embeds: [],
    });
    // A last full page: one more request finds nothing after it.
    const even = guildWith(200);
    expect((await even.gateway.fetchMessages('ticket-ch', 5000)).messages.map((m) => m.id)).toEqual(
      ids(1, 200),
    );
    expect(even.fetch).toHaveBeenCalledTimes(3);
  });

  it('stops at the maximum and says that more messages were left out', async () => {
    const { gateway, fetch } = guildWith(250);
    const { messages, truncated } = await gateway.fetchMessages('ticket-ch', 150);
    expect(truncated).toBe(true);
    expect(messages.map((m) => m.id)).toEqual(ids(1, 150));
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('DiscordGuildGateway.listMembers', () => {
  it('gives the cache of discord.js when Discord refuses a new read, the caller allows it and it has every member', async () => {
    const { guild, names } = rateLimitedGuild(3, 3);
    const members = await new DiscordGuildGateway(guild).listMembers({ allowCache: true });
    expect(members.map((m) => m.displayName)).toEqual(names);
    expect(members[0]).toMatchObject({ roleIds: [], bot: false, username: 'player0', administrator: false });
  });

  it('says how long to wait when the caller allows the cache and it misses members', async () => {
    const { guild } = rateLimitedGuild(3, 2);
    const read = new DiscordGuildGateway(guild).listMembers({ allowCache: true });
    await expect(read).rejects.toBeInstanceOf(MembersBusyError);
    await expect(read).rejects.toMatchObject({ retryAfterMs: 28_959 });
  });

  it('does not trust the cache when the server does not say how many members it has', async () => {
    const { guild } = rateLimitedGuild(3, 3);
    // memberCount is a number for discord.js; a server whose count is missing must not look complete.
    (guild as unknown as { memberCount: number | undefined }).memberCount = undefined;
    await expect(new DiscordGuildGateway(guild).listMembers({ allowCache: true })).rejects.toBeInstanceOf(
      MembersBusyError,
    );
  });

  it('gives the rate limit to a caller that does not allow the cache, even when it has every member', async () => {
    for (const cached of [3, 2]) {
      const { guild } = rateLimitedGuild(3, cached);
      await expect(new DiscordGuildGateway(guild).listMembers(), `${cached} cached`).rejects.toBeInstanceOf(
        GatewayRateLimitError,
      );
    }
  });
});

const CDN = 'https://cdn.discordapp.com/attachments/500/700';

/** A message in the shape of discord.js, with what toChatMessage reads. */
function chatShaped(over: Record<string, unknown> = {}): Message {
  const attachment = {
    id: '700',
    name: 'frost.png',
    size: 2048,
    contentType: 'image/png',
    width: 640,
    height: 480,
    url: `${CDN}/frost.png?ex=1`,
    description: 'The map of the rally, the furnace in the middle',
  };
  return {
    ...message(9),
    id: '900',
    channelId: '500',
    type: MessageType.Default,
    webhookId: null,
    editedAt: null,
    reference: null,
    mentions: { users: new Collection([['300000000000000001', {}]]) },
    attachments: new Collection([[attachment.id, attachment]]),
    embeds: [
      {
        title: 'Event',
        description: 'Soon',
        url: null,
        color: 0x112233,
        fields: [{ name: 'When', value: 'Today', inline: true }],
        footer: { text: 'ELM' },
        image: { url: `${CDN}/x.png` },
      },
      {
        title: null,
        description: null,
        url: null,
        color: null,
        fields: [],
        footer: null,
        image: { url: 'https://example.com/a.png' },
      },
    ],
    reactions: {
      cache: new Collection([
        ['a', { emoji: { id: null, name: '🔥', animated: false }, count: 3 }],
        ['b', { emoji: { id: '123', name: 'elm', animated: true }, count: 1 }],
      ]),
    },
    ...over,
  } as unknown as Message;
}

const EXPECTED_ATTACHMENT = {
  id: '700',
  name: 'frost.png',
  size: 2048,
  contentType: 'image/png',
  width: 640,
  height: 480,
  url: `${CDN}/frost.png?ex=1`,
  description: 'The map of the rally, the furnace in the middle',
};

describe('toChatMessage', () => {
  it('reads a normal message with its attachments, embeds, reactions and mentions', () => {
    expect(toChatMessage(chatShaped())).toEqual({
      id: '900',
      channelId: '500',
      kind: 'message',
      authorId: 'u1',
      authorName: 'Frosty',
      authorBot: false,
      webhookId: null,
      content: 'message 9',
      createdAt: new Date(BASE + 9000),
      editedAt: null,
      replyToId: null,
      mentionedUserIds: ['300000000000000001'],
      attachments: [EXPECTED_ATTACHMENT],
      embeds: [
        {
          title: 'Event',
          description: 'Soon',
          url: null,
          color: 0x112233,
          fields: [{ name: 'When', value: 'Today', inline: true }],
          footer: 'ELM',
          // The image is the attachment of the same message.
          imageAttachment: '700',
        },
        {
          title: null,
          description: null,
          url: null,
          color: null,
          fields: [],
          footer: null,
          // An external image: the portal cannot show it.
          imageAttachment: null,
        },
      ],
      reactions: [
        { emoji: { id: null, name: '🔥', animated: false }, count: 3 },
        { emoji: { id: '123', name: 'elm', animated: true }, count: 1 },
      ],
      forwarded: false,
    });
  });

  it('tells a message from a system message, and reads the reply, the webhook and the edit', () => {
    expect(toChatMessage(chatShaped({ type: MessageType.UserJoin })).kind).toBe('system');
    const reply = toChatMessage(
      chatShaped({
        type: MessageType.Reply,
        reference: { messageId: '850' },
        webhookId: 'wh1',
        editedAt: new Date(BASE + 99),
      }),
    );
    expect(reply).toMatchObject({
      kind: 'message',
      replyToId: '850',
      webhookId: 'wh1',
      editedAt: new Date(BASE + 99),
    });
  });

  it('takes a reply only from a real reply: a forward, a crosspost and a pin have none', () => {
    const ref = { messageId: '850' };
    for (const over of [
      { type: MessageType.Default, reference: ref },
      { type: MessageType.Default, reference: ref, flags: { has: () => true } },
      { type: MessageType.ChannelPinnedMessage, reference: ref },
    ]) {
      expect(toChatMessage(chatShaped(over)).replyToId, JSON.stringify(over)).toBeNull();
    }
  });

  it('shows the answers of a bot to a command as messages', () => {
    for (const type of [MessageType.ChatInputCommand, MessageType.ContextMenuCommand]) {
      expect(toChatMessage(chatShaped({ type })).kind).toBe('message');
    }
  });

  it('carries the alt text of an attachment, and null for one without', () => {
    const plain = { ...EXPECTED_ATTACHMENT, id: '702', name: 'plain.png', description: null };
    const m = toChatMessage(chatShaped({ attachments: new Collection([['702', plain]]) }));
    expect(m.attachments).toEqual([{ ...plain, description: null }]);
    expect(toChatMessage(chatShaped()).attachments[0]?.description).toBe(
      'The map of the rally, the furnace in the middle',
    );
  });

  it('does not take an image of another message as an attachment', () => {
    const m = chatShaped({ attachments: new Collection() });
    expect(toChatMessage(m).embeds[0]?.imageAttachment).toBeNull();
  });

  it('reads a forward from the original in its snapshot, with no mention', () => {
    const snapshot = {
      content: 'Rally at 20:00 <@300000000000000001>',
      attachments: new Collection([
        ['701', { ...EXPECTED_ATTACHMENT, id: '701', name: 'rally.png', url: `${CDN}/rally.png?ex=2` }],
      ]),
      embeds: [],
    };
    const forward = toChatMessage(
      chatShaped({
        content: '',
        attachments: new Collection(),
        embeds: [],
        reference: { type: MessageReferenceType.Forward, messageId: '850', channelId: '400' },
        messageSnapshots: new Collection([['850', snapshot]]),
      }),
    );
    expect(forward).toMatchObject({
      content: 'Rally at 20:00 <@300000000000000001>',
      forwarded: true,
      mentionedUserIds: [],
      replyToId: null,
      embeds: [],
    });
    expect(forward.attachments.map((a) => [a.id, a.name])).toEqual([['701', 'rally.png']]);
    // A forward that came without its snapshot shows what it has, as a normal message.
    const bare = toChatMessage(
      chatShaped({ reference: { type: MessageReferenceType.Forward, messageId: '850' } }),
    );
    expect(bare).toMatchObject({ content: 'message 9', forwarded: false });
  });
});

describe('the answer of a bot to a command', () => {
  it('is a normal message of the bot, not of a webhook', () => {
    const m = toChatMessage(chatShaped({ webhookId: 'app1', applicationId: 'app1' }));
    expect(m.webhookId).toBeNull();
    expect(toChatMessage(chatShaped({ webhookId: 'wh1', applicationId: 'app1' })).webhookId).toBe('wh1');
    expect(toChatMessage(chatShaped({ webhookId: 'wh1', applicationId: null })).webhookId).toBe('wh1');
  });

  it('is the same from the API form', () => {
    const base = {
      id: '900',
      channel_id: '500',
      type: MessageType.ChatInputCommand,
      author: { id: 'app1', username: 'Test Bot', bot: true },
      content: 'pong',
      timestamp: new Date(BASE).toISOString(),
      edited_timestamp: null,
      mentions: [],
      attachments: [],
      embeds: [],
    };
    expect(
      chatMessageFromApi({ ...base, webhook_id: 'app1', application_id: 'app1' } as unknown as APIMessage)
        .webhookId,
    ).toBeNull();
    expect(
      chatMessageFromApi({ ...base, webhook_id: 'wh1', application_id: 'app1' } as unknown as APIMessage)
        .webhookId,
    ).toBe('wh1');
    expect(chatMessageFromApi({ ...base, webhook_id: 'wh1' } as unknown as APIMessage).webhookId).toBe('wh1');
  });
});

describe('chatMessageFromApi', () => {
  const raw = {
    id: '900',
    channel_id: '500',
    type: MessageType.Reply,
    webhook_id: 'wh1',
    author: { id: 'wh1', username: 'Sasha · portal', global_name: null, bot: true },
    content: 'hello',
    timestamp: new Date(BASE).toISOString(),
    edited_timestamp: new Date(BASE + 99).toISOString(),
    message_reference: { message_id: '850' },
    mentions: [{ id: '300000000000000001' }],
    attachments: [
      {
        id: '700',
        filename: 'frost.png',
        size: 2048,
        content_type: 'image/png',
        width: 640,
        height: 480,
        url: `${CDN}/frost.png?ex=1`,
        description: 'The map of the rally, the furnace in the middle',
      },
    ],
    embeds: [
      {
        title: 'Event',
        description: 'Soon',
        color: 0x112233,
        fields: [{ name: 'When', value: 'Today', inline: true }],
        footer: { text: 'ELM' },
        image: { url: `${CDN}/x.png` },
      },
    ],
    reactions: [{ count: 2, emoji: { id: null, name: '🔥' } }],
  } as unknown as APIMessage;

  it('reads the message as the API gives it', () => {
    expect(chatMessageFromApi(raw)).toEqual({
      id: '900',
      channelId: '500',
      kind: 'message',
      authorId: 'wh1',
      authorName: 'Sasha · portal',
      authorBot: true,
      webhookId: 'wh1',
      content: 'hello',
      createdAt: new Date(BASE),
      editedAt: new Date(BASE + 99),
      replyToId: '850',
      mentionedUserIds: ['300000000000000001'],
      attachments: [EXPECTED_ATTACHMENT],
      embeds: [
        {
          title: 'Event',
          description: 'Soon',
          url: null,
          color: 0x112233,
          fields: [{ name: 'When', value: 'Today', inline: true }],
          footer: 'ELM',
          imageAttachment: '700',
        },
      ],
      reactions: [{ emoji: { id: null, name: '🔥', animated: false }, count: 2 }],
      forwarded: false,
    });
  });

  it('takes a reply only from a real reply, and shows the answers of a bot to a command', () => {
    const base = raw as unknown as Record<string, unknown>;
    const ref = { message_id: '850', type: 1 };
    for (const over of [
      { type: MessageType.Default, message_reference: ref },
      { type: MessageType.Default, flags: 2, message_reference: { message_id: '850' } },
      { type: MessageType.ChannelPinnedMessage, message_reference: { message_id: '850' } },
    ]) {
      const m = chatMessageFromApi({ ...base, ...over } as unknown as APIMessage);
      expect(m.replyToId, JSON.stringify(over)).toBeNull();
    }
    for (const type of [MessageType.ChatInputCommand, MessageType.ContextMenuCommand]) {
      expect(chatMessageFromApi({ ...base, type } as unknown as APIMessage).kind).toBe('message');
    }
  });

  it('keeps the animated flag of a reaction', () => {
    const withAnimated = {
      ...(raw as unknown as Record<string, unknown>),
      reactions: [{ count: 1, emoji: { id: '5', name: 'elm', animated: true } }],
    } as unknown as APIMessage;
    expect(chatMessageFromApi(withAnimated).reactions[0]?.emoji.animated).toBe(true);
  });

  it('gives a system message and no webhook, edit or reply when the API has none', () => {
    const plain = {
      ...raw,
      type: MessageType.UserJoin,
      webhook_id: undefined,
      edited_timestamp: null,
      message_reference: undefined,
      reactions: undefined,
    } as unknown as APIMessage;
    expect(chatMessageFromApi(plain)).toMatchObject({
      kind: 'system',
      webhookId: null,
      editedAt: null,
      replyToId: null,
      reactions: [],
    });
  });

  it('carries the alt text of an attachment, and null when the API gives none', () => {
    const bare = { ...(raw as unknown as { attachments: Record<string, unknown>[] }).attachments[0] };
    delete bare.description;
    const m = chatMessageFromApi({ ...(raw as object), attachments: [bare] } as unknown as APIMessage);
    expect(m.attachments).toEqual([{ ...EXPECTED_ATTACHMENT, description: null }]);
  });

  it('reads a forward from its first snapshot', () => {
    const forward = chatMessageFromApi({
      ...(raw as unknown as Record<string, unknown>),
      type: MessageType.Default,
      webhook_id: undefined,
      content: '',
      attachments: [],
      embeds: [],
      message_reference: { type: MessageReferenceType.Forward, message_id: '850', channel_id: '400' },
      message_snapshots: [
        {
          message: {
            content: 'Rally at 20:00',
            attachments: (raw as unknown as { attachments: unknown[] }).attachments,
            embeds: [],
          },
        },
      ],
    } as unknown as APIMessage);
    expect(forward).toMatchObject({
      content: 'Rally at 20:00',
      forwarded: true,
      mentionedUserIds: [],
      replyToId: null,
    });
    expect(forward.attachments).toEqual([EXPECTED_ATTACHMENT]);
  });
});

describe('DiscordGuildGateway webhooks', () => {
  const hook = { id: 'wh1', token: 'secret-token-value' };
  const payload = {
    content: 'hello',
    username: 'Sasha · portal',
    files: [],
    allowedMentions: { parse: [] as never[] },
  };

  /** A gateway whose WebhookClient of `hook` is `client`. */
  function withClient(client: Record<string, unknown>) {
    const gateway = new DiscordGuildGateway({} as Guild);
    (gateway as unknown as { hooks: Map<string, unknown> }).hooks.set(hook.id, {
      token: hook.token,
      destroy: vi.fn(),
      ...client,
    });
    return gateway;
  }

  const apiError = (code: number) =>
    new DiscordAPIError(
      { code, message: 'x' },
      code,
      404,
      'POST',
      'https://discord.com/api/webhooks/wh1',
      {},
    );

  it('forgets the client of a webhook that is gone', async () => {
    const destroy = vi.fn();
    const editMessage = vi.fn().mockRejectedValueOnce(apiError(10015));
    const gateway = withClient({ editMessage, destroy });
    const hooks = (gateway as unknown as { hooks: Map<string, unknown> }).hooks;
    await expect(
      gateway.editWebhookMessage(hook, '900', { content: 'x', allowedMentions: { parse: [] as never[] } }),
    ).rejects.toBeInstanceOf(WebhookGoneError);
    expect(hooks.has(hook.id)).toBe(false);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('forgets the client of a webhook the bot deleted, also of one already gone', async () => {
    const deleteWebhook = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(apiError(10015));
    const gateway = new DiscordGuildGateway({ client: { deleteWebhook } } as unknown as Guild);
    const hooks = (gateway as unknown as { hooks: Map<string, unknown> }).hooks;
    const destroy = vi.fn();
    hooks.set('wh1', { token: 't1', destroy });
    hooks.set('wh2', { token: 't2', destroy });
    expect(await gateway.deleteWebhook('wh1')).toBe(true);
    expect(await gateway.deleteWebhook('wh2')).toBe(false);
    expect([...hooks.keys()]).toEqual([]);
    expect(destroy).toHaveBeenCalledTimes(2);
  });

  it('sends the message and gives it back as a chat message', async () => {
    const send = vi.fn(async () => ({
      id: '900',
      channel_id: '500',
      type: 0,
      webhook_id: 'wh1',
      author: { id: 'wh1', username: 'Sasha · portal', bot: true },
      content: 'hello',
      timestamp: new Date(BASE).toISOString(),
      edited_timestamp: null,
      mentions: [],
      attachments: [],
      embeds: [],
    }));
    const sent = await withClient({ send }).executeWebhook(hook, {
      ...payload,
      files: [{ name: 'a.png', data: new Uint8Array([1, 2, 3]) }],
    });
    expect(sent).toMatchObject({ id: '900', channelId: '500', webhookId: 'wh1', content: 'hello' });
    const arg = send.mock.calls[0] as unknown as [
      { content: string; username: string; files: AttachmentBuilder[] },
    ];
    expect(arg[0]).toMatchObject({ content: 'hello', username: 'Sasha · portal' });
    expect(arg[0].files[0]?.name).toBe('a.png');
  });

  it('turns an Unknown Webhook error into WebhookGoneError, without the token', async () => {
    const send = vi.fn(async () => {
      throw apiError(10015);
    });
    const err = await withClient({ send })
      .executeWebhook(hook, payload)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WebhookGoneError);
    expect(`${(err as Error).message} ${(err as Error).stack}`).not.toContain(hook.token);
  });

  it('turns a refused token (401, 50027) into WebhookGoneError too', async () => {
    const send = vi.fn(async () => {
      throw new DiscordAPIError(
        { code: 50027, message: 'Invalid Webhook Token' },
        50027,
        401,
        'POST',
        'u',
        {},
      );
    });
    await expect(withClient({ send }).executeWebhook(hook, payload)).rejects.toBeInstanceOf(WebhookGoneError);
  });

  it('keeps the token out of the message and the URL of any other error', async () => {
    const send = vi.fn(async () => {
      throw new DiscordAPIError(
        { code: 50035, message: `bad ${hook.token}` },
        50035,
        400,
        'POST',
        `https://discord.com/api/webhooks/wh1/${hook.token}?wait=true`,
        {},
      );
    });
    const err = (await withClient({ send })
      .executeWebhook(hook, payload)
      .catch((e: unknown) => e)) as DiscordAPIError;
    expect(err).toBeInstanceOf(DiscordAPIError);
    expect(`${err.message} ${err.url} ${err.stack}`).not.toContain(hook.token);
  });

  it('writes, edits and deletes in a thread with its thread_id, and sends no thread_id without one', async () => {
    const send = vi.fn(async (_body: unknown) => ({
      id: '900',
      channel_id: '777',
      type: 0,
      webhook_id: 'wh1',
      author: { id: 'wh1', username: 'Sasha · portal', bot: true },
      content: 'hello',
      timestamp: new Date(BASE).toISOString(),
      edited_timestamp: null,
      mentions: [],
      attachments: [],
      embeds: [],
    }));
    const editMessage = vi.fn(async (_id: string, _body: unknown) => ({
      id: '900',
      channel_id: '777',
      type: 0,
      webhook_id: 'wh1',
      author: { id: 'wh1', username: 'Sasha · portal', bot: true },
      content: 'x',
      timestamp: new Date(BASE).toISOString(),
      edited_timestamp: null,
      mentions: [],
      attachments: [],
      embeds: [],
    }));
    const deleteMessage = vi.fn(async () => undefined);
    const gateway = withClient({ send, editMessage, deleteMessage });
    const inThread = { ...hook, threadId: '777' };
    const edit = { content: 'x', allowedMentions: { parse: [] as never[] } };
    await gateway.executeWebhook(inThread, payload);
    await gateway.editWebhookMessage(inThread, '900', edit);
    await gateway.deleteWebhookMessage(inThread, '900');
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: '777' }));
    expect(editMessage).toHaveBeenLastCalledWith('900', { ...edit, threadId: '777' });
    expect(deleteMessage).toHaveBeenLastCalledWith('900', '777');
    await gateway.executeWebhook(hook, payload);
    await gateway.editWebhookMessage(hook, '900', edit);
    await gateway.deleteWebhookMessage(hook, '900');
    expect(send.mock.calls.at(-1)?.[0]).not.toHaveProperty('threadId');
    expect(editMessage.mock.calls.at(-1)?.[1]).not.toHaveProperty('threadId');
    expect(deleteMessage).toHaveBeenLastCalledWith('900', undefined);
  });

  it('creates a post in a forum with thread_name and applied_tags, the title without identity tokens', async () => {
    const send = vi.fn(async (_body: unknown) => ({
      id: '901',
      channel_id: '901',
      type: 0,
      webhook_id: 'wh1',
      author: { id: 'wh1', username: 'Sasha · portal', bot: true },
      content: 'hello',
      timestamp: new Date(BASE).toISOString(),
      edited_timestamp: null,
      mentions: [],
      attachments: [],
      embeds: [],
    }));
    const sent = await withClient({ send }).executeWebhook(hook, {
      ...payload,
      post: { title: `Bear Trap <portal:${testIdentity('u1')}>`, tagIds: ['31', '32'] },
    });
    expect(sent).toMatchObject({ id: '901', channelId: '901' });
    const body = send.mock.calls[0]?.[0] as { threadName: string; appliedTags: string[]; threadId?: string };
    expect(body.threadName).toBe(neutralizeIdentityTokens(`Bear Trap <portal:${testIdentity('u1')}>`));
    expect(body.threadName).not.toContain(testIdentity('u1'));
    expect(body.appliedTags).toEqual(['31', '32']);
    expect(body.threadId).toBeUndefined();
  });

  it('turns an archived (50083) and a locked (160005) thread into their errors, without the token', async () => {
    const inThread = { ...hook, threadId: '777' };
    const refuse = (code: number) => {
      const err = new DiscordAPIError(
        { code, message: `refused ${hook.token}` },
        code,
        403,
        'POST',
        `https://discord.com/api/webhooks/wh1/${hook.token}?thread_id=777`,
        {},
      );
      return vi.fn(async () => {
        throw err;
      });
    };
    for (const [code, cls] of [
      [50083, ThreadArchivedError],
      [160005, ThreadLockedError],
    ] as const) {
      const send = refuse(code);
      const err = await withClient({ send })
        .executeWebhook(inThread, payload)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(cls);
      expect((err as ThreadArchivedError).threadId).toBe('777');
      expect(`${(err as Error).message} ${(err as Error).stack}`).not.toContain(hook.token);
      const editMessage = refuse(code);
      const edited = await withClient({ editMessage })
        .editWebhookMessage(inThread, '900', { content: 'x', allowedMentions: { parse: [] as never[] } })
        .catch((e: unknown) => e);
      expect(edited).toBeInstanceOf(cls);
      expect(`${(edited as Error).message} ${(edited as Error).stack}`).not.toContain(hook.token);
    }
  });

  it('does not let a payload with an identity id reach the client', async () => {
    const send = vi.fn();
    const gateway = withClient({ send });
    await expect(
      gateway.executeWebhook(hook, { ...payload, username: `${testIdentity('u1')} · portal` }),
    ).rejects.toThrow('executeWebhook');
    expect(send).not.toHaveBeenCalled();
  });

  it('edits and deletes a message, with null and false when it no longer exists', async () => {
    const editMessage = vi.fn().mockRejectedValueOnce(apiError(10008)).mockRejectedValueOnce(apiError(10015));
    const deleteMessage = vi.fn().mockRejectedValueOnce(apiError(10008)).mockResolvedValueOnce(undefined);
    const gateway = withClient({ editMessage, deleteMessage });
    const edit = { content: 'x', allowedMentions: { parse: [] as never[] } };
    await expect(gateway.editWebhookMessage(hook, '900', edit)).resolves.toBeNull();
    await expect(gateway.editWebhookMessage(hook, '900', edit)).rejects.toBeInstanceOf(WebhookGoneError);
    // The gone webhook left the map: the same client is seated again for the calls that follow.
    const seated = withClient({ editMessage, deleteMessage });
    await expect(seated.deleteWebhookMessage(hook, '900')).resolves.toBe(false);
    await expect(seated.deleteWebhookMessage(hook, '900')).resolves.toBe(true);
    await expect(
      seated.editWebhookMessage(hook, '900', { ...edit, content: `<@${testIdentity('u1')}>` }),
    ).rejects.toThrow('editWebhookMessage');
  });
});

describe('DiscordGuildGateway chat reads and webhook creation', () => {
  const apiError = (code: number) =>
    new DiscordAPIError({ code, message: 'x' }, code, 400, 'POST', 'https://discord.com/api/x', {});

  it('reads the latest messages oldest first, capped at 100', async () => {
    const fetch = vi.fn(
      async () =>
        new Collection([chatShaped({ id: '902' }), chatShaped({ id: '901' })].map((m) => [m.id, m])),
    );
    const channel = { id: '500', isTextBased: () => true, messages: { fetch } };
    const guild = { channels: { fetch: async () => channel } } as unknown as Guild;
    const got = await new DiscordGuildGateway(guild).latestMessages('500', 500);
    expect(got.map((m) => m.id)).toEqual(['901', '902']);
    expect(fetch).toHaveBeenCalledWith({ limit: 100, cache: false });
  });

  it('reads the messages after an id backwards in pages and keeps the newest ones past the maximum', async () => {
    const all = Array.from({ length: 250 }, (_, i) => chatShaped({ id: String(1001 + i) }));
    const fetch = vi.fn(
      async (o: { limit: number; before?: string }) =>
        new Collection(
          all
            .filter((m) => o.before === undefined || BigInt(m.id) < BigInt(o.before))
            .slice(-o.limit)
            .reverse()
            .map((m) => [m.id, m]),
        ),
    );
    const channel = { id: '500', isTextBased: () => true, messages: { fetch } };
    const gateway = new DiscordGuildGateway({ channels: { fetch: async () => channel } } as unknown as Guild);
    const part = await gateway.messagesAfter('500', '1000', 150);
    expect(part.truncated).toBe(true);
    expect(part.messages.map((m) => m.id)).toEqual(all.slice(100).map((m) => m.id));
    const whole = await gateway.messagesAfter('500', '1000', 500);
    expect(whole.truncated).toBe(false);
    expect(whole.messages.map((m) => m.id)).toEqual(all.map((m) => m.id));
    // Stops at the id: what is older is not read as a message to keep.
    const some = await gateway.messagesAfter('500', '1200', 500);
    expect(some.messages.map((m) => m.id)).toEqual(all.slice(200).map((m) => m.id));
    expect(some.truncated).toBe(false);
  });

  it('reads a message again, null when the message is gone', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(chatShaped()).mockRejectedValueOnce(apiError(10008));
    const channel = { id: '500', isTextBased: () => true, messages: { fetch } };
    const gateway = new DiscordGuildGateway({ channels: { fetch: async () => channel } } as unknown as Guild);
    expect((await gateway.chatMessage('500', '900'))?.id).toBe('900');
    expect(await gateway.chatMessage('500', '900')).toBeNull();
    fetch.mockRejectedValueOnce(apiError(10003));
    expect(await gateway.chatMessage('500', '900')).toBeNull();
  });

  function guildOf(channel: unknown) {
    return { channels: { fetch: async () => channel } } as unknown as Guild;
  }

  it('creates a webhook on a text channel and gives its id and token', async () => {
    const createWebhook = vi.fn(async () => ({ id: 'wh1', token: 'tok' }));
    const gateway = new DiscordGuildGateway(
      guildOf({ type: ChannelType.GuildText, createWebhook }),
      'Frostpact',
    );
    expect(await gateway.createWebhook('500', 'Test portal', new Uint8Array([1]))).toEqual({
      id: 'wh1',
      token: 'tok',
    });
    expect(createWebhook).toHaveBeenCalledWith({
      name: 'Test portal',
      avatar: Buffer.from([1]),
      reason: 'Frostpact portal chat',
    });
  });

  it('refuses an identity id in the name of a webhook before Discord is asked', async () => {
    const createWebhook = vi.fn();
    const gateway = new DiscordGuildGateway(guildOf({ type: ChannelType.GuildText, createWebhook }));
    await expect(gateway.createWebhook('500', `${testIdentity('u1')} · portal`, null)).rejects.toThrow(
      IdentityLeakError,
    );
    expect(createWebhook).not.toHaveBeenCalled();
  });

  it('maps a missing channel, a full channel, a wrong type and a webhook without token', async () => {
    const make = (channel: unknown) => new DiscordGuildGateway(guildOf(channel));
    await expect(make(null).createWebhook('500', 'n', null)).rejects.toBeInstanceOf(ChannelGoneError);
    const full = vi.fn().mockRejectedValue(apiError(30007));
    await expect(
      make({ type: ChannelType.GuildAnnouncement, createWebhook: full }).createWebhook('500', 'n', null),
    ).rejects.toBeInstanceOf(TooManyWebhooksError);
    await expect(make({ type: ChannelType.GuildVoice }).createWebhook('500', 'n', null)).rejects.toThrow();
    const unknown = vi.fn().mockRejectedValue(apiError(10003));
    await expect(
      make({ type: ChannelType.GuildText, createWebhook: unknown }).createWebhook('500', 'n', null),
    ).rejects.toBeInstanceOf(ChannelGoneError);
    const noToken = vi.fn(async () => ({ id: 'wh1', token: null }));
    await expect(
      make({ type: ChannelType.GuildText, createWebhook: noToken }).createWebhook('500', 'n', null),
    ).rejects.toThrow('token');
  });

  it('creates a webhook on a forum and maps 30058 to TooManyWebhooksError', async () => {
    const createWebhook = vi.fn(async () => ({ id: 'wh2', token: 'tok2' }));
    const forum = new DiscordGuildGateway(guildOf({ type: ChannelType.GuildForum, createWebhook }));
    expect(await forum.createWebhook('600', 'Test portal', null)).toEqual({ id: 'wh2', token: 'tok2' });
    const full = vi.fn().mockRejectedValue(apiError(30058));
    await expect(
      new DiscordGuildGateway(guildOf({ type: ChannelType.GuildForum, createWebhook: full })).createWebhook(
        '600',
        'n',
        null,
      ),
    ).rejects.toBeInstanceOf(TooManyWebhooksError);
  });

  it('deletes a webhook with the authorization of the bot, false when it is gone', async () => {
    const deleteWebhook = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(apiError(10015));
    const gateway = new DiscordGuildGateway({ client: { deleteWebhook } } as unknown as Guild, 'Frostpact');
    expect(await gateway.deleteWebhook('wh1')).toBe(true);
    expect(await gateway.deleteWebhook('wh1')).toBe(false);
    expect(deleteWebhook).toHaveBeenCalledWith('wh1', { reason: 'Frostpact portal chat' });
  });

  it('gives the webhooks the reason with the name of the installation, Frostpact by default', async () => {
    const createWebhook = vi.fn(async () => ({ id: 'wh1', token: 'tok' }));
    await new DiscordGuildGateway(guildOf({ type: ChannelType.GuildText, createWebhook })).createWebhook(
      '500',
      'n',
      null,
    );
    expect(createWebhook).toHaveBeenCalledWith({ name: 'n', avatar: null, reason: 'Frostpact portal chat' });
    const deleteWebhook = vi.fn(async () => undefined);
    await new DiscordGuildGateway({ client: { deleteWebhook } } as unknown as Guild, 'Icefall').deleteWebhook(
      'wh1',
    );
    expect(deleteWebhook).toHaveBeenCalledWith('wh1', { reason: 'Icefall portal chat' });
  });

  it('gives the permission view from the cache, with announcement channels and the bot', async () => {
    const role = (name: string, bits: bigint) => ({ name, permissions: { bitfield: bits } });
    const guild = {
      roles: {
        everyone: { id: 'g1' },
        cache: new Collection([
          ['g1', role('@everyone', 1n)],
          ['r2', role('Mod', 4n)],
        ]),
      },
      channels: {
        cache: new Collection<string, unknown>([
          [
            'c1',
            {
              id: 'c1',
              name: 'news',
              type: ChannelType.GuildAnnouncement,
              parentId: 'cat',
              position: 2,
              isThread: () => false,
              permissionOverwrites: {
                cache: new Collection([
                  [
                    'r2',
                    { id: 'r2', type: OverwriteType.Role, allow: { bitfield: 8n }, deny: { bitfield: 16n } },
                  ],
                ]),
              },
            },
          ],
          ['t1', { id: 't1', isThread: () => true }],
        ]),
      },
      members: {
        me: {
          id: 'bot',
          roles: {
            cache: new Collection([
              ['g1', {}],
              ['r2', {}],
            ]),
          },
          permissions: { has: () => true },
        },
      },
    } as unknown as Guild;
    const view = await new DiscordGuildGateway(guild).permissionView();
    expect(view.everyoneRoleId).toBe('g1');
    expect(view.roles.get('r2')).toEqual({ name: 'Mod', permissions: 4n });
    expect([...view.channels.keys()]).toEqual(['c1']);
    expect(view.channels.get('c1')).toEqual({
      id: 'c1',
      name: 'news',
      type: 'announcement',
      parentId: 'cat',
      position: 2,
      overwrites: [{ id: 'r2', type: 'role', allow: 8n, deny: 16n }],
    });
    expect(view.bot).toEqual({ id: 'bot', roleIds: ['r2'], administrator: true });
  });

  it('says that a channel it can no longer read is a missing permission', async () => {
    for (const code of [50001, 50013]) {
      const fetch = vi.fn().mockRejectedValue(apiError(code));
      const channel = { id: '500', isTextBased: () => true, messages: { fetch } };
      const gateway = new DiscordGuildGateway({
        channels: { fetch: async () => channel },
      } as unknown as Guild);
      await expect(gateway.messagesAfter('500', '1', 500)).rejects.toBeInstanceOf(MissingPermissionsError);
    }
  });
});

describe('DiscordGuildGateway guards what reaches Discord', () => {
  const id = testIdentity('u1');
  function guarded() {
    const send = vi.fn(async () => ({ id: 'm1' }));
    const edit = vi.fn(async () => undefined);
    const channel = { id: 'ch', isTextBased: () => true, isThread: () => false, send, messages: { edit } };
    const create = vi.fn(async () => ({ id: 'post-1' }));
    const forum = { id: 'forum', type: ChannelType.GuildForum, isThread: () => false, threads: { create } };
    const dm = vi.fn(async () => undefined);
    const guild = {
      channels: { fetch: async (cid: string) => (cid === 'ch' ? channel : cid === 'forum' ? forum : null) },
      client: { users: { send: dm } },
    };
    return { gateway: new DiscordGuildGateway(guild as unknown as Guild), send, edit, create, dm };
  }

  it('masks a portal token in a message, a DM and a forum post', async () => {
    const { gateway, send, create, dm } = guarded();
    const payload = { content: `by <portal:${id}>`, allowedMentions: { parse: [] as [] } };
    await gateway.sendMessage('ch', payload);
    await gateway.sendDm('100000000000000001', payload);
    await gateway.createPost('forum', { name: `Idea of <portal:${id}>`, message: payload, tagIds: [] });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: 'by <portal:…>' }));
    expect(dm).toHaveBeenCalledWith(
      '100000000000000001',
      expect.objectContaining({ content: 'by <portal:…>' }),
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Idea of <portal:…>',
        message: expect.objectContaining({ content: 'by <portal:…>' }),
      }),
    );
  });

  it('neutralizes a mention of an identity in an embed of a reply and an edit', async () => {
    const { gateway, send, edit } = guarded();
    const payload = {
      embeds: [new EmbedBuilder().setDescription(`see <@${id}> please`)],
      allowedMentions: { parse: [] as [] },
    };
    await gateway.replyTo('ch', '900', payload);
    expect(await gateway.editMessage('ch', '900', payload)).toBe(true);
    const description = (call: unknown[] | undefined) =>
      (call?.at(-1) as { embeds?: EmbedBuilder[] } | undefined)?.embeds?.[0]?.toJSON().description;
    expect(description(send.mock.calls[0])).toBe('see <@…> please');
    expect(description(edit.mock.calls[0])).toBe('see <@…> please');
  });

  it('sends a DM with a typed <@uuid> neutralized, and stops a uuid to ping before the client', async () => {
    const { gateway, dm } = guarded();
    await gateway.sendDm('100000000000000001', {
      content: `see <@${id}> please`,
      allowedMentions: { parse: [] as [] },
    });
    expect(dm).toHaveBeenCalledWith(
      '100000000000000001',
      expect.objectContaining({ content: 'see <@…> please' }),
    );
    dm.mockClear();
    await expect(
      gateway.sendDm('100000000000000001', { content: 'hi', allowedMentions: { parse: [], users: [id] } }),
    ).rejects.toThrow('sendDm');
    expect(dm).not.toHaveBeenCalled();
  });

  it('neutralizes a typed <@uuid> and <@&uuid> in the name and the text of a forum post', async () => {
    const { gateway, create } = guarded();
    await gateway.createPost('forum', {
      name: `Idea <@${id}> <@&${id}>`,
      message: { content: `see <@${id}> please`, allowedMentions: { parse: [] as [] } },
      tagIds: [],
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Idea <@…> <@&…>',
        message: expect.objectContaining({ content: 'see <@…> please' }),
      }),
    );
  });
});

describe('DiscordGuildGateway forums', () => {
  const POST = '1300000000000000001';
  const FORUM = '1200000000000000001';
  /** A thread of discord.js with only what the gateway reads. */
  const thread = (over: Record<string, unknown> = {}) => ({
    id: POST,
    parentId: FORUM,
    name: 'Bear Trap',
    ownerId: '200000000000000002',
    createdTimestamp: BASE,
    flags: new ChannelFlagsBitField(),
    archived: false,
    locked: false,
    appliedTags: ['t1'],
    archiveTimestamp: BASE + 1000,
    isThread: () => true,
    ...over,
  });

  it('reads a post from a thread, the archive date only for an archived one', () => {
    expect(toPostInfo(thread() as never)).toEqual({
      id: POST,
      forumId: FORUM,
      title: 'Bear Trap',
      ownerId: '200000000000000002',
      createdAt: new Date(BASE),
      tagIds: ['t1'],
      locked: false,
      archived: false,
      pinned: false,
      archivedAt: null,
    });
    const old = thread({
      archived: true,
      flags: new ChannelFlagsBitField(ChannelFlags.Pinned),
      createdTimestamp: null,
    });
    expect(toPostInfo(old as never)).toMatchObject({
      archived: true,
      archivedAt: new Date(BASE + 1000),
      pinned: true,
      createdAt: new Date(SnowflakeUtil.timestampFrom(POST)),
    });
  });

  it('lists the active threads of the server in one request', async () => {
    const fetchActiveThreads = vi.fn(async () => ({ threads: new Collection([[POST, thread()]]) }));
    const gateway = new DiscordGuildGateway({ channels: { fetchActiveThreads } } as unknown as Guild);
    expect((await gateway.listActiveThreads()).map((p) => p.title)).toEqual(['Bear Trap']);
    expect(fetchActiveThreads).toHaveBeenCalledOnce();
  });

  it('reads a post from the cache, or from Discord when a fresh read is asked for', async () => {
    const fetch = vi.fn(async () => thread());
    const gateway = new DiscordGuildGateway({ channels: { fetch } } as unknown as Guild);
    await gateway.getPost(POST, { fresh: true });
    expect(fetch).toHaveBeenLastCalledWith(POST, { force: true });
    await gateway.getPost(POST);
    expect(fetch).toHaveBeenLastCalledWith(POST, { force: false });
  });

  it('says for each active thread whether the bot has joined it', async () => {
    const other = '1300000000000000002';
    const fetchActiveThreads = vi.fn(async () => ({
      threads: new Collection([
        [POST, thread({ joined: false })],
        [other, thread({ id: other, joined: true })],
      ]),
    }));
    const gateway = new DiscordGuildGateway({ channels: { fetchActiveThreads } } as unknown as Guild);
    expect((await gateway.listActiveThreads()).map((p) => [p.id, p.joined])).toEqual([
      [POST, false],
      [other, true],
    ]);
  });

  it('lists the public archived posts of a forum by page, before a date, without caching them', async () => {
    const fetchArchived = vi.fn(async () => ({
      threads: new Collection([[POST, thread({ archived: true })]]),
      hasMore: true,
    }));
    const forum = { type: ChannelType.GuildForum, threads: { fetchArchived } };
    const gateway = new DiscordGuildGateway({ channels: { fetch: async () => forum } } as unknown as Guild);
    const before = new Date(BASE);
    expect(await gateway.listArchivedPosts(FORUM, { before, limit: 100 })).toMatchObject({
      hasMore: true,
      posts: [{ id: POST, archived: true }],
    });
    expect(fetchArchived).toHaveBeenCalledWith(
      { type: 'public', fetchAll: false, limit: 100, before },
      false,
    );
    await gateway.listArchivedPosts(FORUM, { limit: 250 });
    expect(fetchArchived).toHaveBeenLastCalledWith({ type: 'public', fetchAll: false, limit: 100 }, false);
  });

  it('says that a channel that is not a forum or a media channel is gone', async () => {
    const text = { type: ChannelType.GuildText };
    const gateway = new DiscordGuildGateway({ channels: { fetch: async () => text } } as unknown as Guild);
    await expect(gateway.listArchivedPosts(FORUM, { limit: 100 })).rejects.toBeInstanceOf(ChannelGoneError);
  });

  it('joins a thread, and says that a missing one is gone', async () => {
    const join = vi.fn(async () => undefined);
    const fetch = async (id: string) => (id === POST ? thread({ join }) : null);
    const gateway = new DiscordGuildGateway({ channels: { fetch } } as unknown as Guild);
    await gateway.joinThread(POST);
    expect(join).toHaveBeenCalledOnce();
    await expect(gateway.joinThread('1300000000000000009')).rejects.toBeInstanceOf(ChannelGoneError);
  });

  it('maps the errors of joining a thread like the other post calls', async () => {
    const refuse = (code: number) => {
      const err = new DiscordAPIError(
        { code, message: 'no' },
        code,
        400,
        'PUT',
        'https://discord.com/api/x',
        {},
      );
      const join = vi.fn(async () => {
        throw err;
      });
      return { join, err };
    };
    const gatewayOf = (post: unknown) =>
      new DiscordGuildGateway({ channels: { fetch: async () => post } } as unknown as Guild);
    const gone = refuse(10003);
    await expect(gatewayOf(thread({ join: gone.join })).joinThread(POST)).rejects.toBeInstanceOf(
      ChannelGoneError,
    );
    const archived = refuse(50083);
    const err = await gatewayOf(thread({ join: archived.join }))
      .joinThread(POST)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ThreadArchivedError);
    expect((err as ThreadArchivedError).threadId).toBe(POST);
    const other = refuse(50013);
    await expect(gatewayOf(thread({ join: other.join })).joinThread(POST)).rejects.toBe(other.err);
  });

  it('opens a post unless told to close it, and renames it without an identity token', async () => {
    const edit = vi.fn(async () => undefined);
    const post = thread({ edit });
    const gateway = new DiscordGuildGateway({ channels: { fetch: async () => post } } as unknown as Guild);
    expect(await gateway.updatePost(POST, {})).toBe(true);
    expect(edit).toHaveBeenLastCalledWith({ archived: false });
    await gateway.updatePost(POST, { archived: true, name: `Idea of <portal:${testIdentity('ana')}>` });
    expect(edit).toHaveBeenLastCalledWith({ archived: true, name: 'Idea of <portal:…>' });
  });

  it('reads the settings of a forum and of a media channel from the cache, without a request', () => {
    const forum = {
      type: ChannelType.GuildForum,
      topic: 'Read the **rules**',
      availableTags: [
        { id: 't1', name: 'Events', moderated: false, emoji: { id: null, name: '🐻' } },
        { id: 't2', name: 'Staff', moderated: true, emoji: { id: '99', name: 'custom' } },
        { id: 't3', name: 'Heroes', moderated: false, emoji: null },
      ],
      flags: new ChannelFlagsBitField(ChannelFlags.RequireTag),
      rateLimitPerUser: 600,
      defaultThreadRateLimitPerUser: 30,
      defaultSortOrder: SortOrderType.CreationDate,
      defaultForumLayout: ForumLayoutType.GalleryView,
    };
    const media = {
      type: ChannelType.GuildMedia,
      topic: '',
      availableTags: [],
      flags: new ChannelFlagsBitField(),
      rateLimitPerUser: null,
      defaultThreadRateLimitPerUser: null,
      defaultSortOrder: null,
    };
    const cache = new Collection<string, unknown>([
      ['f1', forum],
      ['m1', media],
      ['c1', { type: ChannelType.GuildText }],
    ]);
    const fetch = vi.fn();
    const gateway = new DiscordGuildGateway({ channels: { cache, fetch } } as unknown as Guild);
    expect(gateway.forumInfo('f1')).toEqual({
      type: 'forum',
      guidelines: 'Read the **rules**',
      tags: [
        { id: 't1', name: 'Events', moderated: false, emoji: '🐻' },
        { id: 't2', name: 'Staff', moderated: true, emoji: null },
        { id: 't3', name: 'Heroes', moderated: false, emoji: null },
      ],
      requireTag: true,
      postSlowmode: 600,
      replySlowmode: 30,
      sortOrder: 'created',
      layout: 'gallery',
    });
    expect(gateway.forumInfo('m1')).toEqual({
      type: 'media',
      guidelines: null,
      tags: [],
      requireTag: false,
      postSlowmode: 0,
      replySlowmode: 0,
      sortOrder: null,
      layout: null,
    });
    expect(gateway.forumInfo('c1')).toBeNull();
    expect(gateway.forumInfo('nope')).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows a media channel as media in the view of the permissions, and makes a webhook there', async () => {
    const media = {
      id: 'm1',
      name: 'screenshots',
      type: ChannelType.GuildMedia,
      parentId: null,
      position: 0,
      isThread: () => false,
      permissionOverwrites: { cache: new Collection() },
    };
    const me = { id: 'bot', roles: { cache: new Collection() }, permissions: { has: () => false } };
    const guild = {
      roles: { everyone: { id: 'e' }, cache: new Collection() },
      channels: { cache: new Collection([['m1', media]]) },
      members: { me },
    };
    const view = await new DiscordGuildGateway(guild as unknown as Guild).permissionView();
    expect(view.channels.get('m1')?.type).toBe('media');
    const createWebhook = vi.fn(async () => ({ id: 'wh1', token: 'tok' }));
    const channel = { type: ChannelType.GuildMedia, createWebhook };
    const gateway = new DiscordGuildGateway({ channels: { fetch: async () => channel } } as unknown as Guild);
    expect(await gateway.createWebhook('m1', 'Test portal', null)).toEqual({ id: 'wh1', token: 'tok' });
  });
});
