import { ButtonStyle, type RepliableInteraction } from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import { optionalTextValue } from '../../../core/interactions/modalFields.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { coreStrings } from '../../../core/strings.ts';
import { eventsStrings as s } from '../strings.ts';
import type { FormInput, WizardService } from '../wizardService.ts';
import { eventsButton, row } from '../ui.ts';
import { wizardFormModal, wizardPreview, wizardRetry, wizardStart } from '../wizardUi.ts';

/** The alliance of a panel button; 'none' is the admin panel, so state events. */
export function panelAlliance(arg: string | undefined): number | null {
  if (arg === 'none') return null;
  const id = Number(arg);
  if (!Number.isInteger(id) || id <= 0) throw new UserFacingError(coreStrings.unknownInteraction);
  return id;
}

/** New event and /event create: the first step of the wizard in a private reply. */
export async function startWizard(
  ctx: ModuleContext,
  wizard: WizardService,
  i: RepliableInteraction,
  allianceId: number | null,
): Promise<void> {
  const actor = await ctx.actors.fromInteraction(i);
  await deferEphemeral(i);
  const { sessionId, choices } = await wizard.start(actor, allianceId);
  await respond(i, wizardStart(sessionId, choices, null));
}

export function registerWizardHandlers(ctx: ModuleContext, wizard: WizardService): void {
  const { router, actors } = ctx;

  router.component('events:new', async (i, [arg]) => {
    if (i.isButton()) await startWizard(ctx, wizard, i, panelAlliance(arg));
  });

  router.component('events:wiz-pick', async (i, [sessionId = '']) => {
    if (!i.isStringSelectMenu()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    const { choices, picked } = await wizard.pick(sessionId, actor, i.values[0] ?? '');
    await respond(i, wizardStart(sessionId, choices, picked));
  });

  // Next on step 1, Back on step 3 and Try again after a wrong form open the same form.
  for (const route of ['events:wiz-next', 'events:wiz-back']) {
    router.component(route, async (i, [sessionId = '']) => {
      if (i.isButton())
        await i.showModal(wizardFormModal(sessionId, await wizard.form(sessionId, i.user.id)));
    });
  }

  router.component('events:wiz-form', async (i, [sessionId = '']) => {
    if (!i.isModalSubmit()) return;
    // A form opened from a message replaces that message; one opened by /event edit gets its own reply.
    if (i.isFromMessage()) await i.deferUpdate();
    else await deferEphemeral(i);
    const input: FormInput = {
      date: i.fields.getTextInputValue('date'),
      time: i.fields.getTextInputValue('time'),
      repeat: i.fields.getTextInputValue('repeat'),
      name: optionalTextValue(i, 'name'),
      duration: optionalTextValue(i, 'duration'),
    };
    try {
      await respond(i, wizardPreview(await wizard.submitForm(sessionId, i.user.id, input)));
    } catch (err) {
      if (!(err instanceof UserFacingError) || err.message === s.wizardExpired) throw err;
      await respond(i, wizardRetry(sessionId, err.message));
    }
  });

  router.component('events:wiz-mention', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    await respond(i, wizardPreview(await wizard.toggleMention(sessionId, i.user.id)));
  });

  router.component('events:wiz-cancel', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    await wizard.cancel(sessionId, i.user.id);
    await respond(i, { content: s.wizardCancelled, embeds: [], components: [] });
  });

  router.component('events:wiz-confirm', async (i, [sessionId = '']) => {
    if (!i.isButton()) return;
    await i.deferUpdate();
    const actor = await actors.fromInteraction(i);
    const { content, cancel } = await wizard.confirm(sessionId, actor);
    // After an Edit, the announcement that was already posted can be cancelled with this one button.
    const components = cancel
      ? [
          row(
            eventsButton('skip-occ', s.cancelAnnouncement, ButtonStyle.Danger, [
              cancel.eventId,
              cancel.occurrenceId,
            ]),
          ),
        ]
      : [];
    await respond(i, { content, embeds: [], components });
  });
}
