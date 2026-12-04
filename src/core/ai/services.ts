import type { AuditLog } from '../audit.ts';
import type { Db } from '../db/client.ts';
import type { Logger } from '../logger.ts';
import { AiSettings } from './settings.ts';

/** The parts of the AI features that every module shares: one per process, `ctx.ai`. */
export interface AiServices {
  settings: AiSettings;
}

export function createAiServices(deps: {
  db: Db;
  audit: AuditLog;
  logger: Logger;
  now: () => Date;
}): AiServices {
  return { settings: new AiSettings(deps) };
}
