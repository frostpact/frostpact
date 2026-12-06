import { DiscordAPIError, SnowflakeUtil } from 'discord.js';
import { BOT_GUILD_PERMISSIONS } from '../../src/core/botPermissions.ts';
import {
  ChannelGoneError,
  ThreadArchivedError,
  ThreadLockedError,
  TooManyWebhooksError,
  WebhookGoneError,
} from '../../src/core/gateway/errors.ts';
import {
  assertDiscordUserId,
  assertNoIdentityInWebhook,
  guardPayload,
  neutralizeIdentityTokens,
} from '../../src/core/gateway/userIds.ts';
import type {
  ChannelInfo,
  ChannelMessage,
  ChatAttachment,
  ChatEmbed,
  ChatReaction,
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
  MemberInfo,
  MessagePayloadLike,
  PermissionView,
  PostChanges,
  PostInfo,
  ResolvedOverwrite,
  SnapshotChannel,
  SnapshotRole,
  WebhookFile,
  WebhookPayload,
  WebhookRef,
} from '../../src/core/gateway/types.ts';

/** A forum post: a thread, so not one of `channels` (Discord lists threads apart from channels too). */
export interface FakePost {
  id: string;
  forumId: string;
  /** The title. */
  name: string;
  tagIds: string[];
  locked: boolean;
  archived: boolean;
  pinned: boolean;
  ownerId: string | null;
  createdAt: Date;
  archivedAt: Date | null;
}

/** What a test sets of a forum beyond its tags; `emojis`: the emoji of each tag, by tag id. */
export type FakeForumSettings = Partial<Omit<ForumInfo, 'type' | 'tags'>> & {
  emojis?: Record<string, string>;
};

export interface FakeMember {
  id: string;
  roleIds: Set<string>;
  bot: boolean;
  displayName: string;
  nickname: string | null;
  owner: boolean;
  dmOpen: boolean;
  username: string;
  administrator: boolean;
  timeoutUntil: Date | null;
}

export interface FakeMemberOptions {
  roleIds?: string[];
  bot?: boolean;
  displayName?: string;
  nickname?: string | null;
  owner?: boolean;
  dmOpen?: boolean;
  /** Default: the id. */
  username?: string;
  /** The Administrator permission; the owner has it anyway. */
  administrator?: boolean;
  /** Timeout on Discord; default none. */
  timeoutUntil?: Date | null;
}

export interface FakeMessage {
  channelId: string;
  payload: MessagePayloadLike;
  /** The bot, unless a test wrote the message with userMessage(). */
  authorId: string;
  at: Date;
  /** File names. */
  attachments: string[];
  /** The message this one replies to. */
  replyTo?: string;
  /** The webhook that wrote it (the author is then the webhook). */
  webhookId?: string;
  /** The name of the webhook for this message. */
  username?: string;
  editedAt?: Date;
  kind?: 'message' | 'system';
  /** Forwarded on Discord: the text and the files are those of the original. */
  forwarded?: boolean;
  chat?: {
    attachments: ChatAttachment[];
    embeds: ChatEmbed[];
    reactions: ChatReaction[];
    mentions: string[];
  };
}

export class FakeGateway implements GuildGateway {
  readonly roles = new Map<string, SnapshotRole>();
  readonly channels = new Map<string, SnapshotChannel>();
  readonly messages = new Map<string, FakeMessage>();
  readonly members = new Map<string, FakeMember>();
  readonly posts = new Map<string, FakePost>();
  readonly dms: { userId: string; payload: MessagePayloadLike }[] = [];
  readonly webhooks = new Map<string, { channelId: string; token: string; name: string; avatar: boolean }>();
  /** The channels that are announcement channels (they are `text` in `channels`). */
  readonly announcements = new Set<string>();
  /** The channels that are media channels (they are `forum` in `channels`). */
  readonly media = new Set<string>();
  /** The settings of the forums beyond their tags (forumInfo). */
  readonly forumSettings = new Map<string, FakeForumSettings>();
  /** The ids of the posts read with `fresh: true` (from Discord, not from the cache). */
  readonly freshPostReads: string[] = [];
  /** The posts the bot joined. */
  readonly joined = new Set<string>();
  /** The archived posts a page of listArchivedPosts holds at most (Discord: 100; a test makes it smaller). */
  archivedPage = 100;
  /** The bytes of the files a webhook sent, by message id. */
  readonly webhookFiles = new Map<string, WebhookFile[]>();
  /** The next executions of a webhook fail with this many simulated errors. */
  failWebhookTimes = 0;
  /** The failures of failWebhookTimes come after this wait, as a slow Discord does. */
  failWebhookDelayMs = 0;
  /** The next executions of a webhook in a thread are refused as archived (50083) this many times. */
  archivedRefusals = 0;
  everyoneRoleId = 'everyone';
  botUserId = 'bot';
  botTopRolePosition = 10;
  /** The permissions the bot is invited with. */
  botPermissions = BOT_GUILD_PERMISSIONS.reduce((bits, bit) => bits | bit, 0n);
  /** The Community feature, which forum channels need. */
  community = true;
  /** The next call to this method throws once. */
  failOn: keyof GuildGateway | null = null;
  /** The time stamped on new messages: tests about message times set it. */
  now: () => Date = () => new Date();
  private seq = 1000;

  constructor() {
    this.roles.set('everyone', {
      id: 'everyone',
      name: '@everyone',
      position: 0,
      managed: false,
      permissions: 0n,
    });
    this.roles.set('bot-role', {
      id: 'bot-role',
      name: 'Test Bot',
      position: 10,
      managed: true,
      permissions: this.botPermissions,
    });
  }

  async identity(): Promise<GuildIdentity> {
    return { everyoneRoleId: this.everyoneRoleId, botUserId: this.botUserId };
  }

  async snapshot(): Promise<GuildSnapshot> {
    return {
      everyoneRoleId: this.everyoneRoleId,
      botUserId: this.botUserId,
      botTopRolePosition: this.botTopRolePosition,
      botPermissions: this.botPermissions,
      community: this.community,
      roles: new Map([...this.roles].map(([k, v]) => [k, { ...v }])),
      channels: new Map([...this.channels].map(([k, v]) => [k, structuredClone(v)])),
    };
  }

  async createRole(name: string, permissions: bigint): Promise<string> {
    this.maybeFail('createRole');
    this.mustBeGivable(permissions);
    const id = this.nextId();
    // Like Discord: a new role sits at the bottom, just above @everyone.
    this.roles.set(id, { id, name, position: 1, managed: false, permissions });
    return id;
  }

  async setRolePermissions(roleId: string, permissions: bigint): Promise<void> {
    this.maybeFail('setRolePermissions');
    const role = this.roles.get(roleId);
    if (!role) throw new Error(`Unknown role ${roleId}`);
    this.mustBeGivable(permissions);
    role.permissions = permissions;
  }

  async createCategory(name: string, overwrites: ResolvedOverwrite[]): Promise<string> {
    for (const o of overwrites) if (o.type === 'member') assertDiscordUserId(o.id, 'createCategory');
    this.maybeFail('createCategory');
    const id = this.nextId();
    this.channels.set(id, { id, name, type: 'category', parentId: null, overwrites: copy(overwrites) });
    return id;
  }

  async createChannel(input: CreateChannelInput): Promise<string> {
    for (const o of input.overwrites ?? [])
      if (o.type === 'member') assertDiscordUserId(o.id, 'createChannel');
    this.maybeFail('createChannel');
    const parent = this.must(input.parentId);
    if (input.type === 'forum' && !this.community)
      throw new Error('Forum channels need the Community feature');
    const id = this.nextId();
    this.channels.set(id, {
      id,
      name: input.name,
      type: input.type,
      parentId: input.parentId,
      overwrites: copy(input.overwrites ?? parent.overwrites),
      ...(input.type === 'forum' ? { tags: [] } : {}),
    });
    return id;
  }

  async allowMember(channelId: string, userId: string, allow: bigint): Promise<void> {
    assertDiscordUserId(userId, 'allowMember');
    this.maybeFail('allowMember');
    const channel = this.must(channelId);
    const existing = channel.overwrites.find((o) => o.type === 'member' && o.id === userId);
    if (!existing) {
      channel.overwrites.push({ id: userId, type: 'member', allow, deny: 0n });
      return;
    }
    existing.allow |= allow;
    existing.deny &= ~allow;
  }

  async setOverwrites(channelId: string, overwrites: ResolvedOverwrite[]): Promise<void> {
    for (const o of overwrites) if (o.type === 'member') assertDiscordUserId(o.id, 'setOverwrites');
    this.maybeFail('setOverwrites');
    this.must(channelId).overwrites = copy(overwrites);
  }

  async lockPermissions(channelId: string): Promise<void> {
    const channel = this.must(channelId);
    if (!channel.parentId) throw new Error(`Channel ${channelId} has no category`);
    channel.overwrites = copy(this.must(channel.parentId).overwrites);
  }

  async renameChannel(channelId: string, name: string): Promise<void> {
    this.must(channelId).name = name;
  }

  async moveChannel(channelId: string, parentId: string, lockPermissions: boolean): Promise<void> {
    this.must(parentId);
    this.must(channelId).parentId = parentId;
    if (lockPermissions) await this.lockPermissions(channelId);
  }

  async deleteChannel(channelId: string): Promise<void> {
    this.maybeFail('deleteChannel');
    this.must(channelId);
    this.channels.delete(channelId);
  }

  async getChannel(channelId: string): Promise<ChannelInfo | null> {
    const c = this.channels.get(channelId);
    return c ? { id: c.id, name: c.name, type: c.type, parentId: c.parentId } : null;
  }

  async countChildren(categoryId: string): Promise<number> {
    return [...this.channels.values()].filter((c) => c.parentId === categoryId).length;
  }

  async sendMessage(channelId: string, payload: MessagePayloadLike): Promise<string> {
    const safe = guardPayload(payload, 'sendMessage');
    this.maybeFail('sendMessage');
    this.mustWritable(channelId);
    const id = this.nextMessageId();
    const attachments = (safe.files ?? []).map((f) => f.name ?? 'file');
    this.messages.set(id, {
      channelId,
      payload: safe,
      authorId: this.botUserId,
      at: this.now(),
      attachments,
    });
    return id;
  }

  async replyTo(channelId: string, messageId: string, payload: MessagePayloadLike): Promise<string> {
    const safe = guardPayload(payload, 'replyTo');
    this.maybeFail('replyTo');
    if (this.messages.get(messageId)?.channelId !== channelId)
      throw new Error(`Unknown message ${messageId}`);
    this.mustWritable(channelId);
    const id = this.nextMessageId();
    const attachments = (safe.files ?? []).map((f) => f.name ?? 'file');
    this.messages.set(id, {
      channelId,
      payload: safe,
      authorId: this.botUserId,
      at: this.now(),
      attachments,
      replyTo: messageId,
    });
    return id;
  }

  async editMessage(channelId: string, messageId: string, payload: MessagePayloadLike): Promise<boolean> {
    const safe = guardPayload(payload, 'editMessage');
    this.maybeFail('editMessage');
    const m = this.messages.get(messageId);
    if (!m || m.channelId !== channelId) return false;
    this.mustWritable(channelId);
    m.payload = safe;
    return true;
  }

  async messageExists(channelId: string, messageId: string): Promise<boolean> {
    return this.messages.get(messageId)?.channelId === channelId;
  }

  async deleteMessage(channelId: string, messageId: string): Promise<boolean> {
    this.maybeFail('deleteMessage');
    const m = this.messages.get(messageId);
    if (!m || m.channelId !== channelId) return false;
    this.messages.delete(messageId);
    return true;
  }

  async fetchMessages(channelId: string, max: number): Promise<FetchedMessages> {
    this.maybeFail('fetchMessages');
    this.must(channelId);
    const all = [...this.messages].filter(([, m]) => m.channelId === channelId);
    return {
      messages: all.slice(0, max).map(([id, m]) => this.readBack(id, m)),
      truncated: all.length > max,
    };
  }

  async lastMessageAt(channelId: string): Promise<Date | null> {
    if (!this.channels.has(channelId)) return null;
    return [...this.messages.values()].filter((m) => m.channelId === channelId).at(-1)?.at ?? null;
  }

  /** How many times getMember (a request to Discord when the cache has no member) was called. */
  memberReads = 0;

  cachedMember(userId: string): MemberInfo | null {
    const m = this.members.get(userId);
    return m ? memberInfo(m) : null;
  }

  cachedMembers(): MemberInfo[] {
    return [...this.members.values()].map(memberInfo);
  }

  async getMember(userId: string): Promise<MemberInfo | null> {
    this.memberReads++;
    assertDiscordUserId(userId, 'getMember');
    this.maybeFail('getMember');
    const m = this.members.get(userId);
    return m ? memberInfo(m) : null;
  }

  async listMembers(): Promise<MemberInfo[]> {
    this.maybeFail('listMembers');
    return [...this.members.values()].map(memberInfo);
  }

  async addRoles(userId: string, roleIds: readonly string[]): Promise<void> {
    assertDiscordUserId(userId, 'addRoles');
    this.maybeFail('addRoles');
    const m = this.mustMember(userId);
    for (const id of roleIds) {
      if (!this.roles.has(id)) throw new Error(`Unknown role ${id}`);
      m.roleIds.add(id);
    }
  }

  async removeRoles(userId: string, roleIds: readonly string[]): Promise<void> {
    assertDiscordUserId(userId, 'removeRoles');
    this.maybeFail('removeRoles');
    const m = this.mustMember(userId);
    for (const id of roleIds) m.roleIds.delete(id);
  }

  async setNickname(userId: string, nickname: string | null): Promise<boolean> {
    assertDiscordUserId(userId, 'setNickname');
    const m = this.mustMember(userId);
    if (m.owner) return false;
    m.nickname = nickname;
    return true;
  }

  async sendDm(userId: string, payload: MessagePayloadLike): Promise<boolean> {
    assertDiscordUserId(userId, 'sendDm');
    const safe = guardPayload(payload, 'sendDm', 'typed');
    this.maybeFail('sendDm');
    if (!this.members.get(userId)?.dmOpen) return false;
    this.dms.push({ userId, payload: safe });
    return true;
  }

  async forumTags(forumId: string): Promise<ForumTag[] | null> {
    const c = this.channels.get(forumId);
    return c?.type === 'forum' ? (c.tags ?? []).map((t) => ({ ...t })) : null;
  }

  async setForumTags(forumId: string, tags: ForumTagSpec[]): Promise<ForumTag[]> {
    this.maybeFail('setForumTags');
    const forum = this.mustForum(forumId);
    if (tags.length > 20) throw new Error('A forum has at most 20 tags');
    forum.tags = tags.map((t) => ({ id: t.id ?? this.nextId(), name: t.name, moderated: t.moderated }));
    return forum.tags.map((t) => ({ ...t }));
  }

  async createPost(forumId: string, input: ForumPostInput): Promise<string> {
    const message = guardPayload(input.message, 'createPost', 'typed');
    this.maybeFail('createPost');
    const forum = this.mustForum(forumId);
    const known = new Set((forum.tags ?? []).map((t) => t.id));
    if (input.tagIds.length > 5 || input.tagIds.some((t) => !known.has(t))) throw new Error('Unknown tag');
    const id = this.nextId();
    this.posts.set(id, {
      id,
      forumId,
      name: neutralizeIdentityTokens(input.name),
      tagIds: [...input.tagIds],
      locked: false,
      archived: false,
      pinned: false,
      ownerId: this.botUserId,
      createdAt: this.now(),
      archivedAt: null,
    });
    const attachments = (message.files ?? []).map((f) => f.name ?? 'file');
    // The first message of a forum post has the id of the post.
    this.messages.set(id, {
      channelId: id,
      payload: message,
      authorId: this.botUserId,
      at: this.now(),
      attachments,
    });
    return id;
  }

  async getPost(postId: string, opts?: { fresh?: boolean }): Promise<PostInfo | null> {
    if (opts?.fresh) this.freshPostReads.push(postId);
    const p = this.posts.get(postId);
    return p ? this.postInfo(p) : null;
  }

  private postInfo(p: FakePost): PostInfo {
    return {
      id: p.id,
      forumId: p.forumId,
      title: p.name,
      ownerId: p.ownerId,
      createdAt: p.createdAt,
      tagIds: [...p.tagIds],
      locked: p.locked,
      archived: p.archived,
      pinned: p.pinned,
      archivedAt: p.archivedAt,
    };
  }

  async updatePost(postId: string, changes: PostChanges): Promise<boolean> {
    this.maybeFail('updatePost');
    const p = this.posts.get(postId);
    if (!p) return false;
    // Like Discord: the edit opens the post unless it closes it; the date follows every change of the archive.
    const archived = changes.archived ?? false;
    if (archived !== p.archived) p.archivedAt = archived ? this.now() : null;
    p.archived = archived;
    if (changes.name !== undefined) p.name = neutralizeIdentityTokens(changes.name);
    if (changes.tagIds !== undefined) p.tagIds = [...changes.tagIds];
    if (changes.locked !== undefined) p.locked = changes.locked;
    if (changes.pinned !== undefined) p.pinned = changes.pinned;
    return true;
  }

  async deletePost(postId: string): Promise<boolean> {
    this.maybeFail('deletePost');
    if (!this.posts.delete(postId)) return false;
    for (const [id, m] of this.messages) if (m.channelId === postId) this.messages.delete(id);
    return true;
  }

  async listActiveThreads(): Promise<PostInfo[]> {
    this.maybeFail('listActiveThreads');
    return [...this.posts.values()]
      .filter((p) => !p.archived)
      .map((p) => ({ ...this.postInfo(p), joined: this.joined.has(p.id) }));
  }

  async listArchivedPosts(
    forumId: string,
    opts: { before?: Date; limit: number },
  ): Promise<{ posts: PostInfo[]; hasMore: boolean }> {
    this.maybeFail('listArchivedPosts');
    if (this.channels.get(forumId)?.type !== 'forum') throw new ChannelGoneError(forumId);
    const time = (p: FakePost) => p.archivedAt?.getTime() ?? 0;
    const all = [...this.posts.values()]
      .filter((p) => p.forumId === forumId && p.archived)
      .filter((p) => opts.before === undefined || time(p) < opts.before.getTime())
      .sort((a, b) => time(b) - time(a) || (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
    const limit = Math.min(opts.limit, this.archivedPage);
    return { posts: all.slice(0, limit).map((p) => this.postInfo(p)), hasMore: all.length > limit };
  }

  async joinThread(threadId: string): Promise<void> {
    this.maybeFail('joinThread');
    const p = this.posts.get(threadId);
    if (!p) throw new ChannelGoneError(threadId);
    if (p.archived) throw new ThreadArchivedError(threadId);
    this.joined.add(threadId);
  }

  forumInfo(forumId: string): ForumInfo | null {
    const c = this.channels.get(forumId);
    if (c?.type !== 'forum') return null;
    const s = this.forumSettings.get(forumId) ?? {};
    const media = this.media.has(forumId);
    return {
      type: media ? 'media' : 'forum',
      guidelines: s.guidelines ?? null,
      tags: (c.tags ?? []).map((t) => ({ ...t, emoji: s.emojis?.[t.id] ?? null })),
      requireTag: s.requireTag ?? false,
      postSlowmode: s.postSlowmode ?? 0,
      replySlowmode: s.replySlowmode ?? 0,
      sortOrder: s.sortOrder ?? null,
      layout: media ? null : (s.layout ?? null),
    };
  }

  async permissionView(): Promise<PermissionView> {
    this.maybeFail('permissionView');
    // Like discord.js: the position is the index among the channels of the same category (or the top level).
    const siblings = new Map<string | null, string[]>();
    for (const c of this.channels.values())
      siblings.set(c.parentId, [...(siblings.get(c.parentId) ?? []), c.id]);
    return {
      everyoneRoleId: this.everyoneRoleId,
      roles: new Map([...this.roles].map(([k, r]) => [k, { name: r.name, permissions: r.permissions }])),
      channels: new Map(
        [...this.channels.values()].map((c) => [
          c.id,
          {
            id: c.id,
            name: c.name,
            type: this.announcements.has(c.id)
              ? ('announcement' as const)
              : this.media.has(c.id)
                ? ('media' as const)
                : c.type,
            parentId: c.parentId,
            position: siblings.get(c.parentId)?.indexOf(c.id) ?? 0,
            overwrites: copy(c.overwrites),
          },
        ]),
      ),
      bot: { id: this.botUserId, roleIds: ['bot-role'], administrator: false },
    };
  }

  async latestMessages(channelId: string, count: number): Promise<DiscordChatMessage[]> {
    this.maybeFail('latestMessages');
    this.mustReadable(channelId);
    // Like Discord, which refuses a limit under 1: nothing is asked for, nothing comes back.
    if (count <= 0) return [];
    return this.chatMessagesIn(channelId).slice(-Math.min(count, 100));
  }

  async messagesAfter(
    channelId: string,
    afterId: string,
    max: number,
  ): Promise<{ messages: DiscordChatMessage[]; truncated: boolean }> {
    this.maybeFail('messagesAfter');
    this.mustReadable(channelId);
    const after = this.chatMessagesIn(channelId).filter((m) => BigInt(m.id) > BigInt(afterId));
    return { messages: after.slice(Math.max(0, after.length - max)), truncated: after.length > max };
  }

  async chatMessage(channelId: string, messageId: string): Promise<DiscordChatMessage | null> {
    this.maybeFail('chatMessage');
    // Like the real gateway, an unknown channel or post reads as no message.
    if (!this.posts.has(channelId) && !this.channels.has(channelId)) return null;
    const m = this.messages.get(messageId);
    return m && m.channelId === channelId ? this.chatOf(messageId) : null;
  }

  async createWebhook(channelId: string, name: string, avatar: Uint8Array | null): Promise<WebhookRef> {
    assertNoIdentityInWebhook({ username: name }, 'createWebhook');
    this.maybeFail('createWebhook');
    if (!this.channels.has(channelId)) throw new ChannelGoneError(channelId);
    const inChannel = [...this.webhooks.values()].filter((w) => w.channelId === channelId).length;
    if (inChannel >= 15) throw new TooManyWebhooksError(channelId);
    const id = this.nextId();
    const token = `token-${id}`;
    this.webhooks.set(id, { channelId, token, name, avatar: avatar !== null });
    return { id, token };
  }

  async deleteWebhook(webhookId: string): Promise<boolean> {
    this.maybeFail('deleteWebhook');
    return this.webhooks.delete(webhookId);
  }

  async executeWebhook(hook: WebhookRef, payload: WebhookPayload): Promise<DiscordChatMessage> {
    assertNoIdentityInWebhook(payload, 'executeWebhook');
    this.maybeFail('executeWebhook');
    if (this.failWebhookTimes > 0) {
      this.failWebhookTimes--;
      if (this.failWebhookDelayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, this.failWebhookDelayMs));
      throw new Error('simulated webhook failure');
    }
    const hookChannel = this.mustWebhook(hook);
    if (
      hook.threadId === undefined &&
      payload.post !== undefined &&
      this.channels.get(hookChannel)?.type === 'forum'
    ) {
      return this.webhookPost(hook, hookChannel, payload, payload.post);
    }
    // Discord: a webhook of a forum writes only into a post (220001, "Webhooks posted to forum channels must have a thread_id").
    if (hook.threadId === undefined && this.channels.get(hookChannel)?.type === 'forum') {
      throw new DiscordAPIError(
        { code: 220001, message: 'Webhooks posted to forum channels must have a thread_id or thread_name' },
        220001,
        400,
        'POST',
        'webhook',
        {},
      );
    }
    const channelId = hook.threadId === undefined ? hookChannel : this.webhookThread(hook, hookChannel);
    const id = this.nextMessageId();
    this.messages.set(id, {
      channelId,
      payload: { content: payload.content, allowedMentions: payload.allowedMentions },
      authorId: hook.id,
      at: this.now(),
      attachments: payload.files.map((f) => f.name),
      webhookId: hook.id,
      username: payload.username,
    });
    if (payload.files.length > 0)
      this.webhookFiles.set(
        id,
        payload.files.map((f) => ({ ...f })),
      );
    return this.chatOf(id);
  }

  async editWebhookMessage(
    hook: WebhookRef,
    messageId: string,
    payload: Pick<WebhookPayload, 'content' | 'allowedMentions'>,
  ): Promise<DiscordChatMessage | null> {
    assertNoIdentityInWebhook(payload, 'editWebhookMessage');
    this.maybeFail('editWebhookMessage');
    const channelId = this.mustWebhook(hook);
    // Discord refuses an edit in a locked post and in an archived one (the edit does not open it again).
    const post = this.postOfWebhook(hook, channelId, 'PATCH');
    if (post?.locked) throw new ThreadLockedError(post.id);
    if (post?.archived) throw new ThreadArchivedError(post.id);
    const m = this.messages.get(messageId);
    if (!m || m.webhookId !== hook.id || m.channelId !== (hook.threadId ?? channelId)) return null;
    m.payload = { content: payload.content, allowedMentions: payload.allowedMentions };
    m.editedAt = this.now();
    return this.chatOf(messageId);
  }

  async deleteWebhookMessage(hook: WebhookRef, messageId: string): Promise<boolean> {
    this.maybeFail('deleteWebhookMessage');
    const channelId = this.mustWebhook(hook);
    // Discord lets a webhook delete in a locked post that is active; archived and locked it refuses.
    const post = this.postOfWebhook(hook, channelId, 'DELETE');
    if (post?.locked && post.archived) throw new ThreadLockedError(post.id);
    const m = this.messages.get(messageId);
    if (!m || m.webhookId !== hook.id || m.channelId !== (hook.threadId ?? channelId)) return false;
    this.messages.delete(messageId);
    this.webhookFiles.delete(messageId);
    return true;
  }

  /** Test helper: a user in the server. */
  addMember(id: string, opts: FakeMemberOptions = {}): FakeMember {
    const member: FakeMember = {
      id,
      roleIds: new Set(opts.roleIds ?? []),
      bot: opts.bot ?? false,
      displayName: opts.displayName ?? id,
      nickname: opts.nickname ?? null,
      owner: opts.owner ?? false,
      dmOpen: opts.dmOpen ?? true,
      username: opts.username ?? id,
      administrator: opts.administrator ?? false,
      timeoutUntil: opts.timeoutUntil ?? null,
    };
    this.members.set(id, member);
    return member;
  }

  /** Test helper: a message written by a user, with the names of its attachments. */
  userMessage(channelId: string, userId: string, content: string, attachments: string[] = []): string {
    this.must(channelId);
    const id = this.nextMessageId();
    this.messages.set(id, {
      channelId,
      payload: { content, allowedMentions: { parse: [] } },
      authorId: userId,
      at: this.now(),
      attachments,
    });
    return id;
  }

  /**
   * Test helper: a message of the chat, written by a user or (with `webhookId`) by a webhook, in a channel or in a post;
   * returns its id.
   */
  addChatMessage(
    channelId: string,
    authorId: string,
    content: string,
    opts: Partial<
      Pick<FakeMessage, 'webhookId' | 'username' | 'kind' | 'replyTo' | 'chat' | 'forwarded'>
    > = {},
  ): string {
    this.mustWritable(channelId);
    const id = this.nextMessageId();
    this.messages.set(id, {
      channelId,
      payload: { content, allowedMentions: { parse: [] } },
      authorId,
      at: this.now(),
      attachments: (opts.chat?.attachments ?? []).map((a) => a.name),
      ...opts,
    });
    return id;
  }

  /**
   * Test helper: a post a user makes on Discord, its first message with the id of the post (as Discord does), at
   * `now`. Archived, pinned or locked as asked; an archived one at `archivedAt`, else at `now`.
   */
  addForumPost(
    forumId: string,
    opts: {
      ownerId: string;
      title: string;
      content?: string;
      tagIds?: string[];
      pinned?: boolean;
      locked?: boolean;
      archived?: boolean;
      archivedAt?: Date;
      chat?: FakeMessage['chat'];
    },
  ): string {
    this.mustForum(forumId);
    const id = this.nextMessageId();
    const at = this.now();
    const archived = opts.archived ?? false;
    this.posts.set(id, {
      id,
      forumId,
      name: neutralizeIdentityTokens(opts.title),
      tagIds: [...(opts.tagIds ?? [])],
      locked: opts.locked ?? false,
      archived,
      pinned: opts.pinned ?? false,
      ownerId: opts.ownerId,
      createdAt: at,
      archivedAt: archived ? (opts.archivedAt ?? at) : null,
    });
    this.messages.set(id, {
      channelId: id,
      payload: { content: opts.content ?? '', allowedMentions: { parse: [] } },
      authorId: opts.ownerId,
      at,
      attachments: (opts.chat?.attachments ?? []).map((a) => a.name),
      ...(opts.chat ? { chat: opts.chat } : {}),
    });
    return id;
  }

  /** Test helper: Discord archives a post (after days without messages, or closed by hand). */
  archivePost(postId: string, at: Date = this.now()): void {
    const p = this.posts.get(postId);
    if (!p) throw new Error(`Unknown post ${postId}`);
    p.archived = true;
    p.archivedAt = at;
  }

  /** A message as `chatMessage` reads it. */
  chatOf(id: string): DiscordChatMessage {
    const m = this.messages.get(id);
    if (!m) throw new Error(`Unknown message ${id}`);
    const member = this.members.get(m.authorId);
    const hook = m.webhookId !== undefined;
    const bot = m.authorId === this.botUserId;
    return {
      id,
      channelId: m.channelId,
      kind: m.kind ?? 'message',
      authorId: m.authorId,
      authorName: hook
        ? (m.username ?? 'Webhook')
        : bot
          ? 'Test Bot'
          : (member?.nickname ?? member?.displayName ?? m.authorId),
      authorBot: hook || bot || (member?.bot ?? false),
      webhookId: m.webhookId ?? null,
      content: m.payload.content ?? '',
      createdAt: m.at,
      editedAt: m.editedAt ?? null,
      replyToId: m.replyTo ?? null,
      mentionedUserIds: m.forwarded ? [] : [...(m.chat?.mentions ?? [])],
      attachments:
        m.chat?.attachments.map((a) => ({ ...a })) ??
        m.attachments.map((name, i) => ({
          id: `${id}-${i}`,
          name,
          size: this.webhookFiles.get(id)?.[i]?.data.byteLength ?? 0,
          contentType: null,
          width: null,
          height: null,
          url: `https://cdn.discordapp.com/attachments/${m.channelId}/${id}-${i}/${name}`,
          description: null,
        })),
      embeds: m.chat?.embeds.map((e) => structuredClone(e)) ?? [],
      reactions: m.chat?.reactions.map((r) => structuredClone(r)) ?? [],
      forwarded: m.forwarded ?? false,
    };
  }

  private chatMessagesIn(channelId: string): DiscordChatMessage[] {
    return [...this.messages]
      .filter(([, m]) => m.channelId === channelId)
      .sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1))
      .map(([id]) => this.chatOf(id));
  }

  /** The channel of a webhook that exists with this token, else WebhookGoneError. */
  private mustWebhook(hook: WebhookRef): string {
    const w = this.webhooks.get(hook.id);
    if (!w || w.token !== hook.token || !this.channels.has(w.channelId)) throw new WebhookGoneError(hook.id);
    return w.channelId;
  }

  /**
   * The post named by the `thread_id` of a webhook call, undefined without one. A post that is not there (deleted, or
   * of another forum) is an Unknown Channel (10003, 404) for a send, an edit and a delete alike, which the real gateway
   * passes on as it is: a refusal, not a failure to try again.
   */
  private postOfWebhook(
    hook: WebhookRef,
    forumId: string,
    method: 'POST' | 'PATCH' | 'DELETE',
  ): FakePost | undefined {
    if (hook.threadId === undefined) return undefined;
    const post = this.posts.get(hook.threadId);
    if (!post || post.forumId !== forumId) {
      throw new DiscordAPIError(
        { code: 10003, message: 'Unknown Channel' },
        10003,
        404,
        method,
        'webhook',
        {},
      );
    }
    return post;
  }

  /**
   * A post a webhook makes in a forum (thread_name), as Discord: its first message has the id of the post, the owner is
   * the webhook. Refused: a tag the forum does not have or a moderated one (a webhook does not manage threads), more than
   * 5 tags, no tag in a forum that requires one.
   */
  private webhookPost(
    hook: WebhookRef,
    forumId: string,
    payload: WebhookPayload,
    post: { title: string; tagIds: string[] },
  ): DiscordChatMessage {
    const forum = this.mustForum(forumId);
    const tags = new Map((forum.tags ?? []).map((t) => [t.id, t]));
    const refuse = (code: number, message: string) =>
      new DiscordAPIError({ code, message }, code, 400, 'POST', 'webhook', {});
    if (post.tagIds.length > 5 || post.tagIds.some((id) => tags.get(id)?.moderated !== false)) {
      throw refuse(50035, 'Invalid Form Body');
    }
    if (post.tagIds.length === 0 && this.forumSettings.get(forumId)?.requireTag === true) {
      throw refuse(40067, 'A tag is required to create a forum post in this channel');
    }
    const id = this.nextMessageId();
    const at = this.now();
    this.posts.set(id, {
      id,
      forumId,
      name: neutralizeIdentityTokens(post.title),
      tagIds: [...post.tagIds],
      locked: false,
      archived: false,
      pinned: false,
      ownerId: hook.id,
      createdAt: at,
      archivedAt: null,
    });
    this.messages.set(id, {
      channelId: id,
      payload: { content: payload.content, allowedMentions: payload.allowedMentions },
      authorId: hook.id,
      at,
      attachments: payload.files.map((f) => f.name),
      webhookId: hook.id,
      username: payload.username,
    });
    if (payload.files.length > 0)
      this.webhookFiles.set(
        id,
        payload.files.map((f) => ({ ...f })),
      );
    return this.chatOf(id);
  }

  /** The post of a webhook of a forum, as Discord does: a locked one refuses, an archived one opens again (`thread_id`). */
  private webhookThread(hook: WebhookRef, forumId: string): string {
    const post = this.postOfWebhook(hook, forumId, 'POST');
    if (!post) throw new Error('a webhook of a forum writes only with a thread_id');
    if (post.locked) throw new ThreadLockedError(post.id);
    if (this.archivedRefusals > 0) {
      this.archivedRefusals--;
      throw new ThreadArchivedError(post.id);
    }
    post.archived = false;
    post.archivedAt = null;
    return post.id;
  }

  /** A channel or a post: a thread reads like a channel. */
  private mustReadable(id: string): void {
    if (!this.posts.has(id)) this.must(id);
  }

  /** Test helper: messages posted in a channel, oldest first. */
  messagesIn(channelId: string): MessagePayloadLike[] {
    return [...this.messages.values()].filter((m) => m.channelId === channelId).map((m) => m.payload);
  }

  /** What Discord gives back when the bot reads a message. */
  private readBack(id: string, m: FakeMessage): ChannelMessage {
    const bot = m.authorId === this.botUserId;
    const member = this.members.get(m.authorId);
    return {
      id,
      authorId: m.authorId,
      authorName:
        m.webhookId !== undefined
          ? (m.username ?? 'Webhook')
          : bot
            ? 'Test Bot'
            : (member?.nickname ?? member?.displayName ?? m.authorId),
      authorBot: m.webhookId !== undefined || bot || (member?.bot ?? false),
      createdAt: m.at,
      content: m.payload.content ?? '',
      attachments: [...m.attachments],
      embeds: (m.payload.embeds ?? []).map((e) => {
        const json = e.toJSON();
        return {
          title: json.title ?? null,
          description: json.description ?? null,
          fields: (json.fields ?? []).map((f) => ({ name: f.name, value: f.value })),
        };
      }),
    };
  }

  private mustMember(userId: string): FakeMember {
    const m = this.members.get(userId);
    if (!m) throw new Error(`Member ${userId} not found`);
    return m;
  }

  /** Like Discord: the bot gives a role only permissions it has itself. */
  private mustBeGivable(permissions: bigint): void {
    if ((permissions & ~this.botPermissions) !== 0n) throw new Error('Missing Permissions');
  }

  /** Message ids are snowflakes of the clock of the fake, always rising like Discord's (what a recovery after a restart compares). */
  private lastMessageId = 0n;
  private nextMessageId(): string {
    const candidate = BigInt(
      SnowflakeUtil.generate({ timestamp: this.now(), increment: BigInt(this.seq++ % 4096) }),
    );
    this.lastMessageId = candidate > this.lastMessageId ? candidate : this.lastMessageId + 1n;
    return this.lastMessageId.toString();
  }

  private nextId(): string {
    return String(this.seq++);
  }

  private mustForum(forumId: string): SnapshotChannel {
    const c = this.must(forumId);
    if (c.type !== 'forum') throw new Error(`Channel ${forumId} is not a forum`);
    return c;
  }

  /** A channel or a post; like the real gateway, writing in an archived post unarchives it. */
  private mustWritable(id: string): void {
    const post = this.posts.get(id);
    if (post) {
      post.archived = false;
      post.archivedAt = null;
      return;
    }
    this.must(id);
  }

  private must(channelId: string): SnapshotChannel {
    const c = this.channels.get(channelId);
    if (!c) throw new Error(`Unknown channel ${channelId}`);
    return c;
  }

  private maybeFail(method: keyof GuildGateway): void {
    if (this.failOn === method) {
      this.failOn = null;
      throw new Error(`simulated ${method} failure`);
    }
  }
}

function copy(overwrites: readonly ResolvedOverwrite[]): ResolvedOverwrite[] {
  return overwrites.map((o) => ({ ...o }));
}

function memberInfo(m: FakeMember): MemberInfo {
  return {
    id: m.id,
    roleIds: [...m.roleIds],
    bot: m.bot,
    displayName: m.nickname ?? m.displayName,
    username: m.username,
    administrator: m.administrator || m.owner,
    timeoutUntil: m.timeoutUntil,
  };
}
