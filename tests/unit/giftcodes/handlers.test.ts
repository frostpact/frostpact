import type { ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import type { AddResult, GiftCodeService } from '../../../src/modules/giftcodes/giftCodeService.ts';
import {
  giftcodeCommands,
  registerGiftcodeHandlers,
} from '../../../src/modules/giftcodes/handlers/giftcodes.ts';
import { giftcodesStrings as s } from '../../../src/modules/giftcodes/strings.ts';
import type { GiftCodeRow } from '../../../src/modules/giftcodes/types.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';

const r4: Actor = {
  identityId: testIdentity('r4'),
  discordUserId: 'r4',
  isAdmin: false,
  isModerator: false,
  allianceId: 3,
  level: 4,
};
const member: Actor = { ...r4, identityId: testIdentity('m1'), discordUserId: 'm1', level: 1 };
const code: GiftCodeRow = {
  code: 'ELM2026',
  source: 'manual',
  addedBy: testIdentity('r4'),
  status: 'validating',
  firstSeenAt: new Date('2026-12-01T10:00:00Z'),
  validatedAt: null,
  progressMessageId: null,
  attempts: 0,
  nextAttemptAt: null,
};

function setup(actor: Actor = r4) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const service = {
    setMine: vi.fn(async () => ({ count: 2, paused: false })),
    backfillDays: vi.fn(() => 14),
    redeems: vi.fn(() => true),
    add: vi.fn(async (): Promise<AddResult> => ({ added: true, code, paused: false })),
    pause: vi.fn(async () => undefined),
    resume: vi.fn(async () => undefined),
  };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    identities: { forDiscord: vi.fn(async (id: string) => personOf(id).id) },
  } as unknown as ModuleContext;
  registerGiftcodeHandlers(ctx, service as unknown as GiftCodeService);
  return { router, service };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;

/** Spies on deferReply; vitest numbers the calls of all spies and mocks in one sequence (invocationCallOrder). */
const spyDefer = (fake: ReturnType<typeof fakeInteraction>) =>
  vi.spyOn(fake.interaction as unknown as { deferReply: (payload: unknown) => Promise<void> }, 'deferReply');
const command = (subcommand: string, options: Record<string, unknown> = {}) =>
  fakeInteraction({ kind: 'command', commandName: 'giftcode', subcommand, options });

describe('gift code handlers', () => {
  it('has one /giftcode command with add, pause and resume', () => {
    const [giftcode] = giftcodeCommands;
    expect(giftcode?.name).toBe('giftcode');
    expect(giftcode?.options?.map((o) => o.name)).toEqual(['add', 'pause', 'resume']);
  });

  it('turns gift codes on and off for all your accounts from the panel', async () => {
    const { router, service } = setup(member);
    const on = fakeInteraction({ kind: 'button', customId: 'giftcodes:on:v1', userId: 'm1' });
    await router.dispatch(on.interaction);
    expect(service.setMine).toHaveBeenLastCalledWith(testIdentity('m1'), true);
    expect(on.calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(on.calls[1]?.payload)).toBe(s.turnedOn(2, 14));
    const off = fakeInteraction({ kind: 'button', customId: 'giftcodes:off:v1', userId: 'm1' });
    await router.dispatch(off.interaction);
    expect(service.setMine).toHaveBeenLastCalledWith(testIdentity('m1'), false);
    expect(contentOf(off.calls[1]?.payload)).toBe(membersStrings.giftcodesSet(false, 2));
  });

  it('opens the Add a code form as the first answer, for R4s and up only', async () => {
    const staff = setup(r4);
    const button = fakeInteraction({ kind: 'button', customId: 'giftcodes:add:v1' });
    await staff.router.dispatch(button.interaction);
    expect(button.calls.map((c) => c.method)).toEqual(['showModal']);
    const modal = (button.calls[0]?.payload as ModalBuilder).toJSON();
    expect(modal.custom_id).toBe('giftcodes:add-submit:v1');
    expect(JSON.stringify(modal)).toContain('"custom_id":"code"');
    const refused = fakeInteraction({ kind: 'button', customId: 'giftcodes:add:v1' });
    await setup(member).router.dispatch(refused.interaction);
    expect(refused.calls.map((c) => [c.method, contentOf(c.payload)])).toEqual([['reply', s.staffOnly]]);
  });

  it('adds the code from the form or /giftcode add, and says when it was already known', async () => {
    const { router, service } = setup(r4);
    const submit = fakeInteraction({
      kind: 'modal',
      customId: 'giftcodes:add-submit:v1',
      fields: { code: ' ELM2026 ' },
    });
    await router.dispatch(submit.interaction);
    expect(service.add).toHaveBeenLastCalledWith(r4, ' ELM2026 ');
    expect(submit.calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(submit.calls[1]?.payload)).toBe(s.codeAdded('ELM2026'));
    service.add.mockResolvedValueOnce({ added: false, code: { ...code, status: 'completed' } });
    const slash = command('add', { code: 'ELM2026' });
    await router.dispatch(slash.interaction);
    expect(service.add).toHaveBeenLastCalledWith(r4, 'ELM2026');
    expect(contentOf(slash.calls.at(-1)?.payload)).toBe(s.codeKnown('ELM2026', s.statusLabel.completed));
    service.add.mockRejectedValueOnce(new UserFacingError(s.invalidCode));
    const bad = command('add', { code: 'x' });
    await router.dispatch(bad.interaction);
    expect(contentOf(bad.calls.at(-1)?.payload)).toBe(s.invalidCode);
  });

  it('says that the queue is paused under a new code and under Turn on', async () => {
    const { router, service } = setup(r4);
    service.add.mockResolvedValueOnce({ added: true, code, paused: true });
    const slash = command('add', { code: 'ELM2026' });
    await router.dispatch(slash.interaction);
    expect(contentOf(slash.calls.at(-1)?.payload)).toBe(`${s.codeAdded('ELM2026')}\n${s.queuePaused}`);
    expect(s.queuePaused).toBe('The queue is paused: codes are redeemed when an Admin resumes it.');
    service.setMine.mockResolvedValueOnce({ count: 2, paused: true });
    const on = fakeInteraction({ kind: 'button', customId: 'giftcodes:on:v1', userId: 'r4' });
    await router.dispatch(on.interaction);
    expect(contentOf(on.calls.at(-1)?.payload)).toBe(`${s.turnedOn(2, 14)}\n${s.queuePaused}`);
  });

  it('defers the answer before calling the service, on the buttons, the form and /giftcode add', async () => {
    const { router, service } = setup(r4);
    const cases = [
      [fakeInteraction({ kind: 'button', customId: 'giftcodes:on:v1' }), service.setMine],
      [fakeInteraction({ kind: 'button', customId: 'giftcodes:off:v1' }), service.setMine],
      [
        fakeInteraction({ kind: 'modal', customId: 'giftcodes:add-submit:v1', fields: { code: 'ELM2026' } }),
        service.add,
      ],
      [command('add', { code: 'ELM2026' }), service.add],
    ] as const;
    for (const [fake, called] of cases) {
      const defer = spyDefer(fake);
      await router.dispatch(fake.interaction);
      expect(defer).toHaveBeenCalledTimes(1);
      expect(defer.mock.invocationCallOrder[0]).toBeLessThan(called.mock.invocationCallOrder.at(-1) ?? 0);
    }
  });

  it('pauses and resumes the queue with /giftcode', async () => {
    const { router, service } = setup(r4);
    const pause = command('pause');
    await router.dispatch(pause.interaction);
    expect(service.pause).toHaveBeenCalledWith(r4);
    expect(contentOf(pause.calls.at(-1)?.payload)).toBe(s.paused);
    const resume = command('resume');
    await router.dispatch(resume.interaction);
    expect(service.resume).toHaveBeenCalledWith(r4);
    expect(contentOf(resume.calls.at(-1)?.payload)).toBe(s.resumed);
    service.pause.mockRejectedValueOnce(new UserFacingError(coreStrings.noPermission));
    const refused = command('pause');
    await router.dispatch(refused.interaction);
    expect(contentOf(refused.calls.at(-1)?.payload)).toBe(coreStrings.noPermission);
  });

  it('answers Turn on and Turn off that redemption is not configured, without a sign key', async () => {
    const { router, service } = setup(member);
    service.setMine.mockRejectedValue(new UserFacingError(membersStrings.giftcodesNotConfigured));
    for (const customId of ['giftcodes:on:v1', 'giftcodes:off:v1']) {
      const press = fakeInteraction({ kind: 'button', customId, userId: 'm1' });
      await router.dispatch(press.interaction);
      expect(contentOf(press.calls.at(-1)?.payload)).toBe(
        "Automatic gift code redemption isn't configured on this installation: redeem your codes yourself in game.",
      );
    }
  });

  it('says that a new code was posted, without a sign key', async () => {
    const { router, service } = setup(r4);
    service.redeems.mockReturnValue(false);
    const slash = command('add', { code: code.code });
    await router.dispatch(slash.interaction);
    expect(contentOf(slash.calls.at(-1)?.payload)).toBe(
      `✅ Code **${code.code}** added and posted in #gift-codes.`,
    );
    service.add.mockResolvedValueOnce({ added: false, code });
    const again = command('add', { code: code.code });
    await router.dispatch(again.interaction);
    expect(contentOf(again.calls.at(-1)?.payload)).toBe(`Code **${code.code}** is already known (posted).`);
  });
});
