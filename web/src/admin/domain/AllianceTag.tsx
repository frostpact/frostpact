import clsx from 'clsx';
import type { Alliance } from '@api/admin';

/** [ABC] mono tag chip, optional name; archived alliances are muted with an "archived" note. */
export interface AllianceTagProps {
  alliance: Alliance | undefined;
  showName?: boolean;
}

export function AllianceTag({ alliance, showName }: AllianceTagProps) {
  if (!alliance)
    return (
      <span className="text-ink-faint text-sm" aria-label="No alliance">
        —
      </span>
    );
  const archived = alliance.status === 'archived';
  return (
    <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap', archived && 'opacity-70')}>
      <span
        className={clsx(
          'inline-flex items-center rounded-md px-1.5 h-5 font-mono text-[11px] font-semibold leading-none',
          archived ? 'bg-surface-muted text-ink-muted' : 'bg-primary-100 text-primary-700',
        )}
      >
        [{alliance.tag}]
      </span>
      {showName && (
        <span className={clsx('text-sm', archived ? 'text-ink-muted' : 'text-ink')}>{alliance.name}</span>
      )}
      {archived && <span className="text-xs text-ink-faint">archived</span>}
    </span>
  );
}

export default AllianceTag;
