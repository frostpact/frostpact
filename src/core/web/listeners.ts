import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import type { Hono } from 'hono';
import type { Logger } from '../logger.ts';

/** Receiving a request (headers and body): an SSE response is not affected once the request is in. */
export const REQUEST_TIMEOUT_MS = 30_000;
/**
 * cloudflared keeps an idle connection to the origin for up to 90 s (its default `keepAliveTimeout`) and reuses it:
 * if Node closed it first (Node's default is 5 s), a request sent on it while Node closes it can fail, which the
 * browser would see as a 502. So Node keeps idle connections 100 s, longer than cloudflared.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 100_000;
/**
 * Receiving the headers of a request. The idle time of a kept-alive connection does not count, and it must stay
 * within REQUEST_TIMEOUT_MS: Node refuses a larger value when the server is created (a larger value set afterwards
 * would silently swap the two limits).
 */
export const HEADERS_TIMEOUT_MS = 10_000;
/** On stop, open connections get this long before they are cut. */
export const CLOSE_GRACE_MS = 5_000;

export interface ListenerTimeouts {
  requestTimeoutMs: number;
  headersTimeoutMs: number;
  keepAliveTimeoutMs: number;
  closeGraceMs: number;
}

interface Registration {
  name: string;
  port: number;
  // Hono<any>: each area has its own variables; the listener only needs fetch.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any>;
  beforeClose: () => Promise<void>;
}

/**
 * The web listeners of the modules: one port each, registered in register(), started by
 * app.ts after Discord is ready, stopped before the webhook server.
 */
export class WebListeners {
  private readonly logger: Logger;
  private readonly timeouts: ListenerTimeouts;
  private readonly registrations: Registration[] = [];
  private readonly servers: { name: string; server: Server; beforeClose: () => Promise<void> }[] = [];

  /** The timeouts are options for the tests only; the bot uses the constants above. */
  constructor(logger: Logger, timeouts: Partial<ListenerTimeouts> = {}) {
    this.logger = logger;
    this.timeouts = {
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
      headersTimeoutMs: HEADERS_TIMEOUT_MS,
      keepAliveTimeoutMs: KEEP_ALIVE_TIMEOUT_MS,
      closeGraceMs: CLOSE_GRACE_MS,
      ...timeouts,
    };
  }

  /** `beforeClose` runs first on stop (e.g. ending the SSE streams, so close() does not wait for them). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  add(name: string, port: number, app: Hono<any>, beforeClose: () => Promise<void> = async () => {}): void {
    if (this.registrations.some((r) => r.name === name))
      throw new Error(`web listener ${name} registered twice`);
    if (this.registrations.some((r) => r.port === port))
      throw new Error(`port ${port} already used by a web listener`);
    this.registrations.push({ name, port, app, beforeClose });
  }

  names(): string[] {
    return this.registrations.map((r) => r.name);
  }

  /** Starts every listener; a busy port stops the start with a clear error. Resolves with the bound ports. */
  async start(host = '0.0.0.0'): Promise<Record<string, number>> {
    const ports: Record<string, number> = {};
    for (const r of this.registrations) {
      // The bot's own Request and Response stay the ones of Node: discord.js and fetch share the process.
      // The timeouts go to the constructor, which checks them (headers within the request timeout).
      const server = createAdaptorServer({
        fetch: r.app.fetch,
        overrideGlobalObjects: false,
        serverOptions: {
          requestTimeout: this.timeouts.requestTimeoutMs,
          headersTimeout: this.timeouts.headersTimeoutMs,
          keepAliveTimeout: this.timeouts.keepAliveTimeoutMs,
        },
      }) as Server;
      ports[r.name] = await new Promise<number>((resolve, reject) => {
        const failed = (err: Error) =>
          reject(new Error(`web listener ${r.name} could not listen on ${r.port}`, { cause: err }));
        server.once('error', failed);
        server.listen(r.port, host, () => {
          server.off('error', failed);
          server.on('error', (err) => this.logger.error({ err, listener: r.name }, 'web listener error'));
          resolve((server.address() as AddressInfo).port);
        });
      });
      this.servers.push({ name: r.name, server, beforeClose: r.beforeClose });
      this.logger.info({ listener: r.name, port: ports[r.name] }, `${r.name} listening`);
    }
    return ports;
  }

  async stop(): Promise<void> {
    const servers = this.servers.splice(0);
    await Promise.all(
      servers.map(async ({ name, server, beforeClose }) => {
        await beforeClose().catch((err: unknown) =>
          this.logger.warn({ err, listener: name }, 'web listener close hook failed'),
        );
        const cut = setTimeout(() => server.closeAllConnections(), this.timeouts.closeGraceMs);
        cut.unref();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        clearTimeout(cut);
      }),
    );
  }
}
