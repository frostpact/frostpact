import { ClaudeTranslator } from '../../adapters/claude.ts';
import type { Translator } from '../../adapters/translation.ts';
import type { AiLedger } from '../../core/ai/ledger.ts';
import { TRANSLATE_EFFORTS } from '../../core/ai/models.ts';
import type { AiFeatureSettings } from '../../core/ai/settings.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import { loadTranslateConfig } from './translateConfig.ts';
import { TranslateRepo } from './translateRepo.ts';

/**
 * The tokens of a typical translation, for the estimate of Settings → AI: the fixed instructions (500–600 tokens) and a
 * short message in, the JSON of the answer and some thinking out. An estimate, not a measure.
 */
export const TRANSLATE_TYPICAL_TOKENS = { input: 700, output: 300 } as const;

/** Everything the translation services use. */
export interface TranslateDeps {
  repo: TranslateRepo;
  translator: Translator;
  gateway: () => GuildGateway;
  /** #bot-log. */
  audit: AuditLog;
  scheduler: Scheduler;
  logger: Logger;
  /** Flag emoji → language (`config/translate.yaml`). */
  flags: ReadonlyMap<string, string>;
  /** Model, effort, monthly budget and hourly limit, read at every request: Settings → AI, else the environment. */
  settings: () => Promise<AiFeatureSettings>;
  /** The rows of ai_calls and the spending of the month (ai_usage). */
  ledger: AiLedger;
  /** TRANSLATE_PUBLIC_TTL_MIN. */
  publicTtlMin: number;
  /** The time; the tests move it by hand. */
  clock: () => Date;
  /** Milliseconds for the duration of a call; performance.now by default, the tests freeze it. */
  stopwatch?: () => number;
}

/**
 * The parts of the translation service from the module context: the `translate` module and the chat of the portal
 * build their own service from it (once per process, translateParts), and both count the same requests and the same
 * spending in the database. The values of the environment are registered as the starting settings.
 */
export function createTranslateDeps(ctx: ModuleContext): TranslateDeps {
  const { config } = ctx;
  // config.ts already requires it with this module.
  if (config.anthropicApiKey === undefined) throw new Error('The translate module needs ANTHROPIC_API_KEY');
  // Read once: a broken file stops the bot at startup, like the server template.
  const settings = loadTranslateConfig(config.configDir);
  ctx.ai.settings.register('translate', {
    model: config.translateModel,
    effort: config.translateEffort,
    efforts: TRANSLATE_EFFORTS,
    monthlyBudgetUsd: config.translateMonthlyBudgetUsd,
    userLimitPerHour: config.translateUserLimitPerHour,
    typicalTokens: TRANSLATE_TYPICAL_TOKENS,
  });
  return {
    repo: new TranslateRepo(ctx.db),
    translator: new ClaudeTranslator({
      apiKey: config.anthropicApiKey,
      glossary: settings.glossary,
      logger: ctx.logger,
    }),
    gateway: ctx.gateway,
    audit: ctx.audit,
    scheduler: ctx.scheduler,
    logger: ctx.logger,
    flags: settings.flags,
    settings: () => ctx.ai.settings.get('translate'),
    ledger: ctx.ai.ledger,
    publicTtlMin: config.translatePublicTtlMin,
    clock: () => new Date(),
  };
}
