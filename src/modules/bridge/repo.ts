import { and, asc, desc, eq, gt, inArray, isNull, lt, max, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import {
  bridgeMessages,
  forumPosts,
  identities,
  managedObjects,
  mediaCache,
  members,
  playerAccounts,
  portalChannelMutes,
  portalChannels,
  portalFollows,
  portalReads,
  portalSilences,
  suggestions,
  ticketParticipants,
  tickets,
} from '../../core/db/schema.ts';
import type { ChatAttachment, ChatEmbed, ChatReaction } from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { Rank } from '../../core/permissions.ts';
import { FollowRepo } from './follows.ts';
import { ForumPostRepo } from './forumPosts.ts';

export interface PortalChannelRow {
  channelId: string;
  kind: 'linked' | 'ticket' | 'suggestion' | 'forum';
  parentId: string | null;
  webhookId: string;
  webhookTokenEnc: string;
  linkedBy: IdentityId | null;
  linkedAt: Date;
  lastMessageId: string | null;
}

export interface BridgeMessageRow {
  id: number;
  channelId: string;
  discordMessageId: string | null;
  authorIdentityId: IdentityId | null;
  authorDiscordId: string | null;
  authorName: string | null;
  viaPortal: boolean;
  content: string;
  replyToId: number | null;
  embeds: ChatEmbed[];
  attachments: ChatAttachment[];
  reactions: ChatReaction[];
  mentionedIdentityIds: IdentityId[];
  status: 'sent' | 'sending' | 'failed';
  createdAt: Date;
  editedAt: Date | null;
  /** Forwarded on Discord: text, files and cards are those of the original. */
  forwarded: boolean;
}

/** A message of Discord to save; not forwarded unless said. */
export type NewDiscordMessage = Omit<BridgeMessageRow, 'id' | 'viaPortal' | 'status' | 'forwarded'> & {
  forwarded?: boolean;
};

/** The author of a message of the portal is not an approved member (any more): Delete my data may be running. */
export class NotApprovedError extends Error {
  constructor() {
    super('the author is not an approved member');
    this.name = 'NotApprovedError';
  }
}

export interface NewPortalMessage {
  /** Insert only while the author is an approved member, in the same transaction (Delete my data in flight). */
  approvedOnly?: boolean;
  channelId: string;
  authorIdentityId: IdentityId;
  content: string;
  replyToId: number | null;
  mentionedIdentityIds: readonly IdentityId[];
  createdAt: Date;
}

export interface PortalPersonRow {
  identityId: IdentityId;
  allianceId: number;
  rank: Rank;
  nickname: string;
}

export type ReactionChange =
  | { kind: 'add' | 'remove'; discordMessageId: string; emoji: ChatReaction['emoji']; count: number | null }
  | { kind: 'clearEmoji'; discordMessageId: string; emoji: ChatReaction['emoji'] }
  | { kind: 'clear'; discordMessageId: string };

export interface UnreadCount {
  unread: number;
  mentions: number;
  lastId: number | null;
}

const sameEmoji = (a: ChatReaction['emoji'], b: ChatReaction['emoji']) =>
  a.id !== null || b.id !== null ? a.id === b.id : a.name === b.name;

/** The chat tables of the portal: channels, messages, reads and mutes. */
export class BridgeRepo {
  private readonly db: Db;
  /** The posts of the linked forums (forum_posts). */
  readonly forumPosts: ForumPostRepo;
  /** Who follows a post or a forum (portal_follows). */
  readonly follows: FollowRepo;

  constructor(db: Db) {
    this.db = db;
    this.forumPosts = new ForumPostRepo(db);
    this.follows = new FollowRepo(db);
  }

  // Channels

  /**
   * The places an Admin linked: the channels of the chat and the forums (not their posts). The tickets and the
   * suggestions are read apart.
   */
  async channels(): Promise<PortalChannelRow[]> {
    return this.db
      .select()
      .from(portalChannels)
      .where(
        or(
          eq(portalChannels.kind, 'linked'),
          and(eq(portalChannels.kind, 'forum'), isNull(portalChannels.parentId)),
        ),
      )
      .orderBy(asc(portalChannels.linkedAt), asc(portalChannels.channelId));
  }

  /** Every place of the portal: the channels of the chat and of the tickets, the forum of the threads and its threads. */
  async allChannels(): Promise<PortalChannelRow[]> {
    return this.db
      .select()
      .from(portalChannels)
      .orderBy(asc(portalChannels.linkedAt), asc(portalChannels.channelId));
  }

  /**
   * The people without Discord of the tickets not closed yet, of one channel or of all: they reach the
   * channel only through ticket_participants.
   */
  async ticketPeopleWithoutDiscord(
    channelId?: string,
  ): Promise<{ channelId: string; identityId: IdentityId }[]> {
    const rows = await this.db
      .select({ channelId: tickets.channelId, identityId: ticketParticipants.identityId })
      .from(ticketParticipants)
      .innerJoin(tickets, eq(tickets.id, ticketParticipants.ticketId))
      .innerJoin(identities, eq(identities.id, ticketParticipants.identityId))
      .where(
        and(
          ne(tickets.status, 'closed'),
          isNull(identities.discordUserId),
          channelId === undefined ? undefined : eq(tickets.channelId, channelId),
        ),
      );
    return rows.flatMap((r) =>
      r.channelId === null ? [] : [{ channelId: r.channelId, identityId: r.identityId }],
    );
  }

  /** The channels of the tickets not closed yet that are not in the portal (linked at the start). */
  async unlinkedTicketChannels(): Promise<string[]> {
    const rows = await this.db
      .select({ id: tickets.channelId })
      .from(tickets)
      .leftJoin(portalChannels, eq(portalChannels.channelId, tickets.channelId))
      .where(and(ne(tickets.status, 'closed'), isNull(portalChannels.channelId)))
      .orderBy(asc(tickets.id));
    return rows.flatMap((r) => (r.id === null ? [] : [r.id]));
  }

  /** The ticket of this channel is closed: it has no place in the portal. A channel of no ticket is not. */
  async ticketClosed(channelId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ status: tickets.status })
      .from(tickets)
      .where(eq(tickets.channelId, channelId));
    return row?.status === 'closed';
  }

  /** Which of these channels a ticket has or had, whatever its status. */
  async ticketChannelIds(channelIds: readonly string[]): Promise<Set<string>> {
    if (channelIds.length === 0) return new Set();
    const rows = await this.db
      .select({ id: tickets.channelId })
      .from(tickets)
      .where(inArray(tickets.channelId, [...channelIds]));
    return new Set(rows.flatMap((r) => (r.id === null ? [] : [r.id])));
  }

  /** The category 🎫 TICKETS of /setup, where the bot makes the channel of every ticket; null before /setup. */
  async ticketsCategoryId(): Promise<string | null> {
    const [row] = await this.db
      .select({ id: managedObjects.discordId })
      .from(managedObjects)
      .where(
        and(
          eq(managedObjects.kind, 'category'),
          eq(managedObjects.key, 'tickets'),
          isNull(managedObjects.allianceId),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /** The forum #suggestions of /setup, which its own module shows in the portal; null before /setup. */
  async suggestionsForumId(): Promise<string | null> {
    const [row] = await this.db
      .select({ id: managedObjects.discordId })
      .from(managedObjects)
      .where(
        and(
          eq(managedObjects.kind, 'channel'),
          eq(managedObjects.key, 'suggestions'),
          isNull(managedObjects.allianceId),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * The post of a closed suggestion (Rejected, Done) is locked: nobody writes there from the portal. A
   * thread no suggestion holds counts as closed too: no writing where the portal cannot tell.
   */
  async threadClosed(threadId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ status: suggestions.status })
      .from(suggestions)
      .where(eq(suggestions.threadId, threadId));
    return row === undefined || row.status === 'rejected' || row.status === 'done';
  }

  async channel(channelId: string): Promise<PortalChannelRow | null> {
    const [row] = await this.db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId));
    return row ?? null;
  }

  /** False: the channel is already linked. */
  async insertChannel(row: Omit<PortalChannelRow, 'lastMessageId'>): Promise<boolean> {
    const inserted = await this.db
      .insert(portalChannels)
      .values(row)
      .onConflictDoNothing()
      .returning({ id: portalChannels.channelId });
    return inserted.length > 0;
  }

  /** Only while the row still has `previousWebhookId`; false: someone else changed or removed it first. */
  async setWebhook(
    channelId: string,
    webhookId: string,
    tokenEnc: string,
    previousWebhookId: string,
  ): Promise<boolean> {
    const rows = await this.db
      .update(portalChannels)
      .set({ webhookId, webhookTokenEnc: tokenEnc })
      .where(and(eq(portalChannels.channelId, channelId), eq(portalChannels.webhookId, previousWebhookId)))
      .returning({ id: portalChannels.channelId });
    return rows.length > 0;
  }

  /**
   * A new webhook for a channel and for the threads that write with it (a forum), each token sealed for its
   * own row, only while the channel still has `previousWebhookId`. False: someone else changed or removed it first.
   */
  async setWebhookFamily(
    ownerId: string,
    webhookId: string,
    seal: (channelId: string) => string,
    previousWebhookId: string,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      // The owner first, in its own statement, as deleteForum does: the intent is to take the forum row before the rows of
      // its posts, so the two never wait for each other in opposite orders (not covered by a test).
      const owner = await tx
        .select({ id: portalChannels.channelId })
        .from(portalChannels)
        .where(and(eq(portalChannels.channelId, ownerId), eq(portalChannels.webhookId, previousWebhookId)))
        .for('update');
      if (owner.length === 0) return false;
      const rows = await tx
        .select({ id: portalChannels.channelId })
        .from(portalChannels)
        .where(
          and(
            or(eq(portalChannels.channelId, ownerId), eq(portalChannels.parentId, ownerId)),
            eq(portalChannels.webhookId, previousWebhookId),
          ),
        )
        .for('update');
      for (const { id } of rows) {
        await tx
          .update(portalChannels)
          .set({ webhookId, webhookTokenEnc: seal(id) })
          .where(eq(portalChannels.channelId, id));
      }
      return true;
    });
  }

  /**
   * A forum leaves the portal with its posts, in one transaction: its row is locked first, so a post being linked at
   * that moment (ForumPostRepo.insert) either finished before and goes too, or finds no forum. The ids of the posts.
   */
  async deleteForum(forumId: string): Promise<string[]> {
    return this.db.transaction(async (tx) => {
      await tx
        .select({ id: portalChannels.channelId })
        .from(portalChannels)
        .where(eq(portalChannels.channelId, forumId))
        .for('update');
      const posts = await tx
        .delete(portalChannels)
        .where(eq(portalChannels.parentId, forumId))
        .returning({ id: portalChannels.channelId });
      await tx.delete(portalChannels).where(eq(portalChannels.channelId, forumId));
      return posts.map((p) => p.id);
    });
  }

  async deleteChannel(channelId: string): Promise<boolean> {
    const rows = await this.db
      .delete(portalChannels)
      .where(eq(portalChannels.channelId, channelId))
      .returning({ id: portalChannels.channelId });
    return rows.length > 0;
  }

  async advance(channelId: string, discordMessageId: string): Promise<void> {
    // Snowflakes as numbers: '99' comes before '100'.
    await this.db
      .update(portalChannels)
      .set({
        lastMessageId: sql`case when ${portalChannels.lastMessageId} is null
          or ${discordMessageId}::numeric > ${portalChannels.lastMessageId}::numeric
          then ${discordMessageId} else ${portalChannels.lastMessageId} end`,
      })
      .where(eq(portalChannels.channelId, channelId));
  }

  // Messages

  /** When the person last wrote in this place, a message that did not fail (the slow mode of a post); null: never. */
  async lastMessageAt(channelId: string, identityId: IdentityId): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: max(bridgeMessages.createdAt) })
      .from(bridgeMessages)
      .where(
        and(
          eq(bridgeMessages.channelId, channelId),
          eq(bridgeMessages.authorIdentityId, identityId),
          ne(bridgeMessages.status, 'failed'),
        ),
      );
    return row?.at ?? null;
  }

  async message(id: number): Promise<BridgeMessageRow | null> {
    const [row] = await this.db.select().from(bridgeMessages).where(eq(bridgeMessages.id, id));
    return row ?? null;
  }

  /**
   * Does a sent message of these channels show the custom emoji, in its text, its cards or its reactions? The proxy of
   * the emoji serves only those, so it is not a way to make the bot download any id (`emojiId` is digits only).
   */
  async emojiSeen(emojiId: string, channelIds: readonly string[]): Promise<boolean> {
    if (channelIds.length === 0) return false;
    // The text as Discord writes a custom emoji: `<:name:id>` or `<a:name:id>` (a name is 2 to 32 of \w).
    const pattern = `<a?:\\w{2,32}:${emojiId}>`;
    const [row] = await this.db
      .select({ id: bridgeMessages.id })
      .from(bridgeMessages)
      .where(
        and(
          inArray(bridgeMessages.channelId, [...channelIds]),
          eq(bridgeMessages.status, 'sent'),
          or(
            sql`${bridgeMessages.content} ~ ${pattern}`,
            sql`${bridgeMessages.embeds}::text ~ ${pattern}`,
            sql`${bridgeMessages.reactions} @> ${JSON.stringify([{ emoji: { id: emojiId } }])}::jsonb`,
          ),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /** Which of these Discord users have an approved registration (one query). */
  async approvedDiscordIds(discordUserIds: readonly string[]): Promise<Set<string>> {
    if (discordUserIds.length === 0) return new Set();
    const rows = await this.db
      .select({ id: identities.discordUserId })
      .from(identities)
      .innerJoin(members, eq(members.identityId, identities.id))
      .where(and(inArray(identities.discordUserId, [...discordUserIds]), eq(members.status, 'approved')));
    return new Set(rows.flatMap((r) => (r.id === null ? [] : [r.id])));
  }

  async byDiscordId(discordMessageId: string): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.discordMessageId, discordMessageId));
    return row ?? null;
  }

  /** Null: already saved (the unique Discord id, `on conflict do nothing`). */
  async insertFromDiscord(m: NewDiscordMessage): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .insert(bridgeMessages)
      .values({ ...m, viaPortal: false, status: 'sent' })
      .onConflictDoNothing({ target: bridgeMessages.discordMessageId })
      .returning();
    return row ?? null;
  }

  async insertFromPortal(m: NewPortalMessage): Promise<BridgeMessageRow> {
    const insert = async (db: Pick<Db, 'insert'>) => {
      const [row] = await db
        .insert(bridgeMessages)
        .values({
          channelId: m.channelId,
          authorIdentityId: m.authorIdentityId,
          content: m.content,
          replyToId: m.replyToId,
          mentionedIdentityIds: [...m.mentionedIdentityIds],
          createdAt: m.createdAt,
          viaPortal: true,
          status: 'sending',
        })
        .returning();
      if (!row) throw new Error('bridge message not inserted');
      return row;
    };
    if (!m.approvedOnly) return insert(this.db);
    // The member row is locked (shared) until the insert commits: a deletion of the registration waits for it.
    return this.db.transaction(async (tx) => {
      const [member] = await tx
        .select({ id: members.identityId })
        .from(members)
        .where(and(eq(members.identityId, m.authorIdentityId), eq(members.status, 'approved')))
        .for('share');
      if (!member) throw new NotApprovedError();
      return insert(tx);
    });
  }

  /** The rows with these ids, in no particular order (the messages an answer points at). */
  async messages(ids: readonly number[]): Promise<BridgeMessageRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(bridgeMessages)
      .where(inArray(bridgeMessages.id, [...ids]));
  }

  async updateFromDiscord(
    id: number,
    c: Pick<BridgeMessageRow, 'content' | 'embeds' | 'attachments' | 'editedAt' | 'mentionedIdentityIds'>,
  ): Promise<BridgeMessageRow | null> {
    const [row] = await this.db.update(bridgeMessages).set(c).where(eq(bridgeMessages.id, id)).returning();
    return row ?? null;
  }

  async refreshOwn(
    discordMessageId: string,
    c: Pick<BridgeMessageRow, 'embeds' | 'attachments'>,
  ): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .update(bridgeMessages)
      .set(c)
      .where(eq(bridgeMessages.discordMessageId, discordMessageId))
      .returning();
    return row ?? null;
  }

  /** Null: the row was deleted while Discord took the message. */
  async markSent(
    id: number,
    sent: { discordMessageId: string; attachments: ChatAttachment[]; embeds: ChatEmbed[] },
  ): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .update(bridgeMessages)
      .set({ ...sent, status: 'sent' })
      .where(eq(bridgeMessages.id, id))
      .returning();
    return row ?? null;
  }

  /**
   * The event of Discord saved this message before us (same `discord_message_id`): the row of the portal keeps its
   * author, reply and text, takes what the twin had (reactions, replies pointing at it) and the twin goes. One transaction.
   */
  async markSentOverTwin(
    id: number,
    sent: { discordMessageId: string; attachments: ChatAttachment[]; embeds: ChatEmbed[] },
  ): Promise<{ row: BridgeMessageRow | null; twin: BridgeMessageRow | null }> {
    return this.db.transaction(async (tx) => {
      const [twin] = await tx
        .select()
        .from(bridgeMessages)
        .where(
          and(eq(bridgeMessages.discordMessageId, sent.discordMessageId), sql`${bridgeMessages.id} <> ${id}`),
        );
      if (twin) {
        // Before the delete: the replies to the twin would be set to null by the cascade.
        await tx.update(bridgeMessages).set({ replyToId: id }).where(eq(bridgeMessages.replyToId, twin.id));
        await tx.delete(bridgeMessages).where(eq(bridgeMessages.id, twin.id));
      }
      const [row] = await tx
        .update(bridgeMessages)
        .set({ ...sent, status: 'sent', ...(twin ? { reactions: twin.reactions } : {}) })
        .where(eq(bridgeMessages.id, id))
        .returning();
      return { row: row ?? null, twin: twin ?? null };
    });
  }

  async markFailed(id: number): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .update(bridgeMessages)
      .set({ status: 'failed' })
      .where(and(eq(bridgeMessages.id, id), eq(bridgeMessages.status, 'sending')))
      .returning();
    return row ?? null;
  }

  /** Only a failed row (Retry). */
  async markSending(id: number): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .update(bridgeMessages)
      .set({ status: 'sending' })
      .where(and(eq(bridgeMessages.id, id), eq(bridgeMessages.status, 'failed')))
      .returning();
    return row ?? null;
  }

  async failStuck(): Promise<BridgeMessageRow[]> {
    return this.db
      .update(bridgeMessages)
      .set({ status: 'failed' })
      .where(eq(bridgeMessages.status, 'sending'))
      .returning();
  }

  async editContent(
    id: number,
    content: string,
    mentioned: readonly IdentityId[],
    at: Date,
  ): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .update(bridgeMessages)
      .set({ content, mentionedIdentityIds: [...mentioned], editedAt: at })
      .where(eq(bridgeMessages.id, id))
      .returning();
    return row ?? null;
  }

  async setAttachments(id: number, attachments: ChatAttachment[]): Promise<void> {
    await this.db.update(bridgeMessages).set({ attachments }).where(eq(bridgeMessages.id, id));
  }

  async deleteMessage(id: number): Promise<BridgeMessageRow | null> {
    const [row] = await this.db.delete(bridgeMessages).where(eq(bridgeMessages.id, id)).returning();
    return row ?? null;
  }

  /** Only a message that has no Discord id yet: Null when the delivery saved one in the meantime (or the row is gone). */
  async deleteUndelivered(id: number): Promise<BridgeMessageRow | null> {
    const [row] = await this.db
      .delete(bridgeMessages)
      .where(and(eq(bridgeMessages.id, id), isNull(bridgeMessages.discordMessageId)))
      .returning();
    return row ?? null;
  }

  async deleteByDiscordIds(channelId: string, ids: readonly string[]): Promise<BridgeMessageRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .delete(bridgeMessages)
      .where(and(eq(bridgeMessages.channelId, channelId), inArray(bridgeMessages.discordMessageId, [...ids])))
      .returning();
  }

  async applyReaction(change: ReactionChange): Promise<BridgeMessageRow | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(bridgeMessages)
        .where(eq(bridgeMessages.discordMessageId, change.discordMessageId))
        .for('update');
      if (!row) return null;
      let reactions = row.reactions;
      if (change.kind === 'clear') {
        reactions = [];
      } else if (change.kind === 'clearEmoji') {
        reactions = reactions.filter((r) => !sameEmoji(r.emoji, change.emoji));
      } else {
        const known = reactions.find((r) => sameEmoji(r.emoji, change.emoji));
        const delta = change.kind === 'add' ? 1 : -1;
        const count = change.count ?? (known?.count ?? 0) + delta;
        if (count <= 0) {
          reactions = reactions.filter((r) => r !== known);
        } else if (known) {
          reactions = reactions.map((r) => (r === known ? { ...r, count } : r));
        } else {
          reactions = [...reactions, { emoji: change.emoji, count }];
        }
      }
      const [updated] = await tx
        .update(bridgeMessages)
        .set({ reactions })
        .where(eq(bridgeMessages.id, row.id))
        .returning();
      return updated ?? null;
    });
  }

  /** Newest first in the query, oldest first in the answer; `sending`/`failed` only of the viewer. */
  async page(
    channelId: string,
    opts: { before: number | null; limit: number; viewer: IdentityId },
  ): Promise<{ rows: BridgeMessageRow[]; hasMore: boolean }> {
    const rows = await this.db
      .select()
      .from(bridgeMessages)
      .where(
        and(
          eq(bridgeMessages.channelId, channelId),
          or(eq(bridgeMessages.status, 'sent'), eq(bridgeMessages.authorIdentityId, opts.viewer)),
          opts.before === null ? undefined : lt(bridgeMessages.id, opts.before),
        ),
      )
      .orderBy(desc(bridgeMessages.id))
      .limit(opts.limit + 1);
    return { rows: rows.slice(0, opts.limit).reverse(), hasMore: rows.length > opts.limit };
  }

  /** The messages of the channels after `afterId`, oldest first: the replay of a stream. */
  async after(
    channelIds: readonly string[],
    afterId: number,
    viewer: IdentityId,
    max: number,
  ): Promise<BridgeMessageRow[]> {
    if (channelIds.length === 0) return [];
    return this.db
      .select()
      .from(bridgeMessages)
      .where(
        and(
          inArray(bridgeMessages.channelId, [...channelIds]),
          gt(bridgeMessages.id, afterId),
          or(eq(bridgeMessages.status, 'sent'), eq(bridgeMessages.authorIdentityId, viewer)),
        ),
      )
      .orderBy(asc(bridgeMessages.id))
      .limit(max);
  }

  /**
   * The unread messages and mentions of each place, after the last read of the viewer. In a post of a linked forum only
   * what came after its link counts: the history its link loaded (or its page loaded later) counts as read, as it
   * pushes nothing (beforeLink); a post made after the link counts whole.
   */
  async unread(viewer: IdentityId, channelIds: readonly string[]): Promise<Map<string, UnreadCount>> {
    if (channelIds.length === 0) return new Map();
    const counted = sql`${bridgeMessages.id} > coalesce(${portalReads.lastReadId}, 0)
      and (${portalChannels.kind} <> 'forum' or ${bridgeMessages.viaPortal}
        or ${bridgeMessages.createdAt} > ${portalChannels.linkedAt})`;
    const rows = await this.db
      .select({
        channelId: bridgeMessages.channelId,
        unread: sql<number>`count(*) filter (where ${counted}
          and ${bridgeMessages.authorIdentityId} is distinct from ${viewer})::int`,
        mentions: sql<number>`count(*) filter (where ${counted}
          and ${viewer}::uuid = any(${bridgeMessages.mentionedIdentityIds}))::int`,
        lastId: sql<number | null>`max(${bridgeMessages.id})`,
      })
      .from(bridgeMessages)
      .innerJoin(portalChannels, eq(portalChannels.channelId, bridgeMessages.channelId))
      .leftJoin(
        portalReads,
        and(eq(portalReads.identityId, viewer), eq(portalReads.channelId, bridgeMessages.channelId)),
      )
      .where(and(inArray(bridgeMessages.channelId, [...channelIds]), eq(bridgeMessages.status, 'sent')))
      .groupBy(bridgeMessages.channelId);
    return new Map(
      rows.map((r) => [
        r.channelId,
        { unread: r.unread, mentions: r.mentions, lastId: r.lastId === null ? null : Number(r.lastId) },
      ]),
    );
  }

  /** Never goes back: a lower id than the one saved changes nothing. */
  async markRead(viewer: IdentityId, channelId: string, lastReadId: number): Promise<void> {
    await this.db
      .insert(portalReads)
      .values({ identityId: viewer, channelId, lastReadId })
      .onConflictDoUpdate({
        target: [portalReads.identityId, portalReads.channelId],
        set: { lastReadId: sql`greatest(${portalReads.lastReadId}, excluded.last_read_id)` },
      });
  }

  async muted(viewer: IdentityId): Promise<Set<string>> {
    const rows = await this.db
      .select({ channelId: portalChannelMutes.channelId })
      .from(portalChannelMutes)
      .where(eq(portalChannelMutes.identityId, viewer));
    return new Set(rows.map((r) => r.channelId));
  }

  async setMuted(viewer: IdentityId, channelId: string, muted: boolean): Promise<void> {
    if (muted) {
      await this.db
        .insert(portalChannelMutes)
        .values({ identityId: viewer, channelId })
        .onConflictDoNothing();
    } else {
      await this.db
        .delete(portalChannelMutes)
        .where(and(eq(portalChannelMutes.identityId, viewer), eq(portalChannelMutes.channelId, channelId)));
    }
  }

  /**
   * Delete my data: the portal messages, reads, muted channels, follows, authorship of forum posts and silence of the person, and their mentions in other
   * messages, in one transaction. Returns the messages it deleted (read by the same DELETE, so a row that went
   * `sent` a moment before is there with its Discord id) and the cache files they had. `queue` runs inside the
   * transaction: what it writes commits with the deletion or not at all.
   */
  async eraseIdentity(
    identityId: IdentityId,
    queue: (tx: Pick<Db, 'insert'>, rows: BridgeMessageRow[]) => Promise<void> = async () => undefined,
  ): Promise<{ rows: BridgeMessageRow[]; cacheFiles: string[] }> {
    return this.db.transaction(async (tx) => {
      const mine = and(eq(bridgeMessages.authorIdentityId, identityId), eq(bridgeMessages.viaPortal, true));
      // Locked first: a delivery that saves its Discord id waits for this transaction and finds no row.
      const ids = (
        await tx.select({ id: bridgeMessages.id }).from(bridgeMessages).where(mine).for('update')
      ).map((r) => r.id);
      const cached =
        ids.length === 0
          ? []
          : await tx
              .select({ file: mediaCache.file })
              .from(mediaCache)
              .where(inArray(mediaCache.bridgeMessageId, ids));
      const rows = await tx.delete(bridgeMessages).where(mine).returning();
      rows.sort((a, b) => a.id - b.id);
      await queue(tx, rows);
      await tx.delete(portalReads).where(eq(portalReads.identityId, identityId));
      await tx.delete(portalChannelMutes).where(eq(portalChannelMutes.identityId, identityId));
      await tx.delete(portalFollows).where(eq(portalFollows.identityId, identityId));
      // A post the person made stays on Discord and in the portal, without its author ("Former member").
      await tx
        .update(forumPosts)
        .set({ ownerIdentityId: null })
        .where(eq(forumPosts.ownerIdentityId, identityId));
      await tx.delete(portalSilences).where(eq(portalSilences.identityId, identityId));
      await tx.execute(
        sql`update bridge_messages set mentioned_identity_ids = array_remove(mentioned_identity_ids, ${identityId}) where ${identityId} = any(mentioned_identity_ids)`,
      );
      return { rows, cacheFiles: cached.map((c) => c.file) };
    });
  }

  /** The approved members without Discord, with the nickname of their main account (the people a message can mention). */
  async portalPeople(): Promise<PortalPersonRow[]> {
    return this.db
      .select({
        identityId: members.identityId,
        allianceId: members.allianceId,
        rank: members.rank,
        nickname: playerAccounts.nickname,
      })
      .from(members)
      .innerJoin(identities, eq(identities.id, members.identityId))
      .innerJoin(
        playerAccounts,
        and(eq(playerAccounts.identityId, members.identityId), eq(playerAccounts.kind, 'main')),
      )
      .where(and(eq(members.status, 'approved'), isNull(identities.discordUserId)))
      .orderBy(asc(playerAccounts.nickname), asc(members.identityId));
  }
}
