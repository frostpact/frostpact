import type { GuildGateway } from '../../../core/gateway/types.ts';
import { cutText } from '../../../core/text.ts';
import { plainText } from '../../../core/web/errors.ts';
import type { BridgeMessageRow, PortalChannelRow } from '../../bridge/repo.ts';
import type { PortalLanguage, PortalNames } from '../api/types.ts';
import { serverText } from '../i18n/index.ts';
import { PUSH_BODY_MAX } from './sender.ts';

const TIME = /<t:(-?\d+)(?::[tTdDfFR])?>/g;
const EMOJI = /<a?:(\w{1,32}):\d{17,20}>/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/**
 * Control and format characters (a zero-width space, a direction mark) except the line breaks and the tab, and the
 * joiner between two emoji (it makes a family or a flag-less sequence one picture).
 */
const INVISIBLE =
  /(?<!\p{Extended_Pictographic}\uFE0F?)\u200D|\u200D(?!\p{Extended_Pictographic})|(?!\u200D)(?![\n\r\t])[\p{Cc}\p{Cf}]/gu;
const SPOILER = /\|\|[\s\S]*?\|\|/g;
/** What a block quote, a heading or a subtext does at the start of a line. */
const LINE_START = /^[ \t]*(?:(?:>{1,3}|#{1,3}|-#)[ \t]+)+/gm;
/** A pair of `*`, `**` or `***` around a text, as Discord reads bold and italic; a lone `*` (2*3) is text. */
const EMPHASIS = /(\*{1,3})(?=[^\s*])([\s\S]*?[^\s*])\1/g;

/** Twice: a pair may hold another (`**bold *italic* bold**`). */
function dropEmphasis(text: string): string {
  return text.replace(EMPHASIS, '$2').replace(EMPHASIS, '$2');
}

/**
 * A text for a lock screen without invisible characters (so they cannot hide a uuid) and with every uuid masked:
 * a push never carries one. Used for the body and for the title (a name may be anything).
 */
export function maskUuids(text: string): string {
  return text.replace(INVISIBLE, '').replace(UUID, '…');
}

/** The day of a timestamp of Discord, without the hour: the server does not know the zone of the phone. */
function day(seconds: number): string {
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? '…' : d.toISOString().slice(0, 10);
}

/**
 * The text of a message for a lock screen: plainText of the panel (names in place of the mentions from the
 * cache of the gateway, no markdown, a portal token never as its uuid), a timestamp as its day (any number of digits, an impossible one is "…"), a spoiler as "…", no invisible character, the custom emoji by
 * name, any uuid left masked, one line, at most `max` characters.
 */
export function pushExcerpt(content: string, names: PortalNames, max = PUSH_BODY_MAX): string {
  const prepared = dropEmphasis(
    content
      .replace(INVISIBLE, '')
      .replace(SPOILER, '…')
      .replace(TIME, (_m, s: string) => day(Number(s)))
      .replace(EMOJI, ':$1:')
      .replaceAll('~~', ''),
  ).replace(LINE_START, '');
  const text = maskUuids(
    plainText(prepared, {
      user: (id) => names.users[id] ?? 'member',
      channel: (id) => names.channels[id] ?? null,
      portal: () => null,
    }).replace(/\s+/g, ' '),
  ).trim();
  return cutText(text, max);
}

/** The marks of a spoiler: the bell shows what is inside. */
const SPOILER_MARKS = /\|\|([\s\S]*?)\|\|/g;

/** The name of a member of the server, or null when it is not known. */
export type MemberName = (userId: string) => string | null;

/** A mention of a member whose name is not known: never the snowflake. */
const UNKNOWN_MEMBER = 'member';

/** The server names of the cache of the gateway: no request to Discord. */
export function cachedName(gateway: GuildGateway): MemberName {
  return (userId) => gateway.cachedMember(userId)?.displayName ?? null;
}

/**
 * A reason in the bell (the close of a ticket, the status of a suggestion) and on the page of a closed ticket: only the
 * person reads it, in the portal, as the DM on Discord. So a spoiler shows its text and the lines stay; a mention of a
 * member by `name` (else "@member", never the snowflake), the channels and the timestamps as plainText of the panel
 * writes them (an impossible timestamp is "…"), the custom emoji by name, no invisible character and no uuid, whole.
 */
export function bellText(content: string, name: MemberName = () => null): string {
  const prepared = content
    .replace(INVISIBLE, '')
    .replace(SPOILER_MARKS, '$1')
    .replace(TIME, (whole, s: string) => (Number.isNaN(new Date(Number(s) * 1000).getTime()) ? '…' : whole))
    .replace(EMOJI, ':$1:');
  return maskUuids(
    plainText(prepared, {
      user: (id) => name(id) ?? UNKNOWN_MEMBER,
      channel: () => null,
      portal: () => null,
    }),
  ).trim();
}

/** The body of a mention push; a channel of a ticket never shows its text (a report on a lock screen). */
export function pushBody(
  kind: PortalChannelRow['kind'],
  row: Pick<BridgeMessageRow, 'content' | 'attachments'>,
  names: PortalNames,
  lang: PortalLanguage,
): string {
  if (kind === 'ticket') return serverText(lang, 'push.mention.hidden');
  const text = pushExcerpt(row.content, names);
  if (text !== '') return text;
  return serverText(lang, row.attachments.length > 0 ? 'push.mention.image' : 'push.mention.hidden');
}
