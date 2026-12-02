import { ButtonStyle, type ButtonBuilder } from 'discord.js';
import type { BotModule } from '../../core/module.ts';
import { createEventsDeps } from './deps.ts';
import { EventService } from './eventService.ts';
import { eventCommands, registerManageHandlers } from './handlers/manage.ts';
import { registerRsvpHandlers } from './handlers/rsvp.ts';
import { registerWizardHandlers } from './handlers/wizard.ts';
import { OccurrenceService, registerOccurrenceJobs } from './occurrenceService.ts';
import { loadPresets } from './presets.ts';
import { RsvpService } from './rsvpService.ts';
import { eventsButton } from './ui.ts';
import { WizardService } from './wizardService.ts';

/** New event and Events: on each staff panel for its alliance, on the admin panel for the state events. */
export function eventButtons(allianceId: number | null): ButtonBuilder[] {
  const arg = allianceId ?? 'none';
  return [
    eventsButton('new', 'New event', ButtonStyle.Success, [arg]),
    eventsButton('list', 'Events', ButtonStyle.Secondary, [arg]),
  ];
}

export function createEventsModule(): BotModule {
  return {
    name: 'events',
    commands: eventCommands,
    register(ctx) {
      // Read once: a broken catalog stops the bot at startup, like the server template.
      const presets = loadPresets(ctx.config.configDir);
      const deps = createEventsDeps(ctx);
      const occurrences = new OccurrenceService(deps);
      const events = new EventService(deps, occurrences);
      const wizard = new WizardService({ sessions: ctx.sessions, presets, events, setup: ctx.setup });
      registerOccurrenceJobs(ctx.scheduler, occurrences);
      ctx.panels.addButtons('staff', 30, ({ allianceId }) => eventButtons(allianceId));
      ctx.panels.addButtons('admin', 30, () => eventButtons(null));
      registerWizardHandlers(ctx, wizard);
      registerManageHandlers(ctx, events, wizard);
      const rsvp = new RsvpService(deps, occurrences);
      // Delete my data and /unregister (members module) also delete the person's answers to events.
      ctx.userData.onErase('events', (identityId) => rsvp.eraseAnswers(identityId));
      registerRsvpHandlers(ctx, rsvp);
    },
  };
}
