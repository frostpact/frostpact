import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  discordLoginUrl,
  parseLinkCode,
  resetLinkCode,
  signInErrorKey,
  takeLinkCode,
} from '@portal/lib/signIn';
import { canRegisterAgain, statusView } from '@portal/lib/status';
import type { PortalMemberState } from '@api/portal';

describe('discordLoginUrl', () => {
  it('goes through the platform when the page carries its address', () => {
    const signIn = 'https://example.org/auth/sign-in?to=https%3A%2F%2Fexample.org';
    expect(discordLoginUrl('/portal/profile?tab=1', signIn)).toBe(
      `${signIn}&returnTo=%2Fportal%2Fprofile%3Ftab%3D1`,
    );
    expect(discordLoginUrl('https://evil.example', signIn)).toBe(`${signIn}&returnTo=%2Fportal%2F`);
  });

  it('starts at the sign-in of the portal itself when the page names it', () => {
    expect(discordLoginUrl('/portal/events', '/auth/platform/login')).toBe(
      '/auth/platform/login?returnTo=%2Fportal%2Fevents',
    );
  });

  it('encodes the page to come back to', () => {
    expect(discordLoginUrl('/portal/profile?tab=1')).toBe(
      '/auth/discord/login?returnTo=%2Fportal%2Fprofile%3Ftab%3D1',
    );
  });

  it.each([
    null,
    'https://evil.example/portal/',
    '//evil.example',
    '/admin/overview',
    '/portal/../admin/x',
    '/portal/%2e%2e/admin',
    '/portal/signin',
  ])('comes back to the start page for %j', (value) => {
    expect(discordLoginUrl(value)).toBe('/auth/discord/login?returnTo=%2Fportal%2F');
  });
});

describe('signInErrorKey', () => {
  it('has a text for every error of the server and none for anything else', () => {
    for (const e of [
      'denied',
      'expired',
      'discord_unavailable',
      'not_in_server',
      'portal_closed',
      'link_expired',
      'signed_out',
    ])
      expect(signInErrorKey(e), e).not.toBeNull();
    expect(signInErrorKey('toString')).toBeNull();
    expect(signInErrorKey('<b>')).toBeNull();
    expect(signInErrorKey(null)).toBeNull();
  });
});

const CODE = 'A'.repeat(43);

describe('the code of the personal link', () => {
  beforeEach(() => resetLinkCode());

  it('reads a code of 43 base64url characters from the fragment', () => {
    expect(parseLinkCode(`#${CODE}`)).toBe(CODE);
    expect(parseLinkCode('')).toBeNull();
    expect(parseLinkCode('#short')).toBeNull();
    expect(parseLinkCode(`#${CODE}x`)).toBeNull();
    expect(parseLinkCode(`#${'+'.repeat(43)}`)).toBeNull();
  });

  it('takes the code once and removes the fragment from the address', () => {
    const replaceState = vi.fn();
    const win = {
      location: { hash: `#${CODE}`, pathname: '/portal/link', search: '' },
      history: { replaceState, state: { idx: 0 } } as unknown as History,
    };
    expect(takeLinkCode(win)).toBe(CODE);
    expect(replaceState).toHaveBeenCalledWith({ idx: 0 }, '', '/portal/link');
    // A second render finds the fragment gone and still has the code.
    win.location.hash = '';
    expect(takeLinkCode(win)).toBe(CODE);
    expect(replaceState).toHaveBeenCalledTimes(1);
  });

  it('a page without a code stays without one', () => {
    const win = {
      location: { hash: '', pathname: '/portal/link', search: '' },
      history: { replaceState: vi.fn() } as unknown as History,
    };
    expect(takeLinkCode(win)).toBeNull();
  });
});

const member = (over: Partial<PortalMemberState>): PortalMemberState => ({
  status: 'pending',
  allianceTag: 'ELM',
  rank: 'R1',
  requestedAt: '2026-11-27T10:00:00.000Z',
  rejectedReason: null,
  retryAt: null,
  ...over,
});
const now = new Date('2026-11-27T12:00:00.000Z');

describe('the text of the state page', () => {
  it('pending waits, with no button', () => {
    const v = statusView(member({}), now);
    expect(v).toEqual({ kind: 'pending', alliance: 'ELM' });
    expect(canRegisterAgain(v)).toBe(false);
  });

  it('rejected before the retry time shows the time, not the button', () => {
    const v = statusView(
      member({ status: 'rejected', rejectedReason: 'Not our alliance', retryAt: '2026-11-28T10:00:00.000Z' }),
      now,
    );
    expect(v).toEqual({
      kind: 'rejected',
      alliance: 'ELM',
      reason: 'Not our alliance',
      retryAt: '2026-11-28T10:00:00.000Z',
    });
    expect(canRegisterAgain(v)).toBe(false);
  });

  it('rejected after the retry time, or with none, offers the button', () => {
    const past = statusView(member({ status: 'rejected', retryAt: '2026-11-27T11:00:00.000Z' }), now);
    expect(past).toMatchObject({ kind: 'rejected', retryAt: null });
    expect(canRegisterAgain(past)).toBe(true);
    expect(canRegisterAgain(statusView(member({ status: 'rejected' }), now))).toBe(true);
  });

  it('left and no request offer the button', () => {
    expect(canRegisterAgain(statusView(member({ status: 'left' }), now))).toBe(true);
    const none = statusView(null, now);
    expect(none).toEqual({ kind: 'none' });
    expect(canRegisterAgain(none)).toBe(true);
  });
});
