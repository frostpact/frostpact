import { sql } from 'drizzle-orm';
import { AiLedger } from '../../../src/core/ai/ledger.ts';
import type { AiModelId, Effort } from '../../../src/core/ai/models.ts';
import type { AiFeatureSettings } from '../../../src/core/ai/settings.ts';
import type { Db } from '../../../src/core/db/client.ts';
import { aiUsage } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import type { TranslateDeps } from '../../../src/modules/translate/deps.ts';
import { loadTranslateConfig } from '../../../src/modules/translate/translateConfig.ts';
import { TranslateRepo } from '../../../src/modules/translate/translateRepo.ts';
import { TranslateService } from '../../../src/modules/translate/translateService.ts';
import { FakeTranslator } from '../../fakes/fakeTranslator.ts';
import { structureEnv } from './structureEnv.ts';

export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const NOW = new Date('2026-12-01T10:00:00Z');
export const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

/** The dependencies to change, and the settings of the moment (the panel, else the environment). */
export interface TranslateEnvOptions extends Partial<TranslateDeps> {
  budgetUsd?: number;
  limitPerHour?: number;
  model?: AiModelId;
  effort?: Effort;
}

/**
 * The template server on a fake gateway (#bot-log in `posted`), a fake translator, a clock the tests move and the
 * settings of the translations as an object the tests change, as the panel would.
 */
export async function translateEnv(db: Db, over: TranslateEnvOptions = {}) {
  const { budgetUsd = 20, limitPerHour = 30, model = 'claude-haiku-5-5', effort = 'low', ...rest } = over;
  const e = await structureEnv(db);
  const repo = new TranslateRepo(db);
  const ledger = new AiLedger(db);
  const translator = new FakeTranslator();
  const clock = { now: NOW };
  const scheduler = new Scheduler(db, e.logger);
  const settings: AiFeatureSettings = {
    feature: 'translate',
    model,
    effort,
    monthlyBudgetUsd: budgetUsd,
    userLimitPerHour: limitPerHour,
  };
  const deps: TranslateDeps = {
    repo,
    translator,
    gateway: () => e.gw,
    audit: e.audit,
    scheduler,
    logger: e.logger,
    flags: loadTranslateConfig('config').flags,
    settings: async () => ({ ...settings }),
    ledger,
    publicTtlMin: 10,
    clock: () => clock.now,
    stopwatch: () => 0,
    ...rest,
  };
  /** Spending of the translations in a month before the test, without a row of ai_calls. */
  const addSpending = async (month: string, costUsd: number) => {
    await db
      .insert(aiUsage)
      .values({ month, feature: 'translate', costUsd })
      .onConflictDoUpdate({
        target: [aiUsage.month, aiUsage.feature],
        set: { costUsd: sql`${aiUsage.costUsd} + excluded.cost_usd` },
      });
  };
  const channelId = (await e.setup.channelId('general', null)) ?? '';
  return {
    ...e,
    repo,
    ledger,
    translator,
    clock,
    scheduler,
    settings,
    addSpending,
    deps,
    service: new TranslateService(deps),
    channelId,
  };
}
