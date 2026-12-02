import type { MembersDeps } from './deps.ts';
import { membersStrings as s } from './strings.ts';

export const RECONCILE_JOB = 'members.reconcile_roles';

/**
 * A run that started this recently (its tick time) makes the job skip: at startup the startup run and an overdue
 * 6-hour run come in the same tick, and two member lists in a row can hit the gateway rate limit (seen once on a
 * development server, not reproduced in tests).
 */
export const RECONCILE_SKIP_MS = 5 * 60_000;

export interface ReconcileReport {
  fixed: number;
  left: number;
  failed: number;
}

/** Job members.reconcile_roles (every 6 hours and at startup): Discord roles follow the database. */
export class ReconcileService {
  private readonly deps: MembersDeps;
  /** The tick time (`now`) of the last job run that completed, in this process: when that run started. */
  private lastRunAt: Date | null = null;

  constructor(deps: MembersDeps) {
    this.deps = deps;
  }

  /**
   * The job members.reconcile_roles: skipped (null) when the last completed run started (its tick time) less than
   * RECONCILE_SKIP_MS before `now`.
   */
  async runJob(now: Date): Promise<ReconcileReport | null> {
    if (this.lastRunAt !== null && now.getTime() - this.lastRunAt.getTime() < RECONCILE_SKIP_MS) return null;
    const report = await this.reconcile();
    this.lastRunAt = now;
    return report;
  }

  async reconcile(): Promise<ReconcileReport> {
    const { repo, roles, alliances, logger } = this.deps;
    const report: ReconcileReport = { fixed: 0, left: 0, failed: 0 };
    const refs = await roles.refs();
    if (refs.length === 0) return report;

    const archived = (await alliances.list()).filter((a) => a.status === 'archived').map((a) => a.id);
    const guild = await this.deps.gateway().listMembers();
    // The real list always has the bot in it: an empty one would mark every member as left.
    if (guild.length === 0) {
      logger.warn('Discord returned no members: role check skipped');
      await this.deps.audit.notify(s.reconcileSkippedEmpty);
      return report;
    }
    // How complete the cache of discord.js is after the full read: the mentions route and the names of the chat read only the
    // cache. After a release the log shows `cached` equal to `listed`.
    logger.info(
      { listed: guild.length, cached: this.deps.gateway().cachedMembers().length },
      'members: the role check read the server',
    );
    const present = new Set(guild.map((m) => m.id));
    // A person without Discord is never in the guild list: they cannot be marked as left from it.
    const gone = (await repo.listAll())
      .filter(
        (m) =>
          (m.status === 'approved' || m.status === 'pending') &&
          m.discordUserId !== null &&
          !present.has(m.discordUserId),
      )
      .map((m) => m.identityId);
    const leftArchived = await repo.markLeftInAlliances(archived);
    const leftGone = await repo.markLeft(gone);
    const left = [...new Set([...leftArchived, ...leftGone])];
    report.left = left.length;
    const people = await this.deps.identities.people(left);
    const lines = await Promise.all(
      left.map(async (id) => {
        const person = people.get(id) ?? { id, discordUserId: null };
        return s.reconcileLeft(await this.deps.identities.discordText(person));
      }),
    );

    const byUser = new Map(
      (await repo.listAll()).flatMap((m) =>
        m.discordUserId === null ? [] : [[m.discordUserId, m] as const],
      ),
    );
    for (const member of guild) {
      if (member.bot) continue;
      try {
        const change = await roles.applyTo(member, byUser.get(member.id) ?? null, refs);
        if (change.added.length > 0 || change.removed.length > 0) {
          report.fixed++;
          lines.push(s.reconcileLine(`<@${member.id}>`, change.added, change.removed));
        }
      } catch (err) {
        report.failed++;
        logger.warn({ err, userId: member.id }, 'role reconcile failed for a member');
        lines.push(s.reconcileFailed(`<@${member.id}>`));
      }
    }
    if (lines.length > 0) await this.deps.audit.notify(s.reconcileReport(lines));
    return report;
  }
}
