/** "Mark attendance" of an ended occurrence: who actually showed up. */
import { useState } from 'react';
import { Check, ListChecks, Wand2, X } from 'lucide-react';
import clsx from 'clsx';
import type { Verdict } from '@api/core';
import type { OccurrenceDetail, PersonRow } from '@api/admin';
import { actionFailed, useMarkAttendance, useMarkFromAnswers } from '@admin/api/mutations';
import { AttendanceDotGlyph, MemberAvatar, PermissionHint, RankChip } from '@admin/domain';
import { feedback } from '@admin/store/ui';
import { Button, Card, ConfirmDialog, EmptyState, Tabs } from '@shared/ui';
import { ANSWER_LABEL } from './EventsShared';

type Filter = 'all' | 'present' | 'absent' | 'unmarked';
const NO_BUTTONS = 'This event has no answer buttons: mark each member by hand.';

function Toggle({ row, onMark }: { row: PersonRow; onMark: (present: boolean) => void }) {
  const on = (v: 'present' | 'absent') => row.attendance === v;
  const base = 'btn-outline btn-sm';
  return (
    <div className="inline-flex gap-1.5" role="group" aria-label={`Attendance of ${row.nickname}`}>
      <button
        type="button"
        aria-pressed={on('present')}
        onClick={() => onMark(true)}
        className={clsx(
          base,
          on('present') && '!border-transparent !bg-att-present !text-white hover:!bg-att-present',
        )}
      >
        <Check className="h-3.5 w-3.5" aria-hidden />
        Present
      </button>
      <button
        type="button"
        aria-pressed={on('absent')}
        onClick={() => onMark(false)}
        className={clsx(base, on('absent') && '!border-transparent !bg-danger !text-white hover:!bg-danger')}
      >
        <X className="h-3.5 w-3.5" aria-hidden />
        Absent
      </button>
    </div>
  );
}

export function AttendanceSection({ detail }: { detail: OccurrenceDetail }) {
  const mark = useMarkAttendance();
  const fromAnswers = useMarkFromAnswers();
  const [filter, setFilter] = useState<Filter>('all');
  const [confirm, setConfirm] = useState(false);
  const occurrenceId = detail.occurrence.id ?? '';
  const manage = detail.markable;
  const fromAnswersVerdict: Verdict = !manage.ok
    ? manage
    : detail.occurrence.options.length === 0
      ? { ok: false, reason: NO_BUTTONS }
      : { ok: true };
  const { present, absent, unmarked, people } = detail;
  const total = people.length;
  const rows = people.filter(
    (r) =>
      filter === 'all' ||
      (filter === 'unmarked'
        ? r.attendance !== 'present' && r.attendance !== 'absent'
        : r.attendance === filter),
  );
  const runFromAnswers = () =>
    fromAnswers.mutate(
      { occurrenceId },
      {
        onSuccess: () =>
          feedback(
            'Attendance marked from answers',
            'Everyone who answered going is present, the others absent.',
          ),
        onError: actionFailed,
      },
    );
  const markRow = (r: PersonRow, value: boolean) =>
    mark.mutate(
      { occurrenceId, memberId: r.memberId, present: value },
      { onSuccess: () => feedback(value ? 'Marked present' : 'Marked absent', r.nickname) },
    );

  return (
    <Card
      title="Mark attendance"
      subtitle="Who actually showed up. Present and absent feed the Attendance matrix and the member pages."
      actions={
        <PermissionHint verdict={fromAnswersVerdict}>
          <Button
            variant="outline"
            size="sm"
            icon={Wand2}
            loading={fromAnswers.isPending}
            onClick={() => (detail.marked ? setConfirm(true) : runFromAnswers())}
          >
            Mark from answers
          </Button>
        </PermissionHint>
      }
    >
      <div className="mb-4 rounded-xl bg-surface-muted/60 p-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-display text-[18px] font-bold text-ink tabular-nums">
            {present} present <span className="text-[14px] font-medium text-ink-muted">of {total}</span>
          </p>
          <p className="text-xs text-ink-muted">
            {absent} absent{unmarked > 0 ? ` · ${unmarked} not marked` : ''}
          </p>
        </div>
        <div
          role="img"
          aria-label={`${present} present of ${total}`}
          className="mt-2 flex h-2 overflow-hidden rounded-full bg-surface"
        >
          {total > 0 && (
            <>
              <span className="h-full bg-att-present" style={{ width: `${(present / total) * 100}%` }} />
              <span className="h-full bg-att-notgoing/60" style={{ width: `${(absent / total) * 100}%` }} />
            </>
          )}
        </div>
        {!detail.marked && (
          <p className="mt-2 text-xs text-ink-muted">
            Nothing is marked yet. The rows below show each answer; use Mark from answers to start from them.
          </p>
        )}
      </div>

      <div className="mb-3">
        <Tabs
          items={[
            { key: 'all', label: 'All', count: total },
            { key: 'present', label: 'Present', count: present },
            { key: 'absent', label: 'Absent', count: absent },
            { key: 'unmarked', label: 'Not marked', count: unmarked },
          ]}
          value={filter}
          onChange={(k) => setFilter(k as Filter)}
        />
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="No one in this filter."
          text="Pick another filter to see the rest of the members."
          className="py-8"
        />
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.memberId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
              <MemberAvatar name={r.nickname} size="sm" />
              <div className="min-w-0 flex-1 basis-40">
                <span className="block truncate text-[13px] font-medium text-ink">{r.nickname}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-muted">
                  <AttendanceDotGlyph state={r.answer} size="sm" label={ANSWER_LABEL[r.answer]} />
                  {r.option ?? ANSWER_LABEL.noanswer}
                </span>
              </div>
              <RankChip rank={r.rank} size="sm" />
              <PermissionHint verdict={manage}>
                <Toggle row={r} onMark={(v) => markRow(r, v)} />
              </PermissionHint>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={runFromAnswers}
        title="Replace the current marks?"
        text="Everyone who answered going becomes present and everyone else absent. Marks you set by hand for this occurrence are overwritten."
        confirmLabel="Mark from answers"
      />
    </Card>
  );
}
