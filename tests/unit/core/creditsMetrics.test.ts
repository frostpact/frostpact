import { Registry } from '@prometheus-io/client';
import { describe, expect, it, vi } from 'vitest';
import { registerCreditsMetrics } from '../../../src/core/credits/metrics.ts';
import type { Logger } from '../../../src/core/logger.ts';

const lines = async (registry: Registry) =>
  (await registry.metrics()).split('\n').filter((line) => line.startsWith('frostpact_credits_'));

describe('registerCreditsMetrics', () => {
  it('shows the balance and the spends not sent yet', async () => {
    const registry = new Registry();
    registerCreditsMetrics({
      registry,
      credits: { status: async () => ({ balance: 42, reserved: 1, unsent: 3, syncedAt: null }) },
      logger: { warn: vi.fn() } as unknown as Logger,
    });
    expect(await lines(registry)).toEqual(['frostpact_credits_balance 42', 'frostpact_credits_unsent 3']);
  });

  it('shows nothing when the credits are not registered', async () => {
    expect(await lines(new Registry())).toEqual([]);
  });
});
