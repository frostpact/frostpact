import { and, desc, eq, gte, lt, max } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { donations } from '../../../core/db/schema.ts';
import {
  GOAL_TYPES,
  readPanelSettings,
  type DonationRow,
  type PanelSettings,
} from '../../donations/donationRepo.ts';
import { paymentCoffees, percent } from '../../donations/goal.ts';
import { formatCents, toCents } from '../../donations/money.ts';
import { KOFI_WEBHOOK_PATH } from '../../donations/webhook.ts';
import type { DonationsContent } from '../../structure/donations.ts';
import type { Donation, DonationMonth, DonationsPage, DonationSettings } from '../api/types.ts';

/** "2026-11" of a UTC time. */
export function monthOf(at: Date): string {
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** The first instant of the month and of the next one, UTC. */
function bounds(month: string): { start: Date; end: Date } {
  const [y = 0, m = 1] = month.split('-').map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
}

function previousMonth(month: string): string {
  const { start } = bounds(month);
  return monthOf(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() - 1, 1)));
}

/** A payment toward the goal, as donations.announce counts it: Donation or Subscription, not a test, in its currency. */
function counts(row: DonationRow, settings: PanelSettings): boolean {
  return (
    !row.isTest &&
    (GOAL_TYPES as readonly string[]).includes(row.type) &&
    settings.goalCurrency !== null &&
    row.currency === settings.goalCurrency
  );
}

const money = (cents: number) => Number(formatCents(cents));

/**
 * The Ko-fi payments of a month for the Admins, with the goal of the month as
 * the announcements count it (goal.ts) and the settings of the #donations panel. The name and the message are the
 * donor's only when public: the bot does not keep them otherwise.
 */
export class DonationsReader {
  private readonly db: Db;

  constructor(deps: { db: Db }) {
    this.db = deps.db;
  }

  async page(month: string, tests: boolean): Promise<DonationsPage> {
    const settings = await readPanelSettings(this.db);
    const before = previousMonth(month);
    const rows = await this.db
      .select()
      .from(donations)
      .where(and(gte(donations.kofiAt, bounds(before).start), lt(donations.kofiAt, bounds(month).end)))
      .orderBy(desc(donations.kofiAt), desc(donations.id));
    const of = (m: string) => rows.filter((r) => monthOf(r.kofiAt) === m);
    return {
      month: this.month(month, of(month), settings),
      previous: this.month(before, of(before), settings),
      rows: of(month)
        .filter((r) => tests || !r.isTest)
        .map((r) => this.donation(r, settings)),
    };
  }

  async panel(content: DonationsContent): Promise<DonationSettings> {
    const [last] = await this.db
      .select({ at: max(donations.kofiAt) })
      .from(donations)
      .where(eq(donations.isTest, false));
    return {
      description: content.description,
      monthlyCosts: content.monthlyCosts,
      links: content.links.map((l) => ({ label: l.label, url: l.url })),
      monthlyGoal: content.monthlyGoal,
      coffeePrice: content.coffeePrice,
      kofiWebhookPath: KOFI_WEBHOOK_PATH,
      lastDonationAt: last?.at?.toISOString() ?? null,
    };
  }

  private month(month: string, rows: readonly DonationRow[], settings: PanelSettings): DonationMonth {
    const counted = rows.filter((r) => counts(r, settings));
    const total = counted.reduce((n, r) => n + toCents(r.amount), 0);
    const names = new Set(counted.filter((r) => r.isPublic && r.fromName).map((r) => r.fromName));
    return {
      month,
      goal:
        settings.goalCents === null || settings.goalCurrency === null
          ? null
          : { amount: money(settings.goalCents), currency: settings.goalCurrency },
      total: money(total),
      percent: settings.goalCents === null ? null : percent(total / settings.goalCents),
      coffeePrice: settings.coffeePriceCents === null ? null : money(settings.coffeePriceCents),
      supporters: names.size + counted.filter((r) => !r.isPublic || !r.fromName).length,
      coffees: counted.reduce(
        (n, r) => n + (paymentCoffees(toCents(r.amount), r.currency, settings) ?? 0),
        0,
      ),
    };
  }

  private donation(r: DonationRow, settings: PanelSettings): Donation {
    return {
      id: String(r.id),
      type: r.type as Donation['type'],
      isPublic: r.isPublic,
      fromName: r.isPublic ? r.fromName : null,
      message: r.isPublic ? r.message : null,
      amount: Number(r.amount),
      currency: r.currency,
      tierName: r.tierName,
      isSubscriptionPayment: r.isSubscriptionPayment,
      isFirstSubscriptionPayment: r.isFirstSubscriptionPayment,
      isTest: r.isTest,
      kofiAt: r.kofiAt.toISOString(),
      // The job marks every payment done; only the ones it posted have a message.
      announcedAt: r.discordMessageId === null ? null : (r.announcedAt?.toISOString() ?? null),
      coffees: paymentCoffees(toCents(r.amount), r.currency, settings),
    };
  }
}
