import { describe, expect, it } from 'vitest';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { applicationInput, FIELDS, simpleForm } from '../../../src/modules/tickets/forms.ts';
import { ticketsStrings as s } from '../../../src/modules/tickets/strings.ts';

describe('ticket forms', () => {
  it('trims the texts and keeps them as typed', () => {
    expect(simpleForm({ type: 'support', topic: '  Nickname  ', description: '**not** bold' })).toEqual({
      type: 'support',
      topic: 'Nickname',
      description: '**not** bold',
    });
    expect(
      simpleForm({ type: 'diplomacy', allianceState: 'ABC, 1234', topic: 'NAP', message: 'Hello' }),
    ).toEqual({ type: 'diplomacy', allianceState: 'ABC, 1234', topic: 'NAP', message: 'Hello' });
    expect(simpleForm({ type: 'report', reportedUserId: 'u9', what: 'Spam' })).toEqual({
      type: 'report',
      reportedUserId: 'u9',
      what: 'Spam',
    });
  });

  it('refuses empty or too long texts, and a report without a user', () => {
    expect(() => simpleForm({ type: 'support', topic: '   ', description: 'x' })).toThrow(
      s.fieldLength('Topic', 100),
    );
    expect(() => simpleForm({ type: 'support', topic: 't', description: 'x'.repeat(1001) })).toThrow(
      s.fieldLength(FIELDS.description.label, 1000),
    );
    expect(() => simpleForm({ type: 'report', reportedUserId: null, what: 'Spam' })).toThrow(
      s.pickReportedUser,
    );
  });

  it('checks the Player ID and the furnace like the registration', () => {
    expect(
      applicationInput({
        type: 'application',
        allianceId: 3,
        fid: ' 123456789 ',
        furnace: 'fc5',
        why: 'Fun',
      }),
    ).toEqual({
      allianceId: 3,
      fid: '123456789',
      furnaceLevel: 55,
      why: 'Fun',
    });
    expect(() =>
      applicationInput({ type: 'application', allianceId: 3, fid: '12ab', furnace: 'F20', why: 'x' }),
    ).toThrow(membersStrings.invalidFid);
    expect(() =>
      applicationInput({ type: 'application', allianceId: 3, fid: '123456', furnace: 'big', why: 'x' }),
    ).toThrow(membersStrings.invalidFurnace);
  });
});
