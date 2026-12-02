import type { Me } from '@api/admin';

/** Whether the staff member has a Discord account: a member of the portal without Discord has no username. */
const hasDiscord = (me: Me): boolean => me.username !== null;

/** The second line of the user menu: "@username · R4 · ABC", or "Portal · R4 · ABC" without Discord. */
export function accountLine(me: Me, role: string): string {
  return `${hasDiscord(me) ? `@${me.username}` : 'Portal'} · ${role}`;
}

/** The badge of Settings: how this session was opened. */
export function signInMethod(me: Me): string {
  return me.subject.kind === 'portal_member' ? 'Signed in from the portal' : 'Signed in with Discord';
}

/** The name and username facts of Settings; without Discord there is only the name. */
export function profileFacts(me: Me): [label: string, value: string][] {
  return hasDiscord(me)
    ? [
        ['Discord name', me.discordName],
        ['Username', `@${me.username}`],
      ]
    : [['Name', me.discordName]];
}
