import { ButtonStyle, EmbedBuilder, StringSelectMenuBuilder, type ButtonBuilder } from 'discord.js';
import type { MessagePayloadLike } from '../../core/gateway/types.ts';
import { encodeId } from '../../core/interactions/customId.ts';
import type { EphemeralPayload } from '../../core/interactions/respond.ts';
import { plain } from '../../core/text.ts';
import { unix } from '../structure/duration.ts';
import { formatRecurrence, formatReminders } from './recurrence.ts';
import { eventsStrings as s } from './strings.ts';
import type { Attendance, EventRow, EventSummary, OccurrenceRow, OccurrenceStatus } from './types.ts';
import { eventsButton, publicRow, row } from './ui.ts';

export const EVENT_COLOR = 0x3ba55d;
export const ENDED_COLOR = 0x99aab5;
export const CANCELLED_COLOR = 0xed4245;
/** A select menu holds at most 25 options. */
export const LIST_MAX = 25;
const FIELD_MAX = 1024;

export function eventTitle(e: { emoji: string; name: string }): string {
  return `${e.emoji} ${plain(e.name)}`;
}

/** The answers of an occurrence: the ones its announcement was posted with, else (not posted yet) the event's. */
export function answerOptions(
  event: Pick<EventRow, 'rsvpOptions'>,
  occurrence: Pick<OccurrenceRow, 'rsvpOptions'>,
): readonly string[] {
  return occurrence.rsvpOptions ?? event.rsvpOptions;
}

/**
 * What an announcement shows. eventId and occurrenceId are null in the wizard preview, occurrenceId alone on the
 * announcement of a deleted event: without an occurrence there are no buttons.
 */
export interface AnnouncementView {
  eventId: number | null;
  occurrenceId: number | null;
  name: string;
  emoji: string;
  durationMinutes: number;
  rsvpOptions: readonly string[];
  startsAt: Date;
  status: OccurrenceStatus;
  counts: ReadonlyMap<string, number>;
}

export function announcementView(
  event: EventRow,
  occurrence: Pick<OccurrenceRow, 'id' | 'startsAt' | 'status' | 'rsvpOptions'>,
  counts: ReadonlyMap<string, number>,
): AnnouncementView {
  return {
    eventId: event.id,
    occurrenceId: occurrence.id,
    name: event.name,
    emoji: event.emoji,
    durationMinutes: event.durationMinutes,
    rsvpOptions: answerOptions(event, occurrence),
    startsAt: occurrence.startsAt,
    status: occurrence.status,
    counts,
  };
}

export function announcementEmbed(v: AnnouncementView): EmbedBuilder {
  const title = eventTitle(v);
  const at = unix(v.startsAt);
  const ended = v.status === 'done';
  const cancelled = v.status === 'skipped';
  const embed = new EmbedBuilder()
    .setTitle(ended ? s.endedTitle(title) : cancelled ? s.cancelledTitle(title) : title)
    .setDescription(`${s.announcementTime(at)}\n${s.announcementDuration(v.durationMinutes)}`)
    .setColor(ended ? ENDED_COLOR : cancelled ? CANCELLED_COLOR : EVENT_COLOR)
    .setFooter({ text: v.eventId === null ? s.previewFooter : s.announcementFooter(v.eventId) });
  if (v.rsvpOptions.length > 0) {
    embed.addFields(
      v.rsvpOptions.map((option) => ({
        name: option,
        value: String(v.counts.get(option) ?? 0),
        inline: true,
      })),
    );
  }
  return embed;
}

/** Answer buttons while the occurrence is open; after the end only Attendance; nothing when cancelled. */
export function announcement(v: AnnouncementView): MessagePayloadLike {
  const id = v.occurrenceId;
  const buttons: ButtonBuilder[] = [];
  if (id !== null && v.rsvpOptions.length > 0 && v.status !== 'skipped') {
    if (v.status !== 'done') {
      v.rsvpOptions.forEach((option, index) =>
        buttons.push(eventsButton('rsvp', option, ButtonStyle.Primary, [id, index])),
      );
    }
    buttons.push(eventsButton('attendance', 'Attendance', ButtonStyle.Secondary, [id]));
  }
  return {
    embeds: [announcementEmbed(v)],
    components: buttons.length > 0 ? [publicRow(...buttons)] : [],
    allowedMentions: { parse: [] },
  };
}

/** A short reminder; it pings only the roles it is given (none when the mention is off). */
export function reminder(
  event: { emoji: string; name: string },
  startsAt: Date,
  offsetMin: number,
  roleIds: readonly string[],
  link: string | null,
): MessagePayloadLike {
  const title = eventTitle(event);
  const lines = [offsetMin === 0 ? s.reminderNow(title) : s.reminderSoon(title, unix(startsAt))];
  if (link !== null) lines.push(s.reminderLink(link));
  if (roleIds.length > 0) lines.push(roleIds.map((id) => `<@&${id}>`).join(' '));
  return { content: lines.join('\n'), allowedMentions: { roles: [...roleIds] } };
}

export function eventCard(summary: EventSummary, notice?: string): EphemeralPayload {
  const e = summary.event;
  const embed = new EmbedBuilder()
    .setTitle(eventTitle(e))
    .setColor(e.status === 'paused' ? ENDED_COLOR : EVENT_COLOR)
    .addFields(
      { name: 'Channel', value: `<#${e.channelId}>`, inline: true },
      { name: 'Repeats', value: formatRecurrence(e.recurrence), inline: true },
      {
        name: 'Next',
        value: summary.next ? `<t:${unix(summary.next.startsAt)}:F>` : s.nextNone,
        inline: true,
      },
      { name: 'Reminders', value: formatReminders(e.reminderOffsetsMin), inline: true },
      { name: 'Mention', value: e.mentionRole ? 'On' : 'Off', inline: true },
      { name: 'Status', value: e.status === 'paused' ? s.statusPaused : s.statusActive, inline: true },
    )
    .setFooter({ text: s.cardFooter(e.id, summary.allianceTag) });
  const pauseOrResume =
    e.status === 'paused'
      ? eventsButton('resume', 'Resume', ButtonStyle.Success, [e.id])
      : eventsButton('pause', 'Pause', ButtonStyle.Secondary, [e.id]);
  return {
    content: notice ?? '',
    embeds: [embed],
    components: [
      row(
        eventsButton('edit', 'Edit schedule', ButtonStyle.Primary, [e.id]),
        pauseOrResume,
        // With an upcoming occurrence the button names it, so a second click cannot skip another one.
        eventsButton(
          'skip',
          'Skip next',
          ButtonStyle.Secondary,
          summary.next ? [e.id, summary.next.id] : [e.id],
        ),
        eventsButton('delete', 'Delete', ButtonStyle.Danger, [e.id]),
      ),
    ],
  };
}

export function eventList(summaries: readonly EventSummary[]): EphemeralPayload {
  if (summaries.length === 0) return { content: s.listEmpty };
  const shown = summaries.slice(0, LIST_MAX);
  const lines = shown.map(({ event, next, allianceTag }) =>
    s.listLine(
      event.id,
      eventTitle(event),
      formatRecurrence(event.recurrence),
      next ? unix(next.startsAt) : null,
      event.status === 'paused',
      allianceTag,
    ),
  );
  if (summaries.length > LIST_MAX) lines.push(s.listMore(summaries.length - LIST_MAX));
  const select = new StringSelectMenuBuilder()
    .setCustomId(encodeId('events', 'pick'))
    .setPlaceholder(s.pickPlaceholder)
    .addOptions(
      shown.map(({ event }) => ({
        label: `#${event.id} ${event.name}`.slice(0, 100),
        value: String(event.id),
        description: formatRecurrence(event.recurrence).slice(0, 100),
        emoji: { name: event.emoji },
      })),
    );
  return {
    content: '',
    embeds: [new EmbedBuilder().setTitle(s.listTitle).setDescription(lines.join('\n')).setColor(EVENT_COLOR)],
    components: [row(select)],
  };
}

export function attendanceEmbed(a: Attendance): EmbedBuilder {
  const when = `<t:${unix(a.occurrence.startsAt)}:F>`;
  const embed = new EmbedBuilder().setTitle(s.attendanceTitle(eventTitle(a.event))).setColor(EVENT_COLOR);
  if (a.entries.length === 0) return embed.setDescription(`${when}\n${s.attendanceEmpty}`);
  embed.setDescription(when);
  for (const option of answerOptions(a.event, a.occurrence)) {
    const users = a.entries
      .filter((e) => e.option === option)
      .map((e) => (e.discordUserId === null ? `**${plain(e.displayName)}**` : `<@${e.discordUserId}>`));
    embed.addFields({
      name: `${option} (${users.length})`,
      value: users.length > 0 ? joinCapped(users) : '—',
    });
  }
  return embed;
}

export function attendanceFileName(a: Attendance): string {
  const day = a.occurrence.startsAt.toISOString().slice(0, 10).replace(/-/g, '');
  return `attendance-${a.event.id}-${day}.csv`;
}

/** Joins the mentions up to the size of an embed field, then says how many are left out. */
function joinCapped(items: readonly string[]): string {
  const parts: string[] = [];
  let length = 0;
  for (const item of items) {
    // 50 characters stay free for the "…and N more" note.
    if (length + item.length + 2 > FIELD_MAX - 50) break;
    parts.push(item);
    length += item.length + 2;
  }
  const rest = items.length - parts.length;
  return rest > 0 ? `${parts.join(', ')} ${s.attendanceMore(rest)}` : parts.join(', ');
}
