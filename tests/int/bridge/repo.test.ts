import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '../../../src/core/db/schema.ts';
import { portalChannels } from '../../../src/core/db/schema.ts';
import type { ChatReaction } from '../../../src/core/gateway/types.ts';
import { BridgeRepo, type NewDiscordMessage } from '../../../src/modules/bridge/repo.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';
import { openTestDb, testDatabaseUrl, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const CH = '5000';
const CH2 = '5001';
const AT = new Date('2026-11-27T10:00:00Z');
const reader = testIdentity('reader');
const peer = testIdentity('peer');
const other = testIdentity('other');

async function setup() {
  const e = await adminEnv(db);
  await db.insert(portalChannels).values(
    [CH, CH2].map((channelId) => ({
      channelId,
      kind: 'linked' as const,
      webhookId: 'wh',
      webhookTokenEnc: 'enc',
    })),
  );
  return { e, repo: e.bridge?.repo as BridgeRepo };
}

const fromDiscord = (discordMessageId: string, over: Partial<NewDiscordMessage> = {}): NewDiscordMessage => ({
  channelId: CH,
  discordMessageId,
  authorIdentityId: peer,
  authorDiscordId: 'peer',
  authorName: null,
  content: `message ${discordMessageId}`,
  replyToId: null,
  embeds: [],
  attachments: [],
  reactions: [],
  mentionedIdentityIds: [],
  createdAt: AT,
  editedAt: null,
  ...over,
});

/** Messages of the second channel, which no read of the first one may show, count or delete. */
async function noise(repo: BridgeRepo): Promise<void> {
  await repo.insertFromDiscord(fromDiscord('9001', { channelId: CH2, mentionedIdentityIds: [reader] }));
  await repo.insertFromDiscord(fromDiscord('9002', { channelId: CH2 }));
  const failed = await repo.insertFromPortal({ ...fromPortal(reader), channelId: CH2 });
  await repo.markFailed(failed.id);
}

const fromPortal = (author = reader) => ({
  channelId: CH,
  authorIdentityId: author,
  content: 'hello',
  replyToId: null,
  mentionedIdentityIds: [],
  createdAt: AT,
});

describe('BridgeRepo messages', () => {
  it('saves a Discord message once', async () => {
    const { repo } = await setup();
    const first = await repo.insertFromDiscord(fromDiscord('1001'));
    expect(first).toMatchObject({ discordMessageId: '1001', status: 'sent', viaPortal: false });
    expect(await repo.insertFromDiscord(fromDiscord('1001', { content: 'again' }))).toBeNull();
    const all = await repo.page(CH, { before: null, limit: 10, viewer: reader });
    expect(all.rows.map((r) => r.content)).toEqual(['message 1001']);
  });

  it('fails only a row still sending: a late failure never takes back a message already sent', async () => {
    const { repo } = await setup();
    const row = await repo.insertFromPortal(fromPortal());
    const sent = await repo.markSent(row.id, { discordMessageId: '7001', attachments: [], embeds: [] });
    expect(sent?.status).toBe('sent');
    expect(await repo.markFailed(row.id)).toBeNull();
    expect((await repo.message(row.id))?.status).toBe('sent');
  });

  it('advances the last message with the larger snowflake, compared as numbers', async () => {
    const { repo } = await setup();
    await repo.advance(CH, '99');
    await repo.advance(CH, '100');
    expect((await repo.channel(CH))?.lastMessageId).toBe('100');
    await repo.advance(CH, '99');
    expect((await repo.channel(CH))?.lastMessageId).toBe('100');
  });

  it('pages the newest first, oldest first in the answer, hiding the unsent messages of others', async () => {
    const { repo } = await setup();
    const m1 = await repo.insertFromDiscord(fromDiscord('1001'));
    const m2 = await repo.insertFromDiscord(fromDiscord('1002'));
    const m3 = await repo.insertFromDiscord(fromDiscord('1003'));
    await noise(repo);
    const theirs = await repo.insertFromPortal(fromPortal(other));
    await repo.markFailed(theirs.id);
    const mine = await repo.insertFromPortal(fromPortal(reader));
    await repo.markFailed(mine.id);
    const page = await repo.page(CH, { before: null, limit: 2, viewer: reader });
    expect(page.rows.map((r) => r.id)).toEqual([m3?.id, mine.id]);
    expect(page.hasMore).toBe(true);
    const older = await repo.page(CH, { before: m3?.id ?? 0, limit: 5, viewer: reader });
    expect(older.rows.map((r) => r.id)).toEqual([m1?.id, m2?.id]);
    expect(older.hasMore).toBe(false);
    const seenByOther = await repo.page(CH, { before: null, limit: 10, viewer: other });
    expect(seenByOther.rows.map((r) => r.id)).toEqual([m1?.id, m2?.id, m3?.id, theirs.id]);
  });

  it('replays what came after an id, with the same visibility', async () => {
    const { repo } = await setup();
    const m1 = await repo.insertFromDiscord(fromDiscord('1001'));
    const m2 = await repo.insertFromDiscord(fromDiscord('1002'));
    await noise(repo);
    const theirs = await repo.insertFromPortal(fromPortal(other));
    const rows = await repo.after([CH], m1?.id ?? 0, reader, 10);
    expect(rows.map((r) => r.id)).toEqual([m2?.id]);
    expect((await repo.after([CH], m1?.id ?? 0, other, 10)).map((r) => r.id)).toEqual([m2?.id, theirs.id]);
    expect(await repo.after([], 0, reader, 10)).toEqual([]);
  });

  it('counts the unread messages of others after the last read, and the mentions apart', async () => {
    const { repo } = await setup();
    const m1 = await repo.insertFromDiscord(fromDiscord('1001'));
    await repo.insertFromDiscord(fromDiscord('1002'));
    await repo.insertFromDiscord(fromDiscord('1003', { mentionedIdentityIds: [reader] }));
    const own = await repo.insertFromPortal(fromPortal(reader));
    await repo.markSent(own.id, { discordMessageId: '1004', attachments: [], embeds: [] });
    await noise(repo);
    const pending = await repo.insertFromPortal(fromPortal(other));
    expect(pending.status).toBe('sending');
    const all = await repo.unread(reader, [CH]);
    expect([...all.keys()]).toEqual([CH]);
    const before = all.get(CH);
    expect(before).toMatchObject({ unread: 3, mentions: 1, lastId: own.id });
    await repo.markRead(reader, CH, m1?.id ?? 0);
    expect((await repo.unread(reader, [CH])).get(CH)).toMatchObject({ unread: 2, mentions: 1 });
    // A lower id does not go back.
    await repo.markRead(reader, CH, 0);
    expect((await repo.unread(reader, [CH])).get(CH)).toMatchObject({ unread: 2, mentions: 1 });
    await repo.markRead(reader, CH, own.id);
    expect((await repo.unread(reader, [CH])).get(CH)).toMatchObject({ unread: 0, mentions: 0 });
    expect((await repo.unread(reader, [])).size).toBe(0);
  });

  it('turns the sending rows into failed at start-up and returns them', async () => {
    const { repo } = await setup();
    const a = await repo.insertFromPortal(fromPortal());
    const b = await repo.insertFromPortal(fromPortal(other));
    const sent = await repo.insertFromPortal(fromPortal());
    await repo.markSent(sent.id, { discordMessageId: '2001', attachments: [], embeds: [] });
    const stuck = await repo.failStuck();
    expect(stuck.map((r) => [r.id, r.status]).sort()).toEqual([
      [a.id, 'failed'],
      [b.id, 'failed'],
    ]);
    expect((await repo.message(sent.id))?.status).toBe('sent');
    expect((await repo.markSending(a.id))?.status).toBe('sending');
    expect(await repo.markSending(sent.id)).toBeNull();
  });

  it('deletes by Discord id only in the channel it is asked for', async () => {
    const { repo } = await setup();
    await repo.insertFromDiscord(fromDiscord('1001'));
    await repo.insertFromDiscord(fromDiscord('1002', { channelId: CH2 }));
    const gone = await repo.deleteByDiscordIds(CH, ['1001', '1002']);
    expect(gone.map((r) => r.discordMessageId)).toEqual(['1001']);
    expect((await repo.byDiscordId('1002'))?.channelId).toBe(CH2);
    expect(await repo.deleteByDiscordIds(CH, [])).toEqual([]);
  });

  it('keeps the mutes and removes them', async () => {
    const { repo } = await setup();
    await repo.setMuted(reader, CH, true);
    await repo.setMuted(reader, CH, true);
    expect([...(await repo.muted(reader))]).toEqual([CH]);
    await repo.setMuted(reader, CH, false);
    expect((await repo.muted(reader)).size).toBe(0);
  });

  it('links a channel once and unlinks it with its messages', async () => {
    const { repo } = await setup();
    const row = {
      channelId: '6000',
      kind: 'linked' as const,
      parentId: null,
      webhookId: 'w',
      webhookTokenEnc: 'e',
      linkedBy: null,
      linkedAt: AT,
    };
    expect(await repo.insertChannel(row)).toBe(true);
    expect(await repo.insertChannel(row)).toBe(false);
    const inside = await repo.insertFromDiscord(fromDiscord('3001', { channelId: '6000' }));
    expect(await repo.setWebhook('6000', 'w2', 'e2', 'other')).toBe(false);
    expect(await repo.setWebhook('6000', 'w2', 'e2', 'w')).toBe(true);
    expect(await repo.channel('6000')).toMatchObject({ webhookId: 'w2', webhookTokenEnc: 'e2' });
    expect(await repo.deleteChannel('6000')).toBe(true);
    expect(await repo.message(inside?.id ?? 0)).toBeNull();
    expect(await repo.deleteChannel('6000')).toBe(false);
  });
});

describe('BridgeRepo.deleteChannel of a channel with thousands of messages (migration 0018)', () => {
  // Every message deleted with its channel clears the replies to it and deletes its images and cached files: without an
  // index on those references each of them read the whole table, and a big channel passed the limit of a statement.
  // A pool with a short limit of its own.
  const limited = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1, statement_timeout: 2_000 });
  const limitedDb = drizzle({ client: limited, schema });
  afterAll(() => limited.end());

  it('unlinks it within the limit, and the answers in another channel lose their target', async () => {
    await db.insert(portalChannels).values(
      [CH, CH2].map((channelId) => ({
        channelId,
        kind: 'linked' as const,
        webhookId: 'wh',
        webhookTokenEnc: 'enc',
      })),
    );
    await db.execute(sql`insert into bridge_messages (channel_id, content, created_at)
      select ${CH}, 'm', ${AT} from generate_series(1, 4000)`);
    // 36 000 messages in the other channel; the first 4 000 answer one message of the first channel each.
    await db.execute(sql`insert into bridge_messages (channel_id, content, created_at, reply_to_id)
      select ${CH2}, 'r', ${AT},
        case when n <= 4000 then (select min(id) from bridge_messages where channel_id = ${CH}) + n - 1 end
      from generate_series(1, 36000) as n`);
    await db.execute(sql`analyze bridge_messages`);
    expect(await new BridgeRepo(limitedDb).deleteChannel(CH)).toBe(true);
    const left = await db.execute<{ n: number; answers: number }>(
      sql`select count(*)::int as n, count(reply_to_id)::int as answers from bridge_messages`,
    );
    expect(left.rows).toEqual([{ n: 36000, answers: 0 }]);
  });
});

describe('BridgeRepo reactions', () => {
  const heart: ChatReaction['emoji'] = { id: null, name: '❤️', animated: false };
  const custom: ChatReaction['emoji'] = { id: '777', name: 'elm', animated: false };
  const countsOf = async (repo: BridgeRepo, id: string) =>
    ((await repo.byDiscordId(id))?.reactions ?? []).map((r) => [r.emoji.name, r.count]);

  it('takes the count Discord gives', async () => {
    const { repo } = await setup();
    await repo.insertFromDiscord(fromDiscord('1001'));
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: heart, count: 4 });
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: custom, count: 1 });
    expect(await countsOf(repo, '1001')).toEqual([
      ['❤️', 4],
      ['elm', 1],
    ]);
    await repo.applyReaction({ kind: 'remove', discordMessageId: '1001', emoji: heart, count: 3 });
    expect(await countsOf(repo, '1001')).toEqual([
      ['❤️', 3],
      ['elm', 1],
    ]);
  });

  it('adds and removes one when there is no count, and drops an emoji that reaches zero', async () => {
    const { repo } = await setup();
    await repo.insertFromDiscord(fromDiscord('1001'));
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: heart, count: null });
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: heart, count: null });
    expect(await countsOf(repo, '1001')).toEqual([['❤️', 2]]);
    await repo.applyReaction({ kind: 'remove', discordMessageId: '1001', emoji: heart, count: null });
    expect(await countsOf(repo, '1001')).toEqual([['❤️', 1]]);
    await repo.applyReaction({ kind: 'remove', discordMessageId: '1001', emoji: heart, count: null });
    expect(await countsOf(repo, '1001')).toEqual([]);
    expect(
      await repo.applyReaction({ kind: 'add', discordMessageId: 'missing', emoji: heart, count: null }),
    ).toBeNull();
  });

  it('tells two emoji apart by id, or by name when they have none, and clears one or all', async () => {
    const { repo } = await setup();
    await repo.insertFromDiscord(fromDiscord('1001'));
    const renamed = { ...custom, name: 'elm-renamed' };
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: custom, count: null });
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: renamed, count: null });
    await repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: heart, count: null });
    expect((await countsOf(repo, '1001')).map(([, n]) => n)).toEqual([2, 1]);
    await repo.applyReaction({ kind: 'clearEmoji', discordMessageId: '1001', emoji: custom });
    expect(await countsOf(repo, '1001')).toEqual([['❤️', 1]]);
    await repo.applyReaction({ kind: 'clear', discordMessageId: '1001' });
    expect(await countsOf(repo, '1001')).toEqual([]);
  });

  it('counts two reactions in parallel on the same message (row lock)', async () => {
    const { repo } = await setup();
    await repo.insertFromDiscord(fromDiscord('1001'));
    await Promise.all(
      Array.from({ length: 8 }, () =>
        repo.applyReaction({ kind: 'add', discordMessageId: '1001', emoji: heart, count: null }),
      ),
    );
    expect(await countsOf(repo, '1001')).toEqual([['❤️', 8]]);
  });
});

describe('BridgeRepo.portalPeople', () => {
  it('lists the approved members without Discord, not the ones with Discord or waiting', async () => {
    const { e, repo } = await setup();
    const dana = await portalPerson(db, 'dana');
    const vik = testIdentity(PERSONAS.vik.id);
    await e.members.addApproved(
      dana.id,
      e.oak.id,
      lookedUp('411111112', { nickname: 'Dana' }),
      'R4',
      vik,
      e.clock.now,
    );
    await e.approved('300000000000000001', e.elm.id, 'R2', '411111111', { nickname: 'Ana' });
    const eli = await portalPerson(db, 'eli');
    await e.members.submitRequest(eli.id, e.elm.id, lookedUp('411111113'), e.clock.now);
    expect(await repo.portalPeople()).toEqual([
      { identityId: dana.id, allianceId: e.oak.id, rank: 'R4', nickname: 'Dana' },
    ]);
  });
});
