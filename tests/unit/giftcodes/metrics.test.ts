import { Registry } from '@prometheus-io/client';
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../../src/core/logger.ts';
import { registerGiftcodeMetrics } from '../../../src/modules/giftcodes/metrics.ts';
import type { QueueState } from '../../../src/modules/giftcodes/types.ts';

const state = (sourceFailures: number): QueueState => ({
  paused: false,
  pausedReason: null,
  pausedAt: null,
  unknownStreak: 0,
  sourceFailures,
});

describe('the metrics of the gift codes', () => {
  it('shows the failed reads in a row of the public list of codes', async () => {
    const registry = new Registry();
    registerGiftcodeMetrics({
      registry,
      repo: { queue: async () => state(2) },
      logger: { warn: vi.fn() } as unknown as Logger,
    });
    expect(await registry.metrics()).toContain('\nfrostpact_giftcode_source_failures 2\n');
  });

  it('leaves the value out when the database does not answer', async () => {
    const registry = new Registry();
    const logger = { warn: vi.fn() };
    registerGiftcodeMetrics({
      registry,
      repo: {
        queue: async () => {
          throw new Error('database down');
        },
      },
      logger: logger as unknown as Logger,
    });
    expect(await registry.metrics()).not.toMatch(/^frostpact_giftcode_source_failures /m);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
