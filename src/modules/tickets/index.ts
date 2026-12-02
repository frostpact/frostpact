import { EmbedBuilder } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import { bestEffort } from '../members/bestEffort.ts';
import { createMembersDeps } from '../members/deps.ts';
import { ReviewService } from '../members/reviewService.ts';
import { AcceptService } from './acceptService.ts';
import { CloseService } from './closeService.ts';
import { createTicketsDeps } from './deps.ts';
import { registerTicketHandlers, ticketCommands } from './handlers/tickets.ts';
import { messageContentEnabled } from './intents.ts';
import { TICKET_COLOR } from './render.ts';
import { ticketsStrings as s } from './strings.ts';
import type { TicketRepo } from './ticketRepo.ts';
import { INACTIVITY_JOB, TicketService } from './ticketService.ts';
import { panelButtons } from './ui.ts';

export function createTicketsModule(): BotModule {
  let repo: TicketRepo | undefined;
  let service: TicketService | undefined;
  return {
    name: 'tickets',
    commands: ticketCommands,
    register(ctx) {
      // Accept & register approves members with the rules and services of the members module.
      if (!ctx.config.enabledModules.includes('members')) {
        throw new Error('The tickets module needs the members module: add members to ENABLED_MODULES');
      }
      const members = createMembersDeps(ctx);
      const deps = createTicketsDeps(ctx);
      repo = deps.repo;
      ctx.userData.onErase('tickets', (identityId) => deps.participants.eraseOf(identityId));
      const tickets = new TicketService(deps);
      service = tickets;
      ctx.panels.defineHeader('tickets', () =>
        new EmbedBuilder().setTitle(s.panelTitle).setDescription(s.panelBody).setColor(TICKET_COLOR),
      );
      ctx.panels.addButtons('tickets', 10, () => panelButtons());
      ctx.scheduler.register(INACTIVITY_JOB, (payload, job) => tickets.handleInactivity(payload, job.now));
      registerTicketHandlers(ctx, {
        tickets,
        close: new CloseService(deps, tickets),
        accept: new AcceptService(deps, tickets, new ReviewService(members)),
      });
    },
    async onReady(ctx) {
      // Each step is logged and posted in #bot-log when it fails; the bot starts anyway.
      try {
        const reopened = (await repo?.reopenInterrupted()) ?? 0;
        if (reopened > 0)
          ctx.logger.info({ reopened }, 'tickets left closing by the last run are open again');
      } catch (err) {
        ctx.logger.error({ err }, 'could not reopen the tickets left closing by the last run');
        await ctx.audit.notify(s.reopenFailed);
      }
      try {
        const queued = (await service?.recoverInactivity(new Date())) ?? 0;
        if (queued > 0) ctx.logger.info({ queued }, 'tickets without an inactivity check have one again');
      } catch (err) {
        ctx.logger.error({ err }, 'could not queue the missing inactivity checks of the tickets');
        await ctx.audit.notify(s.recoverFailed);
      }
      await bestEffort(ctx.logger, 'Message Content intent check', async () => {
        const application = await ctx.guild().client.application?.fetch();
        if (application?.flags && messageContentEnabled(application.flags)) return;
        ctx.logger.warn('the Message Content intent is off: ticket transcripts will miss what users wrote');
        await ctx.audit.notify(s.messageContentOff);
      });
    },
  };
}
