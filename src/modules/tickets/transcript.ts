import { AttachmentBuilder, EmbedBuilder } from 'discord.js';
import type { ChannelMessage, FetchedMessages, MessagePayloadLike } from '../../core/gateway/types.ts';
import { isIdentityId } from '../../core/identity/types.ts';
import { plain } from '../../core/text.ts';
import { formatFurnace } from '../members/rules.ts';
import { membersStrings } from '../members/strings.ts';
import { unix } from '../structure/duration.ts';
import { FIELDS } from './forms.ts';
import { ticketsStrings as s } from './strings.ts';
import type { TicketForm, TicketType } from './types.ts';

/** At most this many messages go in a transcript (50 pages of 100). */
export const TRANSCRIPT_MAX = 5000;
export const CLOSED_COLOR = 0x99aab5;

/** `id` is the snowflake, the uuid for a person without Discord, or 'system' for the bot. */
export interface Person {
  id: string;
  name: string;
}

export interface TranscriptHeader {
  name: string;
  type: TicketType;
  author: Person;
  allianceTag: string | null;
  openedAt: Date;
  claimedBy: Person | null;
  closedBy: Person;
  closedAt: Date;
  reason: string;
  /** The form as saved at opening (ticket.form): the transcript writes it as typed, not as the card shows it. */
  form: TicketForm;
  /** The warnings of the card of an application (applicationFlags); empty for the other types. */
  flags: readonly string[];
  /** The card: its embed is the form above, escaped for Discord, so it is not written again. */
  cardMessageId: string;
  /** The reported person without Discord, by name; null: the snowflake of the form. */
  reported: string | null;
}

/** 2026-12-01 18:30 UTC */
export function utc(at: Date): string {
  return `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** A person in the log embed: a mention for a snowflake, the name for the bot and for a person without Discord. */
function logMention(p: Person): string {
  if (p.id === 'system') return plain(p.name);
  return isIdentityId(p.id) ? `${plain(p.name)} (portal)` : `<@${p.id}>`;
}

/** A person in the transcript: never the uuid of a person without Discord, who is "(portal)". */
const person = (p: Person | null) => (p ? `${p.name} (${isIdentityId(p.id) ? 'portal' : p.id})` : '—');
/** Continuation lines are indented, so each message starts a line of its own. */
const indent = (text: string) => text.replace(/\r?\n/g, '\n    ');

/** The form, field by field as on the card, with the values as typed (and as Whiteout Stats gave them). */
function formLines(form: TicketForm, flags: readonly string[], reported: string | null): string[] {
  const field = (label: string, value: string) => `${label}: ${indent(value)}`;
  switch (form.type) {
    case 'application': {
      const p = form.player;
      return [
        ...(flags.length > 0 ? flags : [s.cardNoFlags]),
        field('Player ID', form.fid),
        field('Nickname', p ? p.nickname : '?'),
        field('Furnace', formatFurnace(p?.furnaceLevel ?? form.furnaceLevel)),
        field('State', String(p?.kid ?? '?')),
        field(
          'In game',
          p ? membersStrings.inGame(p.allianceTag, p.allianceRank) : membersStrings.inGameUnknown,
        ),
        field(FIELDS.why.label, form.why),
      ];
    }
    case 'support':
      return [field(FIELDS.topic.label, form.topic), field(FIELDS.description.label, form.description)];
    case 'diplomacy':
      return [
        field(FIELDS.allianceState.label, form.allianceState),
        field(FIELDS.topic.label, form.topic),
        field(FIELDS.message.label, form.message),
      ];
    case 'report':
      return [
        field('Reported user', reported === null ? form.reportedUserId : `${reported} (portal)`),
        field(FIELDS.what.label, form.what),
      ];
  }
}

function messageLines(m: ChannelMessage, cardMessageId: string): string[] {
  const files = m.attachments.length > 0 ? ` [attachments: ${m.attachments.join(', ')}]` : '';
  const lines = [
    `[${utc(m.createdAt)}] ${m.authorName} (${m.authorId}): ${indent(m.content)}${files}`.trimEnd(),
  ];
  // The card's embed is the form, already written from the saved values.
  if (m.id === cardMessageId) return lines;
  // Other embeds of the bot are written as Discord gives them back.
  for (const e of m.embeds) {
    if (e.title) lines.push(`    ${indent(e.title)}`);
    if (e.description) lines.push(`    ${indent(e.description)}`);
    for (const f of e.fields) lines.push(`    ${f.name}: ${indent(f.value)}`);
  }
  return lines;
}

/** The .txt transcript: a header, the form, then one entry per message from the oldest. */
export function renderTranscript(h: TranscriptHeader, fetched: FetchedMessages): string {
  const lines = [
    `Transcript of ${h.name}`,
    `Type: ${s.typeLabel[h.type]}`,
    `Author: ${person(h.author)}`,
    `Alliance: ${h.allianceTag ?? '—'}`,
    `Opened: ${utc(h.openedAt)}`,
    `Claimed by: ${person(h.claimedBy)}`,
    `Closed by: ${person(h.closedBy)}`,
    `Closed: ${utc(h.closedAt)}`,
    `Reason: ${indent(h.reason)}`,
    `Messages: ${fetched.messages.length}`,
    '',
    ...formLines(h.form, h.flags, h.reported),
    '',
    ...fetched.messages.flatMap((m) => messageLines(m, h.cardMessageId)),
  ];
  if (fetched.truncated) lines.push('', s.transcriptTruncated(TRANSCRIPT_MAX));
  return `${lines.join('\n')}\n`;
}

/** The message in #ticket-logs (#bot-log for reports): a short embed and the file. It never pings. */
export function closeLog(h: TranscriptHeader, transcript: string): MessagePayloadLike {
  const embed = new EmbedBuilder()
    .setTitle(s.logTitle(h.name))
    .setColor(CLOSED_COLOR)
    .addFields(
      { name: 'Author', value: logMention(h.author), inline: true },
      { name: 'Alliance', value: h.allianceTag ?? '—', inline: true },
      { name: 'Opened', value: `<t:${unix(h.openedAt)}:f>`, inline: true },
      { name: 'Claimed by', value: h.claimedBy ? logMention(h.claimedBy) : '—', inline: true },
      { name: 'Closed by', value: logMention(h.closedBy), inline: true },
      { name: 'Reason', value: plain(h.reason) },
    );
  const file = new AttachmentBuilder(Buffer.from(transcript, 'utf8'), { name: `${h.name}.txt` });
  return { embeds: [embed], files: [file], allowedMentions: { parse: [] } };
}
