/**
 * Settings → AI (/settings/ai, Admins only): the model, the effort, the monthly budget and the hourly limit of each AI
 * feature that is on. A value saved here wins over the environment, field by field; the features read it within 30
 * seconds. The rules (the models, the efforts of a model, the ranges) are the server's: its answer says what to fix.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChartColumn, RotateCcw, Sparkles } from 'lucide-react';
import type { AiFeatureSettingsView, AiModelView } from '@api/admin';
import { useSaveAiSettings } from '@admin/api/mutations';
import { useAiSettings } from '@admin/api/queries';
import { errorText, PageError } from '@admin/layout/PageState';
import { FEATURE_LABEL, fmtUsd } from '@admin/lib/ai';
import { feedback } from '@admin/store/ui';
import { ApiError } from '@shared/api/client';
import { fmtDateTime } from '@shared/lib/format';
import { EmptyState, Input, PageHeader, Select, Skeleton } from '@shared/ui';
import {
  bodyOf,
  creditsLine,
  effortsFor,
  estimate,
  formOf,
  isDirty,
  reconcile,
  settingsKey,
  withModel,
  type AiField,
  type AiForm,
} from './AiSettingsModel';

export default function AiSettingsPage() {
  const query = useAiSettings();
  // The feature just saved: the message stays until its form is edited again.
  const [savedFeature, setSavedFeature] = useState<string | null>(null);
  return (
    <div>
      <PageHeader
        title="AI settings"
        breadcrumb={[{ label: 'Settings', to: '/settings' }, { label: 'AI' }]}
        actions={
          <Link to="/ai-usage" className="btn-outline">
            <ChartColumn className="h-4 w-4" aria-hidden />
            AI usage
          </Link>
        }
        subtitle="The model, the effort, the monthly budget and the hourly limit of each AI feature. A value saved here wins over the environment."
      />
      {query.data?.credits && (
        <p className="mb-4 text-sm text-ink-muted">{creditsLine(query.data.credits)}</p>
      )}
      {query.isPending ? (
        <div aria-busy="true">
          <Skeleton className="h-80 w-full" />
        </div>
      ) : query.isError ? (
        <PageError error={query.error} retry={() => void query.refetch()} />
      ) : query.data.features.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Sparkles}
            title="No AI feature is on."
            text="Turn on translate or writing in the configuration of the bot."
          />
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-2">
          {query.data.features.map((view) => (
            <FeatureForm
              key={view.feature}
              view={view}
              models={query.data.models}
              saved={savedFeature === view.feature}
              onSaved={() => setSavedFeature(view.feature)}
              onEdited={() => setSavedFeature(null)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const NOUN: Record<AiField, string> = {
  model: 'model',
  effort: 'effort',
  monthlyBudgetUsd: 'budget',
  userLimitPerHour: 'hourly limit',
};

function FeatureForm({
  view,
  models,
  saved,
  onSaved,
  onEdited,
}: {
  view: AiFeatureSettingsView;
  models: AiModelView[];
  saved: boolean;
  onSaved: () => void;
  onEdited: () => void;
}) {
  const save = useSaveAiSettings();
  const [form, setForm] = useState<AiForm>(() => formOf(view));
  // The settings change under the form (a save here, or in another tab): it follows them unless it has unsaved edits.
  const [base, setBase] = useState(view);
  if (settingsKey(base) !== settingsKey(view)) {
    setForm(reconcile(base, view, form));
    setBase(view);
  }
  const [fields, setFields] = useState<Record<string, string>>({});
  // The message of a save, announced where it appears: a refusal (422) or any other failure.
  const [problem, setProblem] = useState<string | null>(null);
  const model = models.find((m) => m.id === form.model.value);
  const cost = estimate(view, models, form.model.value);
  const label = FEATURE_LABEL[view.feature];
  const titleId = `ai-${view.feature}`;
  const dirty = isDirty(view, form);
  const envText: Record<AiField, string> = {
    model: models.find((m) => m.id === view.model.env)?.name ?? view.model.env,
    effort: view.effort.env,
    monthlyBudgetUsd: fmtUsd(view.monthlyBudgetUsd.env),
    userLimitPerHour: `${view.userLimitPerHour.env} an hour`,
  };
  const edit = (change: (f: AiForm) => AiForm) => {
    setForm(change);
    setProblem(null);
    onEdited();
  };
  const set = (key: AiField, value: string) => edit((f) => ({ ...f, [key]: { value, env: false } }));
  const reset = (key: AiField) =>
    edit((f) =>
      key === 'model'
        ? withModel(f, models, view.model.env, true, view)
        : { ...f, [key]: { value: String(view[key].env), env: true } },
    );
  const submit = () => {
    setProblem(null);
    save.mutate(bodyOf(view.feature, form), {
      onSuccess: () => {
        setFields({});
        feedback('AI settings saved', `${label} uses them within 30 seconds.`);
        onSaved();
      },
      onError: (err) => {
        // A field out of shape (400) under the field; a rule of the bot (422) in the alert of the form.
        setFields(err instanceof ApiError && err.fields ? err.fields : {});
        setProblem(errorText(err));
      },
    });
  };
  const source = (key: AiField) =>
    form[key].env ? (
      <p className="mt-1.5 text-xs text-ink-muted">From the environment.</p>
    ) : (
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-ink-muted">
        Saved in the panel.
        <button type="button" className="btn-ghost btn-sm" onClick={() => reset(key)}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          Reset the {NOUN[key]} to the environment ({envText[key]})
        </button>
      </p>
    );

  return (
    <section className="card space-y-5 p-5" aria-labelledby={titleId}>
      <div>
        <h2 id={titleId} className="font-display text-base font-semibold text-ink">
          {label}
        </h2>
        {view.updatedBy && view.updatedAt && (
          <p className="text-xs text-ink-muted">
            Last saved by {view.updatedBy.name}, {fmtDateTime(view.updatedAt)}.
          </p>
        )}
      </div>
      <div>
        <Select
          label="Model"
          value={form.model.value}
          error={fields.model}
          onChange={(e) => edit((f) => withModel(f, models, e.target.value, false, view))}
          options={models.map((m) => ({
            value: m.id,
            label: `${m.name} · $${m.prices.input} in, $${m.prices.output} out per million tokens`,
          }))}
        />
        {source('model')}
      </div>
      <div>
        <Select
          label="Effort"
          value={form.effort.value}
          error={fields.effort}
          hint="More effort: more thinking, better answers to hard requests, more cost and time."
          onChange={(e) => set('effort', e.target.value)}
          options={effortsFor(view, model).map((e) => ({
            value: e,
            label: e === model?.defaultEffort ? `${e} (default of the model)` : e,
          }))}
        />
        {source('effort')}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Input
            label="Monthly budget (USD)"
            type="number"
            inputMode="decimal"
            min={0.01}
            max={1000}
            step={0.01}
            value={form.monthlyBudgetUsd.value}
            error={fields.monthlyBudgetUsd}
            onChange={(e) => set('monthlyBudgetUsd', e.target.value)}
          />
          {source('monthlyBudgetUsd')}
        </div>
        <div>
          <Input
            label="Requests per person per hour"
            type="number"
            inputMode="numeric"
            min={1}
            max={1000}
            step={1}
            value={form.userLimitPerHour.value}
            error={fields.userLimitPerHour}
            onChange={(e) => set('userLimitPerHour', e.target.value)}
          />
          {source('userLimitPerHour')}
        </div>
      </div>
      <div className="rounded-xl bg-surface-muted px-3 py-2 text-[13px] text-ink">
        <p>
          This month: {fmtUsd(view.month.spentUsd)} of {fmtUsd(view.monthlyBudgetUsd.value)},{' '}
          {view.month.answered} requests answered.
        </p>
        {cost && (
          <p className="mt-1 text-ink-muted">
            {cost.from === 'month'
              ? `A typical request costs ${fmtUsd(cost.usd)} (average of this month).`
              : `A typical request costs about ${fmtUsd(cost.usd)} with ${model?.name ?? form.model.value} (estimate from the prices).`}
          </p>
        )}
      </div>
      {problem && (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {problem}
        </p>
      )}
      <p role="status" className="text-sm text-ink-muted empty:hidden">
        {saved ? `Saved. ${label} uses the new settings within 30 seconds.` : null}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          className="btn-ghost"
          disabled={!dirty}
          onClick={() => {
            setForm(formOf(view));
            setFields({});
            setProblem(null);
          }}
        >
          Discard changes
        </button>
        <button type="button" className="btn-primary" disabled={!dirty || save.isPending} onClick={submit}>
          Save
        </button>
      </div>
    </section>
  );
}
