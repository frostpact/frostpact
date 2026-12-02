import { SlashCommandBuilder, type RESTPostAPIChatInputApplicationCommandsJSONBody } from 'discord.js';
import { GIFT_CODE_MAX_LENGTH, GIFT_CODE_MIN_LENGTH } from '../../../adapters/giftCodes.ts';
import { UserFacingError } from '../../../core/errors.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { coreStrings } from '../../../core/strings.ts';
import { membersStrings } from '../../members/strings.ts';
import type { AddResult, GiftCodeService } from '../giftCodeService.ts';
import { canAddCodes } from '../rules.ts';
import { giftcodesStrings as s } from '../strings.ts';
import { addCodeModal } from '../ui.ts';

export const giftcodeCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('giftcode')
    .setDescription('Gift codes in #gift-codes')
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Add a gift code (R4, R5, Admin)')
        .addStringOption((o) =>
          o
            .setName('code')
            .setDescription('The gift code')
            .setRequired(true)
            .setMinLength(GIFT_CODE_MIN_LENGTH)
            .setMaxLength(GIFT_CODE_MAX_LENGTH),
        ),
    )
    .addSubcommand((sub) => sub.setName('pause').setDescription('Stop redeeming gift codes (Admin)'))
    .addSubcommand((sub) => sub.setName('resume').setDescription('Start redeeming gift codes again (Admin)'))
    .toJSON(),
];

/** A reply that promises redemptions, with a line when the queue is paused (nothing is redeemed until resumed). */
function withQueueState(text: string, paused: boolean): string {
  return paused ? `${text}\n${s.queuePaused}` : text;
}

/**
 * The answer to a code added (the panel's add route too): new, with a line when the queue is paused, or already known. Without
 * automatic redemption the code was only posted.
 */
export function addedReply(result: AddResult, redeems: boolean): string {
  if (!result.added) {
    return s.codeKnown(result.code.code, redeems ? s.statusLabel[result.code.status] : s.statusPosted);
  }
  return redeems
    ? withQueueState(s.codeAdded(result.code.code), result.paused)
    : s.codePosted(result.code.code);
}

export function registerGiftcodeHandlers(ctx: ModuleContext, service: GiftCodeService): void {
  const { router, actors } = ctx;

  router.component('giftcodes:on', async (i) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const { count, paused } = await service.setMine(await ctx.identities.forDiscord(i.user.id), true);
    await respond(i, { content: withQueueState(s.turnedOn(count, service.backfillDays()), paused) });
  });

  router.component('giftcodes:off', async (i) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const { count } = await service.setMine(await ctx.identities.forDiscord(i.user.id), false);
    await respond(i, { content: membersStrings.giftcodesSet(false, count) });
  });

  // The check runs before the form (a read only), so nobody types a code they cannot add.
  router.component('giftcodes:add', async (i) => {
    if (!i.isButton()) return;
    if (!canAddCodes(await actors.fromInteraction(i))) throw new UserFacingError(s.staffOnly);
    await i.showModal(addCodeModal());
  });

  router.component('giftcodes:add-submit', async (i) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const result = await service.add(await actors.fromInteraction(i), i.fields.getTextInputValue('code'));
    await respond(i, { content: addedReply(result, service.redeems()) });
  });

  router.command('giftcode', async (i) => {
    const sub = i.options.getSubcommand();
    const actor = await actors.fromInteraction(i);
    await deferEphemeral(i);
    if (sub === 'add') {
      await respond(i, {
        content: addedReply(await service.add(actor, i.options.getString('code', true)), service.redeems()),
      });
      return;
    }
    if (sub === 'pause') {
      await service.pause(actor);
      await respond(i, { content: s.paused });
      return;
    }
    if (sub === 'resume') {
      await service.resume(actor);
      await respond(i, { content: s.resumed });
      return;
    }
    throw new UserFacingError(coreStrings.unknownInteraction);
  });
}
