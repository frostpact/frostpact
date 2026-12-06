import type {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  EmbedBuilder,
  MessageMentionOptions,
} from 'discord.js';

export interface SnapshotRole {
  id: string;
  name: string;
  position: number;
  /** Managed by an integration (bot roles, booster role): never touched. */
  managed: boolean;
  /** Server-level permissions. */
  permissions: bigint;
}

export interface ResolvedOverwrite {
  id: string;
  type: 'role' | 'member';
  allow: bigint;
  deny: bigint;
}

export type SnapshotOverwrite = ResolvedOverwrite;
export type ChannelKind = 'category' | 'text' | 'voice' | 'forum' | 'other';

/** A tag of a forum channel. Moderated: only members who can manage posts (the bot, Admins) apply it. */
export interface ForumTag {
  id: string;
  name: string;
  moderated: boolean;
}

/** A forum tag as the bot wants it: with the id of an existing tag, that tag is kept. */
export interface ForumTagSpec {
  id?: string;
  name: string;
  moderated: boolean;
}

export interface SnapshotChannel {
  id: string;
  name: string;
  type: ChannelKind;
  parentId: string | null;
  overwrites: SnapshotOverwrite[];
  /** Forum channels only: the tags their posts can carry. */
  tags?: ForumTag[];
}

export interface GuildSnapshot {
  everyoneRoleId: string;
  botUserId: string;
  botTopRolePosition: number;
  /** The bot's server-level permissions (all of them with Administrator): a role only gets those from the bot. */
  botPermissions: bigint;
  /** The server has the Community feature, which forum channels need. */
  community: boolean;
  roles: Map<string, SnapshotRole>;
  channels: Map<string, SnapshotChannel>;
}

export interface ChannelInfo {
  id: string;
  name: string;
  type: ChannelKind;
  parentId: string | null;
}

export interface MessagePayloadLike {
  content?: string;
  embeds?: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
  /** Files to attach, e.g. a ticket transcript. */
  files?: AttachmentBuilder[];
  allowedMentions: MessageMentionOptions;
}

/** A message read back from a channel, for ticket transcripts. */
export interface ChannelMessage {
  id: string;
  authorId: string;
  authorName: string;
  authorBot: boolean;
  createdAt: Date;
  /** Empty for other users' messages unless the app has the Message Content intent. */
  content: string;
  /** File names. */
  attachments: string[];
  embeds: { title: string | null; description: string | null; fields: { name: string; value: string }[] }[];
}

/** A file of a message as Discord gives it: the URL is signed and expires after about a day. */
export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string | null;
  width: number | null;
  height: number | null;
  url: string;
  /**
   * The alt text written on Discord, null without one. Rows saved before this field have no key: whoever reads the
   * stored jsonb treats the absence as null.
   */
  description: string | null;
}

/** A card of the bot, reduced: no buttons, no author, no thumbnail. */
export interface ChatEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  color: number | null;
  fields: { name: string; value: string; inline: boolean }[];
  footer: string | null;
  /** The attachment of the same message the card shows (attachment://…): the only image the portal can show (CSP 'self'). */
  imageAttachment: string | null;
}

/** The count of one emoji under a message (counts only). */
export interface ChatReaction {
  emoji: { id: string | null; name: string; animated: boolean };
  count: number;
}

/** A message of a linked channel as the portal's chat reads it. */
export interface DiscordChatMessage {
  id: string;
  channelId: string;
  /** `system`: a join, a pin, a boost… (every type but a normal message and a reply). */
  kind: 'message' | 'system';
  authorId: string;
  authorName: string;
  authorBot: boolean;
  /** The webhook that wrote it; null for a user or a bot. */
  webhookId: string | null;
  content: string;
  createdAt: Date;
  editedAt: Date | null;
  replyToId: string | null;
  mentionedUserIds: string[];
  attachments: ChatAttachment[];
  embeds: ChatEmbed[];
  reactions: ChatReaction[];
  /** Forwarded on Discord: content, attachments and embeds are those of the original message. */
  forwarded: boolean;
}

/** A webhook: its id and its token (a secret: never in a log, an error or an exception message). */
export interface WebhookRef {
  id: string;
  token: string;
  /** A thread of the channel of the webhook (a post of a forum): the message goes there (`thread_id`). */
  threadId?: string;
}

export interface WebhookFile {
  name: string;
  data: Uint8Array;
}

export interface WebhookPayload {
  content: string;
  username: string;
  files: WebhookFile[];
  allowedMentions: MessageMentionOptions;
  /**
   * A new post of a forum: with the webhook of the forum and no `threadId`, the message is the first one of a new post
   * with this title and these tags (`thread_name`, `applied_tags`). Its id is the id of the post.
   */
  post?: { title: string; tagIds: string[] };
}

export type ViewChannelType = 'category' | 'text' | 'announcement' | 'voice' | 'forum' | 'media' | 'other';

export interface ViewChannel {
  id: string;
  name: string;
  type: ViewChannelType;
  parentId: string | null;
  position: number;
  overwrites: ResolvedOverwrite[];
}

/** Roles, channels and the bot as the permission algorithm reads them (a PermissionGuild, structurally). */
export interface PermissionView {
  everyoneRoleId: string;
  roles: ReadonlyMap<string, { name: string; permissions: bigint }>;
  channels: ReadonlyMap<string, ViewChannel>;
  bot: { id: string; roleIds: string[]; administrator: boolean };
}

export interface FetchedMessages {
  /** Oldest first. */
  messages: ChannelMessage[];
  /** True when the channel has more messages than were asked for. */
  truncated: boolean;
}

export interface GuildIdentity {
  everyoneRoleId: string;
  botUserId: string;
}

export interface CreateChannelInput {
  name: string;
  type: 'text' | 'voice' | 'forum';
  parentId: string;
  /** Omitted: the channel is synced with its category. */
  overwrites?: ResolvedOverwrite[];
}

/** A new post in a forum channel: its title, its first message and its tags. */
export interface ForumPostInput {
  name: string;
  message: MessagePayloadLike;
  tagIds: string[];
}

/** A post (thread) of a forum or of a media channel. */
export interface PostInfo {
  id: string;
  forumId: string;
  /** The name of the thread. */
  title: string;
  /** Who made it on Discord; null when Discord does not say. */
  ownerId: string | null;
  createdAt: Date;
  tagIds: string[];
  locked: boolean;
  archived: boolean;
  pinned: boolean;
  /** When Discord archived it; null while it is active. */
  archivedAt: Date | null;
  /** Whether the bot is a member of the thread; only `listActiveThreads` fills it. */
  joined?: boolean;
}

/** What updatePost changes; a field left out stays as it is, but `archived` left out is false (the edit opens the post). */
export interface PostChanges {
  tagIds?: string[];
  locked?: boolean;
  pinned?: boolean;
  archived?: boolean;
  /** A new title. */
  name?: string;
}

export interface ForumTagInfo {
  id: string;
  name: string;
  moderated: boolean;
  /** The Unicode emoji of the tag; null without one, and for a custom emoji of the server. */
  emoji: string | null;
}

export type ForumSortOrder = 'activity' | 'created';
export type ForumLayout = 'list' | 'gallery';

/** The settings of a forum or of a media channel, as discord.js keeps them in its cache. */
export interface ForumInfo {
  type: 'forum' | 'media';
  /** The guidelines (the topic of the channel); null without. */
  guidelines: string | null;
  tags: ForumTagInfo[];
  /** A new post needs a tag. */
  requireTag: boolean;
  /** Seconds a person waits between two posts; 0: none. */
  postSlowmode: number;
  /** Seconds a person waits between two messages of a post (the default of new posts); 0: none. */
  replySlowmode: number;
  /** The default order of the posts; null: not set. */
  sortOrder: ForumSortOrder | null;
  /** The default view of a forum; null: not set, and always null for a media channel. */
  layout: ForumLayout | null;
}

export interface MemberInfo {
  id: string;
  /** Role ids, without @everyone. */
  roleIds: string[];
  bot: boolean;
  displayName: string;
  /** The Discord username (unique, lower case), shown next to the display name in the panel. */
  username: string;
  /** Has the Administrator permission on the server; true for the server owner too. */
  administrator: boolean;
  /** Timeout on Discord (communicationDisabledUntil), maybe in the past; null without. */
  timeoutUntil: Date | null;
}

export interface ListMembersOptions {
  /**
   * When Discord refuses a new full read (gateway opcode 8 rate limited), answer with the cache of discord.js if it has
   * every member, else MembersBusyError. Only for a caller that shows names (the panel's MemberDirectory): a caller that
   * acts on the list, as the role check that marks members as left, leaves it out and gets the rate limit error.
   */
  allowCache?: boolean;
}

export interface GuildGateway {
  identity(): Promise<GuildIdentity>;
  snapshot(): Promise<GuildSnapshot>;
  createRole(name: string, permissions: bigint): Promise<string>;
  setRolePermissions(roleId: string, permissions: bigint): Promise<void>;
  createCategory(name: string, overwrites: ResolvedOverwrite[]): Promise<string>;
  createChannel(input: CreateChannelInput): Promise<string>;
  setOverwrites(channelId: string, overwrites: ResolvedOverwrite[]): Promise<void>;
  /** Adds `allow` to one member's overwrite on a channel; every other overwrite stays as it is. */
  allowMember(channelId: string, userId: string, allow: bigint): Promise<void>;
  lockPermissions(channelId: string): Promise<void>;
  renameChannel(channelId: string, name: string): Promise<void>;
  moveChannel(channelId: string, parentId: string, lockPermissions: boolean): Promise<void>;
  deleteChannel(channelId: string): Promise<void>;
  getChannel(channelId: string): Promise<ChannelInfo | null>;
  countChildren(categoryId: string): Promise<number>;
  sendMessage(channelId: string, payload: MessagePayloadLike): Promise<string>;
  /**
   * Replies to a message in its channel and returns the id of the reply. Whether its author is pinged is
   * `allowedMentions.repliedUser`. Throws when the message no longer exists.
   */
  replyTo(channelId: string, messageId: string, payload: MessagePayloadLike): Promise<string>;
  /** Returns false when the message no longer exists. */
  editMessage(channelId: string, messageId: string, payload: MessagePayloadLike): Promise<boolean>;
  messageExists(channelId: string, messageId: string): Promise<boolean>;
  /** Returns false when the message no longer exists. */
  deleteMessage(channelId: string, messageId: string): Promise<boolean>;
  /** The first `max` messages of a channel, oldest first. */
  fetchMessages(channelId: string, max: number): Promise<FetchedMessages>;
  /** When the last message of a channel was sent; null when it has none or no longer exists. */
  lastMessageAt(channelId: string): Promise<Date | null>;
  getMember(userId: string): Promise<MemberInfo | null>;
  /** A member from what the gateway already holds, never a request to Discord; null: not known (maybe not in the server). */
  cachedMember(userId: string): MemberInfo | null;
  /** The members the gateway already holds, never a request to Discord: what a search may use. */
  cachedMembers(): MemberInfo[];
  listMembers(opts?: ListMembersOptions): Promise<MemberInfo[]>;
  addRoles(userId: string, roleIds: readonly string[]): Promise<void>;
  removeRoles(userId: string, roleIds: readonly string[]): Promise<void>;
  /** Returns false when Discord does not let the bot rename this member (server owner, higher role). */
  setNickname(userId: string, nickname: string | null): Promise<boolean>;
  /** Returns false when the user does not accept DMs from the bot. */
  sendDm(userId: string, payload: MessagePayloadLike): Promise<boolean>;
  /** The tags of a forum channel; null when the channel is not a forum or no longer exists. */
  forumTags(forumId: string): Promise<ForumTag[] | null>;
  /** Replaces the tags of a forum channel (a tag left out is deleted) and returns them as saved. */
  setForumTags(forumId: string, tags: ForumTagSpec[]): Promise<ForumTag[]>;
  /** Creates a post in a forum channel. Its first message has the id of the post. */
  createPost(forumId: string, input: ForumPostInput): Promise<string>;
  /**
   * Null when the post no longer exists. `fresh: true` reads it from Discord and skips the cache of discord.js, which
   * keeps an archived post for hours.
   */
  getPost(postId: string, opts?: { fresh?: boolean }): Promise<PostInfo | null>;
  /** Applies the changes, opening the post unless `archived: true`. Returns false when the post no longer exists. */
  updatePost(postId: string, changes: PostChanges): Promise<boolean>;
  /** Returns false when the post no longer exists. */
  deletePost(postId: string): Promise<boolean>;
  /** Every active thread of the server, of any channel: one request. */
  listActiveThreads(): Promise<PostInfo[]>;
  /**
   * The public archived posts of a forum or a media channel, the most recently archived first; `before`: archived before
   * then; at most 100 a page. ChannelGoneError when it is not (any more) a forum or a media channel.
   */
  listArchivedPosts(
    forumId: string,
    opts: { before?: Date; limit: number },
  ): Promise<{ posts: PostInfo[]; hasMore: boolean }>;
  /** The bot joins a post that is not archived, so that Discord sends it the events of its messages. */
  joinThread(threadId: string): Promise<void>;
  /** The settings of a forum or a media channel from the cache of discord.js, never a request; null: not one. */
  forumInfo(forumId: string): ForumInfo | null;
  /** Roles, channels and the bot from the cache of the client, kept current by the Guilds intent: no request. */
  permissionView(): Promise<PermissionView>;
  /** The newest `count` (≤ 100) messages of a channel, oldest first (the link of a channel). */
  latestMessages(channelId: string, count: number): Promise<DiscordChatMessage[]>;
  /**
   * The messages after `afterId`, oldest first, at most `max`: the newest ones when there are more, `truncated` then
   * (the catch-up after a restart).
   */
  messagesAfter(
    channelId: string,
    afterId: string,
    max: number,
  ): Promise<{ messages: DiscordChatMessage[]; truncated: boolean }>;
  /** One message read again (an expired attachment URL); null when it no longer exists. */
  chatMessage(channelId: string, messageId: string): Promise<DiscordChatMessage | null>;
  /** A webhook on a text, announcement or forum channel; ChannelGoneError, TooManyWebhooksError (15 per channel, 1000 per server), MissingPermissionsError. */
  createWebhook(channelId: string, name: string, avatar: Uint8Array | null): Promise<WebhookRef>;
  /** With the rights of the bot (Manage Webhooks); false when Discord no longer has it. */
  deleteWebhook(webhookId: string): Promise<boolean>;
  /**
   * wait=true: the message as Discord saved it. WebhookGoneError when the webhook no longer exists; with
   * `hook.threadId`, ThreadArchivedError (50083) or ThreadLockedError (160005). With `payload.post` and no
   * `hook.threadId`, a webhook of a forum creates a post and the answer is its first message.
   */
  executeWebhook(hook: WebhookRef, payload: WebhookPayload): Promise<DiscordChatMessage>;
  /** Null when the message no longer exists; WebhookGoneError, ThreadArchivedError and ThreadLockedError as executeWebhook. */
  editWebhookMessage(
    hook: WebhookRef,
    messageId: string,
    payload: Pick<WebhookPayload, 'content' | 'allowedMentions'>,
  ): Promise<DiscordChatMessage | null>;
  /** False when the message no longer exists; WebhookGoneError, ThreadArchivedError and ThreadLockedError as executeWebhook. */
  deleteWebhookMessage(hook: WebhookRef, messageId: string): Promise<boolean>;
}
