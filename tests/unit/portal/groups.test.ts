import { describe, expect, it } from 'vitest';
import { portalGroups } from '../../../src/modules/portal/app.ts';

const audit = (action: string) => ({ kind: 'audit' as const, action, allianceId: null });

describe('portalGroups', () => {
  it('maps the audit actions of the tickets, the suggestions, the events and the chat to their groups', () => {
    expect(portalGroups(audit('ticket.open'))).toEqual(['tickets']);
    expect(portalGroups(audit('ticket.claim'))).toEqual(['tickets']);
    expect(portalGroups(audit('suggestion.create'))).toEqual(['suggestions']);
    expect(portalGroups(audit('suggestion.status'))).toEqual(['suggestions']);
    expect(portalGroups(audit('suggestion.author_lookup'))).toEqual([]);
    expect(portalGroups(audit('event.create'))).toEqual(['events']);
    expect(portalGroups(audit('portal.channel.link'))).toEqual(['chat']);
    expect(portalGroups(audit('giftcode.add'))).toEqual([]);
  });
});
