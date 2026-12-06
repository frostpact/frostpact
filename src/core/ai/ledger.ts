import { and, count, eq, gte, isNull, lt, min, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { aiCalls, aiUsage, type AI_OUTCOMES } from '../db/schema.ts';
import type { IdentityId } from '../identity/types.ts';
import type { AiModelId, Effort, TokenUsage } from './models.ts';
import type { AiFeature } from './settings.ts';

export type AiOutcome = (typeof AI_OUTCOMES)[number];
/** What a feature adds to a row of ai_calls: never a text of a person. */
export type AiCallDetails = Record<string, string | number | boolean | null>;

/** The rows of ai_calls are kept this many calendar months. */
export const AI_CALLS_KEEP_MONTHS = 13;

/** The month of the budget: its first day, in UTC (the budget starts again on the 1st). */
export function monthOf(at: Date): string {
  return `${at.toISOString().slice(0, 7)}-01`;
}

/** The same time AI_CALLS_KEEP_MONTHS months before; a day the month does not have becomes its last one. */
export function callsCutoff(now: Date): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() - AI_CALLS_KEEP_MONTHS;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(now.getUTCDate(), lastDay),
      now.getUTCHours(),
      now.getUTCMinutes(),
      now.getUTCSeconds(),
      now.getUTCMilliseconds(),
    ),
  );
}

/** One request of a feature: answered, failed, served from a cache, or stopped before the model. */
export interface AiCallRecord {
  at: Date;
  feature: AiFeature;
  /** The model and the effort the settings asked for. */
  model: AiModelId;
  effort: Effort;
  identityId: IdentityId | null;
  outcome: AiOutcome;
  /** The usage of an answer of the model; null when no answer came (stopped, failed, from a cache). */
  usage: TokenUsage | null;
  durationMs: number | null;
  details: AiCallDetails;
}

/** The spending of one month of one feature (ai_usage). */
export interface MonthUsage {
  month: string;
  feature: AiFeature;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  warnedAt: Date | null;
  exhaustedAt: Date | null;
}

export interface RecordedCall {
  /** The id of the row of ai_calls. */
  callId: number;
  /** The spending of the month after this call; null when it had no usage. */
  month: MonthUsage | null;
}

/** Delete my data: the rows stay, for the costs, without the person. */
export async function forgetAiCalls(db: Db, identityId: IdentityId): Promise<number> {
  const rows = await db
    .update(aiCalls)
    .set({ identityId: null })
    .where(eq(aiCalls.identityId, identityId))
    .returning({ id: aiCalls.id });
  return rows.length;
}

/** The log of the requests of the AI features (ai_calls) and their spending per month and feature (ai_usage). */
export class AiLedger {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** The row of the request and, for an answer, its spending added to the month: one transaction. */
  async record(call: AiCallRecord): Promise<RecordedCall> {
    return this.db.transaction(async (tx) => {
      const u = call.usage;
      const [row] = await tx
        .insert(aiCalls)
        .values({
          at: call.at,
          feature: call.feature,
          model: call.model,
          servedModel: u !== null && u.servedModel !== call.model ? u.servedModel : null,
          effort: call.effort,
          identityId: call.identityId,
          outcome: call.outcome,
          inputTokens: u === null ? 0 : u.inputTokens - u.cacheReadTokens - u.cacheWriteTokens,
          outputTokens: u?.outputTokens ?? 0,
          cacheReadTokens: u?.cacheReadTokens ?? 0,
          cacheWriteTokens: u?.cacheWriteTokens ?? 0,
          costUsd: u?.costUsd ?? 0,
          durationMs: call.durationMs,
          details: call.details,
        })
        .returning({ id: aiCalls.id });
      if (!row) throw new Error('ai_calls row not written');
      if (u === null) return { callId: row.id, month: null };
      const month = monthOf(call.at);
      const [spent] = await tx
        .insert(aiUsage)
        .values({
          month,
          feature: call.feature,
          inputTokens: u.inputTokens,
          outputTokens: u.outputTokens,
          costUsd: u.costUsd,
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
      if (!spent) throw new Error(`ai_usage ${month} ${call.feature} not written`);
      return { callId: row.id, month: spent };
    });
  }

  async usage(month: string, feature: AiFeature): Promise<MonthUsage | null> {
    const [row] = await this.db
      .select()
      .from(aiUsage)
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, feature)));
    return row ?? null;
  }

  /**
   * The calls of a person to a feature since a time, and the oldest of them: the hourly limit of a feature that keeps
   * no table of its own. A request the budget or the limit stopped does not count.
   */
  async recentCalls(
    feature: AiFeature,
    identityId: IdentityId,
    since: Date,
  ): Promise<{ count: number; oldest: Date | null }> {
    const [row] = await this.db
      .select({ count: count(), oldest: min(aiCalls.at) })
      .from(aiCalls)
      .where(
        and(
          eq(aiCalls.feature, feature),
          eq(aiCalls.identityId, identityId),
          gte(aiCalls.at, since),
          notInArray(aiCalls.outcome, ['budget', 'rate_limited']),
        ),
      );
    return { count: row?.count ?? 0, oldest: row?.oldest ?? null };
  }

  /** A draft written by this call was published: `details.published`, the other details kept. */
  async markPublished(callId: number): Promise<void> {
    await this.db
      .update(aiCalls)
      .set({ details: sql`${aiCalls.details} || '{"published": true}'::jsonb` })
      .where(eq(aiCalls.id, callId));
  }

  /** True only for the first caller: the 80% alert goes out once a month for each feature. */
  async markWarned(month: string, feature: AiFeature, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(aiUsage)
      .set({ warnedAt: at })
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, feature), isNull(aiUsage.warnedAt)))
      .returning({ month: aiUsage.month });
    return rows.length > 0;
  }

  /** True only for the first caller: the "budget spent" alert goes out once a month for each feature. */
  async markExhausted(month: string, feature: AiFeature, at: Date): Promise<boolean> {
    const rows = await this.db
      .update(aiUsage)
      .set({ exhaustedAt: at })
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, feature), isNull(aiUsage.exhaustedAt)))
      .returning({ month: aiUsage.month });
    return rows.length > 0;
  }

  /** The alert marked at `at` was not posted: the mark goes, so the next use tries again. A mark of another time stays. */
  async releaseAlert(
    month: string,
    feature: AiFeature,
    alert: 'warned' | 'exhausted',
    at: Date,
  ): Promise<void> {
    const column = alert === 'warned' ? aiUsage.warnedAt : aiUsage.exhaustedAt;
    await this.db
      .update(aiUsage)
      .set(alert === 'warned' ? { warnedAt: null } : { exhaustedAt: null })
      .where(and(eq(aiUsage.month, month), eq(aiUsage.feature, feature), eq(column, at)));
  }

  /** The daily job: the rows older than AI_CALLS_KEEP_MONTHS months. */
  async purge(now: Date): Promise<number> {
    const gone = await this.db
      .delete(aiCalls)
      .where(lt(aiCalls.at, callsCutoff(now)))
      .returning({ id: aiCalls.id });
    return gone.length;
  }

  async eraseUser(identityId: IdentityId): Promise<void> {
    await forgetAiCalls(this.db, identityId);
  }
}
