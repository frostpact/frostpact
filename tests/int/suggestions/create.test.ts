import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, suggestions } from '../../../src/core/db/schema.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { unix } from '../../../src/modules/structure/duration.ts';
import { structureStrings } from '../../../src/modules/structure/strings.ts';
import { suggestionsStrings as s } from '../../../src/modules/suggestions/strings.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { actorOf } from '../helpers/structureEnv.ts';
import { idea, MINUTE, NOW, plus, suggestionsEnv } from '../helpers/suggestionsEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const embedOf = (payload: { embeds?: { toJSON(): unknown }[] } | undefined) =>
  payload?.embeds?.[0]?.toJSON() as { description?: string; footer?: { text: string } } | undefined;

describe('SuggestionService.create', () => {
  it('publishes a signed suggestion as a post with the Open tag and the tag of the alliance', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001', 'Frosty');
    const row = await e.service.create(m1, idea, NOW);
    expect(row).toMatchObject({
      id: 1,
      allianceId: e.elm.id,
      authorId: testIdentity('m1'),
      anonymous: false,
      title: 'More bear traps',
      body: 'Twice a day, please',
      authorName: 'Frosty',
      status: 'open',
      createdAt: NOW,
    });
    expect(e.gw.posts.get(row.threadId)).toMatchObject({
      forumId: e.forumId,
      name: 'More bear traps',
      tagIds: [e.tag('Open'), e.tag('ELM')],
      locked: false,
    });
    const first = e.gw.messages.get(row.threadId)?.payload;
    expect(first?.allowedMentions).toEqual({ parse: [] });
    expect(embedOf(first)).toMatchObject({
      description: 'Twice a day, please\n\nby Frosty',
      footer: { text: 'Suggestion #1' },
    });
    expect(e.posted.at(-1)).toBe('📝 **suggestion.create** by <@m1> → suggestion #1 (alliance: ELM)');
  });

  it('publishes a suggestion whose text has a typed <@uuid>: the post shows it without the uuid', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001', 'Frosty');
    const row = await e.service.create(
      m1,
      { ...idea, description: `see <@${testIdentity('ghost')}> please` },
      NOW,
    );
    expect(embedOf(e.gw.messages.get(row.threadId)?.payload)?.description).toBe(
      'see <@…> please\n\nby Frosty',
    );
  });

  it('shows the author of an anonymous suggestion nowhere: post, #bot-log, audit actor', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001', 'Frosty');
    const row = await e.service.create(m1, { ...idea, anonymous: true }, NOW);
    expect(row).toMatchObject({ anonymous: true, authorName: null, authorId: testIdentity('m1') });
    expect(embedOf(e.gw.messages.get(row.threadId)?.payload)?.description).toBe(
      `Twice a day, please\n\n${s.byAnonymous}`,
    );
    const shown = e.shown(row.threadId);
    expect(shown).not.toContain('Frosty');
    expect(shown).not.toContain('m1');
    expect(shown).not.toContain(testIdentity('m1'));
    expect(e.posted.at(-1)).toBe(
      '📝 **suggestion.create** by system → suggestion #1 (alliance: ELM, anonymous: yes)',
    );
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'suggestion.create'));
    expect(audit).toMatchObject({ actorId: null, target: 'suggestion #1' });
  });

  it('allows one suggestion every 10 minutes, checked before the form and on submit', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    const m2 = await e.member('m2', e.elm.id, 'R2', '200000002');
    await e.service.create(m1, idea, NOW);
    const tooSoon = s.tooSoon(unix(plus(NOW, 10 * MINUTE)));
    await expect(e.service.prepareNew(m1, plus(NOW, 9 * MINUTE))).rejects.toThrow(tooSoon);
    await expect(e.service.create(m1, idea, plus(NOW, 9 * MINUTE))).rejects.toThrow(tooSoon);
    await expect(e.service.prepareNew(m2, NOW)).resolves.toBeUndefined();
    await expect(e.service.prepareNew(m1, plus(NOW, 10 * MINUTE))).resolves.toBeUndefined();
    // Two submits of the same form at once: one suggestion, one post.
    const both = await Promise.allSettled([e.service.create(m2, idea, NOW), e.service.create(m2, idea, NOW)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(e.gw.posts.size).toBe(2);
  });

  it('lets approved members and Admins post; an Admin without alliance gets no alliance tag', async () => {
    const e = await suggestionsEnv(db);
    e.gw.addMember('guest');
    const guest = actorOf(0, null, 'guest');
    await expect(e.service.prepareNew(guest, NOW)).rejects.toThrow(s.membersOnly);
    await expect(e.service.create(guest, idea, NOW)).rejects.toThrow(s.membersOnly);
    const row = await e.service.create(e.admin, idea, NOW);
    expect(row).toMatchObject({ allianceId: null, authorName: 'Boss' });
    expect(e.gw.posts.get(row.threadId)?.tagIds).toEqual([e.tag('Open')]);
    await expect(e.service.create(actorOf(1, e.elm.id, 'left-server'), idea, NOW)).rejects.toThrow(
      coreStrings.guildOnly,
    );
  });

  it('checks the title and the description', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    await expect(e.service.create(m1, { ...idea, title: '  ' }, NOW)).rejects.toThrow(s.invalidTitle);
    await expect(e.service.create(m1, { ...idea, description: 'x'.repeat(2001) }, NOW)).rejects.toThrow(
      s.invalidDescription,
    );
    expect(e.gw.posts.size).toBe(0);
  });

  it('leaves no suggestion and no post when Discord or the database fails, so the author can retry', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    e.gw.failOn = 'createPost';
    await expect(e.service.create(m1, idea, NOW)).rejects.toThrow(/simulated createPost/);
    // The post is created, then the database step fails: the post is deleted again.
    const create = e.suggestionRepo.create.bind(e.suggestionRepo);
    vi.spyOn(e.suggestionRepo, 'create').mockImplementationOnce((input, attach) =>
      create(input, async (id) => {
        await attach(id);
        throw new Error('database lost');
      }),
    );
    await expect(e.service.create(m1, idea, NOW)).rejects.toThrow('database lost');
    expect(e.gw.posts.size).toBe(0);
    expect(await db.select().from(suggestions)).toEqual([]);
    await expect(e.service.create(m1, idea, NOW)).resolves.toMatchObject({ authorId: testIdentity('m1') });
  });

  it('fails an anonymous suggestion without the author, title or body in the error', async () => {
    const e = await suggestionsEnv(db);
    const author = await e.member('author-77', e.elm.id, 'R2', '200000077');
    const secret = { ...idea, anonymous: true };
    // A driver error carries the query parameters (author id, title, body) in its message and cause.
    const driverError = Object.assign(
      new Error(
        `Failed query: insert into "suggestions"\nparams: author-77,true,${idea.title},${idea.description}`,
      ),
      { cause: Object.assign(new Error('fk'), { code: '23503' }) },
    );
    const create = e.suggestionRepo.create.bind(e.suggestionRepo);
    vi.spyOn(e.suggestionRepo, 'create').mockImplementationOnce((input, attach) =>
      create(input, async (id) => {
        await attach(id);
        throw driverError;
      }),
    );
    const err = await e.service.create(author, secret, NOW).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(Error);
    const { message, stack, cause } = err as Error;
    const visible = [message, stack, JSON.stringify(err, Object.getOwnPropertyNames(err))].join('\n');
    for (const hidden of ['author-77', idea.title, idea.description]) expect(visible).not.toContain(hidden);
    expect(cause).toBeUndefined();
    expect(e.gw.posts.size).toBe(0);
  });

  it('asks for /setup apply while #suggestions does not exist', async () => {
    const e = await suggestionsEnv(db);
    const m1 = await e.member('m1', e.elm.id, 'R2', '200000001');
    e.gw.channels.delete(e.forumId);
    await expect(e.service.prepareNew(m1, NOW)).rejects.toThrow(structureStrings.runSetupFirst);
    await expect(e.service.create(m1, idea, NOW)).rejects.toThrow(structureStrings.runSetupFirst);
  });
});
