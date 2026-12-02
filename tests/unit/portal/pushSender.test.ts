import { generateRequestDetails, generateVAPIDKeys, WebPushError, type sendNotification } from 'web-push';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import type { Logger } from '../../../src/core/logger.ts';
import type { PortalPush } from '../../../src/modules/portal/api/types.ts';
import {
  isPushEndpoint,
  portalPushSender,
  WebPushSender,
  type PushSendOptions,
  type PushTarget,
} from '../../../src/modules/portal/push/sender.ts';
import { browserKeys, decryptPush } from '../../fixtures/webPush.ts';

type Post = typeof sendNotification;

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc-secret-token';
const vapidKeys = generateVAPIDKeys();
const vapid = { subject: 'https://portal.example.org', ...vapidKeys };
const push: PortalPush = {
  type: 'event',
  title: 'Bear Trap',
  body: 'Starts in 10 minutes',
  url: '/portal/events?o=7',
};
const opts: PushSendOptions = { ttlSeconds: 600, urgency: 'high', topic: 'occ-7' };

function recordingLogger() {
  const calls: unknown[][] = [];
  const record = (...args: unknown[]) => void calls.push(args);
  const logger = {
    warn: record,
    info: record,
    error: record,
    debug: record,
    trace: record,
    fatal: record,
  } as unknown as Logger;
  return { logger, calls };
}

function target(): PushTarget & { keys: ReturnType<typeof browserKeys> } {
  const keys = browserKeys();
  return { endpoint: ENDPOINT, p256dh: keys.p256dh, auth: keys.authText, keys };
}

function failing(err: unknown): Post {
  return (() => Promise.reject(err)) as unknown as Post;
}

describe('isPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/x',
    'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/Qx',
    'https://wns2-db5p.notify.windows.com/w/?token=x',
  ])('accepts %s', (url) => {
    expect(isPushEndpoint(url)).toBe(true);
  });
  it.each([
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://u:p@fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.test/x',
    'https://evilfcm.googleapis.com/x',
    'https://notify.windows.com/x',
    'https://localhost/x',
    'https://10.0.0.1/x',
    'not a url',
  ])('refuses %s', (url) => {
    expect(isPushEndpoint(url)).toBe(false);
  });
});

describe('WebPushSender', () => {
  it('posts the JSON payload with the VAPID details, TTL, urgency, topic and a timeout', async () => {
    const calls: Parameters<Post>[] = [];
    const post: Post = (...args) => {
      calls.push(args);
      return Promise.resolve({ statusCode: 201, body: '', headers: {} });
    };
    const log = recordingLogger();
    const sender = new WebPushSender(vapid, log.logger, { post });
    const t = target();
    expect(await sender.send(t, push, opts)).toBe('ok');
    expect(calls).toEqual([
      [
        { endpoint: ENDPOINT, keys: { p256dh: t.p256dh, auth: t.auth } },
        JSON.stringify(push),
        {
          vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
          TTL: 600,
          urgency: 'high',
          topic: 'occ-7',
          timeout: 10000,
        },
      ],
    ]);
    await sender.send(t, push, { ttlSeconds: 60, urgency: 'normal' });
    expect(calls[1]?.[2]).not.toHaveProperty('topic');
    expect(log.calls).toEqual([]);
  });

  const status = (code: number) => new WebPushError('x', code, {}, '', ENDPOINT);
  it.each([
    [410, 'gone'],
    [404, 'gone'],
    [400, 'failed'],
    [403, 'failed'],
    [413, 'failed'],
    [429, 'transient'],
    [500, 'transient'],
    [503, 'transient'],
    [401, 'transient'],
  ])('maps a %i answer to %s', async (code, outcome) => {
    const { logger, calls } = recordingLogger();
    const sender = new WebPushSender(vapid, logger, { post: failing(status(code)) });
    expect(await sender.send(target(), push, opts)).toBe(outcome);
    expect(calls).toEqual([]);
  });

  it('treats a network error and a socket timeout as transient, without a warning', async () => {
    const net = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    for (const err of [net, new Error('Socket timeout')]) {
      const { logger, calls } = recordingLogger();
      const sender = new WebPushSender(vapid, logger, { post: failing(err) });
      expect(await sender.send(target(), push, opts)).toBe('transient');
      expect(calls).toEqual([]);
    }
  });

  it('does not mistake the internal errors of Node for the network', async () => {
    const cases: [string, string, number][] = [
      ['ERR_INVALID_URL', 'error', 1],
      ['ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY', 'failed', 0],
      ['ERR_TLS_CERT_ALTNAME_INVALID', 'transient', 0],
      ['DEPTH_ZERO_SELF_SIGNED_CERT', 'transient', 0],
    ];
    for (const [code, outcome, warns] of cases) {
      const { logger, calls } = recordingLogger();
      const err = Object.assign(new Error(`boom ${ENDPOINT}`), { code });
      const sender = new WebPushSender(vapid, logger, { post: failing(err) });
      expect(await sender.send(target(), push, opts), code).toBe(outcome);
      expect(calls, code).toHaveLength(warns);
      expect(JSON.stringify(calls)).not.toContain('abc-secret-token');
    }
  });

  it('keeps the private key out of inspect and JSON', () => {
    const sender = new WebPushSender(vapid, recordingLogger().logger);
    expect(inspect(sender, { showHidden: true, depth: 5 })).not.toContain(vapid.privateKey);
    expect(JSON.stringify(sender)).not.toContain(vapid.privateKey);
  });

  it('sends only the four fields of the payload', async () => {
    const seen: unknown[] = [];
    const post: Post = (_s, payload) => {
      seen.push(payload);
      return Promise.resolve({ statusCode: 201, body: '', headers: {} });
    };
    const extra = { ...push, secret: 'x' } as PortalPush;
    await new WebPushSender(vapid, recordingLogger().logger, { post }).send(target(), extra, opts);
    expect(seen).toEqual([JSON.stringify(push)]);
  });

  describe('the cap', () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => void unhandled.push(reason);
    afterEach(() => {
      process.off('unhandledRejection', listener);
      unhandled.length = 0;
    });

    it('gives up on a send that never answers: transient after the cap, and a late rejection is not unhandled', async () => {
      process.on('unhandledRejection', listener);
      let rejectLate: (e: Error) => void = () => undefined;
      const post = (() =>
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        })) as unknown as Post;
      const { logger, calls } = recordingLogger();
      const sender = new WebPushSender(vapid, logger, { post, timeoutMs: 20 });
      const started = Date.now();
      expect(await sender.send(target(), push, opts)).toBe('transient');
      expect(Date.now() - started).toBeLessThan(1000);
      expect(calls).toEqual([]);
      rejectLate(new Error('late'));
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    });
  });

  it('logs an unexpected error once, with the host only', async () => {
    const t = target();
    const { logger, calls } = recordingLogger();
    const post = failing(new Error(`Vapid private key should be 32 bytes long (${ENDPOINT})`));
    const sender = new WebPushSender(vapid, logger, { post });
    expect(await sender.send(t, push, opts)).toBe('error');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toMatchObject({ host: 'fcm.googleapis.com' });
    const logged = JSON.stringify(calls);
    for (const secret of [ENDPOINT, 'abc-secret-token', vapid.privateKey, t.p256dh, t.auth]) {
      expect(logged).not.toContain(secret);
    }
    // The other outcomes log nothing at all.
    const quiet = recordingLogger();
    await new WebPushSender(vapid, quiet.logger, {
      post: failing(new WebPushError(`bad ${ENDPOINT}`, 400, {}, '', ENDPOINT)),
    }).send(t, push, opts);
    expect(quiet.calls).toEqual([]);
  });

  it('encrypts for the browser: headers and a payload only the browser can read', () => {
    const t = target();
    const details = generateRequestDetails(
      { endpoint: ENDPOINT, keys: { p256dh: t.p256dh, auth: t.auth } },
      JSON.stringify(push),
      {
        vapidDetails: vapid,
        TTL: 600,
        urgency: 'high',
        topic: 'occ-7',
        timeout: 10000,
      },
    );
    expect(details.headers).toMatchObject({
      TTL: 600,
      Urgency: 'high',
      Topic: 'occ-7',
      'Content-Encoding': 'aes128gcm',
    });
    expect(String(details.headers.Authorization)).toMatch(/^vapid t=/);
    const body = details.body as Buffer;
    expect(JSON.parse(decryptPush(body, t.keys))).toEqual(push);
    expect(body.toString('utf8')).not.toContain('Bear Trap');
  });
});

describe('portalPushSender', () => {
  const { logger } = recordingLogger();
  it('is off without keys or without an https public URL', () => {
    expect(portalPushSender(null, 'https://portal.example.org', logger)).toBeNull();
    expect(portalPushSender(vapidKeys, 'http://localhost:5173', logger)).toBeNull();
  });
  it('is a WebPushSender with the keys and an https public URL', () => {
    expect(portalPushSender(vapidKeys, 'https://portal.example.org', logger)).toBeInstanceOf(WebPushSender);
  });
});
