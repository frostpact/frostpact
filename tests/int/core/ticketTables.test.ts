import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identities, portalNotifications, ticketParticipants, tickets } from '../../../src/core/db/schema.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause;
    return cause?.code ?? (e as { code?: string }).code;
  }
  return undefined;
};

const setup = async () => {
  const ana = await portalPerson(db, 'ana');
  const olga = await portalPerson(db, 'olga');
  const now = new Date();
  const [ticket] = await db
    .insert(tickets)
    .values({
      type: 'support',
      authorId: ana.id,
      formData: { type: 'support', topic: 't', description: 'd' },
      channelId: '900',
      cardMessageId: '901',
      lastActivityAt: now,
      createdAt: now,
    })
    .returning();
  return { ana, olga, ticket: ticket! };
};

describe('migration 0016: the tables of the tickets', () => {
  it('sets added_at, and refuses the same participant twice', async () => {
    const { olga, ticket } = await setup();
    await db.insert(ticketParticipants).values({ ticketId: ticket.id, identityId: olga.id, addedBy: null });
    const [row] = await db.select().from(ticketParticipants);
    expect(row?.addedAt).toBeInstanceOf(Date);
    expect(row?.addedBy).toBeNull();
    expect(
      await code(db.insert(ticketParticipants).values({ ticketId: ticket.id, identityId: olga.id })),
    ).toBe('23505');
  });

  it('drops the rows with the ticket and with the identity', async () => {
    const { olga, ticket } = await setup();
    await db.insert(ticketParticipants).values({ ticketId: ticket.id, identityId: olga.id });
    await db.delete(tickets).where(eq(tickets.id, ticket.id));
    expect(await db.select().from(ticketParticipants)).toHaveLength(0);

    const { ticket: second } = await setup();
    await db.insert(ticketParticipants).values({ ticketId: second.id, identityId: olga.id });
    await db.delete(identities).where(eq(identities.id, olga.id));
    expect(await db.select().from(ticketParticipants)).toHaveLength(0);
  });

  it('keeps the row and nulls added_by when the identity that added goes away', async () => {
    const { ana, olga, ticket } = await setup();
    await db.insert(ticketParticipants).values({ ticketId: ticket.id, identityId: olga.id, addedBy: ana.id });
    await db.update(tickets).set({ authorId: olga.id }).where(eq(tickets.id, ticket.id));
    await db.delete(identities).where(eq(identities.id, ana.id));
    const rows = await db.select().from(ticketParticipants);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.addedBy).toBeNull();
  });

  it('refuses an added_by that is not an identity', async () => {
    const { olga, ticket } = await setup();
    expect(
      await code(
        db.insert(ticketParticipants).values({
          ticketId: ticket.id,
          identityId: olga.id,
          addedBy: '00000000-0000-4000-8000-000000000000' as never,
        }),
      ),
    ).toBe('23503');
  });

  it('indexes event_occurrences by message id', async () => {
    const rows = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where tablename = 'event_occurrences'`,
    );
    expect(rows.rows.map((r) => r.indexname)).toContain('event_occurrences_message');
  });

  it('takes suggestion_status as a notification type and still refuses the others', async () => {
    const { ana } = await setup();
    await db.insert(portalNotifications).values({ identityId: ana.id, type: 'suggestion_status' });
    expect(
      await code(db.insert(portalNotifications).values({ identityId: ana.id, type: 'other' as never })),
    ).toBe('23514');
  });
});
