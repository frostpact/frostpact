/** The name of the webhooks of the chat on Discord. */
export function webhookName(brand: string): string {
  return `${brand} Portal`;
}

/** The texts of the bridge (English; the later tasks add the errors of the chat and the panel). */
export const bridgeStrings = {
  needsMembers: 'The bridge module needs the members module: add members to ENABLED_MODULES',
  needsSecret: 'The bridge module needs DISCORD_CLIENT_SECRET',
  catchUpTruncated: (channelId: string, max: number) =>
    `⚠️ More than ${max} messages were written in <#${channelId}> while the bot was offline: the portal misses the oldest of them.`,
  needsManageWebhooks: 'The bot needs Manage Webhooks in this channel.',
  notTextChannel: 'Only text, announcement, forum and media channels can be in the portal.',
  channelNotFound: 'Channel not found.',
  suggestionsForum: 'The forum of the suggestions is already in the portal, on the Suggestions page.',
  forumListFailed: "Discord didn't give the posts of this forum. Try again in a minute.",
  forumLinked: (channelId: string, posts: number) =>
    `Linked to the portal: <#${channelId}>, ${posts} ${posts === 1 ? 'post' : 'posts'}. They load in the background.`,
  postsNotLoaded: (forumId: string, total: number, failed: number) =>
    `⚠️ <#${forumId}>: ${total} posts, ${failed} not loaded. The next reading of the forums tries them again.`,
  ticketChannel:
    "Ticket channels can't be linked to the chat: every ticket joins the portal by itself, on the Tickets page.",
  tooManyWebhooks:
    'Discord has no webhooks left here (15 per channel, 1000 per server): delete some on Discord, then try again.',
  linked: (channelId: string, loaded: number) =>
    `Linked to the portal: <#${channelId}>. ${loaded} recent messages loaded.`,
  alreadyLinked: (channelId: string) => `<#${channelId}> is already in the portal.`,
  unlinked: (channelId: string) =>
    `Unlinked from the portal: <#${channelId}>. The messages saved for the portal are deleted; on Discord nothing changes.`,
  notLinked: (channelId: string) => `<#${channelId}> is not in the portal.`,
  loadFailed: 'The recent messages could not be loaded: the portal shows the new ones from now on.',
  webhookNotDeleted: (brand: string) =>
    `The webhook "${webhookName(brand)}" could not be deleted: delete it in the settings of the channel.`,
  webhookRecreated: (channelId: string) =>
    `⚠️ The webhook of the portal in <#${channelId}> stopped working (deleted, or its token refused): the bot made a new one.`,
  webhookLeft: (brand: string, channelId: string, webhookId: string) =>
    `⚠️ A webhook "${webhookName(brand)}" (${webhookId}) could not be deleted in <#${channelId}>: delete it by hand in the settings of the channel, or it counts toward the 15 webhooks the channel can have.`,
  channelDeleted: (channelId: string) =>
    `⚠️ A channel of the portal was deleted on Discord (${channelId}): it is no longer in the portal.`,
  notEditable: "This message can't be edited.",
  notFailed: 'This message was already sent.',
  messageGone: 'This message was deleted on Discord.',
  discordUnavailable: "Discord isn't answering. Try again in a minute.",
  uploadType: 'Send a JPG, PNG, WebP or GIF image.',
  uploadTooBig: (max: number) => `The image is too large: at most ${max} MB.`,
  uploadUnreadable: "This image can't be read.",
  uploadGone: 'An image has expired. Add it again.',
  notDeletable: "This message can't be deleted.",
  catchUpNoAccess: (channelId: string) =>
    `⚠️ The bot can no longer read <#${channelId}> (it needs View Channel and Read Message History there): the portal misses what was written in it while the bot was offline.`,
  dropMissingNoCache:
    '⚠️ At the start the bot saw no channel of the server: it could not check which channels of the portal were deleted on Discord. The next start checks again.',
  dropMissingTooMany: (missing: number, linked: number) =>
    `⚠️ At the start ${missing} of the ${linked} channels of the portal's chat were missing on Discord: none was taken out of the portal, in case the bot saw only part of the server. The next start checks again.`,
} as const;
