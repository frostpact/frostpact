import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { DRAFT_TTL_MS, WritingDrafts, type NewDraft } from '../../../src/modules/writing/drafts.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const AT = new Date('2026-12-06T10:00:00Z');
const ID = '2b0c1c7e-6a52-4c39-9f6a-3f1d2c0e5a11';

async function draft(over: Partial<NewDraft> = {}): Promise<NewDraft> {
  const sasha = await portalPerson(db, 'sasha');
  return {
    id: ID,
    identityId: sasha.id,
    kind: 'create',
    origin: 'portal',
    forumId: '310000000000000001',
    postId: null,
    payload: {
      language: 'en',
      title: 'T',
      tagIds: ['11'],
      messages: ['m'],
      changes: [],
      questions: ['q?'],
      current: null,
    },
    callId: null,
    createdAt: AT,
    ...over,
  };
}

describe('WritingDrafts', () => {
  it('keeps a draft for a day and gives it back', async () => {
    const drafts = new WritingDrafts(db);
    const made = await drafts.create(await draft());
    expect(made.expiresAt).toEqual(new Date(AT.getTime() + DRAFT_TTL_MS));
    expect(await drafts.get(ID)).toEqual(made);
    expect(await drafts.get('not-a-uuid')).toBeNull();
    expect(await drafts.get('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('marks a draft published with its post', async () => {
    const drafts = new WritingDrafts(db);
    await drafts.create(await draft());
    await drafts.markPublished(ID, '310000000000000009');
    expect((await drafts.get(ID))?.publishedPostId).toBe('310000000000000009');
  });

  it('purges the drafts past their time and erases those of a person', async () => {
    const drafts = new WritingDrafts(db);
    const old = await draft();
    await drafts.create(old);
    await drafts.create({
      ...old,
      id: '3c1d2d8f-7b63-4d4a-8a7b-4a2e3d1f6b22',
      createdAt: new Date(AT.getTime() + 3_600_000),
    });
    expect(await drafts.purge(new Date(AT.getTime() + DRAFT_TTL_MS + 1))).toBe(1);
    expect(await drafts.get(ID)).toBeNull();
    await drafts.eraseUser(old.identityId);
    expect(await drafts.get('3c1d2d8f-7b63-4d4a-8a7b-4a2e3d1f6b22')).toBeNull();
  });
});
