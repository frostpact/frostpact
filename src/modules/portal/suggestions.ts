import { portalAbilities } from '../../core/discordPermissions.ts';
import type { PermissionView, PostInfo } from '../../core/gateway/types.ts';
import { canChangeSuggestionStatus } from '../../core/permissions.ts';
import { ApiError, webStrings } from '../../core/web/errors.ts';
import { permissionsOf, viewerOf } from '../bridge/access.ts';
import { canTakePart, isClosed } from '../suggestions/rules.ts';
import type {
  PortalChannel,
  PortalSuggestion,
  PortalSuggestionList,
  PortalSuggestionStatus,
  PortalVote,
  SuggestionBody,
  SuggestionCreated,
  SuggestionStatusBody,
  VoteResult,
} from './api/types.ts';
import type { PortalPerson } from './auth/portalAuth.ts';
import type { PortalDeps, PortalSuggestionsParts } from './deps.ts';
import { bellText, cachedName } from './push/excerpt.ts';
import { listSuggestions } from './read/suggestions.ts';
import type { ChatServices } from './routes/services.ts';
import { assertCanWrite, writeBlockedUntil } from './silence.ts';
import { portalStrings } from './strings.ts';

const forbidden = () => new ApiError(403, 'forbidden', portalStrings.forbidden);

export interface PortalSuggestionsDeps {
  deps: PortalDeps;
  parts: PortalSuggestionsParts;
  /** Null without the bridge: no replies in the portal. */
  chat: ChatServices | null;
}

/** The suggestions of the portal: the service of the bot, the replies through the bridge. */
export class PortalSuggestions {
  private readonly d: PortalSuggestionsDeps;

  constructor(d: PortalSuggestionsDeps) {
    this.d = d;
  }

  /**
   * Who sees #suggestions on Discord sees them here: the forum and the view it was read with, else 403.
   * Without Discord the roles the sync would give decide. Every suggestion is in the one forum, so
   * who does not see it gets the same 403 for any id, there or not, before anything is read.
   */
  private async forum(who: PortalPerson): Promise<{ forumId: string; view: PermissionView }> {
    const forumId = await this.d.parts.forumId();
    if (forumId === null) throw forbidden();
    const view = await this.d.deps.gateway().permissionView();
    const forum = view.channels.get(forumId);
    // The same algorithm as the chat (permissionsOf), without the bridge: the suggestions work without the chat.
    if (!forum || !portalAbilities(permissionsOf(view, viewerOf(who), forum)).view) throw forbidden();
    return { forumId, view };
  }

  async list(
    who: PortalPerson,
    q: { status?: PortalSuggestionStatus; alliance?: string; before?: string },
  ): Promise<PortalSuggestionList> {
    await this.forum(who);
    const { deps } = this.d;
    const [active, until] = await Promise.all([
      deps.alliances.listActive(),
      writeBlockedUntil(deps.db, viewerOf(who), deps.now()),
    ]);
    const allianceId = q.alliance === undefined ? null : Number(q.alliance);
    // The filter offers the active alliances only (`alliances`): any other, such as a filter left on the page from before
    // an archive, is an empty page, not an error. Without the filter the suggestions of an archived alliance stay listed.
    const offered = allianceId === null || active.some((a) => a.id === allianceId);
    const { rows, hasMore } = offered
      ? await listSuggestions(deps.db, who.person.id, {
          status: q.status ?? null,
          allianceId,
          before: q.before === undefined ? null : Number(q.before),
        })
      : { rows: [], hasMore: false };
    return {
      suggestions: rows,
      hasMore,
      alliances: active.map((a) => ({ id: String(a.id), tag: a.tag })),
      // A silence stops a new suggestion; the 10 minutes are told by the error of the POST.
      canPost: until === null && canTakePart(who.actor),
    };
  }

  async get(who: PortalPerson, id: number): Promise<PortalSuggestion> {
    const { forumId, view } = await this.forum(who);
    const { repo } = this.d.parts;
    const s = await repo.get(id);
    // The page of a suggestion that is not there: a 404 the page turns into the list.
    if (!s) throw new ApiError(404, 'not_found', webStrings.notFound);
    const [counts, myVote, alliance] = await Promise.all([
      repo.counts(s.id),
      repo.voteOf(s.id, who.person.id),
      s.allianceId === null ? null : this.d.deps.alliances.findById(s.allianceId),
    ]);
    // The texts as the bell shows a reason (notices.ts): the names of the cache, never a snowflake or a uuid.
    const name = cachedName(this.d.deps.gateway());
    return {
      id: String(s.id),
      title: s.title,
      status: s.status,
      allianceTag: alliance?.tag ?? null,
      up: counts.up,
      down: counts.down,
      myVote,
      createdAt: s.createdAt.toISOString(),
      body: bellText(s.body, name),
      // Never who wrote an anonymous one: its author_name is null, its author_id never leaves.
      author: s.anonymous ? null : s.authorName,
      anonymous: s.anonymous,
      statusReason: s.statusReason === null ? null : bellText(s.statusReason, name),
      own: s.authorId === who.person.id,
      canVote: canTakePart(who.actor) && !isClosed(s.status),
      canChangeStatus: canChangeSuggestionStatus(who.actor, s.allianceId),
      thread: await this.thread(who, { threadId: s.threadId, title: s.title }, forumId, view),
    };
  }

  async create(who: PortalPerson, body: SuggestionBody): Promise<SuggestionCreated> {
    await this.forum(who);
    const { deps, parts } = this.d;
    const now = deps.now();
    // A silence or a timeout stops a new suggestion too.
    await assertCanWrite(deps.db, viewerOf(who), now);
    const s = await parts.service.create(
      who.actor,
      { title: body.title, description: body.description, anonymous: body.anonymous },
      now,
    );
    return { id: String(s.id) };
  }

  async vote(who: PortalPerson, id: number, value: PortalVote | null): Promise<VoteResult> {
    await this.forum(who);
    const { service, repo } = this.d.parts;
    await service.setVote(who.actor, id, value);
    // What the database holds now, not what was asked for: the vote of the person and the counts of everyone.
    const [counts, myVote] = await Promise.all([repo.counts(id), repo.voteOf(id, who.person.id)]);
    return { up: counts.up, down: counts.down, myVote };
  }

  async status(who: PortalPerson, id: number, body: SuggestionStatusBody): Promise<void> {
    await this.forum(who);
    await this.d.parts.service.setStatus(who.actor, id, body.status, body.reason);
  }

  /**
   * The replies of the post, linked when its page is opened. Null without the chat; with the post gone (its
   * row goes too); with the post unreadable now (Discord down, Missing Access: its row stays); with the post
   * in another forum than #suggestions of now (a /setup made the forum again: its thread would get the wrong parent); or
   * with no webhook of the forum. Named after the suggestion: a thread is not in the view.
   */
  private async thread(
    who: PortalPerson,
    post: { threadId: string; title: string },
    forumId: string,
    view: PermissionView,
  ): Promise<PortalChannel | null> {
    const chat = this.d.chat;
    if (chat === null) return null;
    const { threadId } = post;
    let info: PostInfo | null;
    try {
      info = await this.d.deps.gateway().getPost(threadId);
    } catch (err) {
      // Not read is not deleted: the page goes on without its replies.
      this.d.deps.logger.warn({ err, threadId }, 'portal suggestions: could not read the post');
      return null;
    }
    if (!info) {
      if (chat.bridge.linked.has(threadId)) await chat.bridge.links.dropDeleted(threadId);
      return null;
    }
    if (info.forumId !== forumId) return null;
    const link = await chat.bridge.links.linkThread(threadId, forumId).catch((err: unknown) => {
      // The page goes on without its replies, as when the post cannot be read; the next visit tries again.
      this.d.deps.logger.warn({ err, threadId }, 'portal suggestions: could not link the post');
      return 'failed' as const;
    });
    if (link === 'failed') return null;
    const place = await chat.reader.place(viewerOf(who), threadId, view);
    return place === null ? null : { ...place, name: post.title };
  }
}
