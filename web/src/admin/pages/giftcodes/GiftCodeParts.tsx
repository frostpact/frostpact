/**
 * Shared pieces of the gift code pages (list + detail): the stacked progress bar, the counts, the copy button, the
 * pill filter and the note of the scope. Local to the giftcodes folder.
 */
import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import clsx from 'clsx';
import type { RedemptionCounts, RedemptionStatus } from '@api/admin';
import { REDEMPTION_STATUS_LABEL } from '@admin/domain/labels';
import { feedback } from '@admin/store/ui';
import { Tooltip } from '@shared/ui';

/** Order used by bars, legends and filters. */
export const REDEMPTION_ORDER: RedemptionStatus[] = [
  'success',
  'already_claimed',
  'failed',
  'skipped',
  'pending',
];
const SEGMENT: Record<RedemptionStatus, string> = {
  success: 'bg-success',
  already_claimed: 'bg-accent',
  failed: 'bg-danger',
  skipped: 'bg-amber-400',
  pending: 'bg-line-strong',
};

export const emptyCounts = (): RedemptionCounts => ({
  success: 0,
  already_claimed: 0,
  failed: 0,
  skipped: 0,
  pending: 0,
  total: 0,
});
const countsLabel = (c: RedemptionCounts) =>
  REDEMPTION_ORDER.map((s) => `${c[s]} ${REDEMPTION_STATUS_LABEL[s].toLowerCase()}`).join(', ');

/** Note shown to R4/R5: they see the accounts of their own alliance only. */
export function ScopeNote({ tag, hidden, className }: { tag: string; hidden: number; className?: string }) {
  return (
    <p className={clsx('text-[13px] text-ink-muted', className)}>
      You see the accounts of <span className="font-mono font-semibold text-ink">[{tag}]</span> only
      {hidden > 0
        ? ` (${hidden} ${hidden === 1 ? 'account belongs' : 'accounts belong'} to other alliances)`
        : ''}
      .
    </p>
  );
}

/** Copies a code to the clipboard and tells the user. */
export function CopyCodeButton({
  code,
  label = 'Copy code',
  withText,
}: {
  code: string;
  label?: string;
  withText?: boolean;
}) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setDone(true);
      window.setTimeout(() => setDone(false), 1500);
      feedback('Code copied', `${code} is in your clipboard.`, 'info');
    } catch {
      feedback('Could not copy', 'Select the code and copy it by hand.', 'warning');
    }
  };
  const Icon = done ? Check : Copy;
  return withText ? (
    <button type="button" onClick={copy} className="btn-outline btn-sm">
      <Icon className="h-3.5 w-3.5" />
      {done ? 'Copied' : label}
    </button>
  ) : (
    <Tooltip label={label}>
      <button
        type="button"
        onClick={copy}
        aria-label={`${label} ${code}`}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        <Icon className="h-3.5 w-3.5" />
      </button>
    </Tooltip>
  );
}

/** Stacked bar redeemed / already claimed / failed / skipped / pending. */
export function RedemptionBar({
  counts,
  className,
  thick,
}: {
  counts: RedemptionCounts;
  className?: string;
  thick?: boolean;
}) {
  return (
    <div
      role="img"
      aria-label={countsLabel(counts)}
      className={clsx(
        'flex w-full overflow-hidden rounded-full bg-surface-muted',
        thick ? 'h-3' : 'h-2',
        className,
      )}
    >
      {counts.total > 0 &&
        REDEMPTION_ORDER.map(
          (s) =>
            counts[s] > 0 && (
              <span
                key={s}
                className={SEGMENT[s]}
                style={{ width: `${(counts[s] / counts.total) * 100}%` }}
                title={`${counts[s]} ${REDEMPTION_STATUS_LABEL[s].toLowerCase()}`}
              />
            ),
        )}
    </div>
  );
}

/** Dot + number for every non-zero status; the dot colour is repeated in the legend of the page. */
export function RedemptionCountsLine({ counts }: { counts: RedemptionCounts }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs tabular-nums text-ink-muted">
      {REDEMPTION_ORDER.filter((s) => counts[s] > 0).map((s) => (
        <li
          key={s}
          className="inline-flex items-center gap-1"
          title={`${counts[s]} ${REDEMPTION_STATUS_LABEL[s].toLowerCase()}`}
        >
          <span className={clsx('h-2 w-2 rounded-full', SEGMENT[s])} aria-hidden />
          <span className="font-medium text-ink">{counts[s]}</span>
          <span className="sr-only">{REDEMPTION_STATUS_LABEL[s].toLowerCase()}</span>
        </li>
      ))}
    </ul>
  );
}

/** One legend entry for the dots used by RedemptionBar and RedemptionCountsLine. */
export function RedemptionLegend({ className }: { className?: string }) {
  return (
    <ul
      className={clsx('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted', className)}
      aria-label="Legend"
    >
      {REDEMPTION_ORDER.map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          <span className={clsx('h-2 w-2 rounded-full', SEGMENT[s])} aria-hidden />
          {REDEMPTION_STATUS_LABEL[s]}
        </li>
      ))}
    </ul>
  );
}

export function SegmentDot({ status }: { status: RedemptionStatus }) {
  return <span className={clsx('h-2.5 w-2.5 rounded-full', SEGMENT[status])} aria-hidden />;
}

/** Pill filter with a count (aria-pressed). */
export function FilterPill({
  active,
  count,
  onClick,
  children,
}: {
  active: boolean;
  count: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={clsx(
        'inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
        active
          ? 'border-primary bg-primary text-white'
          : 'border-line bg-surface text-ink-muted hover:bg-surface-muted hover:text-ink',
      )}
    >
      {children}
      <span
        className={clsx(
          'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
          active ? 'bg-accent text-primary' : 'bg-surface-muted text-ink-muted',
        )}
      >
        {count}
      </span>
    </button>
  );
}

/** Row of pill filters that scrolls sideways on a phone instead of growing the page. */
export function PillRow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0"
    >
      {children}
    </div>
  );
}
