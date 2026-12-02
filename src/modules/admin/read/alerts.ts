import { and, desc, eq, gte } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { auditLog, type playerAccounts } from '../../../core/db/schema.ts';
import type { IdentityId } from '../../../core/identity/types.ts';
import { MISMATCH_ALERT_DAYS } from '../../members/syncService.ts';
import type { MemberRow as BotMember } from '../../members/types.ts';
import type { MemberAlert } from '../api/types.ts';
import { targetIdentities } from './people.ts';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A request waiting longer than this needs a look (48 h). */
export const WAITING_ALERT_HOURS = 48;
/** A member who left in the last 14 days needs a look; before that the status says it. */
export const LEFT_RECENT_DAYS = 14;

type AccountRow = typeof playerAccounts.$inferSelect;

export interface AlertInput {
  member: BotMember;
  /** Every game account of the member. */
  accounts: readonly AccountRow[];
  /** The state of the member's alliance in the game. */
  alliance: { kid: number } | undefined;
  /** When the member left the server, from the log of the last 14 days. */
  leftAt: Date | undefined;
  /** Automatic gift code redemption runs: only then accounts with gift codes off are worth an alert. */
  giftcodes: boolean;
  now: Date;
}

/**
 * The alerts of a member, most urgent first: one rule for the Overview and the members pages,
 * so Needs attention counts the same people on both. Waiting: every request of 48 h or more, with a review card or
 * not (Requests lists them all); mismatch: the main account (the only one the sync compares); left: in the last 14
 * days.
 */
export function memberAlerts(i: AlertInput): MemberAlert[] {
  const { member: m, accounts, now } = i;
  const main = accounts.find((a) => a.kind === 'main');
  const alerts: MemberAlert[] = [];
  if (m.status === 'pending') {
    const hours = Math.floor((now.getTime() - m.requestedAt.getTime()) / HOUR_MS);
    if (hours >= WAITING_ALERT_HOURS) alerts.push({ kind: 'waiting', detail: `${hours} h` });
  }
  if (
    (m.status === 'approved' || m.status === 'pending') &&
    main &&
    main.allianceMismatchDays >= MISMATCH_ALERT_DAYS
  ) {
    alerts.push({ kind: 'mismatch', detail: main.ingameAllianceTag ?? 'none' });
  }
  if (m.status === 'left' && i.leftAt) alerts.push({ kind: 'left', detail: i.leftAt.toISOString() });
  if (main && main.kid !== null && i.alliance && main.kid !== i.alliance.kid) {
    alerts.push({ kind: 'other_state', detail: String(main.kid) });
  }
  if (accounts.some((a) => a.dataSource === 'manual')) alerts.push({ kind: 'manual' });
  if (m.previouslyApproved) alerts.push({ kind: 'returning' });
  const giftOn = accounts.filter((a) => a.giftcodesEnabled).length;
  if (i.giftcodes && m.status === 'approved' && accounts.length > 0 && giftOn < accounts.length) {
    alerts.push(
      giftOn === 0
        ? { kind: 'giftcodes_off' }
        : { kind: 'giftcodes_off', detail: `${accounts.length - giftOn} of ${accounts.length} accounts` },
    );
  }
  return alerts;
}

/** Needs attention: an alliance mismatch, a member who just left, a request waiting too long. */
export function needsAttention(alerts: readonly MemberAlert[]): boolean {
  return alerts.some((a) => a.kind === 'mismatch' || a.kind === 'left' || a.kind === 'waiting');
}

/**
 * member.left of the last 14 days, newest first (index audit_log_at), by identity: the target is the mention of the
 * person (`<@…>`, or `<portal:…>` for a person without Discord).
 */
export async function recentlyLeft(db: Db, now: Date): Promise<Map<IdentityId, Date>> {
  const rows = await db
    .select({ target: auditLog.target, at: auditLog.at })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.action, 'member.left'),
        gte(auditLog.at, new Date(now.getTime() - LEFT_RECENT_DAYS * DAY_MS)),
      ),
    )
    .orderBy(desc(auditLog.at));
  const who = await targetIdentities(
    db,
    rows.map((r) => r.target),
  );
  const left = new Map<IdentityId, Date>();
  for (const r of rows) {
    const id = who.get(r.target);
    if (id && !left.has(id)) left.set(id, r.at);
  }
  return left;
}
