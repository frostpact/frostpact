import type { DiscordUser } from '@api/admin';

/** The Discord user the request is about: none once "This player has no Discord" is on, whoever was picked before. */
export const discordUserOf = (user: DiscordUser | null, noDiscord: boolean): DiscordUser | null =>
  noDiscord ? null : user;

/** The names and notes of Add member for the player: a Discord name only when the request carries a Discord user. */
export function addMemberTexts(discordUser: DiscordUser | null, nickname: string) {
  return {
    name: discordUser ? `@${discordUser.username}` : nickname,
    avatarName: discordUser ? discordUser.discordName : nickname,
    note: discordUser ? 'Roles, nickname, welcome message and DM are on their way.' : undefined,
  };
}
