import type { PortalPush } from '../../src/modules/portal/api/types.ts';
import type {
  PushOutcome,
  PushSender,
  PushSendOptions,
  PushTarget,
} from '../../src/modules/portal/push/sender.ts';

/** A public key of the right shape (65 bytes, 0x04 first): the push route gives it, nothing checks it against a private one. */
export const FAKE_VAPID_PUBLIC_KEY = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString(
  'base64url',
);

/** The push services of the tests: every push is kept; `outcomes` decides the next answers of an endpoint. */
export class FakePushSender implements PushSender {
  readonly sent: { endpoint: string; payload: PortalPush; opts: PushSendOptions }[] = [];
  readonly outcomes = new Map<string, PushOutcome[]>();

  async send(target: PushTarget, payload: PortalPush, opts: PushSendOptions): Promise<PushOutcome> {
    this.sent.push({ endpoint: target.endpoint, payload, opts });
    return this.outcomes.get(target.endpoint)?.shift() ?? 'ok';
  }

  /** Back to nothing sent (the reset of the end-to-end server). */
  clear(): void {
    this.sent.length = 0;
    this.outcomes.clear();
  }
}
