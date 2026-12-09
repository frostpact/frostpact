import { Registry } from '@prometheus-io/client';
import { EmbedBuilder, Events } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { PanelRegistry } from '../../../src/core/panels.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { createMembersModule } from '../../../src/modules/members/index.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { testIdentity } from '../../helpers/people.ts';

function context(apiKey: string | undefined) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const panels = new PanelRegistry();
  panels.defineHeader('welcome', () => new EmbedBuilder().setTitle('welcome'));
  panels.defineHeader('staff', () => new EmbedBuilder().setTitle('staff'));
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const notReady = () => {
    throw new Error('not ready');
  };
  const ctx = {
    config: {
      whiteoutStatsApiKey: apiKey,
      gitSha: 'test',
      guildId: 'guild-1',
      maxFarmAccounts: 5,
      enabledModules: ['structure', 'members'],
    },
    db: {},
    logger,
    router: new InteractionRouter(logger),
    scheduler,
    panels,
    audit: {},
    managed: {},
    actors: {},
    setup: {},
    alliances: {},
    gateway: notReady,
    guild: notReady,
    metrics: new Registry(),
  } as unknown as ModuleContext;
  return { ctx, panels, scheduler };
}

describe('members module', () => {
  it('adds its panel buttons and jobs, and checks the roles at startup', async () => {
    const { ctx, panels, scheduler } = context('wos_test');
    const members = createMembersModule();
    members.register(ctx);
    expect(ctx.metrics.getSingleMetric('frostpact_whiteoutstats_quota_remaining')).toBeDefined();
    expect(customIdsOf(await panels.render('welcome', { allianceId: null }))).toEqual([
      'members:register:v1',
      'members:visitor:v1',
      'members:profile:v1',
    ]);
    expect(customIdsOf(await panels.render('staff', { allianceId: 3 }))).toEqual([
      'members:pending:v1:3',
      'members:manage:v1',
    ]);
    expect(scheduler.register.mock.calls.map((c) => c[0])).toEqual(['members.pending_reminder']);
    expect(scheduler.registerRecurring.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['members.sync_main', 86_400_000],
      ['members.sync_farms', 604_800_000],
      ['members.reconcile_roles', 21_600_000],
    ]);
    await members.onReady?.(ctx);
    expect(scheduler.enqueue).toHaveBeenCalledWith(
      'members.reconcile_roles',
      expect.any(Date),
      {},
      {
        dedupeKey: 'members.reconcile_roles:startup',
      },
    );
  });

  it('refuses to start without the Whiteout Stats key', () => {
    const { ctx } = context(undefined);
    expect(() => createMembersModule().register(ctx)).toThrow(/WHITEOUTSTATS_API_KEY/);
  });

  it('runs handleLeave for a person who leaves the server, nothing for one the bot never met', async () => {
    const { ctx } = context('wos_test');
    const byDiscord = vi.fn(async (id: string) => (id === 'known' ? testIdentity('known') : null));
    (ctx as unknown as { identities: unknown }).identities = { byDiscord };
    const leave = vi.spyOn(AccountService.prototype, 'handleLeave').mockResolvedValue(undefined);
    const members = createMembersModule();
    members.register(ctx);
    const listeners = new Map<string, (member: unknown) => void>();
    members.listen?.(
      { on: (event: string, listener: (member: unknown) => void) => listeners.set(event, listener) } as never,
      ctx,
    );
    const left = listeners.get(Events.GuildMemberRemove);
    left?.({ id: 'stranger', guild: { id: 'guild-1' } });
    left?.({ id: 'known', guild: { id: 'guild-1' } });
    left?.({ id: 'known', guild: { id: 'another-guild' } });
    await vi.waitFor(() => expect(byDiscord).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(leave).toHaveBeenCalledWith(testIdentity('known'));
    expect(ctx.logger.error).not.toHaveBeenCalled();
    leave.mockRestore();
  });
});
