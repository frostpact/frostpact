import { sendNotification, WebPushError } from 'web-push';
import type { Logger } from '../../../core/logger.ts';
import type { PortalPush } from '../api/types.ts';

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushSendOptions {
  /** Seconds a push service keeps a push for a phone that is off. */
  ttlSeconds: number;
  urgency: 'normal' | 'high';
  /** A newer push with the same topic replaces the one still waiting on the push service. */
  topic?: string;
}

/**
 * What became of one push: ok; gone (404, 410: the subscription is over); failed (400, 403, 413: a refusal
 * that counts); transient (the network, the cap of 10 s, 429, 5xx and any other code: nothing counts, the next push tries
 * again); error (not an answer of a push service, a bug or a broken key: logged without the endpoint, nothing counts).
 */
export type PushOutcome = 'ok' | 'gone' | 'failed' | 'transient' | 'error';

export interface PushSender {
  send(target: PushTarget, payload: PortalPush, opts: PushSendOptions): Promise<PushOutcome>;
}

/** What a lock screen shows; the encrypted payload stays far under the 4 KB of the push services. */
export const PUSH_TITLE_MAX = 80;
export const PUSH_BODY_MAX = 160;
/** The cap of one send. The `timeout` of web-push only ends a socket that stays silent that long. */
export const PUSH_TIMEOUT_MS = 10_000;

/** The push services of the browsers: the bot never posts anywhere else. */
export const PUSH_HOSTS: readonly string[] = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
];
const PUSH_HOST_SUFFIX = '.notify.windows.com';

/** An endpoint the bot may post to: https, the default port, no credentials, a host of a push service. */
export function isPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '')
    return false;
  const host = url.hostname.toLowerCase();
  return (
    PUSH_HOSTS.includes(host) || (host.endsWith(PUSH_HOST_SUFFIX) && host.length > PUSH_HOST_SUFFIX.length)
  );
}

/** The send reached its cap of 10 s: transient. */
export class PushTimeoutError extends Error {
  constructor() {
    super('the push service did not answer in time');
    this.name = 'PushTimeoutError';
  }
}

/** The answers of a push service that count as a failure of the subscription. */
const COUNTED = new Set([400, 403, 413]);

/** Node's own errors (`ERR_*`) are not the network's, except the TLS ones; errno and certificate codes are. */
function isNetworkError(err: unknown): boolean {
  if (err instanceof PushTimeoutError) return true;
  if (!(err instanceof Error)) return false;
  if (err.message === 'Socket timeout') return true;
  const code = (err as { code?: unknown }).code;
  if (typeof code !== 'string') return false;
  return !code.startsWith('ERR_') || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_');
}

export function outcomeOf(err: unknown): PushOutcome {
  if (err instanceof WebPushError) {
    if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
    return COUNTED.has(err.statusCode) ? 'failed' : 'transient';
  }
  // The p256dh key of the subscription is not a point of the curve: the subscription is broken.
  if ((err as { code?: unknown } | null)?.code === 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY') return 'failed';
  return isNetworkError(err) ? 'transient' : 'error';
}

/** The host of an endpoint: the only part of it a log may show (the rest is the address of one browser). */
export function pushHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'invalid';
  }
}

/** Web Push with VAPID through web-push 4.0.0: the payload encrypted for the browser, one try, a cap of 10 s. */
export class WebPushSender implements PushSender {
  readonly #vapid: { subject: string; publicKey: string; privateKey: string };
  private readonly logger: Logger;
  private readonly post: typeof sendNotification;
  private readonly timeoutMs: number;

  constructor(
    vapid: { subject: string; publicKey: string; privateKey: string },
    logger: Logger,
    opts: { post?: typeof sendNotification; timeoutMs?: number } = {},
  ) {
    this.#vapid = vapid;
    this.logger = logger;
    this.post = opts.post ?? sendNotification;
    this.timeoutMs = opts.timeoutMs ?? PUSH_TIMEOUT_MS;
  }

  async send(target: PushTarget, payload: PortalPush, opts: PushSendOptions): Promise<PushOutcome> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const sending = this.post(
        { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
        JSON.stringify({ type: payload.type, title: payload.title, body: payload.body, url: payload.url }),
        {
          vapidDetails: this.#vapid,
          TTL: opts.ttlSeconds,
          urgency: opts.urgency,
          ...(opts.topic !== undefined && { topic: opts.topic }),
          timeout: this.timeoutMs,
        },
      );
      // A send that loses the race goes on until its socket ends; Promise.race keeps a handler on it (a test checks).
      const capped = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new PushTimeoutError()), this.timeoutMs);
      });
      await Promise.race([sending, capped]);
      return 'ok';
    } catch (err) {
      const outcome = outcomeOf(err);
      if (outcome === 'error') {
        // The host and what went wrong; never the endpoint nor a key.
        const message =
          err instanceof Error ? err.message.replaceAll(target.endpoint, '[endpoint]') : String(err);
        this.logger.warn(
          { host: pushHost(target.endpoint), error: message },
          'portal push: unexpected error',
        );
      }
      return outcome;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The sender of the bot: null without the VAPID keys, or with an http: PORTAL_PUBLIC_URL. */
export function portalPushSender(
  vapid: { publicKey: string; privateKey: string } | null,
  publicUrl: string,
  logger: Logger,
): WebPushSender | null {
  if (vapid === null || !publicUrl.startsWith('https://')) {
    logger.info('portal pushes off: no VAPID keys or PORTAL_PUBLIC_URL is not https');
    return null;
  }
  return new WebPushSender(
    { subject: publicUrl, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    logger,
  );
}
