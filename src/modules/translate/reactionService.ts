import { z } from 'zod';
import type { IdentityId } from '../../core/identity/types.ts';
import type { TranslateDeps } from './deps.ts';
import { publicReply } from './render.ts';
import type { TranslateService } from './translateService.ts';
import type { SourceMessage, TranslateOutcome } from './types.ts';

/** Deletes a public translation when its time is up (TRANSLATE_PUBLIC_TTL_MIN). */
export const DELETE_REPLY_JOB = 'translate.delete_reply';
const MINUTE = 60_000;
/** A claim this much older than the lifetime of a reply was never cleaned up: a new flag takes it over. */
const STALE_GRACE_MS = 5 * MINUTE;

/** A flag someone added to a message. */
export interface FlagReaction {
  identityId: IdentityId;
  /** The emoji as Discord names it: the flag itself for a unicode flag. */
  emoji: string;
  message: SourceMessage;
}

/** What became of a flag: posted, or why not (nothing public in that case: the reason is only logged). */
export type FlagResult =
  'posted' | 'not_a_flag' | 'on_show' | 'send_failed' | Exclude<TranslateOutcome['kind'], 'translated'>;

const deleteJobSchema = z.object({
  channelId: z.string(),
  replyId: z.string(),
  messageId: z.string(),
  language: z.string(),
  /** The token of the claim (ISO time). Jobs queued before the tokens have none. */
  claimedAt: z.string().optional(),
});

/** Flag reactions: a public translation in reply, one per message and language at a time. */
export class ReactionService {
  private readonly deps: TranslateDeps;
  private readonly translations: TranslateService;

  constructor(deps: TranslateDeps, translations: TranslateService) {
    this.deps = deps;
    this.translations = translations;
  }

  async onFlag(reaction: FlagReaction): Promise<FlagResult> {
    const { repo, scheduler, logger, publicTtlMin } = this.deps;
    const language = this.deps.flags.get(reaction.emoji);
    if (!language) return 'not_a_flag';
    const { message } = reaction;
    const now = this.deps.clock();
    const ttlMs = publicTtlMin * MINUTE;
    const staleBefore = new Date(now.getTime() - ttlMs - STALE_GRACE_MS);
    // While a translation of this message into this language is on show, another flag adds nothing.
    const token = await repo.claimReply(message.id, language, message.channelId, now, staleBefore);
    if (!token) return 'on_show';
    let replyId: string | null = null;
    try {
      const outcome = await this.translations.translate({
        identityId: reaction.identityId,
        mode: 'reaction',
        text: message.content,
        targetLanguage: language,
        message: { id: message.id, authorId: message.authorId },
      });
      if (outcome.kind !== 'translated') return outcome.kind;
      try {
        replyId = await this.deps
          .gateway()
          .replyTo(message.channelId, message.id, publicReply(outcome, language, publicTtlMin));
      } catch (err) {
        // No permission to write there, or the message was deleted meanwhile.
        logger.warn(
          { err, messageId: message.id, channelId: message.channelId },
          'could not post a translation',
        );
        return 'send_failed';
      }
      try {
        await repo.setReply(message.id, language, token, replyId);
        await scheduler.enqueue(
          DELETE_REPLY_JOB,
          new Date(now.getTime() + ttlMs),
          {
            channelId: message.channelId,
            replyId,
            messageId: message.id,
            language,
            claimedAt: token.toISOString(),
          },
          { dedupeKey: `${DELETE_REPLY_JOB}:${replyId}` },
        );
      } catch (err) {
        // Without its job the reply would stay forever: it goes now (best effort), and the error goes on. The claim
        // stays until it is stale, as after a restart in between.
        await this.deps
          .gateway()
          .deleteMessage(message.channelId, replyId)
          .catch((deleteErr: unknown) =>
            logger.warn(
              { err: deleteErr, messageId: message.id, channelId: message.channelId, replyId },
              'could not delete a translation left without its job',
            ),
          );
        throw err;
      }
      return 'posted';
    } finally {
      if (replyId === null) await repo.releaseReply(message.id, language, token);
    }
  }

  /**
   * The job: deletes the reply (already gone is fine) and frees the message for a new flag. A job queued before the
   * tokens frees nothing: its claim goes stale after TTL + 5 minutes and the next flag takes it over.
   */
  async deleteReply(payload: unknown): Promise<void> {
    const job = deleteJobSchema.parse(payload);
    await this.deps.gateway().deleteMessage(job.channelId, job.replyId);
    if (job.claimedAt)
      await this.deps.repo.releaseReply(job.messageId, job.language, new Date(job.claimedAt));
  }
}
