import { Plus, X } from 'lucide-react';
import type { Alliance } from '@api/admin';
import { Button, Input, Switch } from '@shared/ui';
import { LEGION, MAX_OPTIONS, YNM } from './EventEditorModel';
import EventEditorField from './EventEditorField';
import type { StepProps } from './EventEditorStepEvent';

export function EventEditorStepAnswers({
  form,
  patch,
  errors,
  isEdit,
  alliance,
  channel,
}: StepProps & { alliance: Alliance | undefined; channel: string }) {
  const setOption = (i: number, v: string) =>
    patch({ options: form.options.map((o, j) => (j === i ? v : o)) });
  const roleName = alliance ? `@${alliance.tag}` : 'the member role of every alliance';
  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-line p-4">
        <Switch
          checked={form.mentionRole}
          onChange={(v) => patch({ mentionRole: v })}
          label="Mention the alliance role"
          description={`The reminders ping ${roleName}.`}
        />
      </div>

      <EventEditorField
        label={`Answer options (${form.options.length}/${MAX_OPTIONS})`}
        hint={
          isEdit
            ? 'An announcement already posted keeps its buttons: new answers start with the next announcement.'
            : 'Members answer with one button each. Leave the list empty to post the event without buttons.'
        }
      >
        <ul className="space-y-2">
          {form.options.map((o, i) => (
            <li key={i} className="flex items-start gap-2">
              <Input
                value={o}
                aria-label={`Answer ${i + 1}`}
                maxLength={120}
                placeholder={`Answer ${i + 1}`}
                onChange={(e) => setOption(i, e.target.value)}
              />
              <button
                type="button"
                aria-label={`Remove answer ${i + 1}`}
                onClick={() => patch({ options: form.options.filter((_, j) => j !== i) })}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line text-ink-muted transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
        {errors.options && <p className="mt-1.5 text-xs text-danger">{errors.options}</p>}
        {form.options.length === 0 && (
          <p className="mt-1 rounded-xl bg-surface-muted px-3 py-2 text-sm text-ink-muted">
            No answer buttons: the post is informational only.
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            icon={Plus}
            disabled={form.options.length >= MAX_OPTIONS}
            onClick={() => patch({ options: [...form.options, ''] })}
          >
            Add answer
          </Button>
          <Button variant="ghost" size="sm" onClick={() => patch({ options: [...YNM] })}>
            Yes / No / Maybe
          </Button>
          <Button variant="ghost" size="sm" onClick={() => patch({ options: [...LEGION] })}>
            Legion 1 / Legion 2 / Unavailable
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={form.options.length === 0}
            onClick={() => patch({ options: [] })}
          >
            No buttons
          </Button>
        </div>
        {form.options.length >= MAX_OPTIONS && (
          <p className="mt-2 text-xs text-ink-muted">You reached the limit of {MAX_OPTIONS} answers.</p>
        )}
      </EventEditorField>

      <EventEditorField label="Channel" htmlFor="ee-channel" hint="The bot picks the channel.">
        <Input id="ee-channel" value={channel} readOnly disabled />
      </EventEditorField>
    </div>
  );
}
export default EventEditorStepAnswers;
