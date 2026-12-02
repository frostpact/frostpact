import {
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type RepliableInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { count, isNull } from 'drizzle-orm';
import { jobs } from '../../../core/db/schema.ts';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import type { Actor } from '../../../core/permissions.ts';
import { coreStrings } from '../../../core/strings.ts';
import { parseAllianceInput, type AllianceService } from '../allianceService.ts';
import { formatAllianceList, formatApplyResult, formatPlan, formatUptime } from '../formatPlan.ts';
import { structureStrings } from '../strings.ts';
import { actionButton } from '../ui.ts';

export const setupCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Server structure tools (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('preview').setDescription('Show what /setup apply would change'))
    .addSubcommand((s) =>
      s.setName('apply').setDescription('Create missing roles and channels and fix permissions'),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('alliance')
    .setDescription('Manage alliances (Admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add an alliance and create its roles and channels')
        .addStringOption((o) =>
          o
            .setName('tag')
            .setDescription('Alliance tag, e.g. ABC')
            .setRequired(true)
            .setMinLength(2)
            .setMaxLength(5),
        )
        .addStringOption((o) =>
          o.setName('name').setDescription('Full alliance name').setRequired(true).setMaxLength(50),
        )
        .addStringOption((o) =>
          o
            .setName('kind')
            .setDescription('Alliance type')
            .setRequired(true)
            .addChoices(
              { name: 'main', value: 'main' },
              { name: 'sister', value: 'sister' },
              { name: 'academy', value: 'academy' },
            ),
        )
        .addIntegerOption((o) =>
          o
            .setName('state')
            .setDescription('State number in game')
            .setRequired(true)
            .setMinValue(1)
            .setMaxValue(99_999),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('archive')
        .setDescription('Archive an alliance (its category becomes read-only)')
        .addStringOption((o) => o.setName('tag').setDescription('Alliance tag').setRequired(true)),
    )
    .addSubcommand((s) => s.setName('list').setDescription('List alliances'))
    .toJSON(),
];

export function adminButtons() {
  return [
    actionButton('setup-preview', 'Setup preview'),
    actionButton('setup-apply', 'Setup apply', ButtonStyle.Primary),
    actionButton('alliance-add', 'Add alliance', ButtonStyle.Success),
    actionButton('status', 'Bot status'),
  ];
}

function allianceModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('structure', 'alliance-add-submit'))
    .setTitle('Add alliance')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Tag')
        .setDescription('2–5 letters or digits, e.g. ABC')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('tag')
            .setStyle(TextInputStyle.Short)
            .setMinLength(2)
            .setMaxLength(5),
        ),
      new LabelBuilder()
        .setLabel('Name')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setMaxLength(50),
        ),
      new LabelBuilder()
        .setLabel('Type')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('kind')
            .addOptions(
              { label: 'Main', value: 'main' },
              { label: 'Sister', value: 'sister' },
              { label: 'Academy', value: 'academy' },
            ),
        ),
      new LabelBuilder()
        .setLabel('State')
        .setDescription('State number in game')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('state').setStyle(TextInputStyle.Short).setMaxLength(5),
        ),
    );
}

async function statusText(ctx: ModuleContext): Promise<string> {
  const [pending] = await ctx.db.select({ n: count() }).from(jobs).where(isNull(jobs.doneAt));
  const active = await ctx.alliances.listActive();
  return [
    `**Version:** ${ctx.config.gitSha}`,
    `**Uptime:** ${formatUptime(process.uptime())}`,
    `**Modules:** ${ctx.config.enabledModules.join(', ')}`,
    `**Active alliances:** ${active.map((a) => a.tag).join(', ') || 'none'}`,
    `**Pending jobs:** ${pending?.n ?? 0}`,
  ].join('\n');
}

export function registerSetupHandlers(ctx: ModuleContext, alliances: AllianceService): void {
  const { router, setup, actors, audit } = ctx;

  const requireAdmin = async (i: RepliableInteraction): Promise<Actor> => {
    const actor = await actors.fromInteraction(i);
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    return actor;
  };
  const preview = async (i: RepliableInteraction) => {
    await requireAdmin(i);
    await deferEphemeral(i);
    await respond(i, { content: formatPlan(await setup.plan()) });
  };
  const apply = async (i: RepliableInteraction) => {
    const actor = await requireAdmin(i);
    await deferEphemeral(i);
    const { plan, report } = await setup.apply();
    await audit.record({
      actorId: actor.identityId,
      action: 'setup.apply',
      target: 'server',
      details: { executed: report.executed, total: report.total },
    });
    await respond(i, { content: formatApplyResult(plan, report) });
  };
  const addAlliance = async (
    i: RepliableInteraction,
    actor: Actor,
    raw: Parameters<typeof parseAllianceInput>[0],
  ) => {
    const { alliance, report } = await alliances.add(actor, parseAllianceInput(raw));
    await respond(i, {
      content: structureStrings.allianceAdded(alliance.tag, formatApplyResult(null, report)),
    });
  };

  router.command('setup', async (i) => {
    if (i.options.getSubcommand(true) === 'apply') await apply(i);
    else await preview(i);
  });
  router.component('structure:setup-preview', (i) => preview(i));
  router.component('structure:setup-apply', (i) => apply(i));
  router.component('structure:status', async (i) => {
    await requireAdmin(i);
    await respond(i, { content: await statusText(ctx) });
  });

  router.command('alliance', async (i) => {
    const actor = await requireAdmin(i);
    const sub = i.options.getSubcommand(true);
    if (sub === 'list') {
      await respond(i, { content: formatAllianceList(await ctx.alliances.list()) });
      return;
    }
    await deferEphemeral(i);
    if (sub === 'add') {
      await addAlliance(i, actor, {
        tag: i.options.getString('tag', true),
        name: i.options.getString('name', true),
        kind: i.options.getString('kind', true),
        state: i.options.getInteger('state', true),
      });
      return;
    }
    const archived = await alliances.archive(actor, i.options.getString('tag', true));
    await respond(i, { content: structureStrings.allianceArchived(archived.tag) });
  });

  router.component('structure:alliance-add', async (i) => {
    await requireAdmin(i);
    if (i.isButton()) await i.showModal(allianceModal());
  });
  router.component('structure:alliance-add-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    const actor = await requireAdmin(i);
    await deferEphemeral(i);
    await addAlliance(i, actor, {
      tag: i.fields.getTextInputValue('tag'),
      name: i.fields.getTextInputValue('name'),
      kind: i.fields.getStringSelectValues('kind')[0] ?? '',
      state: i.fields.getTextInputValue('state'),
    });
  });
}
