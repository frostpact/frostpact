import { fmtDateTime } from '@shared/lib/format';
import type {
  AiCreditsView,
  AiEffort,
  AiFeature,
  AiFeatureSettingsView,
  AiModelView,
  AiSettingsBody,
} from '@api/admin';

/** A field of the form: its text, and whether it takes the value of the environment (sent as null). */
export interface FieldState {
  value: string;
  env: boolean;
}
export interface AiForm {
  model: FieldState;
  effort: FieldState;
  monthlyBudgetUsd: FieldState;
  userLimitPerHour: FieldState;
}
export type AiField = keyof AiForm;

const field = (s: { env: string | number; saved: string | number | null }): FieldState =>
  s.saved === null ? { value: String(s.env), env: true } : { value: String(s.saved), env: false };

export function formOf(view: AiFeatureSettingsView): AiForm {
  return {
    model: field(view.model),
    effort: field(view.effort),
    monthlyBudgetUsd: field(view.monthlyBudgetUsd),
    userLimitPerHour: field(view.userLimitPerHour),
  };
}

/** What the panel saves: null for a field that takes the value of the environment; the server checks the rest. */
export function bodyOf(feature: AiFeature, form: AiForm): AiSettingsBody {
  return {
    feature,
    model: form.model.env ? null : form.model.value,
    effort: form.effort.env ? null : (form.effort.value as AiEffort),
    monthlyBudgetUsd: form.monthlyBudgetUsd.env ? null : Number(form.monthlyBudgetUsd.value),
    userLimitPerHour: form.userLimitPerHour.env ? null : Number(form.userLimitPerHour.value),
  };
}

export const isDirty = (view: AiFeatureSettingsView, form: AiForm): boolean =>
  JSON.stringify(bodyOf(view.feature, form)) !== JSON.stringify(bodyOf(view.feature, formOf(view)));

/** The efforts to offer with a model: the ones it has that the feature accepts. */
export const effortsFor = (view: AiFeatureSettingsView, model: AiModelView | undefined): AiEffort[] =>
  (model?.efforts ?? []).filter((e) => view.efforts.includes(e));

/** Another model: the effort stays when the model and the feature accept it, else the default of the model or the first one allowed. */
export function withModel(
  form: AiForm,
  models: readonly AiModelView[],
  modelId: string,
  env: boolean,
  feature?: AiFeatureSettingsView,
): AiForm {
  const model = models.find((m) => m.id === modelId);
  if (model === undefined) return { ...form, model: { value: modelId, env } };
  const allowed = feature ? effortsFor(feature, model) : model.efforts;
  if ((allowed as string[]).includes(form.effort.value)) return { ...form, model: { value: modelId, env } };
  const next = allowed.includes(model.defaultEffort)
    ? model.defaultEffort
    : (allowed[0] ?? model.defaultEffort);
  return { ...form, model: { value: modelId, env }, effort: { value: next, env: false } };
}

/** A typical request: the average of the month while the form keeps the model in use, else from the prices. */
export function estimate(
  view: AiFeatureSettingsView,
  models: readonly AiModelView[],
  modelId: string,
): { usd: number; from: 'month' | 'prices' } | null {
  if (modelId === view.model.value && view.month.avgCostUsd !== null) {
    return { usd: view.month.avgCostUsd, from: 'month' };
  }
  const model = models.find((m) => m.id === modelId);
  if (!model) return null;
  const { input, output } = view.typicalTokens;
  return { usd: (input * model.prices.input + output * model.prices.output) / 1_000_000, from: 'prices' };
}

/** What the form depends on: the settings, not the usage of the month (that changes with every request). */
export const settingsKey = (view: AiFeatureSettingsView): string =>
  JSON.stringify([view.model, view.effort, view.monthlyBudgetUsd, view.userLimitPerHour, view.updatedAt]);

/**
 * The form after the settings changed under it (another save, another tab): untouched, it follows the new settings;
 * with unsaved edits, it keeps them.
 */
export const reconcile = (
  before: AiFeatureSettingsView,
  after: AiFeatureSettingsView,
  form: AiForm,
): AiForm => (isDirty(before, form) ? form : formOf(after));

/** "Credits: 35 (2 not sent yet), last sync 6 Dec 2026, 09:00." For the line of Settings → AI when the credits are on. */
export function creditsLine(credits: AiCreditsView): string {
  const notes = [
    credits.reserved > 0 ? `${credits.reserved} in use` : null,
    credits.unsent > 0 ? `${credits.unsent} not sent yet` : null,
  ].filter((n) => n !== null);
  const sync = credits.syncedAt === null ? 'not synced yet' : `last sync ${fmtDateTime(credits.syncedAt)}`;
  return `Credits: ${credits.balance}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}, ${sync}.`;
}
