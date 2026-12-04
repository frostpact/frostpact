import type { AiEffort, AiFeature, AiFeatureSettingsView, AiModelView, AiSettingsBody } from '@api/admin';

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

/** Another model: the effort stays when the model accepts it, else it becomes the default of the model. */
export function withModel(
  form: AiForm,
  models: readonly AiModelView[],
  modelId: string,
  env: boolean,
): AiForm {
  const model = models.find((m) => m.id === modelId);
  const keep = model === undefined || (model.efforts as string[]).includes(form.effort.value);
  return {
    ...form,
    model: { value: modelId, env },
    effort: keep || model === undefined ? form.effort : { value: model.defaultEffort, env: false },
  };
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
