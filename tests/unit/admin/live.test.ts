import { describe, expect, it } from 'vitest';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { groupsFor } from '../../../src/modules/admin/live.ts';

const groups = (action: string) => groupsFor({ kind: 'audit', action, allianceId: null });

describe('groupsFor', () => {
  it('maps the prefix of the action to the query groups of the panel', () => {
    expect(groups('member.rank')).toEqual([
      'members',
      'member',
      'diplomats',
      'requests',
      'overview',
      'activity',
    ]);
    expect(groups('member.diplomat_added')).toEqual(groups('member.rank'));
    expect(groups('event.edit')).toEqual([
      'events',
      'event',
      'occurrence',
      'attendance',
      'members',
      'member',
      'overview',
      'activity',
    ]);
    expect(groups('event.attendance')).toEqual(groups('event.edit'));
    expect(groups('giftcode.add')).toEqual(['giftcodes', 'giftcode', 'overview', 'activity']);
    expect(groups('ai.settings.update')).toEqual(['ai-settings', 'ai-usage', 'activity']);
    expect(groups('donations.update')).toEqual(['donations', 'donation-settings', 'activity']);
    expect(groups('alliance.archive')).toEqual([
      'alliances',
      'me',
      'members',
      'diplomats',
      'overview',
      'activity',
    ]);
    expect(groups('ticket.close')).toEqual(['activity']);
    expect(groups('portal.channel.link')).toEqual(['portal-channels', 'activity']);
    expect(groups('portal.channel.unlink')).toEqual(['portal-channels', 'activity']);
    expect(groups('portal.silence')).toEqual(['member', 'activity']);
    expect(groups('portal.silence.lifted')).toEqual(['member', 'activity']);
    expect(groups('portal.link.created')).toEqual(['activity']);
  });

  it('ignores the events of the chat of the portal', () => {
    expect(
      groupsFor({ kind: 'chat', type: 'message', channelId: 'c1', messageId: 1, onlyFor: null }),
    ).toEqual([]);
  });

  it('never sends a notice of the portal to the panel (it carries the identity of a person)', () => {
    expect(
      groupsFor({
        kind: 'notice',
        identityId: '11111111-1111-4111-8111-111111111111' as IdentityId,
        notificationId: 1,
      }),
    ).toEqual([]);
  });
});
