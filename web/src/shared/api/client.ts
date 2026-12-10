import type { ApiErrorBody, ApiErrorCode } from '@api/core';
import { underBase } from '@shared/basePath';

/** `network`: the panel could not be reached (offline, restart, a 502/504 of Cloudflare). */
export type ClientErrorCode = ApiErrorCode | 'network';

/** A failed call of the API, with what the server said. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ClientErrorCode;
  readonly fields: Record<string, string> | undefined;
  readonly ref: string | undefined;
  /** The key of the portal text for an error of a service, and the values of its placeholders. */
  readonly key: string | undefined;
  readonly params: Record<string, string | number> | undefined;

  constructor(
    status: number,
    code: ClientErrorCode,
    message: string,
    extra: {
      fields?: Record<string, string>;
      ref?: string;
      key?: string;
      params?: Record<string, string | number>;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = extra.fields;
    this.ref = extra.ref;
    this.key = extra.key;
    this.params = extra.params;
  }
}

export const NETWORK_MESSAGE = "Couldn't reach the panel. It may be restarting: try again in a minute.";

let csrfHeader = 'X-Admin';

/** The header that proves a change comes from our own page: the panel and the portal each have theirs. */
export function configureClient(options: { csrfHeader: string }): void {
  csrfHeader = options.csrfHeader;
}

let onSignedOut: () => void = () => {};

/** What a 401 does: the staff area clears its cache and goes to Sign in (set once by the app). */
export function setSignedOutHandler(handler: () => void): void {
  onSignedOut = handler;
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Lets the call finish when the page closes (the "no channel open" of the portal). */
  keepalive?: boolean;
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  const error = (value as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  return typeof error?.code === 'string' && typeof error.message === 'string';
}

/** What a 401 does, for code that reads a response by other means (the stream of the portal). */
export function notifySignedOut(): void {
  onSignedOut();
}

/** Reads the answer of a call: the body of a success, or an ApiError (a 401 also calls the signed-out handler). */
async function readResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (res.ok) return data as T;
  if (res.status === 401) onSignedOut();
  if (isErrorBody(data)) {
    const { code, message, fields, ref, key, params } = data.error;
    throw new ApiError(res.status, code, message, { fields, ref, key, params });
  }
  throw new ApiError(res.status, 'network', NETWORK_MESSAGE);
}

async function send(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(underBase(path), { ...init, credentials: 'same-origin' });
  } catch (err) {
    if ((err as { name?: string } | null)?.name === 'AbortError') throw err;
    throw new ApiError(0, 'network', NETWORK_MESSAGE);
  }
}

/**
 * A call of the bot's API from the browser: cookies of the same origin only; a change sends JSON with
 * the CSRF header (X-Admin: 1 unless configureClient says otherwise). Errors become ApiError; a 401 also calls the signed-out handler.
 */
export async function apiFetch<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: string | undefined;
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers[csrfHeader] = '1';
    body = JSON.stringify(opts.body ?? {});
  }
  return readResponse<T>(
    await send(path, { method, headers, body, signal: opts.signal, keepalive: opts.keepalive }),
  );
}

/**
 * A multipart POST (an image for the chat): the same rules as apiFetch, but no `Content-Type`, which the browser
 * writes with the boundary of the form.
 */
export async function apiUpload<T>(
  path: string,
  form: FormData,
  opts: { signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', [csrfHeader]: '1' };
  return readResponse<T>(await send(path, { method: 'POST', headers, body: form, signal: opts.signal }));
}
