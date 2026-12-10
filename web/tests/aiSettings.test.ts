import { describe, expect, it } from 'vitest';
import type { AiFeatureSettingsView, AiModelView } from '@api/admin';
import { fmtUsd } from '@admin/lib/ai';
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
} from '@admin/pages/settings/AiSettingsModel';

const haiku: AiModelView = {
  id: 'claude-haiku-5-5',
  name: 'Claude Haiku 5.5',
  prices: { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  defaultEffort: 'medium',
  serverFallback: false,
};
const sonnet: AiModelView = {
  ...haiku,
  id: 'claude-sonnet-5-5',
  name: 'Claude Sonnet 5.5',
  prices: { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  defaultEffort: 'high',
  serverFallback: true,
};
const models = [haiku, sonnet];
const view: AiFeatureSettingsView = {
  feature: 'translate',
  model: { value: 'claude-haiku-5-5', env: 'claude-haiku-5-5', saved: null },
  effort: { value: 'low', env: 'low', saved: null },
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  monthlyBudgetUsd: { value: 35.5, env: 20, saved: 35.5 },
  userLimitPerHour: { value: 30, env: 30, saved: null },
  typicalTokens: { input: 700, output: 300 },
  month: { spentUsd: 0.42, answered: 2, avgCostUsd: 0.00019 },
  updatedBy: null,
  updatedAt: null,
};

describe('the form of Settings → AI', () => {
  it('starts from the saved values and the environment, and sends null for the environment', () => {
    const form = formOf(view);
    expect(form).toEqual({
      model: { value: 'claude-haiku-5-5', env: true },
      effort: { value: 'low', env: true },
      monthlyBudgetUsd: { value: '35.5', env: false },
      userLimitPerHour: { value: '30', env: true },
    });
    expect(bodyOf('translate', form)).toEqual({
      feature: 'translate',
      model: null,
      effort: null,
      monthlyBudgetUsd: 35.5,
      userLimitPerHour: null,
    });
    expect(isDirty(view, form)).toBe(false);
    const changed = withModel(form, models, 'claude-sonnet-5-5', false);
    expect(bodyOf('translate', changed).model).toBe('claude-sonnet-5-5');
    expect(isDirty(view, changed)).toBe(true);
  });

  it('keeps the effort a new model accepts, else takes the default of the model', () => {
    const small: AiModelView = { ...sonnet, efforts: ['medium', 'high'] };
    expect(withModel(formOf(view), [haiku, small], 'claude-sonnet-5-5', false).effort).toEqual({
      value: 'high',
      env: false,
    });
    expect(withModel(formOf(view), models, 'claude-sonnet-5-5', false).effort).toEqual({
      value: 'low',
      env: true,
    });
  });

  it('offers only the efforts of the model that the feature accepts', () => {
    const translate: AiFeatureSettingsView = { ...view, efforts: ['low', 'medium', 'high'] };
    expect(effortsFor(translate, sonnet)).toEqual(['low', 'medium', 'high']);
    expect(effortsFor(view, sonnet)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(effortsFor(translate, { ...sonnet, efforts: ['medium', 'xhigh', 'max'] })).toEqual(['medium']);
    // An effort outside the list of the feature does not stay: the default of the model, or the first allowed.
    const high = { ...formOf(view), effort: { value: 'max', env: false } };
    expect(withModel(high, models, 'claude-sonnet-5-5', false, translate).effort).toEqual({
      value: 'high',
      env: false,
    });
  });

  it('estimates a typical request from the month, or from the prices of another model', () => {
    expect(estimate(view, models, 'claude-haiku-5-5')).toEqual({ usd: 0.00019, from: 'month' });
    // 700 input at $2 and 300 output at $10 per million tokens.
    expect(estimate(view, models, 'claude-sonnet-5-5')).toEqual({
      usd: expect.closeTo(0.0044, 10),
      from: 'prices',
    });
    const empty = { ...view, month: { ...view.month, avgCostUsd: null } };
    expect(estimate(empty, models, 'claude-haiku-5-5')).toEqual({
      usd: expect.closeTo(0.00022, 10),
      from: 'prices',
    });
    expect(estimate(view, models, 'claude-unknown')).toBeNull();
  });

  it('writes dollars to the cent, and small amounts with two significant digits', () => {
    expect([0, 20, 1234.5, 0.42, 0.042, 0.0053, 0.00022, 0.00001].map(fmtUsd)).toEqual([
      '$0',
      '$20.00',
      '$1,234.50',
      '$0.42',
      '$0.042',
      '$0.0053',
      '$0.00022',
      '<$0.0001',
    ]);
  });
});

describe('the form when the settings change under it', () => {
  const busier = { ...view, month: { spentUsd: 3, answered: 9, avgCostUsd: 0.0004 } };
  const other = {
    ...view,
    model: { ...view.model, value: 'claude-sonnet-5-5', saved: 'claude-sonnet-5-5' },
    updatedAt: '2026-12-05T10:00:00.000Z',
  };

  it('is not rebuilt by a change of the month alone', () => {
    expect(settingsKey(busier)).toBe(settingsKey(view));
    expect(settingsKey(other)).not.toBe(settingsKey(view));
  });

  it('follows new settings when untouched, and keeps unsaved edits', () => {
    expect(reconcile(view, other, formOf(view))).toEqual(formOf(other));
    const edited = withModel(formOf(view), models, 'claude-sonnet-5-5', false);
    const typed = { ...edited, userLimitPerHour: { value: '12', env: false } };
    expect(reconcile(view, other, typed)).toBe(typed);
  });
});

describe('creditsLine', () => {
  const at = '2026-12-06T09:00:00.000Z';
  it('gives the balance, what is not sent yet and the last sync', () => {
    expect(creditsLine({ balance: 35, reserved: 0, unsent: 2, syncedAt: at })).toMatch(
      /^Credits: 35 \(2 not sent yet\), last sync .+\.$/,
    );
  });
  it('leaves out the unsent part when there is none, and says so when it never synced', () => {
    expect(creditsLine({ balance: 35, reserved: 0, unsent: 0, syncedAt: null })).toBe(
      'Credits: 35, not synced yet.',
    );
  });
  it('mentions the credits in use only when there are some', () => {
    expect(creditsLine({ balance: 35, reserved: 3, unsent: 0, syncedAt: null })).toBe(
      'Credits: 35 (3 in use), not synced yet.',
    );
  });
});
