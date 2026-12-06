import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { aiCalls, identities, writingDrafts } from '../../../src/core/db/schema.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const payload = {
  language: 'en',
  title: 'T',
  tagIds: [],
  messages: ['m'],
  changes: [],
  questions: [],
  current: null,
};
const AT = new Date('2026-12-06T10:00:00Z');

describe('migration 0024: the drafts of the writing help', () => {
  it('keeps a draft with its call, and only the kinds and origins it knows', async () => {
    const sasha = await portalPerson(db, 'sasha');
    const [call] = await db
      .insert(aiCalls)
      .values({
        at: AT,
        feature: 'writing',
        model: 'claude-sonnet-5-5',
        effort: 'high',
        identityId: sasha.id,
        outcome: 'ok',
      })
      .returning({ id: aiCalls.id });
    const base = {
      identityId: sasha.id,
      kind: 'create' as const,
      origin: 'portal' as const,
      forumId: '310000000000000001',
      payload,
      expiresAt: new Date(AT.getTime() + 86_400_000),
    };
    const [row] = await db
      .insert(writingDrafts)
      .values({ ...base, callId: call!.id })
      .returning();
    expect(row).toMatchObject({ postId: null, publishedPostId: null, callId: call!.id });
    expect(row?.id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(db.insert(writingDrafts).values({ ...base, kind: 'edit' as never })).rejects.toThrow();
    await expect(db.insert(writingDrafts).values({ ...base, origin: 'web' as never })).rejects.toThrow();
    const indexes = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where tablename = 'writing_drafts'`,
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual(
      expect.arrayContaining(['writing_drafts_expires', 'writing_drafts_identity']),
    );
  });

  it('goes with the person, and forgets its call when the call goes', async () => {
    const sasha = await portalPerson(db, 'sasha');
    const olga = await portalPerson(db, 'olga');
    const [call] = await db
      .insert(aiCalls)
      .values({
        at: AT,
        feature: 'writing',
        model: 'claude-sonnet-5-5',
        effort: 'high',
        identityId: sasha.id,
        outcome: 'ok',
      })
      .returning({ id: aiCalls.id });
    const row = (identityId: typeof sasha.id) => ({
      identityId,
      kind: 'create' as const,
      origin: 'draft' as const,
      forumId: '310000000000000001',
      payload,
      callId: call!.id,
      expiresAt: AT,
    });
    await db.insert(writingDrafts).values([row(sasha.id), row(olga.id)]);
    await db.delete(aiCalls).where(eq(aiCalls.id, call!.id));
    expect((await db.select().from(writingDrafts)).map((d) => d.callId)).toEqual([null, null]);
    await db.delete(identities).where(eq(identities.id, olga.id));
    expect(await db.select({ who: writingDrafts.identityId }).from(writingDrafts)).toEqual([
      { who: sasha.id },
    ]);
  });
});
