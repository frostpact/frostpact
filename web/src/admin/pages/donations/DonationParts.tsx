import { Coffee } from 'lucide-react';
import type { Donation } from '@api/admin';
import { GoalProgress } from '@admin/domain';
import { fmtNum } from '@shared/lib/format';

/** "November 2026" of a "2026-11" key. */
export const monthLabel = (key: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(
    new Date(`${key}-01T00:00:00Z`),
  );

export const money = (n: number, currency: string) =>
  `${new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${currency}`;
export const coffeeWord = (n: number) => `${fmtNum(n)} ${n === 1 ? 'coffee' : 'coffees'}`;

/** The state of a payment in #supporters, for the pill: a test, posted, or not posted (a renewal, a sale). */
export const postedState = (d: Donation) =>
  d.isTest ? 'test' : d.announcedAt ? 'announced' : 'not_announced';

/** Preview of the #donations panel card as the bot posts it in Discord. */
export function DonationPanelPreview({
  description,
  monthlyCosts,
  links,
  goal,
  percent,
  collected,
  coffees,
}: {
  description: string;
  monthlyCosts: string;
  links: { label: string; url: string }[];
  goal: { amount: number; currency: string } | null;
  percent: number | null;
  collected: number;
  coffees: number;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface-muted">
      <div className="flex gap-3 p-4">
        <div className="w-1 shrink-0 rounded-full bg-accent" aria-hidden />
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex items-center gap-2 font-display text-[15px] font-semibold text-ink">
            <Coffee className="h-4 w-4 text-accent-600" />
            Support the server
          </div>
          <p className="whitespace-pre-line break-words text-[13px] leading-relaxed text-ink">
            {description.trim() || <span className="text-ink-faint">No description yet.</span>}
          </p>
          {monthlyCosts.trim() && (
            <div>
              <div className="text-xs font-semibold text-ink-muted">Monthly costs</div>
              <p className="break-words text-[13px] text-ink">{monthlyCosts}</p>
            </div>
          )}
          {goal ? (
            <div>
              <div className="text-xs font-semibold text-ink-muted">Monthly goal</div>
              <GoalProgress
                percent={percent ?? 0}
                label={`Month at ${Math.round(percent ?? 0)}% of ${money(goal.amount, goal.currency)}`}
                caption={`${money(collected, goal.currency)} · ${coffeeWord(coffees)}`}
              />
            </div>
          ) : (
            <p className="text-xs text-ink-faint">No monthly goal set.</p>
          )}
          {links.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {links.map((l, i) => (
                <span
                  key={i}
                  className="inline-flex h-8 max-w-full items-center truncate rounded-lg bg-surface px-3 text-xs font-medium text-primary ring-1 ring-line"
                >
                  {l.label || 'Link'}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
