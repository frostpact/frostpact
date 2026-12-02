import { PermissionFlagsBits as P } from 'discord.js';

/**
 * Server-level permissions to grant the bot when inviting it. Never Administrator.
 * Kick Members and Timeout Members only so the bot can give them to the Moderator role: the bot uses neither.
 */
export const BOT_GUILD_PERMISSIONS: readonly bigint[] = [
  P.ViewChannel,
  P.SendMessages,
  P.SendMessagesInThreads,
  P.CreatePublicThreads,
  P.CreatePrivateThreads,
  P.ManageThreads,
  P.EmbedLinks,
  P.AttachFiles,
  P.ReadMessageHistory,
  P.AddReactions,
  P.UseExternalEmojis,
  P.MentionEveryone,
  P.ManageMessages,
  P.ManageRoles,
  P.ManageChannels,
  P.ManageNicknames,
  // The webhooks of the chat of the portal.
  P.ManageWebhooks,
  P.KickMembers,
  P.ModerateMembers,
  P.Connect,
  P.Speak,
];
