/** Answer groups of an occurrence: Going, Maybe, Not going, No answer, each with its members. */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, ChevronUp, CircleHelp, Minus, X } from 'lucide-react';
import clsx from 'clsx';
import type { AnswerKind, OccurrenceDetail, PersonRow } from '@api/admin';
import { MemberAvatar, RankChip } from '@admin/domain';
import { to } from '@admin/routes';
import { ANSWER_LABEL, ANSWER_ORDER } from './EventsShared';

const ICON: Record<AnswerKind, typeof Check> = {
  going: Check,
  maybe: CircleHelp,
  notgoing: X,
  noanswer: Minus,
};
const TILE: Record<AnswerKind, string> = {
  going: 'bg-att-going text-primary-900',
  maybe: 'bg-amber-400 text-primary-900',
  notgoing: 'bg-att-notgoing text-white',
  noanswer: 'bg-att-noanswer text-primary-500',
};
const PLAIN = new Set(['yes', 'no', 'maybe']);
const LIMIT = 8;

export function PersonLine({ row, extra }: { row: PersonRow; extra?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <MemberAvatar name={row.nickname} size="sm" />
      <div className="min-w-0 flex-1">
        <Link
          to={to('/members/:id', { id: row.memberId })}
          className="block truncate text-[13px] font-medium text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          {row.nickname}
        </Link>
        <span className="block truncate text-xs text-ink-muted">{row.discordName}</span>
      </div>
      {row.option && !PLAIN.has(row.option.toLowerCase()) && (
        <span className="chip bg-surface-muted text-ink">{row.option}</span>
      )}
      <RankChip rank={row.rank} size="sm" />
      {extra}
    </li>
  );
}

function Group({ kind, rows }: { kind: AnswerKind; rows: PersonRow[] }) {
  const [all, setAll] = useState(false);
  const Icon = ICON[kind];
  const shown = all ? rows : rows.slice(0, LIMIT);
  return (
    <section className="card p-4" aria-label={`${ANSWER_LABEL[kind]} (${rows.length})`}>
      <header className="mb-1 flex items-center gap-2.5">
        <span className={clsx('inline-flex h-7 w-7 items-center justify-center rounded-full', TILE[kind])}>
          <Icon className="h-4 w-4" strokeWidth={2.5} aria-hidden />
        </span>
        <h3 className="font-display text-[15px] font-semibold text-ink">
          {ANSWER_LABEL[kind]} <span className="text-ink-muted">({rows.length})</span>
        </h3>
      </header>
      {rows.length === 0 ? (
        <p className="py-3 text-[13px] text-ink-muted">
          {kind === 'noanswer' ? 'Everyone has answered.' : 'Nobody here.'}
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {shown.map((r) => (
            <PersonLine key={r.memberId} row={r} />
          ))}
        </ul>
      )}
      {rows.length > LIMIT && (
        <button type="button" onClick={() => setAll((v) => !v)} className="btn-ghost btn-sm mt-1 w-full">
          {all ? (
            <>
              <ChevronUp className="h-4 w-4" />
              Show fewer
            </>
          ) : (
            <>
              <ChevronDown className="h-4 w-4" />
              Show all {rows.length}
            </>
          )}
        </button>
      )}
    </section>
  );
}

/** The people of the occurrence by answer; the server sends them by rank, then by name. */
export function AnswerGroups({ detail }: { detail: OccurrenceDetail }) {
  if (detail.occurrence.options.length === 0) {
    return (
      <div className="card p-5 text-[13px] text-ink-muted">
        This event has no answer buttons, so members answer nothing here.
      </div>
    );
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {ANSWER_ORDER.map((k) => (
        <Group key={k} kind={k} rows={detail.people.filter((r) => r.answer === k)} />
      ))}
    </div>
  );
}
