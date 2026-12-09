import type { PlayerDataProvider } from '../../adapters/playerData.ts';
import { WhiteoutStatsProvider } from '../../adapters/whiteoutstats.ts';
import { giftcodeRedeemOn } from '../../core/config.ts';
import { userAgent } from '../../core/userAgent.ts';
import type { AccountEvents } from '../../core/accountEvents.ts';
import type { AuditLog } from '../../core/audit.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import { IdentityLinkRequests } from '../../core/identity/linkRequests.ts';
import type { IdentityId, Person } from '../../core/identity/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { Notices } from '../../core/notices.ts';
import type { ModuleContext } from '../../core/module.ts';
import type { Actor } from '../../core/permissions.ts';
import type { ProfileSections } from '../../core/profileSections.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import type { UserDataRegistry } from '../../core/userData.ts';
import { WebSessionStore } from '../../core/web/sessions.ts';
import type { AllianceRepo } from '../structure/allianceRepo.ts';
import type { SetupService } from '../structure/setupService.ts';
import { quotaSeen, watchQuota } from './quota.ts';
import { MemberRepo } from './memberRepo.ts';
import type { MemberRow } from './types.ts';
import { RoleSync } from './roleSync.ts';

/** Everything the members services share. */
export interface MembersDeps {
  repo: MemberRepo;
  alliances: AllianceRepo;
  setup: SetupService;
  gateway: () => GuildGateway;
  roles: RoleSync;
  audit: AuditLog;
  identities: IdentityRepo;
  /** The Discord accounts that ask to be linked to a member of the portal. */
  linkRequests: IdentityLinkRequests;
  /** The portal module: null when it is off (no add without Discord); `open` is PORTAL_OPEN. */
  portal: { open: boolean } | null;
  /** Ends the portal sessions of a member who leaves the alliance. */
  portalSessions: { revokeIdentity(id: IdentityId): Promise<number> };
  scheduler: Scheduler;
  provider: PlayerDataProvider;
  logger: Logger;
  guildId: string;
  maxFarmAccounts: number;
  /**
   * Automatic gift code redemption runs: the approval DMs say that gift codes are on for the new
   * accounts, and /account giftcodes changes the setting.
   */
  giftcodes: boolean;
  /** The other modules' data about a user, deleted with the registration. */
  userData: UserDataRegistry;
  /** The other modules' fields of /profile. */
  profileSections: ProfileSections;
  /** Tells the other modules when a user's accounts start taking gift codes. */
  accountEvents: AccountEvents;
  /** Tells the portal what happens to a person without Discord, in place of a DM. */
  notices: Notices;
}

/**
 * The members services' dependencies, for the members module and for the modules that use its services
 * (tickets: Accept & register). Every part is stateless, so each module can build its own.
 */
export function createMembersDeps(ctx: ModuleContext): MembersDeps {
  const apiKey = ctx.config.whiteoutStatsApiKey;
  if (!apiKey) throw new Error('The members module needs WHITEOUTSTATS_API_KEY');
  return {
    repo: new MemberRepo(ctx.db),
    alliances: ctx.alliances,
    setup: ctx.setup,
    gateway: ctx.gateway,
    roles: new RoleSync({ managed: ctx.managed, gateway: ctx.gateway }),
    audit: ctx.audit,
    identities: ctx.identities,
    linkRequests: new IdentityLinkRequests(ctx.db),
    portal: ctx.config.enabledModules.includes('portal') ? { open: ctx.config.portalOpen } : null,
    portalSessions: portalSessionsOf(new WebSessionStore(ctx.db)),
    scheduler: ctx.scheduler,
    // Every lookup of the process notes the quota it saw, for /metrics.
    provider: watchQuota(
      new WhiteoutStatsProvider({
        apiKey,
        userAgent: userAgent(ctx.config.gitSha, 'alliance member lookup'),
      }),
      quotaSeen(ctx),
    ),
    logger: ctx.logger,
    guildId: ctx.config.guildId,
    maxFarmAccounts: ctx.config.maxFarmAccounts,
    giftcodes: giftcodeRedeemOn(ctx.config),
    userData: ctx.userData,
    profileSections: ctx.profileSections,
    accountEvents: ctx.accountEvents,
    notices: ctx.notices,
  };
}

/**
 * The portal sessions of a member are the ones of the subject `portal_member` with the uuid of the identity: the
 * portal sessions and the panel sessions opened from the portal.
 */
export function portalSessionsOf(store: WebSessionStore): MembersDeps['portalSessions'] {
  return { revokeIdentity: (id) => store.revokePortalMember(id) };
}

/** The person of a member row, for the text and the audit helpers. */
export function personOfMember(member: Pick<MemberRow, 'identityId' | 'discordUserId'>): Person {
  return { id: member.identityId, discordUserId: member.discordUserId };
}

/** The person who acts: a mention, or the nickname for someone without Discord. */
export function personOfActor(actor: Actor): Person {
  return { id: actor.identityId, discordUserId: actor.discordUserId };
}

/** A person by id, for a text: a bare person (no Discord) when the row is gone, so the text shows no mention. */
export async function personById(deps: Pick<MembersDeps, 'identities'>, id: IdentityId): Promise<Person> {
  return (await deps.identities.person(id)) ?? { id, discordUserId: null };
}

export { messageLink } from '../../core/text.ts';
