import type { Hono } from 'hono';
import { canUsePanel } from '../../../core/permissions.ts';
import type { PortalMe, PortalMemberState } from '../api/types.ts';
import { requirePortalPerson, type PortalEnv } from '../auth/session.ts';
import { viewerOf } from '../../bridge/access.ts';
import { writeBlockedUntil } from '../silence.ts';
import { portalStrings } from '../strings.ts';
import type { PortalServices } from './services.ts';

/** A person rejected may ask again after 24 hours. */
const RETRY_AFTER_MS = 24 * 3_600_000;

/** Who is signed in, what they see and may do. */
export function mountMeRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  app.get('/api/portal/me', async (c) => {
    const { who } = requirePortalPerson(c);
    const { person, member, actor, info } = who;
    const now = deps.now();
    const [main, alliance, prefs, notifications] = await Promise.all([
      info === null ? deps.members.mainAccount(person.id) : null,
      member === null ? null : deps.alliances.findById(member.allianceId),
      deps.prefs.all(person.id),
      s.notifications.unread(person.id),
    ]);
    let state: PortalMemberState | null = null;
    if (member !== null) {
      const retryAt =
        member.status === 'rejected' && member.rejectedAt !== null
          ? new Date(member.rejectedAt.getTime() + RETRY_AFTER_MS)
          : null;
      state = {
        status: member.status,
        allianceTag: alliance?.tag ?? '',
        rank: member.rank,
        requestedAt: member.requestedAt.toISOString(),
        rejectedReason: member.rejectedReason,
        retryAt: retryAt !== null && retryAt > now ? retryAt.toISOString() : null,
      };
    }
    // The chat counts only for an approved member: the unread channels and the end of what stops them writing.
    const chat = s.chat !== null && member?.status === 'approved' ? s.chat : null;
    const viewer = chat === null ? null : viewerOf(who);
    const [unread, blockedUntil] =
      chat === null || viewer === null
        ? [0, null]
        : await Promise.all([chat.reader.unreadTotal(viewer), writeBlockedUntil(deps.db, viewer, now)]);
    // The open tickets of the person with unread messages: only for an approved member, like the chat.
    const tickets =
      s.tickets !== null && member?.status === 'approved' ? await s.tickets.unreadCount(who) : 0;
    const me: PortalMe = {
      identityId: person.id,
      name: info?.displayName ?? main?.nickname ?? portalStrings.portalMember,
      hasDiscord: person.discordUserId !== null,
      member: state,
      staff: {
        level: actor.level,
        isAdmin: actor.isAdmin,
        isModerator: actor.isModerator,
        allianceId: actor.allianceId === null ? null : String(actor.allianceId),
      },
      language: prefs.language,
      open: deps.open,
      modules: {
        giftcodes: deps.modules.giftcodes,
        events: deps.events !== null,
        chat: s.chat !== null,
        tickets: deps.tickets !== null && s.chat !== null,
        suggestions: deps.suggestions !== null,
        writing: s.chat?.drafts != null,
      },
      unread,
      silencedUntil: blockedUntil?.toISOString() ?? null,
      push: prefs.push,
      notifications,
      tickets,
      // Every Admin, R4 and R5 opens the panel from the portal, with or without Discord.
      panelUrl: canUsePanel(actor) ? deps.adminUrl : null,
    };
    return c.json(me);
  });
}
