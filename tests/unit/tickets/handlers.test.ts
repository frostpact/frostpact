import type { ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import type { AcceptService } from '../../../src/modules/tickets/acceptService.ts';
import type { CloseService } from '../../../src/modules/tickets/closeService.ts';
import { registerTicketHandlers, ticketCommands } from '../../../src/modules/tickets/handlers/tickets.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import type { TicketService } from '../../../src/modules/tickets/ticketService.ts';
import type { TicketRow } from '../../../src/modules/tickets/types.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';

const staff: Actor = {
  identityId: testIdentity('r4'),
  discordUserId: 'r4',
  isAdmin: false,
  isModerator: false,
  allianceId: 3,
  level: 4,
};
const OPENED = new Date('2026-12-01T10:00:00Z');
const ticket: TicketRow = {
  id: 42,
  type: 'application',
  authorId: testIdentity('g1'),
  allianceId: 3,
  channelId: 'ticket-ch',
  cardMessageId: 'card',
  status: 'open',
  claimedBy: null,
  form: {
    type: 'application',
    fid: '123456789',
    furnaceLevel: 25,
    why: 'Bears',
    discordName: 'Frosty',
    lookup: 'not_found',
    player: null,
    previouslyApproved: false,
  },
  lastActivityAt: OPENED,
  createdAt: OPENED,
  closedBy: null,
  closedAt: null,
  closeReason: null,
  transcriptMessageId: null,
};

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const tickets = {
    prepareOpen: vi.fn(async () => []),
    open: vi.fn(async () => ticket),
    inChannel: vi.fn(async (channelId: string | null) => {
      if (channelId !== 'ticket-ch') throw new UserFacingError(s.notATicket);
      return ticket;
    }),
    handled: vi.fn(async () => ticket),
    closable: vi.fn(async () => ticket),
    claim: vi.fn(async () => ({ ...ticket, claimedBy: testIdentity('r4') })),
    addUser: vi.fn(async () => undefined),
  };
  const close = { close: vi.fn(async () => ({ channelDeleted: true })) };
  const accept = {
    form: vi.fn(async () => ({ ranks: ['R1', 'R2', 'R3'], suggested: 'R1', nickname: 'Frosty' })),
    accept: vi.fn(async () => ({ who: '<@g1>', allianceTag: 'ELM', notes: [membersStrings.noteNoDm] })),
  };
  const identities = {
    forDiscord: vi.fn(async (id: string) => testIdentity(id)),
    discordText: vi.fn(async (p: { discordUserId: string | null }) => `<@${p.discordUserId}>`),
  };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => staff) },
    identities,
  } as unknown as ModuleContext;
  registerTicketHandlers(ctx, {
    tickets: tickets as unknown as TicketService,
    close: close as unknown as CloseService,
    accept: accept as unknown as AcceptService,
  });
  return { router, tickets, close, accept };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;

/** Spies on deferReply; vitest numbers the calls of all spies and mocks in one sequence (invocationCallOrder). */
const spyDefer = (fake: ReturnType<typeof fakeInteraction>) =>
  vi.spyOn(fake.interaction as unknown as { deferReply: (payload: unknown) => Promise<void> }, 'deferReply');
const modalOf = (payload: unknown) => (payload as ModalBuilder).toJSON();
const command = (subcommand: string, options: Record<string, unknown> = {}, channelId = 'ticket-ch') =>
  fakeInteraction({ kind: 'command', commandName: 'ticket', subcommand, options, channelId });

describe('ticket handlers', () => {
  it('has one /ticket command with the five subcommands', () => {
    const [ticketCommand] = ticketCommands;
    expect(ticketCommand?.name).toBe('ticket');
    expect(ticketCommand?.options?.map((o) => o.name)).toEqual(['open', 'claim', 'add', 'close', 'accept']);
  });

  it('opens the form of the panel button and of /ticket open as the first answer, after the checks', async () => {
    const { router, tickets } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'tickets:open:v1:support' });
    await router.dispatch(button.interaction);
    expect(tickets.prepareOpen).toHaveBeenCalledWith(staff, 'support');
    expect(button.calls.map((c) => c.method)).toEqual(['showModal']);
    expect(modalOf(button.calls[0]?.payload).custom_id).toBe('tickets:open-submit:v1:support');
    const slash = command('open', { type: 'report' }, 'anywhere');
    await router.dispatch(slash.interaction);
    expect(modalOf(slash.calls[0]?.payload).custom_id).toBe('tickets:open-submit:v1:report');
    tickets.prepareOpen.mockRejectedValueOnce(new UserFacingError(s.needsVisitor));
    const refused = fakeInteraction({ kind: 'button', customId: 'tickets:open:v1:support' });
    await router.dispatch(refused.interaction);
    expect(refused.calls.map((c) => [c.method, contentOf(c.payload)])).toEqual([['reply', s.needsVisitor]]);
  });

  it('reads each form and answers with the link to the new channel', async () => {
    const { router, tickets } = setup();
    const application = fakeInteraction({
      kind: 'modal',
      customId: 'tickets:open-submit:v1:application',
      fields: { alliance: ['3'], fid: '123456789', furnace: 'F25', why: 'Bears' },
    });
    await router.dispatch(application.interaction);
    expect(tickets.open).toHaveBeenLastCalledWith(staff, {
      type: 'application',
      allianceId: 3,
      fid: '123456789',
      furnace: 'F25',
      why: 'Bears',
    });
    expect(application.calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(application.calls[1]?.payload)).toBe(s.opened('ticket-ch'));
    const report = fakeInteraction({
      kind: 'modal',
      customId: 'tickets:open-submit:v1:report',
      fields: { reported: ['u9'], what: 'Spam' },
    });
    await router.dispatch(report.interaction);
    expect(tickets.open).toHaveBeenLastCalledWith(staff, {
      type: 'report',
      reportedUserId: 'u9',
      what: 'Spam',
    });
    const diplomacy = fakeInteraction({
      kind: 'modal',
      customId: 'tickets:open-submit:v1:diplomacy',
      fields: { allianceState: 'XYZ 9', topic: 'NAP', message: 'Hi' },
    });
    await router.dispatch(diplomacy.interaction);
    expect(tickets.open).toHaveBeenLastCalledWith(staff, {
      type: 'diplomacy',
      allianceState: 'XYZ 9',
      topic: 'NAP',
      message: 'Hi',
    });
  });

  it('defers the answer before calling the service, on every form, button and subcommand that defers', async () => {
    const { router, tickets, close, accept } = setup();
    const modal = (customId: string, fields: Record<string, string | string[]>) =>
      fakeInteraction({ kind: 'modal', customId, fields });
    const cases = [
      [modal('tickets:open-submit:v1:support', { topic: 'Nick', description: 'Wrong' }), tickets.open],
      [fakeInteraction({ kind: 'button', customId: 'tickets:claim:v1:42' }), tickets.claim],
      [modal('tickets:add-submit:v1:42', { user: ['u9'] }), tickets.addUser],
      [modal('tickets:close-submit:v1:42', { reason: 'Done' }), close.close],
      [modal('tickets:accept-submit:v1:42', { rank: ['R2'], nickname: 'Frosty' }), accept.accept],
      [command('claim'), tickets.claim],
      [command('add', { user: { id: 'u8' } }), tickets.addUser],
      [command('close', { reason: 'Done' }), close.close],
    ] as const;
    for (const [fake, service] of cases) {
      const defer = spyDefer(fake);
      await router.dispatch(fake.interaction);
      expect(defer).toHaveBeenCalledTimes(1);
      expect(defer.mock.invocationCallOrder[0]).toBeLessThan(service.mock.invocationCallOrder.at(-1) ?? 0);
    }
  });

  it('Claim and /ticket claim use the same service', async () => {
    const { router, tickets } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'tickets:claim:v1:42' });
    await router.dispatch(button.interaction);
    expect(contentOf(button.calls.at(-1)?.payload)).toBe(s.claimed);
    await router.dispatch(command('claim').interaction);
    expect(tickets.claim.mock.calls).toEqual([
      [staff, 42],
      [staff, 42],
    ]);
    const outside = command('claim', {}, 'general');
    await router.dispatch(outside.interaction);
    expect(contentOf(outside.calls.at(-1)?.payload)).toBe(s.notATicket);
  });

  it('Add user opens a user picker, /ticket add takes the user directly', async () => {
    const { router, tickets } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'tickets:add:v1:42' });
    await router.dispatch(button.interaction);
    expect(modalOf(button.calls[0]?.payload).custom_id).toBe('tickets:add-submit:v1:42');
    const submit = fakeInteraction({
      kind: 'modal',
      customId: 'tickets:add-submit:v1:42',
      fields: { user: ['u9'] },
    });
    await router.dispatch(submit.interaction);
    await router.dispatch(command('add', { user: { id: 'u8' } }).interaction);
    expect(tickets.addUser.mock.calls).toEqual([
      [staff, 42, personOf('u9')],
      [staff, 42, personOf('u8')],
    ]);
    expect(contentOf(submit.calls.at(-1)?.payload)).toBe(s.added('<@u9>'));
  });

  it('Close asks the reason, and nothing is answered once the channel is gone', async () => {
    const { router, close } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'tickets:close:v1:42' });
    await router.dispatch(button.interaction);
    expect(modalOf(button.calls[0]?.payload).custom_id).toBe('tickets:close-submit:v1:42');
    const submit = fakeInteraction({
      kind: 'modal',
      customId: 'tickets:close-submit:v1:42',
      fields: { reason: 'Done' },
    });
    await router.dispatch(submit.interaction);
    expect(close.close).toHaveBeenLastCalledWith(staff, 42, 'Done');
    expect(submit.calls.map((c) => c.method)).toEqual(['deferReply']);
    close.close.mockResolvedValueOnce({ channelDeleted: false });
    const kept = command('close', { reason: 'Done' });
    await router.dispatch(kept.interaction);
    expect(contentOf(kept.calls.at(-1)?.payload)).toBe(s.channelKept);
  });

  it('Accept & register opens the rank form, and /ticket accept the same one', async () => {
    const { router, accept } = setup();
    const button = fakeInteraction({ kind: 'button', customId: 'tickets:accept:v1:42' });
    await router.dispatch(button.interaction);
    expect(button.calls.map((c) => c.method)).toEqual(['showModal']);
    const slash = command('accept');
    await router.dispatch(slash.interaction);
    expect(slash.calls.map((c) => c.method)).toEqual(['showModal']);
    expect(accept.form.mock.calls).toEqual([
      [staff, 42],
      [staff, 42],
    ]);
    const submit = fakeInteraction({
      kind: 'modal',
      customId: 'tickets:accept-submit:v1:42',
      fields: { rank: ['R2'], nickname: 'Frosty King' },
    });
    await router.dispatch(submit.interaction);
    expect(accept.accept).toHaveBeenCalledWith(staff, 42, 'R2', 'Frosty King');
    expect(contentOf(submit.calls.at(-1)?.payload)).toBe(
      membersStrings.withNotes(s.accepted('<@g1>', 'ELM', 'R2'), [membersStrings.noteNoDm]),
    );
  });
});
