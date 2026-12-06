import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AiLedger, callsCutoff, monthOf, type AiCallRecord } from '../../../src/core/ai/ledger.ts';
import { aiCalls, aiUsage } from '../../../src/core/db/schema.ts';
import { usage } from '../../fakes/fakeTranslator.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const AT = new Date('2026-12-04T10:00:00Z');
const call = (over: Partial<AiCallRecord> = {}): AiCallRecord => ({
  at: AT,
  feature: 'translate',
  model: 'claude-haiku-5-5',
  effort: 'low',
  identityId: testIdentity('u1'),
  outcome: 'ok',
  usage: usage(0.0002),
  durationMs: 640,
  details: { mode: 'menu', source: 'Spanish', target: 'Italian', cached: false },
  ...over,
});

describe('AiLedger', () => {
  it('writes the row of a call and adds it to the month of its feature', async () => {
    const ledger = new AiLedger(db);
    const first = await ledger.record(
      call({ usage: { ...usage(0.0002), inputTokens: 1300, cacheReadTokens: 300, cacheWriteTokens: 100 } }),
    );
    const second = await ledger.record(call({ usage: usage(0.0003) }));
    expect(second.month).toMatchObject({
      month: '2026-12-01',
      feature: 'translate',
      inputTokens: 2200,
      outputTokens: 200,
      costUsd: 0.0005,
    });
    expect(first.callId).toBeLessThan(second.callId);
    const [row] = await db.select().from(aiCalls).where(eq(aiCalls.id, first.callId));
    expect(row).toMatchObject({
      at: AT,
      feature: 'translate',
      model: 'claude-haiku-5-5',
      servedModel: null,
      effort: 'low',
      identityId: testIdentity('u1'),
      outcome: 'ok',
      // The input the API counts apart from the cache: 1300 − 300 − 100.
      inputTokens: 900,
      outputTokens: 100,
      cacheReadTokens: 300,
      cacheWriteTokens: 100,
      costUsd: 0.0002,
      durationMs: 640,
      details: { mode: 'menu', source: 'Spanish', target: 'Italian', cached: false },
    });
  });

  it('keeps the model that answered only when it is another one', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(
      call({
        model: 'claude-sonnet-5-5',
        outcome: 'fallback',
        usage: { ...usage(0.0023, 'claude-sonnet-5'), fallback: true },
      }),
    );
    await ledger.record(call({ model: 'claude-sonnet-5-5', usage: usage(0.002, 'claude-sonnet-5-5') }));
    expect(
      (await db.select().from(aiCalls).orderBy(aiCalls.id)).map((r) => [r.outcome, r.servedModel]),
    ).toEqual([
      ['fallback', 'claude-sonnet-5'],
      ['ok', null],
    ]);
  });

  it('writes a request without an answer and leaves the spending alone', async () => {
    const ledger = new AiLedger(db);
    expect(
      (await ledger.record(call({ outcome: 'budget', usage: null, durationMs: null }))).month,
    ).toBeNull();
    expect(await db.select().from(aiUsage)).toEqual([]);
    expect(await db.select().from(aiCalls)).toEqual([
      expect.objectContaining({ outcome: 'budget', costUsd: 0, inputTokens: 0, durationMs: null }),
    ]);
  });

  it('counts each feature and each month (UTC) apart, and alerts once per month and feature', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ at: new Date('2026-12-31T23:59:59Z'), usage: usage(1) }));
    await ledger.record(call({ at: new Date('2027-01-01T00:00:00Z'), usage: usage(2) }));
    await ledger.record(
      call({ feature: 'writing', model: 'claude-sonnet-5-5', usage: usage(3, 'claude-sonnet-5-5') }),
    );
    expect((await ledger.usage('2026-12-01', 'translate'))?.costUsd).toBe(1);
    expect((await ledger.usage('2027-01-01', 'translate'))?.costUsd).toBe(2);
    expect((await ledger.usage('2026-12-01', 'writing'))?.costUsd).toBe(3);
    expect(await ledger.markWarned('2026-12-01', 'translate', AT)).toBe(true);
    expect(await ledger.markWarned('2026-12-01', 'translate', AT)).toBe(false);
    expect(await ledger.markWarned('2026-12-01', 'writing', AT)).toBe(true);
    expect(await ledger.markExhausted('2026-12-01', 'translate', AT)).toBe(true);
    await ledger.releaseAlert('2026-12-01', 'translate', 'exhausted', AT);
    expect(await ledger.markExhausted('2026-12-01', 'translate', AT)).toBe(true);
    expect(monthOf(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-01');
  });

  it('adds every call to its month, also when calls end together', async () => {
    const ledger = new AiLedger(db);
    expect(await ledger.usage('2026-12-01', 'translate')).toBeNull();
    const cheap = { ...usage(0.00012), inputTokens: 900, outputTokens: 60 };
    await Promise.all(Array.from({ length: 10 }, () => ledger.record(call({ usage: cheap }))));
    const { month } = await ledger.record(call({ usage: cheap }));
    expect(month).toEqual({
      month: '2026-12-01',
      feature: 'translate',
      inputTokens: 9900,
      outputTokens: 660,
      costUsd: 0.00132,
      warnedAt: null,
      exhaustedAt: null,
    });
  });

  it('lets one of the callers at the same time send an alert, and starts again the next month', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ usage: usage(1) }));
    const marks = await Promise.all([1, 2, 3].map(() => ledger.markWarned('2026-12-01', 'translate', AT)));
    expect(marks.filter(Boolean)).toHaveLength(1);
    const january = new Date('2027-01-01T00:00:00Z');
    await ledger.record(call({ at: january, usage: usage(1) }));
    expect(await ledger.markWarned('2027-01-01', 'translate', january)).toBe(true);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({ warnedAt: AT, exhaustedAt: null });
  });

  it('frees the mark of an alert that was not posted, and only that mark', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ usage: usage(1) }));
    expect(await ledger.markWarned('2026-12-01', 'translate', AT)).toBe(true);
    expect(await ledger.markExhausted('2026-12-01', 'translate', AT)).toBe(true);
    // A mark of another time is not this caller's: it stays.
    await ledger.releaseAlert('2026-12-01', 'translate', 'warned', new Date(AT.getTime() + 60_000));
    expect(await ledger.markWarned('2026-12-01', 'translate', AT)).toBe(false);
    await ledger.releaseAlert('2026-12-01', 'translate', 'warned', AT);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({ warnedAt: null, exhaustedAt: AT });
    expect(await ledger.markWarned('2026-12-01', 'translate', AT)).toBe(true);
  });

  it('marks the exhausted alert once, starts again in January, and has nothing to mark without a row', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ usage: usage(1) }));
    expect(await ledger.markWarned('2027-01-01', 'translate', AT)).toBe(false);
    expect(await ledger.markExhausted('2027-01-01', 'translate', AT)).toBe(false);
    const marks = await Promise.all([1, 2, 3].map(() => ledger.markExhausted('2026-12-01', 'translate', AT)));
    expect(marks.filter(Boolean)).toHaveLength(1);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({ warnedAt: null, exhaustedAt: AT });
    const january = new Date('2027-01-01T00:00:00Z');
    await ledger.record(call({ at: january, usage: usage(1) }));
    expect(await ledger.markExhausted('2027-01-01', 'translate', january)).toBe(true);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({ exhaustedAt: AT });
  });

  it('frees the exhausted mark and takes a new one with another instant', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ usage: usage(1) }));
    const later = new Date(AT.getTime() + 60_000);
    expect(await ledger.markExhausted('2026-12-01', 'translate', AT)).toBe(true);
    await ledger.releaseAlert('2026-12-01', 'translate', 'exhausted', AT);
    expect(await ledger.markExhausted('2026-12-01', 'translate', later)).toBe(true);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({ exhaustedAt: later });
  });

  it('keeps the alert marks of each feature apart', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ feature: 'writing', usage: usage(1) }));
    await ledger.record(call({ usage: usage(1) }));
    expect(await ledger.markExhausted('2026-12-01', 'writing', AT)).toBe(true);
    expect(await ledger.markExhausted('2026-12-01', 'translate', AT)).toBe(true);
    expect(await ledger.markExhausted('2026-12-01', 'writing', AT)).toBe(false);
    await ledger.releaseAlert('2026-12-01', 'writing', 'exhausted', AT);
    expect(await ledger.usage('2026-12-01', 'translate')).toMatchObject({ exhaustedAt: AT });
    expect(await ledger.usage('2026-12-01', 'writing')).toMatchObject({ exhaustedAt: null });
  });

  it('purges the rows older than 13 months, to the second', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call({ at: new Date('2026-11-15T02:59:59Z'), usage: null }));
    await ledger.record(call({ at: new Date('2026-11-15T03:00:00Z'), usage: null }));
    expect(await ledger.purge(new Date('2027-12-15T03:00:00Z'))).toBe(1);
    expect((await db.select().from(aiCalls)).map((r) => r.at)).toEqual([new Date('2026-11-15T03:00:00Z')]);
    // A month without the day: the last one of the month.
    expect(callsCutoff(new Date('2027-03-31T10:00:00Z'))).toEqual(new Date('2026-02-28T10:00:00Z'));
  });

  it('takes a person out of the rows on Delete my data, and keeps the rows and the spending', async () => {
    const ledger = new AiLedger(db);
    await ledger.record(call());
    await ledger.record(call({ identityId: testIdentity('u2') }));
    await ledger.eraseUser(testIdentity('u1'));
    expect((await db.select().from(aiCalls).orderBy(aiCalls.id)).map((r) => r.identityId)).toEqual([
      null,
      testIdentity('u2'),
    ]);
    expect((await ledger.usage('2026-12-01', 'translate'))?.costUsd).toBe(0.0004);
  });
});

describe('AiLedger.recentCalls and markPublished', () => {
  it('counts the calls of a person to a feature since a time, without the stopped requests', async () => {
    const ledger = new AiLedger(db);
    const at = (min: number) => new Date(AT.getTime() + min * 60_000);
    const writing = (over: Partial<AiCallRecord>) =>
      call({ feature: 'writing', model: 'claude-sonnet-5-5', effort: 'high', ...over });
    await ledger.record(writing({ at: at(-61) }));
    await ledger.record(writing({ at: at(-50) }));
    await ledger.record(writing({ at: at(-10), outcome: 'invalid' }));
    await ledger.record(writing({ at: at(-5), outcome: 'budget', usage: null }));
    await ledger.record(writing({ at: at(-4), outcome: 'rate_limited', usage: null }));
    await ledger.record(writing({ at: at(-3), identityId: testIdentity('u2') }));
    await ledger.record(call({ at: at(-2) }));
    expect(await ledger.recentCalls('writing', testIdentity('u1'), at(-60))).toEqual({
      count: 2,
      oldest: at(-50),
    });
    expect(await ledger.recentCalls('writing', testIdentity('u3'), at(-60))).toEqual({
      count: 0,
      oldest: null,
    });
  });

  it('marks the call of a draft as published, keeping its other details', async () => {
    const ledger = new AiLedger(db);
    const { callId } = await ledger.record(
      call({ feature: 'writing', details: { origin: 'portal', questions: 2 } }),
    );
    await ledger.markPublished(callId);
    const [row] = await db.select().from(aiCalls).where(eq(aiCalls.id, callId));
    expect(row?.details).toEqual({ origin: 'portal', questions: 2, published: true });
  });
});
