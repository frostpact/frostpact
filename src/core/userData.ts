import type { IdentityId } from './identity/types.ts';
import type { Logger } from './logger.ts';

/** Deletes what one module keeps about a user. */
export type UserDataEraser = (identityId: IdentityId) => Promise<void>;

/**
 * When a user deletes their registration (/unregister, Delete my data) the members module runs the erasers the
 * other modules registered here, before deleting the registration, so it does not depend on them. An eraser
 * that throws is logged and the next one still runs; the caller gets the failed modules and can keep the
 * registration.
 */
export class UserDataRegistry {
  private readonly erasers = new Map<string, UserDataEraser>();

  onErase(module: string, eraser: UserDataEraser): void {
    if (this.erasers.has(module)) throw new Error(`Duplicate user data eraser: ${module}`);
    this.erasers.set(module, eraser);
  }

  /** Runs every eraser in the order they were registered; returns the modules whose eraser threw. */
  async erase(identityId: IdentityId, logger: Logger): Promise<string[]> {
    const failed: string[] = [];
    for (const [module, eraser] of this.erasers) {
      try {
        await eraser(identityId);
      } catch (err) {
        logger.warn({ err, module }, 'could not erase user data');
        failed.push(module);
      }
    }
    return failed;
  }
}
