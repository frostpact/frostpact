import { GatewayIntentBits, Partials, type ClientOptions } from 'discord.js';
import { discordCacheOptions } from './discordCache.ts';
import type { BotModule } from './module.ts';

/** Every module uses the server, its channels and its members (GuildMembers is privileged). */
const BASE_INTENTS: readonly GatewayIntentBits[] = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers];
const BASE_PARTIALS: readonly Partials[] = [Partials.GuildMember];

/**
 * What the Discord client asks for at login, the base intents plus those of the enabled modules, once each, and the
 * limits of its caches.
 */
export function clientOptions(modules: readonly BotModule[]): {
  intents: GatewayIntentBits[];
  partials: Partials[];
} & Pick<ClientOptions, 'makeCache' | 'sweepers'> {
  return {
    intents: [...new Set([...BASE_INTENTS, ...modules.flatMap((m) => m.intents ?? [])])],
    partials: [...new Set([...BASE_PARTIALS, ...modules.flatMap((m) => m.partials ?? [])])],
    ...discordCacheOptions(),
  };
}
