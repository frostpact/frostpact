import { describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import { createAiServices } from '../../../src/core/ai/services.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { translateParts } from '../../../src/modules/translate/shared.ts';
import { testIdentity } from '../../helpers/people.ts';

// The same context shape as tests/unit/translate/module.test.ts.
function context(): ModuleContext {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const notReady = () => {
    throw new Error('not ready');
  };
  return {
    config: {
      enabledModules: ['structure', 'translate'],
      guildId: 'guild-1',
      configDir: 'config',
      anthropicApiKey: 'sk-ant-test',
      translateModel: 'claude-haiku-5-5',
      translateEffort: 'low',
      translateMonthlyBudgetUsd: 20,
      translateUserLimitPerHour: 30,
      translatePublicTtlMin: 10,
    },
    db: {},
    ai: createAiServices({ db: {} as never, audit: {} as never, logger, now: () => new Date() }),
    logger,
    router: new InteractionRouter(logger),
    scheduler: { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) },
    sessions: {},
    panels: {},
    audit: {},
    managed: {},
    actors: {},
    identities: { forDiscord: async (id: string) => testIdentity(id) },
    setup: {},
    alliances: {},
    userData: new UserDataRegistry(),
    profileSections: {},
    gateway: notReady,
    guild: notReady,
  } as unknown as ModuleContext;
}

describe('translateParts', () => {
  it('returns the same deps and service for the same context', () => {
    const ctx = context();
    const first = translateParts(ctx);
    const second = translateParts(ctx);
    expect(second).toBe(first);
    expect(second.service).toBe(first.service);
    expect(second.deps).toBe(first.deps);
  });

  it('builds another service for another context', () => {
    const first = translateParts(context());
    const other = translateParts(context());
    expect(other).not.toBe(first);
    expect(other.service).not.toBe(first.service);
    expect(other.deps).not.toBe(first.deps);
  });
});
