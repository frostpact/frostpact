import { ClaudeWriter } from '../../adapters/claudeWriter.ts';
import { WRITING_EFFORTS } from '../../core/ai/models.ts';
import type { ModuleContext } from '../../core/module.ts';
import { loadTranslateConfig } from '../translate/translateConfig.ts';
import { WritingDrafts } from './drafts.ts';
import type { WritingDeps } from './writingService.ts';

/**
 * The tokens of a typical draft, for the estimate of Settings → AI: measured on six cases, from 1,800 to 5,900 in
 * (the cached instructions and a screenshot included) and from 150 to 2,300 out.
 */
export const WRITING_TYPICAL_TOKENS = { input: 4000, output: 1500 } as const;

/**
 * The parts of the writing service from the module context, built once per process (`writingParts`): /draft and the
 * portal share them. The glossary of the game comes from config/translate.yaml, which the image always has; the values
 * of the environment are registered as the starting settings.
 */
export function createWritingDeps(ctx: ModuleContext): WritingDeps {
  const { config } = ctx;
  if (config.anthropicApiKey === undefined) throw new Error('The writing module needs ANTHROPIC_API_KEY');
  const { glossary } = loadTranslateConfig(config.configDir);
  ctx.ai.settings.register('writing', {
    model: config.writingModel,
    effort: config.writingEffort,
    efforts: WRITING_EFFORTS,
    monthlyBudgetUsd: config.writingMonthlyBudgetUsd,
    userLimitPerHour: config.writingUserLimitPerHour,
    typicalTokens: WRITING_TYPICAL_TOKENS,
  });
  return {
    writer: new ClaudeWriter({ apiKey: config.anthropicApiKey, glossary, logger: ctx.logger }),
    drafts: new WritingDrafts(ctx.db),
    ledger: ctx.ai.ledger,
    audit: ctx.audit,
    logger: ctx.logger,
    settings: () => ctx.ai.settings.get('writing'),
    clock: () => new Date(),
    credits: ctx.credits,
  };
}
