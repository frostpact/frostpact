import { Hono } from 'hono';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { LiveBus, type ChatLiveEvent, type LiveEvent } from '../../../../src/core/live.ts';
import { apiErrorHandler } from '../../../../src/core/web/errors.ts';
import {
  SseHub,
  type SseHubOptions,
  type StreamFeed,
  type SseMessage,
} from '../../../../src/core/web/sse.ts';

const logger = pino({ level: 'silent' });
const groupsOf = (e: LiveEvent) =>
  e.kind !== 'audit'
    ? []
    : e.action.startsWith('member.')
      ? ['members', 'overview']
      : e.action === 'quiet'
        ? []
        : ['activity'];

function setup(opts: Partial<SseHubOptions> = {}, alive: () => boolean = () => true) {
  const live = new LiveBus(logger);
  const hub = new SseHub({ live, logger, groupsOf, batchMs: 20, ...opts });
  const app = new Hono();
  app.onError(apiErrorHandler(logger, { permissionMessages: [], plain: (t) => t }));
  app.get('/stream/:session', (c) => hub.open(c, c.req.param('session'), async () => alive()));
  return { live, hub, app };
}

/** The text of a stream until `until` matches or the stream ends. */
async function read(res: Response, until: RegExp): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const decoder = new TextDecoder();
  let text = '';
  while (!until.test(text)) {
    const { done, value } = await reader.read();
    if (done) return `${text}<end>`;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text;
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('SseHub', () => {
  it('starts with retry, then sends the groups of the events at most once per batch', async () => {
    const { live, app, hub } = setup();
    const res = await app.request('/stream/s1');
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    expect(res.headers.get('X-Accel-Buffering')).toBe('no');
    expect(await read(res, /retry: 5000\n\n/)).toBe('retry: 5000\n\n');
    live.publish({ kind: 'audit', action: 'member.rank', allianceId: null });
    live.publish({ kind: 'audit', action: 'quiet', allianceId: null });
    live.publish({ kind: 'audit', action: 'event.edit', allianceId: null });
    expect(await read(res, /\n\n/)).toBe(
      'event: invalidate\ndata: {"groups":["activity","members","overview"]}\n\n',
    );
    await hub.closeAll();
    expect(await read(res, /never/)).toBe('<end>');
    expect(hub.size()).toBe(0);
    expect(live.size()).toBe(0);
  });

  it('knows which sessions have a stream open', async () => {
    const { app, hub } = setup();
    expect(hub.hasStream('s1')).toBe(false);
    const res = await app.request('/stream/s1');
    await read(res, /retry/);
    expect(hub.hasStream('s1')).toBe(true);
    expect(hub.hasStream('s2')).toBe(false);
    await hub.closeAll();
    expect(hub.hasStream('s1')).toBe(false);
  });

  it('sends nothing for an event without groups', async () => {
    const { live, app, hub } = setup();
    const res = await app.request('/stream/s1');
    await read(res, /retry/);
    live.publish({ kind: 'audit', action: 'quiet', allianceId: null });
    await tick(60);
    await hub.closeAll();
    expect(await read(res, /never/)).toBe('<end>');
  });

  it('pings so that proxies keep the stream open', async () => {
    const { app, hub } = setup({ pingMs: 20 });
    const res = await app.request('/stream/s1');
    expect(await read(res, /: ping\n\n/)).toContain(': ping\n\n');
    await hub.closeAll();
  });

  it('tells a tab signed_out and closes when the session check fails', async () => {
    let alive = true;
    const { app, hub } = setup({ recheckMs: 20 }, () => alive);
    const res = await app.request('/stream/s1');
    await read(res, /retry/);
    alive = false;
    expect(await read(res, /never/)).toBe('event: signed_out\ndata: {}\n\n<end>');
    expect(hub.size()).toBe(0);
  });

  it('refuses a 4th stream of a session, a stream over the total and too many opens', async () => {
    const message = 'Too many panel tabs are open. Close one and reload the page.';
    const perSession = setup();
    for (let i = 0; i < 3; i++) expect((await perSession.app.request('/stream/s1')).status).toBe(200);
    const fourth = await perSession.app.request('/stream/s1');
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ error: { code: 'rate_limited', message } });
    expect((await perSession.app.request('/stream/s2')).status).toBe(200);
    await perSession.hub.closeAll();

    const total = setup({ total: 2 });
    await total.app.request('/stream/a');
    await total.app.request('/stream/b');
    expect((await total.app.request('/stream/c')).status).toBe(429);
    await total.hub.closeAll();

    const opens = setup({ opensPerMinute: 2 });
    for (let i = 0; i < 2; i++) {
      await opens.app.request('/stream/s1');
      await opens.hub.closeAll();
    }
    expect((await opens.app.request('/stream/s1')).status).toBe(429);
  });

  describe('feed', () => {
    const chat = (n: number): ChatLiveEvent => ({
      kind: 'chat',
      type: 'message',
      channelId: 'c1',
      messageId: n,
      onlyFor: null,
    });
    const msg = (n: number, withId = true): SseMessage => ({
      event: 'chat.message',
      data: String(n),
      ...(withId && { id: String(n) }),
    });
    const withFeed = (feed: StreamFeed, opts: Partial<SseHubOptions> = {}) => {
      const s = setup(opts);
      s.app.get('/feed/:session', (c) => s.hub.open(c, c.req.param('session'), async () => true, feed));
      return s;
    };

    it('writes the direct messages at once, in the order of the events even if the first one is slow', async () => {
      const gate = Promise.withResolvers<void>();
      const { live, app, hub } = withFeed({
        direct: async (e) => {
          if (e.kind === 'chat' && e.messageId === 1) await gate.promise;
          return e.kind === 'chat' ? [msg(e.messageId)] : [];
        },
      });
      const res = await app.request('/feed/s1');
      await read(res, /retry/);
      live.publish(chat(1));
      live.publish(chat(2));
      await tick(30);
      gate.resolve();
      const text = await read(res, /data: 2\nid: 2\n\n/);
      expect(text.indexOf('data: 1')).toBeLessThan(text.indexOf('data: 2'));
      expect(text).toBe('event: chat.message\ndata: 1\nid: 1\n\nevent: chat.message\ndata: 2\nid: 2\n\n');
      await hub.closeAll();
    });

    it('writes the replay first and does not repeat a live event the replay had', async () => {
      const gate = Promise.withResolvers<void>();
      const { live, app, hub } = withFeed({
        replay: async () => {
          await gate.promise;
          return [msg(5), msg(6)];
        },
        direct: (e) => (e.kind === 'chat' ? [msg(e.messageId)] : []),
      });
      const res = await app.request('/feed/s1');
      await read(res, /retry/);
      live.publish(chat(6));
      live.publish(chat(7));
      gate.resolve();
      const text = await read(res, /data: 7\nid: 7\n\n/);
      expect(text.match(/data: \d/g)).toEqual(['data: 5', 'data: 6', 'data: 7']);
      await hub.closeAll();
    });

    it('logs a direct that throws and goes on', async () => {
      let n = 0;
      const { live, app, hub } = withFeed({
        direct: () => {
          if (n++ === 0) throw new Error('boom');
          return [msg(2)];
        },
      });
      const res = await app.request('/feed/s1');
      await read(res, /retry/);
      live.publish(chat(1));
      live.publish(chat(2));
      expect(await read(res, /data: 2\nid: 2\n\n/)).toBe('event: chat.message\ndata: 2\nid: 2\n\n');
      await hub.closeAll();
    });

    it('does not count against the queue the events a stream does not accept', async () => {
      const never = new Promise<SseMessage[]>(() => {});
      const { live, app, hub } = withFeed(
        { accepts: (e) => e.kind === 'chat' && e.channelId === 'mine', direct: () => never },
        { maxQueued: 100 },
      );
      const res = await app.request('/feed/s1');
      await read(res, /retry/);
      for (let i = 1; i <= 150; i++) live.publish({ ...chat(i), kind: 'chat', channelId: 'hidden' });
      await tick(20);
      expect(hub.size()).toBe(1);
      // The same number of events the stream accepts, to a client that does not read: it is closed.
      for (let i = 1; i <= 150; i++) live.publish({ ...chat(i), kind: 'chat', channelId: 'mine' });
      await tick(20);
      expect(hub.size()).toBe(0);
    });

    it('keeps the ids of the replay for the whole life of the stream', async () => {
      const { live, app, hub } = withFeed({
        replay: async () => [msg(5)],
        direct: (e) => (e.kind === 'chat' ? [msg(e.messageId)] : []),
      });
      const res = await app.request('/feed/s1');
      await read(res, /data: 5\nid: 5\n\n/);
      await tick(20);
      live.publish(chat(5));
      live.publish(chat(8));
      const text = await read(res, /data: 8\nid: 8\n\n/);
      expect(text).toBe('event: chat.message\ndata: 8\nid: 8\n\n');
      await hub.closeAll();
    });

    it('does not wait for a client that does not read when it closes', async () => {
      const { live, app, hub } = withFeed(
        { direct: (e) => (e.kind === 'chat' ? [{ ...msg(e.messageId), data: 'x'.repeat(1000) }] : []) },
        { closeMs: 50, batchMs: 5 },
      );
      await app.request('/feed/s1');
      for (let i = 1; i <= 5; i++) {
        live.publish(chat(i));
        live.publish({ kind: 'audit', action: `a${i}`, allianceId: null });
        await tick(10);
      }
      const done = await Promise.race([
        hub.closeAll().then(() => 'closed'),
        tick(1000).then(() => 'pending'),
      ]);
      expect(done).toBe('closed');
      expect(hub.size()).toBe(0);
      expect(live.size()).toBe(0);
    });

    describe('an accepts that decides with a promise', () => {
      const direct: StreamFeed['direct'] = (e) => (e.kind === 'chat' ? [msg(e.messageId)] : []);
      const lines = () => {
        const out: string[] = [];
        const sink = pino({ level: 'warn' }, { write: (line: string) => void out.push(line) });
        return { out, sink };
      };

      it('keeps the order of the events: a synchronous true after a slow decision waits for it', async () => {
        const gate = Promise.withResolvers<boolean>();
        const { live, app, hub } = withFeed({
          accepts: (e) => (e.kind === 'chat' && e.messageId === 1 ? gate.promise : true),
          direct,
        });
        const res = await app.request('/feed/s1');
        await read(res, /retry/);
        live.publish(chat(1));
        live.publish(chat(2));
        live.publish(chat(3));
        await tick(30);
        gate.resolve(true);
        const text = await read(res, /data: 3\nid: 3\n\n/);
        expect(text.match(/data: \d/g)).toEqual(['data: 1', 'data: 2', 'data: 3']);
        await hub.closeAll();
      });

      it('drops an event the promise rejects and still sends the next one', async () => {
        const { live, app, hub } = withFeed({
          accepts: (e) => (e.kind === 'chat' && e.messageId === 1 ? Promise.resolve(false) : true),
          direct,
        });
        const res = await app.request('/feed/s1');
        await read(res, /retry/);
        live.publish(chat(1));
        live.publish(chat(2));
        expect(await read(res, /data: 2\nid: 2\n\n/)).toBe('event: chat.message\ndata: 2\nid: 2\n\n');
        await hub.closeAll();
      });

      it('treats a promise that rejects as no, with a warning, and the stream stays open', async () => {
        const { out, sink } = lines();
        const { live, app, hub } = withFeed(
          {
            accepts: (e) =>
              e.kind === 'chat' && e.messageId === 1 ? Promise.reject(new Error('view')) : true,
            direct,
          },
          { logger: sink },
        );
        const res = await app.request('/feed/s1');
        await read(res, /retry/);
        live.publish(chat(1));
        live.publish(chat(2));
        expect(await read(res, /data: 2\nid: 2\n\n/)).toBe('event: chat.message\ndata: 2\nid: 2\n\n');
        expect(out.filter((l) => l.includes('stream accepts failed'))).toHaveLength(1);
        expect(hub.size()).toBe(1);
        await hub.closeAll();
      });

      it('writes nothing for a decision that settles after the stream was closed', async () => {
        const gate = Promise.withResolvers<boolean>();
        let called = 0;
        const { live, app, hub } = withFeed({
          accepts: () => gate.promise,
          direct: (e) => {
            called++;
            return direct(e);
          },
        });
        const res = await app.request('/feed/s1');
        await read(res, /retry/);
        live.publish(chat(1));
        await hub.closeAll();
        gate.resolve(true);
        await tick(30);
        expect(called).toBe(0);
        expect(await read(res, /never/)).toBe('<end>');
      });

      it('sends the replay first and once, with the live events decided by a promise held behind it', async () => {
        const gate = Promise.withResolvers<void>();
        const { live, app, hub } = withFeed({
          accepts: async () => true,
          replay: async () => {
            await gate.promise;
            return [msg(5), msg(6)];
          },
          direct,
        });
        const res = await app.request('/feed/s1');
        await read(res, /retry/);
        live.publish(chat(6));
        live.publish(chat(7));
        await tick(20);
        gate.resolve();
        const text = await read(res, /data: 7\nid: 7\n\n/);
        expect(text.match(/data: \d/g)).toEqual(['data: 5', 'data: 6', 'data: 7']);
        await hub.closeAll();
      });

      it('lets a synchronous false out at once while a decision is pending, so nothing waits in the chain', async () => {
        const gate = Promise.withResolvers<boolean>();
        let direct1 = 0;
        const { live, app, hub } = withFeed({
          accepts: (e) =>
            e.kind === 'chat' && e.messageId === 1 ? gate.promise : e.kind === 'chat' && e.messageId > 1000,
          direct: (e) => {
            direct1++;
            return e.kind === 'chat' ? [msg(e.messageId)] : [];
          },
        });
        const res = await app.request('/feed/s1');
        await read(res, /retry/);
        live.publish(chat(1));
        for (let i = 2; i <= 500; i++) live.publish(chat(i));
        // Nothing is decided yet and the rejected ones are already gone: only the accepted one waits behind the first.
        live.publish(chat(1001));
        await tick(20);
        expect(direct1).toBe(0);
        gate.resolve(true);
        const text = await read(res, /data: 1001\nid: 1001\n\n/);
        expect(text.match(/data: \d+/g)).toEqual(['data: 1', 'data: 1001']);
        await hub.closeAll();
      });
    });

    it('closes a stream whose client does not keep up instead of queueing without limit', async () => {
      const never = new Promise<SseMessage[]>(() => {});
      const { live, app, hub } = withFeed({ direct: () => never }, { maxQueued: 3 });
      const res = await app.request('/feed/s1');
      await read(res, /retry/);
      for (let i = 1; i <= 10; i++) live.publish(chat(i));
      await tick(20);
      expect(hub.size()).toBe(0);
      expect(live.size()).toBe(0);
      expect(await read(res, /never/)).toBe('<end>');
    });
  });
});
