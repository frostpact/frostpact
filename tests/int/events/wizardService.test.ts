import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SessionStore } from '../../../src/core/sessions.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { EventService } from '../../../src/modules/events/eventService.ts';
import { loadPresets } from '../../../src/modules/events/presets.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import {
  WizardService,
  type FormInput,
  type PresetChoice,
} from '../../../src/modules/events/wizardService.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { eventsEnv, FIRST, HOUR, MINUTE, NOW, plus } from '../helpers/eventsEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { testIdentity } from '../../helpers/people.ts';

/** The wizard sessions are keyed by the Discord user: the test actors all have one. */
const snowflake = (actor: { discordUserId: string | null }): string => actor.discordUserId ?? '';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup() {
  const env = await eventsEnv(db);
  const events = new EventService(env.bot.deps, env.bot.occurrences);
  const wizard = new WizardService({
    sessions: new SessionStore(db),
    presets: loadPresets('config'),
    events,
    setup: env.setup,
  });
  return {
    env,
    events,
    wizard,
    admin: actorOf(0, null, 'admin', true),
    r4: actorOf(4, env.elm.id, 'r4-elm'),
    member: actorOf(1, env.elm.id, 'member'),
  };
}

const typed = (overrides: Partial<FormInput> = {}): FormInput => ({
  date: '2026-12-01',
  time: '18:00',
  repeat: 'every 2 days',
  name: '',
  duration: '',
  ...overrides,
});
const values = (list: PresetChoice[]) => list.map((c) => c.value);
const unixOf = (at: Date) => Math.floor(at.getTime() / 1000);

describe('WizardService', () => {
  it('offers the alliance presets to the staff and the state presets to the Admins, custom events first', async () => {
    const { env, wizard, admin, r4, member } = await setup();
    expect(values(wizard.choices(r4, env.elm.id))).toEqual([
      'custom',
      'bear-trap-1',
      'bear-trap-2',
      'crazy-joe',
      'foundry-battle',
      'canyon-clash',
      'alliance-championship',
    ]);
    expect(values(wizard.choices(admin, null))).toEqual(['custom-state', 'svs']);
    expect(values(wizard.choices(admin, env.elm.id))).toEqual([
      'custom',
      'custom-state',
      'bear-trap-1',
      'bear-trap-2',
      'crazy-joe',
      'foundry-battle',
      'canyon-clash',
      'svs',
      'alliance-championship',
    ]);
    expect(wizard.choices(r4, env.abc.id)).toEqual([]);
    await expect(wizard.start(member, env.elm.id, NOW)).rejects.toThrow(coreStrings.noPermission);
  });

  it('creates an event from a preset in three steps', async () => {
    const { env, wizard, r4 } = await setup();
    const { sessionId } = await wizard.start(r4, env.elm.id, NOW);
    await expect(wizard.form(sessionId, snowflake(r4), NOW)).rejects.toThrow(s.noPresetChosen);
    await expect(wizard.pick(sessionId, r4, 'svs', NOW)).rejects.toThrow(s.unknownPreset);
    expect((await wizard.pick(sessionId, r4, 'bear-trap-1', NOW)).picked).toBe('bear-trap-1');
    expect((await wizard.form(sessionId, snowflake(r4), NOW)).values).toEqual({
      date: '',
      time: '',
      repeat: 'every 2 days',
      name: '',
      duration: '',
    });
    const preview = await wizard.submitForm(sessionId, snowflake(r4), typed(), NOW);
    expect(preview).toMatchObject({
      mode: 'create',
      channelId: await env.channel('events', env.elm.id),
      recurrence: { kind: 'every_n_days', intervalDays: 2 },
      reminderOffsetsMin: [30, 10, 0],
      mentionRole: true,
      firstPostAt: plus(FIRST, -24 * HOUR),
    });
    expect(preview.view).toMatchObject({ name: 'Bear Trap 1', startsAt: FIRST, eventId: null });
    expect((await wizard.toggleMention(sessionId, snowflake(r4), NOW)).mentionRole).toBe(false);
    const { content: message, cancel } = await wizard.confirm(sessionId, r4, NOW);
    expect(cancel).toBeNull();
    const [event] = await env.eventRepo.listEvents(env.elm.id);
    expect(event).toMatchObject({
      presetKey: 'bear-trap-1',
      mentionRole: false,
      anchorAt: FIRST,
      createdBy: testIdentity('r4-elm'),
    });
    expect(message).toBe(s.eventCreated('🐻 Bear Trap 1', event?.channelId ?? '', unixOf(FIRST)));
    await expect(wizard.form(sessionId, snowflake(r4), NOW)).rejects.toThrow(s.wizardExpired);
  });

  it('keeps what was typed when the form is wrong, so Try again shows it', async () => {
    const { env, wizard, r4 } = await setup();
    const { sessionId } = await wizard.start(r4, env.elm.id, NOW);
    await wizard.pick(sessionId, r4, 'crazy-joe', NOW);
    expect((await wizard.form(sessionId, snowflake(r4), NOW)).values.repeat).toBe('weekly tue,thu');
    const wrong = typed({ time: '25:00', repeat: 'weekly tue,thu' });
    await expect(wizard.submitForm(sessionId, snowflake(r4), wrong, NOW)).rejects.toThrow(s.invalidTime);
    expect((await wizard.form(sessionId, snowflake(r4), NOW)).values).toEqual(wrong);
  });

  it('asks for the name and the duration of a custom event', async () => {
    const { env, wizard, admin } = await setup();
    const { sessionId } = await wizard.start(admin, null, NOW);
    await wizard.pick(sessionId, admin, 'custom-state', NOW);
    expect(await wizard.form(sessionId, snowflake(admin), NOW)).toMatchObject({
      custom: true,
      values: { repeat: 'once', duration: '30' },
    });
    await expect(
      wizard.submitForm(
        sessionId,
        snowflake(admin),
        typed({ repeat: 'once', name: ' ', duration: '30' }),
        NOW,
      ),
    ).rejects.toThrow(s.invalidName);
    await expect(
      wizard.submitForm(
        sessionId,
        snowflake(admin),
        typed({ repeat: 'once', name: 'Training', duration: '0' }),
        NOW,
      ),
    ).rejects.toThrow(s.invalidDuration);
    await wizard.submitForm(
      sessionId,
      snowflake(admin),
      typed({ repeat: 'once', name: ' Training ', duration: '45' }),
      NOW,
    );
    await wizard.confirm(sessionId, admin, NOW);
    const [event] = await env.eventRepo.listEvents(null);
    expect(event).toMatchObject({
      name: 'Training',
      durationMinutes: 45,
      emoji: '📅',
      presetKey: null,
      recurrence: { kind: 'once' },
      rsvpOptions: ['Yes', 'No', 'Maybe'],
      channelId: await env.channel('events', null),
    });
  });

  it('edits the schedule of an event, starting from its next occurrence', async () => {
    const { env, wizard, events, r4 } = await setup();
    const { event } = await events.create(
      r4,
      {
        allianceId: env.elm.id,
        presetKey: 'bear-trap-1',
        name: 'Bear Trap 1',
        emoji: '🐻',
        recurrence: { kind: 'every_n_days', intervalDays: 2 },
        startsAt: FIRST,
        durationMinutes: 30,
        reminderOffsetsMin: [30, 10, 0],
        postAheadHours: 24,
        mentionRole: true,
        rsvpOptions: ['Yes', 'No', 'Maybe'],
      },
      NOW,
    );
    const { sessionId, form } = await wizard.startEdit(r4, event.id, NOW);
    expect(form).toEqual({
      mode: 'edit',
      custom: false,
      values: { date: '2026-12-01', time: '18:00', repeat: 'every 2 days', name: '', duration: '' },
    });
    await wizard.submitForm(sessionId, snowflake(r4), typed({ time: '19:30', repeat: 'daily' }), NOW);
    const { content: message, cancel } = await wizard.confirm(sessionId, r4, NOW);
    expect(cancel).toBeNull();
    const moved = plus(FIRST, 90 * MINUTE);
    expect(message).toBe(s.eventUpdated('🐻 Bear Trap 1', unixOf(moved)));
    expect(await env.eventRepo.getEvent(event.id)).toMatchObject({
      anchorAt: moved,
      recurrence: { kind: 'every_n_days', intervalDays: 1 },
    });
  });

  it('checks the owner and the age of the session, and the permissions again at Confirm', async () => {
    const { env, wizard, r4 } = await setup();
    const { sessionId } = await wizard.start(r4, env.elm.id, NOW);
    await expect(
      wizard.pick(sessionId, actorOf(4, env.elm.id, 'someone-else'), 'bear-trap-1', NOW),
    ).rejects.toThrow(s.wizardExpired);
    await wizard.pick(sessionId, r4, 'bear-trap-1', NOW);
    await wizard.submitForm(sessionId, snowflake(r4), typed(), NOW);
    const demoted = actorOf(1, env.elm.id, 'r4-elm');
    await expect(wizard.confirm(sessionId, demoted, NOW)).rejects.toThrow(coreStrings.noPermission);
    await expect(wizard.confirm(sessionId, r4, plus(NOW, 16 * MINUTE))).rejects.toThrow(s.wizardExpired);
  });

  it('creates one event only when Confirm is pressed twice at once', async () => {
    const { env, wizard, r4 } = await setup();
    const { sessionId } = await wizard.start(r4, env.elm.id, NOW);
    await wizard.pick(sessionId, r4, 'bear-trap-1', NOW);
    await wizard.submitForm(sessionId, snowflake(r4), typed(), NOW);
    const results = await Promise.allSettled([
      wizard.confirm(sessionId, r4, NOW),
      wizard.confirm(sessionId, r4, NOW),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.status === 'rejected' && String((rejected.reason as Error).message)).toBe(
      s.wizardExpired,
    );
    expect(await env.eventRepo.listEvents(env.elm.id)).toHaveLength(1);
  });

  it('keeps the session usable when Confirm fails', async () => {
    const { env, wizard, r4 } = await setup();
    const { sessionId } = await wizard.start(r4, env.elm.id, NOW);
    await wizard.pick(sessionId, r4, 'bear-trap-1', NOW);
    const soon = typed({ date: '2026-11-30', time: '10:10', repeat: 'once' });
    await wizard.submitForm(sessionId, snowflake(r4), soon, NOW);
    await expect(wizard.confirm(sessionId, r4, plus(NOW, 11 * MINUTE))).rejects.toThrow(s.startInPast);
    expect((await wizard.form(sessionId, snowflake(r4), plus(NOW, 12 * MINUTE))).values).toEqual(soon);
    expect(await env.eventRepo.listEvents(env.elm.id)).toHaveLength(0);
  });

  it('offers the cancel button for the announcement an Edit left in place', async () => {
    const { env, wizard, events, r4 } = await setup();
    const { event } = await events.create(
      r4,
      {
        allianceId: env.elm.id,
        presetKey: 'bear-trap-1',
        name: 'Bear Trap 1',
        emoji: '🐻',
        recurrence: { kind: 'every_n_days', intervalDays: 2 },
        startsAt: FIRST,
        durationMinutes: 30,
        reminderOffsetsMin: [30, 10, 0],
        postAheadHours: 24,
        mentionRole: true,
        rsvpOptions: ['Yes', 'No', 'Maybe'],
      },
      NOW,
    );
    const at = plus(FIRST, -23 * HOUR);
    await env.run(plus(FIRST, -24 * HOUR));
    const { sessionId } = await wizard.startEdit(r4, event.id, at);
    await wizard.submitForm(sessionId, snowflake(r4), typed({ date: '2026-12-01', time: '12:00' }), at);
    const result = await wizard.confirm(sessionId, r4, at);
    const [announced] = await env.eventRepo
      .occurrences(event.id)
      .then((o) => o.filter((x) => x.status === 'posted'));
    expect(result.cancel).toEqual({ eventId: event.id, occurrenceId: announced?.id, startsAt: FIRST });
    expect(result.content).toContain(s.announcedKept(unixOf(FIRST)));
  });
});
