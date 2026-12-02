import {
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
  type RepliableInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { coreStrings } from '../../../core/strings.ts';
import type { AccountService } from '../accountService.ts';
import { profileEmbed } from '../cards.ts';
import { membersStrings as s } from '../strings.ts';
import { buttonRow, manualDetailsModal, membersButton, plain } from '../ui.ts';

export const accountCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('profile')
    .setDescription('Show a registration profile')
    .addUserOption((o) => o.setName('user').setDescription('Whose profile (default: yours)'))
    .toJSON(),
  new SlashCommandBuilder()
    .setName('account')
    .setDescription('Your game accounts')
    .addSubcommand((sub) => sub.setName('add-farm').setDescription('Add a farm account'))
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove one of your farm accounts')
        .addStringOption((o) =>
          o.setName('fid').setDescription('Player ID').setRequired(true).setMaxLength(12),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('giftcodes')
        .setDescription('Turn automatic gift codes on or off (they are on by default)')
        .addStringOption((o) =>
          o
            .setName('state')
            .setDescription('on or off')
            .setRequired(true)
            .addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' }),
        )
        .addStringOption((o) =>
          o.setName('fid').setDescription('Only this account (default: all of yours)').setMaxLength(12),
        ),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName('unregister')
    .setDescription('Delete your registration and your game accounts')
    .toJSON(),
];

function farmModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('members', 'farm-submit'))
    .setTitle('Add a farm account')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Player ID')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('fid')
            .setStyle(TextInputStyle.Short)
            .setMinLength(6)
            .setMaxLength(12),
        ),
    );
}

async function showProfile(
  i: RepliableInteraction,
  ctx: ModuleContext,
  accounts: AccountService,
  discordUserId: string,
): Promise<void> {
  await deferEphemeral(i);
  const own = discordUserId === i.user.id;
  // Someone else's profile: only a person the bot already knows can have one.
  const identityId = own
    ? await ctx.identities.forDiscord(discordUserId)
    : await ctx.identities.byDiscord(discordUserId);
  const data = identityId === null ? null : await accounts.profile(identityId);
  const who = `<@${discordUserId}>`;
  if (!data) {
    await respond(i, { content: s.profileNotRegistered(who) });
    return;
  }
  await respond(i, {
    embeds: [profileEmbed(data, who)],
    ...(own && {
      components: [buttonRow(membersButton('unregister-start', 'Delete my data', ButtonStyle.Danger))],
    }),
  });
}

async function askUnregister(i: RepliableInteraction): Promise<void> {
  await respond(i, {
    content: s.unregisterConfirm,
    components: [
      buttonRow(membersButton('unregister-confirm', 'Delete my registration', ButtonStyle.Danger)),
    ],
  });
}

export function registerAccountHandlers(ctx: ModuleContext, accounts: AccountService, redeem: boolean): void {
  const { router } = ctx;

  router.command('profile', async (i) => {
    await showProfile(i, ctx, accounts, i.options.getUser('user')?.id ?? i.user.id);
  });

  router.component('members:profile', async (i) => {
    if (i.isButton()) await showProfile(i, ctx, accounts, i.user.id);
  });

  router.component('members:visitor', async (i) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const result = await accounts.becomeGuest(await ctx.identities.forDiscord(i.user.id));
    await respond(i, { content: result === 'added' ? s.guestAdded : s.guestAlready });
  });

  router.command('account', async (i) => {
    const sub = i.options.getSubcommand();
    if (sub === 'add-farm') {
      await i.showModal(farmModal());
      return;
    }
    await deferEphemeral(i);
    if (sub === 'remove') {
      const fid = await accounts.removeFarm(
        await ctx.identities.forDiscord(i.user.id),
        i.options.getString('fid', true),
      );
      await respond(i, { content: s.farmRemoved(fid) });
      return;
    }
    if (sub === 'giftcodes') {
      // Without automatic redemption the setting would change nothing: say so, change nothing.
      if (!redeem) {
        await respond(i, { content: s.giftcodesNotConfigured });
        return;
      }
      const on = i.options.getString('state', true) === 'on';
      const count = await accounts.setGiftcodes(
        await ctx.identities.forDiscord(i.user.id),
        on,
        i.options.getString('fid') ?? undefined,
      );
      await respond(i, { content: s.giftcodesSet(on, count) });
      return;
    }
    throw new UserFacingError(coreStrings.unknownInteraction);
  });

  router.component('members:farm-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const result = await accounts.addFarm(
      await ctx.identities.forDiscord(i.user.id),
      i.fields.getTextInputValue('fid'),
    );
    if (result.kind === 'added') {
      await respond(i, { content: s.farmAdded(plain(result.nickname), result.kid) });
      return;
    }
    await respond(i, {
      content: result.reason === 'not_found' ? s.farmNotFound : s.lookupUnavailable,
      components: [
        buttonRow(membersButton('farm-manual', 'Enter details by hand', ButtonStyle.Primary, [result.fid])),
      ],
    });
  });

  router.component('members:farm-manual', async (i, [fid]) => {
    if (!i.isButton()) return;
    const customId = encodeId('members', 'farm-manual-submit', [fid ?? '']);
    await i.showModal(manualDetailsModal(customId, 'Farm account details', 'state'));
  });

  router.component('members:farm-manual-submit', async (i, [fid]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const added = await accounts.addFarmManual(await ctx.identities.forDiscord(i.user.id), fid ?? '', {
      nickname: i.fields.getTextInputValue('nickname'),
      state: i.fields.getTextInputValue('state'),
    });
    await respond(i, { content: s.farmAdded(plain(added.nickname), added.kid) });
  });

  router.command('unregister', async (i) => {
    await askUnregister(i);
  });

  router.component('members:unregister-start', async (i) => {
    if (i.isButton()) await askUnregister(i);
  });

  router.component('members:unregister-confirm', async (i) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    await accounts.unregister(await ctx.identities.forDiscord(i.user.id));
    await respond(i, { content: s.unregistered, components: [] });
  });
}
