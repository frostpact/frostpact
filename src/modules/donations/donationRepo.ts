import { and, eq, gte, inArray, lt, lte, or, sql } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { donations, donationsPanel } from '../../core/db/schema.ts';
import type { Scheduler } from '../../core/scheduler.ts';
import type { KofiDonation } from './kofi.ts';
import { toCents } from './money.ts';

export const ANNOUNCE_JOB = 'donations.announce';
export const ANNOUNCE_ATTEMPTS = 5;
/** Ko-fi types that count toward the monthly goal: Commission and Shop Order are sales, not support. */
export const GOAL_TYPES = ['Donation', 'Subscription'] as const;
const KOFI_HOSTS = new Set(['ko-fi.com', 'www.ko-fi.com']);

export type DonationRow = typeof donations.$inferSelect;

export interface PanelSettings {
  goalCents: number | null;
  goalCurrency: string | null;
  coffeePriceCents: number | null;
  /** The first Ko-fi link of the #donations panel: the button of the announcement. */
  kofiUrl: string | null;
}

export class DonationRepo {
  private readonly db: Db;
  private readonly scheduler: Scheduler;

  constructor(db: Db, scheduler: Scheduler) {
    this.db = db;
    this.scheduler = scheduler;
  }

  /** Saves a donation and its announcement job in one transaction. False: the message id is already known. */
  async insertNew(d: KofiDonation, now: Date): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(donations)
        .values({
          messageId: d.messageId,
          kofiTransactionId: d.transactionId,
          type: d.type,
          isPublic: d.isPublic,
          fromName: d.fromName,
          message: d.message,
          amount: d.amount,
          currency: d.currency,
          tierName: d.tierName,
          isSubscriptionPayment: d.isSubscriptionPayment,
          isFirstSubscriptionPayment: d.isFirstSubscriptionPayment,
          isTest: d.isTest,
          kofiAt: d.kofiAt,
          receivedAt: now,
        })
        .onConflictDoNothing({ target: donations.messageId })
        .returning({ id: donations.id });
      if (!row) return false;
      await this.scheduler.enqueueIn(
        tx,
        ANNOUNCE_JOB,
        now,
        { donationId: row.id },
        { dedupeKey: `${ANNOUNCE_JOB}:${row.id}`, maxAttempts: ANNOUNCE_ATTEMPTS },
      );
      return true;
    });
  }

  async get(id: number): Promise<DonationRow | null> {
    const [row] = await this.db.select().from(donations).where(eq(donations.id, id));
    return row ?? null;
  }

  async markAnnounced(id: number, at: Date, discordMessageId: string | null): Promise<void> {
    await this.db.update(donations).set({ announcedAt: at, discordMessageId }).where(eq(donations.id, id));
  }

  /**
   * What the real (not test) Donation and Subscription payments in `currency` add up to in the UTC calendar month of
   * `row`, from the start of the month up to `row` included (order: Ko-fi time, then id). A test row is never counted.
   */
  async monthTotalCents(row: Pick<DonationRow, 'id' | 'kofiAt'>, currency: string): Promise<number> {
    const at = row.kofiAt;
    const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
    const [result] = await this.db
      .select({ total: sql<string>`coalesce(sum(${donations.amount}), 0)::text` })
      .from(donations)
      .where(
        and(
          eq(donations.isTest, false),
          inArray(donations.type, [...GOAL_TYPES]),
          eq(donations.currency, currency),
          gte(donations.kofiAt, monthStart),
          or(lt(donations.kofiAt, at), and(eq(donations.kofiAt, at), lte(donations.id, row.id))),
        ),
      );
    return toCents(result?.total ?? '0');
  }

  async panelSettings(): Promise<PanelSettings> {
    return readPanelSettings(this.db);
  }
}

/** A link of the #donations panel to the Ko-fi page (the button of the announcements, the first link of the portal). */
export function isKofiUrl(url: string): boolean {
  try {
    return KOFI_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The goal, the coffee price and the Ko-fi link of the #donations panel: the announcements and the panel read them. */
export async function readPanelSettings(db: Db): Promise<PanelSettings> {
  const [row] = await db.select().from(donationsPanel).where(eq(donationsPanel.id, 1));
  // Goal and currency are saved together (Edit donations); one without the other counts as no goal.
  const goal =
    row !== undefined && row.monthlyGoal !== null && row.goalCurrency !== null
      ? { cents: toCents(row.monthlyGoal), currency: row.goalCurrency }
      : null;
  const kofi = row?.links.find((l) => isKofiUrl(l.url));
  return {
    goalCents: goal?.cents ?? null,
    goalCurrency: goal?.currency ?? null,
    coffeePriceCents: row !== undefined && row.coffeePrice !== null ? toCents(row.coffeePrice) : null,
    kofiUrl: kofi?.url ?? null,
  };
}
