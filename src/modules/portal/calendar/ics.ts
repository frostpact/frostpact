/** A VEVENT of the personal calendar. */
export interface IcsEvent {
  /** Stable for the same occurrence. */
  uid: string;
  start: Date;
  durationMinutes: number;
  summary: string;
  description: string;
  url: string;
  /** One VALARM per reminder of the event, with its text. */
  alarms: readonly { minutesBefore: number; text: string }[];
}

export interface IcsCalendar {
  /** BRAND_NAME: the PRODID of the file. */
  brand: string;
  name: string;
  /** DTSTAMP of every event: when the file was made. */
  stamp: Date;
  events: readonly IcsEvent[];
}

const CRLF = '\r\n';
const MAX_OCTETS = 75;

/** TEXT of RFC 5545 §3.3.11: backslash, semicolon, comma and new lines escaped; the other control characters go. */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\\;,]/g, (c) => `\\${c}`)
    .replace(/\n/g, '\\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

/**
 * The name of the calendar file: the name of the installation in lower case, every run of characters
 * other than a–z and 0–9 one dash, no dash at the ends; "calendar" when nothing is left. Frostpact: frostpact.ics.
 */
export function icsFileName(brand: string): string {
  const base = brand
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base === '' ? 'calendar' : base}.ics`;
}

/**
 * One content line folded at 75 octets (RFC 5545 §3.1): each next part starts with a space, which counts. A code point
 * is never cut, so every part is valid UTF-8.
 */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  let limit = MAX_OCTETS;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (octets + size > limit) {
      parts.push(current);
      current = '';
      octets = 0;
      limit = MAX_OCTETS - 1;
    }
    current += ch;
    octets += size;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

/** A date-time in UTC: 20261130T200000Z. */
export function icsDate(at: Date): string {
  return at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** A value written as it is (uid, url): no control character can end the line. */
function plain(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, '');
}

/** A whole number of minutes, never negative: whatever comes in, only digits reach the file. */
function minutes(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** -PT10M before the start, PT0S at the start. */
export function alarmTrigger(minutesBefore: number): string {
  const m = minutes(minutesBefore);
  return m === 0 ? 'PT0S' : `-PT${m}M`;
}

/** The whole file: CRLF line ends, folded lines, the times in UTC (the phone shows them in its own zone). */
export function icsCalendar(cal: IcsCalendar): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${escapeText(cal.brand)}//Portal//EN`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(cal.name)}`,
    // How often a calendar app should read it again; most choose their own interval anyway.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of cal.events) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${plain(e.uid)}`,
      `DTSTAMP:${icsDate(cal.stamp)}`,
      `DTSTART:${icsDate(e.start)}`,
      `DURATION:PT${minutes(e.durationMinutes)}M`,
      `SUMMARY:${escapeText(e.summary)}`,
      `DESCRIPTION:${escapeText(e.description)}`,
      `URL:${plain(e.url)}`,
    );
    for (const a of e.alarms) {
      lines.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `TRIGGER:${alarmTrigger(a.minutesBefore)}`,
        `DESCRIPTION:${escapeText(a.text)}`,
        'END:VALARM',
      );
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join(CRLF) + CRLF;
}
