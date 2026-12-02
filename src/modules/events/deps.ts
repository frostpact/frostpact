import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Notices } from '../../core/notices.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import type { SetupService } from '../structure/setupService.ts';
import { EventRepo } from './eventRepo.ts';

/** Everything the events services share. */
export interface EventsDeps {
  repo: EventRepo;
  alliances: AllianceRepo;
  setup: SetupService;
  gateway: () => GuildGateway;
  audit: AuditLog;
  scheduler: Scheduler;
  logger: Logger;
  /** What the portal is told: the reminders. */
  notices: Notices;
  guildId: string;
}

/**
 * The events services' dependencies, for the events module and for the staff panel. Every
 * part is stateless, so each module can build its own; only the events module registers the jobs.
 */
export function createEventsDeps(ctx: ModuleContext): EventsDeps {
  return {
    repo: new EventRepo(ctx.db),
    alliances: ctx.alliances,
    setup: ctx.setup,
    gateway: ctx.gateway,
    audit: ctx.audit,
    scheduler: ctx.scheduler,
    logger: ctx.logger,
    notices: ctx.notices,
    guildId: ctx.config.guildId,
  };
}
