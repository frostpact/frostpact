import { describe, expect, it } from 'vitest';
import type { Me } from '@api/admin';
import { accountLine, profileFacts, signInMethod } from '@admin/lib/account';

/** A whole Me: a field added to the type breaks the build here instead of hiding behind a cast. */
const meOf = (over: Pick<Me, 'subject' | 'username' | 'discordName'>): Me => ({
  role: 'R4',
  memberId: null,
  alliance: null,
  scope: { all: false, allianceIds: ['1'] },
  capabilities: {
    addMembers: true,
    assignableRanks: {},
    assignDiplomat: { ok: false, reason: 'Only R5 and Admins.' },
    manageStateEvents: { ok: false, reason: 'Admins only.' },
    addGiftCodes: { ok: true },
    pauseQueue: { ok: false, reason: 'Admins only.' },
    seeDonations: false,
    manageAlliances: false,
  },
  modules: {
    events: true,
    giftcodes: true,
    giftcodeRedeem: true,
    donations: true,
    portal: true,
    chat: true,
    ai: false,
  },
  portalChatUrl: 'https://portal.example.org/portal/chat',
  sessionExpiresAt: '2026-12-08T10:00:00.000Z',
  ...over,
});

const discord = meOf({ subject: { kind: 'discord', id: '123' }, username: 'irina', discordName: 'Irina' });
const portal = meOf({
  subject: { kind: 'portal_member', id: 'uuid-1' },
  username: null,
  discordName: 'Irina',
});
/** A staff member with Discord who opened the panel from the portal: the two facts are different things. */
const both = meOf({ subject: { kind: 'portal_member', id: 'uuid-2' }, username: 'dax', discordName: 'Dax' });

describe('the account of the panel', () => {
  it('shows the Discord username in the menu line, and "Portal" without Discord', () => {
    expect(accountLine(discord, 'R4 · ELM')).toBe('@irina · R4 · ELM');
    expect(accountLine(portal, 'R4 · ELM')).toBe('Portal · R4 · ELM');
    expect(accountLine(portal, 'Admin')).not.toContain('@');
    expect(accountLine(both, 'R4 · ELM')).toBe('@dax · R4 · ELM');
  });

  it('says how the staff member signed in', () => {
    expect(signInMethod(discord)).toBe('Signed in with Discord');
    expect(signInMethod(portal)).toBe('Signed in from the portal');
    expect(signInMethod(both)).toBe('Signed in from the portal');
  });

  it('lists the profile facts: Name alone without Discord, Discord name and Username with it', () => {
    expect(profileFacts(discord)).toEqual([
      ['Discord name', 'Irina'],
      ['Username', '@irina'],
    ]);
    expect(profileFacts(portal)).toEqual([['Name', 'Irina']]);
    expect(profileFacts(both)).toEqual([
      ['Discord name', 'Dax'],
      ['Username', '@dax'],
    ]);
  });
});
