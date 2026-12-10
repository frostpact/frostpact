import { z } from 'zod';
import { userAgent } from '../core/userAgent.ts';

export interface PlatformSpend {
  id: string;
  action: 'writing' | 'writing_screenshot';
  credits: number;
  at: Date;
}

/** Not an error: the platform could not answer, and the reason is safe to log (never the token or a body). */
export type PlatformSyncOutcome =
  { status: 'ok'; accepted: string[]; balance: number } | { status: 'unavailable'; reason: string };

export interface PlatformCredits {
  /** Sends the spends (0 to 100; none just reads the balance) and returns what the platform accepted and its balance. */
  sync(spends: readonly PlatformSpend[]): Promise<PlatformSyncOutcome>;
}

export interface PlatformCreditsOptions {
  /** The origin of the platform (PLATFORM_URL). */
  url: string;
  /** A secret: sent as a bearer, never logged or put in a reason. */
  token: string;
  gitSha: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const responseSchema = z.object({
  accepted: z.array(z.string()).max(100),
  balance: z.number().int().nonnegative(),
});

export function createPlatformCredits(opts: PlatformCreditsOptions): PlatformCredits {
  const endpoint = `${opts.url.replace(/\/+$/, '')}/api/instance/credits`;
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const agent = userAgent(opts.gitSha, 'credits sync');

  return {
    async sync(spends) {
      let res: Response;
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${opts.token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': agent,
          },
          body: JSON.stringify({
            spends: spends.map((s) => ({
              id: s.id,
              action: s.action,
              credits: s.credits,
              at: s.at.toISOString(),
            })),
          }),
          // The bearer must never follow a redirect to another origin.
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        return { status: 'unavailable', reason: timedOut ? 'timeout' : 'network error' };
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return { status: 'unavailable', reason: `HTTP ${res.status}` };
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return { status: 'unavailable', reason: 'invalid response' };
      }
      const parsed = responseSchema.safeParse(body);
      if (!parsed.success) return { status: 'unavailable', reason: 'invalid response' };
      return { status: 'ok', accepted: parsed.data.accepted, balance: parsed.data.balance };
    },
  };
}
