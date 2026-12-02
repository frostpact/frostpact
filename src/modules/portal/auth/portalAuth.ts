import type { ActorService, AllianceRoleRef } from '../../../core/actor.ts';
import type { GuildGateway, MemberInfo } from '../../../core/gateway/types.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { IdentityId, Person } from '../../../core/identity/types.ts';
import type { Actor } from '../../../core/permissions.ts';
import type { MemberRepo } from '../../members/memberRepo.ts';
import { expectedRoleIds } from '../../members/roles.ts';
import type { MemberRow } from '../../members/types.ts';

export interface PortalPerson {
  person: Person;
  member: MemberRow | null;
  actor: Actor;
  /** The Discord member of the server, for a person with Discord. */
  info: MemberInfo | null;
  /** The real roles for a person with Discord, the roles the sync would give for one without. */
  roleIds: readonly string[];
}

export type PortalCheck =
  | { ok: true; who: PortalPerson }
  | { ok: false; reason: 'unknown' | 'erased' | 'not_in_server' | 'portal_closed' };

export interface PortalAuthDeps {
  identities: IdentityRepo;
  members: MemberRepo;
  gateway: () => GuildGateway;
  actors: ActorService;
  /** The alliance roles the sync gives (allianceRolesOf of the managed objects). */
  allianceRoles: () => Promise<AllianceRoleRef[]>;
  open: boolean;
}

/**
 * Who uses the portal, rebuilt on every request: an identity not erased; with Discord, a
 * member of the server, with the Actor of Discord; without, the Actor of the roles the sync would give. With the
 * portal closed only an Admin passes.
 */
export class PortalAuth {
  private readonly deps: PortalAuthDeps;

  constructor(deps: PortalAuthDeps) {
    this.deps = deps;
  }

  async resolve(identityId: IdentityId): Promise<PortalCheck> {
    const person = await this.deps.identities.person(identityId);
    if (!person) return { ok: false, reason: 'unknown' };
    if (await this.deps.identities.erased(identityId)) return { ok: false, reason: 'erased' };
    const member = await this.deps.members.get(identityId);
    let actor: Actor;
    let info: MemberInfo | null = null;
    let roleIds: readonly string[];
    if (person.discordUserId !== null) {
      info = await this.deps.gateway().getMember(person.discordUserId);
      if (!info || info.bot) return { ok: false, reason: 'not_in_server' };
      actor = await this.deps.actors.fromMember(info);
      roleIds = info.roleIds;
    } else {
      roleIds = [...expectedRoleIds(member, await this.deps.allianceRoles())];
      actor = await this.deps.actors.fromRoles(identityId, [...roleIds]);
    }
    if (!this.deps.open && !actor.isAdmin) return { ok: false, reason: 'portal_closed' };
    return { ok: true, who: { person, member, actor, info, roleIds } };
  }
}

/** An Admin of the server (only with Discord), the only person the portal speaks to while it is closed. */
export async function isPortalAdmin(
  d: Pick<PortalAuthDeps, 'identities' | 'gateway' | 'actors'>,
  id: IdentityId,
): Promise<boolean> {
  const person = await d.identities.person(id);
  if (!person || person.discordUserId === null) return false;
  const info = await d.gateway().getMember(person.discordUserId);
  return info !== null && !info.bot && (await d.actors.fromMember(info)).isAdmin;
}

/** Who may get a push or calendar events now: everyone with the portal open, only the Admins with it closed. */
export function admission(
  open: boolean,
  d: Pick<PortalAuthDeps, 'identities' | 'gateway' | 'actors'>,
): (id: IdentityId) => Promise<boolean> {
  return open ? async () => true : (id) => isPortalAdmin(d, id);
}
