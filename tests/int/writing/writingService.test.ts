import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateRequest, WritingResult } from '../../../src/adapters/writing.ts';
import type { CreditsService } from '../../../src/core/credits/service.ts';
import { createLogger } from '../../../src/core/logger.ts';
import { AiLedger } from '../../../src/core/ai/ledger.ts';
import { aiCalls, creditSpends, writingDrafts } from '../../../src/core/db/schema.ts';
import { WritingDrafts } from '../../../src/modules/writing/drafts.ts';
import { WritingService, type WriteRequest } from '../../../src/modules/writing/writingService.ts';
import { FakeWriter } from '../../fakes/fakeWriter.ts';
import { usage } from '../../fakes/fakeTranslator.ts';
import { portalPerson } from '../../helpers/people.ts';
import { creditsEnv } from '../helpers/creditsEnv.ts';
import { aiEnv, WRITING_TEST_DEFAULTS } from '../helpers/aiEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const FORUM = '310000000000000001';
const input: CreateRequest = {
  kind: 'create',
  language: 'English',
  title: null,
  tags: [{ id: '11', name: 'Events' }],
  tagRequired: false,
  notes: 'bear trap at 12:00 UTC, join every rally',
  images: [{ mediaType: 'image/png', data: new Uint8Array([1]) }],
};

async function env(credits: CreditsService | null = null) {
  const ai = aiEnv(db);
  ai.settings.register('writing', WRITING_TEST_DEFAULTS);
  const writer = new FakeWriter();
  const ledger = new AiLedger(db);
  const service = new WritingService({
    writer,
    drafts: new WritingDrafts(db),
    ledger,
    audit: ai.audit,
    logger: ai.logger,
    settings: () => ai.settings.get('writing'),
    clock: () => ai.clock.now,
    stopwatch: () => 0,
    credits,
  });
  const sasha = await portalPerson(db, 'sasha');
  const req = (over: Partial<WriteRequest> = {}): WriteRequest => ({
    identityId: sasha.id,
    origin: 'portal',
    forumId: FORUM,
    postId: null,
    language: 'en',
    input,
    current: null,
    ...over,
  });
  return { ...ai, writer, ledger, service, sasha, req };
}

describe('WritingService.write', () => {
  it('keeps the checked draft for a day and logs the call without any text', async () => {
    const e = await env();
    const out = await e.service.write(e.req());
    expect(out).toMatchObject({
      kind: 'written',
      draft: { kind: 'create', origin: 'portal', title: 'Bear Trap tips', tagIds: ['11'], language: 'en' },
    });
    if (out.kind !== 'written') throw new Error('not written');
    expect(e.writer.calls[0]?.call).toEqual({ model: 'claude-sonnet-5-5', effort: 'high' });
    const [call] = await db.select().from(aiCalls);
    expect(call).toMatchObject({ feature: 'writing', outcome: 'ok', identityId: e.sasha.id });
    expect(call?.details).toEqual({
      origin: 'portal',
      kind: 'create',
      screenshots: 1,
      questions: 1,
      draft: out.draft.id,
    });
    const [row] = await db.select().from(writingDrafts);
    expect(row).toMatchObject({ id: out.draft.id, callId: call?.id });
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(86_400_000);
  });

  it('refuses an answer the rules do not take, and keeps no draft', async () => {
    const e = await env();
    e.writer.queue.push({
      kind: 'written',
      answer: { kind: 'create', title: 'T', tagIds: [], messages: Array(11).fill('m'), questions: [] },
      usage: usage(0.02),
    });
    expect(await e.service.write(e.req())).toEqual({ kind: 'invalid' });
    expect((await db.select().from(aiCalls))[0]).toMatchObject({ outcome: 'invalid' });
    expect(await db.select().from(writingDrafts)).toEqual([]);
  });

  it('maps refusals, cut answers and failures', async () => {
    const e = await env();
    const results: [WritingResult, string][] = [
      [{ kind: 'refused', category: null, usage: usage(0.01) }, 'refused'],
      [{ kind: 'truncated', usage: usage(0.01) }, 'invalid'],
      [{ kind: 'unavailable', reason: 'timeout' }, 'unavailable'],
      [{ kind: 'misconfigured', reason: 'AuthenticationError (HTTP 401)' }, 'unavailable'],
    ];
    for (const [result, kind] of results) {
      e.writer.queue.push(result);
      expect(await e.service.write(e.req())).toEqual({ kind });
    }
    expect((await db.select().from(aiCalls)).map((c) => c.outcome)).toEqual([
      'refused',
      'truncated',
      'error',
      'error',
    ]);
    expect(e.posted.some((p) => p.includes('The writing help is failing'))).toBe(true);
  });

  it('stops at the budget of the month, with the day it comes back, without calling the model', async () => {
    const e = await env();
    await e.ledger.record({
      at: e.clock.now,
      feature: 'writing',
      model: 'claude-sonnet-5-5',
      effort: 'high',
      identityId: e.sasha.id,
      outcome: 'ok',
      usage: usage(10),
      durationMs: 1,
      details: {},
    });
    expect(await e.service.write(e.req())).toEqual({
      kind: 'budget',
      until: new Date('2027-01-01T00:00:00Z'),
    });
    expect(e.writer.calls).toHaveLength(0);
    expect((await db.select().from(aiCalls)).map((c) => c.outcome)).toEqual(['ok', 'budget']);
  });

  it('stops at the hourly limit of the person, with the seconds to wait', async () => {
    const e = await env();
    const at = e.clock.now.getTime();
    for (let i = 0; i < 10; i++) {
      e.clock.now = new Date(at + i * 60_000);
      expect((await e.service.write(e.req())).kind).toBe('written');
    }
    e.clock.now = new Date(at + 30 * 60_000);
    expect(await e.service.write(e.req())).toEqual({ kind: 'limited', retryAfterSeconds: 1800 });
    expect(e.writer.calls).toHaveLength(10);
  });

  it('takes one request at a time for a person', async () => {
    const e = await env();
    let answer!: (r: WritingResult) => void;
    e.writer.queue.push(new Promise((resolve) => (answer = resolve)));
    const first = e.service.write(e.req());
    expect(await e.service.write(e.req())).toEqual({ kind: 'busy' });
    answer({ kind: 'unavailable', reason: 'timeout' });
    expect(await first).toEqual({ kind: 'unavailable' });
    expect((await e.service.write(e.req())).kind).toBe('written');
  });
});

describe('WritingService when the draft cannot be saved', () => {
  it('is an outcome, not an error: the call is still logged and no draft is kept', async () => {
    const e = await env();
    class FailingDrafts extends WritingDrafts {
      override async create(): Promise<never> {
        throw new Error('insert failed with the text of the draft');
      }
    }
    const service = new WritingService({
      writer: e.writer,
      drafts: new FailingDrafts(db),
      ledger: e.ledger,
      audit: e.audit,
      logger: e.logger,
      settings: () => e.settings.get('writing'),
      clock: () => e.clock.now,
      stopwatch: () => 0,
    });
    expect(await service.write(e.req())).toEqual({ kind: 'unavailable' });
    expect((await db.select().from(aiCalls)).map((c) => c.outcome)).toEqual(['ok']);
    expect(await db.select().from(writingDrafts)).toEqual([]);
    expect(e.lines.join('\n')).toContain('writing: could not save the draft');
    expect(e.lines.join('\n')).not.toContain('text of the draft');
    expect((await service.write(e.req())).kind).toBe('unavailable');
  });
});

describe('WritingService drafts', () => {
  it('opens a draft only for its person, and says when it expired', async () => {
    const e = await env();
    const out = await e.service.write(e.req());
    if (out.kind !== 'written') throw new Error('not written');
    const olga = await portalPerson(db, 'olga');
    expect(await e.service.draft(e.sasha.id, out.draft.id)).toMatchObject({ id: out.draft.id });
    expect(await e.service.draft(olga.id, out.draft.id)).toBeNull();
    expect(await e.service.draft(e.sasha.id, 'nope')).toBe('expired');
    e.clock.now = new Date(e.clock.now.getTime() + 86_400_000);
    expect(await e.service.draft(e.sasha.id, out.draft.id)).toBe('expired');
  });

  it('marks a published draft and its call, only for its person', async () => {
    const e = await env();
    const out = await e.service.write(e.req());
    if (out.kind !== 'written') throw new Error('not written');
    const olga = await portalPerson(db, 'olga');
    await e.service.published(olga.id, out.draft.id, '310000000000000009');
    expect((await db.select().from(writingDrafts))[0]?.publishedPostId).toBeNull();
    await e.service.published(e.sasha.id, out.draft.id, '310000000000000009');
    expect((await db.select().from(writingDrafts))[0]?.publishedPostId).toBe('310000000000000009');
    expect((await db.select().from(aiCalls))[0]?.details).toMatchObject({ published: true });
  });

  it('purges the old drafts and erases those of a person', async () => {
    const e = await env();
    await e.service.write(e.req());
    await e.service.eraseUser(e.sasha.id);
    expect(await db.select().from(writingDrafts)).toEqual([]);
    await e.service.write(e.req());
    await e.service.purge(new Date(e.clock.now.getTime() + 86_400_001));
    expect(await db.select().from(writingDrafts).where(eq(writingDrafts.identityId, e.sasha.id))).toEqual([]);
  });
});

describe('WritingService with credits', () => {
  const noImages: CreateRequest = { ...input, images: [] };
  const spends = async () => (await db.select().from(creditSpends)).map((r) => r.action);

  async function paid(balance: number) {
    const c = await creditsEnv(db, balance);
    return { ...(await env(c.credits)), ...c };
  }

  it('refuses with no credits, without calling the model, and writes no ai_calls row, only an info log', async () => {
    const c = await creditsEnv(db, 0);
    const e = await env(c.credits);
    const lines: string[] = [];
    const service = new WritingService({
      writer: e.writer,
      drafts: new WritingDrafts(db),
      ledger: e.ledger,
      audit: e.audit,
      logger: createLogger('info', { write: (line: string) => void lines.push(line) }),
      settings: () => e.settings.get('writing'),
      clock: () => e.clock.now,
      stopwatch: () => 0,
      credits: c.credits,
    });
    expect(await service.write(e.req({ input: noImages }))).toEqual({ kind: 'no_credits' });
    expect(e.writer.calls).toHaveLength(0);
    expect(await db.select().from(aiCalls)).toEqual([]);
    expect(await spends()).toEqual([]);
    expect(lines.join('\n')).toContain('"reason":"no_credits"');
  });

  it('refuses a screenshot when the balance covers only a plain draft', async () => {
    const e = await paid(1);
    expect(await e.service.write(e.req())).toEqual({ kind: 'no_credits' });
    expect(e.writer.calls).toHaveLength(0);
    expect(await e.store.balance()).toMatchObject({ balance: 1, reserved: 0 });
  });

  it('spends one credit on a draft without a screenshot', async () => {
    const e = await paid(3);
    expect((await e.service.write(e.req({ input: noImages }))).kind).toBe('written');
    expect(await e.store.balance()).toMatchObject({ balance: 2, reserved: 0 });
    expect(await spends()).toEqual(['writing']);
  });

  it('spends two credits on a draft with a screenshot', async () => {
    const e = await paid(3);
    expect((await e.service.write(e.req())).kind).toBe('written');
    expect(await e.store.balance()).toMatchObject({ balance: 1, reserved: 0 });
    expect(await spends()).toEqual(['writing_screenshot']);
  });

  it('gives the credits back when the model refuses, cuts, fails or the draft is invalid', async () => {
    const e = await paid(5);
    const results: WritingResult[] = [
      { kind: 'refused', category: null, usage: usage(0.01) },
      { kind: 'truncated', usage: usage(0.01) },
      { kind: 'unavailable', reason: 'timeout' },
      { kind: 'misconfigured', reason: 'AuthenticationError (HTTP 401)' },
    ];
    for (const result of results) {
      e.writer.queue.push(result);
      expect((await e.service.write(e.req())).kind).not.toBe('written');
      expect(await e.store.balance()).toMatchObject({ balance: 5, reserved: 0 });
    }
    expect(await spends()).toEqual([]);
  });

  it('gives the credits back when the draft cannot be saved', async () => {
    const c = await creditsEnv(db, 5);
    const e = await env(c.credits);
    class FailingDrafts extends WritingDrafts {
      override async create(): Promise<never> {
        throw new Error('insert failed');
      }
    }
    const service = new WritingService({
      writer: e.writer,
      drafts: new FailingDrafts(db),
      ledger: e.ledger,
      audit: e.audit,
      logger: e.logger,
      settings: () => e.settings.get('writing'),
      clock: () => e.clock.now,
      stopwatch: () => 0,
      credits: c.credits,
    });
    expect(await service.write(e.req())).toEqual({ kind: 'unavailable' });
    expect(await c.store.balance()).toMatchObject({ balance: 5, reserved: 0 });
    expect(await spends()).toEqual([]);
  });

  it('keeps the saved draft, releases once and warns when the commit of the spend fails', async () => {
    const c = await creditsEnv(db, 5);
    const e = await env(c.credits);
    const lines: string[] = [];
    const release = vi.fn((action: Parameters<CreditsService['release']>[0]) => c.credits.release(action));
    const service = new WritingService({
      writer: e.writer,
      drafts: new WritingDrafts(db),
      ledger: e.ledger,
      audit: e.audit,
      logger: createLogger('info', { write: (line: string) => void lines.push(line) }),
      settings: () => e.settings.get('writing'),
      clock: () => e.clock.now,
      stopwatch: () => 0,
      credits: {
        reserve: (action) => c.credits.reserve(action),
        release,
        commit: async () => {
          throw new Error('commit failed');
        },
      },
    });
    expect((await service.write(e.req({ input: noImages }))).kind).toBe('written');
    expect(await db.select().from(writingDrafts)).toHaveLength(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith('writing');
    expect(await c.store.balance()).toMatchObject({ balance: 5, reserved: 0 });
    expect(await spends()).toEqual([]);
    const log = lines.join('\n');
    expect(log).toContain('could not record the credits spent');
    expect(log).not.toContain('PLATFORM_TOKEN');
  });

  it('gives the credits back when the writer throws', async () => {
    const e = await paid(5);
    const boom = Promise.reject<WritingResult>(new Error('boom'));
    boom.catch(() => {});
    e.writer.queue.push(boom);
    await expect(e.service.write(e.req())).rejects.toThrow('boom');
    expect(await e.store.balance()).toMatchObject({ balance: 5, reserved: 0 });
    expect((await e.service.write(e.req())).kind).toBe('written');
  });

  it('never reserves for a request stopped by the hourly limit or busy', async () => {
    const e = await paid(100);
    for (let i = 0; i < 10; i++)
      expect((await e.service.write(e.req({ input: noImages }))).kind).toBe('written');
    const before = await e.store.balance();
    expect((await e.service.write(e.req({ input: noImages }))).kind).toBe('limited');
    expect(await e.store.balance()).toEqual(before);
  });

  it('works as before without the credits', async () => {
    const e = await env(null);
    expect((await e.service.write(e.req())).kind).toBe('written');
    expect(await db.select().from(creditSpends)).toEqual([]);
  });
});
