import { ButtonStyle } from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { encodeId } from '../../../core/interactions/customId.ts';
import { deferEphemeral, respond, type EphemeralPayload } from '../../../core/interactions/respond.ts';
import type { CommandHandler } from '../../../core/interactions/router.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { isRank } from '../../../core/permissions.ts';
import type { AddPreview, MemberAddService } from '../addService.ts';
import { formatFurnace } from '../rules.ts';
import { membersStrings as s } from '../strings.ts';
import { buttonRow, manualDetailsModal, membersButton, plain } from '../ui.ts';
import { playerSummary } from './registration.ts';

/** The private reply of /member add and of its form: the preview with Confirm, or the offer to enter the details. */
export function addReply(preview: AddPreview): EphemeralPayload {
  const cancel = membersButton('add-cancel', 'Cancel', ButtonStyle.Secondary, [preview.sessionId]);
  if (preview.kind === 'missing') {
    return {
      content: preview.reason === 'not_found' ? s.addNotFound(preview.fid) : s.addUnavailable,
      components: [
        buttonRow(
          membersButton('add-details', 'Enter details', ButtonStyle.Primary, [preview.sessionId]),
          cancel,
        ),
      ],
    };
  }
  const summary =
    preview.kind === 'found'
      ? playerSummary(preview.player)
      : s.addManualSummary(
          plain(preview.nickname),
          preview.furnaceLevel === null ? null : formatFurnace(preview.furnaceLevel),
        );
  return {
    content: s.addPrompt(`<@${preview.userId}>`, preview.allianceTag, preview.rank, summary),
    components: [
      buttonRow(membersButton('add-confirm', 'Confirm', ButtonStyle.Success, [preview.sessionId]), cancel),
    ],
  };
}

/** The buttons and the form of /member add; returns the handler of the subcommand, which /member routes here. */
export function registerAddHandlers(ctx: ModuleContext, add: MemberAddService): CommandHandler {
  const { router, actors } = ctx;

  router.component('members:add-details', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    // The form must be the first answer: only a quick look at the session before it.
    await add.checkSession(sessionId, i.user.id);
    const customId = encodeId('members', 'add-details-submit', [sessionId]);
    await i.showModal(manualDetailsModal(customId, 'Register a player', 'furnace'));
  });

  router.component('members:add-details-submit', async (i, [sessionId = '']) => {
    if (!i.isModalSubmit()) return;
    // The form replaces the message it was opened from.
    if (i.isFromMessage()) await i.deferUpdate();
    else await deferEphemeral(i);
    const preview = await add.enterDetails(sessionId, i.user.id, {
      nickname: i.fields.getTextInputValue('nickname'),
      furnace: i.fields.getTextInputValue('furnace'),
    });
    await respond(i, addReply(preview));
  });

  router.component('members:add-confirm', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    const { userId, allianceTag, rank, notes } = await add.confirm(sessionId, actor);
    await respond(i, {
      content: s.withNotes(s.addDone(`<@${userId}>`, allianceTag, rank), notes),
      components: [],
    });
  });

  router.component('members:add-cancel', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    await add.cancel(sessionId, i.user.id);
    await respond(i, { content: s.addCancelled, components: [] });
  });

  return async (i) => {
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const rank = i.options.getString('rank', true);
    if (!isRank(rank)) throw new UserFacingError(s.manageMissingRank);
    const preview = await add.start(actor, {
      userId: i.options.getUser('user', true).id,
      fid: i.options.getString('player_id', true),
      rank,
      allianceTag: i.options.getString('alliance'),
    });
    await respond(i, addReply(preview));
  };
}
