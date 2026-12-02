import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import clsx from 'clsx';
import { Button, Input } from '@shared/ui';
import { MAX_REMINDERS, reminderText, WEEKDAYS, type RepeatKind } from './EventEditorModel';
import EventEditorField from './EventEditorField';
import type { StepProps } from './EventEditorStepEvent';

const REPEATS: { id: RepeatKind; label: string }[] = [
  { id: 'once', label: 'Only once' },
  { id: 'daily', label: 'Every day' },
  { id: 'every_n', label: 'Every N days' },
  { id: 'weekly', label: 'Every week' },
];

export function EventEditorStepSchedule({ form, patch, errors, isEdit }: StepProps) {
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const sorted = [...form.reminders].sort((a, b) => b - a);
  const full = form.reminders.length >= MAX_REMINDERS;

  const add = () => {
    const v = draft.trim();
    if (!/^\d+$/.test(v)) {
      setDraftError('Use a number of minutes.');
      return;
    }
    const n = Number(v);
    if (form.reminders.includes(n)) {
      setDraftError('That reminder is already in the list.');
      return;
    }
    patch({ reminders: [...form.reminders, n] });
    setDraft('');
    setDraftError(null);
  };
  const toggleDay = (d: number) =>
    patch({
      weekdays: form.weekdays.includes(d) ? form.weekdays.filter((x) => x !== d) : [...form.weekdays, d],
    });

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        <EventEditorField
          label={isEdit ? 'Next date (UTC)' : 'First date (UTC)'}
          htmlFor="ee-date"
          hint={isEdit ? 'Change the date, the time or the repeats to move the schedule.' : undefined}
        >
          <Input
            id="ee-date"
            type="date"
            value={form.date}
            error={errors.date}
            onChange={(e) => patch({ date: e.target.value })}
          />
        </EventEditorField>
        <EventEditorField label="Time (UTC)" htmlFor="ee-time">
          <Input
            id="ee-time"
            type="time"
            value={form.time}
            onChange={(e) => patch({ time: e.target.value })}
          />
        </EventEditorField>
      </div>

      <div>
        <p className="mb-1.5 text-xs font-medium text-ink-muted" id="ee-repeats">
          Repeats
        </p>
        <div role="radiogroup" aria-labelledby="ee-repeats" className="flex flex-wrap gap-2">
          {REPEATS.map((r) => {
            const on = form.repeatKind === r.id;
            return (
              <button
                key={r.id}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() =>
                  patch({
                    repeatKind: r.id,
                    ...(r.id === 'weekly' && form.weekdays.length === 0
                      ? { weekdays: [new Date(`${form.date}T00:00:00Z`).getUTCDay() || 0] }
                      : {}),
                  })
                }
                className={clsx(
                  'h-9 rounded-full border px-3.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                  on
                    ? 'border-primary bg-primary text-white'
                    : 'border-line bg-surface text-ink hover:bg-surface-muted',
                )}
              >
                {r.label}
              </button>
            );
          })}
        </div>
        {form.repeatKind === 'every_n' && (
          <div className="mt-3 max-w-[220px]">
            <Input
              id="ee-every"
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              value={form.everyN}
              aria-label="Number of days"
              error={errors.everyN}
              suffix={<span className="text-xs">days</span>}
              onChange={(e) => patch({ everyN: e.target.value })}
            />
          </div>
        )}
        {form.repeatKind === 'weekly' && (
          <div className="mt-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Weekdays">
              {WEEKDAYS.map((d) => {
                const on = form.weekdays.includes(d.value);
                return (
                  <button
                    key={d.value}
                    type="button"
                    aria-pressed={on}
                    aria-label={d.long}
                    onClick={() => toggleDay(d.value)}
                    className={clsx(
                      'h-10 w-12 rounded-xl border text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                      on
                        ? 'border-accent-500 bg-accent-50 text-primary'
                        : 'border-line bg-surface text-ink-muted hover:bg-surface-muted',
                    )}
                  >
                    {d.short}
                  </button>
                );
              })}
            </div>
            {errors.weekdays && <p className="mt-1.5 text-xs text-danger">{errors.weekdays}</p>}
          </div>
        )}
        {form.repeatKind === 'once' && (
          <p className="mt-2 text-xs text-ink-muted">The event happens on this date only.</p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <EventEditorField label="Duration (minutes)" htmlFor="ee-duration">
          <Input
            id="ee-duration"
            type="number"
            inputMode="numeric"
            min={1}
            max={1440}
            value={form.duration}
            error={errors.duration}
            suffix={<span className="text-xs">min</span>}
            onChange={(e) => patch({ duration: e.target.value })}
          />
        </EventEditorField>
        <EventEditorField
          label="Post ahead (hours)"
          htmlFor="ee-ahead"
          hint="How long before the start the bot posts the announcement."
        >
          <Input
            id="ee-ahead"
            type="number"
            inputMode="numeric"
            min={0}
            max={168}
            value={form.postAhead}
            error={errors.postAhead}
            suffix={<span className="text-xs">h</span>}
            onChange={(e) => patch({ postAhead: e.target.value })}
          />
        </EventEditorField>
      </div>

      <EventEditorField label={`Reminders (${form.reminders.length}/${MAX_REMINDERS})`} htmlFor="ee-reminder">
        <div className="mb-3 flex flex-wrap gap-2" aria-live="polite">
          {sorted.length === 0 && <span className="text-sm text-ink-muted">No reminders.</span>}
          {sorted.map((m) => (
            <span key={m} className="chip h-8 gap-1.5 bg-accent-50 pl-3 pr-1.5 text-[13px] text-primary">
              {reminderText(m)}
              <button
                type="button"
                aria-label={`Remove reminder ${reminderText(m)}`}
                onClick={() => patch({ reminders: form.reminders.filter((x) => x !== m) })}
                className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-accent-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex max-w-sm items-start gap-2">
          <Input
            id="ee-reminder"
            type="number"
            inputMode="numeric"
            min={0}
            max={1440}
            value={draft}
            placeholder="Minutes before, 0 = at start"
            disabled={full}
            error={draftError ?? undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              setDraftError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button variant="outline" icon={Plus} onClick={add} disabled={full || draft.trim() === ''}>
            Add
          </Button>
        </div>
        {full && (
          <p className="mt-1.5 text-xs text-ink-muted">
            You reached the limit of {MAX_REMINDERS} reminders. Remove one to add another.
          </p>
        )}
      </EventEditorField>
    </div>
  );
}
export default EventEditorStepSchedule;
