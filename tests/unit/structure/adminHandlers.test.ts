import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import type { AllianceService } from '../../../src/modules/structure/allianceService.ts';
import type { DonationsService } from '../../../src/modules/structure/donations.ts';
import { registerDonationsHandlers } from '../../../src/modules/structure/handlers/donations.ts';
import { registerSetupHandlers } from '../../../src/modules/structure/handlers/setup.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';

/** A Moderator who is also an R5: neither makes them an Admin. */
const moderator: Actor = {
  identityId: testIdentity('mod'),
  discordUserId: 'mod',
  isAdmin: false,
  isModerator: true,
  allianceId: 1,
  level: 5,
};

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const setupService = { plan: vi.fn(), apply: vi.fn() };
  const alliances = { add: vi.fn(), archive: vi.fn() };
  const donations = { get: vi.fn(), update: vi.fn() };
  const ctx = {
    router,
    setup: setupService,
    actors: { fromInteraction: vi.fn(async () => moderator) },
    audit: { record: vi.fn() },
    alliances: { list: vi.fn() },
  } as unknown as ModuleContext;
  registerSetupHandlers(ctx, alliances as unknown as AllianceService);
  registerDonationsHandlers(ctx, donations as unknown as DonationsService);
  return {
    router,
    touched: [setupService.plan, setupService.apply, alliances.add, alliances.archive, donations.get],
  };
}

describe('Admin tools', () => {
  it('refuse a Moderator /setup, /alliance and every button of the Admin panel', async () => {
    const { router, touched } = setup();
    const attempts = [
      { kind: 'command', commandName: 'setup', subcommand: 'preview' },
      { kind: 'command', commandName: 'setup', subcommand: 'apply' },
      { kind: 'command', commandName: 'alliance', subcommand: 'archive', options: { tag: 'ELM' } },
      { kind: 'button', customId: 'structure:setup-preview:v1' },
      { kind: 'button', customId: 'structure:setup-apply:v1' },
      { kind: 'button', customId: 'structure:alliance-add:v1' },
      { kind: 'button', customId: 'structure:donations-edit:v1' },
      { kind: 'button', customId: 'structure:status:v1' },
    ] as const;
    for (const opts of attempts) {
      const { interaction, calls } = fakeInteraction(opts);
      await router.dispatch(interaction);
      expect(calls.map((c) => [c.method, (c.payload as { content?: string }).content])).toEqual([
        ['reply', coreStrings.noPermission],
      ]);
    }
    for (const fn of touched) expect(fn).not.toHaveBeenCalled();
  });
});
