import type { ActorService } from '../../../core/actor.ts';
import type { GuildGateway, MemberInfo } from '../../../core/gateway/types.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import { asIdentityId, isIdentityId } from '../../../core/identity/types.ts';
import { canUsePanel, type Actor } from '../../../core/permissions.ts';
import type { WebSubject } from '../../../core/web/sessions.ts';
import type { PortalAuth } from '../../portal/auth/portalAuth.ts';

/** Why a person may not use the panel; each is a code of /admin/login?error= (SignInError). */
export type StaffRefusal = 'not_in_server' | 'not_staff' | 'portal_closed' | 'signed_out';

export type StaffCheck =
  { ok: true; actor: Actor; info: MemberInfo | null; name: string } | { ok: false; reason: StaffRefusal };

/**
 * Who may use the staff panel: Admin, R4 or R5 (canUsePanel), rebuilt on
 * every request. A Discord user from the discord.js cache; a member of the portal (`portal_member`, the hand-off) with
 * the rules of the portal, PortalAuth: not erased, still in the server with Discord, only the Admins with the portal
 * closed.
 */
export class StaffAuth {
  private readonly gateway: () => GuildGateway;
  private readonly actors: ActorService;
  private readonly identities: IdentityRepo;
  private readonly portal: PortalAuth | null;

  constructor(deps: {
    gateway: () => GuildGateway;
    actors: ActorService;
    identities: IdentityRepo;
    /** Null without the portal module: a session of a member of the portal does not pass. */
    portal: PortalAuth | null;
  }) {
    this.gateway = deps.gateway;
    this.actors = deps.actors;
    this.identities = deps.identities;
    this.portal = deps.portal;
  }

  /** The staff member signed in with Discord: the Actor carries their identity. */
  async resolve(discordUserId: string): Promise<StaffCheck> {
    const info = await this.gateway().getMember(discordUserId);
    if (!info) return { ok: false, reason: 'not_in_server' };
    if (info.bot) return { ok: false, reason: 'not_staff' };
    const actor = await this.actors.fromMember(info);
    return canUsePanel(actor)
      ? { ok: true, actor, info, name: info.displayName }
      : { ok: false, reason: 'not_staff' };
  }

  /** The subject of a session of the panel: a Discord user, or a member of the portal. */
  async resolveSubject(subject: WebSubject): Promise<StaffCheck> {
    if (subject.kind === 'discord') return this.resolve(subject.id);
    if (this.portal === null || !isIdentityId(subject.id)) return { ok: false, reason: 'signed_out' };
    const check = await this.portal.resolve(asIdentityId(subject.id));
    if (!check.ok) {
      const reason: StaffRefusal =
        check.reason === 'not_in_server' || check.reason === 'portal_closed' ? check.reason : 'signed_out';
      return { ok: false, reason };
    }
    const { actor, info, person } = check.who;
    if (!canUsePanel(actor)) return { ok: false, reason: 'not_staff' };
    return { ok: true, actor, info, name: info?.displayName ?? (await this.identities.nickname(person.id)) };
  }
}
