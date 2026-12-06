import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import { createAiServices } from '../../../src/core/ai/services.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { createWritingModule } from '../../../src/modules/writing/index.ts';
import { testIdentity } from '../../helpers/people.ts';

const purgeExpired = vi.fn(async () => undefined);

function context(over: { anthropicApiKey?: string | undefined; configDir?: string } = {}) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const userData = new UserDataRegistry();
  const router = new InteractionRouter(logger);
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const notReady = () => {
    throw new Error('not ready');
  };
  const ctx = {
    config: {
      enabledModules: ['structure', 'writing'],
      guildId: 'guild-1',
      configDir: over.configDir ?? 'config',
      anthropicApiKey: 'anthropicApiKey' in over ? over.anthropicApiKey : 'sk-ant-test',
      writingModel: 'claude-sonnet-5-5',
      writingEffort: 'high',
      writingMonthlyBudgetUsd: 10,
      writingUserLimitPerHour: 10,
    },
    db: {},
    ai: createAiServices({ db: {} as never, audit: {} as never, logger, now: () => new Date() }),
    logger,
    router,
    scheduler,
    sessions: { purgeExpired },
    panels: {},
    audit: {},
    managed: {},
    actors: {},
    identities: { forDiscord: async (id: string) => testIdentity(id) },
    setup: {},
    alliances: {},
    userData,
    profileSections: {},
    gateway: notReady,
    guild: notReady,
  } as unknown as ModuleContext;
  return { ctx, scheduler, userData };
}

describe('writing module', () => {
  it('registers the job that purges the drafts and the eraser of Delete my data', () => {
    const { ctx, scheduler, userData } = context();
    createWritingModule().register(ctx);
    expect(scheduler.registerRecurring.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['writing.purge_drafts', 3_600_000],
    ]);
    expect(() => userData.onErase('writing', async () => undefined)).toThrow(/Duplicate/);
  });

  it('purges the expired sessions of /draft in the hourly job', async () => {
    const { ctx, scheduler } = context();
    createWritingModule().register(ctx);
    const run = scheduler.registerRecurring.mock.calls[0]?.[2] as (p: unknown, job: { now: Date }) => unknown;
    const now = new Date('2026-12-07T10:00:00Z');
    // The drafts side has no database in this test and fails: the sessions are purged all the same.
    await Promise.resolve(run(null, { now })).catch(() => undefined);
    expect(purgeExpired).toHaveBeenCalledWith(now);
  });

  it('registers the writing settings of the AI with the values of the environment', () => {
    const { ctx } = context();
    createWritingModule().register(ctx);
    expect(ctx.ai.settings.defaultsOf('writing')).toEqual({
      model: 'claude-sonnet-5-5',
      effort: 'high',
      efforts: ['low', 'medium', 'high'],
      monthlyBudgetUsd: 10,
      userLimitPerHour: 10,
      typicalTokens: { input: 4000, output: 1500 },
    });
  });

  it('has /draft with its forum and three images, and the router knows it and its form', () => {
    const { ctx } = context();
    const module = createWritingModule();
    const draft = module.commands.find((c) => c.name === 'draft') as
      { options?: { name: string }[] } | undefined;
    expect(draft?.options?.map((o) => o.name)).toEqual(['forum', 'image1', 'image2', 'image3']);
    module.register(ctx);
    expect(() => ctx.router.command('draft', async () => undefined)).toThrow(/Duplicate/);
    expect(() => ctx.router.component('writing:draft-submit', async () => undefined)).toThrow(/Duplicate/);
  });

  it('does not start without the key', () => {
    expect(() => createWritingModule().register(context({ anthropicApiKey: undefined }).ctx)).toThrow(
      'The writing module needs ANTHROPIC_API_KEY',
    );
  });
});
