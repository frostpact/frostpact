import { describe, expect, it } from 'vitest';
import {
  alarmTrigger,
  escapeText,
  foldLine,
  icsCalendar,
  icsDate,
} from '../../../src/modules/portal/calendar/ics.ts';

const octets = (s: string) => Buffer.byteLength(s, 'utf8');
const unfold = (s: string) => s.replaceAll('\r\n ', '');

const event = (summary: string) => ({
  uid: 'ev-12-20261130T200000Z@portal.example.org',
  start: new Date('2026-11-30T20:00:00Z'),
  durationMinutes: 30,
  summary,
  description: 'Line one\nLine two; a, b',
  url: 'https://portal.example.org/portal/events',
  alarms: [
    { minutesBefore: 30, text: 'Начало через 30 минут' },
    { minutesBefore: 0, text: 'Now' },
  ],
});

describe('the calendar file', () => {
  it('escapes the TEXT of RFC 5545 and drops the control characters', () => {
    expect(escapeText('a\\b;c,d\ne\r\nf\u0007')).toBe('a\\\\b\\;c\\,d\\ne\\nf');
  });

  it('folds at 75 octets, the next part starting with a space that counts', () => {
    expect(foldLine('A'.repeat(75))).toBe('A'.repeat(75));
    expect(
      foldLine('A'.repeat(76))
        .split('\r\n ')
        .map((p) => p.length),
    ).toEqual([75, 1]);
    // ж is two octets: 37 of them fill 74, the 38th would be 76.
    expect(foldLine('ж'.repeat(40)).split('\r\n ').map(octets)).toEqual([74, 6]);
  });

  it('never cuts a code point: every part is valid UTF-8 and the unfolded line is the same', () => {
    const line = `SUMMARY:${'🐻 熊陷阱 Медвежья ловушка '.repeat(6)}`;
    const folded = foldLine(line);
    for (const part of folded.split('\r\n ')) {
      expect(octets(part)).toBeLessThanOrEqual(75);
      expect(Buffer.from(part, 'utf8').toString('utf8')).toBe(part);
    }
    expect(unfold(folded)).toBe(line);
  });

  it('writes UTC times and the triggers of the alarms', () => {
    expect(icsDate(new Date('2026-11-30T20:05:09.123Z'))).toBe('20261130T200509Z');
    expect(alarmTrigger(30)).toBe('-PT30M');
    expect(alarmTrigger(0)).toBe('PT0S');
  });

  it('writes a calendar with CRLF only, lines of at most 75 octets and one VALARM per reminder', () => {
    const long = '🐻 Bear Trap; the long one, with \\ and 熊陷阱 '.repeat(3);
    const text = icsCalendar({
      brand: 'Frostpact',
      name: 'События Frostpact',
      stamp: new Date('2026-11-28T10:00:00Z'),
      events: [event(long)],
    });
    expect(text.endsWith('\r\n')).toBe(true);
    expect(/[^\r]\n/.test(text)).toBe(false);
    for (const line of text.split('\r\n')) expect(octets(line)).toBeLessThanOrEqual(75);
    const lines = unfold(text).split('\r\n');
    expect(lines.slice(0, 4)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Frostpact//Portal//EN',
      'CALSCALE:GREGORIAN',
    ]);
    expect(lines).toContain('X-WR-CALNAME:События Frostpact');
    expect(lines).toContain('UID:ev-12-20261130T200000Z@portal.example.org');
    expect(lines).toContain('DTSTAMP:20261128T100000Z');
    expect(lines).toContain('DTSTART:20261130T200000Z');
    expect(lines).toContain('DURATION:PT30M');
    expect(lines).toContain(`SUMMARY:${escapeText(long)}`);
    expect(lines).toContain('DESCRIPTION:Line one\\nLine two\\; a\\, b');
    expect(lines.filter((l) => l === 'BEGIN:VALARM')).toHaveLength(2);
    expect(lines).toContain('TRIGGER:-PT30M');
    expect(lines).toContain('TRIGGER:PT0S');
    expect(lines.at(-2)).toBe('END:VCALENDAR');
  });

  it('writes a valid calendar without events', () => {
    const text = icsCalendar({ brand: 'Frostpact', name: 'Frostpact events', stamp: new Date(), events: [] });
    expect(text).toContain('BEGIN:VCALENDAR\r\n');
    expect(text).not.toContain('BEGIN:VEVENT');
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });
});

describe('text written by users cannot change the structure of the file', () => {
  const parse = (summary: string, description = 'd') => {
    const text = icsCalendar({
      brand: 'Frostpact',
      name: 'Frostpact events',
      stamp: new Date('2026-11-28T10:00:00Z'),
      events: [{ ...event(summary), description }],
    });
    return { text, lines: unfold(text).split('\r\n') };
  };
  const names = (lines: string[]) => lines.filter((l) => l !== '').map((l) => l.split(/[:;]/)[0]);

  it('drops CR, LF, NUL and the other C0 controls, and DEL', () => {
    const all = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join('') + '\u007f';
    const out = escapeText(`a${all}b`);
    // LF and the lone CR become an escaped new line each, the tab (allowed in TEXT) stays, everything else goes
    expect(out).toBe('a\t\\n\\nb');
    expect(/[\u0000-\u0008\u000a-\u001f\u007f]/.test(out)).toBe(false);
  });

  it('turns CRLF, a lone CR and a lone LF into one escaped new line each', () => {
    expect(escapeText('a\r\nb')).toBe('a\\nb');
    expect(escapeText('a\rb')).toBe('a\\nb');
    expect(escapeText('a\nb')).toBe('a\\nb');
    expect(escapeText('a\n\nb')).toBe('a\\n\\nb');
  });

  it('does not let a title inject a component or a property', () => {
    const attacks = [
      'x\nBEGIN:VEVENT\nUID:evil\nEND:VEVENT',
      'x\r\nATTENDEE:mailto:evil@example.com',
      'x\rATTENDEE:mailto:evil@example.com',
      'x\u0000\nATTENDEE:mailto:evil@example.com',
      'x\u000b\u000cATTENDEE:mailto:evil@example.com',
      'x\\\nATTENDEE:mailto:evil@example.com',
      'x\r\n BEGIN:VALARM',
    ];
    for (const attack of attacks) {
      for (const { lines } of [parse(attack), parse('s', attack)]) {
        expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
        expect(lines.filter((l) => l === 'BEGIN:VALARM')).toHaveLength(2);
        expect(lines.some((l) => l.startsWith('ATTENDEE'))).toBe(false);
        expect(lines.some((l) => l === 'UID:evil')).toBe(false);
        expect(names(lines)).toEqual([
          ...[
            'BEGIN',
            'VERSION',
            'PRODID',
            'CALSCALE',
            'METHOD',
            'X-WR-CALNAME',
            'REFRESH-INTERVAL',
            'X-PUBLISHED-TTL',
          ],
          ...['BEGIN', 'UID', 'DTSTAMP', 'DTSTART', 'DURATION', 'SUMMARY', 'DESCRIPTION', 'URL'],
          ...[
            'BEGIN',
            'ACTION',
            'TRIGGER',
            'DESCRIPTION',
            'END',
            'BEGIN',
            'ACTION',
            'TRIGGER',
            'DESCRIPTION',
            'END',
          ],
          'END',
          'END',
        ]);
      }
    }
  });

  it('keeps the calendar name and the alarm text from injecting too', () => {
    const text = icsCalendar({
      brand: 'Frostpact',
      name: 'n\r\nATTENDEE:evil',
      stamp: new Date('2026-11-28T10:00:00Z'),
      events: [{ ...event('s'), alarms: [{ minutesBefore: 5, text: 't\nATTENDEE:evil' }] }],
    });
    expect(
      unfold(text)
        .split('\r\n')
        .some((l) => l.startsWith('ATTENDEE')),
    ).toBe(false);
  });

  it('keeps the uid and the url on one line even if they carry control characters', () => {
    const text = icsCalendar({
      brand: 'Frostpact',
      name: 'n',
      stamp: new Date('2026-11-28T10:00:00Z'),
      events: [{ ...event('s'), uid: 'a\r\nATTENDEE:evil@x', url: 'https://x.org/\nBEGIN:VEVENT' }],
    });
    const lines = unfold(text).split('\r\n');
    expect(lines.some((l) => l.startsWith('ATTENDEE'))).toBe(false);
    expect(lines.filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
  });

  it('keeps emoji and characters outside the BMP whole, folded or not', () => {
    expect(escapeText('🐻 熊 𝒳')).toBe('🐻 熊 𝒳');
    const title = '🐻'.repeat(60) + '𝒳'.repeat(30);
    const { text, lines } = parse(title);
    expect(lines).toContain(`SUMMARY:${title}`);
    for (const line of text.split('\r\n')) {
      expect(octets(line)).toBeLessThanOrEqual(75);
      expect(line).not.toContain('�');
    }
  });

  it('folds a very long line (20000 characters) and gives it back unfolded', () => {
    const title = 'Ж,'.repeat(10000);
    const { text, lines } = parse(title);
    expect(lines).toContain(`SUMMARY:${escapeText(title)}`);
    for (const line of text.split('\r\n')) expect(octets(line)).toBeLessThanOrEqual(75);
  });

  it('writes CRLF only: no bare LF or CR anywhere, even with CRLF inside the text', () => {
    const { text } = parse('a\r\nb\nc\rd', 'x\r\ny');
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    expect(text.endsWith('\r\n')).toBe(true);
  });

  it('clamps the minutes so that a bad number cannot write anything but a duration', () => {
    expect(alarmTrigger(Number.NaN)).toBe('PT0S');
    expect(alarmTrigger(-5)).toBe('PT0S');
    expect(alarmTrigger(10.9)).toBe('-PT10M');
  });
});
