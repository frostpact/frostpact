import { describe, expect, it } from 'vitest';
import type { ActivityEntry, DiscordUser } from '@api/admin';
import { addMemberTexts, discordUserOf } from '@admin/lib/addMember';
import { describe as memberTabSentence } from '@admin/pages/members/MemberDetailActivity';

const picked = { id: '3000', username: 'ana', discordName: 'Ana D' } as DiscordUser;

describe('Add member without Discord', () => {
  it('shows no Discord name once the switch is on after a user was picked', () => {
    const t = addMemberTexts(discordUserOf(picked, true), 'Frostbite');
    expect(t).toEqual({ name: 'Frostbite', avatarName: 'Frostbite', note: undefined });
    expect(JSON.stringify(t)).not.toMatch(/ana|Ana D|Roles/);
  });
  it('keeps the Discord name and the note with a Discord user', () => {
    const t = addMemberTexts(discordUserOf(picked, false), 'Frostbite');
    expect(t.name).toBe('@ana');
    expect(t.avatarName).toBe('Ana D');
    expect(t.note).toMatch(/Roles, nickname/);
  });
});

describe('the Activity tab of the member', () => {
  it('describes the portal actions', () => {
    const e = (action: string) =>
      ({
        action,
        targetText: '@Ana',
        details: {},
        actor: { id: '2', name: 'Vik' },
      }) as unknown as ActivityEntry;
    expect(
      ['portal.link.created', 'portal.discord.linked', 'portal.sessions.revoked'].map(
        (a) => memberTabSentence(e(a)).text,
      ),
    ).toEqual([
      'Created a sign-in link to the portal for @Ana',
      'Linked the Discord account of @Ana',
      'Signed @Ana out of the portal',
    ]);
  });
});
