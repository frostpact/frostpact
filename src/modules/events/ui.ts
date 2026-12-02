import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { encodeId } from '../../core/interactions/customId.ts';

export function eventsButton(
  action: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  args: readonly (string | number)[] = [],
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(encodeId('events', action, args))
    .setLabel(label)
    .setStyle(style);
}

/** A row for a private reply: buttons, or one select menu. */
export function row(
  ...components: MessageActionRowComponentBuilder[]
): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(components);
}

/** A row of buttons for a message in a channel. */
export function publicRow(...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(buttons);
}
