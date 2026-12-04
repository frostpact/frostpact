import { EventEmitter } from 'node:events';
import type { Client } from 'discord.js';
import { Events } from 'discord.js';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { LinkedPlace } from '../../../src/modules/bridge/linked.ts';
import { catchUpInBackground } from '../../../src/modules/bridge/inbox.ts';
import { listenForChat } from '../../../src/modules/bridge/discordEvents.ts';

const GUILD = 'guild-1';
const LINKED = 'chan-linked';
/** A thread of #suggestions in the portal. */
const THREAD = 'thread-linked';

/** A forum an Admin linked, and one of its posts in the portal. */
const FORUM = 'forum-linked';
const POST = 'post-linked';
const PLACES = new Map<string, LinkedPlace>([
  [LINKED, { kind: 'linked', parentId: null }],
  [THREAD, { kind: 'suggestion', parentId: 'suggestions' }],
  [FORUM, { kind: 'forum', parentId: null }],
  [POST, { kind: 'forum', parentId: FORUM }],
]);

/** Just enough of a discord.js Message for toChatMessage. */
const message = (over: Record<string, unknown> = {}) => ({
  id: '100',
  guildId: GUILD,
  channelId: LINKED,
  partial: false,
  type: 0,
  author: { id: 'u1', bot: false, displayName: 'Vik' },
  member: null,
  webhookId: null,
  content: 'hello',
  createdAt: new Date('2026-11-27T10:00:00Z'),
  editedAt: null,
  reference: null,
  mentions: { users: new Map() },
  attachments: new Map(),
  embeds: [],
  reactions: { cache: new Map() },
  ...over,
});

function setup(logger = pino({ level: 'silent' })) {
  const client = new EventEmitter();
  const inbox = {
    created: vi.fn().mockResolvedValue('saved'),
    updated: vi.fn().mockResolvedValue(undefined),
    deleted: vi.fn().mockResolvedValue(undefined),
    reacted: vi.fn().mockResolvedValue(undefined),
  };
  const links = { dropDeleted: vi.fn().mockResolvedValue(undefined) };
  const forums = {
    created: vi.fn().mockResolvedValue(undefined),
    updated: vi.fn().mockResolvedValue(undefined),
    settingsChanged: vi.fn(),
  };
  listenForChat(client as unknown as Client, {
    guildId: GUILD,
    linked: { has: (id) => PLACES.has(id), place: (id) => PLACES.get(id) ?? null },
    inbox,
    links,
    forums,
    logger,
  });
  return { client, inbox, links, forums };
}

const settle = () => new Promise((r) => setImmediate(r));

describe('listenForChat', () => {
  it('drops the messages of another server and of channels that are not linked', async () => {
    const { client, inbox } = setup();
    client.emit(Events.MessageCreate, message({ guildId: 'other-guild' }));
    client.emit(Events.MessageCreate, message({ channelId: 'chan-other' }));
    client.emit(Events.MessageCreate, message({ guildId: null }));
    await settle();
    expect(inbox.created).not.toHaveBeenCalled();
  });

  it('gives a message of a linked channel to the inbox, as toChatMessage reads it', async () => {
    const { client, inbox } = setup();
    client.emit(Events.MessageCreate, message());
    await settle();
    expect(inbox.created).toHaveBeenCalledWith(
      expect.objectContaining({
        id: '100',
        channelId: LINKED,
        content: 'hello',
        authorId: 'u1',
        kind: 'message',
      }),
    );
  });

  it('drops a linked channel that was deleted on Discord, and ignores the others', async () => {
    const { client, links } = setup();
    client.emit(Events.ChannelDelete, { id: LINKED, guildId: GUILD });
    client.emit(Events.ChannelDelete, { id: 'chan-other', guildId: GUILD });
    client.emit(Events.ChannelDelete, { id: LINKED, guildId: 'other-guild' });
    await settle();
    expect(links.dropDeleted).toHaveBeenCalledTimes(1);
    expect(links.dropDeleted).toHaveBeenCalledWith(LINKED);
  });

  it('drops a linked thread that was deleted on Discord, and ignores the others', async () => {
    const { client, links } = setup();
    client.emit(Events.ThreadDelete, { id: THREAD, guildId: GUILD });
    client.emit(Events.ThreadDelete, { id: 'thread-other', guildId: GUILD });
    client.emit(Events.ThreadDelete, { id: THREAD, guildId: 'other-guild' });
    await settle();
    expect(links.dropDeleted).toHaveBeenCalledTimes(1);
    expect(links.dropDeleted).toHaveBeenCalledWith(THREAD);
  });

  it('fetches a partial message before an update', async () => {
    const { client, inbox } = setup();
    const fetch = vi.fn().mockResolvedValue(message({ content: 'full' }));
    client.emit(Events.MessageUpdate, null, message({ partial: true, fetch }));
    await settle();
    expect(fetch).toHaveBeenCalledOnce();
    expect(inbox.updated).toHaveBeenCalledWith(expect.objectContaining({ content: 'full' }));
    client.emit(Events.MessageUpdate, null, message({ content: 'whole' }));
    await settle();
    expect(inbox.updated).toHaveBeenLastCalledWith(expect.objectContaining({ content: 'whole' }));
  });

  it('forwards deletes, bulk deletes and the clearing of reactions of linked channels only', async () => {
    const { client, inbox } = setup();
    client.emit(Events.MessageDelete, message({ id: '7' }));
    client.emit(Events.MessageDelete, message({ id: '8', channelId: 'chan-other' }));
    client.emit(
      Events.MessageBulkDelete,
      new Map([
        ['1', {}],
        ['2', {}],
        ['3', {}],
      ]),
      { id: LINKED, guildId: GUILD },
    );
    client.emit(Events.MessageReactionRemoveAll, message({ id: '9' }));
    client.emit(Events.MessageReactionRemoveEmoji, {
      message: message({ id: '10' }),
      emoji: { id: null, name: '👍', animated: false },
    });
    await settle();
    expect(inbox.deleted).toHaveBeenCalledTimes(2);
    expect(inbox.deleted).toHaveBeenCalledWith(LINKED, ['7']);
    expect(inbox.deleted).toHaveBeenCalledWith(LINKED, ['1', '2', '3']);
    expect(inbox.reacted).toHaveBeenCalledWith({ kind: 'clear', discordMessageId: '9' }, LINKED);
    expect(inbox.reacted).toHaveBeenCalledWith(
      { kind: 'clearEmoji', discordMessageId: '10', emoji: { id: null, name: '👍', animated: false } },
      LINKED,
    );
  });

  it('sends the count of a reaction, and null for a partial one', async () => {
    const { client, inbox } = setup();
    const emoji = { id: null, name: '👍', animated: false };
    client.emit(Events.MessageReactionAdd, {
      message: message({ id: '5' }),
      emoji,
      partial: false,
      count: 3,
    });
    client.emit(Events.MessageReactionRemove, {
      message: message({ id: '5' }),
      emoji,
      partial: true,
      count: null,
    });
    client.emit(Events.MessageReactionAdd, {
      message: message({ id: '6', channelId: 'chan-other' }),
      emoji,
      partial: false,
      count: 1,
    });
    await settle();
    expect(inbox.reacted).toHaveBeenCalledTimes(2);
    expect(inbox.reacted).toHaveBeenNthCalledWith(
      1,
      { kind: 'add', discordMessageId: '5', emoji, count: 3 },
      LINKED,
    );
    expect(inbox.reacted).toHaveBeenNthCalledWith(
      2,
      {
        kind: 'remove',
        discordMessageId: '5',
        emoji,
        count: null,
      },
      LINKED,
    );
  });

  it('logs the failure of the inbox and does not throw out of the handler', async () => {
    const warn = vi.fn();
    const { client, inbox } = setup({ warn } as never);
    inbox.created.mockRejectedValue(new Error('boom'));
    expect(() => client.emit(Events.MessageCreate, message())).not.toThrow();
    await settle();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ what: 'create' }), expect.any(String));
  });

  it('logs an error thrown at once while the message is read, without throwing out of the handler', async () => {
    const warn = vi.fn();
    const { client, inbox } = setup({ warn } as never);
    // No author: toChatMessage throws before the inbox is called.
    expect(() => client.emit(Events.MessageCreate, message({ author: undefined }))).not.toThrow();
    await settle();
    expect(inbox.created).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ what: 'create' }), expect.any(String));
  });

  it('gives the channel of a reaction to the inbox, to keep the order of its events', async () => {
    const { client, inbox } = setup();
    const emoji = { id: null, name: '👍', animated: false };
    client.emit(Events.MessageReactionAdd, {
      message: message({ id: '5' }),
      emoji,
      partial: false,
      count: 1,
    });
    await settle();
    expect(inbox.reacted).toHaveBeenCalledWith(expect.anything(), LINKED);
  });
});

describe('catchUpInBackground', () => {
  it('logs the failure of the catch-up and does not throw', async () => {
    const warn = vi.fn();
    const catchUp = vi.fn().mockRejectedValue(new Error('db down'));
    expect(() => catchUpInBackground({ catchUp }, { warn } as never)).not.toThrow();
    await settle();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      expect.any(String),
    );
  });
});

/** Just enough of a thread of discord.js for toPostInfo. */
const thread = (over: Record<string, unknown> = {}) => ({
  id: 'post-new',
  guildId: GUILD,
  parentId: FORUM,
  name: 'Bear Trap',
  ownerId: 'u1',
  createdTimestamp: Date.parse('2026-12-01T10:00:00Z'),
  flags: { has: () => false },
  archived: false,
  locked: false,
  appliedTags: [],
  archiveTimestamp: null,
  ...over,
});

describe('listenForChat: the posts of the linked forums', () => {
  it('links a post made in a linked forum, not a thread the bot was only added to', async () => {
    const { client, forums } = setup();
    client.emit(Events.ThreadCreate, thread(), true);
    client.emit(Events.ThreadCreate, thread({ id: 'post-joined' }), false);
    client.emit(Events.ThreadCreate, thread({ id: 'post-other', parentId: 'chan-other' }), true);
    client.emit(Events.ThreadCreate, thread({ id: 'post-suggestion', parentId: 'suggestions' }), true);
    client.emit(Events.ThreadCreate, thread({ guildId: 'other-guild' }), true);
    await settle();
    expect(forums.created).toHaveBeenCalledOnce();
    expect(forums.created).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'post-new', forumId: FORUM, title: 'Bear Trap', ownerId: 'u1' }),
    );
  });

  it('passes on the changes of a linked post, and of a post of a linked forum not in the portal yet', async () => {
    const { client, forums } = setup();
    const closedAt = Date.parse('2026-12-02T10:00:00Z');
    client.emit(Events.ThreadUpdate, {}, thread({ id: POST, archived: true, archiveTimestamp: closedAt }));
    client.emit(Events.ThreadUpdate, {}, thread({ id: 'post-missing' }));
    client.emit(Events.ThreadUpdate, {}, thread({ id: THREAD, parentId: 'suggestions' }));
    client.emit(Events.ThreadUpdate, {}, thread({ id: 'elsewhere', parentId: 'chan-other' }));
    await settle();
    expect(forums.updated.mock.calls.map(([p]) => [p.id, p.archived, p.archivedAt])).toEqual([
      [POST, true, new Date(closedAt)],
      ['post-missing', false, null],
    ]);
  });

  it('tells the page of a linked forum that its settings changed', () => {
    const { client, forums } = setup();
    client.emit(Events.ChannelUpdate, {}, { id: FORUM, guildId: GUILD });
    client.emit(Events.ChannelUpdate, {}, { id: LINKED, guildId: GUILD });
    client.emit(Events.ChannelUpdate, {}, { id: FORUM, guildId: 'other-guild' });
    expect(forums.settingsChanged.mock.calls).toEqual([[FORUM]]);
  });
});
