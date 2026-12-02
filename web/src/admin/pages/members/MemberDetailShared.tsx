/** Shared helpers of the member page (/members/:id). Local to the member-detail group. */
import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import clsx from 'clsx';
import type { MemberDetail, PlayerAccount } from '@api/admin';
import { feedback } from '@admin/store/ui';
import { avatarColor } from '@shared/lib/colors';
import { initials } from '@shared/lib/format';
import { Badge, Tooltip } from '@shared/ui';

export const DAY_MS = 86_400_000;

export type MemberTab = 'overview' | 'accounts' | 'attendance' | 'gift-codes' | 'activity';
export const MEMBER_TABS: MemberTab[] = ['overview', 'accounts', 'attendance', 'gift-codes', 'activity'];

/** Main account first, then the farms. */
export function accountsOf(detail: MemberDetail): PlayerAccount[] {
  return [...(detail.row.main ? [detail.row.main] : []), ...detail.row.farms];
}

/** Value with a copy button (Player ID). */
export function CopyValue({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // Clipboard not available: the toast confirms the value anyway.
    }
    setDone(true);
    window.setTimeout(() => setDone(false), 1500);
    feedback('Copied', `${label} ${value} copied to the clipboard.`, 'info');
  };
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className={clsx('truncate text-[13px] text-ink', mono && 'font-mono')}>{value}</span>
      <Tooltip label={done ? 'Copied' : `Copy ${label}`}>
        <button
          type="button"
          onClick={copy}
          aria-label={`Copy ${label}`}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ink-faint transition hover:bg-surface-muted hover:text-ink active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          {done ? <Check className="h-3.5 w-3.5 text-accent-600" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </Tooltip>
    </span>
  );
}

/** Label / value pair of a details card. */
export function Field({
  label,
  children,
  hint,
  className,
}: {
  label: string;
  children: ReactNode;
  hint?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx('min-w-0', className)}>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">{label}</dt>
      <dd className="mt-1 min-w-0 text-sm text-ink">{children}</dd>
      {hint && <dd className="mt-1 text-xs text-ink-muted">{hint}</dd>}
    </div>
  );
}

/** Large initials avatar for the hero (MemberAvatar stops at 48 px). */
export function BigAvatar({ name }: { name: string }) {
  return (
    <span
      role="img"
      aria-label={name}
      className="inline-flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl font-display text-xl font-bold text-white ring-4 ring-surface select-none sm:h-20 sm:w-20 sm:text-2xl"
      style={{ backgroundColor: avatarColor(name) }}
    >
      {initials(name)}
    </span>
  );
}

/** Gift codes on / off chip. */
export function GiftcodesChip({ on }: { on: boolean }) {
  return (
    <Badge tone={on ? 'success' : 'neutral'} dot>
      {on ? 'Gift codes on' : 'Gift codes off'}
    </Badge>
  );
}

/** "ABC (R3)", "no alliance (?)" or "unknown (entered by hand)", like the bot. */
export function inGameText(a: PlayerAccount): string {
  if (a.dataSource === 'manual' && a.ingameAllianceTag === null) return 'unknown (entered by hand)';
  return `${a.ingameAllianceTag ?? 'no alliance'} (${a.ingameRank ?? '?'})`;
}
export const dataSourceText = (a: PlayerAccount) =>
  a.dataSource === 'whiteoutstats' ? 'Whiteout Stats' : 'Entered by hand';
