import { Check } from 'lucide-react';
import { fmtPct } from '@shared/lib/format';

/** Monthly goal bar. Can exceed 100%: the bar stays full ice blue and "Goal reached" appears. */
export interface GoalProgressProps {
  percent: number;
  label?: string;
  caption?: string;
}

export function GoalProgress({ percent, label, caption }: GoalProgressProps) {
  const reached = percent >= 100;
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div className="w-full">
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-ink">{label ?? 'Monthly goal'}</span>
        <span className="flex items-center gap-1.5 text-sm tabular-nums">
          {reached && (
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-100 px-2 h-5 text-xs font-medium text-accent-700">
              <Check size={12} strokeWidth={3} aria-hidden />
              Goal reached
            </span>
          )}
          <span className="font-display font-bold text-ink">{fmtPct(percent)}</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(width)}
        aria-label={label ?? 'Monthly goal'}
        className="h-3 w-full overflow-hidden rounded-full bg-surface-muted"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-500"
          style={{ width: `${width}%` }}
        />
      </div>
      {caption && <p className="mt-1.5 text-xs text-ink-muted">{caption}</p>}
    </div>
  );
}

export default GoalProgress;
