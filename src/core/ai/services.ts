import type { AuditLog } from '../audit.ts';
import type { Db } from '../db/client.ts';
import type { Logger } from '../logger.ts';
import type { Scheduler } from '../scheduler.ts';
import type { UserDataRegistry } from '../userData.ts';
import { AiLedger } from './ledger.ts';
import { AiSettings } from './settings.ts';

export const PURGE_AI_CALLS_JOB = 'ai.purge_calls';
const DAY_MS = 86_400_000;

/** The parts of the AI features that every module shares: one per process, `ctx.ai`. */
export interface AiServices {
  settings: AiSettings;
  ledger: AiLedger;
}

export function createAiServices(deps: {
  db: Db;
  audit: AuditLog;
  logger: Logger;
  now: () => Date;
}): AiServices {
  return { settings: new AiSettings(deps), ledger: new AiLedger(deps.db) };
}

/**
 * For every installation, also with the AI features off (their old rows stay): the rows of ai_calls older than 13
 * months go every day, and Delete my data takes the person out of them.
 */
export function registerAiHousekeeping(deps: {
  scheduler: Pick<Scheduler, 'registerRecurring'>;
  userData: UserDataRegistry;
  ledger: AiLedger;
  logger: Logger;
}): void {
  deps.scheduler.registerRecurring(PURGE_AI_CALLS_JOB, DAY_MS, async (_payload, job) => {
    const removed = await deps.ledger.purge(job.now);
    if (removed > 0) deps.logger.info({ removed }, 'AI calls purged');
  });
  deps.userData.onErase('ai', (identityId) => deps.ledger.eraseUser(identityId));
}
