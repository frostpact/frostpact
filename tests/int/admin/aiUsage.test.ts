import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { aiCalls, aiUsage, auditLog } from '../../../src/core/db/schema.ts';
import type { AiUsageReport } from '../../../src/modules/admin/api/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { adminEnv } from '../helpers/adminEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const U1 = testIdentity('u1');
const U2 = testIdentity('u2');
const U3 = testIdentity('u3');
const pair = (source: string | null, target: string, cached = false) => ({
  mode: 'menu',
  source,
  target,
  cached,
});
const tr = (over: Partial<typeof aiCalls.$inferInsert>): typeof aiCalls.$inferInsert => ({
  at: new Date('2026-11-20T10:00:00Z'),
  feature: 'translate',
  model: 'claude-haiku-5-5',
  effort: 'low',
  outcome: 'ok',
  ...over,
});
const wr = (over: Partial<typeof aiCalls.$inferInsert>) =>
  tr({
    at: new Date('2026-11-21T10:00:00Z'),
    feature: 'writing',
    model: 'claude-sonnet-5-5',
    costUsd: 0.01,
    inputTokens: 3000,
    outputTokens: 800,
    ...over,
  });

/**
 * November 2026 (the month of adminEnv's NOW): translations on Haiku (five answered, a failure, two from the cache,
 * one over the budget, one over the hourly limit) and on Sonnet (a fallback and a refusal), three drafts of the
 * writing the next day, and one translation in October.
 */
async function seed(): Promise<void> {
  await db.insert(aiCalls).values([
    tr({
      identityId: U1,
      costUsd: 0.0001,
      inputTokens: 500,
      outputTokens: 100,
      durationMs: 100,
      details: pair('Spanish', 'Italian'),
    }),
    tr({
      identityId: U1,
      costUsd: 0.0002,
      inputTokens: 700,
      outputTokens: 100,
      durationMs: 200,
      details: pair('Spanish', 'Italian'),
    }),
    tr({
      identityId: U1,
      costUsd: 0.0003,
      inputTokens: 900,
      outputTokens: 100,
      durationMs: 300,
      details: pair('Spanish', 'Italian'),
    }),
    tr({
      identityId: U2,
      costUsd: 0.0004,
      inputTokens: 1100,
      outputTokens: 100,
      durationMs: 400,
      details: pair('Russian', 'English'),
    }),
    tr({
      identityId: U2,
      costUsd: 0.001,
      inputTokens: 2000,
      outputTokens: 100,
      durationMs: 1000,
      details: pair('Russian', 'English'),
    }),
    tr({ identityId: U2, outcome: 'error', durationMs: 30000, details: pair(null, 'Italian') }),
    tr({ identityId: U3, details: pair('Spanish', 'Italian', true) }),
    tr({ identityId: U3, details: pair('Spanish', 'Italian', true) }),
    tr({ identityId: U2, outcome: 'budget', details: pair(null, 'Italian') }),
    tr({ identityId: U3, outcome: 'rate_limited', details: pair(null, 'Italian') }),
    tr({
      identityId: U1,
      model: 'claude-sonnet-5-5',
      servedModel: 'claude-sonnet-5',
      outcome: 'fallback',
      costUsd: 0.0023,
      inputTokens: 900,
      cacheReadTokens: 300,
      outputTokens: 50,
      durationMs: 2000,
      details: pair('Spanish', 'Italian'),
    }),
    tr({
      identityId: U2,
      model: 'claude-sonnet-5-5',
      outcome: 'refused',
      costUsd: 0.001,
      inputTokens: 500,
      durationMs: 800,
      details: pair(null, 'Italian'),
    }),
    wr({
      identityId: U1,
      durationMs: 5000,
      details: { origin: 'portal', screenshots: 2, questions: 2, draftId: 'd1', published: true },
    }),
    wr({
      identityId: U2,
      durationMs: 6000,
      details: { origin: 'portal', screenshots: 0, questions: 4, draftId: 'd2', published: false },
    }),
    wr({
      identityId: U3,
      durationMs: 7000,
      details: { origin: 'draft', screenshots: 1, questions: 0, draftId: 'd3', published: false },
    }),
    tr({
      at: new Date('2026-10-15T10:00:00Z'),
      identityId: U1,
      costUsd: 0.0005,
      details: pair('Spanish', 'Italian'),
    }),
  ]);
  await db.insert(aiUsage).values([
    { month: '2026-11-01', feature: 'translate', costUsd: 0.0053 },
    { month: '2026-11-01', feature: 'writing', costUsd: 0.03 },
    { month: '2026-10-01', feature: 'translate', costUsd: 0.1005 },
  ]);
}

const NOVEMBER = '/api/admin/ai/usage?from=2026-11-01&to=2026-11-30';
const report = async (res: Response) => (await res.json()) as AiUsageReport;

describe('AI usage', () => {
  it('gives each feature the spending of the month against its budget, the requests and the month before', async () => {
    const e = await adminEnv(db);
    await seed();
    const res = await e.get(NOVEMBER, await e.signIn('root'));
    expect(res.status).toBe(200);
    const r = await report(res);
    expect([r.from, r.to, r.feature, r.bucket]).toEqual(['2026-11-01', '2026-11-30', null, 'day']);
    expect(r.tiles).toEqual([
      {
        feature: 'translate',
        month: '2026-11',
        spentUsd: 0.0053,
        budgetUsd: 20,
        requests: 12,
        answered: 7,
        avgCostUsd: expect.closeTo(0.0053 / 7, 10),
        cacheReadShare: expect.closeTo(300 / 6900, 10),
        previous: { spentUsd: 0.1005, requests: 1 },
      },
      {
        feature: 'writing',
        month: '2026-11',
        spentUsd: 0.03,
        budgetUsd: null,
        requests: 3,
        answered: 3,
        avgCostUsd: expect.closeTo(0.01, 10),
        cacheReadShare: 0,
        previous: { spentUsd: 0, requests: 0 },
      },
    ]);
  });

  it('gives the spending and the requests of every day, and the spending by model', async () => {
    const e = await adminEnv(db);
    await seed();
    const r = await report(await e.get(NOVEMBER, await e.signIn('root')));
    expect(r.spend).toHaveLength(30);
    expect(r.spend[0]).toEqual({ start: '2026-11-01', translate: 0, writing: 0 });
    expect(r.spend.find((p) => p.start === '2026-11-20')).toEqual({
      start: '2026-11-20',
      translate: expect.closeTo(0.0053, 10),
      writing: 0,
    });
    expect(r.spend.find((p) => p.start === '2026-11-21')).toEqual({
      start: '2026-11-21',
      translate: 0,
      writing: expect.closeTo(0.03, 10),
    });
    expect(r.outcomes.find((p) => p.start === '2026-11-20')).toEqual({
      start: '2026-11-20',
      answered: 7,
      fallback: 1,
      limited: 2,
      failed: 2,
    });
    expect(r.outcomes.find((p) => p.start === '2026-11-21')).toEqual({
      start: '2026-11-21',
      answered: 3,
      fallback: 0,
      limited: 0,
      failed: 0,
    });
    expect(r.models).toEqual([
      {
        model: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        costUsd: expect.closeTo(0.0333, 10),
        calls: 5,
      },
      { model: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', costUsd: expect.closeTo(0.002, 10), calls: 5 },
    ]);
  });

  it('gives average, median and 90th percentile of cost, tokens and time by feature and model', async () => {
    const e = await adminEnv(db);
    await seed();
    const r = await report(await e.get(NOVEMBER, await e.signIn('root')));
    const close = (n: number) => expect.closeTo(n, 6);
    expect(r.stats).toEqual([
      {
        feature: 'translate',
        model: 'claude-haiku-5-5',
        name: 'Claude Haiku 5.5',
        calls: 6,
        answered: 5,
        costUsd: close(0.002),
        tokens: 5700,
        cost: { avg: close(0.0004), median: close(0.0003), p90: close(0.00076) },
        tokensPerCall: { avg: 1140, median: 1000, p90: close(1740) },
        durationMs: { avg: close(32000 / 6), median: 350, p90: close(15500) },
        refusedShare: 0,
        fallbackShare: 0,
        errorShare: close(1 / 6),
      },
      {
        feature: 'translate',
        model: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        calls: 2,
        answered: 2,
        costUsd: close(0.0033),
        tokens: 1750,
        cost: { avg: close(0.00165), median: close(0.00165), p90: close(0.00217) },
        tokensPerCall: { avg: 875, median: 875, p90: close(1175) },
        durationMs: { avg: 1400, median: 1400, p90: close(1880) },
        refusedShare: 0.5,
        fallbackShare: 0.5,
        errorShare: 0,
      },
      {
        feature: 'writing',
        model: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        calls: 3,
        answered: 3,
        costUsd: close(0.03),
        tokens: 11400,
        cost: { avg: close(0.01), median: close(0.01), p90: close(0.01) },
        tokensPerCall: { avg: 3800, median: 3800, p90: 3800 },
        durationMs: { avg: 6000, median: 6000, p90: close(6800) },
        refusedShare: 0,
        fallbackShare: 0,
        errorShare: 0,
      },
    ]);
  });

  it('gives the pairs of languages, the share of the cache, the drafts and the people who use the AI most', async () => {
    const e = await adminEnv(db);
    await seed();
    const r = await report(await e.get(NOVEMBER, await e.signIn('root')));
    expect(r.translate).toEqual({
      pairs: [
        { source: 'Spanish', target: 'Italian', count: 6 },
        { source: 'Russian', target: 'English', count: 2 },
      ],
      cachedShare: 0.25,
    });
    expect(r.writing).toEqual({
      drafts: 3,
      published: 1,
      publishedShare: expect.closeTo(1 / 3, 10),
      avgQuestions: 2,
      portal: 2,
      discord: 1,
    });
    expect(r.people.map((p) => [p.person.id, p.person.name, p.requests, p.costUsd])).toEqual([
      [U1, 'u1', 5, expect.closeTo(0.0129, 10)],
      [U2, 'u2', 6, expect.closeTo(0.0124, 10)],
      [U3, 'u3', 4, expect.closeTo(0.01, 10)],
    ]);
  });

  it('keeps to one feature, and draws a year a week per bar', async () => {
    const e = await adminEnv(db);
    await seed();
    const cookie = await e.signIn('root');
    const one = await report(await e.get(`${NOVEMBER}&feature=translate`, cookie));
    expect(one.tiles.map((t) => t.feature)).toEqual(['translate']);
    expect(one.writing).toBeNull();
    expect(one.stats.map((s) => s.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(one.people.map((p) => p.requests)).toEqual([4, 5, 3]);
    const year = await report(await e.get('/api/admin/ai/usage?from=2025-12-01&to=2026-11-30', cookie));
    expect(year.bucket).toBe('week');
    expect(year.spend).toHaveLength(53);
    expect(year.spend.find((p) => p.start === '2026-11-16')).toEqual({
      start: '2026-11-16',
      translate: expect.closeTo(0.0053, 10),
      writing: expect.closeTo(0.03, 10),
    });
    expect(year.spend.find((p) => p.start === '2026-10-12')?.translate).toBeCloseTo(0.0005, 10);
  });

  it('downloads the calls of the period as CSV, with a row in the log and no names', async () => {
    const e = await adminEnv(db);
    await seed();
    const res = await e.get('/api/admin/ai/usage.csv?from=2026-11-01&to=2026-11-30', await e.signIn('root'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="ai-usage-2026-11-01-2026-11-30.csv"',
    );
    // The body as the file saved, BOM included (Response.text() drops it).
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
    const lines = text.split('\r\n');
    expect(lines[0]).toBe(
      '﻿id,at_utc,feature,model,served_model,effort,identity_id,outcome,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,duration_ms,details',
    );
    expect(lines.filter((l) => l !== '')).toHaveLength(16);
    expect(text).toContain(U1);
    expect(text).not.toContain('Root');
    expect(await db.select().from(auditLog)).toEqual([
      expect.objectContaining({
        action: 'export.ai_usage',
        target: 'ai-usage.csv',
        details: { rows: 15, from: '2026-11-01', to: '2026-11-30', feature: 'all', via: 'panel' },
      }),
    ]);
    expect(e.posted).toEqual([]);
  });

  it('refuses a wrong period, an R4/R5 and a bot without AI features', async () => {
    const e = await adminEnv(db);
    const root = await e.signIn('root');
    const bad = await e.get('/api/admin/ai/usage?from=2026-02-30', root);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { fields: unknown } }).error.fields).toEqual({
      from: 'Use a day as YYYY-MM-DD.',
    });
    const long = await e.get('/api/admin/ai/usage?from=2025-01-01&to=2026-11-30', root);
    expect(((await long.json()) as { error: { fields: unknown } }).error.fields).toEqual({
      from: 'Choose at most 366 days.',
    });
    const vik = await e.signIn('vik');
    expect((await e.get(NOVEMBER, vik)).status).toBe(403);
    expect((await e.get('/api/admin/ai/usage.csv', vik)).status).toBe(403);
    await truncateAll(db);
    const off = await adminEnv(db, {
      modules: {
        events: true,
        giftcodes: true,
        giftcodeRedeem: true,
        donations: false,
        portal: true,
        chat: true,
        ai: false,
      },
    });
    expect((await off.get(NOVEMBER, await off.signIn('root'))).status).toBe(404);
  });
});
