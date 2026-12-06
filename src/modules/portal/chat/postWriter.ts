import { ERROR_KEYS } from '../../../core/errorKeys.ts';
import { UserFacingError } from '../../../core/errors.ts';
import type { ForumTagInfo, PostChanges } from '../../../core/gateway/types.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { RateLimiter } from '../../../core/web/security.ts';
import { viewerOf, type Viewer } from '../../bridge/access.ts';
import type { ForumPostRow } from '../../bridge/forumPosts.ts';
import { permanent } from '../../bridge/outbox.ts';
import {
  MAX_POST_TAGS,
  MAX_POST_TEXT,
  MAX_TEXT,
  allowedMentionsFor,
  webhookUsername,
} from '../../bridge/payload.ts';
import {
  PinFailedError,
  PostGoneError,
  PostIncompleteError,
  PostNotCreatedError,
  type NewPostResult,
} from '../../bridge/posting.ts';
import { NotApprovedError } from '../../bridge/repo.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import type { WritingService } from '../../writing/writingService.ts';
import type { ChangePostBody, CreatePostBody, CreatedPost } from '../api/types.ts';
import type { PortalPerson } from '../auth/portalAuth.ts';
import type { PortalDeps } from '../deps.ts';
import { activeTimeout, assertCanWrite } from '../silence.ts';
import { portalStrings } from '../strings.ts';
import { postAbilities } from './forumList.ts';
import { resolveMentions } from './mentions.ts';
import { slowmodeError, slowmodeWait } from './slowmode.ts';
import { splitText } from './split.ts';
import type { ChatWriter } from './writer.ts';

export const POSTS_PER_HOUR = 10;

const forbidden = () => new ApiError(403, 'forbidden', portalStrings.forbidden);
const notFound = () => new ApiError(404, 'not_found', webStrings.notFound);

/**
 * The tags of a new post, once each: the open ones the webhook applies, the moderated ones the bot applies after. A tag
 * the forum does not have, or a moderated one from who does not moderate, is refused; a forum that requires a tag needs
 * an open one (the webhook makes the post, and a webhook applies no moderated tag).
 */
export function postTags(
  ids: readonly string[],
  tags: readonly ForumTagInfo[],
  requireTag: boolean,
  moderate: boolean,
): { open: string[]; moderated: string[] } {
  const known = new Map(tags.map((t) => [t.id, t]));
  const unique = [...new Set(ids)];
  for (const id of unique) {
    const tag = known.get(id);
    if (tag === undefined || (tag.moderated && !moderate)) {
      throw new UserFacingError(portalStrings.tagUnknown, { key: ERROR_KEYS.forumTagUnknown });
    }
  }
  const open = unique.filter((id) => known.get(id)?.moderated === false);
  const moderated = unique.filter((id) => known.get(id)?.moderated === true);
  if (requireTag && open.length === 0) {
    throw new UserFacingError(portalStrings.tagRequired, { key: ERROR_KEYS.forumTagRequired });
  }
  return { open, moderated };
}

/**
 * The tags of a post after an edit. Who moderates sets any tag of the forum. The author sets the open ones and keeps the
 * moderated ones the post has (they cannot add or remove one). A tag the forum does not have is refused, one the forum
 * no longer has is forgotten; more than 5, or none in a forum that requires one, is refused.
 */
export function editedTags(
  current: readonly string[],
  asked: readonly string[],
  tags: readonly ForumTagInfo[],
  requireTag: boolean,
  moderate: boolean,
): string[] {
  const known = new Map(tags.map((t) => [t.id, t]));
  const unique = [...new Set(asked)];
  const unknown = () => new UserFacingError(portalStrings.tagUnknown, { key: ERROR_KEYS.forumTagUnknown });
  for (const id of unique) {
    const tag = known.get(id);
    if (tag === undefined || (tag.moderated && !moderate && !current.includes(id))) throw unknown();
  }
  const result = moderate
    ? unique
    : [
        ...unique.filter((id) => known.get(id)?.moderated === false),
        ...current.filter((id) => known.get(id)?.moderated === true),
      ];
  if (result.length > MAX_POST_TAGS) throw unknown();
  if (requireTag && result.length === 0) {
    throw new UserFacingError(portalStrings.tagRequired, { key: ERROR_KEYS.forumTagRequired });
  }
  return result;
}

export interface PostWriterDeps {
  deps: PortalDeps;
  bridge: BridgeServices;
  /** The names and the mentions, as the chat writes them. */
  writer: ChatWriter;
  /** The writing help: a post made from a draft marks it. */
  writing?: Pick<WritingService, 'published'> | null;
}

/** What a person writes in the forums an Admin linked, within what Discord would allow. */
export class PostWriter {
  private readonly d: PostWriterDeps;
  private readonly perPerson: RateLimiter;

  constructor(d: PostWriterDeps) {
    this.d = d;
    this.perPerson = new RateLimiter(d.deps.postsPerHour ?? POSTS_PER_HOUR, 3_600_000, () =>
      d.deps.now().getTime(),
    );
  }

  /**
   * A new post: the permission (Send Messages in the forum, images with Attach Files), the silence and the timeout, the
   * tags, the lengths, the slow mode of the forum and the limit of the person; then the post with its first message, and
   * the rest of the text as messages of the person in the post, in order. A text of more than one message needs the
   * writing in the posts too (Send Messages in Threads), as on Discord.
   */
  async create(who: PortalPerson, forumId: string, body: CreatePostBody): Promise<CreatedPost> {
    const { bridge, deps, writer } = this.d;
    const viewer = viewerOf(who);
    const now = deps.now();
    const found = await bridge.access.inForum(viewer, forumId);
    if (!found) throw notFound();
    if (!found.forum.createPost || activeTimeout(viewer, now) !== null) throw forbidden();
    await assertCanWrite(deps.db, viewer, now);
    const uploadIds = body.uploadIds ?? [];
    if (uploadIds.length > 0 && !found.forum.attach) throw forbidden();
    const info = deps.gateway().forumInfo(forumId);
    const tags = postTags(body.tags, info?.tags ?? [], info?.requireTag ?? false, found.forum.moderate);
    const content = body.content.trim();
    if (content === '' && uploadIds.length === 0) {
      throw new UserFacingError(portalStrings.empty, { key: ERROR_KEYS.chatEmpty });
    }
    if (content.length > MAX_POST_TEXT) {
      throw new UserFacingError(portalStrings.tooLong(MAX_POST_TEXT), {
        key: ERROR_KEYS.chatTooLong,
        params: { max: MAX_POST_TEXT },
      });
    }
    const pieces = content === '' ? [''] : splitText(content, MAX_TEXT);
    if (pieces.length > 1 && !found.can.write) throw forbidden();
    if (!found.forum.slowmodeExempt && !viewer.administrator) {
      const last = await bridge.repo.forumPosts.lastPostAt(forumId, viewer.identityId);
      const wait = slowmodeWait(last, info?.postSlowmode ?? 0, now);
      if (wait > 0) throw slowmodeError(wait);
    }
    await bridge.uploads.check(viewer.identityId, uploadIds, now);
    const taken = this.perPerson.take(viewer.identityId);
    if (!taken.ok) {
      throw new ApiError(429, 'rate_limited', portalStrings.slowDown, { retryAfter: taken.retryAfter });
    }
    const ctx = await writer.mentionContext(forumId);
    const messages = [];
    for (const piece of pieces) messages.push(await resolveMentions(piece, ctx));
    const username = webhookUsername(await writer.authorName(who));
    const allowed = (m: { content: string; users: string[] }) =>
      allowedMentionsFor(m.content, { users: m.users, mentionEveryone: found.can.mentionEveryone });
    const [first, ...rest] = messages;
    if (!first) throw new Error('a post without a first message');
    let created: NewPostResult;
    try {
      created = await bridge.posting.create({
        forumId,
        authorIdentityId: viewer.identityId,
        title: body.title.trim(),
        tagIds: tags.open,
        moderatedTagIds: tags.moderated,
        content: first.content,
        mentionedIdentityIds: first.mentioned,
        uploadIds,
        username,
        allowedMentions: allowed(first),
      });
    } catch (err) {
      // On Discord already: the person must not make it again.
      if (err instanceof PostIncompleteError) {
        return this.fromDraft(viewer, body, { postId: err.postId, tagsApplied: true, incomplete: true });
      }
      if (err instanceof PostNotCreatedError) {
        throw new UserFacingError(portalStrings.postNotCreated, { key: ERROR_KEYS.forumPostNotCreated });
      }
      // Delete my data ran between the sign-in of this request and the first message.
      if (err instanceof NotApprovedError) throw new ApiError(403, 'forbidden', portalStrings.onlyMembers);
      throw err;
    }
    for (const m of rest) {
      try {
        await bridge.outbox.send(
          {
            approvedOnly: true,
            channelId: created.postId,
            authorIdentityId: viewer.identityId,
            content: m.content,
            replyToId: null,
            mentionedIdentityIds: m.mentioned,
            createdAt: deps.now(),
          },
          { username, prefix: '', allowedMentions: allowed(m) },
        );
      } catch (err) {
        // Delete my data meanwhile: nothing more of the person is written.
        if (err instanceof NotApprovedError) break;
        // The post is on Discord and the first message is in: a later piece missing must not invite a second post.
        deps.logger.error(
          { err, postId: created.postId },
          'portal forums: a later message of a post was not sent',
        );
        return this.fromDraft(viewer, body, {
          postId: created.postId,
          tagsApplied: created.tagsApplied,
          incomplete: true,
        });
      }
    }
    return this.fromDraft(viewer, body, { postId: created.postId, tagsApplied: created.tagsApplied });
  }

  /** The post exists: the draft it came from, if any, says so (best effort, never in the way of the post). */
  private async fromDraft(viewer: Viewer, body: CreatePostBody, made: CreatedPost): Promise<CreatedPost> {
    if (body.draftId) await this.d.writing?.published(viewer.identityId, body.draftId, made.postId);
    return made;
  }

  /** The forum, the post (of that forum) and what the person may do to it; 404 alike for what is not there or not seen. */
  private async target(viewer: Viewer, forumId: string, postId: string) {
    const { bridge, deps } = this.d;
    const place = bridge.linked.place(postId);
    if (place?.kind !== 'forum' || place.parentId !== forumId) throw notFound();
    const found = await bridge.access.inForum(viewer, forumId);
    const row = found ? await bridge.repo.forumPosts.get(postId) : null;
    if (!found || !row) throw notFound();
    return {
      found,
      row,
      can: postAbilities(row, viewer, found.forum, activeTimeout(viewer, deps.now()) !== null),
    };
  }

  /**
   * A change of a post on Discord, then in the portal. Pinning and locking need `moderate`; the rest `edit` (the author,
   * or a moderator). Every change made as a moderator leaves a row in the audit.
   */
  async change(who: PortalPerson, forumId: string, postId: string, body: ChangePostBody): Promise<void> {
    const { bridge, deps } = this.d;
    const viewer = viewerOf(who);
    const { row, can } = await this.target(viewer, forumId, postId);
    const moderating = body.pinned !== undefined || body.locked !== undefined;
    if (moderating ? !can.moderate : !can.edit) throw forbidden();
    await assertCanWrite(deps.db, viewer, deps.now());
    const changes: PostChanges = {};
    if (body.title !== undefined) changes.name = body.title;
    if (body.tags !== undefined) {
      const info = deps.gateway().forumInfo(forumId);
      changes.tagIds = editedTags(
        row.tagIds,
        body.tags,
        info?.tags ?? [],
        info?.requireTag ?? false,
        can.moderate,
      );
    }
    if (body.archived !== undefined) changes.archived = body.archived;
    if (body.pinned !== undefined) changes.pinned = body.pinned;
    if (body.locked !== undefined) changes.locked = body.locked;
    try {
      await bridge.posting.change(postId, changes);
    } catch (err) {
      throw this.refusal(err);
    }
    await this.audit(viewer, row, body, can.author && !row.locked);
  }

  /** A post deleted on Discord and in the portal: moderators only, always in the audit. */
  async remove(who: PortalPerson, forumId: string, postId: string): Promise<void> {
    const { bridge, deps } = this.d;
    const viewer = viewerOf(who);
    const { row, can } = await this.target(viewer, forumId, postId);
    if (!can.moderate) throw forbidden();
    await assertCanWrite(deps.db, viewer, deps.now());
    try {
      await bridge.posting.remove(postId);
    } catch (err) {
      throw this.refusal(err);
    }
    await this.record(viewer, row, 'delete');
  }

  /** What the person reads when Discord did not do it: gone (404), pinned halfway, refused, or no answer. */
  private refusal(err: unknown): unknown {
    if (err instanceof PostGoneError) return notFound();
    if (err instanceof PinFailedError) {
      return new UserFacingError(portalStrings.pinFailed, { key: ERROR_KEYS.forumPinFailed });
    }
    if (permanent(err))
      return new UserFacingError(portalStrings.forumRefused, { key: ERROR_KEYS.forumRefused });
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number' && status >= 500) {
      return new ApiError(503, 'discord_unavailable', portalStrings.discordUnavailable);
    }
    return err;
  }

  /** The rows of the audit of a change made as a moderator: on a post of someone else, or a pin or a lock. */
  private async audit(
    viewer: Viewer,
    row: ForumPostRow,
    body: ChangePostBody,
    author: boolean,
  ): Promise<void> {
    const actions: string[] = [];
    if (body.pinned !== undefined) actions.push(body.pinned ? 'pin' : 'unpin');
    if (body.locked !== undefined) actions.push(body.locked ? 'lock' : 'unlock');
    if (!author && body.archived !== undefined) actions.push(body.archived ? 'close' : 'reopen');
    if (!author && (body.title !== undefined || body.tags !== undefined)) actions.push('edit');
    for (const action of actions) await this.record(viewer, row, action);
  }

  private async record(viewer: Viewer, row: ForumPostRow, action: string): Promise<void> {
    await this.d.deps.audit.record({
      actorId: viewer.identityId,
      action: `portal.forum.post.${action}`,
      target: `<#${row.threadId}>`,
      details: { forum: `<#${row.forumId}>`, title: row.title },
      allianceId: null,
    });
  }
}
