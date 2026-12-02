import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { suggestions, suggestionVotes } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { nextPostAt } from './rules.ts';
import type { NewSuggestion, SuggestionRow, SuggestionStatus, VoteCounts, VoteValue } from './types.ts';

export type CreateResult =
  { kind: 'created'; suggestion: SuggestionRow } | { kind: 'tooSoon'; retryAt: Date };

/** First key of the advisory lock taken on an author while their suggestion is created. */
const AUTHOR_LOCK = 2_026_200;

export class SuggestionRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** When the author posted their latest suggestion; null when they never did. */
  async lastCreatedAt(authorId: IdentityId): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: suggestions.createdAt })
      .from(suggestions)
      .where(eq(suggestions.authorId, authorId))
      .orderBy(desc(suggestions.createdAt))
      .limit(1);
    return row?.at ?? null;
  }

  /**
   * Inserts the suggestion and runs `attach` (the forum post) in one transaction that first takes an advisory
   * lock on the author: a second create of the same author waits there until the first commits, then finds it
   * and returns tooSoon without calling `attach`. When `attach` throws, no row is left (the caller deletes the
   * post `attach` may have created).
   *
   * The wait for the lock counts against the limit of a statement (STATEMENT_TIMEOUT_MS, 30 s): when Discord
   * keeps the first create more than 30 s (a long 429, a call that does not answer), the second one gets an error
   * (57014) instead of tooSoon. Accepted, as for the two other transactions that wait for Discord with a lock held:
   * TicketRepo.create (a second ticket of the same type and author waits on its unique index) and setStatus below (a
   * second change of the same suggestion waits for its row).
   */
  async create(input: NewSuggestion, attach: (id: number) => Promise<string>): Promise<CreateResult> {
    return this.db.transaction(async (tx): Promise<CreateResult> => {
      await tx.execute(sql`select pg_advisory_xact_lock(${AUTHOR_LOCK}, hashtext(${input.authorId}))`);
      const [last] = await tx
        .select({ at: suggestions.createdAt })
        .from(suggestions)
        .where(eq(suggestions.authorId, input.authorId))
        .orderBy(desc(suggestions.createdAt))
        .limit(1);
      const retryAt = nextPostAt(last?.at ?? null, input.now);
      if (retryAt) return { kind: 'tooSoon', retryAt };
      const [row] = await tx
        .insert(suggestions)
        .values({
          allianceId: input.allianceId,
          authorId: input.authorId,
          anonymous: input.anonymous,
          title: input.title,
          body: input.body,
          authorName: input.authorName,
          createdAt: input.now,
        })
        .returning({ id: suggestions.id });
      if (!row) throw new Error('suggestion insert returned no row');
      const threadId = await attach(row.id);
      const [done] = await tx
        .update(suggestions)
        .set({ threadId })
        .where(eq(suggestions.id, row.id))
        .returning();
      if (!done) throw new Error('suggestion update returned no row');
      return { kind: 'created', suggestion: toSuggestion(done) };
    });
  }

  async get(id: number): Promise<SuggestionRow | null> {
    const [row] = await this.db.select().from(suggestions).where(eq(suggestions.id, id));
    return row ? toSuggestion(row) : null;
  }

  async byThread(threadId: string): Promise<SuggestionRow | null> {
    const [row] = await this.db.select().from(suggestions).where(eq(suggestions.threadId, threadId));
    return row ? toSuggestion(row) : null;
  }

  /** The person's vote after a click on `clicked`: the same value again removes it (null). */
  async vote(suggestionId: number, identityId: IdentityId, clicked: VoteValue): Promise<VoteValue | null> {
    const mine = and(
      eq(suggestionVotes.suggestionId, suggestionId),
      eq(suggestionVotes.identityId, identityId),
    );
    const removed = await this.db
      .delete(suggestionVotes)
      .where(and(mine, eq(suggestionVotes.value, clicked)))
      .returning({ value: suggestionVotes.value });
    if (removed.length > 0) return null;
    await this.db
      .insert(suggestionVotes)
      .values({ suggestionId, identityId, value: clicked })
      .onConflictDoUpdate({
        target: [suggestionVotes.suggestionId, suggestionVotes.identityId],
        set: { value: clicked },
      });
    return clicked;
  }

  /** The vote of the person set to `value`, or taken away with null (the portal says what it wants, not a click). */
  async setVote(suggestionId: number, identityId: IdentityId, value: VoteValue | null): Promise<void> {
    if (value === null) {
      await this.db
        .delete(suggestionVotes)
        .where(
          and(eq(suggestionVotes.suggestionId, suggestionId), eq(suggestionVotes.identityId, identityId)),
        );
      return;
    }
    await this.db
      .insert(suggestionVotes)
      .values({ suggestionId, identityId, value })
      .onConflictDoUpdate({
        target: [suggestionVotes.suggestionId, suggestionVotes.identityId],
        set: { value },
      });
  }

  async voteOf(suggestionId: number, identityId: IdentityId): Promise<VoteValue | null> {
    const [row] = await this.db
      .select({ value: suggestionVotes.value })
      .from(suggestionVotes)
      .where(and(eq(suggestionVotes.suggestionId, suggestionId), eq(suggestionVotes.identityId, identityId)));
    return row ? (row.value as VoteValue) : null;
  }

  /** The votes of a suggestion; `executor` is a transaction when the counts are read inside one. */
  async counts(suggestionId: number, executor: Pick<Db, 'select'> = this.db): Promise<VoteCounts> {
    const [row] = await executor
      .select({
        up: sql<number>`count(*) filter (where ${suggestionVotes.value} = 1)`.mapWith(Number),
        down: sql<number>`count(*) filter (where ${suggestionVotes.value} = -1)`.mapWith(Number),
      })
      .from(suggestionVotes)
      .where(eq(suggestionVotes.suggestionId, suggestionId));
    return { up: row?.up ?? 0, down: row?.down ?? 0 };
  }

  /**
   * Saves the status and runs `apply` (the post on Discord) in one transaction: when `apply` throws, the saved
   * status is rolled back. `apply` gets the counts read with the same transaction, so it needs no other
   * connection of the pool. Null when the suggestion does not exist.
   */
  async setStatus(
    id: number,
    status: SuggestionStatus,
    reason: string | null,
    apply: (suggestion: SuggestionRow, counts: VoteCounts) => Promise<void>,
  ): Promise<SuggestionRow | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(suggestions)
        .set({ status, statusReason: reason })
        .where(eq(suggestions.id, id))
        .returning();
      if (!row) return null;
      const suggestion = toSuggestion(row);
      await apply(suggestion, await this.counts(suggestion.id, tx));
      return suggestion;
    });
  }

  /** Deletes every vote of the person; returns the ids of the suggestions they had voted on. */
  async deleteVotesOf(identityId: IdentityId): Promise<number[]> {
    const rows = await this.db
      .delete(suggestionVotes)
      .where(eq(suggestionVotes.identityId, identityId))
      .returning({ id: suggestionVotes.suggestionId });
    return rows.map((r) => r.id).sort((a, b) => a - b);
  }
}

function toSuggestion(row: typeof suggestions.$inferSelect): SuggestionRow {
  // create() fills it before committing.
  if (row.threadId === null) throw new Error(`suggestion ${row.id} has no post`);
  return {
    id: row.id,
    allianceId: row.allianceId,
    authorId: row.authorId,
    anonymous: row.anonymous,
    title: row.title,
    body: row.body,
    authorName: row.authorName,
    status: row.status,
    statusReason: row.statusReason,
    threadId: row.threadId,
    createdAt: row.createdAt,
  };
}
