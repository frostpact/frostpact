import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { suggestions } from '../../../src/core/db/schema.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { idea, NOW, suggestionsEnv } from '../helpers/suggestionsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function env() {
  const e = await suggestionsEnv(db);
  const author = await e.member('m1', e.elm.id, 'R2', '200000001');
  const voter = await e.member('m2', e.abc.id, 'R1', '200000002');
  const suggestion = await e.service.create(author, idea, NOW);
  /** The labels of the vote buttons on the first message of a post. */
  const votes = (threadId = suggestion.threadId) => {
    const row = e.gw.messages.get(threadId)?.payload.components?.[0]?.toJSON() as
      { components: { label?: string }[] } | undefined;
    return row?.components.slice(0, 2).map((c) => c.label);
  };
  return { ...e, author, voter, suggestion, votes };
}

describe('SuggestionService.vote', () => {
  it('keeps one vote per user on the first message: the other button changes it, the same one removes it', async () => {
    const e = await env();
    const id = e.suggestion.id;
    expect(await e.service.vote(e.voter, id, 1)).toBe(1);
    expect(e.votes()).toEqual(['👍 1', '👎 0']);
    // The author may vote on their own suggestion.
    expect(await e.service.vote(e.author, id, -1)).toBe(-1);
    expect(await e.service.vote(e.admin, id, 1)).toBe(1);
    expect(e.votes()).toEqual(['👍 2', '👎 1']);
    expect(await e.service.vote(e.voter, id, -1)).toBe(-1);
    expect(e.votes()).toEqual(['👍 1', '👎 2']);
    expect(await e.service.vote(e.voter, id, -1)).toBeNull();
    expect(e.votes()).toEqual(['👍 1', '👎 1']);
  });

  it('refuses votes on a Rejected or Done suggestion and from who cannot see the forum', async () => {
    const e = await env();
    e.gw.addMember('guest');
    await expect(e.service.vote(actorOf(0, null, 'guest'), e.suggestion.id, 1)).rejects.toThrow(
      s.membersOnly,
    );
    for (const status of ['rejected', 'done'] as const) {
      await db.update(suggestions).set({ status }).where(eq(suggestions.id, e.suggestion.id));
      await expect(e.service.vote(e.voter, e.suggestion.id, 1)).rejects.toThrow(s.votesClosed);
    }
    await expect(e.service.vote(e.voter, 99, 1)).rejects.toThrow(s.notFound(99));
    expect(await e.suggestionRepo.counts(e.suggestion.id)).toEqual({ up: 0, down: 0 });
  });

  it('says the post is gone when it was deleted by hand, and saves nothing', async () => {
    const e = await env();
    await e.gw.deletePost(e.suggestion.threadId);
    await expect(e.service.vote(e.voter, e.suggestion.id, 1)).rejects.toThrow(s.postGone);
    expect(await e.suggestionRepo.counts(e.suggestion.id)).toEqual({ up: 0, down: 0 });
  });

  it('updates the counts in an archived post, which is unarchived', async () => {
    const e = await env();
    const post = e.gw.posts.get(e.suggestion.threadId);
    if (!post) throw new Error('fixture');
    post.archived = true;
    await e.service.vote(e.voter, e.suggestion.id, 1);
    expect(post.archived).toBe(false);
    expect(e.votes()).toEqual(['👍 1', '👎 0']);
  });

  it('keeps an anonymous suggestion anonymous when a vote refreshes the post', async () => {
    const e = await env();
    const author = await e.member('m4', e.elm.id, 'R2', '200000004', 'Secret Sam');
    const anon = await e.service.create(author, { ...idea, anonymous: true }, NOW);
    await e.service.vote(e.voter, anon.id, 1);
    const shown = e.shown(anon.threadId);
    expect(shown).toContain(s.byAnonymous);
    expect(shown).not.toContain('Secret Sam');
    expect(shown).not.toContain('m4');
  });

  it('shows the status stored in the database when a vote refreshes the post, even if it changed during the vote', async () => {
    const e = await env();
    const getPost = e.gw.getPost.bind(e.gw);
    // The status changes after the suggestion was read and before the vote is saved.
    e.gw.getPost = async (id) => {
      await db
        .update(suggestions)
        .set({ status: 'under_review', statusReason: 'Looking into it' })
        .where(eq(suggestions.id, e.suggestion.id));
      return getPost(id);
    };
    await e.service.vote(e.voter, e.suggestion.id, 1);
    const shown = e.shown(e.suggestion.threadId);
    expect(shown).toContain(s.statusLabel.under_review);
    expect(shown).toContain('Looking into it');
  });
});

describe('Delete my data and the suggestions', () => {
  it("removes the user's votes and shows the new counts, and keeps their suggestions", async () => {
    const e = await env();
    const second = await e.service.create(e.voter, { ...idea, title: 'Bigger events' }, NOW);
    const leaving = await e.member('m3', e.elm.id, 'R1', '200000003');
    await e.service.vote(leaving, e.suggestion.id, 1);
    await e.service.vote(leaving, second.id, -1);
    await e.service.vote(e.voter, e.suggestion.id, 1);
    e.userData.onErase('suggestions', (identityId) => e.service.eraseVotes(identityId));
    await new AccountService(e.deps).unregister(testIdentity('m3'));
    expect(e.votes()).toEqual(['👍 1', '👎 0']);
    expect(e.votes(second.threadId)).toEqual(['👍 0', '👎 0']);
    expect(await e.suggestionRepo.counts(second.id)).toEqual({ up: 0, down: 0 });
    // Their own suggestions stay as they were posted.
    await new AccountService(e.deps).unregister(testIdentity('m1'));
    expect(await e.suggestionRepo.get(e.suggestion.id)).toMatchObject({ authorId: testIdentity('m1') });
  });
});
