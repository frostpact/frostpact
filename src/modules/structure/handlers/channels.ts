import {
  ActionRowBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonBuilder,
  type ModalSubmitInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  type SlashCommandChannelOption,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import type { ChannelService } from '../channelService.ts';
import { structureStrings as s } from '../strings.ts';
import { actionButton } from '../ui.ts';

const FORMS = ['create', 'rename', 'move', 'archive'] as const;
type ChannelForm = (typeof FORMS)[number];
const TITLES: Record<ChannelForm, string> = {
  create: 'Create a channel',
  rename: 'Rename a channel',
  move: 'Move a channel',
  archive: 'Archive a channel',
};

const channelOption = (o: SlashCommandChannelOption) =>
  o
    .setName('channel')
    .setDescription('Channel')
    .setRequired(true)
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice);

export const channelCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('channel')
    .setDescription('Manage the channels of your alliance (R4/R5)')
    .addSubcommand((sub) =>
      sub
        .setName('create')
        .setDescription('Create a channel')
        .addStringOption((o) =>
          o.setName('name').setDescription('Channel name').setRequired(true).setMaxLength(100),
        )
        .addStringOption((o) =>
          o
            .setName('type')
            .setDescription('Text or voice')
            .addChoices({ name: 'text', value: 'text' }, { name: 'voice', value: 'voice' }),
        )
        .addChannelOption((o) =>
          o
            .setName('category')
            .setDescription('Category (default: your alliance)')
            .addChannelTypes(ChannelType.GuildCategory),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rename')
        .setDescription('Rename a channel')
        .addChannelOption(channelOption)
        .addStringOption((o) =>
          o.setName('name').setDescription('New name').setRequired(true).setMaxLength(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('move')
        .setDescription('Move a channel to another category')
        .addChannelOption(channelOption)
        .addChannelOption((o) =>
          o
            .setName('category')
            .setDescription('Target category')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildCategory),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('archive')
        .setDescription('Move a channel to the archive (read-only)')
        .addChannelOption(channelOption),
    )
    .addSubcommand((sub) =>
      sub
        .setName('delete')
        .setDescription('Delete a channel permanently (Admin)')
        .addChannelOption(channelOption),
    )
    .toJSON(),
];

export function channelToolsButton(allianceId: number | null): ButtonBuilder {
  return actionButton('channel-tools', 'Channel tools', ButtonStyle.Secondary, [allianceId ?? 'none']);
}

function channelForm(kind: ChannelForm, allianceArg: string): ModalBuilder {
  const modal = new ModalBuilder()
    .setCustomId(encodeId('structure', 'channel-form-submit', [kind, allianceArg]))
    .setTitle(TITLES[kind]);
  const picker = () =>
    new LabelBuilder()
      .setLabel('Channel')
      .setChannelSelectMenuComponent(
        new ChannelSelectMenuBuilder()
          .setCustomId('channel')
          .setChannelTypes(ChannelType.GuildText, ChannelType.GuildVoice),
      );
  const name = (label: string) =>
    new LabelBuilder()
      .setLabel(label)
      .setTextInputComponent(
        new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMaxLength(100),
      );
  switch (kind) {
    case 'create':
      return modal.addLabelComponents(
        name('Name'),
        new LabelBuilder()
          .setLabel('Type')
          .setStringSelectMenuComponent(
            new StringSelectMenuBuilder()
              .setCustomId('type')
              .addOptions(
                { label: 'Text', value: 'text', default: true },
                { label: 'Voice', value: 'voice' },
              ),
          ),
      );
    case 'rename':
      return modal.addLabelComponents(picker(), name('New name'));
    case 'move':
      return modal.addLabelComponents(
        picker(),
        new LabelBuilder()
          .setLabel('Target category')
          .setChannelSelectMenuComponent(
            new ChannelSelectMenuBuilder().setCustomId('category').setChannelTypes(ChannelType.GuildCategory),
          ),
      );
    case 'archive':
      return modal.addLabelComponents(picker());
  }
}

function pickedId(i: ModalSubmitInteraction, field: string): string {
  const id = i.fields.getSelectedChannels(field, true).first()?.id;
  if (!id) throw new UserFacingError(s.channelNotFound);
  return id;
}

export function registerChannelHandlers(ctx: ModuleContext, service: ChannelService): void {
  const { router, actors } = ctx;

  router.command('channel', async (i) => {
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const sub = i.options.getSubcommand(true);
    if (sub === 'delete') {
      const channel = await service.assertRemovable(actor, i.options.getChannel('channel', true).id);
      await respond(i, {
        content: s.confirmDelete(channel.id),
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            actionButton('channel-delete-confirm', 'Delete', ButtonStyle.Danger, [channel.id]),
          ),
        ],
      });
      return;
    }
    if (sub === 'create') {
      const id = await service.create(actor, {
        name: i.options.getString('name', true),
        type: i.options.getString('type') === 'voice' ? 'voice' : 'text',
        categoryId: i.options.getChannel('category')?.id ?? null,
      });
      await respond(i, { content: s.channelCreated(id) });
      return;
    }
    const channelId = i.options.getChannel('channel', true).id;
    if (sub === 'rename') {
      await service.rename(actor, channelId, i.options.getString('name', true));
      await respond(i, { content: s.channelRenamed(channelId) });
    } else if (sub === 'move') {
      await service.move(actor, channelId, i.options.getChannel('category', true).id);
      await respond(i, { content: s.channelMoved(channelId) });
    } else {
      await service.archive(actor, channelId);
      await respond(i, { content: s.channelArchived(channelId) });
    }
  });

  router.component('structure:channel-delete-confirm', async (i, [channelId]) => {
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const name = await service.remove(actor, channelId ?? '');
    // Run from inside the deleted channel, the reply went with it: editing it would fail (Unknown Message).
    if (i.channelId === channelId) return;
    await respond(i, { content: s.channelDeleted(name) });
  });

  router.component('structure:channel-tools', async (i, [allianceArg]) => {
    await respond(i, {
      content: s.channelToolsIntro,
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          FORMS.map((kind) =>
            actionButton('channel-form', TITLES[kind].replace(' a channel', ''), ButtonStyle.Secondary, [
              kind,
              allianceArg ?? 'none',
            ]),
          ),
        ),
      ],
    });
  });

  router.component('structure:channel-form', async (i, [kind, allianceArg]) => {
    const form = FORMS.find((f) => f === kind);
    if (form && i.isButton()) await i.showModal(channelForm(form, allianceArg ?? 'none'));
  });

  router.component('structure:channel-form-submit', async (i, [kind, allianceArg]) => {
    if (!i.isModalSubmit()) return;
    const actor = await actors.fromInteraction(i);
    await deferEphemeral(i);
    if (kind === 'create') {
      const allianceId = Number(allianceArg);
      const own =
        Number.isInteger(allianceId) && allianceId > 0
          ? await ctx.managed.find({ kind: 'category', key: 'alliance', allianceId })
          : null;
      const id = await service.create(actor, {
        name: i.fields.getTextInputValue('name'),
        type: i.fields.getStringSelectValues('type')[0] === 'voice' ? 'voice' : 'text',
        categoryId: own?.discordId ?? null,
      });
      await respond(i, { content: s.channelCreated(id) });
      return;
    }
    const channelId = pickedId(i, 'channel');
    if (kind === 'rename') {
      await service.rename(actor, channelId, i.fields.getTextInputValue('name'));
      await respond(i, { content: s.channelRenamed(channelId) });
    } else if (kind === 'move') {
      await service.move(actor, channelId, pickedId(i, 'category'));
      await respond(i, { content: s.channelMoved(channelId) });
    } else {
      await service.archive(actor, channelId);
      await respond(i, { content: s.channelArchived(channelId) });
    }
  });
}
