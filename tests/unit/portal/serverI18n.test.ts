import { describe, expect, it } from 'vitest';
import { SERVER_CATALOGS, serverText, soonText } from '../../../src/modules/portal/i18n/index.ts';
import { serverEn } from '../../../src/modules/portal/i18n/en.ts';

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const texts = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Object.values(v as Record<string, string>);

describe('the catalogs of the server', () => {
  it.each(Object.entries(SERVER_CATALOGS))('%s has every key of English and no other', (_lang, catalog) => {
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(serverEn).sort());
  });

  it.each(Object.entries(SERVER_CATALOGS))('%s keeps the placeholders of English', (_lang, catalog) => {
    for (const [key, source] of Object.entries(serverEn)) {
      const want = placeholders(texts(source)[0]!);
      for (const text of texts((catalog as Record<string, unknown>)[key]))
        expect(placeholders(text), key).toEqual(want);
    }
  });

  it.each(Object.entries(SERVER_CATALOGS))('%s has every plural form its language uses', (lang, catalog) => {
    const needed = new Intl.PluralRules(lang).resolvedOptions().pluralCategories;
    for (const [key, source] of Object.entries(serverEn)) {
      if (typeof source === 'string') continue;
      const forms = Object.keys((catalog as unknown as Record<string, object>)[key]!);
      for (const form of needed) expect(forms, `${lang} ${key}`).toContain(form);
    }
  });

  it('picks the Russian plural form from the count', () => {
    expect(serverText('ru', 'event.soon', { event: 'X', count: 1 })).toBe('X начнётся через 1 минуту');
    expect(serverText('ru', 'event.soon', { event: 'X', count: 3 })).toBe('X начнётся через 3 минуты');
    expect(serverText('ru', 'event.soon', { event: 'X', count: 5 })).toBe('X начнётся через 5 минут');
  });

  it('writes Chinese without plural forms', () => {
    expect(serverText('zh-CN', 'event.soon', { event: 'X', count: 10 })).toBe('X 将在 10 分钟后开始');
  });

  it('leaves a placeholder without a value as it is', () => {
    expect(serverText('en', 'push.staff.body')).toBe('{name} is waiting for the staff.');
  });

  it('names a ticket by its number in every language', () => {
    expect(serverText('en', 'push.ticket.closed', { ticket: '#0042' })).toBe('Ticket #0042 was closed');
    expect(serverText('ru', 'push.ticket.message', { ticket: '#0042' })).toBe(
      'Новое сообщение в тикете #0042',
    );
    expect(serverText('tr', 'push.ticket.added', { ticket: '#0042' })).toBe('#0042 numaralı talebe eklendin');
    expect(serverText('zh-CN', 'push.ticketStaff.title', { ticket: '#0042' })).toBe('新工单 #0042');
  });

  it('has the ten texts of the tickets and of the suggestions', () => {
    expect(Object.keys(serverEn)).toEqual(
      expect.arrayContaining([
        'push.ticket.message',
        'push.ticket.body',
        'push.ticket.closed',
        'push.ticket.closedBody',
        'push.ticket.added',
        'push.ticketStaff.title',
        'push.mention.ticketTitle',
        'push.reply.ticketTitle',
        'push.mention.suggestionTitle',
        'push.reply.suggestionTitle',
      ]),
    );
  });

  it('writes a reminder in days or hours when the count is exact, in minutes otherwise', () => {
    expect(soonText('en', 'X', 0)).toBe('X starts now');
    expect(soonText('en', 'X', 10)).toBe('X starts in 10 minutes');
    expect(soonText('en', 'X', 60)).toBe('X starts in 1 hour');
    expect(soonText('en', 'X', 90)).toBe('X starts in 90 minutes');
    expect(soonText('en', 'X', 120)).toBe('X starts in 2 hours');
    expect(soonText('en', 'X', 1440)).toBe('X starts in 1 day');
    expect(soonText('ru', 'X', 60)).toBe('X начнётся через 1 час');
    expect(soonText('ru', 'X', 120)).toBe('X начнётся через 2 часа');
    expect(soonText('ru', 'X', 300)).toBe('X начнётся через 5 часов');
    expect(soonText('ru', 'X', 1440)).toBe('X начнётся через 1 день');
    expect(soonText('tr', 'X', 180)).toBe('X 3 saat sonra başlıyor');
    expect(soonText('tr', 'X', 1440)).toBe('X 1 gün sonra başlıyor');
    expect(soonText('zh-CN', 'X', 120)).toBe('X 将在 2 小时后开始');
    expect(soonText('zh-CN', 'X', 1440)).toBe('X 将在 1 天后开始');
  });
  it('keeps a space between the Chinese colon and the url of the calendar', () => {
    expect(serverText('zh-CN', 'ics.description', { url: 'https://p.test/portal/events' })).toBe(
      '在门户中查看回复和详情： https://p.test/portal/events',
    );
  });
});
