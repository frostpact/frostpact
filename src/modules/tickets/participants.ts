import { and, eq, ne } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { ticketParticipants, tickets } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';

/** The people of a ticket besides its author and its staff. */
export class TicketParticipants {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** False: the person was already in. */
  async add(
    ticketId: number,
    identityId: IdentityId,
    addedBy: IdentityId | null,
    at: Date,
  ): Promise<boolean> {
    const rows = await this.db
      .insert(ticketParticipants)
      .values({ ticketId, identityId, addedBy, addedAt: at })
      .onConflictDoNothing()
      .returning({ id: ticketParticipants.identityId });
    return rows.length > 0;
  }

  /** The tickets not closed yet that the person is in. */
  async openTicketIdsOf(identityId: IdentityId): Promise<number[]> {
    const rows = await this.db
      .select({ id: tickets.id })
      .from(ticketParticipants)
      .innerJoin(tickets, eq(tickets.id, ticketParticipants.ticketId))
      .where(and(eq(ticketParticipants.identityId, identityId), ne(tickets.status, 'closed')));
    return rows.map((r) => r.id);
  }

  /** A ticket closed: nobody is in it any more. */
  async clear(ticketId: number): Promise<void> {
    await this.db.delete(ticketParticipants).where(eq(ticketParticipants.ticketId, ticketId));
  }

  /** Delete my data and /unregister: the person leaves every ticket. */
  async eraseOf(identityId: IdentityId): Promise<void> {
    await this.db.delete(ticketParticipants).where(eq(ticketParticipants.identityId, identityId));
  }
}
