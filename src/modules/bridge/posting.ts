import type { MessageMentionOptions } from 'discord.js';
import type { DiscordChatMessage, PostChanges, PostInfo } from '../../core/gateway/types.ts';
import { neutralizeIdentityTokens } from '../../core/gateway/userIds.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { BridgeDeps } from './deps.ts';
import type { ForumPostRow } from './forumPosts.ts';
import type { ForumSync } from './forumSync.ts';
import type { ChannelLinks } from './links.ts';
import { forumEvent } from './live.ts';
import { ambiguous, type BridgeOutbox } from './outbox.ts';
import { NotApprovedError, type BridgeMessageRow, type BridgeRepo } from './repo.ts';
import type { UploadStore } from './uploads.ts';

/** How far before the request a post may be dated: the clock of Discord is not ours. */
const POST_CLOCK_MARGIN_MS = 5_000;

/** Discord did not make the post (a refusal, or no answer): nothing is in the portal. */
export class PostNotCreatedError extends Error {
  constructor(cause: unknown) {
    super('Discord did not create the post', { cause });
    this.name = 'PostNotCreatedError';
  }
}

/** The post is on Discord, but the portal could not finish it: never make it again. */
export class PostIncompleteError extends Error {
  readonly postId: string;

  constructor(postId: string, cause: unknown) {
    super(`post ${postId} is on Discord but the portal could not finish it`, { cause });
    this.name = 'PostIncompleteError';
    this.postId = postId;
  }
}

/** The post is no longer on Discord: it left the portal. */
export class PostGoneError extends Error {
  constructor(postId: string) {
    super(`post ${postId} is gone`);
    this.name = 'PostGoneError';
  }
}

/** The post pinned before was unpinned, but this one could not be pinned. */
export class PinFailedError extends Error {
  constructor(cause: unknown) {
    super('the post could not be pinned', { cause });
    this.name = 'PinFailedError';
  }
}

/** A post the portal makes; the text, mentions and names are ready for Discord. */
export interface NewPost {
  forumId: string;
  authorIdentityId: IdentityId;
  title: string;
  /** The tags the webhook applies: none moderated. */
  tagIds: string[];
  /** The moderated tags the bot applies after (only from who manages the posts). */
  moderatedTagIds: string[];
  /** The first message, its mentions resolved. */
  content: string;
  mentionedIdentityIds: IdentityId[];
  /** Images of the person (UploadStore), checked before. */
  uploadIds: string[];
  /** webhookUsername of the author. */
  username: string;
  allowedMentions: MessageMentionOptions;
}

export interface NewPostResult {
  postId: string;
  /** False: the moderated tags could not be applied (the post has the others). */
  tagsApplied: boolean;
  /** The first message, a message of the portal. */
  first: BridgeMessageRow;
}

export interface PostingDeps {
  deps: BridgeDeps;
  repo: BridgeRepo;
  links: ChannelLinks;
  outbox: BridgeOutbox;
  uploads: UploadStore;
  forumSync: ForumSync;
}

/**
 * The posts of the linked forums as the portal writes them on Discord: made with the webhook of the forum, changed and
 * deleted by the bot (Manage Threads). Discord first: the portal changes only after Discord did, with what Discord says.
 */
export class ForumPosting {
  private readonly d: PostingDeps;

  constructor(d: PostingDeps) {
    this.d = d;
  }

  /**
   * The post on Discord (one attempt), then in the portal at once: its place and row with the person as author, the
   * first message as a message of the portal, the images let go, the person following it.
   */
  async create(p: NewPost): Promise<NewPostResult> {
    const { deps, repo, links, outbox, uploads } = this.d;
    const forum = await repo.channel(p.forumId);
    if (forum?.kind !== 'forum' || forum.parentId !== null) {
      throw new PostNotCreatedError(new Error('the forum is not in the portal'));
    }
    const files = await uploads.filesOf(p.authorIdentityId, p.uploadIds);
    let sent: DiscordChatMessage;
    const since = deps.now();
    try {
      // The row keeps the text as resolved; what goes to Discord is masked, as the outbox does for a message.
      sent = await outbox.createPost(forum, {
        content: neutralizeIdentityTokens(p.content),
        username: p.username,
        files,
        allowedMentions: p.allowedMentions,
        post: { title: p.title, tagIds: p.tagIds },
      });
    } catch (err) {
      // The answer may have been lost after Discord made the post: a second request would make a second post, so look
      // for the first one (never after a refusal).
      const found = ambiguous(err)
        ? await this.findCreated(p, since).catch((lookErr: unknown) => {
            deps.logger.warn(
              { err: lookErr, forumId: p.forumId },
              'portal forums: could not look for the post that was made',
            );
            return null;
          })
        : null;
      if (!found) {
        deps.logger.warn({ err, forumId: p.forumId }, 'portal forums: Discord did not create a post');
        throw new PostNotCreatedError(err);
      }
      deps.logger.info(
        { postId: found.channelId, forumId: p.forumId },
        'portal forums: found the post whose answer was lost',
      );
      sent = found;
    }
    const postId = sent.channelId;
    // Discord has the post: from here a failure must not invite a second one.
    try {
      const allTags = [...p.tagIds, ...p.moderatedTagIds];
      let tagsApplied = true;
      if (p.moderatedTagIds.length > 0) {
        try {
          tagsApplied = await deps.gateway().updatePost(postId, { tagIds: allTags });
        } catch (err) {
          tagsApplied = false;
          deps.logger.warn({ err, postId }, 'portal forums: could not apply the moderated tags of a post');
        }
      }
      const info: PostInfo = {
        id: postId,
        forumId: p.forumId,
        title: neutralizeIdentityTokens(p.title),
        ownerId: null,
        createdAt: sent.createdAt,
        tagIds: tagsApplied ? allTags : [...p.tagIds],
        locked: false,
        archived: false,
        pinned: false,
        archivedAt: null,
      };
      const linked = await links.linkPost(p.forumId, info, { fresh: true, owner: p.authorIdentityId });
      if (linked === 'failed') throw new Error('the forum left the portal while the post was made');
      // ThreadCreate may have linked it first (or be linking it right now, sharing this very link), with the webhook as
      // its owner and without the moderated tags: the person owns it, and the row says what Discord says.
      await repo.forumPosts.setOwner(postId, p.authorIdentityId);
      await this.refresh(postId);
      const first = await outbox.adopt(
        {
          approvedOnly: true,
          channelId: postId,
          authorIdentityId: p.authorIdentityId,
          content: p.content,
          replyToId: null,
          mentionedIdentityIds: p.mentionedIdentityIds,
          createdAt: sent.createdAt,
        },
        sent,
      );
      if (p.uploadIds.length > 0 && (await uploads.claim(p.authorIdentityId, p.uploadIds, first.id))) {
        await uploads.release(first.id);
      }
      await repo.forumPosts.refreshSearch(postId);
      await repo.follows.set(p.authorIdentityId, postId, true);
      deps.live.publish(forumEvent(p.forumId));
      return { postId, tagsApplied, first };
    } catch (err) {
      if (err instanceof NotApprovedError) throw err;
      deps.logger.error(
        { err, postId, forumId: p.forumId },
        'portal forums: a post made on Discord was not finished',
      );
      throw new PostIncompleteError(postId, err);
    }
  }

  /**
   * The post of this request whose answer was lost: an active post of the forum with this title, made since `since`
   * (with a margin for the clocks) whose first message is of the webhook of the forum, with the name and the text sent
   * (as in the outbox, name and text identify the message). A post the portal already finished for someone is not
   * ours. The most recent wins; null when Discord made none.
   */
  private async findCreated(p: NewPost, since: Date): Promise<DiscordChatMessage | null> {
    const { deps, repo } = this.d;
    // The webhook may have been made again during the request.
    const forum = await repo.channel(p.forumId);
    if (!forum) return null;
    const title = neutralizeIdentityTokens(p.title).trim();
    const content = neutralizeIdentityTokens(p.content).trim();
    const from = since.getTime() - POST_CLOCK_MARGIN_MS;
    const candidates = (await deps.gateway().listActiveThreads())
      .filter((t) => t.forumId === p.forumId && t.title.trim() === title && t.createdAt.getTime() >= from)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    for (const t of candidates) {
      if ((await repo.forumPosts.get(t.id))?.ownerIdentityId) continue;
      // The first message of a post has the id of the post.
      const first = await deps.gateway().chatMessage(t.id, t.id);
      if (
        first &&
        first.webhookId === forum.webhookId &&
        first.authorName === p.username &&
        first.content.trim() === content
      ) {
        return first;
      }
    }
    return null;
  }

  /**
   * Changes a post on Discord, then the portal as Discord has it now (ForumSync.updated, the code of the event). A
   * closed post stays closed unless `archived` says otherwise: Discord changes an archived thread only by opening it,
   * so the bot closes it again after. Pinning unpins the post pinned before first (its closed state stays).
   * PostGoneError: the post is no longer on Discord (it leaves the portal); PinFailedError: the other post was unpinned
   * and this one was not pinned.
   */
  async change(postId: string, changes: PostChanges): Promise<PostInfo> {
    const row = await this.d.repo.forumPosts.get(postId);
    if (!row) throw new PostGoneError(postId);
    const unpinned = changes.pinned === true ? await this.unpinOthers(row) : 0;
    try {
      await this.apply(row, changes);
    } catch (err) {
      if (unpinned > 0 && !(err instanceof PostGoneError)) throw new PinFailedError(err);
      throw err;
    }
    return this.refresh(postId);
  }

  /** Deletes a post on Discord (one already gone is what was asked), then in the portal with what it had. */
  async remove(postId: string): Promise<void> {
    // Only a post of the portal: the id of a linked channel is never deleted or unlinked through here.
    if (!(await this.d.repo.forumPosts.get(postId))) throw new PostGoneError(postId);
    await this.d.deps.gateway().deletePost(postId);
    await this.d.links.dropDeleted(postId);
  }

  private async apply(row: ForumPostRow, changes: PostChanges): Promise<void> {
    const gateway = this.d.deps.gateway();
    const { archived, ...rest } = changes;
    const close = archived ?? row.archived;
    const ok =
      row.archived && close && Object.keys(rest).length > 0
        ? (await gateway.updatePost(row.threadId, { ...rest, archived: false })) &&
          (await gateway.updatePost(row.threadId, { archived: true }))
        : await gateway.updatePost(row.threadId, { ...rest, archived: close });
    if (!ok) await this.gone(row.threadId);
  }

  /** The other pinned posts of the forum, unpinned; how many were. One gone meanwhile does not count. */
  private async unpinOthers(row: ForumPostRow): Promise<number> {
    let count = 0;
    for (const other of await this.d.repo.forumPosts.pinnedOf(row.forumId)) {
      if (other.threadId === row.threadId) continue;
      try {
        await this.apply(other, { pinned: false });
        await this.refresh(other.threadId);
        count++;
      } catch (err) {
        if (!(err instanceof PostGoneError)) throw err;
      }
    }
    return count;
  }

  /** The post as Discord has it now, into the portal. */
  private async refresh(postId: string): Promise<PostInfo> {
    const info = await this.d.deps.gateway().getPost(postId);
    if (info === null) return this.gone(postId);
    await this.d.forumSync.updated(info);
    return info;
  }

  private async gone(postId: string): Promise<never> {
    await this.d.links.dropDeleted(postId);
    throw new PostGoneError(postId);
  }
}
