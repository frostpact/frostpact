import type { IdentityId } from './identity/types.ts';
import type { Logger } from './logger.ts';

/** What a module does when some of a user's game accounts start taking gift codes. */
export type GiftcodesOnListener = (identityId: IdentityId) => Promise<void>;

/**
 * What happens to the game accounts of a user, announced by the members module to the modules that care, so it
 * does not depend on them (like UserDataRegistry). "Gift codes on": some accounts of the user may have just started
 * taking gift codes (the approval, a farm added with gift codes on, /account giftcodes on, the Turn on button). A
 * listener that throws is logged and the next one still runs: the member's action never fails because of it.
 */
export class AccountEvents {
  private readonly giftcodesOnListeners = new Map<string, GiftcodesOnListener>();

  onGiftcodesOn(module: string, listener: GiftcodesOnListener): void {
    if (this.giftcodesOnListeners.has(module)) throw new Error(`Duplicate account event listener: ${module}`);
    this.giftcodesOnListeners.set(module, listener);
  }

  /** Runs every listener in the order they were registered. Never throws. */
  async giftcodesOn(identityId: IdentityId, logger: Logger): Promise<void> {
    for (const [module, listener] of this.giftcodesOnListeners) {
      try {
        await listener(identityId);
      } catch (err) {
        logger.warn({ err, module, identityId }, 'an account event listener failed');
      }
    }
  }
}
