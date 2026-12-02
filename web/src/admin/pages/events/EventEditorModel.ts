/**
 * Form model of the event editor: the presets of the bot's catalog, the form of an event, the bodies of the create and edit calls.
 * The rules of an event (lengths, limits, the first day of a weekly event) are the server's (checkFields,
 * checkSchedule): the form checks only that each field is filled in and readable, and shows the server's message.
 */
import type {
  Alliance,
  AllianceEvent,
  EventCreateBody,
  EventFields,
  EventPresetView,
  EventUpdateBody,
  Occurrence,
  Recurrence,
} from '@api/admin';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';

export type RepeatKind = 'once' | 'daily' | 'every_n' | 'weekly';

export interface EditorForm {
  /** The preset card chosen: `${scope}:${key}` (`custom` for the custom events). */
  presetId: string;
  presetKey: string | null;
  name: string;
  emoji: string;
  /** '' = whole state */
  allianceId: string;
  date: string; // YYYY-MM-DD, UTC
  time: string; // HH:MM, UTC
  repeatKind: RepeatKind;
  everyN: string;
  weekdays: number[]; // 0 = Sun .. 6 = Sat
  duration: string;
  reminders: number[];
  postAhead: string;
  mentionRole: boolean;
  options: string[];
}

export const YNM = ['Yes', 'No', 'Maybe'];
export const LEGION = ['Legion 1', 'Legion 2', 'Unavailable'];
/** The bot's limits (presets.ts), here only to stop typing or adding chips the server would refuse. */
export const MAX_NAME = 50;
export const MAX_REMINDERS = 5;
export const MAX_OPTIONS = 4;

export const presetId = (p: Pick<EventPresetView, 'scope' | 'key'>) => `${p.scope}:${p.key ?? 'custom'}`;

export const WEEKDAYS: { value: number; short: string; long: string }[] = [
  { value: 1, short: 'Mon', long: 'Monday' },
  { value: 2, short: 'Tue', long: 'Tuesday' },
  { value: 3, short: 'Wed', long: 'Wednesday' },
  { value: 4, short: 'Thu', long: 'Thursday' },
  { value: 5, short: 'Fri', long: 'Friday' },
  { value: 6, short: 'Sat', long: 'Saturday' },
  { value: 0, short: 'Sun', long: 'Sunday' },
];
export const EMOJI_SUGGESTIONS = ['🐻', '🤪', '🏭', '🏜️', '🏆', '⚔️', '📣', '🎯', '🛡️', '🔥', '❄️', '🎁'];

const pad = (n: number) => String(n).padStart(2, '0');
export const isoDate = (d: Date) =>
  `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const isoTime = (d: Date) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
export const toAnchor = (date: string, time: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const d = new Date(`${date}T${time}:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};
/** The channel the template gives the alliance; the event page shows the real one. */
export const channelFor = (alliance: Alliance | undefined) =>
  alliance ? `#${alliance.tag.toLowerCase()}-events` : '#events';
export const reminderText = (m: number) => (m === 0 ? 'At start' : `${m} min before`);

/**
 * When the preview says the announcement goes out: at its time, or now when that time is already past (the bot
 * posts it on save, as the line under the preview says).
 */
export function postLabel(postAt: Date | null, now = new Date()): string {
  if (postAt === null) return 'when posted';
  return postAt.getTime() > now.getTime() ? fmtRelative(postAt, now) : 'now';
}

/** An edit at the date of an occurrence already announced: saving draws that announcement again. */
export function announcedAt(upcoming: readonly Occurrence[], anchor: Date | null): boolean {
  return (
    anchor !== null &&
    upcoming.some((o) => o.status === 'posted' && Date.parse(o.startsAt) === anchor.getTime())
  );
}

/**
 * The line under the preview: an announcement already posted is updated on save; one not posted yet goes out at its
 * time, or on save when that time is past.
 */
export function postLine(postAt: Date | null, announced: boolean, now = new Date()): string {
  if (announced) return 'The bot updates the announcement already posted as soon as you save.';
  return postAt && postAt.getTime() > now.getTime()
    ? `The bot posts the announcement on ${fmtDateTime(postAt)}.`
    : 'The bot posts the announcement as soon as you save.';
}
const dayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export function buildRecurrence(f: EditorForm): Recurrence {
  if (f.repeatKind === 'once') return { kind: 'once' };
  if (f.repeatKind === 'daily') return { kind: 'every_n_days', days: 1 };
  if (f.repeatKind === 'every_n') return { kind: 'every_n_days', days: Number(f.everyN) };
  return { kind: 'weekly', weekdays: [...f.weekdays].sort((a, b) => a - b) };
}

function repeatOf(
  r: EventPresetView['recurrence'],
  date: string,
): Pick<EditorForm, 'repeatKind' | 'everyN' | 'weekdays'> {
  switch (r.kind) {
    case 'once':
      return { repeatKind: 'once', everyN: '2', weekdays: [] };
    case 'every_n_days':
      return r.days === 1
        ? { repeatKind: 'daily', everyN: '2', weekdays: [] }
        : { repeatKind: 'every_n', everyN: String(r.days), weekdays: [] };
    case 'weekly':
      // A weekly preset without days repeats on the day of the first date (the wizard's rule).
      return { repeatKind: 'weekly', everyN: '2', weekdays: r.weekdays ?? [dayOf(date)] };
  }
}

/** Fills name, emoji, repeats, duration, reminders, post ahead and answers; keeps date, time, alliance and mention. */
export function applyPreset(f: EditorForm, p: EventPresetView, defaultAlliance: string): EditorForm {
  const allianceId = p.scope === 'state' ? '' : f.allianceId === '' ? defaultAlliance : f.allianceId;
  return {
    ...f,
    presetId: presetId(p),
    presetKey: p.key,
    name: p.key === null ? '' : p.name,
    emoji: p.emoji,
    allianceId,
    ...repeatOf(p.recurrence, f.date),
    duration: String(p.durationMinutes),
    reminders: [...p.reminderOffsets],
    postAhead: String(p.postAheadHours),
    options: [...p.rsvpOptions],
  };
}

/** A new form: tomorrow at 18:00 UTC, from the first preset. */
export function newForm(first: EventPresetView, allianceId: string, now = new Date()): EditorForm {
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const blank: EditorForm = {
    presetId: '',
    presetKey: null,
    name: '',
    emoji: '',
    allianceId,
    date: isoDate(tomorrow),
    time: '18:00',
    repeatKind: 'once',
    everyN: '2',
    weekdays: [],
    duration: '60',
    reminders: [],
    postAhead: '24',
    mentionRole: true,
    options: YNM,
  };
  return applyPreset(blank, first, allianceId);
}

/**
 * The date an edit proposes: the first occurrence that has not started yet (as Edit schedule on Discord, which reads
 * `startsAt > now`), never one in progress; null when none is ahead.
 */
export function firstFutureStart(upcoming: readonly Occurrence[], now: Date): string | null {
  const ahead = upcoming.filter((o) => Date.parse(o.startsAt) > now.getTime());
  ahead.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return ahead[0]?.startsAt ?? null;
}

/** The form of an event to edit; the date is the next occurrence's (as Edit schedule on Discord), else the first. */
export function formFromEvent(e: AllianceEvent, nextStart: string | null): EditorForm {
  const at = new Date(nextStart ?? e.anchorAt);
  const r = e.recurrence;
  return {
    presetId: '',
    presetKey: e.presetKey,
    name: e.name,
    emoji: e.emoji,
    allianceId: e.allianceId ?? '',
    date: isoDate(at),
    time: isoTime(at),
    repeatKind:
      r.kind === 'once' ? 'once' : r.kind === 'weekly' ? 'weekly' : r.days === 1 ? 'daily' : 'every_n',
    everyN: r.kind === 'every_n_days' && r.days > 1 ? String(r.days) : '2',
    weekdays: r.kind === 'weekly' ? [...r.weekdays] : [],
    duration: String(e.durationMinutes),
    reminders: [...e.reminderOffsets],
    postAhead: String(e.postAheadHours),
    mentionRole: e.mentionRole,
    options: [...e.rsvpOptions],
  };
}

export function fieldsOf(f: EditorForm): EventFields {
  return {
    name: f.name.trim(),
    emoji: f.emoji.trim(),
    durationMinutes: Number(f.duration),
    reminderOffsets: [...f.reminders].sort((a, b) => b - a),
    postAheadHours: Number(f.postAhead),
    mentionRole: f.mentionRole,
    rsvpOptions: f.options.map((o) => o.trim()),
  };
}

export function createBody(f: EditorForm): EventCreateBody {
  return {
    ...fieldsOf(f),
    allianceId: f.allianceId === '' ? null : f.allianceId,
    presetKey: f.presetKey,
    startsAt: toAnchor(f.date, f.time)?.toISOString() ?? '',
    recurrence: buildRecurrence(f),
  };
}

/** The schedule only when the date, the time or the repeats changed (null keeps the calendar). */
export function updateBody(f: EditorForm, original: EditorForm): EventUpdateBody {
  const same = (a: Recurrence, b: Recurrence) => JSON.stringify(a) === JSON.stringify(b);
  const moved =
    f.date !== original.date ||
    f.time !== original.time ||
    !same(buildRecurrence(f), buildRecurrence(original));
  return {
    ...fieldsOf(f),
    schedule: moved
      ? { startsAt: toAnchor(f.date, f.time)?.toISOString() ?? '', recurrence: buildRecurrence(f) }
      : null,
  };
}

export type StepKey = 'event' | 'schedule' | 'answers';
export const FIELD_STEP: Record<string, number> = {
  name: 0,
  emoji: 0,
  date: 1,
  everyN: 1,
  weekdays: 1,
  duration: 1,
  postAhead: 1,
  options: 2,
};

const isInt = (s: string) => /^\d+$/.test(s.trim());

/** The fields that are empty or unreadable; the limits are the server's. */
export function validate(f: EditorForm): Record<string, string> {
  const e: Record<string, string> = {};
  if (f.name.trim() === '') e.name = 'Give the event a name.';
  if (f.emoji.trim() === '') e.emoji = 'Pick an emoji.';
  if (!toAnchor(f.date, f.time)) e.date = 'Pick a date and a time.';
  if (f.repeatKind === 'every_n' && !isInt(f.everyN)) e.everyN = 'Use a number of days.';
  if (f.repeatKind === 'weekly' && f.weekdays.length === 0) e.weekdays = 'Pick at least one day.';
  if (!isInt(f.duration)) e.duration = 'Use a number of minutes.';
  if (!isInt(f.postAhead)) e.postAhead = 'Use a number of hours.';
  if (f.options.some((o) => o.trim() === '')) e.options = 'Write each answer, or remove it.';
  return e;
}
export const stepOfErrors = (e: Record<string, string>, step: number) =>
  Object.keys(e).some((k) => FIELD_STEP[k] === step);
