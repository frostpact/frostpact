import { UserFacingError } from '../../core/errors.ts';
import { structureStrings } from './strings.ts';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
export const MIN_TEMP_MS = HOUR_MS;
export const MAX_TEMP_MS = 30 * DAY_MS;

export function parseDuration(input: string): number {
  const match = /^\s*(\d{1,3})\s*([hd])\s*$/i.exec(input);
  if (!match) throw new UserFacingError(structureStrings.invalidDuration);
  const amount = Number(match[1]);
  const ms = match[2]?.toLowerCase() === 'h' ? amount * HOUR_MS : amount * DAY_MS;
  if (ms < MIN_TEMP_MS || ms > MAX_TEMP_MS) throw new UserFacingError(structureStrings.invalidDuration);
  return ms;
}

export function warningAt(now: Date, expiresAt: Date): Date {
  const remaining = expiresAt.getTime() - now.getTime();
  return new Date(expiresAt.getTime() - Math.min(DAY_MS, remaining / 2));
}

export function extendExpiry(current: Date, days: number, now: Date): Date {
  return new Date(Math.min(current.getTime() + days * DAY_MS, now.getTime() + MAX_TEMP_MS));
}

export function unix(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}
