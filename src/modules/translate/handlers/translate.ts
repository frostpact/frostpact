import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  SlashCommandBuilder,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { InteractionRouter } from '../../../core/interactions/router.ts';
import { COMMAND_LANGUAGES, languageForLocale } from '../languages.ts';
import { privateReply } from '../render.ts';
import { translateStrings as s } from '../strings.ts';
import type { TranslateService } from '../translateService.ts';

/** The longest text /translate takes: a Discord message without Nitro. */
export const COMMAND_TEXT_MAX = 2000;

export const translateCommands: RESTPostAPIApplicationCommandsJSONBody[] = [
  // Message menu → Apps → Translate to my language: the main way.
  new ContextMenuCommandBuilder().setName(s.menuCommand).setType(ApplicationCommandType.Message).toJSON(),
  new SlashCommandBuilder()
    .setName('translate')
    .setDescription('Translate a text, e.g. for diplomacy (only you see the translation)')
    .addStringOption((o) =>
      o
        .setName('text')
        .setDescription('The text to translate')
        .setRequired(true)
        .setMaxLength(COMMAND_TEXT_MAX),
    )
    .addStringOption((o) =>
      o
        .setName('to')
        .setDescription('The language (default: the language of your Discord)')
        .addChoices(...COMMAND_LANGUAGES.map((language) => ({ name: language, value: language }))),
    )
    .toJSON(),
];

export function registerTranslateHandlers(
  router: InteractionRouter,
  service: TranslateService,
  identities: IdentityRepo,
): void {
  router.messageCommand(s.menuCommand, async (i) => {
    await deferEphemeral(i);
    const targetLanguage = languageForLocale(i.locale);
    const message = i.targetMessage;
    const outcome = await service.translate({
      identityId: await identities.forDiscord(i.user.id),
      mode: 'menu',
      text: message.content,
      targetLanguage,
      // A bot or webhook author gets an identity too: its id is a snowflake like any other.
      message: { id: message.id, authorId: await identities.forDiscord(message.author.id) },
    });
    await respond(i, privateReply(outcome, targetLanguage, service.limitPerHour));
  });

  router.command('translate', async (i) => {
    await deferEphemeral(i);
    const to = i.options.getString('to');
    // Discord only sends one of the choices; anything else falls back to the user's language.
    const targetLanguage = to !== null && COMMAND_LANGUAGES.includes(to) ? to : languageForLocale(i.locale);
    const outcome = await service.translate({
      identityId: await identities.forDiscord(i.user.id),
      mode: 'command',
      text: i.options.getString('text', true),
      targetLanguage,
    });
    await respond(i, privateReply(outcome, targetLanguage, service.limitPerHour));
  });
}
