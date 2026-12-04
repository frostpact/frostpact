import { and, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { monthOf } from '../../../core/ai/ledger.ts';
import { modelOf } from '../../../core/ai/models.ts';
import type { AiFeature, AiSettings } from '../../../core/ai/settings.ts';
import type { Db } from '../../../core/db/client.ts';
import { AI_FEATURES, aiCalls, aiUsage } from '../../../core/db/schema.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import { asIdentityId } from '../../../core/identity/types.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { toCsv } from '../../events/csv.ts';
import type {
  AiModelSpend,
  AiOutcomePoint,
  AiSpendPoint,
  AiStatRow,
  AiTranslateStats,
  AiUsageReport,
  AiUsageTile,
  AiWritingStats,
} from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';
import { adminStrings as s } from '../strings.ts';
import { answered, fromCache, reachedApi } from './aiSql.ts';
import { monthBounds } from './aiSettings.ts';
import { personRef, readPeople } from './people.ts';

const DAY_MS = 86_400_000;
/** Longer than this the bars are weeks: a bar a day for a year would be thinner than a pixel. */
export const DAILY_BUCKETS_MAX_DAYS = 92;
export const AI_USAGE_MAX_DAYS = 366;
const TOP_PEOPLE = 10;
const TOP_PAIRS = 10;

export type AiCallRow = typeof aiCalls.$inferSelect;

export interface AiUsageFilter {
  /** The first instant of the period and the first one after it. */
  from: Date;
  to: Date;
  fromDay: string;
  toDay: string;
  feature: AiFeature | null;
  bucket: 'day' | 'week';
}

const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const startOf = (day: string) => new Date(`${day}T00:00:00Z`);
const share = (part: number, whole: number) => (whole === 0 ? null : part / whole);

/** The period of the dashboard: the days from `from` to `to` (UTC, both included), the last 30 by default. */
export function usageFilter(
  q: { from?: string; to?: string; feature?: AiFeature },
  now: Date,
): AiUsageFilter {
  const toDay = q.to ?? dayOf(now);
  const fromDay = q.from ?? dayOf(new Date(startOf(toDay).getTime() - 29 * DAY_MS));
  const from = startOf(fromDay);
  const to = new Date(startOf(toDay).getTime() + DAY_MS);
  const days = Math.round((to.getTime() - from.getTime()) / DAY_MS);
  if (days < 1) throw new ApiError(400, 'invalid', webStrings.invalid, { fields: { from: s.aiRangeOrder } });
  if (days > AI_USAGE_MAX_DAYS) {
    throw new ApiError(400, 'invalid', webStrings.invalid, { fields: { from: s.aiRangeLong } });
  }
  return {
    from,
    to,
    fromDay,
    toDay,
    feature: q.feature ?? null,
    bucket: days > DAILY_BUCKETS_MAX_DAYS ? 'week' : 'day',
  };
}

/** The first day of every bar: each day, or each Monday from the one of the first day (as date_trunc('week')). */
export function bucketStarts(f: AiUsageFilter): string[] {
  const step = f.bucket === 'week' ? 7 * DAY_MS : DAY_MS;
  const first =
    f.bucket === 'week' ? f.from.getTime() - ((f.from.getUTCDay() + 6) % 7) * DAY_MS : f.from.getTime();
  const starts: string[] = [];
  for (let at = first; at < f.to.getTime(); at += step) starts.push(dayOf(new Date(at)));
  return starts;
}

export const AI_CALL_COLUMNS = [
  'id',
  'at_utc',
  'feature',
  'model',
  'served_model',
  'effort',
  'identity_id',
  'outcome',
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'cost_usd',
  'duration_ms',
  'details',
];

/** The rows of ai_calls as CSV: the person by the id of the identity only. */
export function aiCallsCsv(rows: readonly AiCallRow[]): string {
  return toCsv([
    AI_CALL_COLUMNS,
    ...rows.map((r) => [
      String(r.id),
      r.at.toISOString(),
      r.feature,
      r.model,
      r.servedModel ?? '',
      r.effort,
      r.identityId ?? '',
      r.outcome,
      String(r.inputTokens),
      String(r.outputTokens),
      String(r.cacheReadTokens),
      String(r.cacheWriteTokens),
      r.costUsd.toFixed(6),
      r.durationMs === null ? '' : String(r.durationMs),
      JSON.stringify(r.details),
    ]),
  ]);
}

interface TileRow extends Record<string, unknown> {
  feature: AiFeature;
  is_current: boolean;
  requests: number;
  answered: number;
  cost: number;
  input: number;
  cache_read: number;
}
interface BucketRow extends Record<string, unknown> {
  start: string;
  feature: AiFeature;
  cost: number;
  answered: number;
  fallback: number;
  limited: number;
  failed: number;
}
interface StatRow extends Record<string, unknown> {
  feature: AiFeature;
  model: string;
  calls: number;
  answered: number;
  cost: number;
  tokens: number;
  cost_avg: number | null;
  cost_median: number | null;
  cost_p90: number | null;
  tokens_avg: number | null;
  tokens_median: number | null;
  tokens_p90: number | null;
  duration_avg: number | null;
  duration_median: number | null;
  duration_p90: number | null;
  refused: number;
  fallback: number;
  errors: number;
}

/** AI usage: the queries of the dashboard, on ai_calls (and ai_usage for the spending of the months). */
export class AiUsageReader {
  private readonly db: Db;
  private readonly settings: AiSettings;
  private readonly identities: IdentityRepo;

  constructor(deps: { db: Db; settings: AiSettings; identities: IdentityRepo }) {
    this.db = deps.db;
    this.settings = deps.settings;
    this.identities = deps.identities;
  }

  async report(f: AiUsageFilter, now: Date, dir: DirectorySnapshot): Promise<AiUsageReport> {
    const [tiles, series, models, stats, translate, writing, people] = await Promise.all([
      this.tiles(f.feature, now),
      this.series(f),
      this.models(f),
      this.stats(f),
      this.translateStats(f),
      this.writingStats(f),
      this.people(f, dir),
    ]);
    return {
      from: f.fromDay,
      to: f.toDay,
      feature: f.feature,
      bucket: f.bucket,
      tiles,
      spend: series.spend,
      outcomes: series.outcomes,
      models,
      stats,
      translate,
      writing,
      people,
    };
  }

  /** The rows of the period, for the CSV. */
  async calls(f: AiUsageFilter): Promise<AiCallRow[]> {
    return this.db
      .select()
      .from(aiCalls)
      .where(
        and(
          gte(aiCalls.at, f.from),
          lt(aiCalls.at, f.to),
          f.feature === null ? undefined : eq(aiCalls.feature, f.feature),
        ),
      )
      .orderBy(aiCalls.at, aiCalls.id);
  }

  private async rows<T extends Record<string, unknown>>(query: SQL): Promise<T[]> {
    return (await this.db.execute(query)).rows as T[];
  }

  private range(f: AiUsageFilter): SQL {
    const period = sql`${aiCalls.at} >= ${f.from} and ${aiCalls.at} < ${f.to}`;
    return f.feature === null ? period : sql`${period} and ${aiCalls.feature} = ${f.feature}`;
  }

  private async tiles(feature: AiFeature | null, now: Date): Promise<AiUsageTile[]> {
    const { start, next } = monthBounds(now);
    const before = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 1, 1));
    const month = monthOf(now);
    const previousMonth = monthOf(before);
    const [spent, calls] = await Promise.all([
      this.db
        .select({ month: aiUsage.month, feature: aiUsage.feature, costUsd: aiUsage.costUsd })
        .from(aiUsage)
        .where(inArray(aiUsage.month, [month, previousMonth])),
      this.rows<TileRow>(sql`
        select ${aiCalls.feature} as feature, ${aiCalls.at} >= ${start} as is_current,
          count(*)::int as requests,
          count(*) filter (where ${answered})::int as answered,
          coalesce(sum(${aiCalls.costUsd}) filter (where ${answered}), 0)::float8 as cost,
          coalesce(sum(${aiCalls.inputTokens} + ${aiCalls.cacheReadTokens} + ${aiCalls.cacheWriteTokens}), 0)::float8 as input,
          coalesce(sum(${aiCalls.cacheReadTokens}), 0)::float8 as cache_read
        from ${aiCalls}
        where ${aiCalls.at} >= ${before} and ${aiCalls.at} < ${next}
        group by 1, 2`),
    ]);
    const on = this.settings.features();
    const shown = AI_FEATURES.filter(
      (f) =>
        (feature === null || f === feature) &&
        (on.includes(f) || spent.some((r) => r.feature === f) || calls.some((r) => r.feature === f)),
    );
    return Promise.all(
      shown.map(async (f): Promise<AiUsageTile> => {
        const cur = calls.find((r) => r.feature === f && r.is_current);
        const prev = calls.find((r) => r.feature === f && !r.is_current);
        return {
          feature: f,
          month: month.slice(0, 7),
          spentUsd: spent.find((r) => r.feature === f && r.month === month)?.costUsd ?? 0,
          budgetUsd: on.includes(f) ? (await this.settings.get(f)).monthlyBudgetUsd : null,
          requests: cur?.requests ?? 0,
          answered: cur?.answered ?? 0,
          avgCostUsd: cur && cur.answered > 0 ? cur.cost / cur.answered : null,
          cacheReadShare: cur ? share(cur.cache_read, cur.input) : null,
          previous: {
            spentUsd: spent.find((r) => r.feature === f && r.month === previousMonth)?.costUsd ?? 0,
            requests: prev?.requests ?? 0,
          },
        };
      }),
    );
  }

  private async series(f: AiUsageFilter): Promise<{ spend: AiSpendPoint[]; outcomes: AiOutcomePoint[] }> {
    const unit = sql.raw(f.bucket === 'week' ? `'week'` : `'day'`);
    const rows = await this.rows<BucketRow>(sql`
      select to_char(date_trunc(${unit}, ${aiCalls.at} at time zone 'UTC'), 'YYYY-MM-DD') as start,
        ${aiCalls.feature} as feature,
        coalesce(sum(${aiCalls.costUsd}), 0)::float8 as cost,
        count(*) filter (where ${aiCalls.outcome} = 'ok')::int as answered,
        count(*) filter (where ${aiCalls.outcome} = 'fallback')::int as fallback,
        count(*) filter (where ${aiCalls.outcome} in ('budget', 'rate_limited'))::int as limited,
        count(*) filter (where ${aiCalls.outcome} in ('refused', 'truncated', 'invalid', 'error'))::int as failed
      from ${aiCalls} where ${this.range(f)}
      group by 1, 2`);
    const starts = bucketStarts(f);
    const of = (start: string) => rows.filter((r) => r.start === start);
    const sum = (list: readonly BucketRow[], key: 'answered' | 'fallback' | 'limited' | 'failed') =>
      list.reduce((n, r) => n + r[key], 0);
    return {
      spend: starts.map((start) => ({
        start,
        translate: of(start).find((r) => r.feature === 'translate')?.cost ?? 0,
        writing: of(start).find((r) => r.feature === 'writing')?.cost ?? 0,
      })),
      outcomes: starts.map((start) => {
        const at = of(start);
        return {
          start,
          answered: sum(at, 'answered'),
          fallback: sum(at, 'fallback'),
          limited: sum(at, 'limited'),
          failed: sum(at, 'failed'),
        };
      }),
    };
  }

  /** The spending by the model the settings asked for, the most expensive first. */
  private async models(f: AiUsageFilter): Promise<AiModelSpend[]> {
    const rows = await this.rows<{ model: string; cost: number; calls: number }>(sql`
      select ${aiCalls.model} as model, coalesce(sum(${aiCalls.costUsd}), 0)::float8 as cost,
        count(*) filter (where ${answered})::int as calls
      from ${aiCalls} where ${this.range(f)} and ${reachedApi}
      group by 1 order by 2 desc, 1`);
    return rows.map((r) => ({
      model: r.model,
      name: modelOf(r.model)?.name ?? r.model,
      costUsd: r.cost,
      calls: r.calls,
    }));
  }

  /** Average, median and 90th percentile (percentile_cont) of the requests that reached the model. */
  private async stats(f: AiUsageFilter): Promise<AiStatRow[]> {
    const tokens = sql`(${aiCalls.inputTokens} + ${aiCalls.cacheReadTokens} + ${aiCalls.cacheWriteTokens} + ${aiCalls.outputTokens})`;
    const ok = sql`${aiCalls.outcome} <> 'error'`;
    const rows = await this.rows<StatRow>(sql`
      select ${aiCalls.feature} as feature, ${aiCalls.model} as model,
        count(*)::int as calls,
        count(*) filter (where ${ok})::int as answered,
        coalesce(sum(${aiCalls.costUsd}), 0)::float8 as cost,
        coalesce(sum(${tokens}), 0)::float8 as tokens,
        (avg(${aiCalls.costUsd}) filter (where ${ok}))::float8 as cost_avg,
        percentile_cont(0.5) within group (order by ${aiCalls.costUsd}) filter (where ${ok}) as cost_median,
        percentile_cont(0.9) within group (order by ${aiCalls.costUsd}) filter (where ${ok}) as cost_p90,
        (avg(${tokens}) filter (where ${ok}))::float8 as tokens_avg,
        percentile_cont(0.5) within group (order by ${tokens}) filter (where ${ok}) as tokens_median,
        percentile_cont(0.9) within group (order by ${tokens}) filter (where ${ok}) as tokens_p90,
        avg(${aiCalls.durationMs})::float8 as duration_avg,
        percentile_cont(0.5) within group (order by ${aiCalls.durationMs}) as duration_median,
        percentile_cont(0.9) within group (order by ${aiCalls.durationMs}) as duration_p90,
        count(*) filter (where ${aiCalls.outcome} = 'refused')::int as refused,
        count(*) filter (where ${aiCalls.outcome} = 'fallback')::int as fallback,
        count(*) filter (where ${aiCalls.outcome} = 'error')::int as errors
      from ${aiCalls} where ${this.range(f)} and ${reachedApi}
      group by 1, 2 order by 1, 2`);
    return rows.map((r) => ({
      feature: r.feature,
      model: r.model,
      name: modelOf(r.model)?.name ?? r.model,
      calls: r.calls,
      answered: r.answered,
      costUsd: r.cost,
      tokens: r.tokens,
      cost: { avg: r.cost_avg, median: r.cost_median, p90: r.cost_p90 },
      tokensPerCall: { avg: r.tokens_avg, median: r.tokens_median, p90: r.tokens_p90 },
      durationMs: { avg: r.duration_avg, median: r.duration_median, p90: r.duration_p90 },
      refusedShare: share(r.refused, r.calls),
      fallbackShare: share(r.fallback, r.calls),
      errorShare: share(r.errors, r.calls),
    }));
  }

  private async translateStats(f: AiUsageFilter): Promise<AiTranslateStats | null> {
    if (f.feature === 'writing') return null;
    const served = sql`${aiCalls.feature} = 'translate' and ${aiCalls.outcome} in ('ok', 'fallback')`;
    const [counts] = await this.rows<{ served: number; cached: number }>(sql`
      select count(*)::int as served, count(*) filter (where ${fromCache})::int as cached
      from ${aiCalls} where ${this.range(f)} and ${served}`);
    const total = counts?.served ?? 0;
    if (total === 0 && !this.settings.features().includes('translate')) return null;
    const pairs = await this.rows<{ source: string; target: string; count: number }>(sql`
      select ${aiCalls.details}->>'source' as source, ${aiCalls.details}->>'target' as target, count(*)::int as count
      from ${aiCalls}
      where ${this.range(f)} and ${served} and ${aiCalls.details}->>'source' is not null
      group by 1, 2 order by 3 desc, 1, 2 limit ${TOP_PAIRS}`);
    return { pairs, cachedShare: share(counts?.cached ?? 0, total) };
  }

  private async writingStats(f: AiUsageFilter): Promise<AiWritingStats | null> {
    if (f.feature === 'translate') return null;
    const done = sql`${aiCalls.outcome} in ('ok', 'fallback')`;
    const [r] = await this.rows<{
      requests: number;
      drafts: number;
      published: number;
      questions: number | null;
      portal: number;
      discord: number;
    }>(sql`
      select count(*)::int as requests,
        count(*) filter (where ${done})::int as drafts,
        count(*) filter (where (${aiCalls.details}->>'published')::boolean)::int as published,
        (avg((${aiCalls.details}->>'questions')::int) filter (where ${done}))::float8 as questions,
        count(*) filter (where ${done} and ${aiCalls.details}->>'origin' = 'portal')::int as portal,
        count(*) filter (where ${done} and ${aiCalls.details}->>'origin' = 'draft')::int as discord
      from ${aiCalls} where ${this.range(f)} and ${aiCalls.feature} = 'writing'`);
    if (!r || (r.requests === 0 && !this.settings.features().includes('writing'))) return null;
    return {
      drafts: r.drafts,
      published: r.published,
      publishedShare: share(r.published, r.drafts),
      avgQuestions: r.questions,
      portal: r.portal,
      discord: r.discord,
    };
  }

  /** The people who spent most in the period: their requests and their spending. */
  private async people(f: AiUsageFilter, dir: DirectorySnapshot): Promise<AiUsageReport['people']> {
    const rows = (
      await this.rows<{ id: string; requests: number; cost: number }>(sql`
        select ${aiCalls.identityId} as id, count(*)::int as requests, coalesce(sum(${aiCalls.costUsd}), 0)::float8 as cost
        from ${aiCalls} where ${this.range(f)} and ${aiCalls.identityId} is not null
        group by 1 order by 3 desc, 2 desc, 1 limit ${TOP_PEOPLE}`)
    ).map((r) => ({ ...r, id: asIdentityId(r.id) }));
    const people = await readPeople(
      { db: this.db, identities: this.identities },
      rows.map((r) => r.id),
    );
    return rows.map((r) => ({ person: personRef(r.id, people, dir), requests: r.requests, costUsd: r.cost }));
  }
}
