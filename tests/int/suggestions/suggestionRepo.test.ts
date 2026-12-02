import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { suggestions } from '../../../src/core/db/schema.ts';
import { SuggestionRepo } from '../../../src/modules/suggestions/suggestionRepo.ts';
import type { NewSuggestion } from '../../../src/modules/suggestions/types.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NOW = new Date('2026-12-01T10:00:00Z');
const MINUTE = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
const input = (over: Partial<NewSuggestion> = {}): NewSuggestion => ({
  allianceId: null,
  authorId: testIdentity('u1'),
  anonymous: false,
  title: 'More bear traps',
  body: 'Twice a day',
  authorName: 'Frosty',
  now: NOW,
  ...over,
});
const attachAs = (prefix = 't') => vi.fn(async (id: number) => `${prefix}${id}`);

/** Transactions waiting for an advisory lock right now. */
async function waitingOnLock(): Promise<number> {
  const res = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted
      and database = (select oid from pg_database where datname = current_database())
      and classid = 2026200`,
  );
  return res.rows[0]?.n ?? 0;
}

describe('SuggestionRepo', () => {
  it('creates the suggestion with its post and finds it by id and by post', async () => {
    const repo = new SuggestionRepo(db);
    const attach = attachAs();
    const result = await repo.create(input(), attach);
    expect(attach).toHaveBeenCalledWith(1);
    expect(result).toEqual({
      kind: 'created',
      suggestion: {
        id: 1,
        allianceId: null,
        authorId: testIdentity('u1'),
        anonymous: false,
        title: 'More bear traps',
        body: 'Twice a day',
        authorName: 'Frosty',
        status: 'open',
        statusReason: null,
        threadId: 't1',
        createdAt: NOW,
      },
    });
    expect((await repo.byThread('t1'))?.id).toBe(1);
    expect(await repo.get(2)).toBeNull();
    expect(await repo.lastCreatedAt(testIdentity('u1'))).toEqual(NOW);
    expect(await repo.lastCreatedAt(testIdentity('u2'))).toBeNull();
  });

  it('allows one suggestion every 10 minutes per author', async () => {
    const repo = new SuggestionRepo(db);
    await repo.create(input(), attachAs());
    const attach = attachAs();
    expect(await repo.create(input({ now: at(9) }), attach)).toEqual({ kind: 'tooSoon', retryAt: at(10) });
    expect(attach).not.toHaveBeenCalled();
    expect((await repo.create(input({ authorId: testIdentity('u2'), now: at(9) }), attachAs())).kind).toBe(
      'created',
    );
    expect((await repo.create(input({ now: at(10) }), attachAs())).kind).toBe('created');
    expect(await repo.lastCreatedAt(testIdentity('u1'))).toEqual(at(10));
  });

  it('serialises two submits of the same author: the second waits on the lock, then is too soon', async () => {
    const repo = new SuggestionRepo(db);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const attach = vi.fn(async (id: number) => {
      await held;
      return `t${id}`;
    });
    const first = repo.create(input(), attach);
    const second = repo.create(input(), attach);
    try {
      // The holder is parked on `held` inside attach and the other transaction is blocked on the lock.
      await vi.waitFor(
        async () => {
          expect(attach).toHaveBeenCalledTimes(1);
          expect(await waitingOnLock()).toBe(1);
        },
        { timeout: 5000 },
      );
    } finally {
      release();
    }
    const results = await Promise.all([first, second]);
    expect(results.map((r) => r.kind).sort()).toEqual(['created', 'tooSoon']);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(await db.select().from(suggestions)).toHaveLength(1);
  });

  it('leaves nothing behind when the post cannot be created, so the author can try again at once', async () => {
    const repo = new SuggestionRepo(db);
    await expect(
      repo.create(input(), async () => {
        throw new Error('discord down');
      }),
    ).rejects.toThrow('discord down');
    expect(await db.select().from(suggestions)).toEqual([]);
    expect((await repo.create(input(), attachAs())).kind).toBe('created');
  });

  it('keeps one vote per user: the other button changes it, the same one removes it', async () => {
    const repo = new SuggestionRepo(db);
    await repo.create(input(), attachAs());
    expect(await repo.counts(1)).toEqual({ up: 0, down: 0 });
    expect(await repo.vote(1, testIdentity('u2'), 1)).toBe(1);
    expect(await repo.vote(1, testIdentity('u3'), 1)).toBe(1);
    expect(await repo.vote(1, testIdentity('u1'), -1)).toBe(-1);
    expect(await repo.counts(1)).toEqual({ up: 2, down: 1 });
    expect(await repo.vote(1, testIdentity('u2'), -1)).toBe(-1);
    expect(await repo.counts(1)).toEqual({ up: 1, down: 2 });
    expect(await repo.vote(1, testIdentity('u2'), -1)).toBeNull();
    expect(await repo.counts(1)).toEqual({ up: 1, down: 1 });
  });

  it('saves a status only when applying it on Discord works', async () => {
    const repo = new SuggestionRepo(db);
    await repo.create(input(), attachAs());
    await expect(
      repo.setStatus(1, 'rejected', 'No', async () => {
        throw new Error('discord down');
      }),
    ).rejects.toThrow('discord down');
    expect(await repo.get(1)).toMatchObject({ status: 'open', statusReason: null });
    await repo.vote(1, testIdentity('u9'), -1);
    const apply = vi.fn(async () => undefined);
    expect(await repo.setStatus(1, 'accepted', 'Good idea', apply)).toMatchObject({
      status: 'accepted',
      statusReason: 'Good idea',
    });
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: 1, status: 'accepted' }), {
      up: 0,
      down: 1,
    });
    expect(await repo.get(1)).toMatchObject({ status: 'accepted', statusReason: 'Good idea' });
    expect(await repo.setStatus(99, 'done', null, apply)).toBeNull();
  });

  it("deletes a user's votes and says which suggestions had one", async () => {
    const repo = new SuggestionRepo(db);
    await repo.create(input(), attachAs());
    await repo.create(input({ authorId: testIdentity('u2') }), attachAs());
    await repo.create(input({ authorId: testIdentity('u3') }), attachAs());
    await repo.vote(3, testIdentity('u9'), 1);
    await repo.vote(1, testIdentity('u9'), -1);
    await repo.vote(1, testIdentity('u8'), 1);
    expect(await repo.deleteVotesOf(testIdentity('u9'))).toEqual([1, 3]);
    expect(await repo.counts(1)).toEqual({ up: 1, down: 0 });
    expect(await repo.deleteVotesOf(testIdentity('u9'))).toEqual([]);
  });
});
