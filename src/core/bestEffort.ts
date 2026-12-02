import type { Logger } from './logger.ts';

/** Runs a side effect that must not fail the whole action. False when it threw or answered false. */
export async function bestEffort(logger: Logger, what: string, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    return (await fn()) !== false;
  } catch (err) {
    logger.warn({ err }, `${what} failed`);
    return false;
  }
}

/** Like bestEffort, for a step that gives a value: undefined when it threw. */
export async function bestEffortValue<T>(
  logger: Logger,
  what: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    logger.warn({ err }, `${what} failed`);
    return undefined;
  }
}
