import { eq } from 'drizzle-orm';
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { jobs, translationReplies } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { DELETE_REPLY_JOB, ReactionService } from '../../../src/modules/translate/reactionService.ts';
import type { TranslateDeps } from '../../../src/modules/translate/deps.ts';
import { TranslateRepo } from '../../../src/modules/translate/translateRepo.ts';
import { testIdentity } from '../../helpers/people.ts';
import { usage } from '../../fakes/fakeTranslator.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { MINUTE, NOW, plus, translateEnv } from '../helpers/translateEnv.ts';

/** The database fails when the id of a posted reply is saved. */
class LostReplyRepo extends TranslateRepo {
  override async setReply(): Promise<void> {
    throw new Error('database down');
  }
}

/** The jobs table fails. */
class NoJobsScheduler extends Scheduler {
  override async enqueue(): Promise<void> {
    throw new Error('jobs table down');
  }
}

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function reactionsEnv(over: Partial<TranslateDeps> = {}) {
  const e = await translateEnv(db, over);
  const reactions = new ReactionService(e.deps, e.service);
  /** A message of `author` in #general. */
  const said = (text: string) => {
    const id = e.gw.userMessage(e.channelId, 'author', text);
    return { id, channelId: e.channelId, authorId: testIdentity('author'), content: text };
  };
  /** The replies of the bot in #general. */
  const replies = () => [...e.gw.messages.values()].filter((m) => m.channelId === e.channelId && m.replyTo);
  return { ...e, reactions, said, replies };
}

describe('ReactionService', () => {
  it('replies with the translation, pinging nobody, and deletes it after TRANSLATE_PUBLIC_TTL_MIN', async () => {
    const { reactions, said, replies, gw, translator, channelId, logger } = await reactionsEnv();
    const message = said('¡Rally a las 20:00!');
    expect(await reactions.onFlag({ identityId: testIdentity('reader'), emoji: '🇮🇹', message })).toBe(
      'posted',
    );
    const [reply] = replies();
    expect(reply?.replyTo).toBe(message.id);
    expect(reply?.payload.allowedMentions).toEqual({ parse: [], repliedUser: false });
    // The fake translation starts with "[Italian]": every `[` is escaped, so it can never open a masked link.
    expect(reply?.payload.embeds?.[0]?.toJSON()).toMatchObject({
      description: '\\[Italian] ¡Rally a las 20:00!',
      footer: { text: 'Spanish → Italian · deleted in 10 min' },
    });
    const [job] = await db.select().from(jobs).where(eq(jobs.type, DELETE_REPLY_JOB));
    expect(job?.runAt).toEqual(plus(NOW, 10 * MINUTE));
    // The job is in the database: a scheduler started after a restart runs it.
    const afterRestart = new Scheduler(db, logger);
    afterRestart.register(DELETE_REPLY_JOB, (payload) => reactions.deleteReply(payload));
    expect(await afterRestart.tick(plus(NOW, 9 * MINUTE))).toBe(0);
    expect(await afterRestart.tick(plus(NOW, 10 * MINUTE))).toBe(1);
    expect(replies()).toEqual([]);
    expect(await db.select().from(translationReplies)).toEqual([]);
    // The message is free again: a new flag posts the kept translation, without a new call.
    expect(await reactions.onFlag({ identityId: testIdentity('other'), emoji: '🇮🇹', message })).toBe(
      'posted',
    );
    expect(translator.requests).toHaveLength(1);
    expect(gw.messagesIn(channelId)).toHaveLength(2);
  });

  it('translates a message with a typed <@uuid>: the reply shows it without the uuid', async () => {
    const { reactions, said, replies } = await reactionsEnv();
    const message = said(`see <@${testIdentity('ghost')}> please`);
    expect(await reactions.onFlag({ identityId: testIdentity('reader'), emoji: '🇮🇹', message })).toBe(
      'posted',
    );
    expect(replies()[0]?.payload.embeds?.[0]?.toJSON().description).toBe('\\[Italian] see <@…> please');
  });

  it('posts one translation per message and language while it is on show', async () => {
    const { reactions, said, replies, translator } = await reactionsEnv();
    const message = said('Hola');
    const results = await Promise.all(
      ['u1', 'u2', 'u3'].map((who) =>
        reactions.onFlag({ identityId: testIdentity(who), emoji: '🇮🇹', message }),
      ),
    );
    expect(results.sort()).toEqual(['on_show', 'on_show', 'posted']);
    expect(await reactions.onFlag({ identityId: testIdentity('u4'), emoji: '🇩🇪', message })).toBe('posted');
    expect(replies()).toHaveLength(2);
    expect(translator.requests.map((r) => r.targetLanguage)).toEqual(['Italian', 'German']);
  });

  it('ignores emoji that are not flags of translate.yaml', async () => {
    const { reactions, said, replies, translator } = await reactionsEnv();
    const message = said('Hola');
    for (const emoji of ['👍', '🏳️', 'custom_emoji']) {
      expect(await reactions.onFlag({ identityId: testIdentity('u1'), emoji, message })).toBe('not_a_flag');
    }
    expect(replies()).toEqual([]);
    expect(translator.requests).toEqual([]);
  });

  it('says nothing in public when there is no translation, and lets a later flag try again', async () => {
    const { reactions, said, replies, translator } = await reactionsEnv({ limitPerHour: 1 });
    expect(
      await reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message: said('<@123> 👍') }),
    ).toBe('nothing');
    translator.queue.push({ kind: 'already_in_target', sourceLanguage: 'Italian', usage: usage() });
    expect(
      await reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message: said('Ciao') }),
    ).toBe('already');
    const message = said('Hola');
    expect(await reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message })).toBe('limited');
    translator.queue.push({ kind: 'unavailable', reason: 'server error (500)' });
    expect(await reactions.onFlag({ identityId: testIdentity('u2'), emoji: '🇮🇹', message })).toBe(
      'unavailable',
    );
    expect(replies()).toEqual([]);
    expect(await db.select().from(translationReplies)).toEqual([]);
    expect(await reactions.onFlag({ identityId: testIdentity('u3'), emoji: '🇮🇹', message })).toBe('posted');
  });

  it('frees the message when the reply cannot be posted', async () => {
    const { reactions, said, gw, channelId } = await reactionsEnv();
    const message = said('Hola');
    await gw.deleteMessage(channelId, message.id);
    expect(await reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message })).toBe(
      'send_failed',
    );
    expect(await db.select().from(translationReplies)).toEqual([]);
    expect(await db.select().from(jobs).where(eq(jobs.type, DELETE_REPLY_JOB))).toEqual([]);
  });

  it('deletes the reply it posted when it cannot keep its id', async () => {
    const { reactions, said, replies } = await reactionsEnv({ repo: new LostReplyRepo(db) });
    await expect(
      reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message: said('Hola') }),
    ).rejects.toThrow('database down');
    // Without its delete job the reply would stay forever: it is gone. The claim stays until it is stale.
    expect(replies()).toEqual([]);
    expect(await db.select().from(translationReplies)).toMatchObject([{ replyId: null }]);
  });

  it('deletes the reply it posted when it cannot schedule its deletion', async () => {
    const e = await reactionsEnv();
    const reactions = new ReactionService(
      { ...e.deps, scheduler: new NoJobsScheduler(db, e.logger) },
      e.service,
    );
    await expect(
      reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message: e.said('Hola') }),
    ).rejects.toThrow('jobs table down');
    expect(e.replies()).toEqual([]);
    expect(await db.select().from(jobs).where(eq(jobs.type, DELETE_REPLY_JOB))).toEqual([]);
    expect(await db.select().from(translationReplies)).toMatchObject([{ replyId: expect.any(String) }]);
  });

  it('still throws the first error, and logs, when that reply cannot be deleted either', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'warn' }, { write: (line: string) => void lines.push(line) });
    const { reactions, said, replies, gw } = await reactionsEnv({ repo: new LostReplyRepo(db), logger });
    gw.failOn = 'deleteMessage';
    await expect(
      reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message: said('Hola') }),
    ).rejects.toThrow('database down');
    expect(replies()).toHaveLength(1);
    expect(lines.map((l) => JSON.parse(l).msg)).toEqual([
      'could not delete a translation left without its job',
    ]);
  });

  it('gives the delete job the token of the claim, and still deletes the reply of a job queued before tokens', async () => {
    const { reactions, said, replies } = await reactionsEnv();
    const message = said('Hola');
    await reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message });
    const [job] = await db.select().from(jobs).where(eq(jobs.type, DELETE_REPLY_JOB));
    const payload = job?.payload as {
      channelId: string;
      replyId: string;
      messageId: string;
      language: string;
      claimedAt: string;
    };
    expect(payload.claimedAt).toBe(NOW.toISOString());
    expect(await db.select().from(translationReplies)).toMatchObject([
      { createdAt: NOW, replyId: payload.replyId },
    ]);
    // A job queued before this release has no token: the reply goes, the claim waits until it is stale.
    const { channelId, replyId, messageId, language } = payload;
    await reactions.deleteReply({ channelId, replyId, messageId, language });
    expect(replies()).toEqual([]);
    expect(await db.select().from(translationReplies)).toHaveLength(1);
  });

  it('deletes a reply someone already deleted without failing', async () => {
    const { reactions, said, replies, gw, channelId } = await reactionsEnv();
    const message = said('Hola');
    await reactions.onFlag({ identityId: testIdentity('u1'), emoji: '🇮🇹', message });
    const [job] = await db.select().from(jobs).where(eq(jobs.type, DELETE_REPLY_JOB));
    const replyId = (job?.payload as { replyId: string }).replyId;
    await gw.deleteMessage(channelId, replyId);
    await reactions.deleteReply(job?.payload);
    expect(replies()).toEqual([]);
    expect(await db.select().from(translationReplies)).toEqual([]);
  });
});
