import { ActionRowBuilder, ButtonStyle, type ButtonBuilder } from 'discord.js';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AuditLog } from '../../core/audit.ts';
import type { Db } from '../../core/db/client.ts';
import { tempChannels } from '../../core/db/schema.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { GuildGateway } from '../../core/gateway/types.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import type { ManagedStore } from '../../core/managed.ts';
import { canCreateSharedTemp, isStaffOf, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import type { AllianceRepo } from './allianceRepo.ts';
import { resolveOverwrites } from './applier.ts';
import { ARCHIVE_LIMIT, normalizeTextChannelName } from './channelRules.ts';
import { extendExpiry, unix, warningAt } from './duration.ts';
import { sharedTempOverwrites } from './overwrites.ts';
import { structureStrings as s } from './strings.ts';
import { actionButton } from './ui.ts';

export const TEMP_WARNING_JOB = 'structure.temp_warning';
export const TEMP_ARCHIVE_JOB = 'structure.temp_archive';

const payloadSchema = z.object({ channelId: z.string(), expiresAt: z.string() });

export interface TempServiceDeps {
  db: Db;
  gateway: () => GuildGateway;
  managed: ManagedStore;
  alliances: AllianceRepo;
  audit: AuditLog;
  scheduler: Scheduler;
  identities: IdentityRepo;
}

export interface TempCreateInput {
  name: string;
  durationMs: number;
  shared: boolean;
  allianceIds?: number[];
  /** Target alliance for a non-shared channel (e.g. an Admin acting from an alliance staff panel). */
  allianceId?: number;
}

/** The only extensions the warning buttons offer; anything else in a button id is refused. */
export const EXTEND_DAYS: readonly number[] = [1, 3, 7];

export function extendButtons(channelId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    EXTEND_DAYS.map((days) =>
      actionButton('temp-extend', days === 1 ? '+1 day' : `+${days} days`, ButtonStyle.Secondary, [
        channelId,
        days,
      ]),
    ),
  );
}

export class TempService {
  private readonly deps: TempServiceDeps;

  constructor(deps: TempServiceDeps) {
    this.deps = deps;
  }

  async create(
    actor: Actor,
    input: TempCreateInput,
    now = new Date(),
  ): Promise<{ channelId: string; expiresAt: Date }> {
    const name = normalizeTextChannelName(input.name);
    const gw = this.deps.gateway();
    let channelId: string;
    let allianceId: number | null;
    if (input.shared) {
      if (!canCreateSharedTemp(actor)) throw new UserFacingError(s.sharedNeedsR5);
      const parent = await this.deps.managed.find({ kind: 'category', key: 'war-room', allianceId: null });
      if (!parent) throw new UserFacingError(s.runSetupFirst);
      const active = await this.deps.alliances.listActive();
      const chosen = input.allianceIds?.length
        ? active.filter((a) => input.allianceIds?.includes(a.id))
        : active;
      const roleIds = new Map(
        (await this.deps.managed.list())
          .filter((m) => m.kind === 'role')
          .map((m) => [`${m.key}:${m.allianceId ?? '-'}`, m.discordId] as const),
      );
      const overwrites = resolveOverwrites(sharedTempOverwrites(chosen.map((a) => a.id)), {
        ...(await gw.identity()),
        roleId: (key, id) => roleIds.get(`${key}:${id ?? '-'}`),
      });
      channelId = await gw.createChannel({ name, type: 'text', parentId: parent.discordId, overwrites });
      allianceId = null;
    } else {
      const target = input.allianceId ?? actor.allianceId;
      if (target === null || !isStaffOf(actor, target)) throw new UserFacingError(s.tempNeedsStaff);
      const parent = await this.deps.managed.find({ kind: 'category', key: 'alliance', allianceId: target });
      if (!parent) throw new UserFacingError(s.runSetupFirst);
      channelId = await gw.createChannel({ name, type: 'text', parentId: parent.discordId });
      allianceId = target;
    }
    const expiresAt = new Date(now.getTime() + input.durationMs);
    await this.deps.db
      .insert(tempChannels)
      .values({ channelId, allianceId, createdBy: actor.identityId, expiresAt });
    await this.schedule(channelId, now, expiresAt);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'temp.create',
      target: `<#${channelId}>`,
      details: { expires: expiresAt.toISOString(), shared: input.shared },
      // The alliance of the channel; a shared one is the server's.
      allianceId,
    });
    return { channelId, expiresAt };
  }

  async handleWarning(payload: unknown): Promise<void> {
    const p = payloadSchema.parse(payload);
    const row = await this.current(p);
    if (!row) return;
    if (!(await this.deps.gateway().getChannel(p.channelId))) {
      await this.forget(p.channelId);
      return;
    }
    // A creator without Discord (or no longer known) cannot be pinged: the warning goes out without a mention.
    const creator = await this.deps.identities.person(row.createdBy);
    const snowflake = creator?.discordUserId ?? null;
    await this.deps.gateway().sendMessage(p.channelId, {
      content: s.tempWarning(snowflake === null ? null : `<@${snowflake}>`, unix(row.expiresAt)),
      components: [extendButtons(p.channelId)],
      allowedMentions: { users: snowflake === null ? [] : [snowflake] },
    });
    await this.deps.db
      .update(tempChannels)
      .set({ warned: true })
      .where(eq(tempChannels.channelId, p.channelId));
  }

  async handleArchive(payload: unknown): Promise<void> {
    const p = payloadSchema.parse(payload);
    const row = await this.current(p);
    if (!row) return;
    const gw = this.deps.gateway();
    if (!(await gw.getChannel(p.channelId))) {
      await this.forget(p.channelId);
      return;
    }
    const archive = await this.deps.managed.find({ kind: 'category', key: 'archive', allianceId: null });
    if (!archive) throw new Error('ARCHIVE category missing: run /setup apply');
    if ((await gw.countChildren(archive.discordId)) >= ARCHIVE_LIMIT)
      throw new Error('ARCHIVE is full (50 channels)');
    await gw.moveChannel(p.channelId, archive.discordId, true);
    await this.forget(p.channelId);
    await this.deps.audit.record({
      actorId: null,
      action: 'temp.archive',
      target: `<#${p.channelId}>`,
      allianceId: row.allianceId,
    });
  }

  async extend(actor: Actor, channelId: string, days: number, now = new Date()): Promise<Date> {
    const [row] = await this.deps.db.select().from(tempChannels).where(eq(tempChannels.channelId, channelId));
    if (!row) throw new UserFacingError(s.notTempChannel);
    const allowed =
      actor.identityId === row.createdBy ||
      actor.isAdmin ||
      (row.allianceId !== null ? isStaffOf(actor, row.allianceId) : actor.level === 5);
    if (!allowed) throw new UserFacingError(coreStrings.noPermission);
    const expiresAt = extendExpiry(row.expiresAt, days, now);
    await this.deps.db
      .update(tempChannels)
      .set({ expiresAt, warned: false })
      .where(eq(tempChannels.channelId, channelId));
    await this.schedule(channelId, now, expiresAt);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'temp.extend',
      target: `<#${channelId}>`,
      details: { expires: expiresAt.toISOString() },
      allianceId: row.allianceId,
    });
    return expiresAt;
  }

  private async schedule(channelId: string, now: Date, expiresAt: Date): Promise<void> {
    const payload = { channelId, expiresAt: expiresAt.toISOString() };
    await this.deps.scheduler.enqueue(TEMP_WARNING_JOB, warningAt(now, expiresAt), payload);
    await this.deps.scheduler.enqueue(TEMP_ARCHIVE_JOB, expiresAt, payload);
  }

  /** The temp channel row, only if the job was scheduled for its current expiry. */
  private async current(p: z.infer<typeof payloadSchema>) {
    const [row] = await this.deps.db
      .select()
      .from(tempChannels)
      .where(eq(tempChannels.channelId, p.channelId));
    return row && row.expiresAt.toISOString() === p.expiresAt ? row : null;
  }

  private async forget(channelId: string): Promise<void> {
    await this.deps.db.delete(tempChannels).where(eq(tempChannels.channelId, channelId));
  }
}
