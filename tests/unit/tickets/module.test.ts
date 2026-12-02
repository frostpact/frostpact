import { ApplicationFlags, ApplicationFlagsBitField } from 'discord.js';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import { Notices } from '../../../src/core/notices.ts';
import { PanelRegistry } from '../../../src/core/panels.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { TicketParticipants } from '../../../src/modules/tickets/participants.ts';
import { testIdentity } from '../../helpers/people.ts';
import { createTicketsModule } from '../../../src/modules/tickets/index.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';
import { TicketRepo } from '../../../src/modules/tickets/ticketRepo.ts';
import { TicketService } from '../../../src/modules/tickets/ticketService.ts';
import { customIdsOf } from '../../fakes/payload.ts';

function context(enabledModules = ['structure', 'members', 'events', 'tickets']) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const panels = new PanelRegistry();
  const scheduler = { register: vi.fn(), registerRecurring: vi.fn(), enqueue: vi.fn(async () => undefined) };
  const notReady = () => {
    throw new Error('not ready');
  };
  const ctx = {
    config: {
      enabledModules,
      whiteoutStatsApiKey: 'wos_test',
      gitSha: 'test',
      guildId: 'guild-1',
      adminRoleId: 'admin',
      maxFarmAccounts: 5,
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
    gateway: notReady,
    guild: notReady,
    userData: new UserDataRegistry(),
    notices: new Notices(),
  } as unknown as ModuleContext;
  return { ctx, panels, scheduler };
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * The context of onReady: #bot-log as a list, and the bot's application with these flags (an Error: reading the
 * application fails). The startup steps on the database are stubbed: they answer "nothing to do".
 */
function ready(flags: ApplicationFlags | Error) {
  const { ctx } = context();
  const notices: string[] = [];
  const application = {
    fetch: async () => {
      if (flags instanceof Error) throw flags;
      return { flags: new ApplicationFlagsBitField(flags) };
    },
  };
  Object.assign(ctx, {
    audit: { notify: vi.fn(async (text: string) => void notices.push(text)) },
    guild: () => ({ client: { application } }),
  });
  const reopen = vi.spyOn(TicketRepo.prototype, 'reopenInterrupted').mockResolvedValue(0);
  const recover = vi.spyOn(TicketService.prototype, 'recoverInactivity').mockResolvedValue(0);
  const tickets = createTicketsModule();
  tickets.register(ctx);
  return { start: () => tickets.onReady?.(ctx), notices, logger: ctx.logger, reopen, recover };
}

describe('tickets module', () => {
  it('provides the #open-a-ticket panel, the /ticket command and the inactivity job', async () => {
    const { ctx, panels, scheduler } = context();
    const tickets = createTicketsModule();
    tickets.register(ctx);
    expect(panels.kinds().has('tickets')).toBe(true);
    const panel = await panels.render('tickets', { allianceId: null });
    expect(panel.embeds?.[0]?.toJSON().title).toBe(s.panelTitle);
    expect(customIdsOf(panel)).toEqual([
      'tickets:open:v1:application',
      'tickets:open:v1:support',
      'tickets:open:v1:diplomacy',
      'tickets:open:v1:report',
    ]);
    expect(scheduler.register.mock.calls.map((c) => c[0])).toEqual(['tickets.inactivity']);
    expect(tickets.commands.map((c) => c.name)).toEqual(['ticket']);
  });

  it('registers its eraser for Delete my data', async () => {
    const { ctx } = context();
    const erase = vi.spyOn(TicketParticipants.prototype, 'eraseOf').mockResolvedValue(undefined);
    createTicketsModule().register(ctx);
    // The registered closure runs the participants' eraser for the person.
    const id = testIdentity('sasha');
    await expect(ctx.userData.erase(id, ctx.logger)).resolves.toEqual([]);
    expect(erase).toHaveBeenCalledWith(id);
  });

  it('does not start without the members module', () => {
    const { ctx } = context(['structure', 'tickets']);
    expect(() => createTicketsModule().register(ctx)).toThrow(/needs the members module/);
  });

  it('warns in the log and in #bot-log at startup when the Message Content intent is off, and only then', async () => {
    const off = ready(ApplicationFlags.GatewayGuildMembers);
    await off.start();
    expect(off.notices).toEqual([s.messageContentOff]);
    expect(off.logger.warn).toHaveBeenCalledWith(
      'the Message Content intent is off: ticket transcripts will miss what users wrote',
    );
    for (const flag of [
      ApplicationFlags.GatewayMessageContent,
      ApplicationFlags.GatewayMessageContentLimited,
    ]) {
      const on = ready(flag);
      await on.start();
      expect(on.notices).toEqual([]);
    }
  });

  it('starts when the application cannot be read for the Message Content check', async () => {
    const failing = ready(new Error('discord down'));
    await expect(failing.start()).resolves.toBeUndefined();
    expect(failing.notices).toEqual([]);
    expect(failing.logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      'Message Content intent check failed',
    );
  });

  it('starts when the tickets cannot be reopened or checked at startup, and says so in #bot-log', async () => {
    const failing = ready(ApplicationFlags.GatewayGuildMembers);
    failing.reopen.mockRejectedValue(new Error('connection reset'));
    failing.recover.mockRejectedValue(new Error('connection reset'));
    await expect(failing.start()).resolves.toBeUndefined();
    // Each step is tried, and the Message Content check still runs after them.
    expect(failing.notices).toEqual([s.reopenFailed, s.recoverFailed, s.messageContentOff]);
    expect(failing.logger.error).toHaveBeenCalledTimes(2);
  });
});
