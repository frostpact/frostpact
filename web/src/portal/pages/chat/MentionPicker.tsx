import { useEffect, useState } from 'react';
import type { PortalMentionCandidate } from '@api/portal';
import { useT } from '@portal/i18n';

const DEBOUNCE_MS = 250;

/** The value after 250 ms without a change: one search per pause in the typing, not one per letter. */
export function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export const optionId = (listId: string, index: number) => `${listId}-${index}`;

/**
 * The people of the channel who match what follows the `@`. The textarea keeps the focus and drives the list
 * (arrows, Enter, Escape) through `aria-activedescendant`; a tap picks one too.
 */
export default function MentionPicker({
  id,
  people,
  loading,
  active,
  onActive,
  onPick,
}: {
  id: string;
  people: readonly PortalMentionCandidate[];
  loading: boolean;
  active: number;
  onActive: (index: number) => void;
  onPick: (person: PortalMentionCandidate) => void;
}) {
  const t = useT();
  return (
    <ul id={id} className="max-h-48 overflow-y-auto border-t border-line bg-surface" role="listbox">
      {people.map((p, i) => (
        <li
          key={p.token}
          id={optionId(id, i)}
          role="option"
          aria-selected={i === active}
          className={i === active ? 'bg-surface-muted' : ''}
          onMouseEnter={() => onActive(i)}
        >
          <button
            type="button"
            tabIndex={-1}
            className="flex min-h-11 w-full items-center gap-2 px-4 text-left text-sm hover:bg-surface-muted"
            // The textarea keeps the focus (and the caret) while the person picks.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(p)}
          >
            <span className="truncate text-ink">{p.name}</span>
            {p.portal && (
              <span className="chip bg-surface-muted text-ink-muted">{t('chat.portalBadge')}</span>
            )}
          </button>
        </li>
      ))}
      {people.length === 0 && !loading && (
        <li role="status" className="px-4 py-3 text-sm text-ink-muted">
          {t('chat.mentionsNone')}
        </li>
      )}
    </ul>
  );
}
