import { describe, expect, it } from 'vitest';
import type { PortalNotification, PortalNotificationType } from '@api/portal';
import { translate } from '@portal/i18n';
import { en } from '@portal/i18n/en';
import { bellLabel, notificationKey, notificationLink, notificationText } from '@portal/lib/notifications';
import { loadEveryCatalog } from './catalogs';

loadEveryCatalog();

const t = (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
  translate('en', key, params);

const note = (type: PortalNotificationType, params: Record<string, string> = {}): PortalNotification => ({
  id: '1',
  type,
  params,
  createdAt: '2026-11-28T10:00:00.000Z',
  read: false,
});

const TYPES: PortalNotificationType[] = [
  'approved',
  'rejected',
  'discord_linked',
  'silenced',
  'unsilenced',
  'ticket_closed',
  'ticket_added',
  'suggestion_status',
];

describe('notifications', () => {
  it('has a text in en for every type', () => {
    for (const type of TYPES) expect(en).toHaveProperty(notificationKey(type) ?? '');
  });

  it('writes the text of each type', () => {
    expect(notificationText(note('approved', { alliance: 'ELM' }), t)).toBe(
      'Your request to join ELM was approved. Welcome!',
    );
    const time = '2026-12-01T09:30:00.000Z';
    const silenced = notificationText(note('silenced', { time, reason: 'spam' }), t);
    const when = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(time),
    );
    expect(silenced).toContain(when);
    expect(silenced).toContain('Reason: spam');
    expect(notificationText(note('discord_linked', { name: 'Sasha D', username: 'sashad' }), t)).toContain(
      'Sasha D (@sashad)',
    );
  });

  it('writes the ticket texts with the parameters the server sends', () => {
    expect(t('notifications.ticket_closed', { ticket: '#0042', by: 'Dax', reason: 'Solved' })).toBe(
      'Ticket #0042 was closed by Dax. Reason: Solved',
    );
    expect(t('notifications.ticket_added', { ticket: '#0042', by: 'Dax' })).toBe(
      'Dax added you to ticket #0042.',
    );
    for (const lang of ['en', 'ru', 'tr', 'zh-CN'] as const) {
      const closed = translate(lang, 'notifications.ticket_closed', {
        ticket: '#0042',
        by: 'Dax',
        reason: 'Solved',
      });
      const added = translate(lang, 'notifications.ticket_added', { ticket: '#0042', by: 'Dax' });
      for (const part of ['#0042', 'Dax']) {
        expect(closed, lang).toContain(part);
        expect(added, lang).toContain(part);
      }
      expect(closed, lang).toContain('Solved');
      expect(closed, lang).not.toMatch(/\{\w+\}/);
      expect(added, lang).not.toMatch(/\{\w+\}/);
    }
  });

  it('translates the pages of tickets, suggestions and donations', () => {
    for (const lang of ['ru', 'tr', 'zh-CN'] as const)
      for (const key of ['tickets.title', 'suggestions.title', 'donations.title', 'more.donations'] as const)
        expect(translate(lang, key), `${lang} ${key}`).not.toBe(translate('en', key));
  });

  it('has the key of the status of a suggestion', () => {
    expect(notificationKey('suggestion_status')).toBe('notifications.suggestion_status');
  });

  it('keeps a reason as plain text', () => {
    expect(notificationText(note('rejected', { alliance: 'ELM', reason: '<b>x</b> **y**' }), t)).toContain(
      'Reason: <b>x</b> **y**',
    );
  });

  it('has no text for a type of a newer server, and does not throw', () => {
    for (const type of ['ticket_reopened', 'constructor', 'toString']) {
      const n = note(type as PortalNotificationType);
      expect(notificationKey(n.type)).toBeNull();
      expect(notificationText(n, t)).toBeNull();
    }
  });

  it('labels the bell', () => {
    expect(bellLabel(0, t)).toBe('Notifications');
    expect(bellLabel(1, t)).toBe('1 unread notification');
    expect(bellLabel(3, t)).toBe('3 unread notifications');
  });
});

describe('notifications of tickets and suggestions', () => {
  it('leads to the ticket or the suggestion, or stays a line', () => {
    expect(notificationLink(note('ticket_added', { id: '42' }))).toBe('/tickets/42');
    expect(notificationLink(note('ticket_closed', { id: '42' }))).toBe('/tickets/42');
    expect(notificationLink(note('ticket_closed'))).toBe('/tickets');
    expect(notificationLink(note('ticket_added', { id: 'a/b?' }))).toBe('/tickets/a%2Fb%3F');
    expect(notificationLink(note('suggestion_status', { id: '7' }))).toBe('/suggestions/7');
    expect(notificationLink(note('approved'))).toBeNull();
    expect(notificationLink(note('ticket_reopened' as PortalNotificationType))).toBeNull();
  });

  it('writes the status of a suggestion with the label of the catalog', () => {
    expect(notificationText(note('suggestion_status', { title: 'X', status: 'accepted' }), t)).toBe(
      'Your suggestion "X" is now: Accepted.',
    );
    expect(
      notificationText(note('suggestion_status', { title: 'X', status: 'accepted', reason: 'Good idea' }), t),
    ).toBe('Your suggestion "X" is now: Accepted. Reason: Good idea');
    expect(notificationText(note('suggestion_status', { title: 'X', status: 'weird' }), t)).toBe(
      'Your suggestion "X" is now: weird.',
    );
  });
});
