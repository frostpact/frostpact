import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { UserFacingError } from '../../core/errors.ts';
import { MAX_INTERVAL_DAYS, WEEKDAYS } from './recurrence.ts';
import { eventsStrings as s } from './strings.ts';
import type { EventFields, EventPreset, EventScope, PresetRecurrence } from './types.ts';

export const PRESETS_FILE = 'event-presets.yaml';
/** A row of buttons holds 5: the answers plus Attendance. */
export const MAX_RSVP_OPTIONS = 4;
// The limits of an event, the same for the catalog, the wizard and the panel.
export const MAX_NAME = 50;
export const MAX_EMOJI = 10;
export const MAX_DURATION_MIN = 1440;
export const MAX_REMINDERS = 5;
export const MAX_REMINDER_OFFSET_MIN = 1440;
export const MAX_POST_AHEAD_HOURS = 168;
export const MAX_OPTION_LENGTH = 80;
export const CUSTOM_KEY = 'custom';
export const CUSTOM_STATE_KEY = 'custom-state';
const RESERVED = new Set([CUSTOM_KEY, CUSTOM_STATE_KEY]);
/** The New event menu holds 25 options: the presets plus the two custom ones. */
const MAX_PRESETS = 23;

const unique = (list: readonly unknown[]) => new Set(list).size === list.length;

const recurrenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once') }),
  z.strictObject({
    kind: z.literal('every_n_days'),
    interval_days: z.number().int().min(1).max(MAX_INTERVAL_DAYS),
  }),
  z.strictObject({ kind: z.literal('weekly'), weekdays: z.array(z.enum(WEEKDAYS)).min(1).optional() }),
]);

const presetSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9-]{1,30}$/, 'keys use 1–30 lowercase letters, digits and dashes'),
  name: z.string().min(1).max(MAX_NAME),
  emoji: z.string().min(1).max(MAX_EMOJI),
  description: z.string().min(1).max(100),
  scope: z.enum(['alliance', 'state']),
  default_recurrence: recurrenceSchema,
  duration_minutes: z.number().int().min(1).max(MAX_DURATION_MIN),
  reminder_offsets_min: z
    .array(z.number().int().min(0).max(MAX_REMINDER_OFFSET_MIN))
    .max(MAX_REMINDERS)
    .refine(unique, 'reminder offsets must be different'),
  rsvp_options: z
    .array(z.string().min(1).max(MAX_OPTION_LENGTH))
    .max(MAX_RSVP_OPTIONS)
    .refine(unique, 'RSVP options must be different')
    .default(['Yes', 'No', 'Maybe']),
  post_ahead_hours: z.number().int().min(0).max(MAX_POST_AHEAD_HOURS).default(24),
});

const catalogSchema = z.strictObject({
  version: z.literal(1),
  presets: z.array(presetSchema).min(1).max(MAX_PRESETS),
});

export function parsePresets(source: string): EventPreset[] {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (err) {
    throw new Error(`Invalid event presets: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = catalogSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid event presets: ${details}`);
  }
  const keys = result.data.presets.map((p) => p.key);
  const reserved = keys.find((k) => RESERVED.has(k));
  if (reserved) throw new Error(`Invalid event presets: key "${reserved}" is reserved for custom events`);
  const duplicate = keys.find((k, i) => keys.indexOf(k) !== i);
  if (duplicate) throw new Error(`Invalid event presets: duplicate key "${duplicate}"`);
  return result.data.presets.map(toPreset);
}

export function loadPresets(configDir: string): EventPreset[] {
  return parsePresets(readFileSync(join(configDir, PRESETS_FILE), 'utf8'));
}

/**
 * The alliance of an event made from a preset, the rule of the Discord wizard: a state preset makes a state event (no
 * alliance), an alliance preset an event of the alliance it is made for. The panel refuses the preset of the
 * other kind with the same rule.
 */
export function presetAllianceId(p: Pick<EventPreset, 'scope'>, allianceId: number | null): number | null {
  return p.scope === 'state' ? null : allianceId;
}

/** A preset fits an event of this alliance (null: of the whole state) when the wizard would give the event that one. */
export function presetFits(p: Pick<EventPreset, 'scope'>, allianceId: number | null): boolean {
  return allianceId !== null ? presetAllianceId(p, allianceId) === allianceId : p.scope === 'state';
}

/** A custom event: the form asks for the name and the duration, the rest are these defaults. */
export function customPreset(scope: EventScope): EventPreset {
  return {
    key: scope === 'state' ? CUSTOM_STATE_KEY : CUSTOM_KEY,
    name: '',
    emoji: '📅',
    description: '',
    scope,
    defaultRecurrence: { kind: 'once' },
    durationMinutes: 30,
    reminderOffsetsMin: [30, 10, 0],
    rsvpOptions: ['Yes', 'No', 'Maybe'],
    postAheadHours: 24,
  };
}

const whole = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/**
 * The fields of a new or edited event checked with the rules of the catalog: the name, the
 * emoji and the answers trimmed, the reminders largest first. The first broken field throws its message.
 */
export function checkFields(fields: EventFields): EventFields {
  const name = fields.name.trim();
  if (name.length < 1 || name.length > MAX_NAME || /[\r\n]/.test(name))
    throw new UserFacingError(s.invalidName);
  const emoji = fields.emoji.trim();
  if (emoji.length < 1 || emoji.length > MAX_EMOJI) throw new UserFacingError(s.invalidEmoji);
  if (!whole(fields.durationMinutes, 1, MAX_DURATION_MIN)) throw new UserFacingError(s.invalidDuration);
  const reminders = fields.reminderOffsetsMin;
  if (
    reminders.length > MAX_REMINDERS ||
    !unique(reminders) ||
    !reminders.every((m) => whole(m, 0, MAX_REMINDER_OFFSET_MIN))
  ) {
    throw new UserFacingError(s.invalidReminders);
  }
  if (!whole(fields.postAheadHours, 0, MAX_POST_AHEAD_HOURS)) throw new UserFacingError(s.invalidPostAhead);
  const options = fields.rsvpOptions.map((o) => o.trim());
  if (
    options.length > MAX_RSVP_OPTIONS ||
    options.some((o) => o.length < 1 || o.length > MAX_OPTION_LENGTH) ||
    !unique(options.map((o) => o.toLowerCase()))
  ) {
    throw new UserFacingError(s.invalidOptions);
  }
  return {
    name,
    emoji,
    durationMinutes: fields.durationMinutes,
    reminderOffsetsMin: [...reminders].sort((a, b) => b - a),
    postAheadHours: fields.postAheadHours,
    mentionRole: fields.mentionRole,
    rsvpOptions: options,
  };
}

function toPreset(p: z.infer<typeof presetSchema>): EventPreset {
  return {
    key: p.key,
    name: p.name,
    emoji: p.emoji,
    description: p.description,
    scope: p.scope,
    defaultRecurrence: toRecurrence(p.default_recurrence),
    durationMinutes: p.duration_minutes,
    reminderOffsetsMin: [...p.reminder_offsets_min].sort((a, b) => b - a),
    rsvpOptions: p.rsvp_options,
    postAheadHours: p.post_ahead_hours,
  };
}

function toRecurrence(r: z.infer<typeof recurrenceSchema>): PresetRecurrence {
  switch (r.kind) {
    case 'once':
      return { kind: 'once' };
    case 'every_n_days':
      return { kind: 'every_n_days', intervalDays: r.interval_days };
    case 'weekly':
      return {
        kind: 'weekly',
        weekdays: r.weekdays
          ? [...new Set(r.weekdays.map((d) => WEEKDAYS.indexOf(d)))].sort((a, b) => a - b)
          : null,
      };
  }
}
