import type { PlatformCredits } from '../../adapters/platformCredits.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import type { Logger } from '../logger.ts';
import type { Scheduler } from '../scheduler.ts';
import { createPlatformCredits } from '../../adapters/platformCredits.ts';
import { CREDIT_COSTS, CreditsStore, type CreditAction } from './store.ts';
import { CREDITS_SYNC_JOB, CREDITS_SYNC_NOW_JOB, syncCredits } from './sync.ts';

const SYNC_EVERY_MS = 60_000;

/**
 * The credits of an installation hosted by the platform: reserve before a use, commit when it succeeded (the spend is
 * sent to the platform at once and every minute), release when it did not. `ctx.credits` is null without PLATFORM_TOKEN.
 */
export class CreditsService {
  private readonly store: CreditsStore;
  private readonly platform: PlatformCredits;
  private readonly scheduler: Pick<Scheduler, 'register' | 'registerRecurring' | 'enqueue'>;
  private readonly logger: Pick<Logger, 'warn'>;
  private readonly now: () => Date;

  constructor(deps: {
    store: CreditsStore;
    platform: PlatformCredits;
    scheduler: Pick<Scheduler, 'register' | 'registerRecurring' | 'enqueue'>;
    logger: Pick<Logger, 'warn'>;
    now: () => Date;
  }) {
    this.store = deps.store;
    this.platform = deps.platform;
    this.scheduler = deps.scheduler;
    this.logger = deps.logger;
    this.now = deps.now;
  }

  /** Before the scheduler runs: gives back what a crash left reserved, then registers the recurring sync. */
  async start(): Promise<void> {
    await this.store.resetReserved();
    const run = async (): Promise<void> => {
      await syncCredits({ store: this.store, platform: this.platform, logger: this.logger, now: this.now });
    };
    this.scheduler.registerRecurring(CREDITS_SYNC_JOB, SYNC_EVERY_MS, run);
    this.scheduler.register(CREDITS_SYNC_NOW_JOB, run);
  }

  /** Whether the balance covers `cost` now (without reserving it). */
  async available(cost: number): Promise<boolean> {
    return (await this.store.balance()).balance >= cost;
  }

  /** Takes the credits of `action`; false, with nothing changed, when there are not enough. */
  reserve(action: CreditAction): Promise<boolean> {
    return this.store.reserve(CREDIT_COSTS[action]);
  }

  /** Gives back the credits of a reservation whose use did not succeed. */
  release(action: CreditAction): Promise<void> {
    return this.store.release(CREDIT_COSTS[action]);
  }

  /** Records the successful use and asks for a sync soon; a failure to queue it only delays it to the next round. */
  async commit(action: CreditAction, at: Date): Promise<void> {
    await this.store.commit(action, at);
    await this.requestSync().catch(() => this.logger.warn({}, 'credits sync not queued'));
  }

  requestSync(): Promise<void> {
    return this.scheduler.enqueue(CREDITS_SYNC_NOW_JOB, this.now(), {}, { dedupeKey: CREDITS_SYNC_NOW_JOB });
  }

  status(): Promise<{ balance: number; reserved: number; unsent: number; syncedAt: Date | null }> {
    return this.store.balance();
  }
}

/**
 * null unless the installation has the platform and its token. Without it the two job types still get a handler that
 * does nothing, so a row left pending by a run with credits ends quietly instead of "failed permanently" in the log
 * channel (nothing is queued or made recurring: normal mode creates no row).
 */
export function createCreditsService(deps: {
  config: Pick<Config, 'platform' | 'gitSha'>;
  db: Db;
  scheduler: Pick<Scheduler, 'register' | 'registerRecurring' | 'enqueue'>;
  logger: Pick<Logger, 'warn'>;
  now: () => Date;
}): CreditsService | null {
  const platform = deps.config.platform;
  if (platform === null || platform.token === undefined) {
    deps.scheduler.register(CREDITS_SYNC_JOB, async () => {});
    deps.scheduler.register(CREDITS_SYNC_NOW_JOB, async () => {});
    return null;
  }
  return new CreditsService({
    store: new CreditsStore(deps.db),
    platform: createPlatformCredits({ url: platform.url, token: platform.token, gitSha: deps.config.gitSha }),
    scheduler: deps.scheduler,
    logger: deps.logger,
    now: deps.now,
  });
}
