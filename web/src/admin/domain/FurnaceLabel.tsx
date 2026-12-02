import clsx from 'clsx';
import { fmtFurnace } from '@shared/lib/format';
import { Tooltip } from '@shared/ui/Tooltip';

/** Furnace as the bot writes it (fmtFurnace): F25, FC5 (bold); '?' when unknown. */
export interface FurnaceLabelProps {
  level: number | null;
  showRaw?: boolean;
}

export function FurnaceLabel({ level, showRaw }: FurnaceLabelProps) {
  if (level === null) {
    return (
      <Tooltip label="Not synced yet">
        <span className="text-sm text-ink-faint cursor-help" aria-label="Furnace level not synced yet">
          ?
        </span>
      </Tooltip>
    );
  }
  const label = fmtFurnace(level);
  const isFc = label.startsWith('FC');
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap tabular-nums">
      <span className={clsx('text-sm text-ink', isFc ? 'font-bold' : 'font-medium')}>{label}</span>
      {showRaw && <span className="text-xs text-ink-faint">({level})</span>}
    </span>
  );
}

export default FurnaceLabel;
