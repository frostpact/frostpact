import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bridgeMessages,
  mediaCache,
  portalChannelMutes,
  portalChannels,
  portalReads,
  portalUploads,
} from '../../../src/core/db/schema.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const CH = '310000000000000001';
const link = () =>
  db
    .insert(portalChannels)
    .values({ channelId: CH, kind: 'linked', webhookId: 'w1', webhookTokenEnc: 'v1.x.y.z' });
const message = (discordMessageId: string | null, extra: Partial<typeof bridgeMessages.$inferInsert> = {}) =>
  db
    .insert(bridgeMessages)
    .values({ channelId: CH, discordMessageId, content: 'hi', createdAt: new Date(), ...extra })
    .returning();

describe('migration 0014: the tables of the chat', () => {
  it('deletes the messages, the reads, the mutes, the uploads and the cache of a channel with it', async () => {
    const p = await portalPerson(db, 'ana');
    await link();
    const [m] = await message('320000000000000001');
    await db.insert(portalReads).values({ identityId: p.id, channelId: CH, lastReadId: m!.id });
    await db.insert(portalChannelMutes).values({ identityId: p.id, channelId: CH });
    await db
      .insert(portalUploads)
      .values({ identityId: p.id, mime: 'image/png', size: 10, messageId: m!.id });
    await db.insert(mediaCache).values({
      key: `a:${m!.id}:1`,
      bridgeMessageId: m!.id,
      file: 'f',
      contentType: 'image/png',
      size: 1,
      lastUsedAt: new Date(),
    });
    await db.delete(portalChannels).where(eq(portalChannels.channelId, CH));
    for (const t of [bridgeMessages, portalReads, portalChannelMutes, portalUploads, mediaCache]) {
      expect(await db.select().from(t)).toEqual([]);
    }
  });

  it('keeps one row per Discord message, lets a reply outlive the message it answers and refuses an unknown status', async () => {
    await link();
    const [first] = await message('320000000000000001');
    await expect(message('320000000000000001')).rejects.toThrow();
    const [reply] = await message('320000000000000002', { replyToId: first!.id });
    await db.delete(bridgeMessages).where(eq(bridgeMessages.id, first!.id));
    const [kept] = await db.select().from(bridgeMessages).where(eq(bridgeMessages.id, reply!.id));
    expect(kept?.replyToId).toBeNull();
    await expect(
      db.execute(
        sql`insert into bridge_messages (channel_id, created_at, status) values (${CH}, now(), 'lost')`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into portal_channels (channel_id, kind, webhook_id, webhook_token_enc) values ('1', 'thread', 'w', 't')`,
      ),
    ).rejects.toThrow();
  });

  it('keeps many messages of the portal without a Discord id', async () => {
    await link();
    await message(null, { status: 'sending', viaPortal: true });
    await message(null, { status: 'failed', viaPortal: true });
    expect(await db.select().from(bridgeMessages)).toHaveLength(2);
  });
});
