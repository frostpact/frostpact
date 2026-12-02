import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { encodeId } from '../../core/interactions/customId.ts';

export { plain } from '../../core/text.ts';

export function membersButton(
  action: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  args: readonly (string | number)[] = [],
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(encodeId('members', action, args))
    .setLabel(label)
    .setStyle(style);
}

/** One row of buttons for a private reply. */
export function buttonRow(...buttons: ButtonBuilder[]): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(buttons);
}

/** Fallback form when Whiteout Stats has no data: the nickname, then the furnace level (main) or the state (farm). */
export function manualDetailsModal(
  customId: string,
  title: string,
  second: 'furnace' | 'state',
): ModalBuilder {
  const secondField =
    second === 'furnace'
      ? new LabelBuilder()
          .setLabel('Furnace level (optional)')
          .setDescription('e.g. F25 or FC5')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('furnace')
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
              .setMaxLength(6),
          )
      : new LabelBuilder()
          .setLabel('State')
          .setDescription('The state number of this account, e.g. 1234')
          .setTextInputComponent(
            new TextInputBuilder().setCustomId('state').setStyle(TextInputStyle.Short).setMaxLength(5),
          );
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('In-game nickname')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('nickname').setStyle(TextInputStyle.Short).setMaxLength(32),
        ),
      secondField,
    );
}
