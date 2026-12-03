/** Small cells shared by the members table, the phone cards and the quick view. */
import clsx from 'clsx';
import { Gift, Handshake, TriangleAlert } from 'lucide-react';
import type { MemberRow, PlayerAccount } from '@api/admin';
import { AlertChip } from '@admin/domain';
import { alertText } from '@admin/lib/members';
import { Tooltip } from '@shared/ui';

/** Gift codes of all the member's accounts: on (all), mixed ("2/3") or off. */
export function GiftCodesIcon({ on, total }: { on: number; total: number }) {
  if (total === 0)
    return (
      <span className="text-sm text-ink-faint" aria-label="No accounts">
        —
      </span>
    );
  const all = on === total;
  const none = on === 0;
  const label = all
    ? total === 1
      ? 'Gift codes on'
      : `Gift codes on for all ${total} accounts`
    : none
      ? 'Gift codes off'
      : `Gift codes on for ${on} of ${total} accounts`;
  return (
    <Tooltip label={label}>
      <span
        tabIndex={0}
        role="img"
        aria-label={label}
        className={clsx(
          'relative inline-flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11px] font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          all
            ? 'bg-accent-100 text-accent-700'
            : none
              ? 'bg-surface-muted text-ink-faint'
              : 'bg-warning text-amber-800',
        )}
      >
        <span className="relative inline-flex">
          <Gift className="h-4 w-4" aria-hidden />
          {none && (
            <span
              aria-hidden
              className="absolute left-1/2 top-1/2 h-[2px] w-5 -translate-x-1/2 -translate-y-1/2 -rotate-45 rounded-full bg-current"
            />
          )}
        </span>
        {!all && !none && (
          <span>
            {on}/{total}
          </span>
        )}
      </span>
    </Tooltip>
  );
}

/** In-game alliance and rank of the main account, with the mismatch alert from 2 days on. */
export function InGameCell({
  main,
  ownTag,
  compact,
}: {
  main: PlayerAccount | null;
  ownTag: string | undefined;
  compact?: boolean;
}) {
  if (!main) return <span className="text-sm text-ink-faint">—</span>;
  if (main.dataSource === 'manual' && !main.lastSyncedAt) {
    return (
      <Tooltip label="Entered by hand: not found on Whiteout Stats">
        <span className="text-sm text-ink-faint">unknown</span>
      </Tooltip>
    );
  }
  if (main.allianceMismatchDays >= 2) {
    const d = main.ingameAllianceTag ?? 'none';
    if (!compact) return <AlertChip kind="mismatch" detail={d} />;
    return (
      <Tooltip label={`Other alliance in game (${d}) for ${main.allianceMismatchDays} days`}>
        <span
          tabIndex={0}
          className="inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full bg-warning px-2 py-0.5 text-xs font-medium text-amber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          <TriangleAlert size={12} aria-hidden className="shrink-0" />
          <span className="truncate">Other alliance · {d}</span>
        </span>
      </Tooltip>
    );
  }
  const tag = main.ingameAllianceTag;
  const differs = tag !== ownTag;
  const text = tag ? `${tag} · ${main.ingameRank ?? '?'}` : 'No alliance';
  return differs ? (
    <Tooltip
      label={`Different from ${ownTag ?? 'the alliance'} for ${main.allianceMismatchDays} day${main.allianceMismatchDays === 1 ? '' : 's'}`}
    >
      <span className="whitespace-nowrap font-mono text-[13px] text-amber-700">{text}</span>
    </Tooltip>
  ) : (
    <span className="whitespace-nowrap font-mono text-[13px] text-ink">{text}</span>
  );
}

/** Compact alert marker next to the nickname (the In game column already shows the mismatch). */
export function AlertMarker({ row }: { row: MemberRow }) {
  const list = row.alerts.filter((a) => a.kind !== 'mismatch');
  if (list.length === 0) return null;
  const strong = list.some((a) => a.kind === 'left' || a.kind === 'waiting');
  const label = list.map(alertText).join(' · ');
  return (
    <Tooltip label={label}>
      <span
        tabIndex={0}
        role="img"
        aria-label={label}
        className={clsx(
          'inline-flex shrink-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
          strong ? 'text-amber-600' : 'text-ink-faint',
        )}
      >
        <TriangleAlert className="h-3.5 w-3.5" aria-hidden />
      </span>
    </Tooltip>
  );
}

export function DiplomatMarker() {
  return (
    <Tooltip label="Diplomat">
      <span
        tabIndex={0}
        role="img"
        aria-label="Diplomat"
        className="inline-flex shrink-0 rounded text-accent-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        <Handshake className="h-3.5 w-3.5" aria-hidden />
      </span>
    </Tooltip>
  );
}
