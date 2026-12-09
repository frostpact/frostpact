import { Options, type ClientOptions } from 'discord.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discordCacheOptions,
  isSweepableUser,
  MESSAGE_CACHE_SIZE,
  USER_SWEEP_INTERVAL_S,
} from '../../../src/core/discordCache.ts';
import { clientOptions } from '../../../src/core/intents.ts';
import {
  messagesKept,
  offlineDiscord,
  rawMessage,
  rawUser,
  snowflake,
  type OfflineDiscord,
} from '../../helpers/offlineDiscord.ts';

let open: OfflineDiscord[] = [];
const start = (options: ClientOptions): OfflineDiscord => {
  const d = offlineDiscord(options);
  open.push(d);
  return d;
};
afterEach(async () => {
  await Promise.all(open.map((d) => d.close()));
  open = [];
});

describe('discordCacheOptions', () => {
  it('keeps no message, where discord.js keeps them by default', () => {
    const plain = start({ intents: [] });
    const limited = start({ intents: [], ...discordCacheOptions() });
    for (const d of [plain, limited]) d.packet('MESSAGE_CREATE', rawMessage(d, d.channelId));
    expect(messagesKept(plain, plain.channelId)).toBe(1);
    expect(messagesKept(limited, limited.channelId)).toBe(MESSAGE_CACHE_SIZE);
  });

  it('keeps every member of the server', () => {
    const d = start({ intents: [], ...discordCacheOptions() });
    for (let i = 0; i < 50; i++) d.addMember(rawUser(snowflake(), `Player ${i}`));
    expect(d.guild.members.cache.size).toBe(51);
  });

  it('drops the users who are not members, never a member or the bot', () => {
    const d = start({ intents: [], ...discordCacheOptions() });
    const stranger = rawUser(snowflake(), 'Stranger');
    d.addUser(stranger);
    const user = (id: unknown) => d.client.users.cache.get(String(id))!;
    expect(isSweepableUser(user(stranger.id))).toBe(true);
    expect(isSweepableUser(user(d.member.id))).toBe(false);
    expect(isSweepableUser(user(d.client.user!.id))).toBe(false);

    expect(d.client.sweepers.sweepUsers(isSweepableUser)).toBe(1);
    expect([...d.client.users.cache.keys()].sort()).toEqual([d.client.user!.id, d.member.id].sort());
  });

  it('sweeps the users every hour and the closed threads as discord.js does', () => {
    const { sweepers } = discordCacheOptions();
    expect(sweepers?.users?.interval).toBe(USER_SWEEP_INTERVAL_S);
    expect(sweepers?.threads).toEqual(Options.DefaultSweeperSettings.threads);
  });
});

describe('clientOptions', () => {
  it('gives the client the limited caches', () => {
    const d = start(clientOptions([]));
    d.packet('MESSAGE_CREATE', rawMessage(d, d.channelId));
    expect(messagesKept(d, d.channelId)).toBe(0);
  });
});
