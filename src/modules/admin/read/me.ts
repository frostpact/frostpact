import {
  assignableRanks,
  canAssignDiplomat,
  canManageEvents,
  canUsePanel,
} from '../../../core/permissions.ts';
import type { Verdict } from '../../../core/web/apiTypes.ts';
import { canAddCodes } from '../../giftcodes/rules.ts';
import type { MemberRepo } from '../../members/memberRepo.ts';
import type { Me, Rank } from '../api/types.ts';
import type { StaffContext } from '../auth/session.ts';
import { adminStrings as s } from '../strings.ts';
import type { AlliancesReader } from './alliances.ts';

export interface AdminModules {
  events: boolean;
  giftcodes: boolean;
  /** Automatic gift code redemption runs: the giftcodes module and GIFTCODE_SIGN_KEY. */
  giftcodeRedeem: boolean;
  donations: boolean;
  portal: boolean;
  /** The chat of the portal (the bridge module): its channels page is only there when it is on. */
  chat: boolean;
  /** An AI feature is on (translate): Settings → AI and AI usage. */
  ai: boolean;
}

const verdict = (ok: boolean, reason: string): Verdict => (ok ? { ok: true } : { ok: false, reason });

/** Who is signed in, what they see and may do; the web mirrors it, the server decides. */
export class MeReader {
  private readonly alliances: AlliancesReader;
  private readonly members: MemberRepo;
  private readonly modules: AdminModules;
  private readonly portalUrl: string | null;

  constructor(deps: {
    alliances: AlliancesReader;
    members: MemberRepo;
    modules: AdminModules;
    /** PORTAL_PUBLIC_URL, an origin; null when the portal module is off. */
    portalUrl: string | null;
  }) {
    this.alliances = deps.alliances;
    this.members = deps.members;
    this.modules = deps.modules;
    this.portalUrl = deps.portalUrl;
  }

  async me(staff: StaffContext): Promise<Me> {
    const { actor, info, name, subject, sessionExpiresAt } = staff;
    const [alliances, member] = await Promise.all([
      this.alliances.list(actor),
      this.members.get(actor.identityId),
    ]);
    const active = alliances.filter((a) => a.status === 'active');
    const visible = actor.isAdmin ? active : active.filter((a) => a.id === String(actor.allianceId));
    const ranks: Record<string, Rank[]> = {};
    for (const a of visible) ranks[a.id] = assignableRanks(actor, Number(a.id));
    return {
      // The subject of the session: the Discord user, or the identity for a session opened from the portal.
      subject: { kind: subject.kind, id: subject.id },
      discordName: name,
      username: info?.username ?? null,
      role: actor.isAdmin ? 'admin' : actor.level === 5 ? 'R5' : 'R4',
      memberId: member?.identityId ?? null,
      alliance: alliances.find((a) => a.id === String(actor.allianceId)) ?? null,
      scope: {
        all: actor.isAdmin,
        allianceIds: actor.isAdmin ? alliances.map((a) => a.id) : visible.map((a) => a.id),
      },
      capabilities: {
        addMembers: canUsePanel(actor),
        assignableRanks: ranks,
        assignDiplomat: verdict(canAssignDiplomat(actor), s.diplomatR5),
        manageStateEvents: verdict(canManageEvents(actor, null), s.stateEventsAdmin),
        addGiftCodes: verdict(canAddCodes(actor), s.addCodesStaff),
        pauseQueue: verdict(actor.isAdmin, s.queueAdmin),
        seeDonations: actor.isAdmin,
        manageAlliances: actor.isAdmin,
      },
      modules: this.modules,
      portalChatUrl:
        this.modules.portal && this.modules.chat && this.portalUrl !== null
          ? `${this.portalUrl}/portal/chat`
          : null,
      sessionExpiresAt: sessionExpiresAt?.toISOString() ?? null,
    };
  }
}
