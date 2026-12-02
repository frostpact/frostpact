import { Check } from 'lucide-react';
import clsx from 'clsx';
import type { Verdict } from '@api/core';
import type { Alliance, EventPresetView } from '@api/admin';
import { PermissionHint } from '@admin/domain';
import { Input, Select } from '@shared/ui';
import { EMOJI_SUGGESTIONS, MAX_NAME, presetId, type EditorForm } from './EventEditorModel';
import EventEditorField from './EventEditorField';

export interface StepProps {
  form: EditorForm;
  patch: (p: Partial<EditorForm>) => void;
  errors: Record<string, string>;
  isEdit: boolean;
}

const hintOf = (p: EventPresetView) =>
  p.key === null ? 'Start from scratch' : p.scope === 'state' ? 'Admin only · whole state' : p.description;

export function EventEditorStepEvent({
  form,
  patch,
  errors,
  isEdit,
  presets,
  stateVerdict,
  admin,
  alliances,
  alliance,
  onPreset,
}: StepProps & {
  presets: EventPresetView[];
  stateVerdict: Verdict;
  admin: boolean;
  alliances: Alliance[];
  alliance: Alliance | undefined;
  onPreset: (p: EventPresetView) => void;
}) {
  return (
    <div className="space-y-6">
      {!isEdit && (
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-ink">Start from a preset</legend>
          <p className="mb-3 text-xs text-ink-muted">
            A preset fills the name, emoji, repeats and answers. You can change everything afterwards.
          </p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {presets.map((p) => {
              const id = presetId(p);
              const active = form.presetId === id;
              const card = (
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onPreset(p)}
                  className={clsx(
                    'relative flex w-full flex-col items-start gap-1 rounded-2xl border p-3 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                    active
                      ? 'border-accent-500 bg-accent-50 shadow-card'
                      : 'border-line bg-surface hover:border-line-strong hover:bg-surface-muted',
                  )}
                >
                  <span className="text-2xl leading-none" aria-hidden>
                    {p.emoji}
                  </span>
                  <span className="text-[13px] font-semibold leading-tight text-ink">{p.name}</span>
                  <span className="text-[11px] text-ink-muted">{hintOf(p)}</span>
                  {active && (
                    <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-primary">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                </button>
              );
              return p.scope === 'state' ? (
                <div key={id} className="flex [&>span]:flex [&>span]:w-full [&_[inert]]:w-full">
                  <PermissionHint verdict={stateVerdict}>{card}</PermissionHint>
                </div>
              ) : (
                <div key={id} className="flex">
                  {card}
                </div>
              );
            })}
          </div>
        </fieldset>
      )}

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,180px)]">
        <EventEditorField label="Name" htmlFor="ee-name" hint={`${form.name.trim().length}/${MAX_NAME}`}>
          <Input
            id="ee-name"
            value={form.name}
            maxLength={MAX_NAME}
            placeholder="Bear Trap 1"
            error={errors.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </EventEditorField>
        <EventEditorField label="Emoji" htmlFor="ee-emoji">
          <Input
            id="ee-emoji"
            value={form.emoji}
            maxLength={16}
            placeholder="🐻"
            error={errors.emoji}
            onChange={(e) => patch({ emoji: e.target.value })}
          />
        </EventEditorField>
      </div>
      <div className="-mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Emoji suggestions">
        {EMOJI_SUGGESTIONS.map((em) => (
          <button
            key={em}
            type="button"
            onClick={() => patch({ emoji: em })}
            aria-label={`Use ${em}`}
            aria-pressed={form.emoji === em}
            className={clsx(
              'flex h-9 w-9 items-center justify-center rounded-xl border text-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
              form.emoji === em
                ? 'border-accent-500 bg-accent-50'
                : 'border-line bg-surface hover:bg-surface-muted',
            )}
          >
            {em}
          </button>
        ))}
      </div>

      {isEdit ? (
        <EventEditorField label="Alliance" htmlFor="ee-alliance" hint="An event stays in its alliance.">
          <Input
            id="ee-alliance"
            value={alliance ? `[${alliance.tag}] ${alliance.name}` : 'Whole state'}
            readOnly
            disabled
          />
        </EventEditorField>
      ) : admin ? (
        <EventEditorField
          label="Alliance"
          htmlFor="ee-alliance"
          hint={
            form.allianceId === ''
              ? 'A state event is posted for the whole state and only Admins manage it.'
              : undefined
          }
        >
          <Select
            id="ee-alliance"
            value={form.allianceId}
            onChange={(e) => patch({ allianceId: e.target.value })}
            options={[
              ...alliances.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` })),
              { value: '', label: 'Whole state' },
            ]}
          />
        </EventEditorField>
      ) : (
        <EventEditorField label="Alliance" htmlFor="ee-alliance" hint="Fixed to your alliance.">
          <Input
            id="ee-alliance"
            value={alliance ? `[${alliance.tag}] ${alliance.name}` : ''}
            readOnly
            disabled
          />
        </EventEditorField>
      )}
    </div>
  );
}
export default EventEditorStepEvent;
