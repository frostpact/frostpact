import { and, desc, eq, gte, ne, notExists, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { isUniqueViolation } from '../../core/db/errors.ts';
import { jobs, ticketParticipants, tickets } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { ticketFormSchema, type NewTicket, type TicketRow, type TicketType } from './types.ts';

export interface Attached {
  channelId: string;
  cardMessageId: string;
}

export type CreateResult =
  { kind: 'created'; ticket: TicketRow } | { kind: 'duplicate' } | { kind: 'tooSoon'; retryAt: Date };

/** One opening at a time for each author when the caller asks for a wait (the portal). */
const AUTHOR_LOCK = 2_026_400;

/** The unique index that keeps one open ticket per type and author (schema.ts). */
const ONE_OPEN_PER_TYPE = 'tickets_one_open_per_type';

export interface CloseRecord {
  /** Null when the bot closes the ticket itself. */
  closedBy: IdentityId | null;
  reason: string;
  closedAt: Date;
  transcriptMessageId: string | null;
}

export class TicketRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * Inserts the ticket and runs `attach` (channel and card on Discord) in one transaction: if `attach` fails no row
   * is left (the caller deletes the channel `attach` may have created), and a second ticket of the same type and
   * author is a duplicate without `attach` being called. With `minIntervalMs` (the portal) a ticket
   * sooner than that after the author's last one, of any type, is `tooSoon`, also without `attach`. Any other
   * error, other unique violations included, is thrown.
   */
  async create(input: NewTicket, attach: (id: number) => Promise<Attached>): Promise<CreateResult> {
    try {
      return await this.db.transaction(async (tx): Promise<CreateResult> => {
        if (input.minIntervalMs !== undefined) {
          // A second opening of the same author waits here until the first commits, then finds it (as the suggestions).
          await tx.execute(sql`select pg_advisory_xact_lock(${AUTHOR_LOCK}, hashtext(${input.authorId}))`);
          const [last] = await tx
            .select({ at: tickets.createdAt })
            .from(tickets)
            .where(eq(tickets.authorId, input.authorId))
            .orderBy(desc(tickets.createdAt))
            .limit(1);
          const retryAt = last ? new Date(last.at.getTime() + input.minIntervalMs) : null;
          if (retryAt !== null && retryAt > input.now) return { kind: 'tooSoon', retryAt };
        }
        const [row] = await tx
          .insert(tickets)
          .values({
            type: input.type,
            authorId: input.authorId,
            allianceId: input.allianceId,
            formData: input.form,
            lastActivityAt: input.now,
            createdAt: input.now,
          })
          .returning({ id: tickets.id });
        if (!row) throw new Error('ticket insert returned no row');
        // The author without Discord reaches the ticket through this row: with the ticket, or not at all.
        const people = input.participants ?? [];
        if (people.length > 0) {
          await tx.insert(ticketParticipants).values(
            people.map((identityId) => ({
              ticketId: row.id,
              identityId,
              addedBy: null,
              addedAt: input.now,
            })),
          );
        }
        const attached = await attach(row.id);
        const [done] = await tx.update(tickets).set(attached).where(eq(tickets.id, row.id)).returning();
        if (!done) throw new Error('ticket update returned no row');
        return { kind: 'created', ticket: toTicket(done) };
      });
    } catch (err) {
      if (isUniqueViolation(err, ONE_OPEN_PER_TYPE)) return { kind: 'duplicate' };
      throw err;
    }
  }

  async get(id: number): Promise<TicketRow | null> {
    const [row] = await this.db.select().from(tickets).where(eq(tickets.id, id));
    return row ? toTicket(row) : null;
  }

  async byChannel(channelId: string): Promise<TicketRow | null> {
    const [row] = await this.db.select().from(tickets).where(eq(tickets.channelId, channelId));
    return row ? toTicket(row) : null;
  }

  /** The ticket of this type the author has not closed yet (open or closing). */
  async openOf(authorId: IdentityId, type: TicketType): Promise<TicketRow | null> {
    const [row] = await this.db
      .select()
      .from(tickets)
      .where(and(eq(tickets.authorId, authorId), eq(tickets.type, type), ne(tickets.status, 'closed')));
    return row ? toTicket(row) : null;
  }

  /** Every ticket not closed yet (open or closing), the newest first: the list of the portal. */
  async notClosed(): Promise<TicketRow[]> {
    const rows = await this.db
      .select()
      .from(tickets)
      .where(ne(tickets.status, 'closed'))
      .orderBy(desc(tickets.id));
    return rows.map(toTicket);
  }

  /** The tickets of the author closed since `since`, the newest first. */
  async closedOf(authorId: IdentityId, since: Date): Promise<TicketRow[]> {
    const rows = await this.db
      .select()
      .from(tickets)
      .where(and(eq(tickets.authorId, authorId), eq(tickets.status, 'closed'), gte(tickets.closedAt, since)))
      .orderBy(desc(tickets.closedAt));
    return rows.map(toTicket);
  }

  /** Null when the ticket is not open any more. */
  async claim(id: number, identityId: IdentityId): Promise<TicketRow | null> {
    const [row] = await this.db
      .update(tickets)
      .set({ claimedBy: identityId })
      .where(and(eq(tickets.id, id), eq(tickets.status, 'open')))
      .returning();
    return row ? toTicket(row) : null;
  }

  async touch(id: number, at: Date): Promise<void> {
    await this.db.update(tickets).set({ lastActivityAt: at }).where(eq(tickets.id, id));
  }

  /** open → closing, for one Close at a time. Null when the ticket is not open (closed, or being closed). */
  async beginClose(id: number): Promise<TicketRow | null> {
    const [row] = await this.db
      .update(tickets)
      .set({ status: 'closing' })
      .where(and(eq(tickets.id, id), eq(tickets.status, 'open')))
      .returning();
    return row ? toTicket(row) : null;
  }

  /** closing → open, after a Close that could not save the transcript. */
  async abortClose(id: number): Promise<void> {
    await this.db
      .update(tickets)
      .set({ status: 'open' })
      .where(and(eq(tickets.id, id), eq(tickets.status, 'closing')));
  }

  /** False when the ticket was already closed. */
  async finishClose(id: number, close: CloseRecord): Promise<boolean> {
    const rows = await this.db
      .update(tickets)
      .set({
        status: 'closed',
        closedBy: close.closedBy,
        closeReason: close.reason,
        closedAt: close.closedAt,
        transcriptMessageId: close.transcriptMessageId,
      })
      .where(and(eq(tickets.id, id), ne(tickets.status, 'closed')))
      .returning({ id: tickets.id });
    return rows.length > 0;
  }

  /** At startup: a Close cut short by a stop leaves its ticket closing, so it becomes usable again. */
  async reopenInterrupted(): Promise<number> {
    const rows = await this.db
      .update(tickets)
      .set({ status: 'open' })
      .where(eq(tickets.status, 'closing'))
      .returning({ id: tickets.id });
    return rows.length;
  }

  /** Non-closed tickets with no pending job of type `jobType` for them (done_at null, payload ticketId = the ticket). */
  async withoutPendingCheck(jobType: string): Promise<TicketRow[]> {
    const rows = await this.db
      .select()
      .from(tickets)
      .where(
        and(
          ne(tickets.status, 'closed'),
          notExists(
            this.db
              .select({ one: sql`1` })
              .from(jobs)
              .where(
                and(
                  eq(jobs.type, jobType),
                  sql`${jobs.doneAt} is null`,
                  sql`(${jobs.payload}->>'ticketId')::int = ${tickets.id}`,
                ),
              ),
          ),
        ),
      )
      .orderBy(tickets.id);
    return rows.map(toTicket);
  }
}

function toTicket(row: typeof tickets.$inferSelect): TicketRow {
  // create() fills both before committing.
  if (row.channelId === null || row.cardMessageId === null)
    throw new Error(`ticket ${row.id} has no channel`);
  const form = ticketFormSchema.parse(row.formData);
  if (form.type !== row.type) throw new Error(`ticket ${row.id}: form of type ${form.type}`);
  return {
    id: row.id,
    type: row.type,
    authorId: row.authorId,
    allianceId: row.allianceId,
    channelId: row.channelId,
    cardMessageId: row.cardMessageId,
    status: row.status,
    claimedBy: row.claimedBy,
    form,
    lastActivityAt: row.lastActivityAt,
    createdAt: row.createdAt,
    closedBy: row.closedBy,
    closedAt: row.closedAt,
    closeReason: row.closeReason,
    transcriptMessageId: row.transcriptMessageId,
  };
}
