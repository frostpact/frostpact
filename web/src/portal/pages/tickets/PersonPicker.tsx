import { useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import type { PortalPersonPick } from '@api/portal';
import { usePeople } from '@portal/api/people';
import { useT } from '@portal/i18n';
import { Alert } from '@portal/layout/Alert';
import { portalErrorText } from '@portal/lib/errors';
import { canSearchPeople } from '@portal/lib/people';
import { plainText, SEARCH_DELAY_MS } from '@portal/lib/tickets';
import Input from '@shared/ui/Input';

const ROW = 'flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm';

/** The name and the alliance, each isolated: a direction mark in one does not reorder the other or the line. */
function PersonText({ person }: { person: PortalPersonPick }) {
  return (
    <>
      <bdi>{plainText(person.name)}</bdi>
      {person.alliance !== null && (
        <>
          {' · '}
          <bdi>{plainText(person.alliance)}</bdi>
        </>
      )}
    </>
  );
}

/**
 * Pick a person by name. The search starts when the typing has rested, only for a text the server accepts. The token of
 * the person stays in the state of the page and goes only in the body of the POST: it is never shown or put in an URL.
 */
export default function PersonPicker({
  value,
  onChange,
}: {
  value: PortalPersonPick | null;
  onChange: (person: PortalPersonPick | null) => void;
}) {
  const t = useT();
  const listId = useId();
  const [text, setText] = useState('');
  const [rested, setRested] = useState('');
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setRested(text), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const search = usePeople(rested);
  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3">
        <span className="min-w-0 truncate text-sm text-ink">
          <PersonText person={value} />
        </span>
        <button
          type="button"
          aria-label={t('profile.remove')}
          className="grid h-11 w-11 shrink-0 place-items-center text-ink-muted"
          onClick={() => {
            onChange(null);
            setText('');
            setRested('');
          }}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    );
  }

  const people = search.data ?? [];
  const waiting = canSearchPeople(text) && (rested.trim() !== text.trim() || search.isFetching);
  const open = !closed && canSearchPeople(rested) && rested.trim() === text.trim() && search.isSuccess;
  const current = Math.min(active, Math.max(people.length - 1, 0));
  const optionId = (i: number) => `${listId}-${i}`;
  const pick = (p: PortalPersonPick) => onChange(p);

  return (
    <div className="space-y-1">
      <Input
        label={t('tickets.search')}
        hint={t('tickets.searchHint')}
        value={text}
        role="combobox"
        autoComplete="off"
        maxLength={32}
        aria-expanded={open && people.length > 0}
        aria-controls={open && people.length > 0 ? listId : undefined}
        aria-activedescendant={open && people.length > 0 ? optionId(current) : undefined}
        aria-autocomplete="list"
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setClosed(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !open || people.length === 0) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((current + step + people.length) % people.length);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(people[current]!);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setClosed(true);
          }
        }}
      />
      <Alert text={search.isError ? portalErrorText(search.error, t) : undefined} />
      {open && people.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('tickets.search')}
          className="card divide-y divide-line overflow-hidden"
        >
          {people.map((p, i) => (
            <li
              key={i}
              id={optionId(i)}
              role="option"
              aria-selected={i === current}
              className={`${ROW} cursor-pointer ${i === current ? 'bg-surface-muted' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(p)}
            >
              <PersonText person={p} />
            </li>
          ))}
        </ul>
      )}
      {open && people.length === 0 && !waiting && (
        <p role="status" className="text-sm text-ink-muted">
          {t('tickets.noPeople')}
        </p>
      )}
    </div>
  );
}
