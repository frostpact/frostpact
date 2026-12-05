import { ApiError } from '../../../core/web/errors.ts';
import { portalStrings } from '../strings.ts';

/** The seconds a person still waits after `last` with a slow mode of `seconds`, rounded up; 0: none. */
export function slowmodeWait(last: Date | null, seconds: number, now: Date): number {
  if (last === null || seconds <= 0) return 0;
  const left = last.getTime() + seconds * 1000 - now.getTime();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

/** 429 `slowmode`, with the seconds for the text of the portal and the Retry-After header. */
export function slowmodeError(seconds: number): ApiError {
  return new ApiError(429, 'slowmode', portalStrings.slowmode(seconds), {
    params: { seconds },
    retryAfter: seconds,
  });
}
