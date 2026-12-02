/** One request the fake Discord received. */
export interface OAuthCall {
  path: string;
  method: string;
  authorization: string | null;
  body: string;
}

/**
 * The OAuth2 endpoints of Discord for DiscordLogin, as a fetch: a code maps to a user id, `failWith` makes the token
 * endpoint answer a status or throw (network). Tests only: nothing in src/ imports it.
 */
export class FakeDiscordOAuth {
  readonly calls: OAuthCall[] = [];
  /** code → the Discord id it signs in. */
  readonly codes = new Map<string, string>();
  failWith: number | 'network' | null = null;
  /** Answers the code exchange with a token that cannot go in a header (a newline). */
  badToken = false;

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.replace('/api/v10', '');
    const headers = new Headers(init?.headers);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
    this.calls.push({
      path,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization'),
      body,
    });
    if (path === '/oauth2/token') {
      if (this.failWith === 'network')
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
        });
      if (this.failWith !== null) return Response.json({ error: 'server_error' }, { status: this.failWith });
      const code = new URLSearchParams(body).get('code') ?? '';
      const userId = this.codes.get(code);
      if (!userId) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const token = this.badToken ? `token-for-${userId}\nX-Evil: 1` : `token-for-${userId}`;
      return Response.json({ access_token: token, token_type: 'Bearer', scope: 'identify' });
    }
    if (path === '/users/@me') {
      const id = headers.get('Authorization')?.replace('Bearer token-for-', '') ?? '';
      return Response.json({ id, username: `user-${id}` });
    }
    if (path === '/oauth2/token/revoke') return new Response(null, { status: 200 });
    return new Response('not found', { status: 404 });
  };

  revoked(): string[] {
    return this.calls
      .filter((c) => c.path === '/oauth2/token/revoke')
      .map((c) => new URLSearchParams(c.body).get('token') ?? '');
  }
}
