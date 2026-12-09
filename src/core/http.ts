import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from './logger.ts';

/** Webhooks are small: Ko-fi sends a few hundred bytes. Anything bigger is refused before the route runs. */
export const MAX_BODY_BYTES = 16 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
/** On stop, open connections get this long before they are cut. */
const CLOSE_GRACE_MS = 5_000;

export interface HttpRequest {
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface HttpResponse {
  status: number;
  body?: string;
  /** Plain text when absent. */
  contentType?: string;
}

export type HttpHandler = (req: HttpRequest) => Promise<HttpResponse>;
export type HttpMethod = 'GET' | 'POST';

/**
 * The bot's HTTP entry: modules register routes, the server listens only when there is one.
 * It never logs a body, a query string or a header: webhooks carry secrets and personal data.
 */
export class HttpServer {
  private readonly logger: Logger;
  private readonly routes = new Map<string, Map<string, HttpHandler>>();
  private server: Server | null = null;

  constructor(logger: Logger) {
    this.logger = logger;
  }

  route(method: HttpMethod, path: string, handler: HttpHandler): void {
    const byMethod = this.routes.get(path) ?? new Map<string, HttpHandler>();
    if (byMethod.has(method)) throw new Error(`HTTP route ${method} ${path} registered twice`);
    byMethod.set(method, handler);
    this.routes.set(path, byMethod);
  }

  hasRoutes(): boolean {
    return this.routes.size > 0;
  }

  /** Starts listening and resolves with the bound port (port 0 picks a free one). */
  start(port: number, host = '0.0.0.0'): Promise<number> {
    if (this.server) throw new Error('HTTP server already started');
    const server = createServer((req, res) => void this.handle(req, res));
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.headersTimeout = REQUEST_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const failed = (err: Error) => reject(err);
      server.once('error', failed);
      server.listen(port, host, () => {
        server.off('error', failed);
        server.on('error', (err) => this.logger.error({ err }, 'http server error'));
        this.server = server;
        resolve((server.address() as AddressInfo).port);
      });
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    const cut = setTimeout(() => server.closeAllConnections(), CLOSE_GRACE_MS);
    cut.unref();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearTimeout(cut);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = Date.now();
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    let status = 500;
    try {
      const out = await this.answer(req, path);
      status = out.status;
      send(res, out.status, out.body, out.contentType);
    } catch (err) {
      this.logger.error({ err, path }, 'http route failed');
      send(res, 500);
    } finally {
      this.logger.debug({ method: req.method, path, status, ms: Date.now() - started }, 'http request');
    }
  }

  private async answer(req: IncomingMessage, path: string): Promise<HttpResponse> {
    const byMethod = this.routes.get(path);
    const handler = byMethod?.get(req.method ?? '');
    if (!byMethod || !handler) {
      req.resume();
      return { status: byMethod ? 405 : 404 };
    }
    const body = await readBody(req, MAX_BODY_BYTES);
    if (body === null) return { status: 413 };
    return handler({ headers: req.headers, body });
  }
}

/** The whole body, or null when it is bigger than `max` (the rest is read and dropped). */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
      } else if (!over) chunks.push(chunk);
    });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(
  res: ServerResponse,
  status: number,
  body = '',
  contentType = 'text/plain; charset=utf-8',
): void {
  if (res.headersSent) return;
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}
