import type { WritingImage } from '../../../adapters/writing.ts';
import { ERROR_KEYS } from '../../../core/errorKeys.ts';
import { UserFacingError } from '../../../core/errors.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { viewerOf, type Viewer } from '../../bridge/access.ts';
import { KeyedQueue } from '../../bridge/queue.ts';
import type { BridgeMessageRow } from '../../bridge/repo.ts';
import type { BridgeServices } from '../../bridge/services.ts';
import { MAX_DRAFT_MESSAGES } from '../../writing/answer.ts';
import { imageOf, MAX_PORTAL_IMAGES } from '../../writing/images.ts';
import { englishName } from '../../writing/languages.ts';
import type { WriteOutcome, WritingDraft, WritingService } from '../../writing/writingService.ts';
import type { PortalWritingDraft, SavedWritingUpdate, WritingDraftBody } from '../api/types.ts';
import type { PortalPerson } from '../auth/portalAuth.ts';
import type { PortalDeps } from '../deps.ts';
import { activeTimeout, assertCanWrite, writeBlockedUntil } from '../silence.ts';
import { portalStrings } from '../strings.ts';
import { postAbilities } from './forumList.ts';
import type { ChatWriter } from './writer.ts';

/** How many messages of a post are read to find its body and whether others answered after it. */
const READ_POST = 40;

export interface DraftWriterDeps {
  deps: PortalDeps;
  bridge: BridgeServices;
  writer: ChatWriter;
  writing: WritingService;
}

/** The body of a post: its first message and the ones right after it by the same author, as Discord has them. */
export function postBody(rows: readonly BridgeMessageRow[]): BridgeMessageRow[] {
  const sent = rows.filter((r) => r.status === 'sent');
  const first = sent[0];
  if (!first) return [];
  const author = (r: BridgeMessageRow) =>
    r.viaPortal ? `p:${r.authorIdentityId}` : `d:${r.authorDiscordId}`;
  const out: BridgeMessageRow[] = [];
  for (const r of sent) {
    if (author(r) !== author(first)) break;
    out.push(r);
  }
  return out;
}

/**
 * Whether Save, which writes message N of the update over message N of the body, keeps what it cannot write: a
 * message of only images stays empty in its place, and an empty message of the update is only such a one (Discord
 * takes no message without text or files, and the portal empties none). An edit changes only the text and the files
 * of an edited message stay, so a body with files keeps its number of messages: one fewer or one more shifts the text
 * after it onto the files of another message, and a message Save deletes would take its files with it.
 */
function keepsInPlace(rows: readonly BridgeMessageRow[], messages: readonly string[]): boolean {
  const blank = (i: number) => rows[i]?.content.trim() === '';
  for (let i = 0; i < Math.max(rows.length, messages.length); i++) {
    if (blank(i) !== (messages[i] === '')) return false;
  }
  return messages.length === rows.length || rows.every((r) => r.attachments.length === 0);
}

const notFound = () => new ApiError(404, 'not_found', webStrings.notFound);
const forbidden = () => new ApiError(403, 'forbidden', portalStrings.forbidden);
const expired = () => new ApiError(410, 'draft_expired', portalStrings.draftExpired);

/** The error of a request the assistant did not write. */
function refusal(outcome: Exclude<WriteOutcome, { kind: 'written' }>): ApiError {
  switch (outcome.kind) {
    case 'budget':
      return new ApiError(503, 'ai_paused', portalStrings.writingPaused, {
        params: { date: outcome.until.toISOString().slice(0, 10) },
      });
    case 'limited':
      return new ApiError(429, 'ai_limit', portalStrings.writingLimit, {
        params: { minutes: Math.ceil(outcome.retryAfterSeconds / 60) },
        retryAfter: outcome.retryAfterSeconds,
      });
    case 'no_credits':
      return new ApiError(402, 'ai_no_credits', portalStrings.writingNoCredits);
    case 'busy':
      return new ApiError(429, 'rate_limited', portalStrings.slowDown, { retryAfter: 5 });
    case 'refused':
      return new ApiError(422, 'ai_refused', portalStrings.writingRefused);
    case 'invalid':
      return new ApiError(422, 'ai_invalid', portalStrings.writingInvalid);
    case 'unavailable':
      return new ApiError(503, 'ai_unavailable', portalStrings.writingUnavailable);
  }
}

/** The writing help of the portal: who may ask, with what, and the Save of an update. */
export class DraftWriter {
  private readonly d: DraftWriterDeps;
  /** One Save at a time per post; the bot is one process, so a queue in memory is enough. */
  private readonly saving = new KeyedQueue();

  constructor(d: DraftWriterDeps) {
    this.d = d;
  }

  async request(who: PortalPerson, body: WritingDraftBody): Promise<PortalWritingDraft> {
    const { bridge, deps, writing } = this.d;
    const viewer = viewerOf(who);
    const now = deps.now();
    const found = await bridge.access.inForum(viewer, body.forumId);
    if (!found) throw notFound();
    const notes = body.notes.trim();
    // The screenshots are read only once every check passed: a refused request reads no file.
    if (body.kind === 'create') {
      if (!found.forum.createPost || activeTimeout(viewer, now) !== null) throw forbidden();
      await assertCanWrite(deps.db, viewer, now);
      const images = await this.images(viewer, body.uploadIds ?? [], now);
      const info = deps.gateway().forumInfo(body.forumId);
      const tags = (info?.tags ?? [])
        .filter((t) => !t.moderated || found.forum.moderate)
        .map(({ id, name }) => ({ id, name }));
      const outcome = await writing.write({
        identityId: viewer.identityId,
        origin: 'portal',
        forumId: body.forumId,
        postId: null,
        language: body.language,
        input: {
          kind: 'create',
          language: englishName(body.language),
          title: body.title?.trim() || null,
          tags,
          tagRequired: info?.requireTag ?? false,
          notes,
          images,
        },
        current: null,
      });
      if (outcome.kind !== 'written') throw refusal(outcome);
      return present(outcome.draft, { saveable: false, currentFiles: null });
    }
    // Silenced: no call of the model (and no reading of the post on Discord) for an update Save could not write.
    await assertCanWrite(deps.db, viewer, now);
    const { rows } = await this.post(viewer, body.forumId, body.postId);
    const images = await this.images(viewer, body.uploadIds ?? [], now);
    const outcome = await writing.write({
      identityId: viewer.identityId,
      origin: 'portal',
      forumId: body.forumId,
      postId: body.postId,
      language: body.language,
      input: {
        kind: 'update',
        language: englishName(body.language),
        post: rows.map((r) => r.content),
        notes,
        images,
      },
      current: rows.map((r) => ({ id: String(r.id), content: r.content })),
    });
    if (outcome.kind !== 'written') throw refusal(outcome);
    return present(outcome.draft, await this.saveable(viewer, outcome.draft));
  }

  async get(who: PortalPerson, id: string): Promise<PortalWritingDraft> {
    const viewer = viewerOf(who);
    const draft = await this.d.writing.draft(viewer.identityId, id);
    if (draft === null) throw notFound();
    if (draft === 'expired') throw expired();
    return present(
      draft,
      draft.kind === 'update' ? await this.saveable(viewer, draft) : { saveable: false, currentFiles: null },
    );
  }

  async save(who: PortalPerson, id: string): Promise<SavedWritingUpdate> {
    const viewer = viewerOf(who);
    const draft = await this.d.writing.draft(viewer.identityId, id);
    if (draft === null) throw notFound();
    if (draft === 'expired') throw expired();
    if (draft.kind !== 'update' || draft.postId === null) throw notFound();
    const postId = draft.postId;
    // From the check of the post to the mark of the draft, one Save at a time per post: the second one reads the post
    // again and finds it changed, instead of adding the new messages twice.
    const done = await this.saving.run(postId, async () => {
      const state = await this.state(viewer, draft);
      if (state.kind === 'changed') {
        throw new UserFacingError(portalStrings.writingPostChanged, { key: ERROR_KEYS.writingPostChanged });
      }
      if (state.kind === 'not_saveable') {
        throw new UserFacingError(portalStrings.writingNotSaveable, { key: ERROR_KEYS.writingNotSaveable });
      }
      const applied = await this.d.writer.applyUpdate(who, postId, state.rows, draft.messages);
      await this.d.writing.published(viewer.identityId, draft.id, postId);
      return applied;
    });
    return done.incomplete ? { incomplete: true } : {};
  }

  /** A post the person may ask an update of (its author, or who moderates the forum), with the body of the post. */
  private async post(viewer: Viewer, forumId: string, postId: string) {
    const { bridge, deps } = this.d;
    const place = bridge.linked.place(postId);
    if (place?.kind !== 'forum' || place.parentId !== forumId) throw notFound();
    const found = await bridge.access.inForum(viewer, forumId);
    const row = found ? await bridge.repo.forumPosts.get(postId) : null;
    if (!found || !row) throw notFound();
    const can = postAbilities(row, viewer, found.forum, activeTimeout(viewer, deps.now()) !== null);
    if (!can.edit) throw forbidden();
    // The body is read from the messages of the portal: without the history of the post they could be only its first.
    if (!row.historyLoaded && !(await bridge.links.loadHistory(postId))) {
      throw new ApiError(503, 'discord_unavailable', portalStrings.discordUnavailable);
    }
    const all = await bridge.repo.after([postId], 0, viewer.identityId, READ_POST);
    const rows = postBody(all);
    if (rows.length === 0) throw notFound();
    if (rows.length > MAX_DRAFT_MESSAGES) {
      throw new UserFacingError(portalStrings.writingPostTooLong, { key: ERROR_KEYS.writingPostTooLong });
    }
    const answered = all.some((r) => r.status === 'sent' && !rows.includes(r));
    return { rows, answered };
  }

  /**
   * Whether Save can write this update now: every message of the body is the person's, from the portal and on
   * Discord; the body is the one the model got; the update keeps the messages Save cannot write in place
   * (`keepsInPlace`); the person may still write in the post; and no new message would go after the answers of others.
   */
  private async state(
    viewer: Viewer,
    draft: WritingDraft,
  ): Promise<{ kind: 'ok'; rows: BridgeMessageRow[] } | { kind: 'changed' } | { kind: 'not_saveable' }> {
    if (draft.postId === null || draft.current === null) return { kind: 'not_saveable' };
    let read: { rows: BridgeMessageRow[]; answered: boolean };
    try {
      read = await this.post(viewer, draft.forumId, draft.postId);
    } catch (err) {
      // The body grew past what a draft holds: the post changed. Gone, or no longer the person's to edit: not saveable.
      // Anything else (the database, Discord) is an error, not an answer.
      if (err instanceof UserFacingError && err.detail?.key === ERROR_KEYS.writingPostTooLong) {
        return { kind: 'changed' };
      }
      if (err instanceof UserFacingError) return { kind: 'not_saveable' };
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        return { kind: 'not_saveable' };
      }
      throw err;
    }
    const { rows, answered } = read;
    const same =
      rows.length === draft.current.length &&
      rows.every(
        (r, i) => String(r.id) === draft.current?.[i]?.id && r.content === draft.current[i]?.content,
      );
    if (!same) return { kind: 'changed' };
    const own = rows.every(
      (r) => r.viaPortal && r.authorIdentityId === viewer.identityId && r.discordMessageId !== null,
    );
    if (!own || !keepsInPlace(rows, draft.messages)) return { kind: 'not_saveable' };
    const place = await this.d.bridge.access.inChannel(viewer, draft.postId);
    const grows = draft.messages.length > rows.length;
    if (!place?.can.write || (grows && answered)) return { kind: 'not_saveable' };
    // Silenced, or in a timeout of Discord: Save would be refused.
    if ((await writeBlockedUntil(this.d.deps.db, viewer, this.d.deps.now())) !== null) {
      return { kind: 'not_saveable' };
    }
    return { kind: 'ok', rows };
  }

  /** Whether Save can write the update, and which messages of the post have files (the ones Save leaves in place). */
  private async saveable(viewer: Viewer, draft: WritingDraft): Promise<Saveable> {
    const state = await this.state(viewer, draft);
    if (state.kind !== 'ok') return { saveable: false, currentFiles: null };
    const files = new Map(state.rows.map((r) => [String(r.id), r.attachments.length > 0]));
    return { saveable: true, currentFiles: (draft.current ?? []).map((c) => files.get(c.id) ?? false) };
  }

  /** The screenshots of the person, uploaded within the hour and not used by a message, as the model reads them. */
  private async images(viewer: Viewer, ids: readonly string[], now: Date): Promise<WritingImage[]> {
    if (ids.length === 0) return [];
    const { uploads } = this.d.bridge;
    await uploads.check(viewer.identityId, ids, now, MAX_PORTAL_IMAGES);
    const files = await uploads.filesOf(viewer.identityId, ids);
    return files.map((f) => {
      const image = imageOf(f.data);
      if (typeof image === 'string') {
        throw new UserFacingError(portalStrings.writingImageTooBig, { key: ERROR_KEYS.writingImageTooBig });
      }
      return image;
    });
  }
}

/** What the portal shows of an update beside its texts. */
interface Saveable {
  saveable: boolean;
  currentFiles: boolean[] | null;
}

function present(draft: WritingDraft, { saveable, currentFiles }: Saveable): PortalWritingDraft {
  return {
    id: draft.id,
    kind: draft.kind,
    forumId: draft.forumId,
    postId: draft.postId,
    language: draft.language,
    title: draft.title,
    tagIds: draft.tagIds,
    messages: draft.messages,
    changes: draft.changes,
    questions: draft.questions,
    current: draft.current?.map((c) => c.content) ?? null,
    saveable,
    currentFiles,
    expiresAt: draft.expiresAt.toISOString(),
  };
}
