import {
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} from 'discord.js';
import { encodeId } from '../../core/interactions/customId.ts';
import { NICKNAME_MAX } from '../members/rules.ts';
import type { Alliance } from '../structure/allianceRepo.ts';
import { FIELDS, type FieldSpec } from './forms.ts';
import { ticketsStrings as s } from './strings.ts';
import type { AcceptForm, TicketType } from './types.ts';

export const REASON_MAX = 500;

export function ticketsButton(
  action: string,
  label: string,
  style: ButtonStyle = ButtonStyle.Secondary,
  args: readonly (string | number)[] = [],
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(encodeId('tickets', action, args))
    .setLabel(label)
    .setStyle(style);
}

/** The buttons of #open-a-ticket. */
export function panelButtons(): ButtonBuilder[] {
  return [
    ticketsButton('open', 'Apply to join', ButtonStyle.Success, ['application']),
    ticketsButton('open', 'Member support', ButtonStyle.Primary, ['support']),
    ticketsButton('open', 'Diplomacy', ButtonStyle.Secondary, ['diplomacy']),
    ticketsButton('open', 'Report to staff', ButtonStyle.Danger, ['report']),
  ];
}

function textField(id: string, field: FieldSpec, style: TextInputStyle, description?: string): LabelBuilder {
  const label = new LabelBuilder()
    .setLabel(field.label)
    .setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setMaxLength(field.max));
  return description ? label.setDescription(description) : label;
}

/** The form of each ticket type, at most 5 components as Discord allows. */
export function openModal(type: TicketType, alliances: readonly Alliance[]): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(encodeId('tickets', 'open-submit', [type]))
    .setTitle(s.typeLabel[type]);
  switch (type) {
    case 'application':
      return modal.addLabelComponents(
        new LabelBuilder().setLabel('Alliance').setStringSelectMenuComponent(
          new StringSelectMenuBuilder().setCustomId('alliance').addOptions(
            alliances.map((a) => ({
              label: `${a.tag} · ${a.name}`.slice(0, 100),
              value: String(a.id),
              default: alliances.length === 1 || a.kind === 'main',
            })),
          ),
        ),
        new LabelBuilder()
          .setLabel('Player ID')
          .setDescription('In game: tap your avatar, the ID is under your name')
          .setTextInputComponent(
            new TextInputBuilder()
              .setCustomId('fid')
              .setStyle(TextInputStyle.Short)
              .setMinLength(6)
              .setMaxLength(12),
          ),
        new LabelBuilder()
          .setLabel('Furnace level')
          .setDescription('e.g. F25 or FC5')
          .setTextInputComponent(
            new TextInputBuilder().setCustomId('furnace').setStyle(TextInputStyle.Short).setMaxLength(6),
          ),
        textField('why', FIELDS.why, TextInputStyle.Paragraph),
      );
    case 'support':
      return modal.addLabelComponents(
        textField('topic', FIELDS.topic, TextInputStyle.Short),
        textField('description', FIELDS.description, TextInputStyle.Paragraph),
      );
    case 'diplomacy':
      return modal.addLabelComponents(
        textField('allianceState', FIELDS.allianceState, TextInputStyle.Short, 'e.g. ABC, state 1234'),
        textField('topic', FIELDS.topic, TextInputStyle.Short),
        textField('message', FIELDS.message, TextInputStyle.Paragraph),
      );
    case 'report':
      return modal.addLabelComponents(
        new LabelBuilder()
          .setLabel('Reported user')
          .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('reported').setMaxValues(1)),
        textField('what', FIELDS.what, TextInputStyle.Paragraph, 'Only the Admins will read this'),
      );
  }
}

export function addUserModal(ticketId: number): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('tickets', 'add-submit', [ticketId]))
    .setTitle('Add a user to the ticket')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('User')
        .setDescription('They will see this ticket and can write in it')
        .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('user').setMaxValues(1)),
    );
}

export function closeModal(ticketId: number): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('tickets', 'close-submit', [ticketId]))
    .setTitle('Close ticket')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Reason')
        .setDescription('Sent to the author by DM and saved with the transcript')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('reason')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(REASON_MAX),
        ),
    );
}

/** The rank and, when Whiteout Stats did not find the player, the nickname to register. */
export function acceptModal(ticketId: number, form: AcceptForm): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(encodeId('tickets', 'accept-submit', [ticketId]))
    .setTitle('Accept & register')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Rank')
        .setDescription('You can only give ranks below your own')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('rank')
            .addOptions(form.ranks.map((r) => ({ label: r, value: r, default: r === form.suggested }))),
        ),
    );
  if (form.nickname === null) return modal;
  const input = new TextInputBuilder()
    .setCustomId('nickname')
    .setStyle(TextInputStyle.Short)
    .setMaxLength(NICKNAME_MAX);
  return modal.addLabelComponents(
    new LabelBuilder()
      .setLabel('In-game nickname')
      .setDescription('Not found on Whiteout Stats: check it with the applicant')
      .setTextInputComponent(form.nickname === '' ? input : input.setValue(form.nickname)),
  );
}
