import { Gauge, type Registry } from '@prometheus-io/client';
import { Options, type Client, type ClientOptions, type User } from 'discord.js';

/**
 * The messages discord.js keeps for each channel and thread: none. Its default keeps the last 200, about 2 KB each, so
 * a busy server made the bot grow with its channels. The handlers read a message from its event or fetch it from
 * Discord; a module that listens to message or reaction events declares Partials.Message and Partials.Reaction, so
 * the events of the messages that are not kept still reach it.
 */
export const MESSAGE_CACHE_SIZE = 0;

/** How often the users who are not members of the server leave the cache, in seconds. */
export const USER_SWEEP_INTERVAL_S = 3600;

/**
 * A user the sweep drops: neither the bot nor a member of a server of the client. The members must stay in
 * client.users: a reaction removal carries no member, and discord.js looks for its user only in that cache (without
 * Partials.User it drops the event). So the removal of a reaction by someone who left the server more than an hour
 * ago does not reach the bot.
 */
export function isSweepableUser(user: User): boolean {
  return (
    user.id !== user.client.user?.id &&
    !user.client.guilds.cache.some((guild) => guild.members.cache.has(user.id))
  );
}

/**
 * The caches of discord.js. No message. Every member, channel and role: the names in the panel and the portal and the
 * role checks read them, and they grow with the server, not with its traffic. The threads closed for more than 4 hours
 * leave every hour (the default of discord.js), and the users who are not members leave every hour.
 */
export function discordCacheOptions(): Pick<ClientOptions, 'makeCache' | 'sweepers'> {
  return {
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: MESSAGE_CACHE_SIZE,
    }),
    sweepers: {
      ...Options.DefaultSweeperSettings,
      users: { interval: USER_SWEEP_INTERVAL_S, filter: () => isSweepableUser },
    },
  };
}

/** The caches counted by frostpact_discord_cache_entries, in the order of the scrape. */
export const DISCORD_CACHES = ['guilds', 'channels', 'threads', 'members', 'users', 'messages'] as const;
export type DiscordCacheName = (typeof DISCORD_CACHES)[number];

/** The entries of each cache of discord.js now; `channels` counts the threads too. */
export function discordCacheSizes(client: Client): Record<DiscordCacheName, number> {
  let threads = 0;
  let messages = 0;
  let members = 0;
  for (const channel of client.channels.cache.values()) {
    if (channel.isThread()) threads += 1;
    if (channel.isTextBased()) messages += channel.messages.cache.size;
  }
  for (const guild of client.guilds.cache.values()) members += guild.members.cache.size;
  return {
    guilds: client.guilds.cache.size,
    channels: client.channels.cache.size,
    threads,
    members,
    users: client.users.cache.size,
    messages,
  };
}

/** frostpact_discord_cache_entries{cache}: what discord.js keeps in memory, counted at each scrape. */
export function discordCacheMetrics(registry: Registry, client: Client): void {
  new Gauge({
    name: 'frostpact_discord_cache_entries',
    help: 'Entries in the caches of discord.js (channels counts the threads too).',
    labelNames: ['cache'],
    registers: [registry],
    collect() {
      const sizes = discordCacheSizes(client);
      for (const cache of DISCORD_CACHES) this.set({ cache }, sizes[cache]);
    },
  });
}
