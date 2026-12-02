import { z } from 'zod';
import { GIFT_CODE_PATTERN, type GiftCodeSource, type SourceResult } from './giftCodes.ts';

/**
 * How long one read of the list may take. The site answered in about 15 s from the VPS on 2026-11-24 (and not at all
 * within 20 s from elsewhere), so 10 s timed out every read; the list is read every 20 minutes, so waiting longer is free.
 */
export const SOURCE_TIMEOUT_MS = 30_000;

/** Shown in #gift-codes with the codes found here: the site asks to be credited. */
export const CODE_SOURCE_CREDIT = 'Codes from whiteoutsurvival.dev';

const listSchema = z.object({
  codes: z.array(
    z.object({ code: z.string(), isActive: z.boolean().optional(), status: z.string().optional() }),
  ),
});

export interface CodeSourceOptions {
  /** Says who is asking, e.g. "Frostpact/1a2b3c4 (+https://github.com/frostpact/frostpact; alliance gift code feed; every 20 minutes)". */
  userAgent: string;
  url?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** The public gift code list of whiteoutsurvival.dev: JSON, no login. Only the codes are used, never their texts. */
export class WhiteoutSurvivalDevSource implements GiftCodeSource {
  private readonly userAgent: string;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: CodeSourceOptions) {
    this.userAgent = opts.userAgent;
    this.url = opts.url ?? 'https://whiteoutsurvival.dev/api/gift-codes';
    this.timeoutMs = opts.timeoutMs ?? SOURCE_TIMEOUT_MS;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  async activeCodes(): Promise<SourceResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return { status: 'unavailable', reason: timedOut ? 'timeout' : 'network error' };
    }
    if (!res.ok) return { status: 'unavailable', reason: `HTTP ${res.status}` };
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return { status: 'unavailable', reason: 'invalid JSON' };
    }
    const parsed = listSchema.safeParse(body);
    if (!parsed.success) return { status: 'unavailable', reason: 'unexpected answer' };
    const codes = new Set<string>();
    for (const entry of parsed.data.codes) {
      const active = entry.isActive ?? entry.status?.toLowerCase() === 'active';
      const code = entry.code.trim();
      if (active && GIFT_CODE_PATTERN.test(code)) codes.add(code);
    }
    return { status: 'ok', codes: [...codes] };
  }
}
