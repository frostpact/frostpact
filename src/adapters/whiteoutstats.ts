import { z } from 'zod';
import type { LookupResult, PlayerDataProvider, Quota } from './playerData.ts';

const responseSchema = z.object({
  ok: z.literal(true),
  player: z.object({
    fid: z.union([z.number(), z.string()]),
    nick_name: z.string().trim().min(1),
    kid: z.number().int().nullable().optional(),
    furnace_level: z.number().int().nullable().optional(),
    alliance: z
      .object({
        abbr: z.string().nullable().optional(),
        rank_label: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
});

export interface WhiteoutStatsOptions {
  apiKey: string;
  /** Says who is asking: userAgent(GIT_SHA, 'alliance member lookup'). */
  userAgent: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const NO_QUOTA: Quota = { remainingMinute: null, remainingDay: null };

function headerNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export class WhiteoutStatsProvider implements PlayerDataProvider {
  private readonly apiKey: string;
  private readonly userAgent: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: WhiteoutStatsOptions) {
    this.apiKey = opts.apiKey;
    this.userAgent = opts.userAgent;
    this.baseUrl = (opts.baseUrl ?? 'https://api.whiteoutstats.com/v1').replace(/\/$/, '');
    this.timeoutMs = opts.timeoutMs ?? 5000;
    this.fetchImpl = opts.fetch ?? globalThis.fetch;
  }

  async lookup(fid: string): Promise<LookupResult> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/players/${encodeURIComponent(fid)}?include=base`, {
        headers: { 'X-Api-Key': this.apiKey, Accept: 'application/json', 'User-Agent': this.userAgent },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return { status: 'unavailable', reason: timedOut ? 'timeout' : 'network error', quota: NO_QUOTA };
    }
    const quota: Quota = {
      remainingMinute: headerNumber(res.headers, 'x-ratelimit-remaining-minute'),
      remainingDay: headerNumber(res.headers, 'x-ratelimit-remaining-day'),
    };
    if (res.status === 404) return { status: 'not_found', quota };
    if (!res.ok) return { status: 'unavailable', reason: `HTTP ${res.status}`, quota };
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      return { status: 'unavailable', reason: 'invalid JSON', quota };
    }
    const parsed = responseSchema.safeParse(body);
    if (!parsed.success) return { status: 'unavailable', reason: 'unexpected response', quota };
    const p = parsed.data.player;
    const abbr = p.alliance?.abbr?.trim();
    return {
      status: 'found',
      quota,
      player: {
        fid: String(p.fid),
        nickname: p.nick_name,
        furnaceLevel: p.furnace_level ?? null,
        kid: p.kid ?? null,
        allianceTag: abbr !== undefined && abbr.length > 0 ? abbr : null,
        allianceRank: p.alliance?.rank_label ?? null,
      },
    };
  }
}
