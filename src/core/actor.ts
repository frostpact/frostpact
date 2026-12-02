import { PermissionFlagsBits, type RepliableInteraction } from 'discord.js';
import { UserFacingError } from './errors.ts';
import type { MemberInfo } from './gateway/types.ts';
import type { IdentityRepo } from './identity/identityRepo.ts';
import type { IdentityId } from './identity/types.ts';
import type { ManagedObject, ManagedStore } from './managed.ts';
import type { Actor, ActorLevel } from './permissions.ts';
import { coreStrings } from './strings.ts';

export type AllianceRoleKey = 'member' | 'r4' | 'r5';

/** The template key of the Moderator role (`roles` in the template). */
export const MODERATOR_ROLE_KEY = 'moderator';

export interface AllianceRoleRef {
  allianceId: number;
  key: AllianceRoleKey;
  roleId: string;
}

export interface ActorSource {
  identityId: IdentityId;
  userId: string;
  roleIds: readonly string[];
  hasAdministrator: boolean;
}

const LEVELS: Record<AllianceRoleKey, ActorLevel> = { member: 1, r4: 4, r5: 5 };

export function resolveActor(
  src: ActorSource,
  adminRoleId: string,
  allianceRoles: readonly AllianceRoleRef[],
  moderatorRoleId: string | null = null,
): Actor {
  const held = new Set(src.roleIds);
  let allianceId: number | null = null;
  let level: ActorLevel = 0;
  for (const role of allianceRoles) {
    if (!held.has(role.roleId)) continue;
    const roleLevel = LEVELS[role.key];
    if (roleLevel > level) {
      level = roleLevel;
      allianceId = role.allianceId;
    }
  }
  return {
    identityId: src.identityId,
    discordUserId: src.userId,
    isAdmin: src.hasAdministrator || held.has(adminRoleId),
    isModerator: moderatorRoleId !== null && held.has(moderatorRoleId),
    allianceId,
    level,
  };
}

export function allianceRolesOf(managed: readonly ManagedObject[]): AllianceRoleRef[] {
  return managed.flatMap((m) =>
    m.kind === 'role' && m.allianceId !== null && (m.key === 'member' || m.key === 'r4' || m.key === 'r5')
      ? [{ allianceId: m.allianceId, key: m.key, roleId: m.discordId }]
      : [],
  );
}

export class ActorService {
  private readonly managed: ManagedStore;
  private readonly adminRoleId: string;
  private readonly activeAllianceIds: () => Promise<ReadonlySet<number>>;
  private readonly identities: IdentityRepo;

  constructor(
    managed: ManagedStore,
    adminRoleId: string,
    activeAllianceIds: () => Promise<ReadonlySet<number>>,
    identities: IdentityRepo,
  ) {
    this.managed = managed;
    this.adminRoleId = adminRoleId;
    this.activeAllianceIds = activeAllianceIds;
    this.identities = identities;
  }

  async resolve(src: Omit<ActorSource, 'identityId'>): Promise<Actor> {
    const active = await this.activeAllianceIds();
    const managed = await this.managed.list();
    const roles = allianceRolesOf(managed).filter((r) => active.has(r.allianceId));
    const moderator = managed.find(
      (m) => m.kind === 'role' && m.key === MODERATOR_ROLE_KEY && m.allianceId === null,
    );
    const identityId = await this.identities.forDiscord(src.userId);
    return resolveActor({ ...src, identityId }, this.adminRoleId, roles, moderator?.discordId ?? null);
  }

  /**
   * The Actor of a person without Discord: the roles the sync would give on Discord, computed by
   * the caller from the database, through the same resolveActor. Never Admin or Moderator, no snowflake.
   */
  async fromRoles(identityId: IdentityId, roleIds: readonly string[]): Promise<Actor> {
    const active = await this.activeAllianceIds();
    const refs = allianceRolesOf(await this.managed.list()).filter((r) => active.has(r.allianceId));
    const actor = resolveActor(
      { identityId, userId: '', roleIds, hasAdministrator: false },
      this.adminRoleId,
      refs,
      null,
    );
    return { ...actor, discordUserId: null, isAdmin: false, isModerator: false };
  }

  /** The actor of a server member read from the gateway (the web panel): the same rules as fromInteraction. */
  async fromMember(info: MemberInfo): Promise<Actor> {
    return this.resolve({ userId: info.id, roleIds: info.roleIds, hasAdministrator: info.administrator });
  }

  async fromInteraction(interaction: RepliableInteraction): Promise<Actor> {
    if (!interaction.inCachedGuild()) throw new UserFacingError(coreStrings.guildOnly);
    return this.resolve({
      userId: interaction.user.id,
      roleIds: [...interaction.member.roles.cache.keys()],
      hasAdministrator: interaction.memberPermissions.has(PermissionFlagsBits.Administrator),
    });
  }
}

/**
 * Who owns a preview of Add member: the Discord user, or the identity for a person without Discord. A snowflake
 * and a uuid never collide, so a staff member with Discord and one without never share a preview.
 */
export function previewOwner(actor: Pick<Actor, 'discordUserId' | 'identityId'>): string {
  return actor.discordUserId ?? actor.identityId;
}
