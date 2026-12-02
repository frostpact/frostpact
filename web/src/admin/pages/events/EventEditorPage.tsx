/**
 * /events/new and /events/:id/edit: every field of an event, in three steps, with
 * a live preview of what the bot posts. An edit keeps the alliance; an announcement already posted is drawn again at
 * once and keeps its buttons; when the schedule moves, the event page offers to cancel the announcement kept.
 */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CalendarX2, Check, Lock, ShieldAlert } from 'lucide-react';
import type { Verdict } from '@api/core';
import type { AllianceEvent, EventPresetView, Occurrence } from '@api/admin';
import { actionFailed, actionFeedback, useCreateEvent, useUpdateEvent } from '@admin/api/mutations';
import { useEvent, useEventPresets } from '@admin/api/queries';
import { PermissionHint } from '@admin/domain';
import { errorText, PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { ApiError } from '@shared/api/client';
import { fmtDateTime } from '@shared/lib/format';
import { Button, EmptyState, PageHeader, Skeleton, Stepper } from '@shared/ui';
import type { EventPageState } from './EventPage';
import {
  applyPreset,
  channelFor,
  createBody,
  firstFutureStart,
  formFromEvent,
  newForm,
  stepOfErrors,
  toAnchor,
  updateBody,
  validate,
  type EditorForm,
} from './EventEditorModel';
import EventEditorPreview from './EventEditorPreview';
import EventEditorStepAnswers from './EventEditorStepAnswers';
import EventEditorStepEvent from './EventEditorStepEvent';
import EventEditorStepSchedule from './EventEditorStepSchedule';

const STEPS = [
  { key: 'event', label: 'Event' },
  { key: 'schedule', label: 'Schedule' },
  { key: 'answers', label: 'Answers' },
];
const LIVE_ERRORS = ['date'];

const loading = (
  <div className="space-y-5" aria-busy="true">
    <Skeleton className="h-10 w-64" />
    <Skeleton className="h-96 w-full" />
  </div>
);

export default function EventEditorPage() {
  const { id } = useParams();
  return id === undefined ? <NewEvent /> : <EditEvent id={id} />;
}

function NewEvent() {
  const presets = useEventPresets();
  const { me, admin, alliances } = useScope();
  if (presets.isPending) return loading;
  if (presets.isError) {
    return (
      <div className="card">
        <PageError error={presets.error} retry={() => void presets.refetch()} />
      </div>
    );
  }
  const active = alliances.filter((a) => a.status === 'active');
  const defaultAlliance = (admin ? active[0]?.id : me.alliance?.id) ?? '';
  return (
    <Editor
      event={null}
      nextStart={null}
      upcoming={[]}
      presets={presets.data}
      defaultAlliance={defaultAlliance}
      manage={null}
    />
  );
}

function EditEvent({ id }: { id: string }) {
  const query = useEvent(id);
  if (query.isPending) return loading;
  if (query.isError) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    const back = (
      <Link to="/events" className="btn-outline">
        Back to events
      </Link>
    );
    if (status === 404 || status === 400) {
      return (
        <EmptyState
          icon={CalendarX2}
          title="Event not found."
          text="It may have been deleted."
          action={back}
        />
      );
    }
    if (status === 403)
      return <EmptyState icon={Lock} title="This belongs to another alliance." action={back} />;
    return (
      <div className="card">
        <PageError error={query.error} retry={() => void query.refetch()} />
      </div>
    );
  }
  const detail = query.data;
  return (
    <Editor
      key={detail.event.id}
      event={detail.event}
      nextStart={firstFutureStart(detail.upcoming, new Date())}
      upcoming={detail.upcoming}
      presets={[]}
      defaultAlliance={detail.event.allianceId ?? ''}
      manage={detail.manage}
    />
  );
}

function Editor({
  event,
  nextStart,
  upcoming,
  presets,
  defaultAlliance,
  manage,
}: {
  event: AllianceEvent | null;
  nextStart: string | null;
  upcoming: Occurrence[];
  presets: EventPresetView[];
  defaultAlliance: string;
  manage: Verdict | null;
}) {
  const navigate = useNavigate();
  const { me, admin, alliances } = useScope();
  const create = useCreateEvent();
  const update = useUpdateEvent();
  const isEdit = event !== null;
  const selectable = useMemo(() => alliances.filter((a) => a.status === 'active'), [alliances]);
  // The form as it was opened, frozen: a refetch (the stream, the focus) must not change what "moved" compares with.
  const [original] = useState(() => (event ? formFromEvent(event, nextStart) : null));
  // A new event starts from the first event of the catalog (the custom ones come first in the list).
  const [form, setForm] = useState<EditorForm>(
    () =>
      original ?? newForm(presets.find((p) => p.key !== null) ?? presets[0] ?? blankPreset, defaultAlliance),
  );
  const [step, setStep] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const alliance = alliances.find((a) => a.id === form.allianceId);
  const channel = event ? `#${event.channelName}` : channelFor(alliance);
  const patch = (p: Partial<EditorForm>) => {
    setServerError(null);
    setForm((f) => ({ ...f, ...p }));
  };
  const errors = validate(form);
  const shownErrors: Record<string, string> = Object.fromEntries(
    Object.entries(errors).filter(([k]) => showErrors || LIVE_ERRORS.includes(k)),
  );
  const verdict: Verdict =
    manage ?? (form.allianceId === '' ? me.capabilities.manageStateEvents : { ok: true });
  const saving = create.isPending || update.isPending;

  const onPreset = (p: EventPresetView) => setForm((f) => applyPreset(f, p, defaultAlliance));
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(event ? to('/events/:id', { id: event.id }) : '/events');
  };
  const firstBadStep = (upTo: number) => {
    for (let s = 0; s < upTo; s++) if (stepOfErrors(errors, s)) return s;
    return -1;
  };
  const goTo = (i: number) => {
    if (i <= step) {
      setStep(i);
      return;
    }
    const bad = firstBadStep(i);
    if (bad >= 0) {
      setShowErrors(true);
      setStep(bad);
      return;
    }
    setStep(i);
  };

  const failed = (err: unknown) => {
    setServerError(errorText(err));
    actionFailed(err);
  };
  const save = () => {
    if (!verdict.ok) return;
    const bad = firstBadStep(STEPS.length);
    if (bad >= 0) {
      setShowErrors(true);
      setStep(bad);
      return;
    }
    const name = form.name.trim();
    if (event && original) {
      update.mutate(
        { id: event.id, body: updateBody(form, original) },
        {
          onSuccess: (result) => {
            actionFeedback('Event updated', `${name} was saved.`, result);
            const state: EventPageState = { announcedKept: result.announcedKept };
            navigate(to('/events/:id', { id: event.id }), { state });
          },
          onError: failed,
        },
      );
      return;
    }
    const at = toAnchor(form.date, form.time);
    create.mutate(createBody(form), {
      onSuccess: (result) => {
        actionFeedback('Event created', at ? `${name} starts on ${fmtDateTime(at)}.` : name, result);
        navigate(to('/events/:id', { id: result.event.id }));
      },
      onError: failed,
    });
  };

  const last = step === STEPS.length - 1;
  const stepProps = { form, patch, errors: shownErrors, isEdit };
  const errorCount = Object.keys(errors).length;

  return (
    <div>
      <PageHeader
        title={isEdit ? 'Edit event' : 'New event'}
        subtitle={
          isEdit
            ? `${event.emoji} ${event.name}`
            : 'Set up an event in three steps. The preview shows what the bot will post.'
        }
        breadcrumb={[
          { label: 'Events', to: '/events' },
          ...(isEdit ? [{ label: event.name, to: to('/events/:id', { id: event.id }) }] : []),
          { label: isEdit ? 'Edit' : 'New event' },
        ]}
      />

      {!verdict.ok && (
        <div
          className="mb-4 flex items-start gap-3 rounded-2xl border border-danger/40 bg-danger/10 p-3.5 text-sm text-ink"
          role="alert"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
          <p>{verdict.reason} Save is disabled.</p>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <div className="card p-4 sm:p-6">
          <Stepper steps={STEPS} current={step} onStep={goTo} className="mb-6" />
          <h2 className="mb-4 font-display text-lg font-semibold text-primary">
            {step === 0
              ? 'Which event is it?'
              : step === 1
                ? 'When does it happen?'
                : 'How do members answer?'}
          </h2>

          {step === 0 && (
            <EventEditorStepEvent
              {...stepProps}
              presets={presets}
              stateVerdict={me.capabilities.manageStateEvents}
              admin={admin}
              alliances={selectable}
              alliance={alliance}
              onPreset={onPreset}
            />
          )}
          {step === 1 && <EventEditorStepSchedule {...stepProps} />}
          {step === 2 && <EventEditorStepAnswers {...stepProps} alliance={alliance} channel={channel} />}

          {showErrors && errorCount > 0 && last && (
            <p className="mt-5 text-sm text-danger" role="alert">
              Fix {errorCount} {errorCount === 1 ? 'field' : 'fields'} before saving.
            </p>
          )}
          {serverError && (
            <p className="mt-5 text-sm text-danger" role="alert">
              {serverError}
            </p>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <Button variant="ghost" onClick={goBack}>
              Cancel
            </Button>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {step > 0 && (
                <Button variant="outline" icon={ArrowLeft} onClick={() => setStep(step - 1)}>
                  Back
                </Button>
              )}
              {!last && (
                <Button onClick={() => goTo(step + 1)}>
                  Next
                  <ArrowRight className="h-4 w-4" />
                </Button>
              )}
              {last && (
                <PermissionHint verdict={verdict}>
                  <Button icon={Check} onClick={save} disabled={!verdict.ok} loading={saving}>
                    {isEdit ? 'Save changes' : 'Create event'}
                  </Button>
                </PermissionHint>
              )}
            </div>
          </div>
        </div>

        <div className="lg:sticky lg:top-4">
          <EventEditorPreview form={form} alliance={alliance} channel={channel} upcoming={upcoming} />
        </div>
      </div>
    </div>
  );
}

/** Before the catalog: a custom event of the alliance (the bot's defaults, customPreset). */
const blankPreset: EventPresetView = {
  key: null,
  name: 'Custom event',
  emoji: '📅',
  description: '',
  scope: 'alliance',
  recurrence: { kind: 'once' },
  durationMinutes: 30,
  reminderOffsets: [30, 10, 0],
  postAheadHours: 24,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
};
