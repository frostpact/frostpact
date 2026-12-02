import { and, desc, eq, isNotNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { alliances, suggestions, suggestionVotes } from '../../../core/db/schema.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import type { PortalSuggestionStatus, PortalSuggestionSummary, PortalVote } from '../api/types.ts';

export const SUGGESTIONS_PAGE = 30;

export interface SuggestionFilters {
  status: PortalSuggestionStatus | null;
  allianceId: number | null;
  /** The id of the last suggestion of the page before. */
  before: number | null;
}

/**
 * A page of suggestions, newest first, with the counts and the vote of the person. Never the author:
 * neither author_id nor author_name is read, and the order is the id alone.
 */
export async function listSuggestions(
  db: Db,
  me: IdentityId,
  f: SuggestionFilters,
): Promise<{ rows: PortalSuggestionSummary[]; hasMore: boolean }> {
  const up =
    sql<number>`count(${suggestionVotes.identityId}) filter (where ${suggestionVotes.value} = 1)`.mapWith(
      Number,
    );
  const down =
    sql<number>`count(${suggestionVotes.identityId}) filter (where ${suggestionVotes.value} = -1)`.mapWith(
      Number,
    );
  const mine = sql<
    number | null
  >`max(${suggestionVotes.value}) filter (where ${suggestionVotes.identityId} = ${me})`;
  const rows = await db
    .select({
      id: suggestions.id,
      title: suggestions.title,
      status: suggestions.status,
      tag: alliances.tag,
      createdAt: suggestions.createdAt,
      up,
      down,
      mine,
    })
    .from(suggestions)
    .leftJoin(alliances, eq(alliances.id, suggestions.allianceId))
    .leftJoin(suggestionVotes, eq(suggestionVotes.suggestionId, suggestions.id))
    .where(
      and(
        isNotNull(suggestions.threadId),
        f.status === null ? undefined : eq(suggestions.status, f.status),
        f.allianceId === null ? undefined : eq(suggestions.allianceId, f.allianceId),
        f.before === null ? undefined : lt(suggestions.id, f.before),
      ),
    )
    .groupBy(suggestions.id, alliances.tag)
    .orderBy(desc(suggestions.id))
    .limit(SUGGESTIONS_PAGE + 1);
  return {
    rows: rows.slice(0, SUGGESTIONS_PAGE).map((r) => ({
      id: String(r.id),
      title: r.title,
      status: r.status,
      allianceTag: r.tag,
      up: r.up,
      down: r.down,
      myVote: r.mine === null ? null : (Number(r.mine) as PortalVote),
      createdAt: r.createdAt.toISOString(),
    })),
    hasMore: rows.length > SUGGESTIONS_PAGE,
  };
}
