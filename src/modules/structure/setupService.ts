import { ne } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { tempChannels, tickets } from '../../core/db/schema.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { Logger } from '../../core/logger.ts';
import type { ManagedObject, ManagedStore, ObjectKind } from '../../core/managed.ts';
import type { PanelRegistry } from '../../core/panels.ts';
import type { AllianceRepo } from './allianceRepo.ts';
import { applyPlan, type ApplyReport } from './applier.ts';
import { buildPlan } from './planner.ts';
import { structureStrings } from './strings.ts';
import type { Template } from './template.ts';
import type { Plan } from './types.ts';

export interface SetupDeps {
  db: Db;
  gateway: () => GuildGateway;
  template: () => Template;
  panels: PanelRegistry;
  managed: ManagedStore;
  alliances: AllianceRepo;
  adminRoleId: string;
  logger: Logger;
}

export class SetupService {
  private readonly deps: SetupDeps;
  /** The bot is a single process, so an in-memory flag is enough to keep two runs from building twice. */
  private applying = false;

  constructor(deps: SetupDeps) {
    this.deps = deps;
  }

  isApplying(): boolean {
    return this.applying;
  }

  async plan(): Promise<Plan> {
    const gw = this.deps.gateway();
    const [snapshot, managed, active, temp, open] = await Promise.all([
      gw.snapshot(),
      this.deps.managed.list(),
      this.deps.alliances.listActive(),
      this.deps.db.select({ id: tempChannels.channelId }).from(tempChannels),
      this.deps.db.select({ id: tickets.channelId }).from(tickets).where(ne(tickets.status, 'closed')),
    ]);
    const alivePanelIds = new Set<string>();
    for (const m of managed) {
      if (m.kind === 'panel' && m.channelId !== null && (await gw.messageExists(m.channelId, m.discordId))) {
        alivePanelIds.add(m.discordId);
      }
    }
    return buildPlan({
      template: this.deps.template(),
      alliances: active.map((a) => ({ id: a.id, tag: a.tag })),
      managed,
      snapshot,
      alivePanelIds,
      ignoredChannelIds: new Set([
        ...temp.map((t) => t.id),
        ...open.flatMap((t) => (t.id === null ? [] : [t.id])),
      ]),
      adminRoleId: this.deps.adminRoleId,
      knownPanels: this.deps.panels.kinds(),
    });
  }

  /**
   * Plans and applies the template. Only one run at a time: a second call while one is running is refused.
   * `beforePlan` runs while the run is held, e.g. to create the alliance the run must build.
   */
  async apply(beforePlan?: () => Promise<void>): Promise<{ plan: Plan; report: ApplyReport }> {
    // Checked and set before the first await, so two overlapping calls can never both pass.
    if (this.applying) throw new UserFacingError(structureStrings.setupInProgress);
    this.applying = true;
    try {
      await beforePlan?.();
      const plan = await this.plan();
      if (plan.issues.some((i) => i.blocking)) {
        return {
          plan,
          report: { executed: 0, total: plan.ops.length, error: structureStrings.blockedByIssues },
        };
      }
      const gw = this.deps.gateway();
      const report = await applyPlan(plan, {
        gateway: gw,
        managed: this.deps.managed,
        panels: this.deps.panels,
        identity: await gw.identity(),
      });
      if (report.error) this.deps.logger.warn({ error: report.error }, 'setup apply stopped');
      return { plan, report };
    } finally {
      this.applying = false;
    }
  }

  /**
   * Re-renders panel messages in place. A panel that fails (e.g. Discord rejects it) is logged and skipped,
   * so one bad panel never blocks the others. Returns how many were updated.
   */
  async refreshPanels(kind?: string, allianceId?: number | null): Promise<number> {
    let refreshed = 0;
    for (const m of await this.panelsMatching(kind, allianceId)) {
      try {
        if (await this.renderInPlace(m)) refreshed++;
      } catch (err) {
        this.deps.logger.warn({ err, panel: m.key, allianceId: m.allianceId }, 'could not refresh panel');
      }
    }
    return refreshed;
  }

  /**
   * Re-renders the matching panels in place and throws as soon as one fails (the error is logged first).
   * A panel message that no longer exists is not a failure: the next /setup apply posts it again.
   */
  async refreshPanel(kind: string, allianceId: number | null): Promise<void> {
    for (const m of await this.panelsMatching(kind, allianceId)) {
      try {
        await this.renderInPlace(m);
      } catch (err) {
        this.deps.logger.warn({ err, panel: m.key, allianceId: m.allianceId }, 'could not refresh panel');
        throw err;
      }
    }
  }

  private async panelsMatching(kind?: string, allianceId?: number | null): Promise<ManagedObject[]> {
    const known = this.deps.panels.kinds();
    return (await this.deps.managed.list()).filter(
      (m) =>
        m.kind === 'panel' &&
        m.channelId !== null &&
        known.has(m.key) &&
        (kind === undefined || m.key === kind) &&
        (allianceId === undefined || m.allianceId === allianceId),
    );
  }

  /** Returns false when the message no longer exists. */
  private async renderInPlace(m: ManagedObject): Promise<boolean> {
    if (m.channelId === null) return false;
    const payload = await this.deps.panels.render(m.key, { allianceId: m.allianceId });
    return this.deps.gateway().editMessage(m.channelId, m.discordId, payload);
  }

  async discordId(kind: ObjectKind, key: string, allianceId: number | null): Promise<string | null> {
    return (await this.deps.managed.find({ kind, key, allianceId }))?.discordId ?? null;
  }

  channelId(key: string, allianceId: number | null): Promise<string | null> {
    return this.discordId('channel', key, allianceId);
  }

  categoryId(key: string, allianceId: number | null): Promise<string | null> {
    return this.discordId('category', key, allianceId);
  }

  roleId(key: string, allianceId: number | null): Promise<string | null> {
    return this.discordId('role', key, allianceId);
  }
}
