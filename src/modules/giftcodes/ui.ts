import {
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { GIFT_CODE_MAX_LENGTH, GIFT_CODE_MIN_LENGTH } from '../../adapters/giftCodes.ts';
import { encodeId } from '../../core/interactions/customId.ts';

export function giftcodesButton(
  action: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
): ButtonBuilder {
  return new ButtonBuilder().setCustomId(encodeId('giftcodes', action)).setLabel(label).setStyle(style);
}

/** The buttons of the panel in #gift-codes: Turn on / Turn off for all your accounts, and the form for the staff. */
export function panelButtons(): ButtonBuilder[] {
  return [
    giftcodesButton('on', 'Turn on', ButtonStyle.Success),
    giftcodesButton('off', 'Turn off'),
    giftcodesButton('add', 'Add a code', ButtonStyle.Primary),
  ];
}

export function addCodeModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('giftcodes', 'add-submit'))
    .setTitle('Add a gift code')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Gift code')
        .setDescription('Letters and digits, as written in game (e.g. VAX5g254j)')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('code')
            .setStyle(TextInputStyle.Short)
            .setMinLength(GIFT_CODE_MIN_LENGTH)
            .setMaxLength(GIFT_CODE_MAX_LENGTH),
        ),
    );
}
