import type { PlayerDataProvider } from '../../adapters/playerData.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Notices } from '../../core/notices.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import { createMembersDeps } from '../members/deps.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import type { SetupService } from '../structure/setupService.ts';
import { TicketRepo } from './ticketRepo.ts';
import { TicketParticipants } from './participants.ts';

/** Everything the tickets services share. */
export interface TicketsDeps {
  repo: TicketRepo;
  participants: TicketParticipants;
  /** From the members module: who is approved, and Accept & register. */
  members: MemberRepo;
  provider: PlayerDataProvider;
  alliances: AllianceRepo;
  setup: SetupService;
  gateway: () => GuildGateway;
  audit: AuditLog;
  identities: IdentityRepo;
  scheduler: Scheduler;
  logger: Logger;
  /** Mentioned on reports and on the support tickets of people without an alliance. */
  adminRoleId: string;
  /** What the services tell the portal. */
  notices: Notices;
}

/** The tickets services' dependencies, for the tickets module and the portal: every part is stateless. */
export function createTicketsDeps(ctx: ModuleContext): TicketsDeps {
  const members = createMembersDeps(ctx);
  return {
    repo: new TicketRepo(ctx.db),
    participants: new TicketParticipants(ctx.db),
    members: members.repo,
    provider: members.provider,
    alliances: ctx.alliances,
    setup: ctx.setup,
    gateway: ctx.gateway,
    audit: ctx.audit,
    identities: ctx.identities,
    scheduler: ctx.scheduler,
    logger: ctx.logger,
    adminRoleId: ctx.config.adminRoleId,
    notices: ctx.notices,
  };
}
