import clsx from 'clsx';
import type { Rank } from '@api/admin';

/** Rank pill: R5/R4 filled navy (staff), R3 soft ice, R2/R1 neutral. */
export interface RankChipProps {
  rank: Rank;
  size?: 'sm' | 'md';
}

const TONE: Record<Rank, string> = {
  R5: 'bg-primary text-white',
  R4: 'bg-primary text-white',
  R3: 'bg-accent-100 text-primary',
  R2: 'bg-surface-muted text-ink-muted',
  R1: 'bg-surface-muted text-ink-muted',
};

export function RankChip({ rank, size = 'md' }: RankChipProps) {
  return (
    <span
      className={clsx(
        'inline-flex items-center justify-center rounded-md font-display font-bold tabular-nums whitespace-nowrap leading-none',
        size === 'sm' ? 'h-5 min-w-[1.5rem] px-1.5 text-[11px]' : 'h-6 min-w-[1.75rem] px-2 text-xs',
        TONE[rank],
      )}
    >
      {rank}
    </span>
  );
}

export default RankChip;
