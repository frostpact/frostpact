import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { monthOf } from '../../../core/ai/ledger.ts';
import { AI_MODELS, EFFORTS, isEffort, isModelId, type AiModel } from '../../../core/ai/models.ts';
import type { AiFeature, AiSettings, SavedAiSettings } from '../../../core/ai/settings.ts';
import type { CreditsService } from '../../../core/credits/service.ts';
import type { Db } from '../../../core/db/client.ts';
import { aiCalls, aiUsage } from '../../../core/db/schema.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { AiCreditsView, AiFeatureSettingsView, AiModelView, AiSettingsInfo } from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';
import { answered } from './aiSql.ts';
import { personRef, readPeople, type People } from './people.ts';

export function modelView(m: AiModel): AiModelView {
  return {
    id: m.id,
    name: m.name,
    prices: { ...m.prices },
    efforts: [...m.efforts],
    defaultEffort: m.defaultEffort,
    serverFallback: m.serverFallback,
  };
}

/** The first instant of the month (UTC) of `at`, and of the next one. */
export function monthBounds(at: Date): { start: Date; next: Date } {
  const start = new Date(`${monthOf(at)}T00:00:00Z`);
  return { start, next: new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)) };
}

interface MonthCalls {
  feature: AiFeature;
  answered: number;
  cost: number;
}

/** Settings → AI: the models, and each feature turned on with its values, where they come from and its month. */
export class AiSettingsReader {
  private readonly db: Db;
  private readonly settings: AiSettings;
  private readonly identities: IdentityRepo;
  private readonly now: () => Date;

  private readonly credits: Pick<CreditsService, 'status'> | null;

  constructor(deps: {
    db: Db;
    settings: AiSettings;
    identities: IdentityRepo;
    now: () => Date;
    credits?: Pick<CreditsService, 'status'> | null;
  }) {
    this.credits = deps.credits ?? null;
    this.db = deps.db;
    this.settings = deps.settings;
    this.identities = deps.identities;
    this.now = deps.now;
  }

  async info(dir: DirectorySnapshot): Promise<AiSettingsInfo> {
    const now = this.now();
    const { start, next } = monthBounds(now);
    const features = this.settings.features();
    const [spent, calls, saved] = await Promise.all([
      this.db
        .select({ feature: aiUsage.feature, costUsd: aiUsage.costUsd })
        .from(aiUsage)
        .where(eq(aiUsage.month, monthOf(now))),
      this.db
        .select({
          feature: aiCalls.feature,
          answered: sql<number>`count(*) filter (where ${answered})::int`.mapWith(Number),
          cost: sql<number>`coalesce(sum(${aiCalls.costUsd}) filter (where ${answered}), 0)::float8`.mapWith(
            Number,
          ),
        })
        .from(aiCalls)
        .where(and(gte(aiCalls.at, start), lt(aiCalls.at, next)))
        .groupBy(aiCalls.feature),
      Promise.all(features.map(async (f) => [f, await this.settings.saved(f)] as const)),
    ]);
    const people = await readPeople(
      { db: this.db, identities: this.identities },
      saved.map(([, row]) => row?.updatedBy ?? null),
    );
    return {
      models: AI_MODELS.map(modelView),
      features: saved.map(([feature, row]) =>
        this.view(feature, row, spent.find((r) => r.feature === feature)?.costUsd ?? 0, calls, people, dir),
      ),
      credits: await this.creditsView(),
    };
  }

  private async creditsView(): Promise<AiCreditsView | null> {
    if (this.credits === null) return null;
    const { balance, reserved, unsent, syncedAt } = await this.credits.status();
    return { balance, reserved, unsent, syncedAt: syncedAt?.toISOString() ?? null };
  }

  private view(
    feature: AiFeature,
    row: SavedAiSettings | null,
    spentUsd: number,
    calls: readonly MonthCalls[],
    people: People,
    dir: DirectorySnapshot,
  ): AiFeatureSettingsView {
    const env = this.settings.defaultsOf(feature);
    const value = this.settings.resolve(feature, row);
    const allowed = AI_MODELS.flatMap((m) => this.settings.effortsOf(feature, m));
    const month = calls.find((c) => c.feature === feature);
    const count = month?.answered ?? 0;
    return {
      feature,
      model: {
        value: value.model,
        env: env.model,
        saved: row?.model != null && isModelId(row.model) ? row.model : null,
      },
      efforts: EFFORTS.filter((e) => allowed.includes(e)),
      effort: {
        value: value.effort,
        env: env.effort,
        saved: row?.effort != null && isEffort(row.effort) ? row.effort : null,
      },
      monthlyBudgetUsd: {
        value: value.monthlyBudgetUsd,
        env: env.monthlyBudgetUsd,
        saved: row?.monthlyBudgetUsd ?? null,
      },
      userLimitPerHour: {
        value: value.userLimitPerHour,
        env: env.userLimitPerHour,
        saved: row?.userLimitPerHour ?? null,
      },
      typicalTokens: { ...env.typicalTokens },
      month: { spentUsd, answered: count, avgCostUsd: count === 0 ? null : (month?.cost ?? 0) / count },
      updatedBy: row?.updatedBy ? personRef(row.updatedBy, people, dir) : null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }
}
