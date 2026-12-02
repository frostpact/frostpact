import {
  LabelBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { optionalSelectValues } from '../../../core/interactions/modalFields.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { CommandHandler } from '../../../core/interactions/router.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { isRank, RANKS, type Actor, type Rank } from '../../../core/permissions.ts';
import { coreStrings } from '../../../core/strings.ts';
import { unix } from '../../structure/duration.ts';
import type { ManageService } from '../manageService.ts';
import type { ReviewService } from '../reviewService.ts';
import { membersStrings as s } from '../strings.ts';

/** Discord caps a message at 2,000 characters; each pending line is up to ~134. */
export const PENDING_LIST_MAX = 12;

export const manageCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('member')
    .setDescription('Manage members (R4/R5)')
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Register a player who is in the server, approved at once')
        .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('player_id')
            .setDescription('Player ID in game (6–12 digits)')
            .setRequired(true)
            .setMinLength(6)
            .setMaxLength(12),
        )
        .addStringOption((o) =>
          o
            .setName('rank')
            .setDescription('Rank')
            .setRequired(true)
            .addChoices(...RANKS.map((r) => ({ name: r, value: r }))),
        )
        .addStringOption((o) =>
          o.setName('alliance').setDescription('Tag of the alliance (default: yours)').setMaxLength(5),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('rank')
        .setDescription('Change the rank of a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('rank')
            .setDescription('New rank')
            .setRequired(true)
            .addChoices(...RANKS.map((r) => ({ name: r, value: r }))),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('transfer')
        .setDescription('Move a member to another alliance (the rank goes back to R1)')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('alliance')
            .setDescription('Tag of the destination alliance')
            .setRequired(true)
            .setMaxLength(5),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('remove')
        .setDescription('Remove a member from the alliance')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('diplomat')
        .setDescription('Give or take the Diplomat role (R5/Admin)')
        .addUserOption((o) => o.setName('user').setDescription('User').setRequired(true))
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('add or remove')
            .setRequired(true)
            .addChoices({ name: 'add', value: 'add' }, { name: 'remove', value: 'remove' }),
        ),
    )
    .toJSON(),
];

type ManageAction =
  | { kind: 'rank'; rank: Rank }
  | { kind: 'transfer'; tag: string }
  | { kind: 'remove' }
  | { kind: 'diplomat'; on: boolean };

/** One path for /member and the Manage member form, so the rules live in ManageService only. */
async function runAction(
  ctx: ModuleContext,
  manage: ManageService,
  actor: Actor,
  discordUserId: string,
  action: ManageAction,
): Promise<string> {
  const who = `<@${discordUserId}>`;
  // A Diplomat is any Discord user of the server: no identity needed here, the service resolves it.
  if (action.kind === 'diplomat') {
    await manage.setDiplomat(actor, discordUserId, action.on);
    return action.on ? s.diplomatOn(who) : s.diplomatOff(who);
  }
  // The others act on a member, so the person must be known already.
  const identityId = await ctx.identities.byDiscord(discordUserId);
  if (identityId === null) throw new UserFacingError(s.notAMember(who));
  switch (action.kind) {
    case 'rank':
      await manage.changeRank(actor, identityId, action.rank);
      return s.rankChanged(who, action.rank);
    case 'transfer': {
      const to = await manage.transfer(actor, identityId, action.tag);
      return s.transferred(who, to.tag);
    }
    case 'remove':
      await manage.removeFromAlliance(actor, identityId);
      return s.removed(who);
  }
}

function allianceIdArg(arg: string | undefined): number {
  const id = Number(arg);
  if (!Number.isInteger(id) || id <= 0) throw new UserFacingError(coreStrings.unknownInteraction);
  return id;
}

async function manageModal(ctx: ModuleContext): Promise<ModalBuilder> {
  const alliances = (await ctx.alliances.listActive()).slice(0, 25);
  const modal = new ModalBuilder()
    .setCustomId(encodeId('members', 'manage-submit'))
    .setTitle('Manage member')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Member')
        .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('user').setMaxValues(1)),
      new LabelBuilder()
        .setLabel('Action')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('action')
            .addOptions(
              { label: 'Change rank', value: 'rank' },
              { label: 'Move to another alliance', value: 'transfer' },
              { label: 'Remove from the alliance', value: 'remove' },
              { label: 'Give the Diplomat role', value: 'diplomat-add' },
              { label: 'Take the Diplomat role', value: 'diplomat-remove' },
            ),
        ),
      new LabelBuilder().setLabel('New rank (Change rank only)').setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId('rank')
          .setRequired(false)
          .setMinValues(0)
          .setMaxValues(1)
          .addOptions(RANKS.map((r) => ({ label: r, value: r }))),
      ),
    );
  if (alliances.length > 0) {
    modal.addLabelComponents(
      new LabelBuilder().setLabel('Destination (Move only)').setStringSelectMenuComponent(
        new StringSelectMenuBuilder()
          .setCustomId('alliance')
          .setRequired(false)
          .setMinValues(0)
          .setMaxValues(1)
          .addOptions(alliances.map((a) => ({ label: a.tag, value: a.tag }))),
      ),
    );
  }
  return modal;
}

/** `memberAdd`: the handler of /member add (handlers/add.ts), which answers with a preview and its buttons. */
export function registerManageHandlers(
  ctx: ModuleContext,
  manage: ManageService,
  review: ReviewService,
  memberAdd: CommandHandler,
): void {
  const { router, actors } = ctx;

  router.command('member', async (i) => {
    if (i.options.getSubcommand() === 'add') {
      await memberAdd(i);
      return;
    }
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const userId = i.options.getUser('user', true).id;
    const sub = i.options.getSubcommand();
    let action: ManageAction;
    if (sub === 'rank') {
      const rank = i.options.getString('rank', true);
      if (!isRank(rank)) throw new UserFacingError(s.manageMissingRank);
      action = { kind: 'rank', rank };
    } else if (sub === 'transfer') {
      action = { kind: 'transfer', tag: i.options.getString('alliance', true) };
    } else if (sub === 'remove') {
      action = { kind: 'remove' };
    } else if (sub === 'diplomat') {
      action = { kind: 'diplomat', on: i.options.getString('action', true) === 'add' };
    } else {
      throw new UserFacingError(coreStrings.unknownInteraction);
    }
    await respond(i, { content: await runAction(ctx, manage, actor, userId, action) });
  });

  router.component('members:pending', async (i, [allianceArg]) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const entries = await review.pending(actor, allianceIdArg(allianceArg));
    const lines = entries
      .slice(0, PENDING_LIST_MAX)
      .map((e) => s.pendingLine(e.who, unix(e.requestedAt), e.link));
    if (entries.length > PENDING_LIST_MAX) lines.push(s.pendingMore(entries.length - PENDING_LIST_MAX));
    await respond(i, { content: entries.length === 0 ? s.pendingNone : s.pendingList(lines) });
  });

  router.component('members:manage', async (i) => {
    if (!i.isButton()) return;
    const actor = await actors.fromInteraction(i);
    if (!actor.isAdmin && actor.level < 4) throw new UserFacingError(coreStrings.noPermission);
    await i.showModal(await manageModal(ctx));
  });

  router.component('members:manage-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const userId = i.fields.getSelectedUsers('user', true).first()?.id;
    if (!userId) throw new UserFacingError(s.userNotInServer);
    const kind = i.fields.getStringSelectValues('action')[0];
    let action: ManageAction;
    if (kind === 'rank') {
      const rank = optionalSelectValues(i, 'rank')[0] ?? '';
      if (!isRank(rank)) throw new UserFacingError(s.manageMissingRank);
      action = { kind: 'rank', rank };
    } else if (kind === 'transfer') {
      const tag = optionalSelectValues(i, 'alliance')[0];
      if (!tag) throw new UserFacingError(s.manageMissingAlliance);
      action = { kind: 'transfer', tag };
    } else if (kind === 'remove') {
      action = { kind: 'remove' };
    } else if (kind === 'diplomat-add' || kind === 'diplomat-remove') {
      action = { kind: 'diplomat', on: kind === 'diplomat-add' };
    } else {
      throw new UserFacingError(coreStrings.unknownInteraction);
    }
    await respond(i, { content: await runAction(ctx, manage, actor, userId, action) });
  });
}
