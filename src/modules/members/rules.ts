import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import { membersStrings as s } from './strings.ts';
import type { DataSource } from './types.ts';

export const REJECT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const NICKNAME_MAX = 32;

export function parseFid(input: string): string {
  const fid = input.trim();
  if (!/^\d{6,12}$/.test(fid)) throw new UserFacingError(s.invalidFid, { key: ERROR_KEYS.invalidFid });
  return fid;
}

export function parseNickname(input: string): string {
  const nickname = input.trim();
  if (nickname.length < 1 || nickname.length > NICKNAME_MAX)
    throw new UserFacingError(s.invalidNickname, { key: ERROR_KEYS.invalidNickname });
  return nickname;
}

export function parseState(input: string): number {
  const value = input.trim();
  const kid = Number(value);
  if (!/^\d{1,5}$/.test(value) || kid < 1)
    throw new UserFacingError(s.invalidState, { key: ERROR_KEYS.invalidState });
  return kid;
}

/** "F25" → 25, "FC5" → 55 (any case, spaces allowed), empty → null. */
export function parseFurnace(input: string): number | null {
  const value = input.trim().toUpperCase().replace(/\s+/g, '');
  if (value === '') return null;
  const fc = /^FC(\d{1,2})$/.exec(value);
  if (fc) {
    const n = Number(fc[1]);
    if (n >= 1 && n <= 20) return 30 + n * 5;
  }
  const f = /^F(\d{1,2})$/.exec(value);
  if (f) {
    const n = Number(f[1]);
    if (n >= 1 && n <= 30) return n;
  }
  throw new UserFacingError(s.invalidFurnace, { key: ERROR_KEYS.invalidFurnace });
}

/** F1–F30, then one Fire Crystal level every 5 raw levels: 35 = FC1, 80 = FC10, 42 = FC2 + 2 segments. */
export function formatFurnace(level: number | null): string {
  if (level === null || !Number.isInteger(level) || level < 1) return '?';
  if (level <= 30) return `F${level}`;
  const fc = Math.floor((level - 30) / 5);
  const segments = (level - 30) % 5;
  const base = fc === 0 ? 'F30' : `FC${fc}`;
  return segments === 0 ? base : `${base} (${segments}/5 to FC${fc + 1})`;
}

/** "[ABC] Nick", cut to Discord's 32 characters without splitting a surrogate pair. */
export function discordNickname(tag: string, nickname: string): string {
  const full = `[${tag}] ${nickname.trim()}`;
  let out = '';
  for (const ch of full) {
    if (out.length + ch.length > NICKNAME_MAX) break;
    out += ch;
  }
  return out.trimEnd();
}

/** When a rejected user may ask again, or null if they already can. */
export function retryAfter(rejectedAt: Date | null, now: Date): Date | null {
  if (!rejectedAt) return null;
  const until = new Date(rejectedAt.getTime() + REJECT_COOLDOWN_MS);
  return until > now ? until : null;
}

export function sameTag(ingame: string | null, tag: string): boolean {
  return (ingame ?? '').trim().toUpperCase() === tag.toUpperCase();
}

export interface FlagSubject {
  allianceTag: string;
  allianceKid: number;
  account: { dataSource: DataSource; kid: number | null; ingameAllianceTag: string | null };
  previouslyApproved: boolean;
  /** A person without Discord, who joined from the portal. */
  portal: boolean;
}

/** Warnings for the staff on a registration card. */
export function reviewFlags(x: FlagSubject): string[] {
  const flags: string[] = [];
  if (x.portal) flags.push(s.flagPortal);
  if (x.account.dataSource === 'whiteoutstats' && !sameTag(x.account.ingameAllianceTag, x.allianceTag)) {
    flags.push(s.flagOtherAlliance(x.account.ingameAllianceTag));
  }
  if (x.account.kid !== null && x.account.kid !== x.allianceKid) {
    flags.push(s.flagOtherState(x.account.kid, x.allianceKid));
  }
  if (x.account.dataSource === 'manual') flags.push(s.flagManual);
  if (x.previouslyApproved) flags.push(s.flagReturning);
  return flags;
}

/** Approved once (now coming back): the flag of the review card and of the panel's preview (`returning`). */
export function wasApprovedBefore(
  row: { previouslyApproved: boolean; approvedAt: Date | null } | null,
): boolean {
  return row !== null && (row.previouslyApproved || row.approvedAt !== null);
}
