import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { Logger } from '../../core/logger.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Notices } from '../../core/notices.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import type { SetupService } from '../structure/setupService.ts';
import { SuggestionRepo } from './suggestionRepo.ts';

/** Everything the suggestions service uses: the core and the structure module only. */
export interface SuggestionsDeps {
  repo: SuggestionRepo;
  alliances: AllianceRepo;
  setup: SetupService;
  gateway: () => GuildGateway;
  audit: AuditLog;
  identities: IdentityRepo;
  logger: Logger;
  notices: Notices;
}

/** The suggestions service's dependencies, for the suggestions module and the portal: every part is stateless. */
export function createSuggestionsDeps(ctx: ModuleContext): SuggestionsDeps {
  return {
    repo: new SuggestionRepo(ctx.db),
    alliances: ctx.alliances,
    setup: ctx.setup,
    gateway: ctx.gateway,
    audit: ctx.audit,
    identities: ctx.identities,
    logger: ctx.logger,
    notices: ctx.notices,
  };
}
