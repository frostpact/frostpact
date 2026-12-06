import {
  ChannelFlags,
  AttachmentBuilder,
  ChannelType,
  DiscordAPIError,
  GatewayRateLimitError,
  ForumLayoutType,
  GuildFeature,
  MessageReferenceType,
  MessageType,
  OverwriteType,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
  SnowflakeUtil,
  SortOrderType,
  WebhookClient,
  type APIEmbed,
  type APIMessage,
  type Collection,
  type ForumChannel,
  type Guild,
  type GuildMember,
  type GuildBasedChannel,
  type GuildForumTag,
  type Message,
  type NonThreadGuildBasedChannel,
  type OverwriteData,
  type PermissionOverwriteOptions,
  type ThreadChannel,
} from 'discord.js';
import type {
  ChannelInfo,
  ChannelKind,
  ChannelMessage,
  ChatEmbed,
  CreateChannelInput,
  DiscordChatMessage,
  FetchedMessages,
  ForumInfo,
  ForumPostInput,
  ForumTag,
  ForumTagSpec,
  GuildGateway,
  GuildIdentity,
  GuildSnapshot,
  ListMembersOptions,
  MemberInfo,
  MessagePayloadLike,
  PostChanges,
  PermissionView,
  PostInfo,
  ResolvedOverwrite,
  SnapshotChannel,
  SnapshotOverwrite,
  ViewChannel,
  ViewChannelType,
  WebhookPayload,
  WebhookRef,
} from './types.ts';
import {
  ChannelGoneError,
  MembersBusyError,
  MissingPermissionsError,
  ThreadArchivedError,
  ThreadLockedError,
  TooManyWebhooksError,
  WebhookGoneError,
} from './errors.ts';
import {
  assertDiscordUserId,
  assertNoIdentityInWebhook,
  guardPayload,
  neutralizeIdentityTokens,
} from './userIds.ts';
import { DEFAULT_BRAND_NAME } from '../config.ts';

function kindOf(type: ChannelType): ChannelKind {
  switch (type) {
    case ChannelType.GuildCategory:
      return 'category';
    case ChannelType.GuildText:
      return 'text';
    case ChannelType.GuildVoice:
      return 'voice';
    case ChannelType.GuildForum:
      return 'forum';
    default:
      return 'other';
  }
}

function toDiscord(overwrites: readonly ResolvedOverwrite[]): OverwriteData[] {
  return overwrites.map((o) => {
    if (o.type === 'member') assertDiscordUserId(o.id, 'overwrite');
    return {
      id: o.id,
      type: o.type === 'role' ? OverwriteType.Role : OverwriteType.Member,
      allow: o.allow,
      deny: o.deny,
    };
  });
}

const CREATE_TYPES = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  forum: ChannelType.GuildForum,
} as const;

function toForumTag(tag: GuildForumTag): ForumTag {
  return { id: tag.id, name: tag.name, moderated: tag.moderated };
}

/** The bot writes in an archived thread only after unarchiving it; a locked thread stays locked. */
async function unarchive(channel: GuildBasedChannel): Promise<void> {
  if (channel.isThread() && channel.archived) await channel.setArchived(false);
}

function isDiscordError(err: unknown, code: number): boolean {
  return err instanceof DiscordAPIError && err.code === code;
}

const REDACTED = '[webhook token]';

/** The token of a webhook is in the URL of its requests: out of the message and the URL of an error that leaves. */
function webhookError(err: unknown, ref: WebhookRef): unknown {
  // A token Discord refuses (401) is as good as a webhook that is gone: the caller makes a new one.
  if (
    isDiscordError(err, RESTJSONErrorCodes.UnknownWebhook) ||
    isDiscordError(err, RESTJSONErrorCodes.InvalidWebhookToken)
  ) {
    return new WebhookGoneError(ref.id);
  }
  // The token is in the URL of the failed request: these errors carry only the thread, never the original.
  if (isDiscordError(err, RESTJSONErrorCodes.InvalidActionOnArchivedThread)) {
    return new ThreadArchivedError(ref.threadId ?? '');
  }
  if (isDiscordError(err, RESTJSONErrorCodes.ThreadLocked)) return new ThreadLockedError(ref.threadId ?? '');
  if (err instanceof Error) {
    err.message = err.message.replaceAll(ref.token, REDACTED);
    if (err.stack) err.stack = err.stack.replaceAll(ref.token, REDACTED);
    const url = (err as { url?: unknown }).url;
    if (typeof url === 'string')
      (err as unknown as { url: string }).url = url.replaceAll(ref.token, REDACTED);
  }
  return err;
}

export class DiscordGuildGateway implements GuildGateway {
  private readonly guild: Guild;
  /** BRAND_NAME: the reason of the webhooks of the chat in the audit log of the server. */
  private readonly brand: string;
  private readonly hooks = new Map<string, WebhookClient>();

  constructor(guild: Guild, brand: string = DEFAULT_BRAND_NAME) {
    this.guild = guild;
    this.brand = brand;
  }

  async identity(): Promise<GuildIdentity> {
    return { everyoneRoleId: this.guild.roles.everyone.id, botUserId: this.guild.client.user.id };
  }

  async snapshot(): Promise<GuildSnapshot> {
    const [roles, channels, me] = await Promise.all([
      this.guild.roles.fetch(),
      this.guild.channels.fetch(),
      this.guild.members.fetchMe(),
    ]);
    const snapshot: GuildSnapshot = {
      everyoneRoleId: this.guild.roles.everyone.id,
      botUserId: me.id,
      botTopRolePosition: me.roles.highest.position,
      botPermissions: me.permissions.has(PermissionFlagsBits.Administrator)
        ? PermissionsBitField.All
        : me.permissions.bitfield,
      community: this.guild.features.includes(GuildFeature.Community),
      roles: new Map(),
      channels: new Map(),
    };
    for (const role of roles.values()) {
      snapshot.roles.set(role.id, {
        id: role.id,
        name: role.name,
        position: role.position,
        managed: role.managed,
        permissions: role.permissions.bitfield,
      });
    }
    for (const channel of channels.values()) {
      if (channel) snapshot.channels.set(channel.id, toSnapshot(channel));
    }
    return snapshot;
  }

  async createRole(name: string, permissions: bigint): Promise<string> {
    const role = await this.guild.roles.create({ name, permissions, mentionable: false });
    return role.id;
  }

  async setRolePermissions(roleId: string, permissions: bigint): Promise<void> {
    const role = await this.guild.roles.fetch(roleId);
    if (!role) throw new Error(`Role ${roleId} not found`);
    await role.setPermissions(permissions);
  }

  async createCategory(name: string, overwrites: ResolvedOverwrite[]): Promise<string> {
    const category = await this.guild.channels.create({
      name,
      type: ChannelType.GuildCategory,
      permissionOverwrites: toDiscord(overwrites),
    });
    return category.id;
  }

  async createChannel(input: CreateChannelInput): Promise<string> {
    const channel = await this.guild.channels.create({
      name: input.name,
      type: CREATE_TYPES[input.type],
      parent: input.parentId,
      ...(input.overwrites ? { permissionOverwrites: toDiscord(input.overwrites) } : {}),
    });
    if (!input.overwrites) await channel.lockPermissions();
    return channel.id;
  }

  async setOverwrites(channelId: string, overwrites: ResolvedOverwrite[]): Promise<void> {
    const channel = await this.mustGetNonThread(channelId);
    await channel.permissionOverwrites.set(toDiscord(overwrites));
  }

  async allowMember(channelId: string, userId: string, allow: bigint): Promise<void> {
    assertDiscordUserId(userId, 'allowMember');
    const channel = await this.mustGetNonThread(channelId);
    const options: PermissionOverwriteOptions = {};
    for (const flag of new PermissionsBitField(allow).toArray()) options[flag] = true;
    await channel.permissionOverwrites.edit(userId, options, { type: OverwriteType.Member });
  }

  async lockPermissions(channelId: string): Promise<void> {
    const channel = await this.mustGetNonThread(channelId);
    await channel.lockPermissions();
  }

  async renameChannel(channelId: string, name: string): Promise<void> {
    const channel = await this.mustGetNonThread(channelId);
    await channel.setName(name);
  }

  async moveChannel(channelId: string, parentId: string, lockPermissions: boolean): Promise<void> {
    const channel = await this.mustGetNonThread(channelId);
    if (channel.type === ChannelType.GuildCategory)
      throw new Error('Categories cannot be moved into a category');
    await channel.setParent(parentId, { lockPermissions });
  }

  async deleteChannel(channelId: string): Promise<void> {
    const channel = await this.mustGetNonThread(channelId);
    await channel.delete();
  }

  async getChannel(channelId: string): Promise<ChannelInfo | null> {
    const channel = await this.tryGet(channelId);
    if (!channel || channel.isThread()) return null;
    return { id: channel.id, name: channel.name, type: kindOf(channel.type), parentId: channel.parentId };
  }

  async countChildren(categoryId: string): Promise<number> {
    const channels = await this.guild.channels.fetch();
    return channels.filter((c) => c?.parentId === categoryId).size;
  }

  async sendMessage(channelId: string, payload: MessagePayloadLike): Promise<string> {
    const safe = guardPayload(payload, 'sendMessage');
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not a text channel`);
    await unarchive(channel);
    const message = await channel.send(safe);
    return message.id;
  }

  async replyTo(channelId: string, messageId: string, payload: MessagePayloadLike): Promise<string> {
    const safe = guardPayload(payload, 'replyTo');
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not a text channel`);
    await unarchive(channel);
    // failIfNotExists: a message deleted in the meantime gets no reply.
    const message = await channel.send({
      ...safe,
      reply: { messageReference: messageId, failIfNotExists: true },
    });
    return message.id;
  }

  async editMessage(channelId: string, messageId: string, payload: MessagePayloadLike): Promise<boolean> {
    const safe = guardPayload(payload, 'editMessage');
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) return false;
    try {
      await unarchive(channel);
      await channel.messages.edit(messageId, safe);
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownMessage)) return false;
      throw err;
    }
  }

  async messageExists(channelId: string, messageId: string): Promise<boolean> {
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) return false;
    try {
      await channel.messages.fetch({ message: messageId, force: true });
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownMessage)) return false;
      throw err;
    }
  }

  async deleteMessage(channelId: string, messageId: string): Promise<boolean> {
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) return false;
    try {
      await channel.messages.delete(messageId);
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownMessage)) return false;
      throw err;
    }
  }

  async fetchMessages(channelId: string, max: number): Promise<FetchedMessages> {
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not a text channel`);
    const messages: ChannelMessage[] = [];
    let after = '0';
    for (;;) {
      // Pages of 100 from the oldest message, so the form data at the top is never cut off.
      const page = [...(await channel.messages.fetch({ limit: 100, after, cache: false })).values()].sort(
        (a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1),
      );
      for (const m of page) {
        if (messages.length === max) return { messages, truncated: true };
        messages.push(toChannelMessage(m));
      }
      const last = page.at(-1);
      if (!last || page.length < 100) return { messages, truncated: false };
      after = last.id;
    }
  }

  async lastMessageAt(channelId: string): Promise<Date | null> {
    let channel: GuildBasedChannel | null;
    try {
      // From the API: without the GuildMessages intent the cached channel never hears of new messages.
      channel = await this.guild.channels.fetch(channelId, { force: true });
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownChannel)) return null;
      throw err;
    }
    if (!channel?.isTextBased() || channel.lastMessageId === null) return null;
    return new Date(SnowflakeUtil.timestampFrom(channel.lastMessageId));
  }

  cachedMember(userId: string): MemberInfo | null {
    const member = this.guild.members.cache.get(userId);
    return member ? toMemberInfo(member, this.guild.id) : null;
  }

  cachedMembers(): MemberInfo[] {
    return this.guild.members.cache.map((m) => toMemberInfo(m, this.guild.id));
  }

  async getMember(userId: string): Promise<MemberInfo | null> {
    assertDiscordUserId(userId, 'getMember');
    const member = await this.tryGetMember(userId);
    return member ? toMemberInfo(member, this.guild.id) : null;
  }

  /**
   * Every member of the server (gateway opcode 8). Discord answers a second full read within about 30 s with a rate
   * limit: seen at startup, when the role check of the members module and the panel read the members one after the
   * other. With `allowCache` (the panel's names only) the cache of discord.js is the answer when it has every member:
   * the read that used the quota filled it, and the GuildMembers events keep it current; without every member (a read
   * still arriving), MembersBusyError says how long to wait. Without `allowCache` the rate limit error reaches the
   * caller: the role check marks members as left and takes roles, and never does it on the cache (its job retries).
   */
  async listMembers(opts: ListMembersOptions = {}): Promise<MemberInfo[]> {
    let all: Collection<string, GuildMember>;
    try {
      all = await this.guild.members.fetch();
    } catch (err) {
      if (opts.allowCache !== true || !(err instanceof GatewayRateLimitError)) throw err;
      const { cache } = this.guild.members;
      // Written as "not every member": a count that is missing (undefined, NaN) never makes the cache look complete.
      if (!(cache.size >= this.guild.memberCount)) throw new MembersBusyError(err.data.retry_after * 1000);
      all = cache;
    }
    return all.map((m) => toMemberInfo(m, this.guild.id));
  }

  async addRoles(userId: string, roleIds: readonly string[]): Promise<void> {
    assertDiscordUserId(userId, 'addRoles');
    if (roleIds.length === 0) return;
    // One role at a time: per-role PUT/DELETE; the array form PATCHes the whole set from a possibly stale cache.
    const member = await this.mustGetMember(userId);
    for (const id of roleIds) await member.roles.add(id);
  }

  async removeRoles(userId: string, roleIds: readonly string[]): Promise<void> {
    assertDiscordUserId(userId, 'removeRoles');
    if (roleIds.length === 0) return;
    // One role at a time: per-role PUT/DELETE; the array form PATCHes the whole set from a possibly stale cache.
    const member = await this.mustGetMember(userId);
    for (const id of roleIds) await member.roles.remove(id);
  }

  async setNickname(userId: string, nickname: string | null): Promise<boolean> {
    assertDiscordUserId(userId, 'setNickname');
    if (userId === this.guild.ownerId) return false;
    const member = await this.mustGetMember(userId);
    try {
      await member.setNickname(nickname);
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.MissingPermissions)) return false;
      throw err;
    }
  }

  async sendDm(userId: string, payload: MessagePayloadLike): Promise<boolean> {
    assertDiscordUserId(userId, 'sendDm');
    const safe = guardPayload(payload, 'sendDm', 'typed');
    try {
      await this.guild.client.users.send(userId, safe);
      return true;
    } catch (err) {
      if (
        isDiscordError(err, RESTJSONErrorCodes.CannotSendMessagesToThisUser) ||
        isDiscordError(err, RESTJSONErrorCodes.CannotSendMessagesToThisUserDueToHavingNoMutualGuilds)
      ) {
        return false;
      }
      throw err;
    }
  }

  async forumTags(forumId: string): Promise<ForumTag[] | null> {
    const channel = await this.tryGet(forumId);
    return channel?.type === ChannelType.GuildForum ? channel.availableTags.map(toForumTag) : null;
  }

  async setForumTags(forumId: string, tags: ForumTagSpec[]): Promise<ForumTag[]> {
    const forum = await this.mustGetForum(forumId);
    // An emoji an Admin gave a tag by hand stays.
    const emojis = new Map(forum.availableTags.map((t) => [t.id, t.emoji]));
    const saved = await forum.setAvailableTags(
      tags.map((t) => ({
        name: t.name,
        moderated: t.moderated,
        ...(t.id ? { id: t.id, emoji: emojis.get(t.id) ?? null } : {}),
      })),
    );
    return saved.availableTags.map(toForumTag);
  }

  async createPost(forumId: string, input: ForumPostInput): Promise<string> {
    const message = guardPayload(input.message, 'createPost', 'typed');
    const forum = await this.mustGetForum(forumId);
    const post = await forum.threads.create({
      name: neutralizeIdentityTokens(input.name),
      message,
      appliedTags: input.tagIds,
    });
    return post.id;
  }

  async getPost(postId: string, opts: { fresh?: boolean } = {}): Promise<PostInfo | null> {
    const post = await this.tryGet(postId, opts.fresh === true);
    return post?.isThread() ? toPostInfo(post) : null;
  }

  async updatePost(postId: string, changes: PostChanges): Promise<boolean> {
    const post = await this.tryGet(postId);
    if (!post?.isThread()) return false;
    const { tagIds, locked, pinned, archived, name } = changes;
    try {
      // One edit applies the changes and opens the post, unless it is asked to close it (archived: true).
      await post.edit({
        archived: archived ?? false,
        ...(name === undefined ? {} : { name: neutralizeIdentityTokens(name) }),
        ...(tagIds === undefined ? {} : { appliedTags: tagIds }),
        ...(locked === undefined ? {} : { locked }),
        ...(pinned === undefined
          ? {}
          : { flags: pinned ? post.flags.add(ChannelFlags.Pinned) : post.flags.remove(ChannelFlags.Pinned) }),
      });
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownChannel)) return false;
      throw err;
    }
  }

  async deletePost(postId: string): Promise<boolean> {
    const post = await this.tryGet(postId);
    if (!post?.isThread()) return false;
    await post.delete();
    return true;
  }

  async listActiveThreads(): Promise<PostInfo[]> {
    const { threads } = await this.guild.channels.fetchActiveThreads();
    return [...threads.values()].map((t) => ({ ...toPostInfo(t), joined: t.joined }));
  }

  async listArchivedPosts(
    forumId: string,
    opts: { before?: Date; limit: number },
  ): Promise<{ posts: PostInfo[]; hasMore: boolean }> {
    const forum = await this.tryGet(forumId);
    if (forum?.type !== ChannelType.GuildForum && forum?.type !== ChannelType.GuildMedia)
      throw new ChannelGoneError(forumId);
    // Not cached: a forum of a thousand archived posts would stay in the memory of the client.
    const { threads, hasMore } = await forum.threads.fetchArchived(
      {
        type: 'public',
        fetchAll: false,
        limit: Math.min(opts.limit, 100),
        ...(opts.before === undefined ? {} : { before: opts.before }),
      },
      false,
    );
    return { posts: [...threads.values()].map(toPostInfo), hasMore };
  }

  async joinThread(threadId: string): Promise<void> {
    const thread = await this.tryGet(threadId);
    if (!thread?.isThread()) throw new ChannelGoneError(threadId);
    try {
      await thread.join();
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownChannel)) throw new ChannelGoneError(threadId);
      if (isDiscordError(err, RESTJSONErrorCodes.InvalidActionOnArchivedThread)) {
        throw new ThreadArchivedError(threadId);
      }
      throw err;
    }
  }

  forumInfo(forumId: string): ForumInfo | null {
    const c = this.guild.channels.cache.get(forumId);
    if (c?.type !== ChannelType.GuildForum && c?.type !== ChannelType.GuildMedia) return null;
    const sortOrder =
      c.defaultSortOrder === SortOrderType.CreationDate
        ? 'created'
        : c.defaultSortOrder === SortOrderType.LatestActivity
          ? 'activity'
          : null;
    const layout =
      c.type !== ChannelType.GuildForum
        ? null
        : c.defaultForumLayout === ForumLayoutType.GalleryView
          ? 'gallery'
          : c.defaultForumLayout === ForumLayoutType.ListView
            ? 'list'
            : null;
    return {
      type: c.type === ChannelType.GuildMedia ? 'media' : 'forum',
      guidelines: c.topic || null,
      // A custom emoji of the server is not shown: the proxy of the emoji serves only those seen in messages.
      tags: c.availableTags.map((t) => ({
        id: t.id,
        name: t.name,
        moderated: t.moderated,
        emoji: t.emoji === null || t.emoji.id !== null ? null : t.emoji.name,
      })),
      requireTag: c.flags.has(ChannelFlags.RequireTag),
      postSlowmode: c.rateLimitPerUser ?? 0,
      replySlowmode: c.defaultThreadRateLimitPerUser ?? 0,
      sortOrder,
      layout,
    };
  }

  async permissionView(): Promise<PermissionView> {
    const everyoneRoleId = this.guild.roles.everyone.id;
    const roles = new Map<string, { name: string; permissions: bigint }>();
    for (const [id, role] of this.guild.roles.cache) {
      roles.set(id, { name: role.name, permissions: role.permissions.bitfield });
    }
    const channels = new Map<string, ViewChannel>();
    for (const channel of this.guild.channels.cache.values()) {
      if (!channel.isThread()) channels.set(channel.id, toViewChannel(channel));
    }
    const me = this.guild.members.me ?? (await this.guild.members.fetchMe());
    return {
      everyoneRoleId,
      roles,
      channels,
      bot: {
        id: me.id,
        roleIds: [...me.roles.cache.keys()].filter((id) => id !== everyoneRoleId),
        administrator: me.permissions.has(PermissionFlagsBits.Administrator),
      },
    };
  }

  async latestMessages(channelId: string, count: number): Promise<DiscordChatMessage[]> {
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not a text channel`);
    const page = await channel.messages.fetch({ limit: Math.min(count, 100), cache: false });
    return oldestFirst([...page.values()]).map(toChatMessage);
  }

  async messagesAfter(
    channelId: string,
    afterId: string,
    max: number,
  ): Promise<{ messages: DiscordChatMessage[]; truncated: boolean }> {
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not a text channel`);
    // Backwards from the newest, to the id: when there are more than `max`, the oldest are the ones left out.
    const kept: Message[] = [];
    let before: string | undefined;
    for (;;) {
      const fetched = await channel.messages
        .fetch({ limit: 100, cache: false, ...(before ? { before } : {}) })
        .catch((err: unknown) => {
          // The bot lost View Channel or Read Message History there: the catch-up tells #bot-log.
          if (
            isDiscordError(err, RESTJSONErrorCodes.MissingAccess) ||
            isDiscordError(err, RESTJSONErrorCodes.MissingPermissions)
          ) {
            throw new MissingPermissionsError(channelId);
          }
          throw err;
        });
      const page = [...fetched.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
      for (const m of page) {
        if (BigInt(m.id) <= BigInt(afterId))
          return { messages: kept.reverse().map(toChatMessage), truncated: false };
        if (kept.length === max) return { messages: kept.reverse().map(toChatMessage), truncated: true };
        kept.push(m);
      }
      const last = page.at(-1);
      if (!last || page.length < 100)
        return { messages: kept.reverse().map(toChatMessage), truncated: false };
      before = last.id;
    }
  }

  async chatMessage(channelId: string, messageId: string): Promise<DiscordChatMessage | null> {
    const channel = await this.tryGet(channelId);
    if (!channel?.isTextBased()) return null;
    try {
      return toChatMessage(await channel.messages.fetch({ message: messageId, force: true }));
    } catch (err) {
      if (
        isDiscordError(err, RESTJSONErrorCodes.UnknownMessage) ||
        isDiscordError(err, RESTJSONErrorCodes.UnknownChannel)
      ) {
        return null;
      }
      throw err;
    }
  }

  async createWebhook(channelId: string, name: string, avatar: Uint8Array | null): Promise<WebhookRef> {
    const channel = await this.tryGet(channelId);
    if (!channel) throw new ChannelGoneError(channelId);
    assertNoIdentityInWebhook({ username: name }, 'createWebhook');
    if (
      channel.type !== ChannelType.GuildText &&
      channel.type !== ChannelType.GuildAnnouncement &&
      channel.type !== ChannelType.GuildForum &&
      channel.type !== ChannelType.GuildMedia
    ) {
      throw new Error(`Channel ${channelId} cannot have a webhook`);
    }
    let hook;
    try {
      hook = await channel.createWebhook({
        name,
        avatar: avatar ? Buffer.from(avatar) : null,
        reason: `${this.brand} portal chat`,
      });
    } catch (err) {
      if (
        isDiscordError(err, RESTJSONErrorCodes.MaximumNumberOfWebhooksReached) ||
        isDiscordError(err, RESTJSONErrorCodes.MaximumNumberOfWebhooksPerGuildReached)
      ) {
        throw new TooManyWebhooksError(channelId);
      }
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownChannel)) throw new ChannelGoneError(channelId);
      if (isDiscordError(err, RESTJSONErrorCodes.MissingPermissions))
        throw new MissingPermissionsError(channelId);
      throw err;
    }
    if (!hook.token) throw new Error(`The webhook ${hook.id} came without a token`);
    return { id: hook.id, token: hook.token };
  }

  async deleteWebhook(webhookId: string): Promise<boolean> {
    try {
      await this.guild.client.deleteWebhook(webhookId, { reason: `${this.brand} portal chat` });
      this.forget(webhookId);
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownWebhook)) {
        this.forget(webhookId);
        return false;
      }
      throw err;
    }
  }

  /** The client of a webhook deleted or gone leaves the map: it would grow with every ticket until the restart. */
  private forget(webhookId: string): void {
    this.hooks.get(webhookId)?.destroy();
    this.hooks.delete(webhookId);
  }

  /** The error of a call with a webhook, as webhookError gives it; a webhook that is gone leaves the map. */
  private failed(err: unknown, ref: WebhookRef): unknown {
    const mapped = webhookError(err, ref);
    if (mapped instanceof WebhookGoneError) this.forget(ref.id);
    return mapped;
  }

  private webhook(ref: WebhookRef): WebhookClient {
    const known = this.hooks.get(ref.id);
    if (known?.token === ref.token) return known;
    known?.destroy();
    // No retries of its own: a POST sent again after a lost answer could post twice; the outbox decides.
    const client = new WebhookClient({ id: ref.id, token: ref.token }, { rest: { retries: 0 } });
    this.hooks.set(ref.id, client);
    return client;
  }

  async executeWebhook(ref: WebhookRef, payload: WebhookPayload): Promise<DiscordChatMessage> {
    assertNoIdentityInWebhook(payload, 'executeWebhook');
    try {
      // WebhookClient.send waits for the message (wait=true) and gives it back as the API has it.
      const raw = await this.webhook(ref).send({
        content: payload.content,
        username: payload.username,
        allowedMentions: payload.allowedMentions,
        files: payload.files.map((f) => new AttachmentBuilder(Buffer.from(f.data), { name: f.name })),
        ...(ref.threadId === undefined ? {} : { threadId: ref.threadId }),
        // A title is a name like any other: a token typed by hand reaches Discord masked.
        ...(payload.post === undefined
          ? {}
          : { threadName: neutralizeIdentityTokens(payload.post.title), appliedTags: payload.post.tagIds }),
      });
      return chatMessageFromApi(raw);
    } catch (err) {
      throw this.failed(err, ref);
    }
  }

  async editWebhookMessage(
    ref: WebhookRef,
    messageId: string,
    payload: Pick<WebhookPayload, 'content' | 'allowedMentions'>,
  ): Promise<DiscordChatMessage | null> {
    assertNoIdentityInWebhook(payload, 'editWebhookMessage');
    try {
      const raw = await this.webhook(ref).editMessage(messageId, {
        content: payload.content,
        allowedMentions: payload.allowedMentions,
        ...(ref.threadId === undefined ? {} : { threadId: ref.threadId }),
      });
      return chatMessageFromApi(raw);
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownMessage)) return null;
      throw this.failed(err, ref);
    }
  }

  async deleteWebhookMessage(ref: WebhookRef, messageId: string): Promise<boolean> {
    try {
      await this.webhook(ref).deleteMessage(messageId, ref.threadId);
      return true;
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownMessage)) return false;
      throw this.failed(err, ref);
    }
  }

  private async mustGetForum(forumId: string): Promise<ForumChannel> {
    const channel = await this.tryGet(forumId);
    if (channel?.type !== ChannelType.GuildForum) throw new Error(`Channel ${forumId} is not a forum`);
    return channel;
  }

  private async tryGetMember(userId: string): Promise<GuildMember | null> {
    try {
      return await this.guild.members.fetch(userId);
    } catch (err) {
      if (
        isDiscordError(err, RESTJSONErrorCodes.UnknownMember) ||
        isDiscordError(err, RESTJSONErrorCodes.UnknownUser)
      ) {
        return null;
      }
      throw err;
    }
  }

  private async mustGetMember(userId: string): Promise<GuildMember> {
    const member = await this.tryGetMember(userId);
    if (!member) throw new Error(`Member ${userId} not found`);
    return member;
  }

  private async tryGet(channelId: string, force = false): Promise<GuildBasedChannel | null> {
    try {
      return await this.guild.channels.fetch(channelId, { force });
    } catch (err) {
      if (isDiscordError(err, RESTJSONErrorCodes.UnknownChannel)) return null;
      throw err;
    }
  }

  private async mustGetNonThread(channelId: string): Promise<NonThreadGuildBasedChannel> {
    const channel = await this.tryGet(channelId);
    if (!channel || channel.isThread()) throw new Error(`Channel ${channelId} not found`);
    return channel;
  }
}

function toSnapshot(channel: NonThreadGuildBasedChannel): SnapshotChannel {
  return {
    id: channel.id,
    name: channel.name,
    type: kindOf(channel.type),
    parentId: channel.parentId,
    overwrites: channel.permissionOverwrites.cache.map((o): SnapshotOverwrite => ({
      id: o.id,
      type: o.type === OverwriteType.Role ? 'role' : 'member',
      allow: o.allow.bitfield,
      deny: o.deny.bitfield,
    })),
    ...(channel.type === ChannelType.GuildForum ? { tags: channel.availableTags.map(toForumTag) } : {}),
  };
}

function toChannelMessage(m: Message): ChannelMessage {
  return {
    id: m.id,
    authorId: m.author.id,
    authorName: m.member?.displayName ?? m.author.displayName,
    authorBot: m.author.bot,
    createdAt: m.createdAt,
    content: m.content,
    attachments: m.attachments.map((a) => a.name),
    embeds: m.embeds.map((e) => ({
      title: e.title,
      description: e.description,
      fields: e.fields.map((f) => ({ name: f.name, value: f.value })),
    })),
  };
}

function toMemberInfo(member: GuildMember, everyoneRoleId: string): MemberInfo {
  return {
    id: member.id,
    roleIds: [...member.roles.cache.keys()].filter((id) => id !== everyoneRoleId),
    bot: member.user.bot,
    displayName: member.displayName,
    username: member.user.username,
    // For the owner discord.js gives every permission, Administrator included.
    administrator: member.permissions.has(PermissionFlagsBits.Administrator),
    timeoutUntil: member.communicationDisabledUntil ?? null,
  };
}

function oldestFirst(messages: Message[]): Message[] {
  return messages.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

function toViewChannel(channel: NonThreadGuildBasedChannel): ViewChannel {
  const type: ViewChannelType =
    channel.type === ChannelType.GuildAnnouncement
      ? 'announcement'
      : channel.type === ChannelType.GuildMedia
        ? 'media'
        : kindOf(channel.type);
  return {
    id: channel.id,
    name: channel.name,
    type,
    parentId: channel.parentId,
    position: channel.position,
    overwrites: toSnapshot(channel).overwrites,
  };
}

/** `https://cdn.discordapp.com/attachments/<channel>/<attachment id>/<name>`: the attachment the image is. */
const ATTACHMENT_URL = /\/attachments\/[^/]+\/([^/]+)\//;

interface EmbedParts {
  title: string | null;
  description: string | null;
  url: string | null;
  color: number | null;
  fields: readonly { name: string; value: string; inline?: boolean }[];
  footer: string | null;
  imageUrl: string | null;
}

function toChatEmbed(e: EmbedParts, attachmentIds: ReadonlySet<string>): ChatEmbed {
  const id = e.imageUrl ? ATTACHMENT_URL.exec(e.imageUrl)?.[1] : undefined;
  return {
    title: e.title,
    description: e.description,
    url: e.url,
    color: e.color,
    fields: e.fields.map((f) => ({ name: f.name, value: f.value, inline: f.inline ?? false })),
    footer: e.footer,
    imageAttachment: id !== undefined && attachmentIds.has(id) ? id : null,
  };
}

function fromApiEmbed(e: APIEmbed): EmbedParts {
  return {
    title: e.title ?? null,
    description: e.description ?? null,
    url: e.url ?? null,
    color: e.color ?? null,
    fields: e.fields ?? [],
    footer: e.footer?.text ?? null,
    imageUrl: e.image?.url ?? null,
  };
}

/** What the chat shows as a message: text, a reply, and the answer of a bot to a command. */
function isChatType(type: MessageType): boolean {
  return (
    type === MessageType.Default ||
    type === MessageType.Reply ||
    type === MessageType.ChatInputCommand ||
    type === MessageType.ContextMenuCommand
  );
}

/**
 * What a message shows: its own text, files and cards or, for a message forwarded on Discord (a reference of type
 * Forward), those of the original in its first snapshot. A forward without its snapshot shows what it has.
 */
function shownPart(m: Message): Pick<Message, 'content' | 'attachments' | 'embeds'> & { forwarded: boolean } {
  const original =
    m.reference?.type === MessageReferenceType.Forward ? m.messageSnapshots?.first() : undefined;
  return original
    ? {
        content: original.content,
        attachments: original.attachments,
        embeds: original.embeds,
        forwarded: true,
      }
    : { content: m.content, attachments: m.attachments, embeds: m.embeds, forwarded: false };
}

/** The parts of a thread of discord.js that a post is read from: the gateway events give the same object. */
export type ThreadLike = Pick<
  ThreadChannel,
  | 'id'
  | 'parentId'
  | 'name'
  | 'ownerId'
  | 'createdTimestamp'
  | 'flags'
  | 'archived'
  | 'locked'
  | 'appliedTags'
  | 'archiveTimestamp'
>;

/** A post as the portal reads it; a thread made before 2022 has no creation time of its own: its snowflake has it. */
export function toPostInfo(t: ThreadLike): PostInfo {
  const archived = t.archived ?? false;
  return {
    id: t.id,
    forumId: t.parentId ?? '',
    title: t.name,
    ownerId: t.ownerId ?? null,
    createdAt: new Date(t.createdTimestamp ?? SnowflakeUtil.timestampFrom(t.id)),
    tagIds: [...t.appliedTags],
    locked: t.locked ?? false,
    archived,
    pinned: t.flags.has(ChannelFlags.Pinned),
    archivedAt: archived && t.archiveTimestamp !== null ? new Date(t.archiveTimestamp) : null,
  };
}

/** A message of the chat as discord.js gives it (the gateway events and the reads). */
export function toChatMessage(m: Message): DiscordChatMessage {
  const shown = shownPart(m);
  const attachments = [...shown.attachments.values()].map((a) => ({
    id: a.id,
    name: a.name,
    size: a.size,
    contentType: a.contentType ?? null,
    width: a.width ?? null,
    height: a.height ?? null,
    url: a.url,
    description: a.description ?? null,
  }));
  const ids = new Set(attachments.map((a) => a.id));
  return {
    id: m.id,
    channelId: m.channelId,
    kind: isChatType(m.type) ? 'message' : 'system',
    authorId: m.author.id,
    authorName: m.member?.displayName ?? m.author.displayName,
    authorBot: m.author.bot,
    // The answer of a bot to a command has the application as its "webhook": a normal message of the bot.
    webhookId: m.webhookId && m.webhookId !== m.applicationId ? m.webhookId : null,
    content: shown.content,
    createdAt: m.createdAt,
    editedAt: m.editedAt ?? null,
    replyToId: m.type === MessageType.Reply ? (m.reference?.messageId ?? null) : null,
    // A forward repeats the words of someone else: its mentions ping and flag nobody in the portal.
    mentionedUserIds: shown.forwarded ? [] : [...m.mentions.users.keys()],
    attachments,
    embeds: shown.embeds.map((e) =>
      toChatEmbed(
        {
          title: e.title,
          description: e.description,
          url: e.url,
          color: e.color,
          fields: e.fields,
          footer: e.footer?.text ?? null,
          imageUrl: e.image?.url ?? null,
        },
        ids,
      ),
    ),
    reactions: [...m.reactions.cache.values()].map((r) => ({
      emoji: { id: r.emoji.id, name: r.emoji.name ?? '', animated: r.emoji.animated ?? false },
      count: r.count,
    })),
    forwarded: shown.forwarded,
  };
}

/** The same from the API form: the answer of a webhook, which is not a Message of discord.js. */
export function chatMessageFromApi(raw: APIMessage): DiscordChatMessage {
  // A forward shows the original of its first snapshot.
  const original =
    raw.message_reference?.type === MessageReferenceType.Forward
      ? raw.message_snapshots?.[0]?.message
      : undefined;
  const shown = original ?? raw;
  const attachments = shown.attachments.map((a) => ({
    id: a.id,
    name: a.filename,
    size: a.size,
    contentType: a.content_type ?? null,
    width: a.width ?? null,
    height: a.height ?? null,
    url: a.url,
    description: a.description ?? null,
  }));
  const ids = new Set(attachments.map((a) => a.id));
  const webhookId = raw.webhook_id && raw.webhook_id !== raw.application_id ? raw.webhook_id : null;
  return {
    id: raw.id,
    channelId: raw.channel_id,
    kind: isChatType(raw.type) ? 'message' : 'system',
    authorId: raw.author.id,
    authorName: webhookId === null ? (raw.author.global_name ?? raw.author.username) : raw.author.username,
    authorBot: raw.author.bot ?? false,
    webhookId,
    content: shown.content,
    createdAt: new Date(raw.timestamp),
    editedAt: raw.edited_timestamp ? new Date(raw.edited_timestamp) : null,
    replyToId: raw.type === MessageType.Reply ? (raw.message_reference?.message_id ?? null) : null,
    mentionedUserIds: original ? [] : raw.mentions.map((u) => u.id),
    attachments,
    embeds: shown.embeds.map((e) => toChatEmbed(fromApiEmbed(e), ids)),
    reactions: (raw.reactions ?? []).map((r) => ({
      emoji: { id: r.emoji.id, name: r.emoji.name ?? '', animated: r.emoji.animated ?? false },
      count: r.count,
    })),
    forwarded: original !== undefined,
  };
}
