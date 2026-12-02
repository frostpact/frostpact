import { eq, sql } from 'drizzle-orm';
import type { AuditLog } from '../../core/audit.ts';
import type { Db } from '../../core/db/client.ts';
import { portalSilences } from '../../core/db/schema.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { Logger } from '../../core/logger.ts';
import type { Notices } from '../../core/notices.ts';
import type { IdentityRepo } from '../../core/identity/identityRepo.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import { canSilence, type Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import { ApiError } from '../../core/web/errors.ts';
import type { Viewer } from '../bridge/access.ts';
import type { MemberRepo } from '../members/memberRepo.ts';
import { portalStrings } from './strings.ts';

/** One change of the silence of a person at a time: the audit names the silence it replaced. */
const SILENCE_LOCK = 2_026_500;

/** The end of the silence of a person, or null when it is over or there is none. */
export async function silencedUntil(db: Db, identityId: IdentityId, now: Date): Promise<Date | null> {
  const [row] = await db
    .select({ until: portalSilences.until })
    .from(portalSilences)
    .where(eq(portalSilences.identityId, identityId));
  return row && row.until > now ? row.until : null;
}

/** The timeout of Discord the person is under, or null. Discord exempts the Administrator and the owner of the server. */
export function activeTimeout(
  viewer: Pick<Viewer, 'timeoutUntil' | 'administrator'>,
  now: Date,
): Date | null {
  const until = viewer.timeoutUntil;
  return !viewer.administrator && until !== null && until > now ? until : null;
}

/** Until when the person cannot write: the later of the silence of the portal and the timeout of Discord. */
export async function writeBlockedUntil(db: Db, viewer: Viewer, now: Date): Promise<Date | null> {
  // Who has Discord is under its timeout only: a silence set before they linked it no longer counts.
  const silence = viewer.discordUserId === null ? await silencedUntil(db, viewer.identityId, now) : null;
  const ends = [silence, activeTimeout(viewer, now)].filter((d): d is Date => d !== null);
  return ends.sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
}

/** A person silenced in the portal, or in a timeout of Discord, does not write: 403 silenced. */
export async function assertCanWrite(db: Db, viewer: Viewer, now: Date): Promise<void> {
  const until = await writeBlockedUntil(db, viewer, now);
  if (until) {
    throw new ApiError(403, 'silenced', portalStrings.silenced(until), {
      params: { time: until.toISOString() },
    });
  }
}

export const SILENCE_MINUTES = [10, 60, 1440, 10080] as const;
export type SilenceMinutes = (typeof SILENCE_MINUTES)[number];

export interface SilenceDeps {
  db: Db;
  audit: AuditLog;
  identities: IdentityRepo;
  members: MemberRepo;
  notices: Notices;
  logger: Logger;
}

/** Who has no Discord is silenced in the portal for a while; who has Discord gets a timeout there. */
export class SilenceService {
  private readonly db: Db;
  private readonly audit: AuditLog;
  private readonly identities: IdentityRepo;
  private readonly members: MemberRepo;
  private readonly notices: Notices;
  private readonly logger: Logger;

  constructor(deps: SilenceDeps) {
    this.db = deps.db;
    this.audit = deps.audit;
    this.identities = deps.identities;
    this.members = deps.members;
    this.notices = deps.notices;
    this.logger = deps.logger;
  }

  /** The silence that is on, with its reason, or null. */
  async current(identityId: IdentityId, now = new Date()): Promise<{ until: Date; reason: string } | null> {
    const [row] = await this.db
      .select()
      .from(portalSilences)
      .where(eq(portalSilences.identityId, identityId));
    return row && row.until > now ? { until: row.until, reason: row.reason } : null;
  }

  /** Silences the person for `minutes`, or lifts the silence (`null`). */
  async set(
    actor: Actor,
    targetId: IdentityId,
    minutes: SilenceMinutes | null,
    reason: string,
    now = new Date(),
  ): Promise<{ until: Date | null }> {
    const [member, person] = await Promise.all([
      this.members.get(targetId),
      this.identities.person(targetId),
    ]);
    if (!member || !person) throw new ApiError(404, 'not_found', portalStrings.notMember);
    // The permission is checked first, so who cannot silence learns nothing about whether the member has Discord.
    if (!canSilence(actor, { identityId: targetId, allianceId: member.allianceId, rank: member.rank })) {
      throw new UserFacingError(coreStrings.noPermission);
    }
    // Lifting is allowed for everyone: a silence set before the person linked Discord has to be removable.
    if (minutes !== null && person.discordUserId !== null) {
      throw new UserFacingError(portalStrings.silenceHasDiscord, { key: ERROR_KEYS.silenceHasDiscord });
    }
    const target = mention(person);
    if (minutes === null) {
      const [gone] = await this.db
        .delete(portalSilences)
        .where(eq(portalSilences.identityId, targetId))
        .returning();
      // Nothing to lift (none, or one that is over): no audit and no line in #bot-log.
      if (!gone || gone.until <= now) return { until: null };
      await this.audit.record({
        actorId: actor.identityId,
        action: 'portal.silence.lifted',
        target,
        details: await this.prev(gone),
        allianceId: member.allianceId,
      });
      // In place of a DM, so only for who still has no Discord: with Discord the timeout of Discord counts.
      if (person.discordUserId === null) {
        await this.notices.send({ kind: 'portal.unsilenced', identityId: targetId }, this.logger);
      }
      return { until: null };
    }
    const until = new Date(now.getTime() + minutes * 60_000);
    // The row before and the new one in one transaction, under a lock on the person: two silences at the same time
    // write one after the other, and the audit of the second names the first as the one it replaced.
    const before = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${SILENCE_LOCK}, hashtext(${targetId}))`);
      const [row] = await tx.select().from(portalSilences).where(eq(portalSilences.identityId, targetId));
      await tx
        .insert(portalSilences)
        .values({ identityId: targetId, until, by: actor.identityId, reason, createdAt: now })
        .onConflictDoUpdate({
          target: portalSilences.identityId,
          set: { until, by: actor.identityId, reason, createdAt: now },
        });
      return row;
    });
    await this.audit.record({
      actorId: actor.identityId,
      action: 'portal.silence',
      target,
      details: {
        minutes,
        until: until.toISOString(),
        reason,
        ...(before && before.until > now && (await this.prev(before))),
      },
      allianceId: member.allianceId,
    });
    await this.notices.send({ kind: 'portal.silenced', identityId: targetId, until, reason }, this.logger);
    return { until };
  }

  /** The silence that was on, for the audit: the end, the reason and who set it (a stored token or mention). */
  private async prev(row: { until: Date; reason: string; by: IdentityId | null }) {
    const by = row.by === null ? null : await this.identities.person(row.by);
    // Flat keys: #bot-log prints a nested object as [object Object].
    return {
      prevUntil: row.until.toISOString(),
      prevReason: row.reason,
      prevBy: by === null ? null : mention(by),
    };
  }
}
