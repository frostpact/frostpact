import { AttachmentBuilder } from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { coreStrings } from '../../../core/strings.ts';
import { attendanceEmbed, attendanceFileName } from '../render.ts';
import { attendanceCsv, type RsvpService } from '../rsvpService.ts';
import { eventsStrings as s } from '../strings.ts';

/** A number in a button id: an occurrence id or the index of an answer. */
function indexArg(arg: string | undefined): number {
  const n = Number(arg);
  if (arg === undefined || arg === '' || !Number.isInteger(n) || n < 0) {
    throw new UserFacingError(coreStrings.unknownInteraction);
  }
  return n;
}

export function registerRsvpHandlers(ctx: ModuleContext, rsvp: RsvpService): void {
  const { router, actors } = ctx;

  router.component('events:rsvp', async (i, [occurrence, index]) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const option = await rsvp.answer(
      await ctx.identities.forDiscord(i.user.id),
      indexArg(occurrence),
      indexArg(index),
    );
    await respond(i, { content: s.answerSaved(option) });
  });

  router.component('events:attendance', async (i, [occurrence]) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const attendance = await rsvp.attendance(actor, indexArg(occurrence));
    // The byte order mark makes spreadsheet apps read the names (accents, emoji) as UTF-8.
    const csv = new AttachmentBuilder(Buffer.from(`\uFEFF${attendanceCsv(attendance)}`, 'utf8'), {
      name: attendanceFileName(attendance),
    });
    await respond(i, { embeds: [attendanceEmbed(attendance)], files: [csv] });
  });
}
