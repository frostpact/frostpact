import {
  ButtonStyle,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import type { PlayerData } from '../../../adapters/playerData.ts';
import { UserFacingError } from '../../../core/errors.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { isRank, type Rank } from '../../../core/permissions.ts';
import { coreStrings } from '../../../core/strings.ts';
import type { RegistrationService } from '../registrationService.ts';
import type { ReviewService } from '../reviewService.ts';
import { formatFurnace } from '../rules.ts';
import { membersStrings as s } from '../strings.ts';
import { buttonRow, manualDetailsModal, membersButton, plain } from '../ui.ts';

async function registerModal(ctx: ModuleContext): Promise<ModalBuilder> {
  const alliances = (await ctx.alliances.listActive()).slice(0, 25);
  if (alliances.length === 0) throw new UserFacingError(s.noAlliancesOpen);
  return new ModalBuilder()
    .setCustomId(encodeId('members', 'register-submit'))
    .setTitle('Register')
    .addLabelComponents(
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
    );
}

function approveModal(identityId: IdentityId, ranks: readonly Rank[], suggested: Rank): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('members', 'approve-submit', [identityId]))
    .setTitle('Approve member')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Rank')
        .setDescription('You can only give ranks below your own')
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('rank')
            .addOptions(ranks.map((r) => ({ label: r, value: r, default: r === suggested }))),
        ),
    );
}

function rejectModal(identityId: IdentityId): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeId('members', 'reject-submit', [identityId]))
    .setTitle('Reject request')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Reason')
        .setDescription('Sent to the user by DM')
        .setTextInputComponent(
          new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setMaxLength(300),
        ),
    );
}

/** The player line of "Is this you?", also shown in the /member add preview. */
export function playerSummary(p: PlayerData): string {
  return s.playerSummary(
    plain(p.nickname),
    formatFurnace(p.furnaceLevel),
    p.kid,
    s.inGame(p.allianceTag, p.allianceRank),
  );
}

/**
 * The person of a review card button or modal: a uuid, or the snowflake of a card published before the identities.
 * Nobody matching reads as a request that is gone.
 */
async function reviewTarget(ctx: ModuleContext, arg: string | undefined): Promise<IdentityId> {
  const identityId = await ctx.identities.resolveArg(arg ?? '');
  if (identityId === null) throw new UserFacingError(s.notPending);
  return identityId;
}

/** The person as a text: the mention, or the nickname for someone without Discord. */
async function whoOf(ctx: ModuleContext, identityId: IdentityId): Promise<string> {
  const person = (await ctx.identities.person(identityId)) ?? { id: identityId, discordUserId: null };
  return ctx.identities.discordText(person);
}

export function registerRegistrationHandlers(
  ctx: ModuleContext,
  registration: RegistrationService,
  review: ReviewService,
): void {
  const { router, actors } = ctx;

  router.component('members:register', async (i) => {
    if (i.isButton()) await i.showModal(await registerModal(ctx));
  });

  router.component('members:register-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const allianceId = Number(i.fields.getStringSelectValues('alliance')[0]);
    const result = await registration.start(
      await ctx.identities.forDiscord(i.user.id),
      allianceId,
      i.fields.getTextInputValue('fid'),
    );
    if (result.kind === 'confirm') {
      await respond(i, {
        content: s.confirmPrompt(playerSummary(result.player)),
        components: [
          buttonRow(
            membersButton('reg-yes', "Yes, that's me", ButtonStyle.Success, [allianceId, result.fid]),
            membersButton('reg-manual', 'No, enter by hand', ButtonStyle.Secondary, [allianceId, result.fid]),
          ),
        ],
      });
      return;
    }
    await respond(i, {
      content: result.reason === 'not_found' ? s.notFound : s.lookupUnavailable,
      components: [
        buttonRow(
          membersButton('reg-manual', 'Enter details by hand', ButtonStyle.Primary, [allianceId, result.fid]),
        ),
      ],
    });
  });

  router.component('members:reg-yes', async (i, [allianceArg, fid]) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    const { allianceTag } = await registration.confirm(
      await ctx.identities.forDiscord(i.user.id),
      Number(allianceArg),
      fid ?? '',
    );
    await respond(i, { content: s.requestSent(allianceTag), components: [] });
  });

  router.component('members:reg-manual', async (i, [allianceArg, fid]) => {
    if (!i.isButton()) return;
    const customId = encodeId('members', 'reg-manual-submit', [allianceArg ?? '', fid ?? '']);
    await i.showModal(manualDetailsModal(customId, 'Your details', 'furnace'));
  });

  router.component('members:reg-manual-submit', async (i, [allianceArg, fid]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const { allianceTag } = await registration.submitManual(
      await ctx.identities.forDiscord(i.user.id),
      Number(allianceArg),
      fid ?? '',
      {
        nickname: i.fields.getTextInputValue('nickname'),
        furnace: i.fields.getTextInputValue('furnace'),
      },
    );
    await respond(i, { content: s.requestSent(allianceTag) });
  });

  router.component('members:approve', async (i, [userId]) => {
    if (!i.isButton()) return;
    const actor = await actors.fromInteraction(i);
    const target = await reviewTarget(ctx, userId);
    const { ranks, suggested } = await review.approvalOptions(actor, target);
    await i.showModal(approveModal(target, ranks, suggested));
  });

  router.component('members:approve-submit', async (i, [userId]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const rank = i.fields.getStringSelectValues('rank')[0] ?? '';
    if (!isRank(rank)) throw new UserFacingError(coreStrings.noPermission);
    const target = await reviewTarget(ctx, userId);
    const { allianceTag, notes } = await review.approve(actor, target, rank);
    await respond(i, {
      content: s.withNotes(s.approved(await whoOf(ctx, target), allianceTag, rank), notes),
    });
  });

  router.component('members:reject', async (i, [userId]) => {
    if (!i.isButton()) return;
    const actor = await actors.fromInteraction(i);
    const target = await reviewTarget(ctx, userId);
    await review.checkCanReview(actor, target);
    await i.showModal(rejectModal(target));
  });

  router.component('members:reject-submit', async (i, [userId]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const target = await reviewTarget(ctx, userId);
    // `who` comes from the service: the rejection deletes the accounts that name a person without Discord.
    const { notes, who } = await review.reject(actor, target, i.fields.getTextInputValue('reason'));
    await respond(i, { content: s.withNotes(s.rejected(who), notes) });
  });
}
