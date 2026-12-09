import { Registry } from '@prometheus-io/client';
import { describe, expect, it, vi } from 'vitest';
import type { MonthUsage } from '../../../src/core/ai/ledger.ts';
import { registerAiMetrics } from '../../../src/core/ai/metrics.ts';
import type { AiFeature, AiFeatureSettings } from '../../../src/core/ai/settings.ts';
import type { Logger } from '../../../src/core/logger.ts';

const AT = new Date('2026-12-09T10:00:00Z');

const spent = (feature: AiFeature, costUsd: number): MonthUsage => ({
  month: '2026-12-01',
  feature,
  inputTokens: 0,
  outputTokens: 0,
  costUsd,
  warnedAt: null,
  exhaustedAt: null,
});

const settingsOf = (feature: AiFeature, monthlyBudgetUsd: number): AiFeatureSettings => ({
  feature,
  model: 'claude-haiku-5-5',
  effort: 'low',
  monthlyBudgetUsd,
  userLimitPerHour: 30,
});

async function aiLines(registry: Registry): Promise<string[]> {
  return (await registry.metrics()).split('\n').filter((line) => line.startsWith('frostpact_ai_'));
}

describe('registerAiMetrics', () => {
  it('shows the spending of the month and the budget of each AI feature that is on', async () => {
    const registry = new Registry();
    const usage = vi.fn(async (_month: string, feature: AiFeature) =>
      feature === 'translate' ? spent('translate', 1.25) : null,
    );
    registerAiMetrics({
      registry,
      settings: {
        features: () => ['translate', 'writing'],
        get: async (feature: AiFeature) => settingsOf(feature, feature === 'translate' ? 20 : 10),
      },
      ledger: { usage },
      logger: { warn: vi.fn() } as unknown as Logger,
      now: () => AT,
    });
    expect(await aiLines(registry)).toEqual([
      'frostpact_ai_spend_usd{feature="translate"} 1.25',
      'frostpact_ai_spend_usd{feature="writing"} 0',
      'frostpact_ai_budget_usd{feature="translate"} 20',
      'frostpact_ai_budget_usd{feature="writing"} 10',
    ]);
    expect(usage).toHaveBeenCalledWith('2026-12-01', 'translate');
  });

  it('shows nothing for the AI when no AI feature is on', async () => {
    const registry = new Registry();
    registerAiMetrics({
      registry,
      settings: { features: () => [], get: async (feature: AiFeature) => settingsOf(feature, 1) },
      ledger: { usage: async () => null },
      logger: { warn: vi.fn() } as unknown as Logger,
      now: () => AT,
    });
    expect(await aiLines(registry)).toEqual([]);
  });
});
