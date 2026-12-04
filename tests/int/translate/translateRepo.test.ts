import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { translationReplies, translationRequests, translations } from '../../../src/core/db/schema.ts';
import { TranslateRepo } from '../../../src/modules/translate/translateRepo.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NOW = new Date('2026-12-01T10:00:00Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

const kept = (over: Partial<Parameters<TranslateRepo['keep']>[0]> = {}) => ({
  messageId: 'm1',
  targetLang: 'Italian',
  authorId: testIdentity('author'),
  sourceHash: 'h1',
  sourceLang: 'Spanish',
  alreadyInTarget: false,
  text: 'Ciao',
  createdAt: NOW,
  ...over,
});

describe('TranslateRepo', () => {
  it('finds a kept translation of the same text only, and replaces it when the message changes', async () => {
    const repo = new TranslateRepo(db);
    expect(await repo.cached('m1', 'Italian', 'h1')).toBeNull();
    await repo.keep(kept());
    expect(await repo.cached('m1', 'Italian', 'h1')).toEqual({
      sourceLang: 'Spanish',
      alreadyInTarget: false,
      text: 'Ciao',
    });
    expect(await repo.cached('m1', 'German', 'h1')).toBeNull();
    // The message was edited: its old translation does not count.
    expect(await repo.cached('m1', 'Italian', 'h2')).toBeNull();
    await repo.keep(kept({ sourceHash: 'h2', text: 'Ciao a tutti' }));
    expect(await repo.cached('m1', 'Italian', 'h2')).toMatchObject({ text: 'Ciao a tutti' });
    expect(await db.select().from(translations)).toHaveLength(1);
  });

  it('counts two requests of the same person on the same hourly limit and erases them with their messages', async () => {
    const repo = new TranslateRepo(db);
    const person = testIdentity('u1');
    await repo.addRequest(person, plus(NOW, -MINUTE));
    await repo.addRequest(person, NOW);
    await repo.addRequest(testIdentity('u2'), NOW);
    await repo.keep(kept({ messageId: 'm1', authorId: person }));
    await repo.keep(kept({ messageId: 'm2', authorId: testIdentity('u2') }));
    expect(await repo.requestsSince(person, plus(NOW, -60 * MINUTE))).toBe(2);
    await repo.eraseUser(person);
    expect(await repo.requestsSince(person, plus(NOW, -60 * MINUTE))).toBe(0);
    expect((await db.select().from(translations)).map((t) => t.authorId)).toEqual([testIdentity('u2')]);
    expect((await db.select().from(translationRequests)).map((r) => r.identityId)).toEqual([
      testIdentity('u2'),
    ]);
  });

  it('counts the requests of one user since a time', async () => {
    const repo = new TranslateRepo(db);
    await repo.addRequest(testIdentity('u1'), plus(NOW, -61 * MINUTE));
    await repo.addRequest(testIdentity('u1'), plus(NOW, -59 * MINUTE));
    await repo.addRequest(testIdentity('u1'), NOW);
    await repo.addRequest(testIdentity('u2'), NOW);
    expect(await repo.requestsSince(testIdentity('u1'), plus(NOW, -60 * MINUTE))).toBe(2);
    expect(await repo.requestsSince(testIdentity('u3'), plus(NOW, -60 * MINUTE))).toBe(0);
  });

  it('adds the usage of every call to its month, also when calls end together', async () => {
    const repo = new TranslateRepo(db);
    expect(await repo.usage('2026-12-01')).toBeNull();
    const call = { inputTokens: 900, outputTokens: 60, costUsd: 0.00012 };
    await Promise.all(Array.from({ length: 10 }, () => repo.addUsage('2026-12-01', call)));
    const row = await repo.addUsage('2026-12-01', call);
    expect(row).toEqual({
      month: '2026-12-01',
      feature: 'translate',
      inputTokens: 9900,
      outputTokens: 660,
      costUsd: 0.00132,
      warnedAt: null,
      exhaustedAt: null,
    });
    await repo.addUsage('2027-01-01', call);
    expect((await repo.usage('2027-01-01'))?.costUsd).toBe(0.00012);
  });

  it('marks the alerts of a month once', async () => {
    const repo = new TranslateRepo(db);
    await repo.addUsage('2026-12-01', { inputTokens: 1, outputTokens: 1, costUsd: 1 });
    expect(await repo.markWarned('2026-12-01', NOW)).toBe(true);
    expect(await repo.markWarned('2026-12-01', NOW)).toBe(false);
    const marks = await Promise.all([1, 2, 3].map(() => repo.markExhausted('2026-12-01', NOW)));
    expect(marks.filter(Boolean)).toHaveLength(1);
    expect(await repo.usage('2026-12-01')).toMatchObject({ warnedAt: NOW, exhaustedAt: NOW });
    expect(await repo.markWarned('2027-01-01', NOW)).toBe(false);
  });

  it('lets one of two callers at the same time send an alert, and starts again the next month', async () => {
    const repo = new TranslateRepo(db);
    const cost = { inputTokens: 1, outputTokens: 1, costUsd: 1 };
    await repo.addUsage('2026-12-01', cost);
    const marks = await Promise.all([repo.markWarned('2026-12-01', NOW), repo.markWarned('2026-12-01', NOW)]);
    expect(marks.sort()).toEqual([false, true]);
    const january = new Date('2027-01-01T00:00:00Z');
    await repo.addUsage('2027-01-01', cost);
    expect(await repo.markWarned('2027-01-01', january)).toBe(true);
    expect(await repo.markExhausted('2027-01-01', january)).toBe(true);
    expect(await repo.usage('2026-12-01')).toMatchObject({ warnedAt: NOW, exhaustedAt: null });
  });

  it('frees the mark of an alert that was not posted, and only that mark', async () => {
    const repo = new TranslateRepo(db);
    await repo.addUsage('2026-12-01', { inputTokens: 1, outputTokens: 1, costUsd: 1 });
    expect(await repo.markWarned('2026-12-01', NOW)).toBe(true);
    expect(await repo.markExhausted('2026-12-01', NOW)).toBe(true);
    // A mark of another time is not this caller's: it stays.
    await repo.releaseAlert('2026-12-01', 'warned', plus(NOW, MINUTE));
    expect(await repo.markWarned('2026-12-01', NOW)).toBe(false);
    await repo.releaseAlert('2026-12-01', 'warned', NOW);
    expect(await repo.usage('2026-12-01')).toMatchObject({ warnedAt: null, exhaustedAt: NOW });
    expect(await repo.markWarned('2026-12-01', plus(NOW, MINUTE))).toBe(true);
    await repo.releaseAlert('2026-12-01', 'exhausted', NOW);
    expect(await repo.markExhausted('2026-12-01', plus(NOW, MINUTE))).toBe(true);
  });

  it('lets one public translation of a message per language be on show, and takes over a stale one', async () => {
    const repo = new TranslateRepo(db);
    const stale = plus(NOW, -15 * MINUTE);
    const claims = await Promise.all(
      [1, 2, 3, 4, 5].map(() => repo.claimReply('m1', 'Italian', 'c1', NOW, stale)),
    );
    // The token of a claim is the time it was taken.
    expect(claims.filter((c) => c !== null)).toEqual([NOW]);
    expect(await repo.claimReply('m1', 'German', 'c1', NOW, stale)).toEqual(NOW);
    await repo.setReply('m1', 'Italian', NOW, 'r1');
    expect(await repo.claimReply('m1', 'Italian', 'c1', plus(NOW, MINUTE), stale)).toBeNull();
    // 20 minutes later the claim is stale (the bot stopped before deleting r1): taken over.
    const later = plus(NOW, 20 * MINUTE);
    expect(await repo.claimReply('m1', 'Italian', 'c1', later, plus(later, -15 * MINUTE))).toEqual(later);
    expect(await db.select().from(translationReplies)).toContainEqual({
      messageId: 'm1',
      targetLang: 'Italian',
      channelId: 'c1',
      replyId: null,
      createdAt: later,
    });
    await repo.releaseReply('m1', 'Italian', later);
    await repo.releaseReply('m1', 'German', NOW);
    expect(await db.select().from(translationReplies)).toEqual([]);
  });

  it('lets a flow whose claim was taken over touch neither the reply id nor the claim of the newer one', async () => {
    const repo = new TranslateRepo(db);
    const old = await repo.claimReply('m1', 'Italian', 'c1', NOW, plus(NOW, -15 * MINUTE));
    const later = plus(NOW, 20 * MINUTE);
    const newer = await repo.claimReply('m1', 'Italian', 'c1', later, plus(later, -15 * MINUTE));
    expect([old, newer]).toEqual([NOW, later]);
    // The old flow ends late: its reply id and its release do nothing to the newer claim.
    await repo.setReply('m1', 'Italian', NOW, 'r-old');
    await repo.releaseReply('m1', 'Italian', NOW);
    expect(await db.select().from(translationReplies)).toEqual([
      { messageId: 'm1', targetLang: 'Italian', channelId: 'c1', replyId: null, createdAt: later },
    ]);
    await repo.setReply('m1', 'Italian', later, 'r-new');
    expect(await db.select({ replyId: translationReplies.replyId }).from(translationReplies)).toEqual([
      { replyId: 'r-new' },
    ]);
    await repo.releaseReply('m1', 'Italian', later);
    expect(await db.select().from(translationReplies)).toEqual([]);
  });

  it('purges old translations, requests and claims', async () => {
    const repo = new TranslateRepo(db);
    await repo.keep(kept({ messageId: 'old', createdAt: plus(NOW, -31 * DAY) }));
    await repo.keep(kept({ messageId: 'new', createdAt: plus(NOW, -29 * DAY) }));
    await repo.addRequest(testIdentity('u1'), plus(NOW, -2 * DAY));
    await repo.addRequest(testIdentity('u1'), plus(NOW, -MINUTE));
    await repo.claimReply('m1', 'Italian', 'c1', plus(NOW, -2 * DAY), plus(NOW, -3 * DAY));
    expect(await repo.purge(plus(NOW, -30 * DAY), plus(NOW, -DAY))).toEqual({ translations: 1, requests: 1 });
    expect((await db.select().from(translations)).map((t) => t.messageId)).toEqual(['new']);
    expect(await db.select().from(translationReplies)).toEqual([]);
  });

  it('erases the translations of what a user wrote and their requests', async () => {
    const repo = new TranslateRepo(db);
    await repo.keep(kept({ messageId: 'm1', authorId: testIdentity('u1') }));
    await repo.keep(kept({ messageId: 'm2', authorId: testIdentity('u2') }));
    await repo.addRequest(testIdentity('u1'), NOW);
    await repo.addRequest(testIdentity('u2'), NOW);
    await repo.eraseUser(testIdentity('u1'));
    expect((await db.select().from(translations)).map((t) => t.authorId)).toEqual([testIdentity('u2')]);
    expect((await db.select().from(translationRequests)).map((r) => r.identityId)).toEqual([
      testIdentity('u2'),
    ]);
  });
});
