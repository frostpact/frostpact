import { and, arrayOverlaps, asc, desc, eq, getTableColumns, inArray, max, or, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { bridgeMessages, forumPosts, portalChannels } from '../../core/db/schema.ts';
import { fold } from '../../core/fold.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { BridgeMessageRow, PortalChannelRow } from './repo.ts';

export type ForumPostRow = typeof forumPosts.$inferSelect;
export type NewForumPost = Omit<ForumPostRow, 'threadId'>;
/** What Discord says of a post: the rest (owner, creation, history, search) is the portal's. */
export type PostState = Pick<
  ForumPostRow,
  'title' | 'pinned' | 'archived' | 'archivedAt' | 'locked' | 'tagIds'
>;

export type PostSort = 'activity' | 'created';

/** A page of the posts of a forum. */
export interface PostListQuery {
  sort: PostSort;
  /** Posts with at least one of these tags; empty: any. */
  tagIds: readonly string[];
  /** A folded text the search text of a post holds; '': any. */
  search: string;
  /** The pinned posts, or the others. */
  pinned: boolean;
  /** After this point of the order: the value and the id of the last post of the page before; null: from the top. */
  cursor: { at: Date; id: string } | null;
  limit: number;
}

/** A post with its last activity. */
export interface ListedPost extends ForumPostRow {
  lastActivityAt: Date;
}

/** The last activity of a post: its newest message saved, else its creation (it is not kept: it is read). */
const ACTIVITY = sql<Date>`coalesce(
  (select max(${bridgeMessages.createdAt}) from ${bridgeMessages}
    where ${bridgeMessages.channelId} = ${forumPosts.threadId} and ${bridgeMessages.status} = 'sent'),
  ${forumPosts.createdAt})`.mapWith(forumPosts.createdAt);

/** What the search of a forum reads: the title and the first message, folded. */
export function searchTextOf(title: string, firstMessage: string): string {
  return fold(`${title}\n${firstMessage}`);
}

/** The posts of the forums an Admin linked: one row each, next to its place in portal_channels. */
export class ForumPostRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * The place of a post and its row here, in one transaction, only while the row of its forum is there: the row of the
   * forum is locked (shared) until the commit, so an unlink in flight (deleteForum) either waits and takes the post too,
   * or went first and leaves nothing to link. False: the post is already in the portal, or its forum is not.
   */

  /** When the person last made a post in this forum, from the portal or on Discord (the slow mode); null: never. */
  async lastPostAt(forumId: string, identityId: IdentityId): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: max(forumPosts.createdAt) })
      .from(forumPosts)
      .where(and(eq(forumPosts.forumId, forumId), eq(forumPosts.ownerIdentityId, identityId)));
    return row?.at ?? null;
  }

  async insert(place: Omit<PortalChannelRow, 'lastMessageId'>, post: NewForumPost): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [forum] = await tx
        .select({ id: portalChannels.channelId })
        .from(portalChannels)
        .where(and(eq(portalChannels.channelId, post.forumId), eq(portalChannels.kind, 'forum')))
        .for('share');
      if (!forum) return false;
      const inserted = await tx
        .insert(portalChannels)
        .values(place)
        .onConflictDoNothing()
        .returning({ id: portalChannels.channelId });
      if (inserted.length === 0) return false;
      await tx.insert(forumPosts).values({ ...post, threadId: place.channelId });
      return true;
    });
  }

  async get(threadId: string): Promise<ForumPostRow | null> {
    const [row] = await this.db.select().from(forumPosts).where(eq(forumPosts.threadId, threadId));
    return row ?? null;
  }

  /** The posts of a forum in the portal, the oldest first. */
  async ofForum(forumId: string): Promise<ForumPostRow[]> {
    return this.db
      .select()
      .from(forumPosts)
      .where(eq(forumPosts.forumId, forumId))
      .orderBy(asc(forumPosts.createdAt), asc(forumPosts.threadId));
  }

  async setState(threadId: string, state: PostState): Promise<void> {
    await this.db.update(forumPosts).set(state).where(eq(forumPosts.threadId, threadId));
  }

  async setHistoryLoaded(threadId: string): Promise<void> {
    await this.db.update(forumPosts).set({ historyLoaded: true }).where(eq(forumPosts.threadId, threadId));
  }

  /** A post locked on Discord: nobody writes there from the portal. False for a post that is not in the portal. */
  async locked(threadId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ locked: forumPosts.locked })
      .from(forumPosts)
      .where(eq(forumPosts.threadId, threadId));
    return row?.locked ?? false;
  }

  /** Discord refused a message because the post is locked: the portal knows it before the event of Discord comes. */
  async setLocked(threadId: string): Promise<void> {
    await this.db.update(forumPosts).set({ locked: true }).where(eq(forumPosts.threadId, threadId));
  }

  /** A post made from the portal is the person's: never the webhook's (the event of Discord may have linked it first). */
  async setOwner(threadId: string, identityId: IdentityId): Promise<void> {
    await this.db
      .update(forumPosts)
      .set({ ownerIdentityId: identityId, ownerDiscordId: null })
      .where(eq(forumPosts.threadId, threadId));
  }

  /** The pinned posts of a forum (Discord keeps one). */
  async pinnedOf(forumId: string): Promise<ForumPostRow[]> {
    return this.db
      .select()
      .from(forumPosts)
      .where(and(eq(forumPosts.forumId, forumId), eq(forumPosts.pinned, true)));
  }

  /** The search text again, from the title and the first message as saved (none: the title alone). */
  async refreshSearch(threadId: string): Promise<void> {
    const [row] = await this.db
      .select({ title: forumPosts.title, content: bridgeMessages.content })
      .from(forumPosts)
      .leftJoin(
        bridgeMessages,
        and(
          eq(bridgeMessages.channelId, forumPosts.threadId),
          eq(bridgeMessages.discordMessageId, forumPosts.threadId),
        ),
      )
      .where(eq(forumPosts.threadId, threadId));
    if (!row) return;
    await this.db
      .update(forumPosts)
      .set({ searchText: searchTextOf(row.title, row.content ?? '') })
      .where(eq(forumPosts.threadId, threadId));
  }

  /** The archived posts whose history is loaded: the ones that can come back with messages the bot did not hear. */
  async archivedLoadedIds(): Promise<Set<string>> {
    const rows = await this.db
      .select({ id: forumPosts.threadId })
      .from(forumPosts)
      .where(and(eq(forumPosts.archived, true), eq(forumPosts.historyLoaded, true)));
    return new Set(rows.map((r) => r.id));
  }

  /**
   * The posts the catch-up after a start leaves alone: an archived one gets nothing without being opened again (the
   * reading of the forums sees it come back), one with its first message only loads its history when it is opened or
   * gets a message.
   */
  async idleIds(): Promise<Set<string>> {
    const rows = await this.db
      .select({ id: forumPosts.threadId })
      .from(forumPosts)
      .where(or(eq(forumPosts.archived, true), eq(forumPosts.historyLoaded, false)));
    return new Set(rows.map((r) => r.id));
  }

  /**
   * A page of the posts of a forum, newest first by activity or by creation, the id (as a number) after equal values.
   * `more`: there are posts after this page.
   */
  async list(forumId: string, q: PostListQuery): Promise<{ rows: ListedPost[]; more: boolean }> {
    const key = q.sort === 'activity' ? ACTIVITY : sql`${forumPosts.createdAt}`;
    const id = sql`${forumPosts.threadId}::numeric`;
    const rows = await this.db
      .select({ ...getTableColumns(forumPosts), lastActivityAt: ACTIVITY })
      .from(forumPosts)
      .where(
        and(
          eq(forumPosts.forumId, forumId),
          eq(forumPosts.pinned, q.pinned),
          q.tagIds.length === 0 ? undefined : arrayOverlaps(forumPosts.tagIds, [...q.tagIds]),
          // strpos, not LIKE: `%` and `_` are characters like the others.
          q.search === '' ? undefined : sql`strpos(${forumPosts.searchText}, ${q.search}) > 0`,
          q.cursor === null
            ? undefined
            : sql`(${key}, ${id}) < (${q.cursor.at.toISOString()}::timestamptz, ${q.cursor.id}::numeric)`,
        ),
      )
      .orderBy(desc(key), desc(id))
      .limit(q.limit + 1);
    return { rows: rows.slice(0, q.limit), more: rows.length > q.limit };
  }

  /** One post with its last activity; null when it is not in the portal. */
  async listed(threadId: string): Promise<ListedPost | null> {
    const [row] = await this.db
      .select({ ...getTableColumns(forumPosts), lastActivityAt: ACTIVITY })
      .from(forumPosts)
      .where(eq(forumPosts.threadId, threadId));
    return row ?? null;
  }

  /** The first message of each post (the one with the id of the post), by post: the excerpt and the image of its row. */
  async firstMessages(threadIds: readonly string[]): Promise<Map<string, BridgeMessageRow>> {
    if (threadIds.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(bridgeMessages)
      .where(
        and(
          inArray(bridgeMessages.discordMessageId, [...threadIds]),
          sql`${bridgeMessages.channelId} = ${bridgeMessages.discordMessageId}`,
        ),
      );
    return new Map(rows.map((r) => [r.channelId, r]));
  }
}
