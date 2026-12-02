import type { PortalMemberState } from '@api/portal';

export type StatusView =
  | { kind: 'pending'; alliance: string }
  | { kind: 'rejected'; alliance: string; reason: string | null; retryAt: string | null }
  | { kind: 'left'; alliance: string }
  | { kind: 'none' };

/** What the page of the state says for a person who is not approved. */
export function statusView(member: PortalMemberState | null, now: Date): StatusView {
  if (member === null || member.status === 'approved') return { kind: 'none' };
  if (member.status === 'pending') return { kind: 'pending', alliance: member.allianceTag };
  if (member.status === 'left') return { kind: 'left', alliance: member.allianceTag };
  const waiting = member.retryAt !== null && new Date(member.retryAt).getTime() > now.getTime();
  return {
    kind: 'rejected',
    alliance: member.allianceTag,
    reason: member.rejectedReason,
    retryAt: waiting ? member.retryAt : null,
  };
}

/** The push "Notify me on this phone": only for a waiting request of a person with no Discord. */
export function offersPush(view: StatusView, me: { hasDiscord: boolean }): boolean {
  return view.kind === 'pending' && !me.hasDiscord;
}

/** Whether the page offers "Send a new request": not while a request waits, not before the 24 hours are over. */
export function canRegisterAgain(view: StatusView): boolean {
  return view.kind === 'none' || view.kind === 'left' || (view.kind === 'rejected' && view.retryAt === null);
}
