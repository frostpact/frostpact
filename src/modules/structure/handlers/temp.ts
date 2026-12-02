import {
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  ButtonStyle,
  type ButtonBuilder,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { optionalSelectValues } from '../../../core/interactions/modalFields.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { parseDuration, unix } from '../duration.ts';
import { structureStrings as s } from '../strings.ts';
import { EXTEND_DAYS, TEMP_ARCHIVE_JOB, TEMP_WARNING_JOB, type TempService } from '../tempService.ts';
import { actionButton } from '../ui.ts';

export const tempCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('temp')
    .setDescription('Temporary channels (R4/R5)')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a channel that is archived automatically')
        .addStringOption((o) =>
          o.setName('name').setDescription('Channel name').setRequired(true).setMaxLength(100),
        )
        .addStringOption((o) =>
          o.setName('duration').setDescription('e.g. 12h or 3d (max 30d)').setRequired(true).setMaxLength(4),
        )
        .addBooleanOption((o) =>
          o.setName('shared').setDescription('Shared with every alliance in WAR ROOM (R5/Admin)'),
        ),
    )
    .toJSON(),
];

export function tempButton(allianceId: number | null): ButtonBuilder {
  return actionButton('temp-new', 'New temp channel', ButtonStyle.Secondary, [allianceId ?? 'none']);
}

async function tempModal(ctx: ModuleContext, allianceArg: string): Promise<ModalBuilder> {
  const alliances = await ctx.alliances.listActive();
  const modal = new ModalBuilder()
    .setCustomId(encodeId('structure', 'temp-new-submit', [allianceArg]))
    .setTitle('New temporary channel')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Name')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMaxLength(100),
        ),
      new LabelBuilder()
        .setLabel('Duration')
        .setDescription('e.g. 12h or 3d (max 30d)')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('duration').setStyle(TextInputStyle.Short).setMaxLength(4),
        ),
      new LabelBuilder()
        .setLabel('Shared with other alliances?')
        .setDescription('Shared channels go to WAR ROOM (R5/Admin only)')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('shared')
            .addOptions(
              { label: 'No, only my alliance', value: 'no', default: true },
              { label: 'Yes, shared', value: 'yes' },
            ),
        ),
    );
  if (alliances.length > 0) {
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel('Alliances (shared only)')
        .setDescription('Leave empty for all alliances')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('alliances')
            .setRequired(false)
            .setMinValues(0)
            .setMaxValues(Math.min(alliances.length, 25))
            .addOptions(alliances.slice(0, 25).map((a) => ({ label: a.tag, value: String(a.id) }))),
        ),
    );
  }
  return modal;
}

export function registerTempHandlers(ctx: ModuleContext, service: TempService): void {
  const { router, actors, scheduler } = ctx;
  scheduler.register(TEMP_WARNING_JOB, (payload) => service.handleWarning(payload));
  scheduler.register(TEMP_ARCHIVE_JOB, (payload) => service.handleArchive(payload));

  router.command('temp', async (i) => {
    const actor = await actors.fromInteraction(i);
    const durationMs = parseDuration(i.options.getString('duration', true));
    await deferEphemeral(i);
    const { channelId, expiresAt } = await service.create(actor, {
      name: i.options.getString('name', true),
      durationMs,
      shared: i.options.getBoolean('shared') ?? false,
    });
    await respond(i, { content: s.tempCreated(channelId, unix(expiresAt)) });
  });

  router.component('structure:temp-new', async (i, [allianceArg]) => {
    if (i.isButton()) await i.showModal(await tempModal(ctx, allianceArg ?? 'none'));
  });

  router.component('structure:temp-new-submit', async (i, [allianceArg]) => {
    if (!i.isModalSubmit()) return;
    const actor = await actors.fromInteraction(i);
    const durationMs = parseDuration(i.fields.getTextInputValue('duration'));
    await deferEphemeral(i);
    const shared = i.fields.getStringSelectValues('shared')[0] === 'yes';
    const parsed = Number(allianceArg);
    const panelAlliance = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
    const picked = shared ? optionalSelectValues(i, 'alliances') : [];
    const { channelId, expiresAt } = await service.create(actor, {
      name: i.fields.getTextInputValue('name'),
      durationMs,
      shared,
      allianceIds: picked.map(Number),
      ...(panelAlliance !== undefined ? { allianceId: panelAlliance } : {}),
    });
    await respond(i, { content: s.tempCreated(channelId, unix(expiresAt)) });
  });

  router.component('structure:temp-extend', async (i, [channelId, days]) => {
    // Database writes and a #bot-log post follow: answer within Discord's 3 seconds first.
    await deferEphemeral(i);
    const extension = Number(days);
    if (!EXTEND_DAYS.includes(extension)) throw new UserFacingError(s.invalidExtension);
    const actor = await actors.fromInteraction(i);
    const expiresAt = await service.extend(actor, channelId ?? '', extension);
    await respond(i, { content: s.tempExtended(unix(expiresAt)) });
  });
}
