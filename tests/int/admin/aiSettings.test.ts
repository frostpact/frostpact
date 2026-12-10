import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { aiCalls, aiSettings, aiUsage, auditLog } from '../../../src/core/db/schema.ts';
import type { AiSettingsInfo } from '../../../src/modules/admin/api/types.ts';
import { creditsEnv } from '../helpers/creditsEnv.ts';
import { testIdentity } from '../../helpers/people.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const PATH = '/api/admin/ai/settings';
const body = (over: Record<string, unknown> = {}) => ({
  feature: 'translate',
  model: null,
  effort: null,
  monthlyBudgetUsd: null,
  userLimitPerHour: null,
  ...over,
});
const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { message: string; fields?: Record<string, string> } }).error;
const info = async (res: Response) => (await res.json()) as AiSettingsInfo;

describe('the AI settings of the panel', () => {
  it('shows the models with their prices and the translations with the values of the environment', async () => {
    const e = await adminEnv(db);
    const res = await e.get(PATH, await e.signIn('root'));
    expect(res.status).toBe(200);
    const got = await info(res);
    expect(
      got.models.map((m) => [
        m.id,
        m.name,
        m.prices.input,
        m.prices.output,
        m.defaultEffort,
        m.serverFallback,
      ]),
    ).toEqual([
      ['claude-haiku-5-5', 'Claude Haiku 5.5', 0.1, 0.5, 'medium', false],
      ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 2, 10, 'high', true],
      ['claude-opus-5-5', 'Claude Opus 5.5', 4, 20, 'medium', true],
    ]);
    expect(got.features).toEqual([
      {
        feature: 'translate',
        model: { value: 'claude-haiku-5-5', env: 'claude-haiku-5-5', saved: null },
        efforts: ['low', 'medium', 'high'],
        effort: { value: 'low', env: 'low', saved: null },
        monthlyBudgetUsd: { value: 20, env: 20, saved: null },
        userLimitPerHour: { value: 30, env: 30, saved: null },
        typicalTokens: { input: 700, output: 300 },
        month: { spentUsd: 0, answered: 0, avgCostUsd: null },
        updatedBy: null,
        updatedAt: null,
      },
    ]);
  });

  it('refuses an effort the translations do not accept, and keeps what was saved', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    for (const effort of ['xhigh', 'max']) {
      const res = await e.send('PUT', PATH, root, body({ effort }));
      expect(res.status).toBe(422);
      expect((await errorOf(res)).message).toBe(`Claude Haiku 5.5 does not accept the effort ${effort}.`);
    }
    expect((await e.send('PUT', PATH, root, body({ effort: 'high' }))).status).toBe(200);
    expect(await db.select().from(auditLog)).toHaveLength(1);
  });

  it('gives the spending of the month and the average cost of the requests the model answered', async () => {
    const e = await adminEnv(db);
    await db.insert(aiUsage).values([
      { month: '2026-11-01', feature: 'translate', costUsd: 0.42 },
      { month: '2026-10-01', feature: 'translate', costUsd: 9 },
    ]);
    const row = { feature: 'translate', model: 'claude-haiku-5-5', effort: 'low' } as const;
    await db.insert(aiCalls).values([
      { ...row, at: new Date('2026-11-20T10:00:00Z'), outcome: 'ok', costUsd: 0.1 },
      { ...row, at: new Date('2026-11-21T10:00:00Z'), outcome: 'refused', costUsd: 0.2 },
      { ...row, at: new Date('2026-11-22T10:00:00Z'), outcome: 'ok', details: { cached: true } },
      { ...row, at: new Date('2026-11-22T11:00:00Z'), outcome: 'budget' },
      { ...row, at: new Date('2026-10-31T23:59:59Z'), outcome: 'ok', costUsd: 5 },
    ]);
    const got = await info(await e.get(PATH, await e.signIn('root')));
    expect(got.features[0]?.month).toEqual({
      spentUsd: 0.42,
      answered: 2,
      avgCostUsd: expect.closeTo(0.15, 10),
    });
  });

  it('saves a change, says who made it, logs it and the translations use it at once', async () => {
    const e = await adminEnv(db);
    const cookie = await e.signIn('root');
    const res = await e.send(
      'PUT',
      PATH,
      cookie,
      body({ model: 'claude-sonnet-5-5', effort: 'medium', monthlyBudgetUsd: 35.5 }),
    );
    expect(res.status).toBe(200);
    expect((await info(res)).features[0]).toMatchObject({
      model: { value: 'claude-sonnet-5-5', env: 'claude-haiku-5-5', saved: 'claude-sonnet-5-5' },
      effort: { value: 'medium', env: 'low', saved: 'medium' },
      monthlyBudgetUsd: { value: 35.5, env: 20, saved: 35.5 },
      userLimitPerHour: { value: 30, env: 30, saved: null },
      updatedBy: { id: testIdentity(PERSONAS.root.id), name: 'Root' },
      updatedAt: '2026-11-24T15:00:00.000Z',
    });
    expect(await e.ai.settings.get('translate')).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: 'medium',
      monthlyBudgetUsd: 35.5,
    });
    expect(await db.select().from(auditLog)).toEqual([
      expect.objectContaining({
        action: 'ai.settings.update',
        target: 'translate',
        allianceId: null,
        details: {
          model: 'environment (claude-haiku-5-5) → claude-sonnet-5-5',
          effort: 'environment (low) → medium',
          monthlyBudgetUsd: 'environment (20) → 35.5',
          via: 'panel',
        },
      }),
    ]);
    expect(e.posted.at(-1)).toContain('ai.settings.update');
    const back = await e.send('PUT', PATH, cookie, body());
    expect((await info(back)).features[0]?.model).toEqual({
      value: 'claude-haiku-5-5',
      env: 'claude-haiku-5-5',
      saved: null,
    });
  });

  it('refuses a body out of shape field by field, a feature that is off, and everyone but the Admins', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    const bad = await e.send(
      'PUT',
      PATH,
      root,
      body({ model: 'gpt-5', monthlyBudgetUsd: 0, userLimitPerHour: 1.5 }),
    );
    expect(bad.status).toBe(400);
    expect((await errorOf(bad)).fields).toEqual({
      model: 'Choose a model of the list.',
      monthlyBudgetUsd: 'Use an amount from 0.01 to 1000, in whole cents.',
      userLimitPerHour: 'Use a whole number from 1 to 1000.',
    });
    expect((await e.send('PUT', PATH, root, { ...body(), extra: 1 })).status).toBe(400);
    const off = await e.send('PUT', PATH, root, body({ feature: 'writing' }));
    expect(off.status).toBe(404);
    expect((await errorOf(off)).message).toBe('This AI feature is turned off.');
    const vik = await e.signIn('vik');
    expect((await e.get(PATH, vik)).status).toBe(403);
    expect((await e.send('PUT', PATH, vik, body({ model: 'claude-opus-5-5' }))).status).toBe(403);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  it('shows no saved model this version no longer lists, so a save of another field works', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    await db.insert(aiSettings).values({ feature: 'translate', model: 'claude-old-1', userLimitPerHour: 5 });
    const got = await info(await e.get(PATH, root));
    expect(got.features[0]?.model).toEqual({
      value: 'claude-haiku-5-5',
      env: 'claude-haiku-5-5',
      saved: null,
    });
    // The panel sends what it shows: the model of the environment (null) and the other field changed.
    const res = await e.send('PUT', PATH, root, body({ userLimitPerHour: 9 }));
    expect(res.status).toBe(200);
    expect((await info(res)).features[0]?.userLimitPerHour.saved).toBe(9);
  });

  it('takes a budget in whole cents from 0.01 and refuses what the database would round to nothing', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    for (const monthlyBudgetUsd of [0.0000001, 0.001, 0.005, 12.345, 1000.01, -1]) {
      const res = await e.send('PUT', PATH, root, body({ monthlyBudgetUsd }));
      expect(res.status, String(monthlyBudgetUsd)).toBe(400);
      expect((await errorOf(res)).fields).toEqual({
        monthlyBudgetUsd: 'Use an amount from 0.01 to 1000, in whole cents.',
      });
    }
    for (const monthlyBudgetUsd of [0.01, 0.07, 19.99, 35.5, 1000]) {
      const res = await e.send('PUT', PATH, root, body({ monthlyBudgetUsd }));
      expect(res.status, String(monthlyBudgetUsd)).toBe(200);
    }
  });

  it('answers 404 while no AI feature is on', async () => {
    const e = await adminEnv(db, {
      modules: {
        events: true,
        giftcodes: true,
        giftcodeRedeem: true,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    const res = await e.get(PATH, await e.signIn('root'));
    expect(res.status).toBe(404);
    expect((await errorOf(res)).message).toBe('This part of the bot is turned off.');
  });

  it('has no credits without the platform', async () => {
    const e = await adminEnv(db);
    expect((await info(await e.get(PATH, await e.signIn('root')))).credits).toBeNull();
  });

  it('gives the balance, the credits in use, the unsent spends and the last sync with the platform', async () => {
    const { credits, store } = await creditsEnv(db, 40);
    await store.reserve(5);
    const on = await adminEnv(db, { credits });
    const got = await info(await on.get(PATH, await on.signIn('root')));
    expect(got.credits).toEqual({
      balance: 35,
      reserved: 5,
      unsent: 0,
      syncedAt: '2026-12-06T09:00:00.000Z',
    });
  });
});
