import {
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { encodeId } from '../../core/interactions/customId.ts';
import type { EphemeralPayload } from '../../core/interactions/respond.ts';
import { unix } from '../structure/duration.ts';
import { formatRecurrence, formatReminders } from './recurrence.ts';
import { announcementEmbed } from './render.ts';
import { eventsStrings as s } from './strings.ts';
import { eventsButton, row } from './ui.ts';
import type { PresetChoice, WizardForm, WizardPreview } from './wizardService.ts';

/** Step 1: the menu of presets; Next opens the form once one is picked. */
export function wizardStart(
  sessionId: string,
  choices: readonly PresetChoice[],
  picked: string | null,
): EphemeralPayload {
  const select = new StringSelectMenuBuilder()
    .setCustomId(encodeId('events', 'wiz-pick', [sessionId]))
    .setPlaceholder('Pick an event')
    .addOptions(
      choices.map((c) => ({
        label: c.label,
        value: c.value,
        description: c.description,
        emoji: { name: c.emoji },
        default: c.value === picked,
      })),
    );
  return {
    content: s.wizardStep1,
    embeds: [],
    components: [
      row(select),
      row(
        eventsButton('wiz-next', 'Next', ButtonStyle.Primary, [sessionId]).setDisabled(picked === null),
        eventsButton('wiz-cancel', 'Cancel', ButtonStyle.Secondary, [sessionId]),
      ),
    ],
  };
}

/** Step 2: date, time and recurrence in UTC; custom events also have the name and the duration. */
export function wizardFormModal(sessionId: string, form: WizardForm): ModalBuilder {
  const input = (id: string, value: string, maxLength: number) => {
    const text = new TextInputBuilder()
      .setCustomId(id)
      .setStyle(TextInputStyle.Short)
      .setMaxLength(maxLength);
    return value === '' ? text : text.setValue(value);
  };
  const modal = new ModalBuilder()
    .setCustomId(encodeId('events', 'wiz-form', [sessionId]))
    .setTitle(form.mode === 'edit' ? 'Edit schedule (UTC)' : 'When is it? (UTC)');
  if (form.custom) {
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Event name').setTextInputComponent(input('name', form.values.name, 50)),
      new LabelBuilder()
        .setLabel('Duration (minutes)')
        .setTextInputComponent(input('duration', form.values.duration, 4)),
    );
  }
  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel('Date of the first occurrence (UTC)')
      .setDescription('YYYY-MM-DD, e.g. 2026-12-01')
      .setTextInputComponent(input('date', form.values.date, 10)),
    new LabelBuilder()
      .setLabel('Start time (UTC, game time)')
      .setDescription('HH:MM, 24 hours, e.g. 18:30')
      .setTextInputComponent(input('time', form.values.time, 5)),
    new LabelBuilder()
      .setLabel('Repeat')
      .setDescription('once · daily · every 2 days · weekly · weekly tue,thu')
      .setTextInputComponent(input('repeat', form.values.repeat, 40)),
  );
  return modal;
}

/** Step 3: the real announcement as a preview, the mention switch, Back · Cancel · Confirm. */
export function wizardPreview(p: WizardPreview): EphemeralPayload {
  const lines = [
    p.mode === 'create' ? s.wizardStep3Create(p.channelId) : s.wizardStep3Edit,
    s.previewRepeats(formatRecurrence(p.recurrence)),
    s.previewReminders(formatReminders(p.reminderOffsetsMin)),
    s.previewFirstPost(unix(p.firstPostAt)),
  ];
  const id = [p.sessionId];
  return {
    content: lines.join('\n'),
    embeds: [announcementEmbed(p.view)],
    components: [
      row(
        eventsButton(
          'wiz-mention',
          p.mentionRole ? 'Mention: on' : 'Mention: off',
          p.mentionRole ? ButtonStyle.Success : ButtonStyle.Secondary,
          id,
        ),
      ),
      row(
        eventsButton('wiz-back', 'Back', ButtonStyle.Secondary, id),
        eventsButton('wiz-cancel', 'Cancel', ButtonStyle.Secondary, id),
        eventsButton('wiz-confirm', 'Confirm', ButtonStyle.Primary, id),
      ),
    ],
  };
}

/** A wrong form: the error and a button that opens the form again with what was typed. */
export function wizardRetry(sessionId: string, message: string): EphemeralPayload {
  return {
    content: message,
    embeds: [],
    components: [row(eventsButton('wiz-back', 'Try again', ButtonStyle.Primary, [sessionId]))],
  };
}
