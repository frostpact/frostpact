import type { PlatformCredits } from '../../adapters/platformCredits.ts';
import type { Logger } from '../logger.ts';
import type { CreditsStore } from './store.ts';

export const CREDITS_SYNC_JOB = 'credits.sync';
/** The run queued right after a spend: its own type, because the recurring job always holds the dedupe key of its type. */
export const CREDITS_SYNC_NOW_JOB = 'credits.sync.now';
/** The most spends one request carries. */
export const SYNC_BATCH = 100;

/**
 * One round with the platform: sends the oldest spends it has not accepted (none still reads the balance), marks the
 * accepted ones and sets the local balance from the platform's. When the platform does not answer nothing changes
 * and only the reason is logged.
 */
export async function syncCredits(deps: {
  store: CreditsStore;
  platform: PlatformCredits;
  logger: Pick<Logger, 'warn'>;
  now: () => Date;
}): Promise<'ok' | 'unavailable'> {
  const pending = await deps.store.unsent(SYNC_BATCH);
  const outcome = await deps.platform.sync(pending);
  if (outcome.status === 'unavailable') {
    deps.logger.warn({ reason: outcome.reason }, 'credits sync failed');
    return 'unavailable';
  }
  const sent = new Set(pending.map((s) => s.id));
  await deps.store.applySync(
    outcome.accepted.filter((id) => sent.has(id)),
    outcome.balance,
    deps.now(),
  );
  return 'ok';
}
