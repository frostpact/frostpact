import { and, count, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import type { TokenUsage } from '../../adapters/translation.ts';
import type { Db } from '../../core/db/client.ts';
import { aiUsage, translationReplies, translationRequests, translations } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { CachedTranslation, MonthUsage, NewTranslation } from './types.ts';

export class TranslateRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // Cache

  /** The kept translation of this text of the message; null when there is none or the message was edited. */
  async cached(messageId: string, targetLang: string, sourceHash: string): Promise<CachedTranslation | null> {
    const [row] = await this.db
      .select()
      .from(translations)
      .where(and(eq(translations.messageId, messageId), eq(translations.targetLang, targetLang)));
    if (!row || row.sourceHash !== sourceHash) return null;
    return { sourceLang: row.sourceLang, alreadyInTarget: row.alreadyInTarget, text: row.text };
  }

  /** Keeps a translation, replacing the one of an earlier text of the same message. */
  async keep(t: NewTranslation): Promise<void> {
    await this.db
      .insert(translations)
      .values(t)
      .onConflictDoUpdate({
        target: [translations.messageId, translations.targetLang],
        set: {
          authorId: t.authorId,
          sourceHash: t.sourceHash,
          sourceLang: t.sourceLang,
          alreadyInTarget: t.alreadyInTarget,
          text: t.text,
          createdAt: t.createdAt,
        },
      });
  }

  // Hourly limit

  async requestsSince(identityId: IdentityId, since: Date): Promise<number> {
    const [row] = await this.db
      .select({ n: count() })
      .from(translationRequests)
      .where(and(eq(translationRequests.identityId, identityId), gte(translationRequests.at, since)));
    return row?.n ?? 0;
  }

  async addRequest(identityId: IdentityId, at: Date): Promise<void> {
    await this.db.insert(translationRequests).values({ identityId, at });
  }

  // Monthly budget (the row of the translations in ai_usage)

  async usage(month: string): Promise<MonthUsage | null> {
    const [row] = await this.db
      .select()
      .from(aiUsage)
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, 'translate')));
    return row ?? null;
  }

  /** Adds the usage of one call in a single statement, so calls that end together all count. */
  async addUsage(
    month: string,
    usage: Pick<TokenUsage, 'inputTokens' | 'outputTokens' | 'costUsd'>,
  ): Promise<MonthUsage> {
    const [row] = await this.db
      .insert(aiUsage)
      .values({
        month,
        feature: 'translate',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: usage.costUsd,
      })
      .onConflictDoUpdate({
        target: [aiUsage.month, aiUsage.feature],
        set: {
          inputTokens: sql`${aiUsage.inputTokens} + excluded.input_tokens`,
          outputTokens: sql`${aiUsage.outputTokens} + excluded.output_tokens`,
          costUsd: sql`${aiUsage.costUsd} + excluded.cost_usd`,
        },
      })
      .returning();
    if (!row) throw new Error(`ai_usage ${month} not written`);
    return row;
  }

  /** True only for the first caller: the 80% alert goes out once a month. */
  async markWarned(month: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(aiUsage)
      .set({ warnedAt: at })
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, 'translate'), isNull(aiUsage.warnedAt)))
      .returning({ month: aiUsage.month });
    return rows.length > 0;
  }

  /** True only for the first caller: the "budget spent" alert goes out once a month. */
  async markExhausted(month: string, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(aiUsage)
      .set({ exhaustedAt: at })
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, 'translate'), isNull(aiUsage.exhaustedAt)))
      .returning({ month: aiUsage.month });
    return rows.length > 0;
  }

  /**
   * The alert marked at `at` was not posted: the mark goes, so the next markWarned / markExhausted of the month gets
   * true again. A mark of another time stays.
   */
  async releaseAlert(month: string, alert: 'warned' | 'exhausted', at: Date): Promise<void> {
    const column = alert === 'warned' ? aiUsage.warnedAt : aiUsage.exhaustedAt;
    await this.db
      .update(aiUsage)
      .set(alert === 'warned' ? { warnedAt: null } : { exhaustedAt: null })
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, 'translate'), eq(column, at)));
  }

  // Public replies

  /**
   * Takes the public translation of a message into a language. Returns the token of the claim, the time it was taken
   * (`at`), or null while another one is on show. A claim older than `staleBefore` (a reply that was never deleted,
   * e.g. the bot stopped in between) is taken over: from then on the token of the old claim does nothing.
   */
  async claimReply(
    messageId: string,
    targetLang: string,
    channelId: string,
    at: Date,
    staleBefore: Date,
  ): Promise<Date | null> {
    const [row] = await this.db
      .insert(translationReplies)
      .values({ messageId, targetLang, channelId, replyId: null, createdAt: at })
      .onConflictDoUpdate({
        target: [translationReplies.messageId, translationReplies.targetLang],
        set: { channelId, replyId: null, createdAt: at },
        setWhere: lt(translationReplies.createdAt, staleBefore),
      })
      .returning({ createdAt: translationReplies.createdAt });
    return row?.createdAt ?? null;
  }

  /** Saves the id of the posted reply, if the claim is still the one with this token. */
  async setReply(messageId: string, targetLang: string, token: Date, replyId: string): Promise<void> {
    await this.db
      .update(translationReplies)
      .set({ replyId })
      .where(this.claim(messageId, targetLang, token));
  }

  /** Frees the claim with this token; a newer claim, taken over after it went stale, stays. */
  async releaseReply(messageId: string, targetLang: string, token: Date): Promise<void> {
    await this.db.delete(translationReplies).where(this.claim(messageId, targetLang, token));
  }

  // Cleanup

  /** Translations older than `cacheBefore`; requests and claims older than `rowsBefore`. */
  async purge(cacheBefore: Date, rowsBefore: Date): Promise<{ translations: number; requests: number }> {
    const gone = await this.db
      .delete(translations)
      .where(lt(translations.createdAt, cacheBefore))
      .returning({ id: translations.messageId });
    const requests = await this.db
      .delete(translationRequests)
      .where(lt(translationRequests.at, rowsBefore))
      .returning({ id: translationRequests.id });
    await this.db.delete(translationReplies).where(lt(translationReplies.createdAt, rowsBefore));
    return { translations: gone.length, requests: requests.length };
  }

  /** Delete my data: the translations of the user's messages and their requests. */
  async eraseUser(identityId: IdentityId): Promise<void> {
    await this.db.delete(translations).where(eq(translations.authorId, identityId));
    await this.db.delete(translationRequests).where(eq(translationRequests.identityId, identityId));
  }

  private claim(messageId: string, targetLang: string, token: Date) {
    return and(
      eq(translationReplies.messageId, messageId),
      eq(translationReplies.targetLang, targetLang),
      eq(translationReplies.createdAt, token),
    );
  }
}
