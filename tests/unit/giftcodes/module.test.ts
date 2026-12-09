import { Registry } from '@prometheus-io/client';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { CenturyGamesRedeemer } from '../../../src/adapters/centurygames.ts';
import { AccountEvents } from '../../../src/core/accountEvents.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { PanelRegistry } from '../../../src/core/panels.ts';
import { ProfileSections } from '../../../src/core/profileSections.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { createGiftcodesDeps } from '../../../src/modules/giftcodes/deps.ts';
import { createGiftcodesModule } from '../../../src/modules/giftcodes/index.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import { customIdsOf } from '../../fakes/payload.ts';

function context(
  enabledModules = ['structure', 'members', 'giftcodes'],
  signKey: string | null = 'test-sign-key',
) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const panels = new PanelRegistry();
  const userData = new UserDataRegistry();
  const profileSections = new ProfileSections();
  const accountEvents = new AccountEvents();
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const notReady = () => {
    throw new Error('not ready');
  };
  const ctx = {
    config: {
      enabledModules,
      whiteoutStatsApiKey: 'wos_test',
      guildId: 'guild-1',
      maxFarmAccounts: 5,
      gitSha: '0104cc8f9a',
      giftcodeCanaryFid: undefined,
      giftcodeDelayMs: 2000,
      giftcodeBackfillDays: 14,
      giftcodeSignKey: signKey ?? undefined,
    },
    db: {},
    logger,
    router: new InteractionRouter(logger),
    scheduler,
    sessions: {},
    panels,
    audit: {},
    managed: {},
    actors: {},
    setup: {},
    alliances: {},
    userData,
    profileSections,
    accountEvents,
    gateway: notReady,
    guild: notReady,
    metrics: new Registry(),
  } as unknown as ModuleContext;
  return { ctx, logger, panels, scheduler, userData, profileSections, accountEvents };
}

describe('giftcodes module', () => {
  it('provides the #gift-codes panel, /giftcode, its two jobs, the eraser, the /profile section and the account listener', async () => {
    const { ctx, logger, panels, scheduler, userData, profileSections, accountEvents } = context();
    const giftcodes = createGiftcodesModule();
    giftcodes.register(ctx);
    expect(ctx.metrics.getSingleMetric('frostpact_giftcode_source_failures')).toBeDefined();
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('GIFTCODE_SIGN_KEY'));
    expect(giftcodes.commands.map((c) => c.name)).toEqual(['giftcode']);
    const panel = await panels.render('giftcodes', { allianceId: null });
    expect(panel.embeds?.[0]?.toJSON()).toMatchObject({ title: s.panelTitle, description: s.panelBody });
    expect(customIdsOf(panel)).toEqual(['giftcodes:on:v1', 'giftcodes:off:v1', 'giftcodes:add:v1']);
    expect(scheduler.register.mock.calls.map((c) => c[0])).toEqual(['giftcodes.redeem_batch']);
    expect(scheduler.registerRecurring.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['giftcodes.poll_source', 1_200_000],
    ]);
    expect(() => userData.onErase('giftcodes', async () => undefined)).toThrow(/Duplicate/);
    expect(() => profileSections.add('giftcodes', async () => null)).toThrow(/Duplicate/);
    expect(() => accountEvents.onGiftcodesOn('giftcodes', async () => undefined)).toThrow(/Duplicate/);
  });

  it('needs the members module', () => {
    const { ctx } = context(['structure', 'giftcodes']);
    expect(() => createGiftcodesModule().register(ctx)).toThrow(/needs the members module/);
  });

  it('builds the client of the game only with GIFTCODE_SIGN_KEY: the project ships no key', async () => {
    expect(createGiftcodesDeps(context(undefined, null).ctx).redeemer).toBeNull();
    expect(createGiftcodesDeps(context().ctx).redeemer).toBeInstanceOf(CenturyGamesRedeemer);
    expect(Object.keys(await import('../../../src/adapters/centurygames.ts'))).not.toContain(
      'DEFAULT_SIGN_KEY',
    );
  });

  it('only posts the new codes without GIFTCODE_SIGN_KEY: says so at the start, its own header, no /profile section', async () => {
    const { ctx, logger, panels, scheduler, profileSections } = context(undefined, null);
    createGiftcodesModule().register(ctx);
    expect(logger.info).toHaveBeenCalledWith(
      'GIFTCODE_SIGN_KEY is not set: new gift codes are posted in #gift-codes, never redeemed',
    );
    const panel = await panels.render('giftcodes', { allianceId: null });
    expect(panel.embeds?.[0]?.toJSON()).toMatchObject({
      title: s.panelTitle,
      description: s.panelBodyNoRedeem,
    });
    expect(s.panelBodyNoRedeem).toBe(
      "New gift codes are posted here as they come, from the R4s and from whiteoutsurvival.dev.\n\nAutomatic redemption isn't configured on this installation: redeem the codes yourself in game.",
    );
    expect(customIdsOf(panel)).toEqual(['giftcodes:on:v1', 'giftcodes:off:v1', 'giftcodes:add:v1']);
    // The job of the queue stays: one left from a start with the key ends at once.
    expect(scheduler.register.mock.calls.map((c) => c[0])).toEqual(['giftcodes.redeem_batch']);
    expect(() => profileSections.add('giftcodes', async () => null)).not.toThrow();
  });
});
