import { describe, expect, it } from 'vitest';
import { en } from '@portal/i18n/en';
import {
  openTicketBody,
  plainText,
  ticketFormRows,
  ticketRoleKey,
  ticketStatusKey,
  ticketTypeKey,
  type TicketDraft,
} from '@portal/lib/tickets';

const draft = (extra: Partial<TicketDraft>): TicketDraft => ({
  type: 'support',
  topic: '',
  description: '',
  person: null,
  what: '',
  ...extra,
});

describe('ticketFormRows', () => {
  it('has a row per field, in the order of the card', () => {
    expect(ticketFormRows({ type: 'report', reported: 'Olga', what: 'Spam' })).toEqual([
      { label: 'tickets.field.reported', value: 'Olga' },
      { label: 'tickets.field.what', value: 'Spam' },
    ]);
    expect(ticketFormRows({ type: 'support', topic: 'T', description: 'D' })).toEqual([
      { label: 'tickets.field.topic', value: 'T' },
      { label: 'tickets.field.description', value: 'D' },
    ]);
    expect(ticketFormRows({ type: 'diplomacy', allianceState: 'A 1', topic: 'T', message: 'M' })).toEqual([
      { label: 'tickets.field.allianceState', value: 'A 1' },
      { label: 'tickets.field.topic', value: 'T' },
      { label: 'tickets.field.message', value: 'M' },
    ]);
    expect(ticketFormRows({ type: 'application', fid: '123', why: 'W' })).toEqual([
      { label: 'tickets.field.fid', value: '123' },
      { label: 'tickets.field.why', value: 'W' },
    ]);
  });

  it('keeps the values as plain text, never as HTML', () => {
    const rows = ticketFormRows({ type: 'report', reported: '<b>x</b>', what: '**y**' });
    expect(rows.map((r) => r.value)).toEqual(['<b>x</b>', '**y**']);
  });
});

describe('keys of the labels', () => {
  it('exist in the catalog for every type, status and role', () => {
    expect(ticketTypeKey('diplomacy')).toBe('tickets.type.diplomacy');
    for (const type of ['application', 'support', 'diplomacy', 'report'] as const)
      expect(en).toHaveProperty(ticketTypeKey(type));
    for (const status of ['open', 'closing', 'closed'] as const)
      expect(en).toHaveProperty(ticketStatusKey(status));
    for (const role of ['author', 'added', 'staff'] as const) expect(en).toHaveProperty(ticketRoleKey(role));
  });
});

describe('openTicketBody', () => {
  it('trims a support ticket', () => {
    expect(openTicketBody(draft({ topic: '  Nick ', description: 'x' }))).toEqual({
      type: 'support',
      topic: 'Nick',
      description: 'x',
    });
  });

  it('is null while a support field is empty or too long', () => {
    expect(openTicketBody(draft({ topic: '  ', description: 'x' }))).toBeNull();
    expect(openTicketBody(draft({ topic: 'a'.repeat(101), description: 'x' }))).toBeNull();
    expect(openTicketBody(draft({ topic: 'a'.repeat(100), description: 'x' }))).not.toBeNull();
    expect(openTicketBody(draft({ topic: 'a', description: 'x'.repeat(1001) }))).toBeNull();
  });

  it('needs a person for a report, and sends only its token', () => {
    expect(openTicketBody(draft({ type: 'report', what: 'Spam' }))).toBeNull();
    expect(
      openTicketBody(
        draft({ type: 'report', person: { token: 't', name: 'Olga', alliance: 'ELM' }, what: ' Spam ' }),
      ),
    ).toEqual({ type: 'report', person: 't', what: 'Spam' });
    expect(
      openTicketBody(
        draft({ type: 'report', person: { token: 't', name: 'Olga', alliance: null }, what: '' }),
      ),
    ).toBeNull();
  });
});

describe('plainText', () => {
  it('takes the bidi controls out and keeps the rest', () => {
    expect(plainText('a‮b⁦c‏d؜e')).toBe('abcde');
    expect(plainText('Olga\nSecond line')).toBe('Olga\nSecond line');
    expect(plainText('مرحبا')).toBe('مرحبا');
  });
});
