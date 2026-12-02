import {
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { encodeId } from '../../core/interactions/customId.ts';
import { DESCRIPTION_MAX, REASON_MAX, TITLE_MAX } from './rules.ts';
import { suggestionsStrings as s } from './strings.ts';
import { SUGGESTION_STATUSES, type SuggestionStatus } from './types.ts';

export function suggestionsButton(
  action: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  args: readonly (string | number)[] = [],
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(encodeId('suggestions', action, args))
    .setLabel(label)
    .setStyle(style);
}

/** The button of the pinned post in #suggestions. */
export function panelButtons(): ButtonBuilder[] {
  return [suggestionsButton('new', 'New suggestion', ButtonStyle.Primary)];
}

/** Title (the title of the post) · Description · Post anonymously, No by default. */
export function newSuggestionModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('suggestions', 'new-submit'))
    .setTitle('New suggestion')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Title')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setMaxLength(TITLE_MAX),
        ),
      new LabelBuilder()
        .setLabel('Description')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('description')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(DESCRIPTION_MAX),
        ),
      new LabelBuilder()
        .setLabel('Post anonymously')
        .setDescription('Only the Admins can find out who wrote an anonymous suggestion')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('anonymous')
            .addOptions({ label: 'No', value: 'no', default: true }, { label: 'Yes', value: 'yes' }),
        ),
    );
}

/** Every status, also back to an earlier one, and an optional reason. */
export function statusModal(id: number, current: SuggestionStatus): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('suggestions', 'status-submit', [id]))
    .setTitle('Change status')
    .addLabelComponents(
      new LabelBuilder().setLabel('Status').setStringSelectMenuComponent(
        new StringSelectMenuBuilder().setCustomId('status').addOptions(
          SUGGESTION_STATUSES.map((status) => ({
            label: s.statusLabel[status],
            value: status,
            default: status === current,
          })),
        ),
      ),
      new LabelBuilder()
        .setLabel('Reason')
        .setDescription('Optional: shown in the post and sent to the author')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('reason')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(REASON_MAX)
            .setRequired(false),
        ),
    );
}
