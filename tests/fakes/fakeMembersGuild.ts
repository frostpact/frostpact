import { Collection, GatewayRateLimitError, type Guild } from 'discord.js';

/** A member of the server as discord.js gives it, with only what DiscordGuildGateway reads. */
function guildMember(id: string, name: string) {
  return {
    id,
    roles: { cache: new Collection([[GUILD_ID, {}]]) },
    user: { bot: false, username: name.toLowerCase() },
    displayName: name,
    permissions: { has: () => false },
  };
}

const GUILD_ID = 'guild-1';

/**
 * A server of `count` members whose full read (members.fetch, gateway opcode 8) Discord refuses for 28.959 s, as it
 * did right after a deploy; `cached` of them are already in the cache of discord.js (the read of the members
 * module's role check at startup fills it).
 */
export function rateLimitedGuild(count: number, cached: number) {
  const all = Array.from({ length: count }, (_, i) => guildMember(`30000000000000000${i}`, `Player${i}`));
  const fetch = async () => {
    throw new GatewayRateLimitError(
      { opcode: 8, retry_after: 28.959, meta: { guild_id: GUILD_ID, nonce: '1' } },
      { guild_id: GUILD_ID, query: '', limit: 0 },
    );
  };
  const guild = {
    id: GUILD_ID,
    memberCount: count,
    members: { fetch, cache: new Collection(all.slice(0, cached).map((m) => [m.id, m])) },
  };
  return { guild: guild as unknown as Guild, names: all.map((m) => m.displayName) };
}
