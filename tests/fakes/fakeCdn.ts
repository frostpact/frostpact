interface CdnFile {
  bytes: Uint8Array;
  contentType: string;
  state: 'ok' | 'expired' | 'failed';
}

/** The CDN of Discord for the tests: files by URL, an expired URL answers 404, a failing one 500. */
export class FakeCdn {
  private readonly files = new Map<string, CdnFile>();
  /** The URLs asked for, in order. */
  readonly calls: string[] = [];

  put(url: string, bytes: Uint8Array, contentType: string): void {
    this.files.set(url, { bytes, contentType, state: 'ok' });
  }

  /** From now on the URL answers 404, as a signed URL of Discord does after about a day. */
  expire(url: string): void {
    const file = this.files.get(url);
    if (file) file.state = 'expired';
  }

  /** From now on the URL answers 500. */
  fail(url: string): void {
    const file = this.files.get(url);
    if (file) file.state = 'failed';
  }

  readonly fetch: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    this.calls.push(url);
    const file = this.files.get(url);
    if (!file || file.state === 'expired') return new Response('not found', { status: 404 });
    if (file.state === 'failed') return new Response('error', { status: 500 });
    return new Response(Buffer.from(file.bytes), {
      status: 200,
      headers: { 'Content-Type': file.contentType, 'Content-Length': String(file.bytes.byteLength) },
    });
  };
}
