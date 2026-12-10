import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { AccountEvents } from '../../../src/core/accountEvents.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import { LiveBus } from '../../../src/core/live.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { Notices } from '../../../src/core/notices.ts';
import { ProfileSections } from '../../../src/core/profileSections.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { PURGE_LINKS_JOB } from '../../../src/core/web/loginLinks.ts';
import { createPortalDeps } from '../../../src/modules/portal/deps.ts';
import { createPortalModule } from '../../../src/modules/portal/index.ts';
import { PURGE_NOTIFICATIONS_JOB } from '../../../src/modules/portal/notify/notifications.ts';

const DAY_MS = 86_400_000;

function context(
  enabledModules = ['structure', 'admin', 'members', 'portal'],
  over: Record<string, unknown> = {},
) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const web = { add: vi.fn() };
  const userData = new UserDataRegistry();
  const notices = new Notices();
  const router = new InteractionRouter(logger);
  const notReady = () => {
    throw new Error('not ready');
  };
  const ctx = {
    config: {
      enabledModules,
      brandName: 'Icefall',
      configDir: 'config',
      whiteoutStatsApiKey: 'wos_test',
      gitSha: 'test',
      guildId: 'guild-1',
      maxFarmAccounts: 5,
      discordClientSecret: 'client-secret',
      portalPublicUrl: 'https://portal.test',
      adminPublicUrl: 'https://admin.test',
      portalPort: 8082,
      platform: null,
      portalOpen: false,
      vapid: null,
      giftcodeBackfillDays: 14,
      ...over,
    },
    db: {},
    logger,
    router,
    scheduler,
    sessions: {},
    audit: {},
    managed: { list: vi.fn(async () => []) },
    actors: {},
    setup: {},
    alliances: {},
    identities: {},
    notices,
    live: new LiveBus(logger),
    userData,
    profileSections: new ProfileSections(),
    accountEvents: new AccountEvents(),
    web,
    gateway: notReady,
    guild: notReady,
  } as unknown as ModuleContext;
  return { ctx, scheduler, web, userData, notices, router };
}

describe('portal module', () => {
  it('shows the gift codes in the portal only when the bot redeems them', () => {
    const on = ['structure', 'admin', 'members', 'portal', 'giftcodes'];
    expect(createPortalDeps(context(on).ctx, []).modules).toEqual({ giftcodes: false });
    expect(createPortalDeps(context(on, { giftcodeSignKey: 'test-sign-key' }).ctx, []).modules).toEqual({
      giftcodes: true,
    });
  });

  it('needs the admin and the members modules', () => {
    expect(() => createPortalModule().register(context(['structure', 'members', 'portal']).ctx)).toThrow(
      'The portal module needs the admin module: add admin to ENABLED_MODULES',
    );
    expect(() => createPortalModule().register(context(['structure', 'admin', 'portal']).ctx)).toThrow(
      'The portal module needs the members module: add members to ENABLED_MODULES',
    );
  });

  it('adds its listener, /portal, its two daily jobs, its eraser and its notices; onStop stops the notices', async () => {
    const { ctx, scheduler, web, userData, notices, router } = context();
    const portal = createPortalModule();
    portal.register(ctx);
    expect(portal.commands.map((c) => c.name)).toEqual(['portal']);
    expect(web.add).toHaveBeenCalledWith('portal', 8082, expect.anything(), expect.any(Function));
    expect(scheduler.registerRecurring.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [PURGE_LINKS_JOB, DAY_MS],
      [PURGE_NOTIFICATIONS_JOB, DAY_MS],
    ]);
    expect(() => userData.onErase('portal', async () => undefined)).toThrow(/Duplicate/);
    expect(() => router.command('portal', async () => undefined)).toThrow(
      'Duplicate command handler: portal',
    );
    expect(() => notices.on('portal', async () => undefined)).toThrow('Duplicate notice listener: portal');
    await portal.onStop?.(ctx);
    expect(() => notices.on('portal', async () => undefined)).not.toThrow();
  });

  it('takes the name of the installation from BRAND_NAME', () => {
    expect(createPortalDeps(context().ctx, []).brand).toBe('Icefall');
  });
});
