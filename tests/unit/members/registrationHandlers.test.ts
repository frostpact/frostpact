import type { ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { isIdentityId, type IdentityId, type Person } from '../../../src/core/identity/types.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { registerRegistrationHandlers } from '../../../src/modules/members/handlers/registration.ts';
import type { RegistrationService, StartResult } from '../../../src/modules/members/registrationService.ts';
import type { ReviewService } from '../../../src/modules/members/reviewService.ts';
import { formatFurnace } from '../../../src/modules/members/rules.ts';
import { membersStrings as s } from '../../../src/modules/members/strings.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { testIdentity } from '../../helpers/people.ts';
import { customIdsOf } from '../../fakes/payload.ts';

const actor: Actor = {
  identityId: testIdentity('staff-1'),
  discordUserId: 'staff-1',
  isAdmin: false,
  isModerator: false,
  allianceId: 1,
  level: 4,
};
const player = {
  fid: '123456789',
  nickname: 'FrostyChief',
  furnaceLevel: 80,
  kid: 5678,
  allianceTag: 'ELM',
  allianceRank: 'R3',
};

function setup(startResult: StartResult = { kind: 'confirm', fid: '123456789', player }) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const registration = { start: vi.fn(async () => startResult), confirm: vi.fn(), submitManual: vi.fn() };
  const review = {
    approvalOptions: vi.fn(async () => ({ ranks: ['R1', 'R2', 'R3'], suggested: 'R3' })),
    approve: vi.fn(async () => ({ allianceTag: 'ELM', notes: [] })),
    checkCanReview: vi.fn(),
    reject: vi.fn(),
  };
  const identities = {
    forDiscord: vi.fn(async (id: string) => testIdentity(id)),
    resolveArg: vi.fn(async (arg: string) =>
      isIdentityId(arg) ? arg : arg === 'gone' ? null : testIdentity(arg),
    ),
    person: vi.fn(async (id: string): Promise<Person | null> => ({
      id: id as IdentityId,
      discordUserId: 'target',
    })),
    discordText: vi.fn(async (p: { discordUserId: string | null }) =>
      p.discordUserId === null ? 'Ana (portal)' : `<@${p.discordUserId}>`,
    ),
  };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    identities,
    alliances: {
      listActive: vi.fn(async () => [
        { id: 1, tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 5678, status: 'active' },
      ]),
    },
  } as unknown as ModuleContext;
  registerRegistrationHandlers(
    ctx,
    registration as unknown as RegistrationService,
    review as unknown as ReviewService,
  );
  return { router, registration, review, identities };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;
const modalJson = (payload: unknown) => JSON.stringify((payload as ModalBuilder).toJSON());

describe('registration handlers', () => {
  it('opens the registration form as the first response', async () => {
    const { router } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'members:register:v1' });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['showModal']);
    const json = modalJson(calls[0]?.payload);
    expect(json).toContain('"custom_id":"members:register-submit:v1"');
    expect(json).toContain('"value":"1"');
  });

  it('defers, looks the player up and asks for confirmation', async () => {
    const { router, registration } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: 'members:register-submit:v1',
      fields: { alliance: ['1'], fid: ' 123456789 ' },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(registration.start).toHaveBeenCalledWith(testIdentity('user-1'), 1, ' 123456789 ');
    const reply = calls[1]?.payload;
    expect(contentOf(reply)).toBe(
      s.confirmPrompt(s.playerSummary('FrostyChief', formatFurnace(80), 5678, s.inGame('ELM', 'R3'))),
    );
    expect(customIdsOf(reply)).toEqual([
      'members:reg-yes:v1:1:123456789',
      'members:reg-manual:v1:1:123456789',
    ]);
  });

  it('offers the manual form when the Player ID is unknown', async () => {
    const { router } = setup({ kind: 'manual', fid: '123456789', reason: 'not_found' });
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: 'members:register-submit:v1',
      fields: { alliance: ['1'], fid: '123456789' },
    });
    await router.dispatch(interaction);
    expect(contentOf(calls[1]?.payload)).toBe(s.notFound);
    expect(customIdsOf(calls[1]?.payload)).toEqual(['members:reg-manual:v1:1:123456789']);
  });

  it('answers a refused reviewer without opening the Approve form', async () => {
    const { router, review } = setup();
    review.approvalOptions.mockRejectedValueOnce(new UserFacingError(coreStrings.noPermission));
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'members:approve:v1:target' });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['reply']);
    expect(contentOf(calls[0]?.payload)).toBe(coreStrings.noPermission);
  });

  it('opens the Approve form with the allowed ranks only', async () => {
    const { router, review } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'members:approve:v1:target' });
    await router.dispatch(interaction);
    expect(review.approvalOptions).toHaveBeenCalledWith(actor, testIdentity('target'));
    expect(calls.map((c) => c.method)).toEqual(['showModal']);
    const json = modalJson(calls[0]?.payload);
    expect(json).toContain(`"custom_id":"members:approve-submit:v1:${testIdentity('target')}"`);
    expect(json).toContain('"value":"R3","default":true');
    expect(json).not.toContain('"value":"R4"');
  });

  it('defers, then approves with the chosen rank', async () => {
    const { router, review } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: 'members:approve-submit:v1:target',
      fields: { rank: ['R2'] },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(review.approve).toHaveBeenCalledWith(actor, testIdentity('target'), 'R2');
    expect(contentOf(calls[1]?.payload)).toBe(s.approved('<@target>', 'ELM', 'R2'));
  });

  it('defers, then rejects with the reason and names the person the service gives back', async () => {
    const { router, review } = setup();
    review.reject.mockResolvedValueOnce({ notes: [], who: 'Ana (portal)' });
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: `members:reject-submit:v1:${testIdentity('portal')}`,
      fields: { reason: 'Wrong alliance' },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(review.reject).toHaveBeenCalledWith(actor, testIdentity('portal'), 'Wrong alliance');
    expect(contentOf(calls[1]?.payload)).toBe(s.rejected('Ana (portal)'));
  });

  it('reads the person of a review button as a uuid or as the snowflake of a card published before', async () => {
    const { router, review } = setup();
    for (const arg of [testIdentity('target'), 'target']) {
      const { interaction } = fakeInteraction({ kind: 'button', customId: `members:approve:v1:${arg}` });
      await router.dispatch(interaction);
    }
    expect(review.approvalOptions.mock.calls).toEqual([
      [actor, testIdentity('target')],
      [actor, testIdentity('target')],
    ]);
  });

  it('answers a card whose person is gone as a request that is no longer pending', async () => {
    const { router, review } = setup();
    for (const customId of ['members:approve:v1:gone', 'members:reject:v1:gone']) {
      const { interaction, calls } = fakeInteraction({ kind: 'button', customId });
      await router.dispatch(interaction);
      expect(contentOf(calls[0]?.payload)).toBe(s.notPending);
    }
    expect(review.approvalOptions).not.toHaveBeenCalled();
    expect(review.checkCanReview).not.toHaveBeenCalled();
  });

  it('names a person without Discord by nickname in the approval answer', async () => {
    const { router, identities } = setup();
    identities.person.mockResolvedValueOnce({ id: testIdentity('portal'), discordUserId: null });
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: `members:approve-submit:v1:${testIdentity('portal')}`,
      fields: { rank: ['R2'] },
    });
    await router.dispatch(interaction);
    expect(contentOf(calls[1]?.payload)).toBe(s.approved('Ana (portal)', 'ELM', 'R2'));
  });
});
