import { asIdentityId } from '../../../core/identity/types.ts';
import {
  canActOnMember,
  canAssignDiplomat,
  canChangeRank,
  canManageEvents,
  isStaffOf,
  type Actor,
  type MemberTarget,
} from '../../../core/permissions.ts';
import { CLEANUP_DELAY_MS } from '../../events/occurrenceService.ts';
import { MAX_REMINDERS, MAX_RSVP_OPTIONS } from '../../events/presets.ts';
import type { EventPreset } from '../../events/types.ts';
import { MAX_ATTEMPTS, MAX_NEW_CODES_PER_POLL, POLL_EVERY_MIN } from '../../giftcodes/limits.ts';
import { canAddCodes } from '../../giftcodes/rules.ts';
import type { PermissionRow, SettingsInfo, StaffRole } from '../api/types.ts';
import { adminStrings } from '../strings.ts';
import { presetView } from './events.ts';

/** The numbers of the configuration Settings shows (GIFTCODE_BACKFILL_DAYS, MAX_FARM_ACCOUNTS). */
export interface SettingsLimits {
  backfillDays: number;
  maxFarmAccounts: number;
}

const ALLIANCE = 1;
/** A made-up person of the samples: the rules compare identities, nothing reaches Discord. */
const sample = (n: number) => asIdentityId(`00000000-0000-4000-8000-00000000000${n}`);
/** One staff member of each role and a plain R2 of the same alliance: the rules are evaluated against them. */
const SAMPLE: Record<StaffRole, Actor> = {
  R4: {
    identityId: sample(4),
    discordUserId: null,
    isAdmin: false,
    isModerator: false,
    allianceId: ALLIANCE,
    level: 4,
  },
  R5: {
    identityId: sample(5),
    discordUserId: null,
    isAdmin: false,
    isModerator: false,
    allianceId: ALLIANCE,
    level: 5,
  },
  admin: {
    identityId: sample(1),
    discordUserId: null,
    isAdmin: true,
    isModerator: false,
    allianceId: null,
    level: 0,
  },
};
const MEMBER: MemberTarget = { identityId: sample(2), allianceId: ALLIANCE, rank: 'R2' };

/**
 * The limits of the bot, the catalog of the events and "Who can do what", computed with
 * the functions of core/permissions.ts and of the services: the web never writes a rule.
 */
export class SettingsReader {
  private readonly limits: SettingsLimits;
  private readonly presets: () => readonly EventPreset[];

  constructor(deps: { limits: SettingsLimits; presets: () => readonly EventPreset[] }) {
    this.limits = deps.limits;
    this.presets = deps.presets;
  }

  info(): SettingsInfo {
    return {
      limits: {
        pollEveryMin: POLL_EVERY_MIN,
        maxNewCodesPerPoll: MAX_NEW_CODES_PER_POLL,
        maxAttempts: MAX_ATTEMPTS,
        backfillDays: this.limits.backfillDays,
        maxReminders: MAX_REMINDERS,
        maxOptions: MAX_RSVP_OPTIONS,
        closeAfterMin: CLEANUP_DELAY_MS / 60_000,
        maxFarmAccounts: this.limits.maxFarmAccounts,
      },
      presets: this.presets().map((p) => presetView(p)),
      permissions: permissionRows(),
    };
  }
}

export function permissionRows(): PermissionRow[] {
  const t = adminStrings.permissions;
  const row = (action: string, note: string | null, cell: (a: Actor) => boolean | string): PermissionRow => ({
    action,
    note,
    cells: { R4: cell(SAMPLE.R4), R5: cell(SAMPLE.R5), admin: cell(SAMPLE.admin) },
  });
  return [
    row(t.review, t.reviewNote, (a) => isStaffOf(a, ALLIANCE)),
    row(t.rank, t.rankNote, (a) => canChangeRank(a, MEMBER, 'R1')),
    row(t.move, t.moveNote, (a) => canActOnMember(a, MEMBER)),
    row(t.diplomat, null, (a) => canAssignDiplomat(a)),
    row(t.events, null, (a) => canManageEvents(a, ALLIANCE)),
    row(t.stateEvents, null, (a) => canManageEvents(a, null)),
    row(t.attendance, t.attendanceNote, (a) => canManageEvents(a, ALLIANCE)),
    row(t.addCodes, null, (a) => canAddCodes(a)),
    // The queue, the donations and the alliances: the services check isAdmin (GiftCodeService, DonationsService,
    // AllianceService).
    row(t.pauseQueue, null, (a) => a.isAdmin),
    row(t.activity, null, (a) => (a.isAdmin ? t.activityAll : t.activityOwn)),
    row(t.donations, null, (a) => a.isAdmin),
    row(t.alliances, null, (a) => a.isAdmin),
  ];
}
