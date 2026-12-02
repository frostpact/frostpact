import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { cutText } from '../../../core/text.ts';
import type { Db } from '../../../core/db/client.ts';
import { donations, donationsPanel } from '../../../core/db/schema.ts';
import { DonationsReader, monthOf } from '../../admin/read/donations.ts';
import { announcementKind, MAX_MESSAGE_CHARS, publicName } from '../../donations/announcement.ts';
import { isKofiUrl, readPanelSettings } from '../../donations/donationRepo.ts';
import { paymentCoffees } from '../../donations/goal.ts';
import { toCents } from '../../donations/money.ts';
import type { PortalDonations, PortalSupporter } from '../api/types.ts';

const SUPPORTERS = 10;

/** A link the page can open: https only (a malformed URL is not one). */
function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The #donations panel, the goal of the month as the panel and the announcements
 * count it (DonationsReader), and the last ones #supporters announced: a name and a message only when public, never an
 * amount.
 */
export async function readDonations(db: Db, now: Date): Promise<PortalDonations> {
  const [[panel], settings, { month }] = await Promise.all([
    db.select().from(donationsPanel).where(eq(donationsPanel.id, 1)),
    readPanelSettings(db),
    new DonationsReader({ db }).page(monthOf(now), false),
  ]);
  const rows = await db
    .select()
    .from(donations)
    .where(and(isNotNull(donations.discordMessageId), eq(donations.isTest, false)))
    .orderBy(desc(donations.kofiAt), desc(donations.id))
    .limit(SUPPORTERS);
  return {
    description: panel?.description ?? '',
    monthlyCosts: panel?.monthlyCosts ?? '',
    links: (panel?.links ?? [])
      .filter((l) => isHttps(l.url))
      .map((l) => ({ label: l.label, url: l.url, kofi: isKofiUrl(l.url) }))
      .sort((a, b) => Number(b.kofi) - Number(a.kofi)),
    goal:
      month.goal === null
        ? null
        : {
            month: month.month,
            amount: month.goal.amount,
            currency: month.goal.currency,
            total: month.total,
            percent: month.percent ?? 0,
          },
    supporters: rows.flatMap((r): PortalSupporter[] => {
      const kind = announcementKind(r);
      if (kind === null) return [];
      return [
        {
          name: publicName(r),
          message: r.isPublic && r.message ? cutText(r.message.trim(), MAX_MESSAGE_CHARS) : null,
          kind,
          coffees: paymentCoffees(toCents(r.amount), r.currency, settings),
          at: r.kofiAt.toISOString(),
        },
      ];
    }),
  };
}
