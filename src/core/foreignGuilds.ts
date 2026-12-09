import { Events, type Client } from 'discord.js';
import type { Logger } from './logger.ts';

/** A server the bot is in, with what it takes to leave it. */
export interface JoinedGuild {
  id: string;
  leave(): Promise<unknown>;
}

export interface ForeignGuildDeps {
  /** GUILD_ID: the one server of the installation. */
  guildId: string;
  logger: Logger;
  /** #bot-log; never throws (AuditLog.notify). */
  notify: (text: string) => Promise<unknown>;
}

export const foreignGuildStrings = {
  left: (guildId: string) =>
    `⚠️ The bot was added to another server (ID ${guildId}) and left it: an installation serves one server.`,
} as const;

/**
 * Leaves a server other than GUILD_ID: an installation serves one server, and its data and commands belong there. Its
 * own server is never left. True when the bot left; a failure is logged, never thrown. The log names the server by its
 * ID only.
 */
export async function leaveIfForeign(guild: JoinedGuild, deps: ForeignGuildDeps): Promise<boolean> {
  if (guild.id === deps.guildId) return false;
  try {
    await guild.leave();
  } catch (err) {
    deps.logger.error({ err, guildId: guild.id }, 'could not leave a server other than GUILD_ID');
    return false;
  }
  deps.logger.warn({ guildId: guild.id }, 'left a server other than GUILD_ID');
  await deps.notify(foreignGuildStrings.left(guild.id));
  return true;
}

/** At the start: every server other than GUILD_ID the bot is in (the first start after an update included), one at a time. Resolves with how many it left. */
export async function leaveForeignGuilds(
  guilds: readonly JoinedGuild[],
  deps: ForeignGuildDeps,
): Promise<number> {
  let left = 0;
  for (const guild of guilds) if (await leaveIfForeign(guild, deps)) left++;
  return left;
}

/** A server the bot is added to is left at once; discord.js emits GuildCreate only once the client is ready. */
export function watchForeignGuilds(client: Client, deps: ForeignGuildDeps): void {
  client.on(Events.GuildCreate, (guild) => void leaveIfForeign(guild, deps));
}
