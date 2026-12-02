import type { ModalBuilder } from 'discord.js';
import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { registerWizardHandlers } from '../../../src/modules/events/handlers/wizard.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type {
  ConfirmResult,
  WizardForm,
  WizardPreview,
  WizardService,
} from '../../../src/modules/events/wizardService.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { testIdentity } from '../../helpers/people.ts';

const actor: Actor = {
  identityId: testIdentity('staff-1'),
  discordUserId: 'staff-1',
  isAdmin: false,
  isModerator: false,
  allianceId: 3,
  level: 4,
};
const SID = '11111111-2222-3333-4444-555555555555';
const START = new Date('2026-12-01T18:00:00Z');
const preview: WizardPreview = {
  sessionId: SID,
  mode: 'create',
  view: {
    eventId: null,
    occurrenceId: null,
    name: 'Bear Trap 1',
    emoji: '🐻',
    durationMinutes: 30,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    startsAt: START,
    status: 'posted',
    counts: new Map(),
  },
  channelId: 'events-ch',
  recurrence: { kind: 'every_n_days', intervalDays: 2 },
  reminderOffsetsMin: [30, 10, 0],
  mentionRole: true,
  firstPostAt: new Date('2026-11-30T18:00:00Z'),
};
const choices = [
  { value: 'bear-trap-1', label: 'Bear Trap 1', description: 'Alliance Bear Trap', emoji: '🐻' },
];
const presetForm: WizardForm = {
  mode: 'create',
  custom: false,
  values: { date: '', time: '', repeat: 'every 2 days', name: '', duration: '' },
};

function setup() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const wizard = {
    start: vi.fn(async () => ({ sessionId: SID, choices })),
    pick: vi.fn(async () => ({ choices, picked: 'bear-trap-1' })),
    form: vi.fn(async (): Promise<WizardForm> => presetForm),
    submitForm: vi.fn(async () => preview),
    toggleMention: vi.fn(async () => ({ ...preview, mentionRole: false })),
    cancel: vi.fn(async () => undefined),
    confirm: vi.fn(async (): Promise<ConfirmResult> => ({ content: 'created!', cancel: null })),
  };
  const ctx = { router, actors: { fromInteraction: vi.fn(async () => actor) } } as unknown as ModuleContext;
  registerWizardHandlers(ctx, wizard as unknown as WizardService);
  return { router, wizard };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;
const modalIds = (payload: unknown) =>
  (payload as ModalBuilder)
    .toJSON()
    .components.map((c) => (c as unknown as { component: { custom_id: string } }).component.custom_id);
interface RowJson {
  components: { disabled?: boolean; options?: { default?: boolean }[] }[];
}
const rowsOf = (payload: unknown) =>
  (payload as { components: { toJSON(): RowJson }[] }).components.map((r) => r.toJSON());

describe('New event wizard handlers', () => {
  it('New event opens step 1 privately, with Next disabled until a preset is picked', async () => {
    const { router, wizard } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'events:new:v1:3' });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(wizard.start).toHaveBeenCalledWith(actor, 3);
    const payload = calls[1]?.payload;
    expect(contentOf(payload)).toBe(s.wizardStep1);
    expect(customIdsOf(payload)).toEqual([
      `events:wiz-pick:v1:${SID}`,
      `events:wiz-next:v1:${SID}`,
      `events:wiz-cancel:v1:${SID}`,
    ]);
    expect(rowsOf(payload)[1]?.components[0]?.disabled).toBe(true);
  });

  it('the admin panel starts a wizard for state events', async () => {
    const { router, wizard } = setup();
    await router.dispatch(fakeInteraction({ kind: 'button', customId: 'events:new:v1:none' }).interaction);
    expect(wizard.start).toHaveBeenCalledWith(actor, null);
  });

  it('picking a preset redraws step 1 with Next enabled', async () => {
    const { router, wizard } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'select',
      customId: `events:wiz-pick:v1:${SID}`,
      values: ['bear-trap-1'],
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(wizard.pick).toHaveBeenCalledWith(SID, actor, 'bear-trap-1');
    const rows = rowsOf(calls[1]?.payload);
    expect(rows[0]?.components[0]?.options?.[0]?.default).toBe(true);
    expect(rows[1]?.components[0]?.disabled).toBe(false);
  });

  it('Next and Back open the schedule form, with name and duration only for custom events', async () => {
    const { router, wizard } = setup();
    const next = fakeInteraction({ kind: 'button', customId: `events:wiz-next:v1:${SID}` });
    await router.dispatch(next.interaction);
    expect(next.calls.map((c) => c.method)).toEqual(['showModal']);
    expect(modalIds(next.calls[0]?.payload)).toEqual(['date', 'time', 'repeat']);
    wizard.form.mockResolvedValueOnce({
      mode: 'create',
      custom: true,
      values: { date: '', time: '', repeat: 'once', name: '', duration: '30' },
    });
    const back = fakeInteraction({ kind: 'button', customId: `events:wiz-back:v1:${SID}` });
    await router.dispatch(back.interaction);
    expect(modalIds(back.calls[0]?.payload)).toEqual(['name', 'duration', 'date', 'time', 'repeat']);
    expect(JSON.stringify((back.calls[0]?.payload as ModalBuilder).toJSON())).toContain('"value":"30"');
  });

  it('a valid form replaces the message with the preview', async () => {
    const { router, wizard } = setup();
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: `events:wiz-form:v1:${SID}`,
      fromMessage: true,
      fields: { date: '2026-12-01', time: '18:00', repeat: 'every 2 days' },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(wizard.submitForm).toHaveBeenCalledWith(SID, 'user-1', {
      date: '2026-12-01',
      time: '18:00',
      repeat: 'every 2 days',
      name: '',
      duration: '',
    });
    const payload = calls[1]?.payload;
    expect(customIdsOf(payload)).toEqual([
      `events:wiz-mention:v1:${SID}`,
      `events:wiz-back:v1:${SID}`,
      `events:wiz-cancel:v1:${SID}`,
      `events:wiz-confirm:v1:${SID}`,
    ]);
    expect(contentOf(payload)).toContain(s.wizardStep3Create('events-ch'));
  });

  it('a wrong form shows the error with Try again', async () => {
    const { router, wizard } = setup();
    wizard.submitForm.mockRejectedValueOnce(new UserFacingError(s.invalidTime));
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: `events:wiz-form:v1:${SID}`,
      fromMessage: true,
      fields: { date: 'x', time: 'y', repeat: 'z' },
    });
    await router.dispatch(interaction);
    expect(contentOf(calls[1]?.payload)).toBe(s.invalidTime);
    expect(customIdsOf(calls[1]?.payload)).toEqual([`events:wiz-back:v1:${SID}`]);
  });

  it('a form from /event edit gets its own reply, and an expired form has no Try again', async () => {
    const { router, wizard } = setup();
    wizard.submitForm.mockRejectedValueOnce(new UserFacingError(s.wizardExpired));
    const { interaction, calls } = fakeInteraction({
      kind: 'modal',
      customId: `events:wiz-form:v1:${SID}`,
      fields: { date: 'x', time: 'y', repeat: 'z' },
    });
    await router.dispatch(interaction);
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(contentOf(calls[1]?.payload)).toBe(s.wizardExpired);
    expect(customIdsOf(calls[1]?.payload)).toEqual([]);
  });

  it('the mention switch, Cancel and Confirm update the same message', async () => {
    const { router, wizard } = setup();
    const mention = fakeInteraction({ kind: 'button', customId: `events:wiz-mention:v1:${SID}` });
    await router.dispatch(mention.interaction);
    expect(mention.calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(JSON.stringify(mention.calls[1]?.payload)).toContain('Mention: off');
    const cancel = fakeInteraction({ kind: 'button', customId: `events:wiz-cancel:v1:${SID}` });
    await router.dispatch(cancel.interaction);
    expect(wizard.cancel).toHaveBeenCalledWith(SID, 'user-1');
    expect(cancel.calls[1]?.payload).toMatchObject({ content: s.wizardCancelled, components: [] });
    const confirm = fakeInteraction({ kind: 'button', customId: `events:wiz-confirm:v1:${SID}` });
    await router.dispatch(confirm.interaction);
    expect(wizard.confirm).toHaveBeenCalledWith(SID, actor);
    expect(confirm.calls[1]?.payload).toMatchObject({ content: 'created!', components: [] });
  });

  it('adds the cancel button after an Edit left an announcement in place', async () => {
    const { router, wizard } = setup();
    wizard.confirm.mockResolvedValueOnce({
      content: 'updated',
      cancel: { eventId: 7, occurrenceId: 41, startsAt: new Date('2026-12-01T18:00:00Z') },
    });
    const confirm = fakeInteraction({ kind: 'button', customId: `events:wiz-confirm:v1:${SID}` });
    await router.dispatch(confirm.interaction);
    expect(contentOf(confirm.calls[1]?.payload)).toBe('updated');
    expect(customIdsOf(confirm.calls[1]?.payload)).toEqual(['events:skip-occ:v1:7:41']);
  });
});
