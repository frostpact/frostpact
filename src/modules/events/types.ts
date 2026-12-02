import type { IdentityId } from '../../core/identity/types.ts';

export type Recurrence =
  { kind: 'once' } | { kind: 'every_n_days'; intervalDays: number } | { kind: 'weekly'; weekdays: number[] };

/** A recurrence from the catalog: a weekly one may leave the days to the first date (null). */
export type PresetRecurrence =
  | { kind: 'once' }
  | { kind: 'every_n_days'; intervalDays: number }
  | { kind: 'weekly'; weekdays: number[] | null };

export type EventScope = 'alliance' | 'state';
export type EventStatus = 'active' | 'paused';
export type OccurrenceStatus = 'scheduled' | 'posted' | 'skipped' | 'done';

export interface EventPreset {
  key: string;
  name: string;
  emoji: string;
  description: string;
  scope: EventScope;
  defaultRecurrence: PresetRecurrence;
  durationMinutes: number;
  /** Minutes before the start, largest first. */
  reminderOffsetsMin: number[];
  /** Empty: no answer buttons. */
  rsvpOptions: string[];
  postAheadHours: number;
}

export interface EventRow {
  id: number;
  /** null: state event, posted in the common #events channel. */
  allianceId: number | null;
  presetKey: string | null;
  name: string;
  emoji: string;
  recurrence: Recurrence;
  /** The first start of the series: every later start follows from it. */
  anchorAt: Date;
  durationMinutes: number;
  reminderOffsetsMin: number[];
  postAheadHours: number;
  mentionRole: boolean;
  rsvpOptions: string[];
  channelId: string;
  status: EventStatus;
  createdBy: IdentityId;
}

export interface OccurrenceRow {
  id: number;
  eventId: number;
  startsAt: Date;
  messageId: string | null;
  reminderMessageIds: string[];
  status: OccurrenceStatus;
  /** The answers its announcement shows, saved when it is posted; null before. */
  rsvpOptions: string[] | null;
}

/** The fields of an event apart from its alliance and its schedule: what the panel edits. */
export interface EventFields {
  name: string;
  emoji: string;
  durationMinutes: number;
  reminderOffsetsMin: number[];
  postAheadHours: number;
  mentionRole: boolean;
  rsvpOptions: string[];
}

/** A new first start and recurrence of an event series. */
export interface EventSchedule {
  startsAt: Date;
  recurrence: Recurrence;
}

/** A full edit of an event: every field, and the schedule (null: the schedule stays as it is). */
export interface EventUpdate extends EventFields {
  schedule: EventSchedule | null;
}

/** A new event series; startsAt is its first occurrence. The service adds the channel and the author. */
export interface NewEvent {
  allianceId: number | null;
  presetKey: string | null;
  name: string;
  emoji: string;
  recurrence: Recurrence;
  startsAt: Date;
  durationMinutes: number;
  reminderOffsetsMin: number[];
  postAheadHours: number;
  mentionRole: boolean;
  rsvpOptions: string[];
}

export interface EventSummary {
  event: EventRow;
  /** The next occurrence that has not started yet. */
  next: OccurrenceRow | null;
  allianceTag: string | null;
}

export interface AttendanceEntry {
  identityId: IdentityId;
  /** null: a person without Discord (a portal member): never mentioned, never looked up on the server. */
  discordUserId: string | null;
  displayName: string;
  option: string;
  answeredAt: Date;
}

export interface Attendance {
  event: EventRow;
  occurrence: OccurrenceRow;
  /** Sorted by answer (in the order of the buttons), then by time. */
  entries: AttendanceEntry[];
}
