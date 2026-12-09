import type { Registry } from '@prometheus-io/client';
import type { Logger } from '../logger.ts';
import { cachedGauge } from '../metrics.ts';
import { monthOf, type AiLedger } from './ledger.ts';
import type { AiSettings } from './settings.ts';

/**
 * The spending of the current month (UTC) and the monthly budget of each AI feature that is on: the features of the
 * modules that registered them (`AiSettings.features`). Read from the database at most once a minute.
 */
export function registerAiMetrics(deps: {
  registry: Registry;
  settings: Pick<AiSettings, 'features' | 'get'>;
  ledger: Pick<AiLedger, 'usage'>;
  logger: Logger;
  now: () => Date;
  cacheMs?: number;
}): void {
  cachedGauge({
    registry: deps.registry,
    name: 'frostpact_ai_spend_usd',
    help: 'The spending of the current month (UTC) of each AI feature that is on, in US dollars.',
    labelNames: ['feature'],
    logger: deps.logger,
    cacheMs: deps.cacheMs,
    read: async () => {
      const month = monthOf(deps.now());
      return Promise.all(
        deps.settings.features().map(async (feature) => ({
          labels: { feature },
          value: (await deps.ledger.usage(month, feature))?.costUsd ?? 0,
        })),
      );
    },
  });
  cachedGauge({
    registry: deps.registry,
    name: 'frostpact_ai_budget_usd',
    help: 'The monthly budget of each AI feature that is on, in US dollars (Settings → AI, else the environment).',
    labelNames: ['feature'],
    logger: deps.logger,
    cacheMs: deps.cacheMs,
    read: async () =>
      Promise.all(
        deps.settings.features().map(async (feature) => ({
          labels: { feature },
          value: (await deps.settings.get(feature)).monthlyBudgetUsd,
        })),
      ),
  });
}
