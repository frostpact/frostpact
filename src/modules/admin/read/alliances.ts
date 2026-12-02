import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { alliances, members } from '../../../core/db/schema.ts';
import { RANKS, type Actor, type Rank } from '../../../core/permissions.ts';
import type { Alliance } from '../api/types.ts';

/**
 * The alliances of the panel: Admins every one with the counts (the approved members, and
 * by rank for the Alliances page), R4/R5 the active ones.
 */
export class AlliancesReader {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async list(actor: Actor): Promise<Alliance[]> {
    const rows = await this.db.select().from(alliances).orderBy(asc(alliances.id));
    const byRank = actor.isAdmin
      ? await this.db
          .select({ allianceId: members.allianceId, rank: members.rank, n: sql<number>`count(*)::int` })
          .from(members)
          .where(eq(members.status, 'approved'))
          .groupBy(members.allianceId, members.rank)
      : [];
    const ranksOf = (id: number): Record<Rank, number> => {
      const counts = Object.fromEntries(RANKS.map((r) => [r, 0])) as Record<Rank, number>;
      for (const r of byRank) if (r.allianceId === id) counts[r.rank] += r.n;
      return counts;
    };
    return rows
      .filter((r) => actor.isAdmin || r.status === 'active')
      .map((r) => {
        const ranks = actor.isAdmin ? ranksOf(r.id) : null;
        return {
          id: String(r.id),
          tag: r.tag,
          name: r.name,
          kind: r.kind,
          state: r.kid,
          status: r.status,
          createdAt: r.createdAt.toISOString(),
          approvedMembers: ranks === null ? null : RANKS.reduce((n, rank) => n + ranks[rank], 0),
          ranks,
        };
      });
  }
}
