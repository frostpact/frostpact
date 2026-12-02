import { ClaudeTranslator } from '../../adapters/claude.ts';
import type { Translator } from '../../adapters/translation.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import { loadTranslateConfig } from './translateConfig.ts';
import { TranslateRepo } from './translateRepo.ts';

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
  /** TRANSLATE_MONTHLY_BUDGET_USD. */
  budgetUsd: number;
  /** TRANSLATE_USER_LIMIT_PER_HOUR. */
  limitPerHour: number;
  /** TRANSLATE_PUBLIC_TTL_MIN. */
  publicTtlMin: number;
  /** The time; the tests move it by hand. */
  clock: () => Date;
}

/**
 * The parts of the translation service from the module context: the `translate` module and the chat of the portal
 * build their own service from it, and both count the same requests and the same spending in the database.
 */
export function createTranslateDeps(ctx: ModuleContext): TranslateDeps {
  const { config } = ctx;
  // config.ts already requires it with this module.
  if (config.anthropicApiKey === undefined) throw new Error('The translate module needs ANTHROPIC_API_KEY');
  // Read once: a broken file stops the bot at startup, like the server template.
  const settings = loadTranslateConfig(config.configDir);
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
    budgetUsd: config.translateMonthlyBudgetUsd,
    limitPerHour: config.translateUserLimitPerHour,
    publicTtlMin: config.translatePublicTtlMin,
    clock: () => new Date(),
  };
}
