import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import type { EventService } from '../../../src/modules/events/eventService.ts';
import { eventCommands, registerManageHandlers } from '../../../src/modules/events/handlers/manage.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { EventRow, EventSummary } from '../../../src/modules/events/types.ts';
import type { WizardForm, WizardService } from '../../../src/modules/events/wizardService.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { customIdsOf } from '../../fakes/payload.ts';
import { testIdentity } from '../../helpers/people.ts';

const admin: Actor = {
  identityId: testIdentity('admin'),
  discordUserId: 'admin',
  isAdmin: true,
  isModerator: false,
  allianceId: null,
  level: 0,
};
const staff: Actor = {
  identityId: testIdentity('staff-1'),
  discordUserId: 'staff-1',
  isAdmin: false,
  isModerator: false,
  allianceId: 3,
  level: 4,
};
const SID = '11111111-2222-3333-4444-555555555555';
const START = new Date('2026-12-01T18:00:00Z');

const event = (overrides: Partial<EventRow> = {}): EventRow => ({
  id: 7,
  allianceId: 3,
  presetKey: 'bear-trap-1',
  name: 'Bear Trap 1',
  emoji: '🐻',
  recurrence: { kind: 'every_n_days', intervalDays: 2 },
  anchorAt: START,
  durationMinutes: 30,
  reminderOffsetsMin: [30, 10, 0],
  postAheadHours: 24,
  mentionRole: true,
  rsvpOptions: ['Yes', 'No', 'Maybe'],
  channelId: 'events-ch',
  status: 'active',
  createdBy: testIdentity('staff-1'),
  ...overrides,
});
const summary = (overrides: Partial<EventRow> = {}): EventSummary => ({
  event: event(overrides),
  next: null,
  allianceTag: 'ELM',
});
const editForm: WizardForm = {
  mode: 'edit',
  custom: false,
  values: { date: '2026-12-01', time: '18:00', repeat: 'every 2 days', name: '', duration: '' },
};

function setup(actor: Actor = staff) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const events = {
    list: vi.fn(async () => [summary()]),
    summary: vi.fn(async () => summary()),
    pause: vi.fn(async () => event({ status: 'paused' })),
    resume: vi.fn(async () => ({ event: event(), next: null })),
    skipNext: vi.fn(async () => ({ event: event(), skipped: START, next: null })),
    cancelOccurrence: vi.fn(async () => ({ event: event(), skipped: START, next: null })),
    remove: vi.fn(async () => event()),
  };
  const wizard = {
    start: vi.fn(async () => ({
      sessionId: SID,
      choices: [{ value: 'bear-trap-1', label: 'Bear Trap 1', description: 'Bear Trap', emoji: '🐻' }],
    })),
    startEdit: vi.fn(async () => ({ sessionId: SID, form: editForm })),
  };
  const ctx = {
    router,
    actors: { fromInteraction: vi.fn(async () => actor) },
    alliances: {
      findByTag: vi.fn(async (tag: string) =>
        tag.toUpperCase() === 'ELM' ? { id: 3, tag: 'ELM', status: 'active' } : null,
      ),
    },
  } as unknown as ModuleContext;
  registerManageHandlers(ctx, events as unknown as EventService, wizard as unknown as WizardService);
  return { router, events, wizard };
}

const contentOf = (payload: unknown) => (payload as { content?: string }).content;
const command = (subcommand: string, options: Record<string, unknown> = {}) =>
  fakeInteraction({ kind: 'command', commandName: 'event', subcommand, options });

describe('/event and the event panels', () => {
  it('/event list shows every event to an Admin and the own alliance to the staff', async () => {
    const asAdmin = setup(admin);
    const { interaction, calls } = command('list');
    await asAdmin.router.dispatch(interaction);
    expect(asAdmin.events.list).toHaveBeenCalledWith(admin, 'all');
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(customIdsOf(calls[1]?.payload)).toEqual(['events:pick:v1']);
    const asStaff = setup(staff);
    await asStaff.router.dispatch(command('list').interaction);
    expect(asStaff.events.list).toHaveBeenCalledWith(staff, 3);
  });

  it('the Events button lists the events of its panel', async () => {
    const { router, events } = setup();
    await router.dispatch(fakeInteraction({ kind: 'button', customId: 'events:list:v1:none' }).interaction);
    expect(events.list).toHaveBeenCalledWith(staff, null);
  });

  it('/event create opens the wizard for the alliance given, or for the own one', async () => {
    const { router, wizard } = setup();
    await router.dispatch(command('create').interaction);
    expect(wizard.start).toHaveBeenLastCalledWith(staff, 3);
    await router.dispatch(command('create', { alliance: 'elm' }).interaction);
    expect(wizard.start).toHaveBeenLastCalledWith(staff, 3);
    const unknown = command('create', { alliance: 'zzz' });
    await router.dispatch(unknown.interaction);
    expect(contentOf(unknown.calls.at(-1)?.payload)).toBe(structureStrings.allianceNotFound('ZZZ'));
    expect(wizard.start).toHaveBeenCalledTimes(2);
  });

  it('/event edit opens the schedule form as its first answer', async () => {
    const { router, wizard } = setup();
    const { interaction, calls } = command('edit', { id: 7 });
    await router.dispatch(interaction);
    expect(wizard.startEdit).toHaveBeenCalledWith(staff, 7);
    expect(calls.map((c) => c.method)).toEqual(['showModal']);
  });

  it('/event pause, resume and skip-next answer with what happened', async () => {
    const { router, events } = setup();
    const run = async (subcommand: string) => {
      const { interaction, calls } = command(subcommand, { id: 7 });
      await router.dispatch(interaction);
      return contentOf(calls.at(-1)?.payload);
    };
    expect(await run('pause')).toBe(s.paused('🐻 Bear Trap 1'));
    expect(await run('resume')).toBe(s.resumed('🐻 Bear Trap 1', null));
    expect(await run('skip-next')).toBe(
      s.skipped('🐻 Bear Trap 1', Math.floor(START.getTime() / 1000), null),
    );
    expect(events.skipNext).toHaveBeenCalledWith(staff, 7);
  });

  it('/event delete asks first, and the confirmation deletes', async () => {
    const { router, events } = setup();
    const ask = command('delete', { id: 7 });
    await router.dispatch(ask.interaction);
    expect(events.remove).not.toHaveBeenCalled();
    expect(contentOf(ask.calls.at(-1)?.payload)).toBe(s.confirmDelete('🐻 Bear Trap 1'));
    expect(customIdsOf(ask.calls.at(-1)?.payload)).toEqual([
      'events:delete-confirm:v1:7',
      'events:card:v1:7',
    ]);
    const confirm = fakeInteraction({ kind: 'button', customId: 'events:delete-confirm:v1:7' });
    await router.dispatch(confirm.interaction);
    expect(events.remove).toHaveBeenCalledWith(staff, 7);
    expect(confirm.calls.at(-1)?.payload).toMatchObject({
      content: s.deleted('🐻 Bear Trap 1'),
      components: [],
    });
  });

  it('picking an event shows its card, and the card buttons update it in place', async () => {
    const { router, events } = setup();
    const pick = fakeInteraction({ kind: 'select', customId: 'events:pick:v1', values: ['7'] });
    await router.dispatch(pick.interaction);
    expect(pick.calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(events.summary).toHaveBeenCalledWith(staff, 7);
    expect(customIdsOf(pick.calls[1]?.payload)).toEqual([
      'events:edit:v1:7',
      'events:pause:v1:7',
      'events:skip:v1:7',
      'events:delete:v1:7',
    ]);
    events.summary.mockResolvedValueOnce(summary({ status: 'paused' }));
    const pause = fakeInteraction({ kind: 'button', customId: 'events:pause:v1:7' });
    await router.dispatch(pause.interaction);
    expect(pause.calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(contentOf(pause.calls[1]?.payload)).toBe(s.paused('🐻 Bear Trap 1'));
    expect(customIdsOf(pause.calls[1]?.payload)).toContain('events:resume:v1:7');
  });

  it('Edit schedule on the card opens the form', async () => {
    const { router, wizard } = setup();
    const { interaction, calls } = fakeInteraction({ kind: 'button', customId: 'events:edit:v1:7' });
    await router.dispatch(interaction);
    expect(wizard.startEdit).toHaveBeenCalledWith(staff, 7);
    expect(calls.map((c) => c.method)).toEqual(['showModal']);
  });

  it('Skip next on a card with an occurrence cancels exactly that occurrence', async () => {
    const { router, events } = setup();
    const skip = fakeInteraction({ kind: 'button', customId: 'events:skip:v1:7:41' });
    await router.dispatch(skip.interaction);
    expect(events.cancelOccurrence).toHaveBeenCalledWith(staff, 7, 41);
    expect(events.skipNext).not.toHaveBeenCalled();
    expect(contentOf(skip.calls.at(-1)?.payload)).toBe(
      s.skipped('🐻 Bear Trap 1', Math.floor(START.getTime() / 1000), null),
    );
    const running = fakeInteraction({ kind: 'button', customId: 'events:skip:v1:7' });
    await router.dispatch(running.interaction);
    expect(events.skipNext).toHaveBeenCalledWith(staff, 7);
  });

  it('the button after an Edit cancels the announced occurrence and leaves no buttons', async () => {
    const { router, events } = setup();
    const press = fakeInteraction({ kind: 'button', customId: 'events:skip-occ:v1:7:41' });
    await router.dispatch(press.interaction);
    expect(press.calls.map((c) => c.method)).toEqual(['deferUpdate', 'editReply']);
    expect(events.cancelOccurrence).toHaveBeenCalledWith(staff, 7, 41);
    expect(press.calls[1]?.payload).toMatchObject({
      content: s.skipped('🐻 Bear Trap 1', Math.floor(START.getTime() / 1000), null),
      components: [],
    });
    for (const bad of ['events:skip-occ:v1:7', 'events:skip-occ:v1:7:0', 'events:skip-occ:v1:7:x']) {
      const wrong = fakeInteraction({ kind: 'button', customId: bad });
      await router.dispatch(wrong.interaction);
      expect(contentOf(wrong.calls.at(-1)?.payload)).toBe(coreStrings.unknownInteraction);
    }
    expect(events.cancelOccurrence).toHaveBeenCalledTimes(1);
  });

  it('limits the event id of the slash commands to a Postgres integer', () => {
    const sub = eventCommands[0]?.options?.find((o) => o.name === 'pause') as {
      options: { name: string; min_value: number; max_value: number }[];
    };
    expect(sub.options[0]).toMatchObject({ name: 'id', min_value: 1, max_value: 2_147_483_647 });
  });
});
