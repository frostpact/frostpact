import { describe, expect, it } from 'vitest';
import { checkFields, customPreset, loadPresets, parsePresets } from '../../../src/modules/events/presets.ts';
import { eventsStrings as s } from '../../../src/modules/events/strings.ts';
import type { EventFields } from '../../../src/modules/events/types.ts';

const minimal = (extra = '') => `version: 1
presets:
  - key: test
    name: Test
    emoji: '🧪'
    description: A test event
    scope: alliance
    default_recurrence: { kind: once }
    duration_minutes: 30
    reminder_offsets_min: [0, 30, 10]
${extra}`;

describe('event presets', () => {
  it('loads the shipped catalog with the proposed recurrences', () => {
    const presets = loadPresets('config');
    expect(presets.map((p) => p.key)).toEqual([
      'bear-trap-1',
      'bear-trap-2',
      'crazy-joe',
      'foundry-battle',
      'canyon-clash',
      'svs',
      'alliance-championship',
    ]);
    const byKey = new Map(presets.map((p) => [p.key, p]));
    expect(byKey.get('bear-trap-1')).toMatchObject({
      scope: 'alliance',
      defaultRecurrence: { kind: 'every_n_days', intervalDays: 2 },
      durationMinutes: 30,
      reminderOffsetsMin: [30, 10, 0],
      rsvpOptions: ['Yes', 'No', 'Maybe'],
      postAheadHours: 24,
    });
    expect(byKey.get('crazy-joe')?.defaultRecurrence).toEqual({ kind: 'weekly', weekdays: [2, 4] });
    expect(byKey.get('foundry-battle')).toMatchObject({
      defaultRecurrence: { kind: 'every_n_days', intervalDays: 14 },
      durationMinutes: 60,
      reminderOffsetsMin: [60, 30, 10, 0],
      rsvpOptions: ['Legion 1', 'Legion 2', 'Unavailable'],
    });
    expect(byKey.get('canyon-clash')).toMatchObject({
      defaultRecurrence: { kind: 'every_n_days', intervalDays: 28 },
      rsvpOptions: ['Legion 1', 'Legion 2', 'Unavailable'],
    });
    expect(byKey.get('svs')).toMatchObject({
      scope: 'state',
      defaultRecurrence: { kind: 'every_n_days', intervalDays: 28 },
    });
    expect(byKey.get('alliance-championship')?.defaultRecurrence).toEqual({ kind: 'weekly', weekdays: null });
  });

  it('fills the defaults and sorts the reminders from the earliest', () => {
    const [preset] = parsePresets(minimal());
    expect(preset).toMatchObject({
      rsvpOptions: ['Yes', 'No', 'Maybe'],
      postAheadHours: 24,
      reminderOffsetsMin: [30, 10, 0],
    });
  });

  it('accepts an event without answer buttons', () => {
    expect(parsePresets(minimal('    rsvp_options: []'))[0]?.rsvpOptions).toEqual([]);
  });

  it.each([
    ['an unknown field', minimal('    colour: red'), /colour/],
    ['too many answers', minimal("    rsvp_options: ['A', 'B', 'C', 'D', 'E']"), /rsvp_options/],
    [
      'repeated reminders',
      minimal().replace('[0, 30, 10]', '[10, 10]'),
      /reminder offsets must be different/,
    ],
    ['a reserved key', minimal().replace('key: test', 'key: custom'), /reserved/],
    [
      'a bad weekday',
      minimal().replace('{ kind: once }', '{ kind: weekly, weekdays: [funday] }'),
      /weekdays/,
    ],
    ['broken YAML', 'version: [', /Invalid event presets/],
  ])('rejects %s', (_label, source, error) => {
    expect(() => parsePresets(source)).toThrow(error);
  });

  it('rejects two presets with the same key', () => {
    const twice = minimal() + (minimal().split('presets:\n')[1] ?? '');
    expect(() => parsePresets(twice)).toThrow(/duplicate key "test"/);
  });

  it('gives custom events sensible defaults', () => {
    expect(customPreset('state')).toMatchObject({
      key: 'custom-state',
      scope: 'state',
      emoji: '📅',
      durationMinutes: 30,
      reminderOffsetsMin: [30, 10, 0],
      rsvpOptions: ['Yes', 'No', 'Maybe'],
      postAheadHours: 24,
      defaultRecurrence: { kind: 'once' },
    });
    expect(customPreset('alliance').key).toBe('custom');
  });
});

describe('checkFields', () => {
  const fields = (over: Partial<EventFields> = {}): EventFields => ({
    name: 'Bear Trap 1',
    emoji: '🐻',
    durationMinutes: 30,
    reminderOffsetsMin: [10, 30, 0],
    postAheadHours: 24,
    mentionRole: true,
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    ...over,
  });

  it('trims the texts and sorts the reminders, largest first', () => {
    expect(
      checkFields(fields({ name: '  Bear Trap 1 ', emoji: ' 🐻 ', rsvpOptions: [' Legion 1', 'Legion 2 '] })),
    ).toEqual({
      name: 'Bear Trap 1',
      emoji: '🐻',
      durationMinutes: 30,
      reminderOffsetsMin: [30, 10, 0],
      postAheadHours: 24,
      mentionRole: true,
      rsvpOptions: ['Legion 1', 'Legion 2'],
    });
    expect(checkFields(fields({ reminderOffsetsMin: [], rsvpOptions: [], postAheadHours: 0 }))).toMatchObject(
      {
        reminderOffsetsMin: [],
        rsvpOptions: [],
        postAheadHours: 0,
      },
    );
  });

  it.each([
    [{ name: ' ' }, s.invalidName],
    [{ name: 'x'.repeat(51) }, s.invalidName],
    [{ name: 'Two\nlines' }, s.invalidName],
    [{ emoji: '' }, s.invalidEmoji],
    [{ emoji: '🐻'.repeat(6) }, s.invalidEmoji],
    [{ durationMinutes: 0 }, s.invalidDuration],
    [{ durationMinutes: 1441 }, s.invalidDuration],
    [{ durationMinutes: 1.5 }, s.invalidDuration],
    [{ reminderOffsetsMin: [60, 30, 15, 10, 5, 0] }, s.invalidReminders],
    [{ reminderOffsetsMin: [10, 10] }, s.invalidReminders],
    [{ reminderOffsetsMin: [-1] }, s.invalidReminders],
    [{ reminderOffsetsMin: [1441] }, s.invalidReminders],
    [{ postAheadHours: -1 }, s.invalidPostAhead],
    [{ postAheadHours: 169 }, s.invalidPostAhead],
    [{ rsvpOptions: ['A', 'B', 'C', 'D', 'E'] }, s.invalidOptions],
    [{ rsvpOptions: ['Yes', ' '] }, s.invalidOptions],
    [{ rsvpOptions: ['x'.repeat(81)] }, s.invalidOptions],
    [{ rsvpOptions: ['Yes', 'yes '] }, s.invalidOptions],
  ] as [Partial<EventFields>, string][])('refuses %o with its message', (over, message) => {
    expect(() => checkFields(fields(over))).toThrow(message);
  });
});
