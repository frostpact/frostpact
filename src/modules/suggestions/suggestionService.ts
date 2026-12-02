import { bestEffort } from '../../core/bestEffort.ts';
import { auditOrigin } from '../../core/audit.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { PostChanges } from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { canChangeSuggestionStatus, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import { unix } from '../structure/duration.ts';
import { structureStrings } from '../structure/strings.ts';
import type { SuggestionsDeps } from './deps.ts';
import { statusDm, statusNotice, suggestionMessage } from './render.ts';
import {
  canTakePart,
  isClosed,
  nextPostAt,
  parseDescription,
  parseReason,
  parseTitle,
  retag,
} from './rules.ts';
import { suggestionsStrings as s } from './strings.ts';
import type { CreateResult } from './suggestionRepo.ts';
import {
  SUGGESTION_STATUSES,
  type SuggestionInput,
  type SuggestionRow,
  type SuggestionStatus,
  type VoteValue,
} from './types.ts';

/** The #suggestions forum: publishing, votes, statuses and the author lookup. */
export class SuggestionService {
  private readonly deps: SuggestionsDeps;

  constructor(deps: SuggestionsDeps) {
    this.deps = deps;
  }

  /** Before the form: may the actor post now? Reads only (database and caches), so the modal opens in time. */
  async prepareNew(actor: Actor, now = new Date()): Promise<void> {
    if (!canTakePart(actor))
      throw new UserFacingError(s.membersOnly, { key: ERROR_KEYS.suggestionMembersOnly });
    await this.forumTags();
    const retryAt = nextPostAt(await this.deps.repo.lastCreatedAt(actor.identityId), now);
    if (retryAt) throw tooSoon(retryAt);
  }

  /** The post in #suggestions with the Open tag and the tag of the author's alliance, then the audit. */
  async create(actor: Actor, input: SuggestionInput, now = new Date()): Promise<SuggestionRow> {
    if (!canTakePart(actor))
      throw new UserFacingError(s.membersOnly, { key: ERROR_KEYS.suggestionMembersOnly });
    const title = parseTitle(input.title);
    const body = parseDescription(input.description);
    const { forumId, tags } = await this.forumTags();
    const openTag = tags.get(s.statusLabel.open);
    if (!openTag) throw new UserFacingError(structureStrings.runSetupFirst);
    const alliance = actor.allianceId === null ? null : await this.deps.alliances.findById(actor.allianceId);
    const allianceTag = alliance ? tags.get(alliance.tag) : undefined;
    const gw = this.deps.gateway();
    // The server name at publication signs the post; an anonymous one is never read.
    let authorName: string | null = null;
    if (!input.anonymous) {
      if (actor.discordUserId === null) {
        // A member of the portal without Discord signs as Discord names them elsewhere: "{nickname} (portal)".
        authorName = `${await this.deps.identities.nickname(actor.identityId)} (portal)`;
      } else {
        const member = await gw.getMember(actor.discordUserId);
        if (!member) throw new UserFacingError(coreStrings.guildOnly);
        authorName = member.displayName;
      }
    }
    const { anonymous } = input;
    const created: { postId?: string } = {};
    let result: CreateResult;
    try {
      result = await this.deps.repo.create(
        {
          allianceId: alliance?.id ?? null,
          authorId: actor.identityId,
          anonymous,
          title,
          body,
          authorName,
          now,
        },
        async (id) => {
          const view = { id, anonymous, body, authorName, status: 'open' as const, statusReason: null };
          const postId = await gw.createPost(forumId, {
            name: title,
            message: suggestionMessage(view, { up: 0, down: 0 }),
            tagIds: allianceTag ? [openTag, allianceTag] : [openTag],
          });
          created.postId = postId;
          return postId;
        },
      );
    } catch (err) {
      // The row is gone with the transaction: the post must go too.
      const { postId } = created;
      if (postId) await bestEffort(this.deps.logger, 'suggestion post cleanup', () => gw.deletePost(postId));
      if (anonymous && !(err instanceof UserFacingError)) throw anonymousFailure(err);
      throw err;
    }
    if (result.kind === 'tooSoon') throw tooSoon(result.retryAt);
    const { suggestion } = result;
    const entry = {
      // #bot-log never names the author of an anonymous suggestion: /suggestion author does.
      actorId: anonymous ? null : actor.identityId,
      action: 'suggestion.create',
      target: `suggestion #${suggestion.id}`,
      details: {
        ...(alliance ? { alliance: alliance.tag } : {}),
        ...(anonymous ? { anonymous: 'yes' } : {}),
      },
      allianceId: suggestion.allianceId,
    };
    // Not even "via portal" for an anonymous one: it would narrow the author to the people of the portal.
    if (anonymous) await auditOrigin.exit(() => this.deps.audit.record(entry));
    else await this.deps.audit.record(entry);
    return suggestion;
  }

  /** A suggestion the actor may vote on now: a member, a suggestion not closed, its post still there. */
  private async votable(actor: Actor, suggestionId: number): Promise<SuggestionRow> {
    if (!canTakePart(actor))
      throw new UserFacingError(s.membersOnly, { key: ERROR_KEYS.suggestionMembersOnly });
    const suggestion = await this.find(suggestionId);
    if (isClosed(suggestion.status)) {
      throw new UserFacingError(s.votesClosed, { key: ERROR_KEYS.suggestionVotesClosed });
    }
    if (!(await this.deps.gateway().getPost(suggestion.threadId))) {
      throw new UserFacingError(s.postGone, { key: ERROR_KEYS.suggestionPostGone });
    }
    return suggestion;
  }

  /** 👍 or 👎 by the actor; then the first message shows the counts read back from the database. */
  async vote(actor: Actor, suggestionId: number, clicked: VoteValue): Promise<VoteValue | null> {
    const suggestion = await this.votable(actor, suggestionId);
    const vote = await this.deps.repo.vote(suggestion.id, actor.identityId, clicked);
    // Reads the row again after saving the vote, so a status change committed meanwhile is drawn.
    const current = await this.deps.repo.get(suggestion.id);
    if (current) await this.refresh(current);
    return vote;
  }

  /** The vote of the portal: set, changed or taken away; the first message shows the new counts. */
  async setVote(actor: Actor, suggestionId: number, value: VoteValue | null): Promise<VoteValue | null> {
    const suggestion = await this.votable(actor, suggestionId);
    await this.deps.repo.setVote(suggestion.id, actor.identityId, value);
    const current = await this.deps.repo.get(suggestion.id);
    if (current) await this.refresh(current);
    return value;
  }

  /** Delete my data: the user's votes are deleted and the suggestions they voted on show the new counts. */
  async eraseVotes(identityId: IdentityId): Promise<void> {
    for (const id of await this.deps.repo.deleteVotesOf(identityId)) {
      const suggestion = await this.deps.repo.get(id);
      if (suggestion)
        await bestEffort(this.deps.logger, 'suggestion refresh', () => this.refresh(suggestion));
    }
  }

  /** The suggestion of the post where /suggestion status is used. */
  async inThread(channelId: string | null): Promise<SuggestionRow> {
    const suggestion = channelId === null ? null : await this.deps.repo.byThread(channelId);
    if (!suggestion) throw new UserFacingError(s.notASuggestion);
    return suggestion;
  }

  /** Before the Change status form: the suggestion, when the actor may change its status. */
  async statusForm(actor: Actor, suggestionId: number): Promise<SuggestionRow> {
    const suggestion = await this.find(suggestionId);
    if (!canChangeSuggestionStatus(actor, suggestion.allianceId)) {
      throw new UserFacingError(coreStrings.noPermission);
    }
    return suggestion;
  }

  /**
   * Any status, also back to an earlier one. The status tag, the first message, a line in the post and the lock
   * (Rejected and Done) are changed inside the transaction that saves the status; then the author gets a DM, also
   * when the suggestion is anonymous, and the change goes to the audit.
   */
  async setStatus(
    actor: Actor,
    suggestionId: number,
    status: SuggestionStatus,
    reasonInput: string,
  ): Promise<SuggestionRow> {
    const current = await this.statusForm(actor, suggestionId);
    const reason = parseReason(reasonInput);
    const gw = this.deps.gateway();
    const { tags } = await this.forumTags();
    const changedBy = await this.deps.identities.discordText({
      id: actor.identityId,
      discordUserId: actor.discordUserId,
    });
    const statusTags = new Map<SuggestionStatus, string>();
    for (const each of SUGGESTION_STATUSES) {
      const id = tags.get(s.statusLabel[each]);
      if (id) statusTags.set(each, id);
    }
    if (!statusTags.has(status)) throw new UserFacingError(structureStrings.runSetupFirst);
    const updated = await this.deps.repo.setStatus(current.id, status, reason, async (suggestion, counts) => {
      // Read inside the transaction, which holds the row: a change saved meanwhile is already on the post, so a
      // failure puts back what that change left, never an older state (reproduced in a test).
      const post = await gw.getPost(suggestion.threadId);
      if (!post) throw new UserFacingError(s.postGone, { key: ERROR_KEYS.suggestionPostGone });
      const changes: PostChanges = {
        tagIds: retag(post.tagIds, statusTags, status),
        locked: isClosed(status),
      };
      const before: PostChanges = { tagIds: post.tagIds, locked: post.locked };
      // The bot writes while the post is open: it opens before the messages and locks after them. When the new
      // status is closed and the post is already locked, only the lock is lifted before the messages.
      const changedFirst = !changes.locked || post.locked;
      try {
        if (!changes.locked) await this.changePost(suggestion.threadId, changes);
        else if (post.locked) await this.changePost(suggestion.threadId, { locked: false });
        await gw.editMessage(suggestion.threadId, suggestion.threadId, suggestionMessage(suggestion, counts));
        await gw.sendMessage(suggestion.threadId, statusNotice(status, changedBy, reason));
        if (changes.locked) await this.changePost(suggestion.threadId, changes);
      } catch (err) {
        // The status is not saved: the post gets back the tags and the lock it had.
        if (changedFirst) {
          await bestEffort(this.deps.logger, 'suggestion post restore', () =>
            gw.updatePost(suggestion.threadId, before),
          );
        }
        throw err;
      }
    });
    if (!updated) throw new UserFacingError(s.notFound(suggestionId), { key: ERROR_KEYS.suggestionNotFound });
    try {
      // Read inside the try: the status is saved, so a failed read only skips the DM, never the audit.
      const author = await this.deps.identities.person(updated.authorId);
      // An author without Discord (a portal member) has no DM: the portal tells them.
      if (author?.discordUserId)
        await gw.sendDm(author.discordUserId, statusDm(updated.title, status, reason));
      else if (author) {
        await this.deps.notices.send(
          {
            kind: 'suggestion.status',
            suggestionId: updated.id,
            identityId: author.id,
            title: updated.title,
            status,
            reason,
          },
          this.deps.logger,
        );
      }
    } catch (err) {
      // The raw error is not logged: the errors of discord.js carry the request body, and the request that opens
      // the DM channel has the author id in it (the log would name the author of an anonymous suggestion).
      const { name, code, status: httpStatus } = err as { name?: unknown; code?: unknown; status?: unknown };
      this.deps.logger.warn(
        { suggestionId: updated.id, name, code, status: httpStatus },
        'suggestion status DM failed',
      );
    }
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'suggestion.status',
      target: `suggestion #${updated.id}`,
      details: { status: s.statusLabel[status] },
      allianceId: updated.allianceId,
    });
    return updated;
  }

  /** /suggestion author (Admins): who posted a suggestion. Logged before the answer, also when there is none. */
  async authorOf(actor: Actor, suggestionId: number): Promise<SuggestionRow> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const suggestion = await this.deps.repo.get(suggestionId);
    const result = suggestion === null ? 'not found' : suggestion.anonymous ? 'anonymous' : 'signed';
    // It names who wrote an anonymous suggestion: a row of the Admins only, without an alliance.
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'suggestion.author_lookup',
      target: `suggestion #${suggestionId}`,
      details: { result },
    });
    if (!suggestion)
      throw new UserFacingError(s.notFound(suggestionId), { key: ERROR_KEYS.suggestionNotFound });
    return suggestion;
  }

  private async changePost(threadId: string, changes: PostChanges): Promise<void> {
    if (!(await this.deps.gateway().updatePost(threadId, changes))) {
      throw new UserFacingError(s.postGone, { key: ERROR_KEYS.suggestionPostGone });
    }
  }

  /** The first message of the post with the counts in the database; false when it no longer exists. */
  private async refresh(suggestion: SuggestionRow): Promise<boolean> {
    const counts = await this.deps.repo.counts(suggestion.id);
    const message = suggestionMessage(suggestion, counts);
    return this.deps.gateway().editMessage(suggestion.threadId, suggestion.threadId, message);
  }

  private async find(id: number): Promise<SuggestionRow> {
    const suggestion = await this.deps.repo.get(id);
    if (!suggestion) throw new UserFacingError(s.notFound(id), { key: ERROR_KEYS.suggestionNotFound });
    return suggestion;
  }

  /** The forum and its tags by name; missing until /setup apply has created it (it needs Community). */
  private async forumTags(): Promise<{ forumId: string; tags: Map<string, string> }> {
    const forumId = await this.deps.setup.channelId('suggestions', null);
    const tags = forumId === null ? null : await this.deps.gateway().forumTags(forumId);
    if (forumId === null || tags === null) throw new UserFacingError(structureStrings.runSetupFirst);
    return { forumId, tags: new Map(tags.map((t) => [t.name, t.id])) };
  }
}

/**
 * The database driver puts the query parameters (author id, title, body) in the message of its errors, and the
 * router logs the error it catches: for an anonymous suggestion only a bare message and the Postgres code survive.
 */
function anonymousFailure(err: unknown): Error {
  const code = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return new Error(`could not save an anonymous suggestion${typeof code === 'string' ? ` (${code})` : ''}`);
}

function tooSoon(retryAt: Date): UserFacingError {
  return new UserFacingError(s.tooSoon(unix(retryAt)), {
    key: ERROR_KEYS.suggestionTooSoon,
    params: { time: retryAt.toISOString() },
  });
}
