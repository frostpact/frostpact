import {
  SlashCommandBuilder,
  type RepliableInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { optionalTextValue } from '../../../core/interactions/modalFields.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { coreStrings } from '../../../core/strings.ts';
import { REASON_MAX } from '../rules.ts';
import { suggestionsStrings as s } from '../strings.ts';
import type { SuggestionService } from '../suggestionService.ts';
import { isSuggestionStatus, SUGGESTION_STATUSES, type SuggestionStatus, type VoteValue } from '../types.ts';
import { newSuggestionModal, statusModal } from '../ui.ts';

export const suggestionCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Suggestions in #suggestions')
    .addSubcommand((sub) => sub.setName('new').setDescription('Post a suggestion (opens the form)'))
    .addSubcommand((sub) =>
      sub
        .setName('status')
        .setDescription('Set the status of this suggestion (R5, Moderator, Admin)')
        .addStringOption((o) =>
          o
            .setName('status')
            .setDescription('The new status')
            .setRequired(true)
            .addChoices(SUGGESTION_STATUSES.map((value) => ({ name: s.statusLabel[value], value }))),
        )
        .addStringOption((o) =>
          o
            .setName('reason')
            .setDescription('Shown in the post and sent to the author')
            .setMaxLength(REASON_MAX),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('author')
        .setDescription('Show who posted a suggestion (Admin, logged)')
        .addIntegerOption((o) =>
          o
            .setName('id')
            .setDescription('The number in the footer of the suggestion')
            .setRequired(true)
            .setMinValue(1),
        ),
    )
    .toJSON(),
];

function idArg(arg: string | undefined): number {
  const id = Number(arg);
  if (!Number.isInteger(id) || id <= 0) throw new UserFacingError(coreStrings.unknownInteraction);
  return id;
}

function voteArg(arg: string | undefined): VoteValue {
  if (arg === 'up') return 1;
  if (arg === 'down') return -1;
  throw new UserFacingError(coreStrings.unknownInteraction);
}

function statusArg(arg: string | null | undefined): SuggestionStatus {
  if (!arg || !isSuggestionStatus(arg)) throw new UserFacingError(coreStrings.unknownInteraction);
  return arg;
}

export function registerSuggestionHandlers(ctx: ModuleContext, service: SuggestionService): void {
  const { router, actors, identities } = ctx;

  // The checks run before the form (reads only), so nobody writes a suggestion they cannot post.
  const showNewForm = async (i: RepliableInteraction) => {
    if (!i.isButton() && !i.isChatInputCommand()) return;
    await service.prepareNew(await actors.fromInteraction(i));
    await i.showModal(newSuggestionModal());
  };

  router.component('suggestions:new', async (i) => {
    if (i.isButton()) await showNewForm(i);
  });

  router.component('suggestions:new-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const suggestion = await service.create(await actors.fromInteraction(i), {
      title: i.fields.getTextInputValue('title'),
      description: i.fields.getTextInputValue('description'),
      anonymous: i.fields.getStringSelectValues('anonymous')[0] === 'yes',
    });
    await respond(i, { content: s.created(suggestion.threadId) });
  });

  router.component('suggestions:vote', async (i, [id, value]) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const vote = await service.vote(await actors.fromInteraction(i), idArg(id), voteArg(value));
    await respond(i, { content: vote === null ? s.voteRemoved : s.voteSaved(vote) });
  });

  router.component('suggestions:status', async (i, [id]) => {
    if (!i.isButton()) return;
    const suggestion = await service.statusForm(await actors.fromInteraction(i), idArg(id));
    await i.showModal(statusModal(suggestion.id, suggestion.status));
  });

  router.component('suggestions:status-submit', async (i, [id]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const status = statusArg(i.fields.getStringSelectValues('status')[0]);
    await service.setStatus(
      await actors.fromInteraction(i),
      idArg(id),
      status,
      optionalTextValue(i, 'reason'),
    );
    await respond(i, { content: s.statusChanged(s.statusLabel[status]) });
  });

  router.command('suggestion', async (i) => {
    const sub = i.options.getSubcommand();
    if (sub === 'new') {
      await showNewForm(i);
      return;
    }
    const actor = await actors.fromInteraction(i);
    await deferEphemeral(i);
    if (sub === 'status') {
      // /suggestion status acts on the suggestion of the post it is used in.
      const suggestion = await service.inThread(i.channelId);
      const status = statusArg(i.options.getString('status', true));
      await service.setStatus(actor, suggestion.id, status, i.options.getString('reason') ?? '');
      await respond(i, { content: s.statusChanged(s.statusLabel[status]) });
      return;
    }
    if (sub === 'author') {
      const suggestion = await service.authorOf(actor, i.options.getInteger('id', true));
      const author = (await identities.person(suggestion.authorId)) ?? {
        id: suggestion.authorId,
        discordUserId: null,
      };
      const who = await identities.discordText(author);
      await respond(i, { content: s.authorIs(suggestion.id, who, suggestion.anonymous) });
      return;
    }
    throw new UserFacingError(coreStrings.unknownInteraction);
  });
}
