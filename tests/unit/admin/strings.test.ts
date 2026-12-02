import { describe, expect, it } from 'vitest';
import { eventsStrings } from '../../../src/modules/events/strings.ts';
import { giftcodesStrings } from '../../../src/modules/giftcodes/strings.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { webRewrite } from '../../../src/modules/admin/strings.ts';

describe('webRewrite', () => {
  it('writes for the panel the messages that send the staff to Discord', () => {
    expect(webRewrite(membersStrings.addExpired)).toBe('This preview has expired: start again.');
    expect(webRewrite(membersStrings.addPickAlliance)).toBe('You are not in an alliance: choose one.');
    expect(webRewrite(eventsStrings.eventNotFound)).toBe('Event not found.');
    expect(webRewrite(giftcodesStrings.paused)).toBe('The gift code queue is paused.');
    expect(webRewrite(membersStrings.addAlreadyPending('<@123>', 'OAK'))).toBe(
      '<@123> already has a pending request: the staff of its alliance can review it in Requests.',
    );
  });

  it('leaves every other message as it is', () => {
    for (const text of [
      membersStrings.notPending,
      membersStrings.addFidTaken('411111111'),
      'Anything else.',
    ]) {
      expect(webRewrite(text)).toBe(text);
    }
  });
});
