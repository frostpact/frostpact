import { ERROR_KEYS } from '../../../core/errorKeys.ts';
import { UserFacingError } from '../../../core/errors.ts';
import type { ForumTagInfo } from '../../../core/gateway/types.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { RateLimiter } from '../../../core/web/security.ts';
import { viewerOf } from '../../bridge/access.ts';
import { MAX_POST_TEXT, MAX_TEXT, allowedMentionsFor, webhookUsername } from '../../bridge/payload.ts';
import { PostNotCreatedError, type NewPostResult } from '../../bridge/posting.ts';
import { NotApprovedError } from '../../bridge/repo.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import type { CreatePostBody, CreatedPost } from '../api/types.ts';
import type { PortalPerson } from '../auth/portalAuth.ts';
import type { PortalDeps } from '../deps.ts';
import { activeTimeout, assertCanWrite } from '../silence.ts';
import { portalStrings } from '../strings.ts';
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

export interface PostWriterDeps {
  deps: PortalDeps;
  bridge: BridgeServices;
  /** The names and the mentions, as the chat writes them. */
  writer: ChatWriter;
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
        throw err;
      }
    }
    return { postId: created.postId, tagsApplied: created.tagsApplied };
  }
}
