import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { invalidateGroups, keys } from '@admin/api/keys';

describe('query keys', () => {
  it('start with the group that a stream event invalidates', () => {
    expect(keys.me()).toEqual(['me']);
    expect(keys.overview(null)).toEqual(['overview', null]);
    expect(keys.overview('2')).toEqual(['overview', '2']);
    expect(keys.alliances()).toEqual(['alliances']);
    expect(keys.members({ status: 'any', q: 'ana' })).toEqual(['members', { status: 'any', q: 'ana' }]);
    expect(keys.member('123')).toEqual(['member', '123']);
    expect(keys.memberPortal('123')).toEqual(['member', '123', 'portal']);
    expect(keys.portalChannels()).toEqual(['portal-channels']);
    expect(keys.aiSettings()).toEqual(['ai-settings']);
    expect(keys.aiUsage({ from: '2026-11-01', to: '2026-11-30' })).toEqual([
      'ai-usage',
      { from: '2026-11-01', to: '2026-11-30' },
    ]);
    expect(keys.requests(null)).toEqual(['requests', null]);
    expect(keys.diplomats()).toEqual(['diplomats']);
    expect(keys.discordUsers('fr')).toEqual(['discord-users', 'fr']);
    expect(keys.events({ alliance: 'state' })).toEqual(['events', { alliance: 'state' }]);
    expect(keys.eventPresets()).toEqual(['event-presets']);
    expect(keys.event('7')).toEqual(['event', '7']);
    expect(keys.eventOccurrences('7')).toEqual(['event', '7', 'occurrences']);
    expect(keys.occurrence('12')).toEqual(['occurrence', '12']);
    expect(keys.attendance({ period: '8w' })).toEqual(['attendance', { period: '8w' }]);
    expect(keys.giftcodes()).toEqual(['giftcodes']);
    expect(keys.giftcode('FROST2611')).toEqual(['giftcode', 'FROST2611']);
    expect(keys.donations('2026-11', true)).toEqual(['donations', '2026-11', true]);
    expect(keys.donationSettings()).toEqual(['donation-settings']);
    expect(keys.activity({ group: 'events' })).toEqual(['activity', { group: 'events' }]);
    expect(keys.settings()).toEqual(['settings']);
  });

  it('invalidates every query of the groups and only those', async () => {
    const client = new QueryClient();
    client.setQueryData(keys.me(), { role: 'R4' });
    client.setQueryData(keys.overview(null), {});
    client.setQueryData(keys.overview('2'), {});
    client.setQueryData(keys.alliances(), { alliances: [] });
    await invalidateGroups(client, ['overview', 'members']);
    const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
    expect(stale(keys.overview(null))).toBe(true);
    expect(stale(keys.overview('2'))).toBe(true);
    expect(stale(keys.me())).toBe(false);
    expect(stale(keys.alliances())).toBe(false);
  });
});
