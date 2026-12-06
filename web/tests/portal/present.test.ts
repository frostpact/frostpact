import { describe, expect, it } from 'vitest';
import { en } from '@portal/i18n/en';
import {
  DOT_STYLE,
  GIFT_STATUS_TONE,
  dotKey,
  giftStatusKey,
  hasAttendance,
  homePath,
  isValidState,
  offersStaffPush,
  relativeTime,
  staffPushKey,
} from '@portal/lib/present';

describe('presentation helpers', () => {
  it('has a text for each gift status and each dot state', () => {
    for (const s of Object.keys(GIFT_STATUS_TONE))
      expect(giftStatusKey(s as 'pending')).toBe(`giftcodes.status.${s}`);
    for (const s of Object.keys(GIFT_STATUS_TONE)) expect(en).toHaveProperty(giftStatusKey(s as 'pending'));
    for (const s of Object.keys(DOT_STYLE)) expect(en).toHaveProperty(dotKey(s));
    expect(dotKey('whatever')).toBe('profile.dot.noanswer');
  });

  it('opens Gift codes without chat and events, and Profile without any of the three', () => {
    expect(
      homePath({
        modules: {
          giftcodes: true,
          events: false,
          chat: false,
          tickets: false,
          suggestions: false,
          writing: false,
        },
      }),
    ).toBe('/giftcodes');
    expect(
      homePath({
        modules: {
          giftcodes: false,
          events: false,
          chat: false,
          tickets: false,
          suggestions: false,
          writing: false,
        },
      }),
    ).toBe('/profile');
  });

  it('opens Events when the chat is off and events are on', () => {
    expect(
      homePath({
        modules: {
          giftcodes: true,
          events: true,
          chat: false,
          tickets: false,
          suggestions: false,
          writing: false,
        },
      }),
    ).toBe('/events');
    expect(
      homePath({
        modules: {
          giftcodes: false,
          events: true,
          chat: false,
          tickets: false,
          suggestions: false,
          writing: false,
        },
      }),
    ).toBe('/events');
  });

  it('opens the chat first when the module is on, then Events, Gift codes, then Profile', () => {
    expect(
      homePath({
        modules: {
          giftcodes: true,
          events: true,
          chat: true,
          tickets: false,
          suggestions: false,
          writing: false,
        },
      }),
    ).toBe('/chat');
    expect(
      homePath({
        modules: {
          giftcodes: false,
          events: false,
          chat: true,
          tickets: false,
          suggestions: false,
          writing: false,
        },
      }),
    ).toBe('/chat');
  });

  it('shows the attendance card only with something in it', () => {
    expect(hasAttendance(null)).toBe(false);
    expect(hasAttendance({ rate30: null, dots: [] })).toBe(false);
    expect(hasAttendance({ rate30: 0, dots: [] })).toBe(true);
    expect(hasAttendance({ rate30: null, dots: [{}] })).toBe(true);
  });

  it('writes a relative time in the language of the person', () => {
    const now = new Date('2026-11-27T12:00:00Z');
    expect(relativeTime('2026-11-24T12:00:00Z', now, 'en')).toBe('3 days ago');
    expect(relativeTime('2026-11-27T11:30:00Z', now, 'en')).toBe('30 minutes ago');
    expect(relativeTime('2026-11-24T12:00:00Z', now, 'tr')).not.toBe('3 days ago');
    expect(relativeTime('2026-01-01T12:00:00Z', now, 'en')).toBe('Jan 1, 2026');
    // 44 days are still "ago", 45 are a date; a date ahead is "in".
    expect(relativeTime('2026-10-14T12:00:00Z', now, 'en')).toBe('44 days ago');
    expect(relativeTime('2026-10-13T12:00:00Z', now, 'en')).toBe('Oct 13, 2026');
    expect(relativeTime('2026-11-30T12:00:00Z', now, 'en')).toBe('in 3 days');
  });

  it('accepts a state of 1 to 99999 as digits', () => {
    for (const ok of ['1', '5678', '99999']) expect(isValidState(ok)).toBe(true);
    for (const bad of ['', '0', '100000', '12a', '-1', ' 5']) expect(isValidState(bad)).toBe(false);
  });
});

describe('offersStaffPush', () => {
  const staff = {
    level: 0 as 0 | 1 | 4 | 5,
    isAdmin: false,
    isModerator: false,
    allianceId: null as string | null,
  };
  it('offers the staff push to Admins, Moderators, R4 and R5, with or without the panel', () => {
    const r4WithoutDiscord = { panelUrl: null, staff: { ...staff, level: 4 as const, allianceId: '1' } };
    expect(offersStaffPush(r4WithoutDiscord)).toBe(true);
    expect(offersStaffPush({ staff: { ...staff, level: 5 } })).toBe(true);
    expect(offersStaffPush({ staff: { ...staff, isModerator: true } })).toBe(true);
    expect(offersStaffPush({ staff: { ...staff, isAdmin: true } })).toBe(true);
  });

  it('does not offer it to a member without staff level', () => {
    expect(offersStaffPush({ staff: { ...staff, level: 1 } })).toBe(false);
  });

  it('names the switch after what the person receives', () => {
    expect(staffPushKey({ panelUrl: 'https://a.test' })).toBe('push.staffBoth');
    expect(staffPushKey({ panelUrl: null })).toBe('push.staffTickets');
  });
});
