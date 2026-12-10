import type { Registry } from '@prometheus-io/client';
import type { Logger } from '../logger.ts';
import { cachedGauge } from '../metrics.ts';
import type { CreditsService } from './service.ts';

/**
 * The balance of credits and the spends not yet sent to the platform, read from the database at most once a minute.
 * Only called when the credits are on: without them the series do not exist.
 */
export function registerCreditsMetrics(deps: {
  registry: Registry;
  credits: Pick<CreditsService, 'status'>;
  logger: Logger;
  cacheMs?: number;
}): void {
  cachedGauge({
    registry: deps.registry,
    name: 'frostpact_credits_balance',
    help: 'The credits available now (the ones reserved by uses in progress are already taken out).',
    logger: deps.logger,
    cacheMs: deps.cacheMs,
    read: async () => [{ labels: {}, value: (await deps.credits.status()).balance }],
  });
  cachedGauge({
    registry: deps.registry,
    name: 'frostpact_credits_unsent',
    help: 'The credits spent that the platform has not been told about yet.',
    logger: deps.logger,
    cacheMs: deps.cacheMs,
    read: async () => [{ labels: {}, value: (await deps.credits.status()).unsent }],
  });
}
