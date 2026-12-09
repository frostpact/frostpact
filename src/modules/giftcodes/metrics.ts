import type { Registry } from '@prometheus-io/client';
import type { Logger } from '../../core/logger.ts';
import { cachedGauge } from '../../core/metrics.ts';
import type { GiftCodeRepo } from './giftCodeRepo.ts';

/** The failed reads in a row of the public list of gift codes, from the database (0 after a good read). */
export function registerGiftcodeMetrics(deps: {
  registry: Registry;
  repo: Pick<GiftCodeRepo, 'queue'>;
  logger: Logger;
}): void {
  cachedGauge({
    registry: deps.registry,
    name: 'frostpact_giftcode_source_failures',
    help: 'Failed reads in a row of the public list of gift codes (0 after a good read).',
    logger: deps.logger,
    read: async () => [{ labels: {}, value: (await deps.repo.queue()).sourceFailures }],
  });
}
