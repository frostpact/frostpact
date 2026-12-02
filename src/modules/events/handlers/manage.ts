import {
  ButtonStyle,
  SlashCommandBuilder,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  type SlashCommandIntegerOption,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { deferEphemeral, respond, type EphemeralPayload } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import type { Actor } from '../../../core/permissions.ts';
import { coreStrings } from '../../../core/strings.ts';
import { unix } from '../../structure/duration.ts';
import { structureStrings } from '../../structure/strings.ts';
import type { EventService } from '../eventService.ts';
import { eventCard, eventList, eventTitle } from '../render.ts';
import { eventsStrings as s } from '../strings.ts';
import { eventsButton, row } from '../ui.ts';
import type { WizardService } from '../wizardService.ts';
import { wizardFormModal } from '../wizardUi.ts';
import { panelAlliance, startWizard } from './wizard.ts';

/** The largest value of a Postgres integer: a bigger id would make the query fail. */
const MAX_EVENT_ID = 2_147_483_647;

const eventIdOption = (o: SlashCommandIntegerOption) =>
  o
    .setName('id')
    .setDescription('Event number (see /event list)')
    .setRequired(true)
    .setMinValue(1)
    .setMaxValue(MAX_EVENT_ID);

export const eventCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('event')
    .setDescription('Alliance events (R4/R5) and state events (Admins)')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create an event (opens the form)')
        .addStringOption((o) =>
          o.setName('alliance').setDescription('Alliance tag (default: yours)').setMaxLength(5),
        ),
    )
    .addSubcommand((sub) => sub.setName('list').setDescription('List the events you can manage'))
    .addSubcommand((sub) =>
      sub
        .setName('edit')
        .setDescription('Change the date, time, repeat or mention of an event')
        .addIntegerOption(eventIdOption),
    )
    .addSubcommand((sub) =>
      sub.setName('pause').setDescription('Stop scheduling new occurrences').addIntegerOption(eventIdOption),
    )
    .addSubcommand((sub) =>
      sub.setName('resume').setDescription('Schedule a paused event again').addIntegerOption(eventIdOption),
    )
    .addSubcommand((sub) =>
      sub
        .setName('skip-next')
        .setDescription('Cancel only the next occurrence')
        .addIntegerOption(eventIdOption),
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Delete an event and all its occurrences')
        .addIntegerOption(eventIdOption),
    )
    .toJSON(),
];

type CardAction = 'pause' | 'resume' | 'skip';

/** The event id in a button or in a select value. */
function eventArg(arg: string | undefined): number {
  const id = Number(arg);
  if (!Number.isInteger(id) || id <= 0) throw new UserFacingError(coreStrings.unknownInteraction);
  return id;
}

/** Pause, Resume and Skip next: one path for the commands and the card buttons. */
async function runAction(
  events: EventService,
  actor: Actor,
  action: CardAction,
  id: number,
  occurrenceId?: number,
): Promise<string> {
  switch (action) {
    case 'pause':
      return s.paused(eventTitle(await events.pause(actor, id)));
    case 'resume': {
      const { event, next } = await events.resume(actor, id);
      return s.resumed(eventTitle(event), next ? unix(next.startsAt) : null);
    }
    case 'skip': {
      const { event, skipped, next } =
        occurrenceId === undefined
          ? await events.skipNext(actor, id)
          : await events.cancelOccurrence(actor, id, occurrenceId);
      return s.skipped(eventTitle(event), unix(skipped), next ? unix(next.startsAt) : null);
    }
  }
}

function deleteQuestion(title: string, id: number): EphemeralPayload {
  return {
    content: s.confirmDelete(title),
    embeds: [],
    components: [
      row(
        eventsButton('delete-confirm', 'Delete event', ButtonStyle.Danger, [id]),
        eventsButton('card', 'Keep it', ButtonStyle.Secondary, [id]),
      ),
    ],
  };
}

/** The alliance of /event create: the tag given, or the alliance of the person. */
async function allianceOf(ctx: ModuleContext, actor: Actor, tag: string | null): Promise<number | null> {
  if (tag === null) return actor.allianceId;
  const alliance = await ctx.alliances.findByTag(tag);
  if (alliance?.status !== 'active')
    throw new UserFacingError(structureStrings.allianceNotFound(tag.toUpperCase()));
  return alliance.id;
}

export function registerManageHandlers(
  ctx: ModuleContext,
  events: EventService,
  wizard: WizardService,
): void {
  const { router, actors } = ctx;

  router.command('event', async (i) => {
    const sub = i.options.getSubcommand();
    const actor = await actors.fromInteraction(i);
    if (sub === 'edit') {
      // The form must be the first answer.
      const { sessionId, form } = await wizard.startEdit(actor, i.options.getInteger('id', true));
      await i.showModal(wizardFormModal(sessionId, form));
      return;
    }
    if (sub === 'create') {
      await startWizard(ctx, wizard, i, await allianceOf(ctx, actor, i.options.getString('alliance')));
      return;
    }
    await deferEphemeral(i);
    const id = i.options.getInteger('id') ?? 0;
    switch (sub) {
      case 'list':
        await respond(i, eventList(await events.list(actor, actor.isAdmin ? 'all' : actor.allianceId)));
        return;
      case 'pause':
        await respond(i, { content: await runAction(events, actor, 'pause', id) });
        return;
      case 'resume':
        await respond(i, { content: await runAction(events, actor, 'resume', id) });
        return;
      case 'skip-next':
        await respond(i, { content: await runAction(events, actor, 'skip', id) });
        return;
      case 'delete': {
        const { event } = await events.summary(actor, id);
        await respond(i, deleteQuestion(eventTitle(event), event.id));
        return;
      }
    }
  });

  router.component('events:list', async (i, [arg]) => {
    if (!i.isButton()) return;
    const actor = await actors.fromInteraction(i);
    await deferEphemeral(i);
    await respond(i, eventList(await events.list(actor, panelAlliance(arg))));
  });

  router.component('events:pick', async (i) => {
    if (!i.isStringSelectMenu()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    await respond(i, eventCard(await events.summary(actor, eventArg(i.values[0]))));
  });

  router.component('events:card', async (i, [arg]) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    await respond(i, eventCard(await events.summary(actor, eventArg(arg))));
  });

  router.component('events:edit', async (i, [arg]) => {
    if (!i.isButton()) return;
    const actor = await actors.fromInteraction(i);
    const { sessionId, form } = await wizard.startEdit(actor, eventArg(arg));
    await i.showModal(wizardFormModal(sessionId, form));
  });

  for (const action of ['pause', 'resume', 'skip'] as const) {
    router.component(`events:${action}`, async (i, [arg, occ]) => {
      if (!i.isButton()) return;
      await i.deferUpdate();
      const actor = await actors.fromInteraction(i);
      const id = eventArg(arg);
      // Skip next from a card names the occurrence it showed.
      const occurrenceId = action === 'skip' && occ !== undefined ? eventArg(occ) : undefined;
      const notice = await runAction(events, actor, action, id, occurrenceId);
      await respond(i, eventCard(await events.summary(actor, id), notice));
    });
  }

  // Cancel the announcement after an Edit: the button names the occurrence, not "the next one".
  router.component('events:skip-occ', async (i, [arg, occ]) => {
    if (!i.isButton()) return;
    const eventId = eventArg(arg);
    const occurrenceId = eventArg(occ);
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    const { event, skipped, next } = await events.cancelOccurrence(actor, eventId, occurrenceId);
    await respond(i, {
      content: s.skipped(eventTitle(event), unix(skipped), next ? unix(next.startsAt) : null),
      embeds: [],
      components: [],
    });
  });

  router.component('events:delete', async (i, [arg]) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    const { event } = await events.summary(actor, eventArg(arg));
    await respond(i, deleteQuestion(eventTitle(event), event.id));
  });

  router.component('events:delete-confirm', async (i, [arg]) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    const event = await events.remove(actor, eventArg(arg));
    await respond(i, { content: s.deleted(eventTitle(event)), embeds: [], components: [] });
  });
}
