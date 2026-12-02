import { ButtonBuilder, ButtonStyle } from 'discord.js';
import { encodeId } from '../../core/interactions/customId.ts';

export function actionButton(
  action: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  args: readonly (string | number)[] = [],
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(encodeId('structure', action, args))
    .setLabel(label)
    .setStyle(style);
}
