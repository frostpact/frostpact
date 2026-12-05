import { Events, GatewayIntentBits, Partials, type Client } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import { createAiServices } from '../../../src/core/ai/services.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { createTranslateModule } from '../../../src/modules/translate/index.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';

function context(over: { anthropicApiKey?: string | undefined; configDir?: string } = {}) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const userData = new UserDataRegistry();
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const notReady = () => {
    throw new Error('not ready');
  };
  const ctx = {
    config: {
      enabledModules: ['structure', 'translate'],
      guildId: 'guild-1',
      configDir: over.configDir ?? 'config',
      anthropicApiKey: 'anthropicApiKey' in over ? over.anthropicApiKey : 'sk-ant-test',
      translateModel: 'claude-haiku-5-5',
      translateEffort: 'low',
      translateMonthlyBudgetUsd: 20,
      translateUserLimitPerHour: 30,
      translatePublicTtlMin: 10,
    },
    db: {},
    ai: createAiServices({ db: {} as never, audit: {} as never, logger, now: () => new Date() }),
    logger,
    router,
    scheduler,
    sessions: {},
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
  return { ctx, router, scheduler, userData };
}

describe('translate module', () => {
  it('registers the menu command, /translate, its two jobs, the eraser and the reaction listener', async () => {
    const { ctx, router, scheduler, userData } = context();
    const translate = createTranslateModule();
    translate.register(ctx);
    // The environment registers the starting settings of the translations.
    expect(ctx.ai.settings.defaultsOf('translate')).toEqual({
      model: 'claude-haiku-5-5',
      effort: 'low',
      efforts: ['low', 'medium', 'high'],
      monthlyBudgetUsd: 20,
      userLimitPerHour: 30,
      typicalTokens: { input: 700, output: 300 },
    });
    expect(translate.commands.map((c) => c.name)).toEqual(['Translate to my language', 'translate']);
    expect(translate.intents).toEqual([GatewayIntentBits.GuildMessageReactions]);
    expect(translate.partials).toEqual([Partials.Message, Partials.Reaction]);
    expect(scheduler.register.mock.calls.map((c) => c[0])).toEqual(['translate.delete_reply']);
    expect(scheduler.registerRecurring.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['translate.purge_cache', 86_400_000],
    ]);
    expect(() => userData.onErase('translate', async () => undefined)).toThrow(/Duplicate/);
    expect(() => router.messageCommand('Translate to my language', async () => {})).toThrow(/Duplicate/);
    expect(() => router.command('translate', async () => {})).toThrow(/Duplicate/);
    const client = { on: vi.fn() };
    translate.listen?.(client as unknown as Client, ctx);
    expect(client.on.mock.calls.map((c) => c[0])).toEqual([Events.MessageReactionAdd]);
  });

  it('answers the menu command through the router', async () => {
    const { ctx, router } = context();
    createTranslateModule().register(ctx);
    const target = { id: 'm1', channelId: 'c1', content: '<@1> 👍', author: { id: 'a', bot: false } };
    const { interaction, calls } = fakeInteraction({
      kind: 'messageCommand',
      commandName: 'Translate to my language',
      targetMessage: target,
    });
    await router.dispatch(interaction);
    // Nothing to translate: answered before any model (the people are turned into identities first).
    expect(calls.at(-1)).toMatchObject({
      method: 'editReply',
      payload: { content: 'Nothing to translate.' },
    });
  });

  it('does not start without the key or without translate.yaml', () => {
    expect(() => createTranslateModule().register(context({ anthropicApiKey: undefined }).ctx)).toThrow(
      /ANTHROPIC_API_KEY/,
    );
    expect(() => createTranslateModule().register(context({ configDir: '/nonexistent' }).ctx)).toThrow(
      /translate\.yaml/,
    );
  });
});
