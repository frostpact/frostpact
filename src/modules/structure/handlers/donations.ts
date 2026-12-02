import {
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonBuilder,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { coreStrings } from '../../../core/strings.ts';
import {
  DONATION_LINKS_INPUT_MAX,
  formatDonationLinks,
  type DonationsContent,
  type DonationsService,
} from '../donations.ts';
import { structureStrings as s } from '../strings.ts';
import { actionButton } from '../ui.ts';

export function donationsButton(): ButtonBuilder {
  return actionButton('donations-edit', 'Edit donations', ButtonStyle.Secondary);
}

function paragraph(id: string, max: number, value: string, placeholder?: string): TextInputBuilder {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(max);
  if (value) input.setValue(value);
  if (placeholder) input.setPlaceholder(placeholder);
  return input;
}

function short(id: string, max: number, value: string, placeholder: string): TextInputBuilder {
  const input = new TextInputBuilder()
    .setCustomId(id)
    .setStyle(TextInputStyle.Short)
    .setRequired(false)
    .setMaxLength(max)
    .setPlaceholder(placeholder);
  if (value) input.setValue(value);
  return input;
}

export function donationsModal(content: DonationsContent): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('structure', 'donations-submit'))
    .setTitle('Edit donations panel')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Description')
        .setTextInputComponent(paragraph('description', 1000, content.description)),
      new LabelBuilder()
        .setLabel('Monthly costs')
        .setTextInputComponent(paragraph('costs', 500, content.monthlyCosts)),
      new LabelBuilder()
        .setLabel('Links (max 5)')
        .setDescription('One per line: Label | https://…')
        .setTextInputComponent(
          paragraph(
            'links',
            DONATION_LINKS_INPUT_MAX,
            formatDonationLinks(content.links),
            'Ko-fi | https://ko-fi.com/your-page',
          ),
        ),
      new LabelBuilder()
        .setLabel('Monthly goal')
        .setDescription('Amount and currency, e.g. 20 EUR. Empty: no goal.')
        .setTextInputComponent(short('goal', 20, content.monthlyGoal, '20 EUR')),
      new LabelBuilder()
        .setLabel('Ko-fi coffee price')
        .setDescription('Price of one coffee on Ko-fi, same currency. Empty: no coffee count.')
        .setTextInputComponent(short('coffee', 10, content.coffeePrice, '3')),
    );
}

export function registerDonationsHandlers(ctx: ModuleContext, service: DonationsService): void {
  ctx.router.component('structure:donations-edit', async (i) => {
    const actor = await ctx.actors.fromInteraction(i);
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    if (i.isButton()) await i.showModal(donationsModal(await service.get()));
  });
  ctx.router.component('structure:donations-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    const actor = await ctx.actors.fromInteraction(i);
    await deferEphemeral(i);
    await service.update(actor, {
      description: i.fields.getTextInputValue('description'),
      monthlyCosts: i.fields.getTextInputValue('costs'),
      linksText: i.fields.getTextInputValue('links'),
      goalText: i.fields.getTextInputValue('goal'),
      coffeeText: i.fields.getTextInputValue('coffee'),
    });
    await respond(i, { content: s.donationsUpdated });
  });
}
