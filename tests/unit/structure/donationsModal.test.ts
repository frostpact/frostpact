import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { Logger } from '../../../src/core/logger.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import type { DonationsService } from '../../../src/modules/structure/donations.ts';
import {
  donationsModal,
  registerDonationsHandlers,
} from '../../../src/modules/structure/handlers/donations.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';

const admin: Actor = {
  identityId: testIdentity('admin'),
  discordUserId: 'admin',
  isAdmin: true,
  isModerator: false,
  allianceId: null,
  level: 0,
};

describe('Edit donations form', () => {
  it('has the goal and coffee price fields, filled with the saved values', () => {
    const json = donationsModal({
      description: 'd',
      monthlyCosts: 'c',
      links: [],
      monthlyGoal: '20.00 EUR',
      coffeePrice: '3.00',
    }).toJSON();
    expect(json.components).toHaveLength(5);
    const text = JSON.stringify(json);
    expect(text).toContain('"custom_id":"goal"');
    expect(text).toContain('"value":"20.00 EUR"');
    expect(text).toContain('"custom_id":"coffee"');
    expect(text).toContain('"value":"3.00"');
  });

  it('passes the five fields to the service', async () => {
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
    const router = new InteractionRouter(logger);
    const update = vi.fn(async () => undefined);
    const ctx = { router, actors: { fromInteraction: vi.fn(async () => admin) } } as unknown as ModuleContext;
    registerDonationsHandlers(ctx, { get: vi.fn(), update } as unknown as DonationsService);
    const { interaction } = fakeInteraction({
      kind: 'modal',
      customId: 'structure:donations-submit:v1',
      fields: { description: 'd', costs: 'c', links: '', goal: '20 EUR', coffee: '3' },
    });
    await router.dispatch(interaction);
    expect(update).toHaveBeenCalledWith(admin, {
      description: 'd',
      monthlyCosts: 'c',
      linksText: '',
      goalText: '20 EUR',
      coffeeText: '3',
    });
  });
});
