import { randomBytes } from 'node:crypto';
import { and, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { calendarTokens, eventOccurrences, eventRsvps, events } from '../../../core/db/schema.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { hashToken } from '../../../core/web/sessions.ts';
import { projections } from '../../admin/read/events.ts';
import { optionState } from '../../events/attendanceRules.ts';
import { toEvent, toOccurrence } from '../../events/eventRepo.ts';
import { MAX_DURATION_MIN } from '../../events/presets.ts';
import type { MemberRepo } from '../../members/memberRepo.ts';
import type { AllianceRepo } from '../../structure/allianceRepo.ts';
import type { CalendarLink, PortalCalendar, PortalLanguage } from '../api/types.ts';
import { serverText, soonText } from '../i18n/index.ts';
import type { PortalPrefs } from '../prefs.ts';
import { icsCalendar, icsDate, type IcsEvent } from './ics.ts';

export const CALENDAR_DAYS = 60;
export const CALENDAR_TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const CALENDAR_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export interface CalendarItem {
  eventId: number;
  title: string;
  startsAt: Date;
  durationMinutes: number;
  reminders: readonly number[];
}

/**
 * The dates of the next `days` a member sees on Discord: the open rows of the bot, still going or
 * ahead, and the dates the recurrence gives after them (projections: the bot makes only the next row). A date the
 * person answered No to goes; a cancelled one is a row, so no projection takes its place.
 */
export async function calendarItems(
  db: Db,
  q: { allianceId: number; viewer: IdentityId; now: Date; days: number },
): Promise<CalendarItem[]> {
  const until = new Date(q.now.getTime() + q.days * DAY_MS);
  const list = (
    await db
      .select()
      .from(events)
      .where(or(isNull(events.allianceId), eq(events.allianceId, q.allianceId)))
  ).map(toEvent);
  if (list.length === 0) return [];
  const rows = (
    await db
      .select()
      .from(eventOccurrences)
      .where(
        and(
          inArray(
            eventOccurrences.eventId,
            list.map((e) => e.id),
          ),
          gte(eventOccurrences.startsAt, new Date(q.now.getTime() - MAX_DURATION_MIN * MINUTE_MS)),
          lt(eventOccurrences.startsAt, until),
        ),
      )
  ).map(toOccurrence);
  const answered =
    rows.length === 0
      ? []
      : await db
          .select({ id: eventRsvps.occurrenceId, option: eventRsvps.option })
          .from(eventRsvps)
          .where(
            and(
              eq(eventRsvps.identityId, q.viewer),
              inArray(
                eventRsvps.occurrenceId,
                rows.map((o) => o.id),
              ),
            ),
          );
  const declined = new Set(answered.filter((a) => optionState(a.option) === 'notgoing').map((a) => a.id));
  const items: CalendarItem[] = [];
  for (const event of list) {
    const item = (startsAt: Date): CalendarItem => ({
      eventId: event.id,
      title: `${event.emoji} ${event.name}`,
      startsAt,
      durationMinutes: event.durationMinutes,
      reminders: event.reminderOffsetsMin,
    });
    const own = rows.filter((o) => o.eventId === event.id);
    for (const o of own) {
      const end = o.startsAt.getTime() + event.durationMinutes * MINUTE_MS;
      const open = o.status === 'scheduled' || o.status === 'posted';
      if (open && end > q.now.getTime() && !declined.has(o.id)) items.push(item(o.startsAt));
    }
    for (const startsAt of projections(event, own, q.now, until, q.now)) items.push(item(startsAt));
  }
  return items.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.eventId - b.eventId);
}

/** The VEVENTs: stable UIDs, the fixed parts in the language of the person. */
export function toIcsEvents(
  items: readonly CalendarItem[],
  ctx: { publicUrl: string; language: PortalLanguage },
): IcsEvent[] {
  const host = new URL(ctx.publicUrl).hostname;
  const url = `${ctx.publicUrl}/portal/events`;
  return items.map((i) => ({
    uid: `ev-${i.eventId}-${icsDate(i.startsAt)}@${host}`,
    start: i.startsAt,
    durationMinutes: i.durationMinutes,
    summary: i.title,
    description: serverText(ctx.language, 'ics.description', { url }),
    url,
    alarms: i.reminders.map((m) => ({ minutesBefore: m, text: soonText(ctx.language, i.title, m) })),
  }));
}

export interface CalendarDeps {
  db: Db;
  members: MemberRepo;
  prefs: PortalPrefs;
  /** The tag of the alliance in the name of the calendar. */
  alliances: AllianceRepo;
  /** With the portal closed only the calendar of an Admin has events. */
  admitted: (identityId: IdentityId) => Promise<boolean>;
  /** False without the events module: the file stays valid, with no events. */
  events: boolean;
  publicUrl: string;
  /** BRAND_NAME: the name of the calendar and its PRODID. */
  brand: string;
}

/** The personal calendar: one address per person, only its hash kept, a new one on Reset. */
export class CalendarService {
  private readonly deps: CalendarDeps;

  constructor(deps: CalendarDeps) {
    this.deps = deps;
  }

  async status(identityId: IdentityId): Promise<PortalCalendar> {
    const [row] = await this.deps.db
      .select({ createdAt: calendarTokens.createdAt })
      .from(calendarTokens)
      .where(eq(calendarTokens.identityId, identityId));
    return { active: row !== undefined, createdAt: row?.createdAt.toISOString() ?? null };
  }

  /** A new address; the old one stops at once. The token is in the answer only. */
  async reset(identityId: IdentityId, language: PortalLanguage, now: Date): Promise<CalendarLink> {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    await this.deps.db
      .insert(calendarTokens)
      .values({ identityId, tokenHash, language, createdAt: now })
      .onConflictDoUpdate({
        target: calendarTokens.identityId,
        set: { tokenHash, language, createdAt: now },
      });
    return { url: `${this.deps.publicUrl}/cal/${token}.ics` };
  }

  /** The file of a token; null for anything that is not a token of now (one answer for all, no oracle). */
  async feed(token: string, now: Date): Promise<string | null> {
    if (!CALENDAR_TOKEN.test(token)) return null;
    const [row] = await this.deps.db
      .select()
      .from(calendarTokens)
      .where(eq(calendarTokens.tokenHash, hashToken(token)));
    if (!row) return null;
    const [member, profile, admitted] = await Promise.all([
      this.deps.members.get(row.identityId),
      this.deps.prefs.language(row.identityId),
      this.deps.admitted(row.identityId),
    ]);
    const language = profile ?? row.language ?? 'en';
    // With the portal closed a valid file without events (the phone keeps the subscription), refilled
    // by itself when the portal opens again.
    const approved = admitted && member?.status === 'approved' ? member : null;
    const alliance = approved === null ? null : await this.deps.alliances.findById(approved.allianceId);
    const items =
      approved === null || !this.deps.events
        ? []
        : await calendarItems(this.deps.db, {
            allianceId: approved.allianceId,
            viewer: row.identityId,
            now,
            days: CALENDAR_DAYS,
          });
    return icsCalendar({
      brand: this.deps.brand,
      // "{brand} events · {tag}" for a member, "{brand} events" for anyone else.
      name: alliance
        ? serverText(language, 'ics.nameAlliance', { brand: this.deps.brand, alliance: alliance.tag })
        : serverText(language, 'ics.name', { brand: this.deps.brand }),
      stamp: now,
      events: toIcsEvents(items, { publicUrl: this.deps.publicUrl, language }),
    });
  }
}
