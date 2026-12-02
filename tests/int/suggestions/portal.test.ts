import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, suggestions } from '../../../src/core/db/schema.ts';
import { auditOrigin } from '../../../src/core/audit.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { statusDm } from '../../../src/modules/suggestions/render.ts';
import { idea, MINUTE, NOW, plus, suggestionsEnv } from '../helpers/suggestionsEnv.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function env() {
  const e = await suggestionsEnv(db);
  const sasha = await e.portalMember('sasha', e.elm.id, 'Sasha');
  const r5 = await e.member('r5', e.elm.id, 'R5', '200000009');
  const votes = (threadId: string) => {
    const row = e.gw.messages.get(threadId)?.payload.components?.[0]?.toJSON() as
      { components: { label?: string }[] } | undefined;
    return row?.components.slice(0, 2).map((c) => c.label);
  };
  return { ...e, sasha, r5, votes };
}

const keyOf = async (run: Promise<unknown>) => {
  const err = await run.then(
    () => null,
    (x: unknown) => x,
  );
  expect(err).toBeInstanceOf(UserFacingError);
  return (err as UserFacingError).detail;
};

describe('suggestions from the portal', () => {
  it('signs a suggestion of a member without Discord as "by {nickname} (portal)"', async () => {
    const e = await env();
    const row = await e.service.create(e.sasha.actor, idea, NOW);
    expect(row.authorName).toBe('Sasha (portal)');
    expect(e.shown(row.threadId)).toContain('by Sasha (portal)');
  });

  it('does not name the author of an anonymous one anywhere, not even "via portal"', async () => {
    const e = await env();
    const row = await auditOrigin.run('portal', () =>
      e.service.create(e.sasha.actor, { ...idea, anonymous: true }, NOW),
    );
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'suggestion.create'));
    expect(audit?.actorId).toBeNull();
    expect(audit?.details).not.toHaveProperty('via');
    const line = e.posted.at(-1);
    // A line that is there and says what happened: an empty log would pass the two checks below by itself.
    expect(line).toContain('suggestion');
    expect(line).not.toContain('Sasha');
    expect(line).not.toContain('portal');
    expect(e.shown(row.threadId)).toContain('by Anonymous member');
    expect(e.shown(row.threadId)).not.toContain('Sasha');
  });

  it('still records "via" for a signed suggestion made from the portal', async () => {
    const e = await env();
    await auditOrigin.run('portal', () => e.service.create(e.sasha.actor, idea, NOW));
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'suggestion.create'));
    expect(audit?.details).toMatchObject({ via: 'portal' });
  });

  it('sets, changes and takes away an explicit vote, and redraws the post', async () => {
    const e = await env();
    const row = await e.service.create(e.sasha.actor, idea, NOW);
    expect(await e.service.setVote(e.sasha.actor, row.id, 1)).toBe(1);
    expect(await e.suggestionRepo.counts(row.id)).toEqual({ up: 1, down: 0 });
    expect(e.votes(row.threadId)).toEqual(['👍 1', '👎 0']);
    // The same value again changes nothing.
    expect(await e.service.setVote(e.sasha.actor, row.id, 1)).toBe(1);
    expect(await e.suggestionRepo.counts(row.id)).toEqual({ up: 1, down: 0 });
    expect(await e.service.setVote(e.sasha.actor, row.id, -1)).toBe(-1);
    expect(await e.suggestionRepo.counts(row.id)).toEqual({ up: 0, down: 1 });
    expect(e.votes(row.threadId)).toEqual(['👍 0', '👎 1']);
    expect(await e.service.setVote(e.sasha.actor, row.id, null)).toBeNull();
    expect(await e.suggestionRepo.voteOf(row.id, e.sasha.person.id)).toBeNull();
    expect(e.votes(row.threadId)).toEqual(['👍 0', '👎 0']);
  });

  it('refuses a vote on a closed suggestion and on a deleted post, with the key of the error', async () => {
    const e = await env();
    const row = await e.service.create(e.sasha.actor, idea, NOW);
    await db.update(suggestions).set({ status: 'done' }).where(eq(suggestions.id, row.id));
    expect((await keyOf(e.service.setVote(e.sasha.actor, row.id, 1)))?.key).toBe('suggestions.votesClosed');
    await db.update(suggestions).set({ status: 'open' }).where(eq(suggestions.id, row.id));
    await e.gw.deletePost(row.threadId);
    expect((await keyOf(e.service.setVote(e.sasha.actor, row.id, 1)))?.key).toBe('suggestions.postGone');
  });

  it('tells the author without Discord the new status, with no DM', async () => {
    const e = await env();
    const row = await e.service.create(e.sasha.actor, idea, NOW);
    await e.service.setStatus(e.r5, row.id, 'accepted', 'Good idea');
    expect(e.told).toEqual([
      {
        kind: 'suggestion.status',
        suggestionId: row.id,
        identityId: e.sasha.person.id,
        title: 'More bear traps',
        status: 'accepted',
        reason: 'Good idea',
      },
    ]);
    expect(e.gw.dms).toEqual([]);
  });

  it('keeps the DM and sends no notice for an author with Discord', async () => {
    const e = await env();
    const author = await e.member('m1', e.elm.id, 'R2', '200000001');
    const row = await e.service.create(author, idea, NOW);
    await e.service.setStatus(e.r5, row.id, 'accepted', 'Good idea');
    expect(e.gw.dms).toEqual([
      { userId: 'm1', payload: statusDm('More bear traps', 'accepted', 'Good idea') },
    ]);
    expect(e.told).toEqual([]);
  });

  it('tells only the author of an anonymous suggestion', async () => {
    const e = await env();
    const row = await e.service.create(e.sasha.actor, { ...idea, anonymous: true }, NOW);
    await e.service.setStatus(e.r5, row.id, 'accepted', 'Good idea');
    expect(e.told).toHaveLength(1);
    expect(e.told[0]).toMatchObject({ kind: 'suggestion.status', identityId: e.sasha.person.id });
  });

  it("applies today's limits and gives each error its key", async () => {
    const e = await env();
    const a = e.sasha.actor;
    const first = await e.service.create(a, idea, NOW);
    const soon = await keyOf(e.service.create(a, idea, plus(NOW, MINUTE)));
    expect(soon).toEqual({
      key: 'suggestions.tooSoon',
      params: { time: plus(NOW, 10 * MINUTE).toISOString() },
    });
    const later = plus(NOW, 11 * MINUTE);
    expect((await keyOf(e.service.create(a, { ...idea, title: ' ' }, later)))?.key).toBe(
      'suggestions.invalidTitle',
    );
    expect((await keyOf(e.service.create(a, { ...idea, description: 'x'.repeat(2001) }, later)))?.key).toBe(
      'suggestions.invalidDescription',
    );
    expect((await keyOf(e.service.setStatus(e.r5, first.id, 'open', 'x'.repeat(501))))?.key).toBe(
      'suggestions.invalidReason',
    );
    expect((await keyOf(e.service.setVote(a, 99, 1)))?.key).toBe('suggestions.notFound');
    e.gw.addMember('guest');
    expect((await keyOf(e.service.setVote(actorOf(0, null, 'guest'), first.id, 1)))?.key).toBe(
      'suggestions.membersOnly',
    );
  });
});
