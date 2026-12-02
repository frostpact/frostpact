import { describe, expect, it } from 'vitest';
import { unreadChannelCount } from '@portal/api/channels';
import {
  applyMention,
  contentToDraft,
  embedColor,
  formatBytes,
  groupChannels,
  isHttpUrl,
  isMediaUrl,
  keepClosed,
  mdTime,
  mentionQuery,
} from '@portal/lib/chatView';

describe('helpers of the chat pages', () => {
  it('counts the channels with unread messages that are not muted', () => {
    expect(
      unreadChannelCount([
        { unread: 3, muted: false },
        { unread: 5, muted: true },
        { unread: 0, muted: false },
        { unread: 1, muted: false },
      ]),
    ).toBe(2);
    expect(unreadChannelCount([])).toBe(0);
  });

  it('groups the channels by category in the order given, the ones without at the end of their place', () => {
    const c = (id: string, category: { id: string; name: string } | null) => ({ id, category });
    const A = { id: 'a', name: 'A' };
    const B = { id: 'b', name: 'B' };
    const groups = groupChannels([c('1', A), c('2', null), c('3', B), c('4', A)]);
    expect(groups.map((g) => [g.category?.id ?? null, g.channels.map((x) => x.id)])).toEqual([
      ['a', ['1', '4']],
      [null, ['2']],
      ['b', ['3']],
    ]);
  });

  it('writes sizes for people', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5 MB');
    expect(formatBytes(30 * 1024 * 1024)).toBe('30 MB');
  });

  it('accepts only the proxy for media and only http(s) for links', () => {
    expect(isMediaUrl('/media/a/1/2')).toBe(true);
    expect(isMediaUrl('//evil.test/media/a')).toBe(false);
    expect(isMediaUrl('https://evil.test/media/a')).toBe(false);
    expect(isMediaUrl(null)).toBe(false);
    expect(isHttpUrl('https://example.com/x')).toBe(true);
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpUrl('not a url')).toBe(false);
    expect(isHttpUrl(null)).toBe(false);
  });

  it('turns the color of an embed into CSS, or nothing', () => {
    expect(embedColor(0xff0000)).toBe('#ff0000');
    expect(embedColor(255)).toBe('#0000ff');
    expect(embedColor(null)).toBeNull();
    expect(embedColor(-1)).toBeNull();
    expect(embedColor(0x1000000)).toBeNull();
    expect(embedColor(1.5)).toBeNull();
  });

  it('finds the @ the person is typing', () => {
    expect(mentionQuery('hi @Mi', 6)).toEqual({ start: 3, query: 'Mi' });
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionQuery('hi @Mi there', 6)).toEqual({ start: 3, query: 'Mi' });
    expect(mentionQuery('mail@Mi', 7)).toBeNull();
    expect(mentionQuery('hi @Mi there', 12)).toBeNull();
    expect(mentionQuery('line\n@x', 7)).toEqual({ start: 5, query: 'x' });
    expect(mentionQuery('hi (@x', 6)).toEqual({ start: 4, query: 'x' });
  });

  it('puts the chosen name where the @ was', () => {
    expect(applyMention('hi @Mi there', 3, 6, 'Mia')).toEqual({ text: 'hi @Mia  there', caret: 8 });
    expect(applyMention('@', 0, 1, 'Mia')).toEqual({ text: '@Mia ', caret: 5 });
  });

  it('shows a message to edit with names instead of tokens', () => {
    const names = { users: { '111111111111111111': 'Mia' }, roles: {}, channels: {} };
    expect(contentToDraft('hi <@111111111111111111> and <@!111111111111111111>!', names)).toEqual({
      text: 'hi @Mia and @Mia!',
      chosen: [{ label: 'Mia', token: '<@111111111111111111>' }],
    });
    expect(contentToDraft('<@222222222222222222> x', names).text).toBe('<@222222222222222222> x');
  });

  it('writes a timestamp of Discord, and falls back to the raw text when it cannot', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(mdTime(0, 'f', 'en', now, '<t:0:f>').text).toContain('1970');
    expect(mdTime(3600, 'R', 'en', now, '<t:3600:R>').text).not.toBe('<t:3600:R>');
    // Not a date at all: the raw text stays, nothing throws.
    expect(mdTime(Number.NaN, 'f', 'en', now, '<t:x>')).toEqual({ iso: null, text: '<t:x>' });
    expect(mdTime(1e15, 'f', 'en', now, '<t:big>')).toEqual({ iso: null, text: '<t:big>' });
    // An unknown style is the default one.
    expect(mdTime(0, 'q', 'en', now, 'raw').text).toContain('1970');
  });

  it('keeps the list of people closed after Escape while the same mention goes on', () => {
    // "Hi @" closed at 3; typing "Sn" keeps the same @.
    expect(keepClosed(3, 'Hi @Sn', 6)).toBe(3);
    // A new @ further on opens the list again.
    expect(keepClosed(3, 'Hi @Sn @', 8)).toBeNull();
    // The @ deleted: nothing left to keep closed.
    expect(keepClosed(3, 'Hi ', 3)).toBeNull();
    expect(keepClosed(null, 'Hi @Sn', 6)).toBeNull();
  });
});
