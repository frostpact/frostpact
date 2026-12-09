import { Gauge, type Registry } from '@prometheus-io/client';
import type { LookupResult, PlayerDataProvider, Quota } from '../../adapters/playerData.ts';
import type { ModuleContext } from '../../core/module.ts';

/** The quota of Whiteout Stats as the last answer that carried it said. */
export class QuotaSeen {
  private minute: number | null = null;
  private day: number | null = null;

  note(quota: Quota): void {
    // A lookup that got no answer (timeout, network) carries no quota: the last one stays.
    if (quota.remainingMinute !== null) this.minute = quota.remainingMinute;
    if (quota.remainingDay !== null) this.day = quota.remainingDay;
  }

  last(): { minute: number | null; day: number | null } {
    return { minute: this.minute, day: this.day };
  }
}

const shared = new WeakMap<ModuleContext, QuotaSeen>();

/**
 * One per process: every module that looks players up (members, tickets, the panel, the portal) builds its own provider
 * from the members module, and all of them note the quota here.
 */
export function quotaSeen(ctx: ModuleContext): QuotaSeen {
  let seen = shared.get(ctx);
  if (!seen) {
    seen = new QuotaSeen();
    shared.set(ctx, seen);
  }
  return seen;
}

/** The provider, noting the quota of every answer. */
export function watchQuota(provider: PlayerDataProvider, seen: QuotaSeen): PlayerDataProvider {
  return {
    lookup: async (fid: string): Promise<LookupResult> => {
      const result = await provider.lookup(fid);
      seen.note(result.quota);
      return result;
    },
  };
}

/** The requests left this minute and today, as the last answer said; no value before the first answer. */
export function registerQuotaMetric(registry: Registry, seen: QuotaSeen): void {
  new Gauge({
    name: 'frostpact_whiteoutstats_quota_remaining',
    help: 'The requests left at Whiteout Stats this minute and today, as its last answer said.',
    labelNames: ['window'],
    registers: [registry],
    collect() {
      this.reset();
      const { minute, day } = seen.last();
      if (minute !== null) this.set({ window: 'minute' }, minute);
      if (day !== null) this.set({ window: 'day' }, day);
    },
  });
}
