// The numbers of the gift code module. No imports: rules.ts and the texts in strings.ts both read them,
// and rules.ts imports strings.ts.

/** Requests per account and code, and checks of a new code on the canary. */
export const MAX_ATTEMPTS = 3;
/** Unknown answers in a row before the queue pauses itself. */
export const UNKNOWN_LIMIT = 10;
/** Codes shown by /profile. */
export const PROFILE_CODES = 5;
/** The automatic source is read this often. */
export const POLL_EVERY_MIN = 20;
/** Failed reads in a row before #bot-log hears about it (a service down for more than 15 minutes). */
export const SOURCE_DOWN_AFTER = 2;
/** How long the source has not answered when #bot-log hears about it: the first failed read, then the next ones. */
export const SOURCE_DOWN_MIN = (SOURCE_DOWN_AFTER - 1) * POLL_EVERY_MIN;
/** New codes one read of the source adds at most; the others come at the next reads. */
export const MAX_NEW_CODES_PER_POLL = 10;
