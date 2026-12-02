import type { AuditLog } from '../../core/audit.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { ManagedStore } from '../../core/managed.ts';
import type { Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { Alliance, AllianceKind, AllianceRepo, NewAlliance } from './allianceRepo.ts';
import { resolveOverwrites, type ApplyReport } from './applier.ts';
import { desiredOverwrites } from './overwrites.ts';
import type { SetupService } from './setupService.ts';
import { structureStrings } from './strings.ts';

const KINDS: readonly AllianceKind[] = ['main', 'sister', 'academy'];

export function parseAllianceInput(raw: {
  tag: string;
  name: string;
  kind: string;
  state: string | number;
}): NewAlliance {
  const tag = raw.tag.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,5}$/.test(tag)) throw new UserFacingError(structureStrings.invalidTag);
  const name = raw.name.trim();
  if (name.length < 1 || name.length > 50) throw new UserFacingError(structureStrings.invalidAllianceName);
  const kind = KINDS.find((k) => k === raw.kind);
  if (!kind) throw new UserFacingError(structureStrings.invalidKind);
  const kid = typeof raw.state === 'number' ? raw.state : Number(raw.state.trim());
  if (!Number.isInteger(kid) || kid < 1 || kid > 99_999)
    throw new UserFacingError(structureStrings.invalidState);
  return { tag, name, kind, kid };
}

export interface AllianceServiceDeps {
  repo: AllianceRepo;
  setup: SetupService;
  audit: AuditLog;
  gateway: () => GuildGateway;
  managed: ManagedStore;
}

export class AllianceService {
  private readonly deps: AllianceServiceDeps;

  constructor(deps: AllianceServiceDeps) {
    this.deps = deps;
  }

  async add(actor: Actor, input: NewAlliance): Promise<{ alliance: Alliance; report: ApplyReport }> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    // A refused add must not leave an alliance row without its roles and channels.
    if (this.deps.setup.isApplying()) throw new UserFacingError(structureStrings.setupInProgress);
    const created: { alliance?: Alliance } = {};
    // Checked and created inside the setup run: a run started meanwhile refuses this add before the insert.
    const { report } = await this.deps.setup.apply(async () => {
      if (input.kind === 'main' && (await this.deps.repo.findMain()))
        throw new UserFacingError(structureStrings.mainExists);
      created.alliance = await this.deps.repo.create(input);
    });
    const { alliance } = created;
    if (!alliance) throw new Error('alliance was not created');
    // The donations title names the main alliance.
    await this.deps.setup.refreshPanels('donations');
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'alliance.add',
      target: alliance.tag,
      details: { kind: alliance.kind, state: alliance.kid },
      allianceId: alliance.id,
    });
    return { alliance, report };
  }

  async archive(actor: Actor, tag: string): Promise<Alliance> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    // Archiving renames the category and rewrites its permissions: not while a setup run changes the same objects.
    if (this.deps.setup.isApplying()) throw new UserFacingError(structureStrings.setupInProgress);
    const alliance = await this.deps.repo.findByTag(tag);
    if (!alliance || alliance.status !== 'active')
      throw new UserFacingError(structureStrings.allianceNotFound(tag.toUpperCase()));

    const category = await this.deps.managed.find({
      kind: 'category',
      key: 'alliance',
      allianceId: alliance.id,
    });
    if (category) {
      const gw = this.deps.gateway();
      const active = (await this.deps.repo.listActive()).filter((a) => a.id !== alliance.id);
      const roleIds = new Map(
        (await this.deps.managed.list())
          .filter((m) => m.kind === 'role')
          .map((m) => [`${m.key}:${m.allianceId ?? '-'}`, m.discordId] as const),
      );
      const desired = desiredOverwrites(
        { view: ['r5'], send: [], manage: [] },
        { alliances: active.map((a) => ({ id: a.id, tag: a.tag })), ownAllianceId: null },
        'category',
      );
      const overwrites = resolveOverwrites(desired, {
        ...(await gw.identity()),
        roleId: (key, allianceId) => roleIds.get(`${key}:${allianceId ?? '-'}`),
      });
      await gw.renameChannel(category.discordId, `🗄️ ${alliance.tag}`);
      await gw.setOverwrites(category.discordId, overwrites);
      for (const channel of (await gw.snapshot()).channels.values()) {
        if (channel.parentId === category.discordId) await gw.lockPermissions(channel.id);
      }
    }
    await this.deps.repo.archive(alliance.id);
    await this.deps.setup.refreshPanels('donations');
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'alliance.archive',
      target: alliance.tag,
      allianceId: alliance.id,
    });
    return { ...alliance, status: 'archived' };
  }
}
