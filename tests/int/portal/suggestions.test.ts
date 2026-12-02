import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionFlagsBits as P } from 'discord.js';
import { bridgeMessages, portalChannels, portalSilences, suggestions } from '../../../src/core/db/schema.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import type { Actor } from '../../../src/core/permissions.ts';
import { LINK_RETRY_MS } from '../../../src/modules/bridge/links.ts';
import { WebhookVault } from '../../../src/modules/bridge/vault.ts';
import type { PortalSuggestion, PortalSuggestionList } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const VIK = testIdentity(PERSONAS.vik.id);
const MIRA = testIdentity(PERSONAS.mira.id);
const ROOT = testIdentity(PERSONAS.root.id);
const FORBIDDEN = { error: { code: 'forbidden', message: "You can't do this here." } };
const NOT_FOUND = { error: { code: 'not_found', message: 'Not found.' } };
const TURNED_OFF = { error: { code: 'not_found', message: 'This part of the bot is turned off.' } };

let current: { settle: () => Promise<void> } | null = null;
afterEach(async () => {
  await current?.settle();
  current = null;
});

/**
 * chatEnv with the people of the suggestions: Sasha and Olga approved in ELM without Discord, Vik (R5 of ELM) with
 * Discord, Mira (R4 of OAK) with Discord, Mirek waiting. Two suggestions made with the service of the bot: "More bear
 * traps" signed by Vik, then "Less spam", anonymous, by Olga.
 */
async function setup(over: Parameters<typeof chatEnv>[1] = {}) {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100, ...over });
  // The fake server stamps its messages with the clock of the test, the clock of the bridge.
  e.gw.now = () => e.clock.now;
  const sasha = await e.approved('sasha', 'R2', '411111150');
  const olga = await e.approved('olga', 'R2', '411111151');
  await e.approvedPersona('vik', 'R5', '411111152');
  await e.members.addApproved(
    MIRA,
    e.oak.id,
    lookedUp('411111153', { nickname: 'Mira' }),
    'R4',
    VIK,
    e.clock.now,
  );
  // Root: the Admin of the server, approved in ELM.
  await e.members.addApproved(
    ROOT,
    e.elm.id,
    lookedUp('411111155', { nickname: 'Root' }),
    'R2',
    VIK,
    e.clock.now,
  );
  const mirek = await portalPerson(db, 'mirek');
  await e.members.submitRequest(
    mirek.id,
    e.elm.id,
    lookedUp('411111154', { nickname: 'Mirek' }),
    e.clock.now,
  );
  const forumId = (await e.setup.channelId('suggestions', null)) ?? '';
  if (forumId === '') throw new Error('no forum');
  const parts = e.portalDeps.suggestions;
  if (!parts) throw new Error('setup needs the suggestions');
  const actorOf = async (id: IdentityId): Promise<Actor> => {
    const check = await e.services.auth.resolve(id);
    if (!check.ok) throw new Error(`no person ${id}: ${check.reason}`);
    return check.who.actor;
  };
  const later = (ms = 1000) => {
    e.clock.now = new Date(e.clock.now.getTime() + ms);
  };
  const traps = await parts.service.create(
    await actorOf(VIK),
    { title: 'More bear traps', description: 'Two a day', anonymous: false },
    e.clock.now,
  );
  later();
  const spam = await parts.service.create(
    await actorOf(olga.id),
    { title: 'Less spam', description: 'Fewer pings', anonymous: true },
    e.clock.now,
  );
  later();
  const cookies = {
    sasha: await e.portalCookie(sasha.id),
    olga: await e.portalCookie(olga.id),
    vik: await e.portalCookie(VIK),
    mira: await e.portalCookie(MIRA),
    root: await e.portalCookie(ROOT),
    mirek: await e.portalCookie(mirek.id),
  };
  const get = async <T>(path: string, cookie: string) => {
    const res = await e.portalGet(path, cookie);
    return { status: res.status, body: (await res.json()) as T };
  };
  const list = (cookie: string, query = '') =>
    get<PortalSuggestionList>(`/api/portal/suggestions${query}`, cookie);
  const detail = (id: number | string, cookie: string) =>
    get<PortalSuggestion>(`/api/portal/suggestions/${id}`, cookie);
  const row = async (channelId: string) =>
    (await db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId)))[0];
  const hooksIn = (channelId: string) => [...e.gw.webhooks.values()].filter((w) => w.channelId === channelId);
  const r = {
    ...e,
    sasha,
    olga,
    mirek,
    forumId,
    parts,
    actorOf,
    later,
    traps,
    spam,
    cookies,
    get,
    list,
    detail,
    row,
    hooksIn,
  };
  current = r;
  return r;
}

describe('GET the list of the suggestions', () => {
  it('gives the suggestions newest first, with the counts, the vote of the person, the alliances and canPost', async () => {
    const e = await setup();
    await e.parts.service.setVote(await e.actorOf(VIK), e.traps.id, 1);
    await e.parts.service.setVote(await e.actorOf(e.olga.id), e.traps.id, -1);
    await e.parts.service.setVote(await e.actorOf(MIRA), e.traps.id, 1);
    await e.parts.service.setVote(await e.actorOf(e.sasha.id), e.spam.id, -1);
    const { status, body } = await e.list(e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toEqual({
      suggestions: [
        {
          id: String(e.spam.id),
          title: 'Less spam',
          status: 'open',
          allianceTag: 'ELM',
          up: 0,
          down: 1,
          myVote: -1,
          createdAt: e.spam.createdAt.toISOString(),
        },
        {
          id: String(e.traps.id),
          title: 'More bear traps',
          status: 'open',
          allianceTag: 'ELM',
          up: 2,
          down: 1,
          myVote: null,
          createdAt: e.traps.createdAt.toISOString(),
        },
      ],
      hasMore: false,
      alliances: (await e.repo.listActive()).map((a) => ({ id: String(a.id), tag: a.tag })),
      canPost: true,
    });
    expect(body.alliances.map((a) => a.tag).sort()).toEqual(['ELM', 'OAK']);
    // The list has no author: nothing of Olga, not even the anonymous one she wrote.
    const json = JSON.stringify(body);
    expect(json).not.toContain(e.olga.id);
    expect(json).not.toContain('Olga');
    expect(json).not.toContain('411111151');
  });

  it('filters by status and by alliance', async () => {
    const e = await setup();
    const ids = async (query: string) =>
      (await e.list(e.cookies.sasha, query)).body.suggestions.map((s) => s.id);
    expect(await ids('?status=open')).toEqual([String(e.spam.id), String(e.traps.id)]);
    expect(await ids('?status=done')).toEqual([]);
    expect(await ids(`?alliance=${e.oak.id}`)).toEqual([]);
    await e.parts.service.setStatus(await e.actorOf(VIK), e.traps.id, 'accepted', 'Good');
    const mira = await e.parts.service.create(
      await e.actorOf(MIRA),
      { title: 'Shared rallies', description: 'With OAK', anonymous: false },
      e.clock.now,
    );
    expect(await ids('?status=open')).toEqual([String(mira.id), String(e.spam.id)]);
    expect(await ids('?status=accepted')).toEqual([String(e.traps.id)]);
    expect(await ids(`?alliance=${e.oak.id}`)).toEqual([String(mira.id)]);
    expect(await ids(`?alliance=${e.elm.id}`)).toEqual([String(e.spam.id), String(e.traps.id)]);
    expect(await ids(`?alliance=${e.elm.id}&status=open`)).toEqual([String(e.spam.id)]);
  });

  it('gives 30 a page, and the rest with before (the id of the last one)', async () => {
    const e = await setup();
    // 29 more, older than nothing: the ids are what orders the page.
    await db.insert(suggestions).values(
      Array.from({ length: 29 }, (_, i) => ({
        allianceId: e.elm.id,
        authorId: e.olga.id,
        anonymous: true,
        title: `Idea ${i}`,
        body: 'more',
        authorName: null,
        status: 'open' as const,
        threadId: `post-${i}`,
        createdAt: e.clock.now,
      })),
    );
    const first = await e.list(e.cookies.sasha);
    expect(first.body.suggestions).toHaveLength(30);
    expect(first.body.hasMore).toBe(true);
    const firstIds = first.body.suggestions.map((s) => Number(s.id));
    expect(firstIds).toEqual([...firstIds].sort((a, b) => b - a));
    const last = first.body.suggestions.at(-1)?.id;
    const rest = await e.list(e.cookies.sasha, `?before=${last}`);
    expect(rest.body.suggestions.map((s) => s.id)).toEqual([String(e.traps.id)]);
    expect(rest.body.hasMore).toBe(false);
  });

  it('refuses a filter that is not valid: 400 invalid, through zod', async () => {
    const e = await setup();
    for (const query of [
      '?status=closed',
      '?status=',
      '?alliance=elm',
      '?alliance=-1',
      '?alliance=1234567890',
      '?before=abc',
      '?before=-1',
      '?before=1e3',
      '?before=1234567890',
    ]) {
      const res = await e.list(e.cookies.sasha, query);
      expect({
        query,
        status: res.status,
        code: (res.body as unknown as { error: { code: string } }).error.code,
      }).toEqual({
        query,
        status: 400,
        code: 'invalid',
      });
    }
  });

  it('gives an empty page for an alliance that is not active, and keeps its suggestions in the whole list', async () => {
    const e = await setup();
    const unknown = await e.list(e.cookies.sasha, '?alliance=999999');
    expect(unknown.status).toBe(200);
    expect(unknown.body).toMatchObject({ suggestions: [], hasMore: false, canPost: true });
    const mira = await e.parts.service.create(
      await e.actorOf(MIRA),
      { title: 'Shared rallies', description: 'With OAK', anonymous: false },
      e.clock.now,
    );
    await e.repo.archive(e.oak.id);
    // A filter left on the page from before the archive: an empty page, not an error.
    const archived = await e.list(e.cookies.sasha, `?alliance=${e.oak.id}`);
    expect(archived.status).toBe(200);
    expect(archived.body).toMatchObject({ suggestions: [], hasMore: false });
    expect(archived.body.alliances.map((a) => a.tag)).toEqual(['ELM']);
    // Without the filter its suggestion is still there, with the tag of its alliance.
    const all = await e.list(e.cookies.sasha);
    expect(all.body.suggestions.map((s) => [s.id, s.allianceTag])).toEqual([
      [String(mira.id), 'OAK'],
      [String(e.spam.id), 'ELM'],
      [String(e.traps.id), 'ELM'],
    ]);
    expect((await e.list(e.cookies.sasha, `?alliance=${e.elm.id}`)).body.suggestions).toHaveLength(2);
  });

  it('tells a silenced person that they cannot post (canPost false)', async () => {
    const e = await setup();
    const until = new Date(e.clock.now.getTime() + 3_600_000);
    await db.insert(portalSilences).values({ identityId: e.sasha.id, until, reason: 'noise' });
    expect((await e.list(e.cookies.sasha)).body.canPost).toBe(false);
    expect((await e.list(e.cookies.olga)).body.canPost).toBe(true);
  });

  it('tells a person in timeout on Discord that they cannot post (canPost false)', async () => {
    const e = await setup();
    expect((await e.list(e.cookies.vik)).body.canPost).toBe(true);
    const member = e.gw.members.get(PERSONAS.vik.id);
    if (!member) throw new Error('no Vik');
    member.timeoutUntil = new Date(e.clock.now.getTime() + 3_600_000);
    expect((await e.list(e.cookies.vik)).body.canPost).toBe(false);
  });
});

describe('GET one suggestion', () => {
  it('never names the author of an anonymous suggestion; own only for the author', async () => {
    const e = await setup();
    const { status, body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: String(e.spam.id),
      title: 'Less spam',
      body: 'Fewer pings',
      status: 'open',
      allianceTag: 'ELM',
      author: null,
      anonymous: true,
      statusReason: null,
      own: false,
      canVote: true,
      canChangeStatus: false,
      up: 0,
      down: 0,
      myVote: null,
      createdAt: e.spam.createdAt.toISOString(),
    });
    const json = JSON.stringify(body);
    expect(json).not.toContain(e.olga.id);
    expect(json).not.toContain('Olga');
    expect(json).not.toContain('411111151');
    // Its author gets the same answer but for own: nothing else in it depends on who wrote it.
    const mine = await e.detail(e.spam.id, e.cookies.olga);
    expect(mine.body.own).toBe(true);
    expect(mine.body.author).toBeNull();
    expect({ ...mine.body, own: false }).toEqual(body);
    // The signed one names its author, as the post on Discord does.
    const signed = await e.detail(e.traps.id, e.cookies.sasha);
    expect(signed.body).toMatchObject({ author: 'Vik', anonymous: false, own: false });
    expect((await e.detail(e.traps.id, e.cookies.vik)).body).toMatchObject({
      own: true,
      canChangeStatus: true,
    });
  });

  it('never names the author of an anonymous suggestion to an Admin either', async () => {
    const e = await setup();
    const { status, body } = await e.detail(e.spam.id, e.cookies.root);
    expect(status).toBe(200);
    expect(body).toMatchObject({ author: null, anonymous: true, own: false, canChangeStatus: true });
    const json = JSON.stringify(body);
    expect(json).not.toContain(e.olga.id);
    expect(json).not.toContain('Olga');
    expect(json).not.toContain('411111151');
  });

  it('shows the text with the names of the members, never a snowflake, as the status reason', async () => {
    const e = await setup();
    e.later(11 * 60_000);
    const idea = await e.parts.service.create(
      await e.actorOf(e.sasha.id),
      {
        title: 'Ask the R4',
        description: `Ask <@${PERSONAS.dax.id}> and <@123456789012345678> **now**`,
        anonymous: false,
      },
      e.clock.now,
    );
    await e.parts.service.setStatus(
      await e.actorOf(VIK),
      idea.id,
      'accepted',
      `Thanks <@${PERSONAS.dax.id}>`,
    );
    const { body } = await e.detail(idea.id, e.cookies.olga);
    expect(body.body).toBe('Ask @Dax and @member now');
    expect(body.statusReason).toBe('Thanks @Dax');
    const json = JSON.stringify(body);
    expect(json).not.toContain(PERSONAS.dax.id);
    expect(json).not.toContain('123456789012345678');
  });

  it('links the thread with the webhook of the forum, once, and the replies of the portal go into the post', async () => {
    const e = await setup();
    const threadId = e.spam.threadId;
    const { body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(body.thread).toMatchObject({
      id: threadId,
      name: 'Less spam',
      kind: 'suggestion',
      category: null,
      can: { view: true, write: true },
    });
    expect(await e.row(e.forumId)).toMatchObject({ kind: 'suggestion', parentId: null, linkedBy: null });
    expect(await e.row(threadId)).toMatchObject({ kind: 'suggestion', parentId: e.forumId, linkedBy: null });
    expect(e.hooksIn(e.forumId)).toHaveLength(1);
    // The other suggestion takes the same webhook of the forum.
    const other = await e.detail(e.traps.id, e.cookies.sasha);
    expect(other.body.thread).toMatchObject({ id: e.traps.threadId, name: 'More bear traps' });
    expect(await e.row(e.traps.threadId)).toMatchObject({ kind: 'suggestion', parentId: e.forumId });
    expect(e.hooksIn(e.forumId)).toHaveLength(1);
    // The channels route lists the channels of the chat only: neither the forum nor its threads.
    const channels = await e.get<{ channels: { id: string }[] }>('/api/portal/channels', e.cookies.sasha);
    const listed = channels.body.channels.map((c) => c.id);
    expect(listed).not.toContain(e.forumId);
    expect(listed).not.toContain(threadId);
    expect(listed).toContain(e.idOf('elm-chat'));
    // The first message of the post (the card of the bot, the id of the post) is not saved.
    const saved = await db.select().from(bridgeMessages).where(eq(bridgeMessages.channelId, threadId));
    expect(saved.map((m) => m.discordMessageId)).not.toContain(threadId);
    // The send route in the thread: the webhook of the forum writes into the post.
    const sent = await e.portalSend(
      'POST',
      `/api/portal/channels/${threadId}/messages`,
      { content: 'Yes please' },
      e.cookies.sasha,
    );
    expect(sent.status).toBe(201);
    await e.bridge.outbox.idle();
    const onDiscord = [...e.gw.messages.values()].filter((m) => m.channelId === threadId && m.webhookId);
    expect(onDiscord).toEqual([
      expect.objectContaining({
        username: 'Sasha · portal',
        payload: expect.objectContaining({ content: 'Yes please' }),
      }),
    ]);
  });

  it('shows a closed suggestion read only: no vote, no writing in its thread', async () => {
    const e = await setup();
    await e.detail(e.spam.id, e.cookies.sasha);
    await e.parts.service.setStatus(await e.actorOf(VIK), e.spam.id, 'done', 'Shipped');
    const { body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(body).toMatchObject({ status: 'done', statusReason: 'Shipped', canVote: false });
    expect(body.thread?.can).toMatchObject({ view: true, write: false, attach: false });
    const sent = await e.portalSend(
      'POST',
      `/api/portal/channels/${e.spam.threadId}/messages`,
      { content: 'Too late' },
      e.cookies.sasha,
    );
    expect(sent.status).toBe(403);
    // Rejected closes it too, also for a thread linked only now.
    await e.parts.service.setStatus(await e.actorOf(VIK), e.traps.id, 'rejected', '');
    const rejected = await e.detail(e.traps.id, e.cookies.sasha);
    expect(rejected.body).toMatchObject({ canVote: false, thread: { can: { write: false } } });
  });

  it('gives no thread for a post deleted on Discord and takes its row away; 404 for a suggestion not there', async () => {
    const e = await setup();
    const threadId = e.spam.threadId;
    await e.detail(e.spam.id, e.cookies.sasha);
    expect(await e.row(threadId)).toBeDefined();
    await e.gw.deletePost(threadId);
    const { status, body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body.thread).toBeNull();
    expect(body.title).toBe('Less spam');
    expect(await e.row(threadId)).toBeUndefined();
    expect(e.bridge.linked.has(threadId)).toBe(false);
    // The forum keeps its row (the webhook of the other threads).
    expect(await e.row(e.forumId)).toBeDefined();
    // A post deleted before anyone opened its page: no row is made.
    await e.gw.deletePost(e.traps.threadId);
    expect((await e.detail(e.traps.id, e.cookies.sasha)).body.thread).toBeNull();
    expect(await e.row(e.traps.threadId)).toBeUndefined();
    expect(await e.detail(999_999, e.cookies.sasha)).toEqual({ status: 404, body: NOT_FOUND });
  });

  it('refuses an id that is not valid with 400 invalid', async () => {
    const e = await setup();
    for (const id of ['abc', '-1', '1234567890', '1e3']) {
      const res = await e.detail(id, e.cookies.sasha);
      expect({ id, status: res.status }).toEqual({ id, status: 400 });
    }
  });

  it('waits LINK_RETRY_MS after a webhook of the forum refused: a burst of visits asks Discord once', async () => {
    const e = await setup();
    const create = vi.spyOn(e.gw, 'createWebhook');
    e.gw.failOn = 'createWebhook';
    expect((await e.detail(e.spam.id, e.cookies.sasha)).body.thread).toBeNull();
    // Discord would answer now: the pages opened again, of both suggestions, do not ask before LINK_RETRY_MS.
    const again = await Promise.all([
      e.detail(e.spam.id, e.cookies.sasha),
      e.detail(e.spam.id, e.cookies.olga),
      e.detail(e.traps.id, e.cookies.sasha),
      e.detail(e.traps.id, e.cookies.vik),
    ]);
    for (const res of again) expect(res).toMatchObject({ status: 200, body: { thread: null } });
    e.later(LINK_RETRY_MS - 1);
    expect((await e.detail(e.spam.id, e.cookies.sasha)).body.thread).toBeNull();
    expect(create).toHaveBeenCalledTimes(1);
    expect(await e.row(e.forumId)).toBeUndefined();
    e.later(1);
    expect((await e.detail(e.spam.id, e.cookies.sasha)).body.thread).toMatchObject({ id: e.spam.threadId });
    expect(create).toHaveBeenCalledTimes(2);
    expect(e.hooksIn(e.forumId)).toHaveLength(1);
  });
});

describe('a page that holds when Discord does not', () => {
  it('gives the page without a thread when linking the post fails, and links it on the next visit', async () => {
    const e = await setup();
    const link = vi.spyOn(e.bridge.links, 'linkThread').mockRejectedValueOnce(new Error('db down'));
    const { status, body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({ title: 'Less spam', thread: null });
    expect(link).toHaveBeenCalledTimes(1);
    expect((await e.detail(e.spam.id, e.cookies.sasha)).body.thread).toMatchObject({ id: e.spam.threadId });
  });

  it('waits LINK_RETRY_MS when the token of the forum no longer opens and Discord refuses a new webhook', async () => {
    const e = await setup();
    expect((await e.detail(e.spam.id, e.cookies.sasha)).body.thread).not.toBeNull();
    // A rotated DISCORD_CLIENT_SECRET: the token of the forum was sealed with another key.
    const row = await e.row(e.forumId);
    if (!row) throw new Error('no row of the forum');
    const otherKey = new WebhookVault(Buffer.alloc(32, 7));
    await db
      .update(portalChannels)
      .set({ webhookTokenEnc: otherKey.seal(e.forumId, 'token') })
      .where(eq(portalChannels.channelId, e.forumId));
    const create = vi.spyOn(e.gw, 'createWebhook').mockRejectedValue(new Error('Missing Permissions'));
    const visits: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await e.detail(e.traps.id, e.cookies.sasha);
      visits.push([res.status, res.body.thread]);
      e.later(1000);
    }
    expect(visits).toEqual([
      [200, null],
      [200, null],
      [200, null],
    ]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(await e.row(e.traps.threadId)).toBeUndefined();
    // The outbox does not wait: the webhook deleted on Discord too, a message in a thread already linked has the webhook
    // of the forum made again at once.
    create.mockRestore();
    e.gw.webhooks.delete(row.webhookId);
    const sent = await e.portalSend(
      'POST',
      `/api/portal/channels/${e.spam.threadId}/messages`,
      { content: 'Still here' },
      e.cookies.sasha,
    );
    expect(sent.status).toBe(201);
    await e.bridge.outbox.idle();
    const written = [...e.gw.messages.values()].filter((m) => m.channelId === e.spam.threadId && m.webhookId);
    expect(written.map((m) => m.payload.content)).toEqual(['Still here']);
    const renewed = await e.row(e.forumId);
    expect(renewed?.webhookId).not.toBe(row.webhookId);
    // The page of the other suggestion takes the new webhook from the row, without asking Discord.
    const again = vi.spyOn(e.gw, 'createWebhook');
    expect((await e.detail(e.traps.id, e.cookies.sasha)).body.thread).toMatchObject({ id: e.traps.threadId });
    expect(again).not.toHaveBeenCalled();
    expect(await e.row(e.traps.threadId)).toMatchObject({ webhookId: renewed?.webhookId });
  });

  it('asks again after LINK_RETRY_MS when the token of the forum no longer opens', async () => {
    const e = await setup();
    await e.detail(e.spam.id, e.cookies.sasha);
    const row = await e.row(e.forumId);
    if (!row) throw new Error('no row of the forum');
    await db
      .update(portalChannels)
      .set({ webhookTokenEnc: new WebhookVault(Buffer.alloc(32, 7)).seal(e.forumId, 'token') })
      .where(eq(portalChannels.channelId, e.forumId));
    e.gw.failOn = 'createWebhook';
    expect((await e.detail(e.traps.id, e.cookies.sasha)).body.thread).toBeNull();
    e.later(LINK_RETRY_MS);
    expect((await e.detail(e.traps.id, e.cookies.sasha)).body.thread).toMatchObject({ id: e.traps.threadId });
    expect((await e.row(e.forumId))?.webhookId).not.toBe(row.webhookId);
  });

  it('gives the page without a thread when the post cannot be read, and keeps its row', async () => {
    const e = await setup();
    await e.detail(e.spam.id, e.cookies.sasha);
    vi.spyOn(e.gw, 'getPost').mockRejectedValue(new Error('discord 503'));
    const { status, body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({ title: 'Less spam', author: null, thread: null });
    // Not read is not deleted: the thread stays in the portal.
    expect(await e.row(e.spam.threadId)).toBeDefined();
    expect(e.bridge.linked.has(e.spam.threadId)).toBe(true);
    // A post never linked: no row either.
    expect((await e.detail(e.traps.id, e.cookies.sasha)).body.thread).toBeNull();
    expect(await e.row(e.traps.threadId)).toBeUndefined();
  });

  it('does not link a post that is in another forum (a /setup made the forum again)', async () => {
    const e = await setup();
    const post = e.gw.posts.get(e.spam.threadId);
    if (!post) throw new Error('no post');
    post.forumId = 'old-forum';
    const create = vi.spyOn(e.gw, 'createWebhook');
    const { status, body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({ title: 'Less spam', thread: null });
    expect(await e.row(e.spam.threadId)).toBeUndefined();
    expect(await e.row(e.forumId)).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    // The post in the forum of now links as always.
    expect((await e.detail(e.traps.id, e.cookies.sasha)).body.thread).toMatchObject({ id: e.traps.threadId });
  });
});

describe('who sees the suggestions', () => {
  it('refuses a member waiting for approval', async () => {
    const e = await setup();
    expect((await e.list(e.cookies.mirek)).status).toBe(403);
    expect((await e.detail(e.spam.id, e.cookies.mirek)).status).toBe(403);
  });

  it('shows them to who sees #suggestions on Discord, without Discord through the roles the sync would give', async () => {
    const e = await setup();
    // Sasha (no Discord, the role ELM of the sync), Vik (ELM R5), Mira (OAK R4): the forum is open to all of them.
    for (const cookie of [e.cookies.sasha, e.cookies.vik, e.cookies.mira]) {
      expect((await e.list(cookie)).status).toBe(200);
      expect((await e.detail(e.spam.id, cookie)).status).toBe(200);
    }
    // The role ELM loses the forum: Sasha with it; Vik keeps it through ELM R5.
    const view = await e.gw.permissionView();
    const overwrites = view.channels.get(e.forumId)?.overwrites ?? [];
    const member = await e.role('member', e.elm.id);
    const own = overwrites.find((o) => o.id === member);
    await e.gw.setOverwrites(e.forumId, [
      ...overwrites.filter((o) => o.id !== member),
      {
        id: member,
        type: 'role',
        allow: (own?.allow ?? 0n) & ~P.ViewChannel,
        deny: (own?.deny ?? 0n) | P.ViewChannel,
      },
    ]);
    await db.delete(portalChannels).where(inArray(portalChannels.channelId, [e.forumId, e.spam.threadId]));
    e.bridge.linked.delete(e.spam.threadId);
    e.bridge.linked.delete(e.forumId);
    const hooks = e.hooksIn(e.forumId).length;
    expect(await e.list(e.cookies.sasha)).toEqual({ status: 403, body: FORBIDDEN });
    // The same 403 for a suggestion that is there and for one that is not: nothing to learn from the id.
    expect(await e.detail(e.spam.id, e.cookies.sasha)).toEqual({ status: 403, body: FORBIDDEN });
    expect(await e.detail(999_999, e.cookies.sasha)).toEqual({ status: 403, body: FORBIDDEN });
    // Nothing linked for who does not see the forum.
    expect(await e.row(e.spam.threadId)).toBeUndefined();
    expect(e.hooksIn(e.forumId)).toHaveLength(hooks);
    expect((await e.list(e.cookies.vik)).status).toBe(200);
    expect((await e.detail(e.spam.id, e.cookies.vik)).status).toBe(200);
  });

  it('refuses everyone while the forum is not there (/setup apply not run)', async () => {
    const e = await setup();
    e.gw.channels.delete(e.forumId);
    expect(await e.list(e.cookies.vik)).toEqual({ status: 403, body: FORBIDDEN });
    expect(await e.detail(e.spam.id, e.cookies.vik)).toEqual({ status: 403, body: FORBIDDEN });
  });
});

describe('without its parts', () => {
  it('answers 404 on both routes without the suggestions module, before any validation', async () => {
    const e = await chatEnv(db, { suggestions: null });
    const sasha = await e.approved('sasha', 'R2', '411111150');
    const cookie = await e.portalCookie(sasha.id);
    for (const path of [
      '/api/portal/suggestions',
      '/api/portal/suggestions?status=bogus',
      '/api/portal/suggestions/1',
      '/api/portal/suggestions/abc',
    ]) {
      const res = await e.portalGet(path, cookie);
      expect({ path, status: res.status, body: await res.json() }).toEqual({
        path,
        status: 404,
        body: TURNED_OFF,
      });
    }
  });

  it('gives the page without a thread when the portal has no chat', async () => {
    const e = await setup({ chat: null });
    const { status, body } = await e.detail(e.spam.id, e.cookies.sasha);
    expect(status).toBe(200);
    expect(body).toMatchObject({ title: 'Less spam', author: null, own: false, thread: null });
    expect((await e.list(e.cookies.sasha)).body.suggestions).toHaveLength(2);
    expect(await e.row(e.forumId)).toBeUndefined();
  });
});
