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

  /** The balance (0 while there is no row), the spends not yet accepted, and when the platform last answered. */
  async balance(): Promise<{ balance: number; unsent: number; syncedAt: Date | null }> {
    const [row] = await this.db.select().from(creditBalance).where(eq(creditBalance.id, 1));
    const [pending] = await this.db
      .select({ n: count() })
      .from(creditSpends)
      .where(isNull(creditSpends.sentAt));
    return { balance: row?.balance ?? 0, unsent: pending?.n ?? 0, syncedAt: row?.syncedAt ?? null };
  }

  /** Takes `credits` from the balance; false, with nothing changed, when there are not enough. */
  async reserve(credits: number): Promise<boolean> {
    const taken = await this.db
      .update(creditBalance)
      .set({ balance: sql`${creditBalance.balance} - ${credits}` })
      .where(and(eq(creditBalance.id, 1), sql`${creditBalance.balance} >= ${credits}`))
      .returning({ id: creditBalance.id });
    return taken.length > 0;
  }

  /** Gives back what a reservation took, when the use did not succeed. */
  async release(credits: number): Promise<void> {
    await this.db
      .insert(creditBalance)
      .values({ id: 1, balance: credits })
      .onConflictDoUpdate({
        target: creditBalance.id,
        set: { balance: sql`${creditBalance.balance} + ${credits}` },
      });
  }

  /** Records a successful use, still to be sent; its id is the one the platform will know. */
  async commit(action: CreditAction, at: Date): Promise<string> {
    const [row] = await this.db
      .insert(creditSpends)
      .values({ action, credits: CREDIT_COSTS[action], at })
      .returning({ id: creditSpends.id });
    if (row === undefined) throw new Error('credit spend not recorded');
    return row.id;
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
   * to the platform's, less the credits of the spends it has not accepted (never below 0).
   */
  async applySync(accepted: readonly string[], platformBalance: number, at: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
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
      const balance = Math.max(0, platformBalance - (pending?.credits ?? 0));
      await tx
        .insert(creditBalance)
        .values({ id: 1, balance, syncedAt: at })
        .onConflictDoUpdate({ target: creditBalance.id, set: { balance, syncedAt: at } });
    });
  }
}
