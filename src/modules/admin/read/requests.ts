import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { auditLog, identities, members, playerAccounts } from '../../../core/db/schema.ts';
import { assignableRanks, type Actor } from '../../../core/permissions.ts';
import { suggestedRank } from '../../members/reviewService.ts';
import { reviewFlags } from '../../members/rules.ts';
import { membersStrings } from '../../members/strings.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import type { RequestRow, RequestsPage } from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';
import type { ViewScope } from '../scope.ts';
import { reviewVerdict } from '../verdicts.ts';
import { ActivityReader } from './activity.ts';
import { flagText, memberColumns, toApiAccount, toBotMember } from './members.ts';
import { readPeople, toApiMember, type PeopleDeps } from './people.ts';

const HOUR_MS = 3_600_000;
/** The decisions shown next to the requests. */
const DECISIONS = 10;

/**
 * Every pending request of the alliances in scope, oldest first, also those without a
 * card in #{tag}-staff; the ranks the actor may give and the one to preselect (suggestedRank, as the Approve form of
 * Discord); and the last 10 approvals and rejections.
 */
export class RequestsReader {
  private readonly db: Db;
  private readonly people: PeopleDeps;

  constructor(deps: PeopleDeps) {
    this.db = deps.db;
    this.people = { db: deps.db, identities: deps.identities };
  }

  async read(
    actor: Actor,
    scope: ViewScope,
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
    now: Date,
  ): Promise<RequestsPage> {
    if (scope.allianceIds.length === 0) return { requests: [], decisions: [] };
    const pending = (
      await this.db
        .select(memberColumns)
        .from(members)
        .leftJoin(identities, eq(identities.id, members.identityId))
        .where(and(inArray(members.allianceId, scope.allianceIds), eq(members.status, 'pending')))
        .orderBy(asc(members.requestedAt))
    ).map(toBotMember);
    const mains =
      pending.length === 0
        ? []
        : await this.db
            .select()
            .from(playerAccounts)
            .where(
              and(
                inArray(
                  playerAccounts.identityId,
                  pending.map((m) => m.identityId),
                ),
                eq(playerAccounts.kind, 'main'),
              ),
            );
    const people = await readPeople(
      this.people,
      pending.map((m) => m.approvedBy),
    );
    const requests = pending.map((m): RequestRow => {
      const main = mains.find((a) => a.identityId === m.identityId);
      const alliance = alliances.find((a) => a.id === m.allianceId);
      const flags =
        alliance && main
          ? reviewFlags({
              allianceTag: alliance.tag,
              allianceKid: alliance.kid,
              account: main,
              previouslyApproved: m.previouslyApproved,
              portal: m.discordUserId === null,
            })
          : m.previouslyApproved
            ? [membersStrings.flagReturning]
            : [];
      const ranks = assignableRanks(actor, m.allianceId);
      return {
        member: toApiMember(m, dir, main?.nickname ?? null, people),
        account: main ? toApiAccount(main) : null,
        flags: flags.map(flagText),
        waitingHours: Math.max(0, Math.floor((now.getTime() - m.requestedAt.getTime()) / HOUR_MS)),
        ranks,
        suggested: suggestedRank(ranks, main?.ingameRank ?? null) ?? 'R1',
        review: reviewVerdict(actor, m, ranks),
      };
    });
    return { requests, decisions: await this.decisions(scope, alliances, dir) };
  }

  /**
   * The newest approvals and rejections of the alliances in scope, by the alliance of the row.
   * A decision written before the migration 0011 has no alliance but the tag its service wrote in the details, which
   * this list once read: R4 and R5 keep seeing those. A read, not a backfill: no row is written.
   */
  private async decisions(scope: ViewScope, alliances: readonly BotAlliance[], dir: DirectorySnapshot) {
    const tags = alliances.filter((a) => scope.allianceIds.includes(a.id)).map((a) => a.tag);
    const ofScope = or(
      inArray(auditLog.allianceId, scope.allianceIds),
      tags.length === 0
        ? undefined
        : and(isNull(auditLog.allianceId), inArray(sql`${auditLog.details}->>'alliance'`, tags)),
    );
    const rows = await this.db
      .select()
      .from(auditLog)
      .where(
        and(
          inArray(auditLog.action, ['member.approved', 'member.rejected']),
          scope.all ? undefined : ofScope,
        ),
      )
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(DECISIONS);
    // Linked to the members of the alliances in scope, as the list of the requests.
    return new ActivityReader(this.people).entries(rows, { all: false, allianceIds: scope.allianceIds }, dir);
  }
}
