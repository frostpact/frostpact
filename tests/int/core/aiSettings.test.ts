import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { EFFORTS, modelInfo, type AiModel } from '../../../src/core/ai/models.ts';
import { AI_SETTINGS_CACHE_MS } from '../../../src/core/ai/settings.ts';
import { aiSettings, auditLog } from '../../../src/core/db/schema.ts';
import { AI_ADMIN, AI_R5, aiEnv, TRANSLATE_TEST_DEFAULTS } from '../helpers/aiEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const ENV = {
  feature: 'translate',
  model: 'claude-haiku-5-5',
  effort: 'low',
  monthlyBudgetUsd: 20,
  userLimitPerHour: 30,
} as const;
const NONE = { model: null, effort: null, monthlyBudgetUsd: null, userLimitPerHour: null };

describe('AiSettings', () => {
  it('gives the values of the environment while the panel has saved none', async () => {
    const { settings } = aiEnv(db);
    expect(settings.features()).toEqual(['translate']);
    expect(await settings.get('translate')).toEqual(ENV);
    expect(await settings.saved('translate')).toBeNull();
  });

  it('takes a value saved in the panel field by field; null goes back to the environment', async () => {
    const { settings } = aiEnv(db);
    await settings.update(AI_ADMIN, 'translate', {
      ...NONE,
      model: 'claude-sonnet-5-5',
      monthlyBudgetUsd: 35.5,
    });
    expect(await settings.get('translate')).toEqual({
      ...ENV,
      model: 'claude-sonnet-5-5',
      monthlyBudgetUsd: 35.5,
    });
    expect(await settings.saved('translate')).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: null,
      monthlyBudgetUsd: 35.5,
      userLimitPerHour: null,
      updatedBy: AI_ADMIN.identityId,
    });
    await settings.update(AI_ADMIN, 'translate', { ...NONE, effort: 'high', userLimitPerHour: 5 });
    expect(await settings.get('translate')).toEqual({ ...ENV, effort: 'high', userLimitPerHour: 5 });
  });

  it('reads the database again after 30 seconds; a save from the panel counts at once', async () => {
    const { settings, clock } = aiEnv(db);
    expect((await settings.get('translate')).model).toBe('claude-haiku-5-5');
    // Another process saved: this one sees it when its cache expires.
    await db.insert(aiSettings).values({ feature: 'translate', model: 'claude-opus-5-5' });
    expect((await settings.get('translate')).model).toBe('claude-haiku-5-5');
    clock.now = new Date(clock.now.getTime() + AI_SETTINGS_CACHE_MS);
    expect((await settings.get('translate')).model).toBe('claude-opus-5-5');
    await settings.update(AI_ADMIN, 'translate', { ...NONE, model: 'claude-sonnet-5-5' });
    expect((await settings.get('translate')).model).toBe('claude-sonnet-5-5');
  });

  it('writes one audit row with each change before and after, and none when nothing changes', async () => {
    const { settings, posted } = aiEnv(db);
    await settings.update(AI_ADMIN, 'translate', { ...NONE, model: 'claude-sonnet-5-5', effort: 'medium' });
    await settings.update(AI_ADMIN, 'translate', { ...NONE, model: 'claude-sonnet-5-5', effort: 'medium' });
    await settings.update(AI_ADMIN, 'translate', { ...NONE, effort: 'medium', monthlyBudgetUsd: 10 });
    const rows = await db.select().from(auditLog).orderBy(auditLog.id);
    expect(rows.map((r) => [r.action, r.actorId, r.target, r.details, r.allianceId])).toEqual([
      [
        'ai.settings.update',
        AI_ADMIN.identityId,
        'translate',
        { model: 'environment (claude-haiku-5-5) → claude-sonnet-5-5', effort: 'environment (low) → medium' },
        null,
      ],
      [
        'ai.settings.update',
        AI_ADMIN.identityId,
        'translate',
        {
          model: 'claude-sonnet-5-5 → environment (claude-haiku-5-5)',
          monthlyBudgetUsd: 'environment (20) → 10',
        },
        null,
      ],
    ]);
    expect(posted).toHaveLength(2);
    expect(posted[0]).toContain('ai.settings.update');
  });

  it('refuses an R4 or R5, and an effort the model does not accept', async () => {
    const small: AiModel = { ...modelInfo('claude-sonnet-5-5'), efforts: ['low', 'medium'] };
    const { settings } = aiEnv(db, { models: [modelInfo('claude-haiku-5-5'), small] });
    await expect(settings.update(AI_R5, 'translate', NONE)).rejects.toThrow(
      "You don't have permission to do this.",
    );
    await expect(
      settings.update(AI_ADMIN, 'translate', { ...NONE, model: 'claude-sonnet-5-5', effort: 'max' }),
    ).rejects.toThrow('Claude Sonnet 5.5 does not accept the effort max.');
    expect(await db.select().from(aiSettings)).toEqual([]);
  });

  it('falls back to the environment for a model it no longer lists and an effort no model takes', async () => {
    const { settings, lines } = aiEnv(db);
    await db.insert(aiSettings).values({ feature: 'translate', model: 'claude-old-1', effort: 'turbo' });
    expect(await settings.get('translate')).toEqual(ENV);
    expect(lines.map((l) => JSON.parse(l).msg)).toContain('saved AI model unknown, using the environment');
  });

  it('takes an effort only from the list of the feature; a saved one outside it falls back', async () => {
    const { settings } = aiEnv(db);
    await db.insert(aiSettings).values({ feature: 'translate', effort: 'max' });
    expect((await settings.get('translate')).effort).toBe('low');
    for (const effort of ['xhigh', 'max'] as const) {
      await expect(settings.update(AI_ADMIN, 'translate', { ...NONE, effort })).rejects.toThrow(
        `Claude Haiku 5.5 does not accept the effort ${effort}.`,
      );
    }
    await settings.update(AI_ADMIN, 'translate', { ...NONE, effort: 'high' });
    expect((await settings.get('translate')).effort).toBe('high');
    expect(settings.effortsOf('translate', modelInfo('claude-opus-5-5'))).toEqual(['low', 'medium', 'high']);
  });

  it('accepts every effort of the model for a feature that registers no list', async () => {
    const { settings } = aiEnv(db);
    settings.register('writing', { ...TRANSLATE_TEST_DEFAULTS, efforts: undefined });
    expect(settings.effortsOf('writing', modelInfo('claude-opus-5-5'))).toEqual(EFFORTS);
    await settings.update(AI_ADMIN, 'writing', { ...NONE, effort: 'max' });
    expect((await settings.get('writing')).effort).toBe('max');
  });

  it('knows each feature once, and only the ones registered', async () => {
    const { settings } = aiEnv(db);
    expect(() => settings.register('translate', TRANSLATE_TEST_DEFAULTS)).toThrow(
      'Duplicate AI feature: translate',
    );
    await expect(settings.get('writing')).rejects.toThrow('AI feature writing is not registered');
  });
});
