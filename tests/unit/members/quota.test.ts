import { Registry } from '@prometheus-io/client';
import { describe, expect, it } from 'vitest';
import type { LookupResult, PlayerDataProvider } from '../../../src/adapters/playerData.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { QuotaSeen, quotaSeen, registerQuotaMetric, watchQuota } from '../../../src/modules/members/quota.ts';

/** A provider that gives these answers, one per lookup. */
function answers(...results: LookupResult[]): PlayerDataProvider {
  const queue = [...results];
  return {
    lookup: async () => {
      const next = queue.shift();
      if (!next) throw new Error('no answer left');
      return next;
    },
  };
}

async function quotaLines(registry: Registry): Promise<string[]> {
  return (await registry.metrics())
    .split('\n')
    .filter((line) => line.startsWith('frostpact_whiteoutstats_quota_remaining{'));
}

describe('the quota of Whiteout Stats in the metrics', () => {
  it('shows nothing before the first answer, then the quota of the last answer that had one', async () => {
    const registry = new Registry();
    const seen = new QuotaSeen();
    registerQuotaMetric(registry, seen);
    expect(await quotaLines(registry)).toEqual([]);
    const provider = watchQuota(
      answers(
        { status: 'not_found', quota: { remainingMinute: 58, remainingDay: 9500 } },
        { status: 'unavailable', reason: 'timeout', quota: { remainingMinute: null, remainingDay: null } },
        { status: 'unavailable', reason: 'HTTP 429', quota: { remainingMinute: 0, remainingDay: 9400 } },
      ),
      seen,
    );
    expect((await provider.lookup('123456789')).status).toBe('not_found');
    expect(await quotaLines(registry)).toEqual([
      'frostpact_whiteoutstats_quota_remaining{window="minute"} 58',
      'frostpact_whiteoutstats_quota_remaining{window="day"} 9500',
    ]);
    // A lookup that got no answer carries no quota: the last one stays.
    await provider.lookup('123456789');
    expect(await quotaLines(registry)).toEqual([
      'frostpact_whiteoutstats_quota_remaining{window="minute"} 58',
      'frostpact_whiteoutstats_quota_remaining{window="day"} 9500',
    ]);
    await provider.lookup('123456789');
    expect(await quotaLines(registry)).toEqual([
      'frostpact_whiteoutstats_quota_remaining{window="minute"} 0',
      'frostpact_whiteoutstats_quota_remaining{window="day"} 9400',
    ]);
  });

  it('is one per process: every module of the same context feeds the same one', () => {
    const ctx = {} as ModuleContext;
    expect(quotaSeen(ctx)).toBe(quotaSeen(ctx));
    expect(quotaSeen({} as ModuleContext)).not.toBe(quotaSeen(ctx));
  });
});
