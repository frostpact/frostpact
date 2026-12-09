import { ChannelType } from 'discord.js';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clientOptions } from '../../../src/core/intents.ts';
import { listenForChat } from '../../../src/modules/bridge/discordEvents.ts';
import { createBridgeModule } from '../../../src/modules/bridge/index.ts';
import type { LinkedPlace } from '../../../src/modules/bridge/linked.ts';
import {
  messagesKept,
  offlineDiscord,
  rawMessage,
  snowflake,
  type OfflineDiscord,
} from '../../helpers/offlineDiscord.ts';

/**
 * The chat and the forums of the portal on the real client of discord.js, with the caches of the bot: no message is
 * kept, so every edit, deletion and reaction concerns a message discord.js does not have.
 */
let d: OfflineDiscord | null = null;
afterEach(async () => {
  await d?.close();
  d = null;
});

function setup() {
  d = offlineDiscord(clientOptions([createBridgeModule()]));
  const places = new Map<string, LinkedPlace>([
    [d.channelId, { kind: 'linked', parentId: null }],
    [d.forumId, { kind: 'forum', parentId: null }],
  ]);
  const inbox = {
    created: vi.fn().mockResolvedValue('saved'),
    updated: vi.fn().mockResolvedValue(undefined),
    deleted: vi.fn().mockResolvedValue(undefined),
    reacted: vi.fn().mockResolvedValue(undefined),
  };
  const forums = {
    created: vi.fn().mockResolvedValue(undefined),
    updated: vi.fn().mockResolvedValue(undefined),
    settingsChanged: vi.fn(),
  };
  listenForChat(d.client, {
    guildId: d.guild.id,
    linked: { has: (id) => places.has(id), place: (id) => places.get(id) ?? null },
    inbox,
    links: { dropDeleted: vi.fn().mockResolvedValue(undefined) },
    forums,
    logger: pino({ level: 'silent' }),
  });
  return { d, inbox, forums };
}

describe('the chat of the portal with no message kept', () => {
  it('gets a new message, its edit, its reactions and its deletion', async () => {
    const { d, inbox } = setup();
    const message = rawMessage(d, d.channelId);
    const reaction = {
      user_id: d.member.id,
      channel_id: d.channelId,
      message_id: message.id,
      guild_id: d.guild.id,
      emoji: { id: null, name: '👍' },
    };
    d.packet('MESSAGE_CREATE', message);
    d.packet('MESSAGE_UPDATE', {
      ...message,
      content: 'hello again',
      edited_timestamp: new Date().toISOString(),
    });
    d.packet('MESSAGE_REACTION_ADD', {
      ...reaction,
      member: { user: d.member, roles: [], joined_at: new Date().toISOString(), deaf: false, mute: false },
    });
    d.packet('MESSAGE_REACTION_REMOVE', reaction);
    d.packet('MESSAGE_DELETE', { id: message.id, channel_id: d.channelId, guild_id: d.guild.id });

    await vi.waitFor(() => expect(inbox.deleted).toHaveBeenCalled());
    expect(messagesKept(d, d.channelId)).toBe(0);
    expect(inbox.created).toHaveBeenCalledWith(expect.objectContaining({ id: message.id, content: 'hello' }));
    expect(inbox.updated).toHaveBeenCalledWith(
      expect.objectContaining({ id: message.id, content: 'hello again' }),
    );
    expect(inbox.reacted.mock.calls.map(([r]) => [r.kind, r.discordMessageId, r.count])).toEqual([
      ['add', message.id, null],
      ['remove', message.id, null],
    ]);
    expect(inbox.deleted).toHaveBeenCalledWith(d.channelId, [message.id]);
  });

  it('gets a new post of a linked forum', async () => {
    const { d, forums } = setup();
    const now = new Date().toISOString();
    const postId = snowflake();
    d.packet('THREAD_CREATE', {
      id: postId,
      type: ChannelType.PublicThread,
      guild_id: d.guild.id,
      parent_id: d.forumId,
      name: 'A post',
      owner_id: d.member.id,
      newly_created: true,
      message_count: 0,
      member_count: 1,
      applied_tags: [],
      flags: 0,
      last_message_id: null,
      rate_limit_per_user: 0,
      thread_metadata: {
        archived: false,
        auto_archive_duration: 10080,
        archive_timestamp: now,
        locked: false,
        create_timestamp: now,
      },
    });
    await vi.waitFor(() => expect(forums.created).toHaveBeenCalled());
    expect(forums.created).toHaveBeenCalledWith(
      expect.objectContaining({ id: postId, forumId: d.forumId, title: 'A post' }),
    );
  });
});
