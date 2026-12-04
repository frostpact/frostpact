import { afterEach, describe, expect, it, vi } from 'vitest';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import type { ActivityPage } from '@api/admin';
import { keys } from '@admin/api/keys';
import {
  activityPath,
  aiUsageExportPath,
  aiUsagePath,
  attendanceExportPath,
  giftCodesMoving,
  membersExportPath,
  membersPath,
} from '@admin/api/queries';
import { pauseQueue } from '@admin/api/mutations';
import { apiFetch } from '@shared/api/client';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('the paths of the reads', () => {
  it('give the exports the filters of the page, in the order of the list', () => {
    const params = { alliance: '2', status: 'any' as const, q: 'ana', sort: 'joined' as const };
    expect(membersExportPath(params)).toBe(
      '/api/admin/exports/members.csv?alliance=2&status=any&q=ana&sort=joined',
    );
    expect(membersPath(params)).toBe('/api/admin/members?alliance=2&status=any&q=ana&sort=joined');
    expect(membersExportPath({})).toBe('/api/admin/exports/members.csv');
    expect(attendanceExportPath({ event: '7', period: '8w', rank: 'staff' })).toBe(
      '/api/admin/exports/attendance.csv?event=7&period=8w&rank=staff',
    );
  });

  it('give AI usage and its CSV the days and the feature, in a fixed order', () => {
    expect(aiUsagePath({ from: '2026-11-01', to: '2026-11-30', feature: 'translate' })).toBe(
      '/api/admin/ai/usage?from=2026-11-01&to=2026-11-30&feature=translate',
    );
    expect(aiUsageExportPath({ from: '2026-11-01', to: '2026-11-30' })).toBe(
      '/api/admin/ai/usage.csv?from=2026-11-01&to=2026-11-30',
    );
  });

  it('read the log with the filters and the cursor of the page before', () => {
    expect(activityPath({ group: 'members', actor: 'system', q: 'a b', before: 'Y3Vy', limit: 40 })).toBe(
      '/api/admin/activity?group=members&actor=system&q=a+b&before=Y3Vy&limit=40',
    );
    expect(activityPath({})).toBe('/api/admin/activity');
  });

  it('follow a gift code while it is checked or redeemed', () => {
    expect(giftCodesMoving([{ status: 'completed' }, { status: 'validating' }])).toBe(true);
    expect(giftCodesMoving([{ status: 'active' }])).toBe(true);
    expect(giftCodesMoving([{ status: 'completed' }, { status: 'expired' }])).toBe(false);
  });

  it('do not follow a code that is only posted, since nothing redeems it', () => {
    expect(giftCodesMoving([{ status: 'validating' }], false)).toBe(false);
    expect(giftCodesMoving([{ status: 'active' }], false)).toBe(false);
    expect(giftCodesMoving([{ status: 'validating' }], true)).toBe(true);
  });

  it('ask the next page of the log with the cursor of the last one, and stop at the end', async () => {
    const page = (next: string | null): ActivityPage => ({
      entries: [],
      next,
      counts: { all: 0, members: 0, events: 0, giftcodes: 0, donations: 0, alliances: 0, system: 0 },
      actors: [],
    });
    const fetch = vi.fn(async (url: string) => json(200, page(url.includes('before=') ? null : 'CUR')));
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    const observer = new InfiniteQueryObserver(client, {
      queryKey: keys.activity({ group: 'events' }),
      queryFn: ({ pageParam }: { pageParam: string | null }) =>
        apiFetch<ActivityPage>(activityPath({ group: 'events', before: pageParam ?? undefined })),
      initialPageParam: null as string | null,
      getNextPageParam: (last: ActivityPage) => last.next,
    });
    await observer.refetch();
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    await observer.fetchNextPage();
    expect(observer.getCurrentResult().hasNextPage).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/admin/activity?group=events',
      '/api/admin/activity?group=events&before=CUR',
    ]);
  });
});

describe('the pause of the queue', () => {
  it('sends the note when there is one, an empty body when not', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      json(200, { message: 'The gift code queue is paused.', notes: [], queue: {} }),
    );
    vi.stubGlobal('fetch', fetch);
    await pauseQueue({ note: 'Reset' });
    await pauseQueue({});
    expect(fetch.mock.calls.map(([, init]) => init.body)).toEqual(['{"note":"Reset"}', '{}']);
  });
});
