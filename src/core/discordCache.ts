import { Options, type ClientOptions, type User } from 'discord.js';

/**
 * The messages discord.js keeps for each channel and thread: none. Its default keeps the last 200, about 2 KB each, so
 * a busy server made the bot grow with its channels. The handlers read a message from its event or fetch it from
 * Discord; a module that listens to message or reaction events declares Partials.Message and Partials.Reaction, so
 * the events of the messages that are not kept still reach it.
 */
export const MESSAGE_CACHE_SIZE = 0;

/** How often the users who are not members of the server leave the cache, in seconds. */
export const USER_SWEEP_INTERVAL_S = 3600;

/** A user the sweep drops: neither the bot nor a member of a server of the client. */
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
