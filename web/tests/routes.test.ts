import { describe, expect, it } from 'vitest';
import { signInUrl } from '@admin/api/session';
import { isOpen, isReleased, ROUTES } from '@admin/routes';

describe('isReleased', () => {
  it('knows the pages released so far only', () => {
    expect(isReleased('/overview')).toBe(true);
    expect(isReleased('/settings')).toBe(true);
    expect(isReleased('/members')).toBe(true);
    expect(isReleased('/members?filter=attention')).toBe(true);
    expect(isReleased('/members/0b6f3c1e-2a4d-4f5e-9a8b-1c2d3e4f5a6b')).toBe(true);
    expect(isReleased('/members/add')).toBe(true);
    expect(isReleased('/requests')).toBe(true);
    expect(isReleased('/diplomats')).toBe(true);
    expect(isReleased('/events')).toBe(true);
    expect(isReleased('/events?view=week')).toBe(true);
    expect(isReleased('/events/7')).toBe(true);
    expect(isReleased('/events/new')).toBe(true);
    expect(isReleased('/events/7/edit')).toBe(true);
    expect(isReleased('/events/1/occurrences/2')).toBe(true);
    expect(isReleased('/attendance?period=8w')).toBe(true);
    expect(isReleased('/gift-codes')).toBe(true);
    expect(isReleased('/gift-codes/FROST2611')).toBe(true);
    expect(isReleased('/activity')).toBe(true);
    expect(isReleased('/donations')).toBe(true);
    expect(isReleased('/donations/settings')).toBe(true);
    expect(isReleased('/alliances')).toBe(true);
    expect(isReleased('/somewhere')).toBe(false);
  });
});

describe('isOpen', () => {
  const me = (role: 'admin' | 'R4', events = true) => ({
    role,
    modules: {
      events,
      giftcodes: true,
      giftcodeRedeem: true,
      donations: true,
      portal: true,
      chat: true,
      ai: false,
    },
  });
  it('hides the pages of a part of the bot that is off, and those not released', () => {
    expect(isOpen('/events', me('R4'))).toBe(true);
    expect(isOpen('/events/7/occurrences/2', me('R4', false))).toBe(false);
    expect(isOpen('/attendance?period=8w', me('admin', false))).toBe(false);
    expect(isOpen('/members', me('R4', false))).toBe(true);
    expect(isOpen('/somewhere', me('admin'))).toBe(false);
    // The Admins' pages, and Donations only with its module.
    expect(isOpen('/alliances', me('R4'))).toBe(false);
    expect(isOpen('/alliances', me('admin'))).toBe(true);
    expect(
      isOpen('/donations', {
        role: 'admin',
        modules: {
          events: true,
          giftcodes: true,
          giftcodeRedeem: true,
          donations: false,
          portal: true,
          chat: true,
          ai: false,
        },
      }),
    ).toBe(false);
    expect(
      isOpen('/gift-codes', {
        role: 'R4',
        modules: {
          events: true,
          giftcodes: false,
          giftcodeRedeem: false,
          donations: true,
          portal: true,
          chat: true,
          ai: false,
        },
      }),
    ).toBe(false);
  });
});

describe('isOpen on the routes of the Admins only', () => {
  const on = {
    events: true,
    giftcodes: true,
    giftcodeRedeem: true,
    donations: true,
    portal: true,
    chat: true,
    ai: true,
  };
  it('closes them to an R4 even with their module on, and opens them to an Admin', () => {
    for (const path of ['/donations', '/donations/settings', '/alliances', '/alliances?tag=ELM']) {
      expect(isOpen(path, { role: 'R4', modules: on }), path).toBe(false);
      expect(isOpen(path, { role: 'admin', modules: on }), path).toBe(true);
    }
  });

  it('opens Settings → AI to an Admin while an AI feature is on', () => {
    expect(isOpen('/settings/ai', { role: 'admin', modules: { ...on, ai: true } })).toBe(true);
    expect(isOpen('/settings/ai', { role: 'admin', modules: { ...on, ai: false } })).toBe(false);
    expect(isOpen('/settings/ai', { role: 'R5', modules: { ...on, ai: true } })).toBe(false);
    expect(isOpen('/ai-usage', { role: 'admin', modules: { ...on, ai: true } })).toBe(true);
    expect(isOpen('/ai-usage', { role: 'R4', modules: { ...on, ai: true } })).toBe(false);
  });

  it('closes every route marked adminOnly to an R4 and opens the same pages to an Admin', () => {
    const adminOnly = ROUTES.filter((r) => r.adminOnly);
    expect(adminOnly.length).toBeGreaterThan(0);
    for (const r of adminOnly) {
      expect(isOpen(r.path, { role: 'R4', modules: on }), r.path).toBe(false);
      expect(isOpen(r.path, { role: 'admin', modules: on }), r.path).toBe(true);
    }
  });
});

describe('signInUrl', () => {
  it('comes back to the open page after a 401, saying the session ended only when there was one', () => {
    expect(signInUrl({ pathname: '/admin/settings', search: '?a=1' }, true)).toBe(
      '/admin/login?error=signed_out&returnTo=%2Fadmin%2Fsettings%3Fa%3D1',
    );
    expect(signInUrl({ pathname: '/admin/settings', search: '?a=1' }, false)).toBe(
      '/admin/login?returnTo=%2Fadmin%2Fsettings%3Fa%3D1',
    );
  });

  it('opens Portal channels to an Admin when the chat is on', () => {
    const chat = (role: 'admin' | 'R5', on: boolean) => ({
      role,
      modules: {
        events: true,
        giftcodes: true,
        giftcodeRedeem: true,
        donations: true,
        portal: true,
        chat: on,
        ai: false,
      },
    });
    expect(isOpen('/portal-channels', chat('admin', true))).toBe(true);
    expect(isOpen('/portal-channels', chat('R5', true))).toBe(false);
    expect(isOpen('/portal-channels', chat('admin', false))).toBe(false);
  });
});
