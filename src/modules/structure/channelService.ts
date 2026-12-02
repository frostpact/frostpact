import type { AuditLog } from '../../core/audit.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { ChannelInfo, GuildGateway } from '../../core/gateway/types.ts';
import type { ManagedStore } from '../../core/managed.ts';
import { canManageCommonChannels, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { AllianceRepo } from './allianceRepo.ts';
import {
  ARCHIVE_LIMIT,
  COMMON_CATEGORY_KEYS,
  normalizeTextChannelName,
  normalizeVoiceChannelName,
} from './channelRules.ts';
import { structureStrings as s } from './strings.ts';

export interface ChannelServiceDeps {
  gateway: () => GuildGateway;
  managed: ManagedStore;
  alliances: AllianceRepo;
  audit: AuditLog;
}

/**
 * The alliance of a channel row: the one of the R4/R5 who changed it. An Admin acts for the
 * whole server, also when holding the roles of an alliance: the row has none and only the Admins see it.
 */
const rowAlliance = (actor: Actor): number | null => (actor.isAdmin ? null : actor.allianceId);

export class ChannelService {
  private readonly deps: ChannelServiceDeps;

  constructor(deps: ChannelServiceDeps) {
    this.deps = deps;
  }

  async allowedCategoryIds(actor: Actor): Promise<Set<string>> {
    const categories = (await this.deps.managed.list()).filter((m) => m.kind === 'category');
    const ids = new Set<string>();
    if (actor.isAdmin) {
      for (const c of categories) if (!(c.key === 'archive' && c.allianceId === null)) ids.add(c.discordId);
      return ids;
    }
    if (actor.allianceId !== null && actor.level >= 4) {
      const alliance = await this.deps.alliances.findById(actor.allianceId);
      const own = categories.find((c) => c.key === 'alliance' && c.allianceId === actor.allianceId);
      if (alliance?.status === 'active' && own) ids.add(own.discordId);
    }
    if (canManageCommonChannels(actor)) {
      for (const c of categories) {
        if (c.allianceId === null && COMMON_CATEGORY_KEYS.includes(c.key)) ids.add(c.discordId);
      }
    }
    return ids;
  }

  async create(
    actor: Actor,
    input: { name: string; type: 'text' | 'voice'; categoryId: string | null },
  ): Promise<string> {
    const allowed = await this.allowedCategoryIds(actor);
    if (allowed.size === 0) throw new UserFacingError(coreStrings.noPermission);
    const parentId = input.categoryId ?? (await this.defaultCategory(actor));
    if (parentId === null) throw new UserFacingError(s.chooseCategory);
    if (!allowed.has(parentId)) throw new UserFacingError(s.categoryNotAllowed);
    const name =
      input.type === 'voice' ? normalizeVoiceChannelName(input.name) : normalizeTextChannelName(input.name);
    const id = await this.deps.gateway().createChannel({ name, type: input.type, parentId });
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'channel.create',
      target: `<#${id}>`,
      allianceId: rowAlliance(actor),
    });
    return id;
  }

  async rename(actor: Actor, channelId: string, name: string): Promise<void> {
    const channel = await this.manageable(actor, channelId);
    const next = channel.type === 'voice' ? normalizeVoiceChannelName(name) : normalizeTextChannelName(name);
    await this.deps.gateway().renameChannel(channelId, next);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'channel.rename',
      target: `<#${channelId}>`,
      details: { from: channel.name, to: next },
      allianceId: rowAlliance(actor),
    });
  }

  async move(actor: Actor, channelId: string, categoryId: string): Promise<void> {
    await this.manageable(actor, channelId);
    // Moving syncs the channel with its new category, which could open a private template channel to everyone.
    if (await this.deps.managed.findByDiscordId(channelId)) throw new UserFacingError(s.templateChannel);
    if (!(await this.allowedCategoryIds(actor)).has(categoryId))
      throw new UserFacingError(s.categoryNotAllowed);
    await this.deps.gateway().moveChannel(channelId, categoryId, true);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'channel.move',
      target: `<#${channelId}>`,
      allianceId: rowAlliance(actor),
    });
  }

  async archive(actor: Actor, channelId: string): Promise<void> {
    await this.manageable(actor, channelId);
    if (await this.deps.managed.findByDiscordId(channelId)) throw new UserFacingError(s.templateChannel);
    const archive = await this.deps.managed.find({ kind: 'category', key: 'archive', allianceId: null });
    if (!archive) throw new UserFacingError(s.runSetupFirst);
    const gw = this.deps.gateway();
    if ((await gw.countChildren(archive.discordId)) >= ARCHIVE_LIMIT)
      throw new UserFacingError(s.archiveFull);
    await gw.moveChannel(channelId, archive.discordId, true);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'channel.archive',
      target: `<#${channelId}>`,
      allianceId: rowAlliance(actor),
    });
  }

  async assertRemovable(actor: Actor, channelId: string): Promise<ChannelInfo> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const channel = await this.deps.gateway().getChannel(channelId);
    if (!channel || channel.type === 'category') throw new UserFacingError(s.channelNotFound);
    if (await this.deps.managed.findByDiscordId(channelId)) throw new UserFacingError(s.templateChannel);
    return channel;
  }

  async remove(actor: Actor, channelId: string): Promise<string> {
    const channel = await this.assertRemovable(actor, channelId);
    await this.deps.gateway().deleteChannel(channelId);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'channel.delete',
      target: `#${channel.name}`,
      allianceId: rowAlliance(actor),
    });
    return channel.name;
  }

  private async defaultCategory(actor: Actor): Promise<string | null> {
    if (actor.allianceId === null || actor.level < 4) return null;
    const own = await this.deps.managed.find({
      kind: 'category',
      key: 'alliance',
      allianceId: actor.allianceId,
    });
    return own?.discordId ?? null;
  }

  private async manageable(actor: Actor, channelId: string): Promise<ChannelInfo> {
    const channel = await this.deps.gateway().getChannel(channelId);
    if (!channel || channel.type === 'category') throw new UserFacingError(s.channelNotFound);
    const allowed = await this.allowedCategoryIds(actor);
    if (allowed.size === 0) throw new UserFacingError(coreStrings.noPermission);
    if (channel.parentId === null || !allowed.has(channel.parentId))
      throw new UserFacingError(s.categoryNotAllowed);
    return channel;
  }
}
