import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, suggestions } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { statusDm } from '../../../src/modules/suggestions/render.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { idea, MINUTE, NOW, plus, suggestionsEnv } from '../helpers/suggestionsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function env(anonymous = false) {
  const e = await suggestionsEnv(db);
  const author = await e.member('m1', e.elm.id, 'R2', '200000001', 'Frosty');
  const r5 = await e.member('r5', e.elm.id, 'R5', '200000005');
  const suggestion = await e.service.create(author, { ...idea, anonymous }, NOW);
  const fieldsOf = () =>
    (e.gw.messages.get(suggestion.threadId)?.payload.embeds?.[0]?.toJSON().fields ?? []).map((f) => [
      f.name,
      f.value,
    ]);
  return { ...e, author, r5, suggestion, fieldsOf };
}

describe('SuggestionService.setStatus', () => {
  it('lets the R5 of the alliance set it: status tag, first message, line in the post, DM and audit', async () => {
    const e = await env();
    const row = await e.service.setStatus(e.r5, e.suggestion.id, 'under_review', ' Checking ');
    expect(row).toMatchObject({ status: 'under_review', statusReason: 'Checking' });
    expect(e.gw.posts.get(e.suggestion.threadId)).toMatchObject({
      tagIds: [e.tag('Under review'), e.tag('ELM')],
      locked: false,
    });
    expect(e.fieldsOf()).toEqual([
      ['Status', 'Under review'],
      ['Reason', 'Checking'],
    ]);
    expect(e.gw.messagesIn(e.suggestion.threadId).at(-1)).toEqual({
      content: s.statusNotice('Under review', '<@r5>', 'Checking'),
      allowedMentions: { parse: [] },
    });
    expect(e.gw.dms).toEqual([
      { userId: 'm1', payload: statusDm('More bear traps', 'under_review', 'Checking') },
    ]);
    expect(e.posted.at(-1)).toBe('📝 **suggestion.status** by <@r5> → suggestion #1 (status: Under review)');
  });

  it('locks the post on Rejected and Done, and opens it again when the status goes back', async () => {
    const e = await env();
    const id = e.suggestion.id;
    const post = () => e.gw.posts.get(e.suggestion.threadId);
    await e.service.setStatus(e.r5, id, 'rejected', 'Too costly');
    expect(post()).toMatchObject({ locked: true, tagIds: [e.tag('Rejected'), e.tag('ELM')] });
    await expect(e.service.vote(e.author, id, 1)).rejects.toThrow(s.votesClosed);
    await e.service.setStatus(e.r5, id, 'under_review', '');
    expect(post()).toMatchObject({ locked: false, tagIds: [e.tag('Under review'), e.tag('ELM')] });
    expect(e.fieldsOf()).toEqual([['Status', 'Under review']]);
    await expect(e.service.vote(e.author, id, 1)).resolves.toBe(1);
    await e.service.setStatus(e.admin, id, 'done', '');
    expect(post()?.locked).toBe(true);
    await e.service.setStatus(e.admin, id, 'accepted', '');
    expect(post()).toMatchObject({ locked: false, tagIds: [e.tag('Accepted'), e.tag('ELM')] });
  });

  it('from Done to Rejected opens the locked post, writes in it and locks it again', async () => {
    const e = await env();
    const { threadId } = e.suggestion;
    await e.service.setStatus(e.r5, e.suggestion.id, 'done', '');
    const order: string[] = [];
    const state = () => (e.gw.posts.get(threadId)?.locked ? 'locked' : 'open');
    const updatePost = e.gw.updatePost.bind(e.gw);
    const editMessage = e.gw.editMessage.bind(e.gw);
    const sendMessage = e.gw.sendMessage.bind(e.gw);
    e.gw.updatePost = async (postId, changes) => {
      order.push(changes.locked === undefined ? 'update' : changes.locked ? 'lock' : 'unlock');
      return updatePost(postId, changes);
    };
    e.gw.editMessage = async (channelId, messageId, payload) => {
      order.push(`edit first message (${state()})`);
      return editMessage(channelId, messageId, payload);
    };
    e.gw.sendMessage = async (channelId, payload) => {
      order.push(`send status line (${state()})`);
      return sendMessage(channelId, payload);
    };
    await e.service.setStatus(e.r5, e.suggestion.id, 'rejected', 'Too costly');
    expect(order).toEqual(['unlock', 'edit first message (open)', 'send status line (open)', 'lock']);
    expect(e.gw.posts.get(threadId)).toMatchObject({
      locked: true,
      tagIds: [e.tag('Rejected'), e.tag('ELM')],
    });
    expect(e.gw.messagesIn(threadId).at(-1)?.content).toBe(s.statusNotice('Rejected', '<@r5>', 'Too costly'));
  });

  it('puts back the tags and the lock of a closed post when its messages cannot be written', async () => {
    const e = await env();
    const id = e.suggestion.id;
    const post = () => e.gw.posts.get(e.suggestion.threadId);
    await e.service.setStatus(e.r5, id, 'rejected', 'Too costly');
    const before = { locked: true, tagIds: [e.tag('Rejected'), e.tag('ELM')] };
    // Closed → closed: the post is unlocked to write in it, then the first message fails.
    e.gw.failOn = 'editMessage';
    await expect(e.service.setStatus(e.r5, id, 'done', '')).rejects.toThrow(/simulated editMessage/);
    expect(post()).toMatchObject(before);
    // Closed → open: the new tags and the unlock come first, then the status line fails.
    e.gw.failOn = 'sendMessage';
    await expect(e.service.setStatus(e.r5, id, 'accepted', '')).rejects.toThrow(/simulated sendMessage/);
    expect(post()).toMatchObject(before);
    expect(await e.suggestionRepo.get(id)).toMatchObject({ status: 'rejected', statusReason: 'Too costly' });
    expect(e.gw.dms).toHaveLength(1);
  });

  it('puts back the post as the last saved status left it when a change fails after another one', async () => {
    const e = await env();
    const id = e.suggestion.id;
    const post = () => e.gw.posts.get(e.suggestion.threadId);
    // The first change reads the post, then waits before its transaction while a second change is saved.
    const forumTags = e.gw.forumTags.bind(e.gw);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const atGate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let calls = 0;
    e.gw.forumTags = async (forumId) => {
      if (++calls === 1) {
        reached();
        await gate;
      }
      return forumTags(forumId);
    };
    const first = e.service.setStatus(e.r5, id, 'under_review', '');
    await atGate;
    await e.service.setStatus(e.r5, id, 'rejected', 'Too costly');
    const saved = { locked: true, tagIds: [e.tag('Rejected'), e.tag('ELM')] };
    expect(post()).toMatchObject(saved);
    // The first change goes on: new tags and unlock, then the status line fails.
    e.gw.failOn = 'sendMessage';
    release();
    await expect(first).rejects.toThrow(/simulated sendMessage/);
    expect(await e.suggestionRepo.get(id)).toMatchObject({ status: 'rejected', statusReason: 'Too costly' });
    expect(post()).toMatchObject(saved);
  });

  it('puts back the post of a change that waited in the database for another one to save', async () => {
    const e = await env();
    const id = e.suggestion.id;
    const post = () => e.gw.posts.get(e.suggestion.threadId);
    // The first change holds the row: it waits at its first message on Discord.
    const editMessage = e.gw.editMessage.bind(e.gw);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const atGate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let edits = 0;
    e.gw.editMessage = async (...args: Parameters<typeof editMessage>) => {
      if (++edits === 1) {
        reached();
        await gate;
      }
      return editMessage(...args);
    };
    // The status line of the second change fails.
    const sendMessage = e.gw.sendMessage.bind(e.gw);
    let sends = 0;
    e.gw.sendMessage = async (...args: Parameters<typeof sendMessage>) => {
      if (++sends === 2) throw new Error('simulated sendMessage failure');
      return sendMessage(...args);
    };
    const first = e.service.setStatus(e.r5, id, 'rejected', 'Too costly');
    await atGate;
    const second = e.service.setStatus(e.r5, id, 'under_review', '');
    // The rejection handler is attached now: `second` fails right after `first` commits, possibly before `await first` resumes.
    const secondFails = expect(second).rejects.toThrow(/simulated sendMessage/);
    const waiting = async () =>
      (
        await db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        )
      ).rows[0]?.n;
    await vi.waitFor(async () => expect(await waiting()).toBe(1));
    release();
    await first;
    await secondFails;
    expect(await e.suggestionRepo.get(id)).toMatchObject({ status: 'rejected', statusReason: 'Too costly' });
    expect(post()).toMatchObject({ locked: true, tagIds: [e.tag('Rejected'), e.tag('ELM')] });
  });

  it("leaves the status to the R5 of the author's alliance and to the Admins", async () => {
    const e = await env();
    const id = e.suggestion.id;
    const elmR4 = await e.member('r4', e.elm.id, 'R4', '200000004');
    const abcR5 = await e.member('abc5', e.abc.id, 'R5', '200000006');
    for (const actor of [elmR4, abcR5, e.author]) {
      await expect(e.service.statusForm(actor, id)).rejects.toThrow(coreStrings.noPermission);
      await expect(e.service.setStatus(actor, id, 'accepted', '')).rejects.toThrow(coreStrings.noPermission);
    }
    await expect(e.service.statusForm(e.r5, id)).resolves.toMatchObject({ id });
    // A suggestion without alliance (an Admin's) is for the Admins only.
    const own = await e.service.create(e.admin, idea, NOW);
    await expect(e.service.setStatus(e.r5, own.id, 'accepted', '')).rejects.toThrow(coreStrings.noPermission);
    await expect(e.service.setStatus(e.admin, own.id, 'accepted', '')).resolves.toMatchObject({
      status: 'accepted',
    });
    expect(e.gw.posts.get(own.threadId)?.tagIds).toEqual([e.tag('Accepted')]);
  });

  it('lets a Moderator set the status of any suggestion, with or without alliance', async () => {
    const e = await env();
    const moderator = await e.moderator('mod1');
    const abcR5 = await e.member('abc5', e.abc.id, 'R5', '200000006');
    const abc = await e.service.create(abcR5, idea, NOW);
    const own = await e.service.create(e.admin, idea, NOW);
    await expect(e.service.statusForm(moderator, e.suggestion.id)).resolves.toMatchObject({
      id: e.suggestion.id,
    });
    for (const row of [e.suggestion, abc, own]) {
      await expect(e.service.setStatus(moderator, row.id, 'under_review', '')).resolves.toMatchObject({
        status: 'under_review',
      });
    }
    expect(e.gw.messagesIn(abc.threadId).at(-1)?.content).toBe(
      s.statusNotice('Under review', '<@mod1>', null),
    );
    expect(e.posted.at(-1)).toBe(
      '📝 **suggestion.status** by <@mod1> → suggestion #3 (status: Under review)',
    );
  });

  it('tells the author of an anonymous suggestion by DM, and names them nowhere else', async () => {
    const e = await env(true);
    await e.service.setStatus(e.r5, e.suggestion.id, 'accepted', 'Great');
    expect(e.gw.dms.map((d) => d.userId)).toEqual(['m1']);
    const shown = e.shown(e.suggestion.threadId);
    expect(shown).not.toContain('m1');
    expect(shown).not.toContain(testIdentity('m1'));
    expect(shown).not.toContain('Frosty');
    expect(e.posted.join('\n')).not.toContain('m1');
    expect(e.posted.join('\n')).not.toContain(testIdentity('m1'));
    // DMs closed: no error, the status is set.
    const author = e.gw.members.get('m1');
    if (!author) throw new Error('fixture');
    author.dmOpen = false;
    await expect(e.service.setStatus(e.r5, e.suggestion.id, 'done', '')).resolves.toMatchObject({
      status: 'done',
    });
    expect(e.gw.dms).toHaveLength(1);
  });

  it('saves the status and sends no DM when the author has no Discord; with Discord the DM goes out as before', async () => {
    const e = await env();
    const portal = await portalPerson(db, 'founder');
    const second = await e.service.create(e.author, idea, plus(NOW, 10 * MINUTE));
    await db.update(suggestions).set({ authorId: portal.id }).where(eq(suggestions.id, second.id));
    const sendDm = vi.spyOn(e.gw, 'sendDm');
    await expect(e.service.setStatus(e.r5, second.id, 'accepted', 'Nice')).resolves.toMatchObject({
      status: 'accepted',
      authorId: portal.id,
    });
    expect(sendDm).not.toHaveBeenCalled();
    expect((await e.suggestionRepo.get(second.id))?.status).toBe('accepted');
    expect(e.gw.messagesIn(second.threadId).at(-1)?.content).toBe(
      s.statusNotice('Accepted', '<@r5>', 'Nice'),
    );
    await e.service.setStatus(e.r5, e.suggestion.id, 'accepted', 'Nice');
    expect(sendDm).toHaveBeenCalledTimes(1);
    expect(sendDm).toHaveBeenCalledWith('m1', statusDm('More bear traps', 'accepted', 'Nice'));
  });

  it('keeps the saved status and sends no DM when Discord fails, and can be tried again', async () => {
    const e = await env();
    const id = e.suggestion.id;
    e.gw.failOn = 'updatePost';
    await expect(e.service.setStatus(e.r5, id, 'rejected', 'No')).rejects.toThrow(/simulated updatePost/);
    expect(await e.suggestionRepo.get(id)).toMatchObject({ status: 'open', statusReason: null });
    expect(e.gw.dms).toEqual([]);
    await expect(e.service.setStatus(e.r5, id, 'rejected', 'No')).resolves.toMatchObject({
      status: 'rejected',
    });
    await e.gw.deletePost(e.suggestion.threadId);
    await expect(e.service.setStatus(e.r5, id, 'accepted', '')).rejects.toThrow(s.postGone);
    expect((await e.suggestionRepo.get(id))?.status).toBe('rejected');
    await expect(e.service.setStatus(e.r5, 99, 'accepted', '')).rejects.toThrow(s.notFound(99));
  });

  it('does not log the author id when the DM fails, also for an anonymous suggestion', async () => {
    const e = await env(true);
    const warn = vi.spyOn(e.logger, 'warn');
    // Like a DiscordAPIError: the request body of the DM channel carries the recipient.
    e.gw.sendDm = async () => {
      throw Object.assign(new Error('Unknown User'), {
        name: 'DiscordAPIError',
        code: 10013,
        status: 404,
        requestBody: { json: { recipient_id: 'm1' } },
      });
    };
    await expect(e.service.setStatus(e.r5, e.suggestion.id, 'accepted', '')).resolves.toMatchObject({
      status: 'accepted',
    });
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('m1');
  });

  it('keeps the status and writes the audit when the author cannot be read for the DM', async () => {
    const e = await env();
    const warn = vi.spyOn(e.logger, 'warn');
    const person = e.identities.person.bind(e.identities);
    vi.spyOn(e.identities, 'person').mockImplementation(async (id) => {
      if (id === e.author.identityId) throw new Error('db down');
      return person(id);
    });
    await expect(e.service.setStatus(e.r5, e.suggestion.id, 'accepted', '')).resolves.toMatchObject({
      status: 'accepted',
    });
    expect(e.gw.dms).toEqual([]);
    expect(warn.mock.calls.map(([, msg]) => msg)).toEqual(['suggestion status DM failed']);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'suggestion.status'));
    expect(rows).toMatchObject([{ actorId: e.r5.identityId, target: `suggestion #${e.suggestion.id}` }]);
  });

  it('completes 5 status changes at once while Discord answers slowly (the database pool has 5 connections)', async () => {
    const e = await env();
    const rows = [e.suggestion];
    for (let i = 1; i < 5; i++) rows.push(await e.service.create(e.author, idea, plus(NOW, i * 10 * MINUTE)));
    const updatePost = e.gw.updatePost.bind(e.gw);
    e.gw.updatePost = async (postId, changes) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return updatePost(postId, changes);
    };
    const updated = await Promise.all(rows.map((row) => e.service.setStatus(e.r5, row.id, 'accepted', '')));
    expect(updated.map((row) => row.status)).toEqual(Array(5).fill('accepted'));
  }, 5_000);

  it('finds the suggestion of the post where the command is used', async () => {
    const e = await env();
    expect((await e.service.inThread(e.suggestion.threadId)).id).toBe(e.suggestion.id);
    await expect(e.service.inThread('general')).rejects.toThrow(s.notASuggestion);
    await expect(e.service.inThread(null)).rejects.toThrow(s.notASuggestion);
  });
});

describe('SuggestionService.authorOf', () => {
  it('answers Admins only, not Moderators, and logs every lookup, also of a missing one, without naming the author', async () => {
    const e = await env(true);
    const lookups = () =>
      db.select().from(auditLog).where(eq(auditLog.action, 'suggestion.author_lookup')).orderBy(auditLog.id);
    await expect(e.service.authorOf(e.r5, e.suggestion.id)).rejects.toThrow(coreStrings.noPermission);
    await expect(e.service.authorOf(await e.moderator('mod1'), e.suggestion.id)).rejects.toThrow(
      coreStrings.noPermission,
    );
    expect(await lookups()).toEqual([]);
    expect(await e.service.authorOf(e.admin, e.suggestion.id)).toMatchObject({
      authorId: testIdentity('m1'),
      anonymous: true,
    });
    expect(e.posted.at(-1)).toBe(
      '📝 **suggestion.author_lookup** by <@admin> → suggestion #1 (result: anonymous)',
    );
    await expect(e.service.authorOf(e.admin, 99)).rejects.toThrow(s.notFound(99));
    const signed = await e.service.create(e.r5, idea, NOW);
    await e.service.authorOf(e.admin, signed.id);
    expect((await lookups()).map((a) => [a.actorId, a.target, a.details])).toEqual([
      [testIdentity('admin'), 'suggestion #1', { result: 'anonymous' }],
      [testIdentity('admin'), 'suggestion #99', { result: 'not found' }],
      [testIdentity('admin'), 'suggestion #2', { result: 'signed' }],
    ]);
  });
});
