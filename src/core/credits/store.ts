import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { CREDIT_ACTIONS, creditBalance, creditSpends } from '../db/schema.ts';

/** What each action costs, in credits. */
export const CREDIT_COSTS = { writing: 1, writing_screenshot: 2 } as const satisfies Record<
  (typeof CREDIT_ACTIONS)[number],
  number
>;
export type CreditAction = keyof typeof CREDIT_COSTS;

export interface UnsentSpend {
  id: string;
  action: CreditAction;
  credits: number;
  at: Date;
}

/**
 * The local balance of credits and the ledger of what was spent. A use is reserved before the model is called (the
 * balance drops at once, atomically, so two concurrent uses never go below 0), committed to the ledger when it
 * succeeded, or released when it did not. The ledger is sent to the platform, which answers with its balance.
 */
export class CreditsStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /**
   * The balance available now (0 while there is no row), the credits reserved by uses in progress, the spends not yet
   * accepted, and when the platform last answered.
   */
  async balance(): Promise<{ balance: number; reserved: number; unsent: number; syncedAt: Date | null }> {
    const [row] = await this.db.select().from(creditBalance).where(eq(creditBalance.id, 1));
    const [pending] = await this.db
      .select({ n: count() })
      .from(creditSpends)
      .where(isNull(creditSpends.sentAt));
    return {
      balance: row?.balance ?? 0,
      reserved: row?.reserved ?? 0,
      unsent: pending?.n ?? 0,
      syncedAt: row?.syncedAt ?? null,
    };
  }

  /** Takes `credits` from the balance and keeps them reserved; false, with nothing changed, when there are not enough. */
  async reserve(credits: number): Promise<boolean> {
    assertPositiveInteger(credits);
    const taken = await this.db
      .update(creditBalance)
      .set({
        balance: sql`${creditBalance.balance} - ${credits}`,
        reserved: sql`${creditBalance.reserved} + ${credits}`,
      })
      .where(and(eq(creditBalance.id, 1), sql`${creditBalance.balance} >= ${credits}`))
      .returning({ id: creditBalance.id });
    return taken.length > 0;
  }

  /** Gives back what a reservation took, when the use did not succeed. */
  async release(credits: number): Promise<void> {
    assertPositiveInteger(credits);
    await this.db
      .insert(creditBalance)
      .values({ id: 1, balance: credits })
      .onConflictDoUpdate({
        target: creditBalance.id,
        set: {
          balance: sql`${creditBalance.balance} + ${credits}`,
          reserved: sql`greatest(${creditBalance.reserved} - ${credits}, 0)`,
        },
      });
  }

  /**
   * Records a successful use, still to be sent; its id is the one the platform will know. The credits were taken by
   * the reservation, so the balance stays: the reserved ones become a spend, in one transaction.
   */
  async commit(action: CreditAction, at: Date): Promise<string> {
    const credits = CREDIT_COSTS[action];
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(creditSpends)
        .values({ action, credits, at })
        .returning({ id: creditSpends.id });
      if (row === undefined) throw new Error('credit spend not recorded');
      await tx
        .update(creditBalance)
        .set({ reserved: sql`greatest(${creditBalance.reserved} - ${credits}, 0)` })
        .where(eq(creditBalance.id, 1));
      return row.id;
    });
  }

  /**
   * At boot: a crash between a reservation and its commit or release strands credits in `reserved`. Gives them back
   * and zeroes it, before the scheduler runs the first sync. Assumes one bot per database: with two, each would give
   * back the other's reservations in progress.
   */
  async resetReserved(): Promise<void> {
    await this.db
      .update(creditBalance)
      .set({ balance: sql`${creditBalance.balance} + ${creditBalance.reserved}`, reserved: 0 })
      .where(eq(creditBalance.id, 1));
  }

  /** The spends the platform has not accepted, the oldest first. */
  async unsent(limit: number): Promise<UnsentSpend[]> {
    const rows = await this.db
      .select()
      .from(creditSpends)
      .where(isNull(creditSpends.sentAt))
      .orderBy(asc(creditSpends.at), asc(creditSpends.id))
      .limit(limit);
    return rows.map((r) => ({ id: r.id, action: r.action, credits: r.credits, at: r.at }));
  }

  /**
   * After an answer of the platform, in one transaction: marks the accepted spends as sent, then sets the balance
   * to the platform's, less the credits of the spends it has not accepted and the ones reserved by uses in progress
   * (never below 0). The balance row is locked first, so a sync and a commit never interleave.
   */
  async applySync(accepted: readonly string[], platformBalance: number, at: Date): Promise<void> {
    if (!Number.isInteger(platformBalance) || platformBalance < 0) {
      throw new Error(`credits: the platform balance must be a non-negative integer, got ${platformBalance}`);
    }
    await this.db.transaction(async (tx) => {
      await tx.insert(creditBalance).values({ id: 1 }).onConflictDoNothing();
      const [row] = await tx.select().from(creditBalance).where(eq(creditBalance.id, 1)).for('update');
      if (accepted.length > 0) {
        await tx
          .update(creditSpends)
          .set({ sentAt: at })
          .where(and(inArray(creditSpends.id, [...accepted]), isNull(creditSpends.sentAt)));
      }
      const [pending] = await tx
        .select({ credits: sql<number>`coalesce(sum(${creditSpends.credits}), 0)::int` })
        .from(creditSpends)
        .where(isNull(creditSpends.sentAt));
      const balance = Math.max(0, platformBalance - (pending?.credits ?? 0) - (row?.reserved ?? 0));
      await tx.update(creditBalance).set({ balance, syncedAt: at }).where(eq(creditBalance.id, 1));
    });
  }
}

function assertPositiveInteger(credits: number): void {
  if (!Number.isInteger(credits) || credits <= 0) {
    throw new Error(`credits: expected a positive integer, got ${credits}`);
  }
}
