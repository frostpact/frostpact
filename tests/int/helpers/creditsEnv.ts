import type { PlatformCredits } from '../../../src/adapters/platformCredits.ts';
import { CreditsService } from '../../../src/core/credits/service.ts';
import { CreditsStore } from '../../../src/core/credits/store.ts';
import type { Db } from '../../../src/core/db/client.ts';
import { createLogger } from '../../../src/core/logger.ts';

/** A real CreditsService on the database of the test, with `balance` credits, a silent platform and a no-op queue. */
export async function creditsEnv(db: Db, balance: number) {
  const store = new CreditsStore(db);
  await store.applySync([], balance, new Date('2026-12-06T09:00:00Z'));
  const platform: PlatformCredits = { sync: async () => ({ status: 'unavailable', reason: 'test' }) };
  const credits = new CreditsService({
    store,
    platform,
    scheduler: { register: () => {}, registerRecurring: () => {}, enqueue: async () => {} },
    logger: createLogger('silent'),
    now: () => new Date('2026-12-06T10:00:00Z'),
  });
  return { credits, store };
}
