import { afterEach, describe, expect, it, vi } from 'vitest';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import type { AttendanceMatrix, OccurrenceDetail, PersonRow, QueryGroup } from '@api/admin';
import { keys } from '@admin/api/keys';
import {
  actionOptions,
  cancelOccurrence,
  changeRank,
  createPortalLink,
  deleteEvent,
  INVALIDATES,
  linkActionOptions,
  linkDiscord,
  markOptions,
  revokePortalSessions,
  setDiplomat,
  setDiplomatRole,
  setPortalChannel,
  silenceMember,
  updateEvent,
} from '@admin/api/mutations';
import { useToasts } from '@shared/lib/toasts';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('the actions of the members pages', () => {
  it('make stale the groups of the changed query', () => {
    expect(INVALIDATES).toEqual({
      changeRank: ['members', 'member', 'overview', 'activity'],
      transferMember: ['members', 'member', 'overview', 'requests', 'activity'],
      removeMember: ['members', 'member', 'overview', 'activity'],
      setDiplomat: ['members', 'member', 'diplomats'],
      setDiplomatRole: ['diplomats', 'members', 'member'],
      approve: ['requests', 'members', 'overview', 'activity'],
      reject: ['requests', 'members', 'overview', 'activity'],
      addConfirm: ['members', 'requests', 'overview', 'activity'],
      createEvent: ['events', 'overview', 'activity'],
      updateEvent: ['events', 'event', 'occurrence', 'attendance', 'overview', 'activity'],
      pauseEvent: ['events', 'event', 'overview', 'activity'],
      resumeEvent: ['events', 'event', 'overview', 'activity'],
      skipNext: ['events', 'event', 'attendance', 'overview', 'activity'],
      cancelOccurrence: ['events', 'event', 'attendance', 'activity'],
      deleteEvent: ['events', 'attendance', 'overview', 'activity'],
      markAttendance: ['occurrence', 'attendance', 'event', 'member', 'members', 'overview'],
      markFromAnswers: ['occurrence', 'attendance', 'event', 'members', 'overview', 'activity'],
      addGiftCode: ['giftcodes', 'overview', 'activity'],
      pauseQueue: ['giftcodes', 'giftcode', 'activity'],
      resumeQueue: ['giftcodes', 'giftcode', 'activity'],
      saveDonationSettings: ['donation-settings', 'donations', 'activity'],
      addAlliance: ['alliances', 'me', 'activity'],
      archiveAlliance: ['alliances', 'me', 'members', 'overview', 'activity'],
      createPortalLink: ['members', 'member', 'activity'],
      revokePortalSessions: ['members', 'member', 'activity'],
      linkDiscord: ['members', 'member', 'activity'],
      setPortalChannel: ['portal-channels', 'activity'],
      silenceMember: ['member', 'activity'],
      saveAiSettings: ['ai-settings', 'ai-usage', 'activity'],
    });
  });

  it('call the API with the panel headers and invalidate once the server did it', async () => {
    const fetch = vi.fn(async () => json(200, { message: '✅ @Ana is now R2.', notes: [] }));
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    client.setQueryData(keys.member('300'), {});
    client.setQueryData(keys.requests(null), {});
    const observer = new MutationObserver(client, actionOptions(client, changeRank, INVALIDATES.changeRank));
    expect(await observer.mutate({ id: '300', rank: 'R2' })).toEqual({
      message: '✅ @Ana is now R2.',
      notes: [],
    });
    expect(fetch).toHaveBeenCalledWith(
      '/api/admin/members/300/rank',
      expect.objectContaining({
        method: 'POST',
        body: '{"rank":"R2"}',
        headers: expect.objectContaining({ 'X-Admin': '1', 'Content-Type': 'application/json' }),
      }),
    );
    expect(client.getQueryState(keys.member('300'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(keys.requests(null))?.isInvalidated).toBe(false);
  });

  it('call the portal routes of the member and invalidate the members after each of them', async () => {
    const link = { url: 'https://portal.example/auth/link/abc', expiresAt: '2026-12-04T10:00:00.000Z' };
    const fetch = vi.fn(async (url: string) =>
      json(200, url.endsWith('/portal-link') ? link : { message: 'Done.', notes: [] }),
    );
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    const watched = [keys.member('m1'), keys.memberPortal('m1'), keys.requests(null)];
    const fresh = () => {
      for (const key of watched) client.setQueryData(key, {});
    };
    const invalidated = () => watched.map((key) => client.getQueryState(key)?.isInvalidated);
    const run = <V, R>(fn: (v: V) => Promise<R>, groups: typeof INVALIDATES.linkDiscord, vars: V) =>
      new MutationObserver(client, actionOptions(client, fn, groups)).mutate(vars);

    fresh();
    expect(await run(createPortalLink, INVALIDATES.createPortalLink, 'm1')).toEqual(link);
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/admin/members/m1/portal-link',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(invalidated()).toEqual([true, true, false]);
    fresh();
    await run(revokePortalSessions, INVALIDATES.revokePortalSessions, 'm1');
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/admin/members/m1/portal-sessions',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(invalidated()).toEqual([true, true, false]);
    fresh();
    await run(linkDiscord, INVALIDATES.linkDiscord, { id: 'm1', userId: '300000000000000001' });
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/admin/members/m1/discord',
      expect.objectContaining({ method: 'PUT', body: '{"userId":"300000000000000001"}' }),
    );
    expect(invalidated()).toEqual([true, true, false]);
  });

  it('let the url of a personal link go from the MutationCache once the page resets the mutation', async () => {
    const link = {
      url: 'https://portal.example/auth/link/secret-code',
      expiresAt: '2026-12-04T10:00:00.000Z',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(200, link)),
    );
    const client = new QueryClient();
    const observer = new MutationObserver(
      client,
      linkActionOptions(client, createPortalLink, INVALIDATES.createPortalLink),
    );
    expect(await observer.mutate('m1')).toEqual(link);
    observer.reset();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      JSON.stringify(
        client
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      ),
    ).not.toContain('secret-code');
  });

  it('invalidate nothing when the server refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(403, {
          error: { code: 'forbidden', message: 'Only R5 and Admins can give the Diplomat role.' },
        }),
      ),
    );
    const client = new QueryClient();
    client.setQueryData(keys.member('300'), {});
    const observer = new MutationObserver(
      client,
      actionOptions(client, setDiplomat, INVALIDATES.setDiplomat),
    );
    await expect(observer.mutate({ id: '300', on: true })).rejects.toThrow(
      'Only R5 and Admins can give the Diplomat role.',
    );
    expect(client.getQueryState(keys.member('300'))?.isInvalidated).toBe(false);
  });

  it('give or take the Diplomat role of any user of the server, then read the diplomats and members again', async () => {
    const fetch = vi.fn(async () => json(200, { message: '✅ @Zed is now a Diplomat.', notes: [] }));
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    client.setQueryData(keys.diplomats(), {});
    client.setQueryData(keys.members({}), {});
    client.setQueryData(keys.member('a41f8d07-6c2e-4b93-9f50-3d7e1b2c8a64'), {});
    client.setQueryData(keys.me(), {});
    const observer = new MutationObserver(
      client,
      actionOptions(client, setDiplomatRole, INVALIDATES.setDiplomatRole),
    );
    await observer.mutate({ userId: '300000000000000020', on: true });
    expect(fetch).toHaveBeenCalledWith(
      '/api/admin/diplomats/300000000000000020',
      expect.objectContaining({
        method: 'PUT',
        body: '{"on":true}',
        headers: expect.objectContaining({ 'X-Admin': '1' }),
      }),
    );
    const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
    expect(stale(keys.diplomats())).toBe(true);
    expect(stale(keys.members({}))).toBe(true);
    expect(stale(keys.member('a41f8d07-6c2e-4b93-9f50-3d7e1b2c8a64'))).toBe(true);
    expect(stale(keys.me())).toBe(false);
  });
});

describe('the actions of the events pages', () => {
  it('call the event edit, occurrence cancel and event delete routes with the panel headers', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push([url, init]);
        return json(200, { message: 'ok', notes: [] });
      }),
    );
    const body = {
      name: 'Bear Trap 1',
      emoji: '🐻',
      durationMinutes: 30,
      reminderOffsets: [30],
      postAheadHours: 24,
      mentionRole: true,
      rsvpOptions: [],
      schedule: null,
    };
    await updateEvent({ id: '7', body });
    await cancelOccurrence({ id: '7', occurrenceId: '12' });
    await deleteEvent({ id: '7' });
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([
      ['/api/admin/events/7', 'PUT'],
      ['/api/admin/events/7/occurrences/12/cancel', 'POST'],
      ['/api/admin/events/7', 'DELETE'],
    ]);
    expect(calls[0]?.[1].headers).toMatchObject({ 'X-Admin': '1' });
  });
});

describe('the optimistic mark of attendance', () => {
  const person = (memberId: string, over: Partial<PersonRow> = {}): PersonRow => ({
    memberId,
    nickname: memberId,
    discordName: memberId,
    rank: 'R2',
    option: 'Yes',
    answer: 'going',
    attendance: 'going',
    mark: null,
    ...over,
  });
  const detail: OccurrenceDetail = {
    event: {} as OccurrenceDetail['event'],
    occurrence: {
      id: '12',
      eventId: '7',
      startsAt: '2026-11-22T18:00:00.000Z',
      status: 'done',
      options: ['Yes', 'No'],
    },
    postAt: '2026-11-21T18:00:00.000Z',
    ended: true,
    people: [person('ana'), person('bo', { option: 'No', answer: 'notgoing', attendance: 'notgoing' })],
    counts: { going: 1, maybe: 0, notgoing: 1, noanswer: 0 },
    present: 0,
    absent: 0,
    unmarked: 2,
    marked: false,
    markable: { ok: true },
  };
  const matrix: AttendanceMatrix = {
    period: '4w',
    columns: [
      {
        key: '12',
        occurrence: detail.occurrence,
        eventId: '7',
        eventName: 'Bear Trap 1',
        emoji: '🐻',
        ended: true,
        cancelled: false,
        upcoming: false,
        marked: false,
        markable: { ok: true },
      },
    ],
    rows: [
      {
        memberId: 'ana',
        nickname: 'ana',
        rank: 'R2',
        allianceId: '1',
        rate: 100,
        attended: 1,
        counted: 1,
        joinedMidPeriod: false,
        cells: ['going'],
      },
    ],
    kpis: { avgRate: 100, perfect: 1, low: 0, unmarkedEnded: 1 },
  };
  const seeded = () => {
    const client = new QueryClient();
    client.setQueryData(keys.occurrence('12'), detail);
    client.setQueryData(keys.attendance({}), matrix);
    client.setQueryData(keys.members({}), { members: [] });
    return client;
  };

  it('shows the mark on the occurrence page and in the matrix before the server answers, then keeps its row', async () => {
    let answer: (res: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const client = seeded();
    const observer = new MutationObserver(client, markOptions(client));
    const done = observer.mutate({ occurrenceId: '12', memberId: 'ana', present: false });
    await vi.waitFor(() =>
      expect(client.getQueryData<OccurrenceDetail>(keys.occurrence('12'))?.absent).toBe(1),
    );
    const shown = client.getQueryData<OccurrenceDetail>(keys.occurrence('12'));
    expect([shown?.people[0]?.attendance, shown?.unmarked, shown?.marked]).toEqual(['absent', 1, true]);
    const m = client.getQueryData<AttendanceMatrix>(keys.attendance({}));
    expect([m?.rows[0]?.cells, m?.rows[0]?.rate, m?.columns[0]?.marked, m?.kpis]).toEqual([
      ['absent'],
      0,
      true,
      { avgRate: 0, perfect: 0, low: 1, unmarkedEnded: 0 },
    ]);
    const row = person('ana', {
      attendance: 'absent',
      mark: { present: false, markedBy: { id: '2', name: 'Dax' }, markedAt: 'x' },
    });
    answer(json(200, { row }));
    await done;
    expect(client.getQueryData<OccurrenceDetail>(keys.occurrence('12'))?.people[0]).toEqual(row);
    expect(client.getQueryState(keys.occurrence('12'))?.isInvalidated).toBe(true);
    // The members list shows the dots and the rate of the member marked.
    expect(client.getQueryState(keys.members({}))?.isInvalidated).toBe(true);
  });

  it('puts everything back and says why when the server refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(422, {
          error: { code: 'rejected', message: 'You can mark attendance once the occurrence has ended.' },
        }),
      ),
    );
    const client = seeded();
    const observer = new MutationObserver(client, markOptions(client));
    await expect(observer.mutate({ occurrenceId: '12', memberId: 'ana', present: false })).rejects.toThrow();
    expect(client.getQueryData(keys.occurrence('12'))).toEqual(detail);
    expect(client.getQueryData(keys.attendance({}))).toEqual(matrix);
    expect(useToasts.getState().toasts.at(-1)).toMatchObject({
      kind: 'error',
      title: 'You can mark attendance once the occurrence has ended.',
    });
  });
});

describe('the actions of the portal chat', () => {
  it('link a channel and silence a member, and invalidate their groups', async () => {
    const fetch = vi.fn(async () => json(200, { message: 'ok', notes: [] }));
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    client.setQueryData(keys.portalChannels(), {});
    client.setQueryData(keys.member('m1'), {});
    client.setQueryData(keys.requests(null), {});
    const run = <V>(fn: (v: V) => Promise<unknown>, groups: readonly QueryGroup[], vars: V) =>
      new MutationObserver(client, actionOptions(client, fn, groups)).mutate(vars);

    await run(setPortalChannel, INVALIDATES.setPortalChannel, { channelId: '310000000000000001', on: true });
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/admin/portal/channels/310000000000000001',
      expect.objectContaining({ method: 'PUT', body: '{"on":true}' }),
    );
    expect(client.getQueryState(keys.portalChannels())?.isInvalidated).toBe(true);
    await run(silenceMember, INVALIDATES.silenceMember, { id: 'm1', minutes: 60, reason: 'spam' });
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/admin/members/m1/silence',
      expect.objectContaining({ method: 'PUT', body: '{"minutes":60,"reason":"spam"}' }),
    );
    await run(silenceMember, INVALIDATES.silenceMember, { id: 'm1', minutes: null, reason: '' });
    expect(fetch).toHaveBeenLastCalledWith(
      '/api/admin/members/m1/silence',
      expect.objectContaining({ body: '{"minutes":null,"reason":""}' }),
    );
    expect(client.getQueryState(keys.member('m1'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(keys.requests(null))?.isInvalidated).toBe(false);
  });
});
