import { randomBytes } from 'node:crypto';
import type { ErrorKey } from './errorKeys.ts';

/** For the portal: the key of its text and the values of the placeholders (an ISO date, a number). */
export interface ErrorDetail {
  key: ErrorKey;
  params?: Record<string, string | number>;
}

/** An error whose message is safe to show to the Discord user as-is. */
export class UserFacingError extends Error {
  readonly detail: ErrorDetail | undefined;

  constructor(message: string, detail?: ErrorDetail) {
    super(message);
    this.name = 'UserFacingError';
    this.detail = detail;
  }
}

export function newErrorRef(): string {
  return randomBytes(3).toString('hex');
}
