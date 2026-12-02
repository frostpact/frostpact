import clsx from 'clsx';
import { fmtPct } from '@shared/lib/format';

/** Percentage with a thin bar (>= 75 ice blue, 40-74 amber, < 40 red); an em dash when there is no data. */
export interface AttendanceRateProps {
  value: number | null;
  size?: 'sm' | 'md';
}

export function AttendanceRate({ value, size = 'md' }: AttendanceRateProps) {
  if (value === null)
    return (
      <span className="text-sm text-ink-faint" aria-label="No attendance data">
        —
      </span>
    );
  const pct = Math.max(0, Math.min(100, value));
  const bar = pct >= 75 ? 'bg-accent-400' : pct >= 40 ? 'bg-amber-400' : 'bg-danger';
  return (
    <span
      className="inline-flex items-center gap-2 whitespace-nowrap"
      role="img"
      aria-label={`Attendance ${fmtPct(value)}`}
    >
      <span className={clsx('font-medium tabular-nums text-ink', size === 'sm' ? 'text-xs' : 'text-sm')}>
        {fmtPct(value)}
      </span>
      <span
        className={clsx(
          'overflow-hidden rounded-full bg-surface-muted',
          size === 'sm' ? 'h-1 w-10' : 'h-1.5 w-16',
        )}
        aria-hidden
      >
        <span className={clsx('block h-full rounded-full', bar)} style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}

export default AttendanceRate;
