import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { interactionSessions } from '../../../src/core/db/schema.ts';
import { SessionStore } from '../../../src/core/sessions.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const NOW = new Date('2026-12-01T12:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

describe('SessionStore', () => {
  it('gives the data back to its owner only, for the same kind', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'events.wizard', { step: 1 }, NOW);
    expect(await store.get(id, 'u1', 'events.wizard', minutes(1))).toEqual({ step: 1 });
    expect(await store.get(id, 'u2', 'events.wizard', minutes(1))).toBeNull();
    expect(await store.get(id, 'u1', 'other.kind', minutes(1))).toBeNull();
  });

  it('expires after 15 idle minutes, and each save gives 15 more', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'k', { step: 1 }, NOW);
    expect(await store.get(id, 'u1', 'k', minutes(15))).toBeNull();
    const again = await store.create('u1', 'k', { step: 1 }, NOW);
    await store.save(again, { step: 2 }, minutes(10));
    expect(await store.get(again, 'u1', 'k', minutes(24))).toEqual({ step: 2 });
    expect(await store.get(again, 'u1', 'k', minutes(25))).toBeNull();
  });

  it('forgets removed sessions and ignores ids that are not uuids', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'k', {}, NOW);
    await store.remove(id);
    expect(await store.get(id, 'u1', 'k', NOW)).toBeNull();
    expect(await store.get('not-a-uuid', 'u1', 'k', NOW)).toBeNull();
    await expect(store.remove('not-a-uuid')).resolves.toBeUndefined();
  });

  it('deletes expired sessions when it creates a new one', async () => {
    const store = new SessionStore(db);
    await store.create('u1', 'k', {}, NOW);
    await store.create('u2', 'k', {}, minutes(16));
    expect((await db.select().from(interactionSessions)).map((r) => r.discordUserId)).toEqual(['u2']);
  });

  it('purges the expired sessions and keeps the live ones', async () => {
    const store = new SessionStore(db);
    await store.create('old', 'k', {}, NOW);
    const live = await store.create('live', 'k', {}, minutes(10));
    await store.purgeExpired(minutes(16));
    expect((await db.select().from(interactionSessions)).map((r) => r.id)).toEqual([live]);
  });

  it('claims a session once: the data goes to the first claim only', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'k', { step: 3 }, NOW);
    expect(await store.claim(id, 'u1', 'k', minutes(1))).toEqual({ step: 3 });
    expect(await store.claim(id, 'u1', 'k', minutes(1))).toBeNull();
    expect(await store.get(id, 'u1', 'k', minutes(1))).toBeNull();
  });

  it('does not claim sessions of another user, another kind, expired or with a bad id', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'k', {}, NOW);
    expect(await store.claim(id, 'u2', 'k', minutes(1))).toBeNull();
    expect(await store.claim(id, 'u1', 'other', minutes(1))).toBeNull();
    expect(await store.claim(id, 'u1', 'k', minutes(15))).toBeNull();
    expect(await store.claim('not-a-uuid', 'u1', 'k', minutes(1))).toBeNull();
    expect(await store.claim(id, 'u1', 'k', minutes(1))).toEqual({});
  });

  it('can restore a claimed session with save', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'k', { a: 1 }, NOW);
    await store.claim(id, 'u1', 'k', minutes(1));
    await store.save(id, { a: 1 }, minutes(2));
    expect(await store.get(id, 'u1', 'k', minutes(3))).toEqual({ a: 1 });
  });

  it('claims once whatever the order of the clocks of two concurrent claims', async () => {
    const store = new SessionStore(db);
    const id = await store.create('u1', 'k', {}, NOW);
    expect(await store.claim(id, 'u1', 'k', minutes(5))).toEqual({});
    expect(await store.claim(id, 'u1', 'k', minutes(1))).toBeNull();
  });
});
