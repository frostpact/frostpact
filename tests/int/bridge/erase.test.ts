import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bridgeMessages,
  jobs,
  mediaCache,
  portalChannelMutes,
  portalReads,
  portalSilences,
  portalUploads,
} from '../../../src/core/db/schema.ts';
import { MissingPermissionsError } from '../../../src/core/gateway/errors.ts';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { ERASE_JOB, deleteOnDiscordJob, eraseBridgeData } from '../../../src/modules/bridge/erase.ts';
import { allowedMentionsFor, webhookUsername } from '../../../src/modules/bridge/payload.ts';
import { jpegWithGps, pngWithText } from '../../fixtures/images.ts';
import { bridgeEnv } from '../helpers/bridgeEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup() {
  const e = await bridgeEnv(db);
  const view = await e.gw.permissionView();
  const idOf = (name: string) => [...view.channels.values()].find((c) => c.name === name)?.id ?? '';
  const chat = idOf('elm-chat');
  const general = idOf('general');
  const hookChat = (await e.linkRow(chat)).hook;
  await e.linkRow(general);
  const sasha = await e.identities.createPortal();
  const vik = await e.identities.createPortal();
  e.bridge.deps.scheduler.register(ERASE_JOB, deleteOnDiscordJob(e.bridge));
  const outbox = e.bridge.outbox;
  const send = async (
    channelId: string,
    author: IdentityId,
    content: string,
    mentioned: IdentityId[] = [],
  ) => {
    const row = await outbox.send(
      {
        channelId,
        authorIdentityId: author,
        content,
        replyToId: null,
        mentionedIdentityIds: mentioned,
        createdAt: e.clock.now,
      },
      {
        username: webhookUsername('Sasha'),
        prefix: '',
        allowedMentions: allowedMentionsFor('', { users: [], mentionEveryone: false }),
      },
    );
    await outbox.idle();
    return (await db.select().from(bridgeMessages).where(eq(bridgeMessages.id, row.id)))[0]!;
  };
  const mine = () => db.select().from(bridgeMessages).where(eq(bridgeMessages.authorIdentityId, sasha));
  const ticks = async () => {
    for (let i = 0; i < 6; i++) if ((await e.bridge.deps.scheduler.tick(e.clock.now)) === 0) return;
  };
  const files = () => readdir(join(e.bridge.deps.mediaDir, 'uploads'));
  return { e, chat, general, hookChat, sasha, vik, send, mine, ticks, files };
}

/** Three messages sent, one failed, the reads, a mute, a silence, two uploads and a mention of Sasha by Vik. */
async function populate(s: Awaited<ReturnType<typeof setup>>) {
  const { e, chat, general, sasha, vik, send } = s;
  const m1 = await send(chat, sasha, 'one');
  const m2 = await send(chat, sasha, 'two');
  const m3 = await send(general, sasha, 'three');
  const failed = await e.bridge.repo.insertFromPortal({
    channelId: chat,
    authorIdentityId: sasha,
    content: 'failed',
    replyToId: null,
    mentionedIdentityIds: [],
    createdAt: e.clock.now,
  });
  await e.bridge.repo.markFailed(failed.id);
  const theirs = await send(chat, vik, 'hello <portal:x>', [sasha, vik]);
  await e.bridge.repo.markRead(sasha, chat, m2.id);
  await e.bridge.repo.setMuted(sasha, general, true);
  await db
    .insert(portalSilences)
    .values({ identityId: sasha, until: new Date(e.clock.now.getTime() + 1000), by: null, reason: 'x' });
  // One upload already sent with a message (the row stays until the sweep), one still free.
  const sentUp = await e.bridge.uploads.save(sasha, jpegWithGps());
  await e.bridge.uploads.claim(sasha, [sentUp.id], m1.id);
  await e.bridge.uploads.save(sasha, pngWithText());
  // A file of the cache of the first message and one of somebody else's.
  await writeFile(join(e.bridge.deps.mediaDir, 'cache', 'mine-file'), 'x');
  await writeFile(join(e.bridge.deps.mediaDir, 'cache', 'their-file'), 'y');
  const now = e.clock.now;
  await db.insert(mediaCache).values([
    {
      key: `a:${m1.id}:1`,
      bridgeMessageId: m1.id,
      file: 'mine-file',
      contentType: 'image/png',
      size: 1,
      lastUsedAt: now,
    },
    {
      key: `a:${theirs.id}:1`,
      bridgeMessageId: theirs.id,
      file: 'their-file',
      contentType: 'image/png',
      size: 1,
      lastUsedAt: now,
    },
  ]);
  return { m1, m2, m3, failed, theirs };
}

describe('eraseBridgeData', () => {
  it('removes every row and file of the person at once and queues the Discord deletions without text', async () => {
    const s = await setup();
    const { e, sasha, mine, files } = s;
    const { m1, m2, m3, theirs } = await populate(s);
    expect(await files()).toHaveLength(2);
    const before = e.events.length;
    await eraseBridgeData(e.bridge, sasha);
    expect(await mine()).toEqual([]);
    expect(await db.select().from(portalReads).where(eq(portalReads.identityId, sasha))).toEqual([]);
    expect(
      await db.select().from(portalChannelMutes).where(eq(portalChannelMutes.identityId, sasha)),
    ).toEqual([]);
    expect(await db.select().from(portalSilences).where(eq(portalSilences.identityId, sasha))).toEqual([]);
    expect(await db.select().from(portalUploads)).toEqual([]);
    expect(await files()).toEqual([]);
    const vikRow = (await db.select().from(bridgeMessages).where(eq(bridgeMessages.id, theirs.id)))[0]!;
    expect(vikRow.mentionedIdentityIds).toEqual([s.vik]);
    const queued = await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB));
    expect(queued).toHaveLength(1);
    expect(queued[0]!.maxAttempts).toBe(5);
    const payload = queued[0]!.payload as { items: { channelId: string; messageId: string }[] };
    expect(payload.items.map((i) => i.messageId).sort()).toEqual(
      [m1, m2, m3].map((m) => m.discordMessageId!).sort(),
    );
    const text = JSON.stringify(queued[0]!.payload);
    for (const word of ['one', 'two', 'three', sasha]) expect(text).not.toContain(word);
    const deletes = e.events.slice(before).filter((x) => x.kind === 'chat' && x.type === 'delete');
    expect(deletes).toHaveLength(4);
    // A message that was not `sent` was only visible to its author.
    expect(deletes.map((d) => (d.kind === 'chat' ? d.onlyFor : 'x'))).toEqual([null, null, null, sasha]);
    const cache = await db.select().from(mediaCache);
    expect(cache.map((c) => c.file)).toEqual(['their-file']);
    expect(await readdir(join(e.bridge.deps.mediaDir, 'cache'))).toEqual(['their-file']);
  });

  it('tells the portal of the deletions even when a file of the cache cannot be removed', async () => {
    const s = await setup();
    const { e, sasha } = s;
    await populate(s);
    // The file of the cache is a folder now: rm without `recursive` refuses it, as it would a file it may not touch.
    const cache = join(e.bridge.deps.mediaDir, 'cache');
    await rm(join(cache, 'mine-file'));
    await mkdir(join(cache, 'mine-file'));
    const warn = vi.spyOn(e.logger, 'warn');
    const before = e.events.length;
    await eraseBridgeData(e.bridge, sasha);
    const deletes = e.events.slice(before).filter((x) => x.kind === 'chat' && x.type === 'delete');
    expect(deletes).toHaveLength(4);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ file: 'mine-file' }),
      'delete my data: could not remove a file of the cache',
    );
  });

  it('the job deletes the three messages with the webhook, and a bot delete where the channel is no longer linked', async () => {
    const s = await setup();
    const { e, sasha, chat, general, ticks } = s;
    const { m1, m2, m3 } = await populate(s);
    await eraseBridgeData(e.bridge, sasha);
    // Unlinked between the erase and the job.
    e.bridge.linked.delete(general);
    await e.bridge.repo.deleteChannel(general);
    const bot = vi.spyOn(e.gw, 'deleteMessage');
    await ticks();
    for (const m of [m1, m2, m3]) expect(e.gw.messages.has(m.discordMessageId!)).toBe(false);
    expect(bot).toHaveBeenCalledWith(general, m3.discordMessageId);
    expect(e.gw.messagesIn(chat).map((m) => m.content)).toEqual(['hello <portal:x>']);
  });

  it('a message already deleted by hand, and one written by a webhook that was recreated, are not an error', async () => {
    const s = await setup();
    const { e, sasha, chat, hookChat, send, ticks } = s;
    const old = await send(chat, sasha, 'old');
    e.gw.webhooks.delete(hookChat.id);
    const fresh = await send(chat, sasha, 'new');
    const byHand = await send(chat, sasha, 'by hand');
    await e.gw.deleteMessage(chat, byHand.discordMessageId!);
    await eraseBridgeData(e.bridge, sasha);
    await ticks();
    for (const m of [old, fresh, byHand]) expect(e.gw.messages.has(m.discordMessageId!)).toBe(false);
    const [job] = await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB));
    expect(job!.doneAt).not.toBeNull();
    expect(job!.lastError ?? null).toBeNull();
  });

  it('a transient error on the first of three: the other two go in the first round, the first in a later job alone', async () => {
    const s = await setup();
    const { e, sasha, chat, send, mine } = s;
    const ms = [await send(chat, sasha, 'a'), await send(chat, sasha, 'b'), await send(chat, sasha, 'c')];
    await eraseBridgeData(e.bridge, sasha);
    e.gw.failOn = 'deleteWebhookMessage';
    await e.bridge.deps.scheduler.tick(e.clock.now);
    expect(await mine()).toEqual([]);
    const present = () => ms.map((m) => e.gw.messages.has(m.discordMessageId!));
    expect(present()).toEqual([true, false, false]);
    const open = (await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB))).filter(
      (j) => j.doneAt === null,
    );
    expect(open).toHaveLength(1);
    expect((open[0]!.payload as { items: unknown[] }).items).toEqual([
      { channelId: chat, messageId: ms[0]!.discordMessageId },
    ]);
    expect(open[0]!.maxAttempts).toBe(5);
    await e.bridge.deps.scheduler.tick(new Date(e.clock.now.getTime() + 3_600_000));
    expect(present()).toEqual([false, false, false]);
    expect(
      (await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB))).every((j) => j.doneAt !== null),
    ).toBe(true);
  });

  it('a permanent refusal is logged and not retried, and the items after it are deleted', async () => {
    const s = await setup();
    const { e, sasha, chat, send, ticks } = s;
    const ms = [await send(chat, sasha, 'a'), await send(chat, sasha, 'b'), await send(chat, sasha, 'c')];
    await eraseBridgeData(e.bridge, sasha);
    vi.spyOn(e.bridge.outbox, 'deleteOnDiscord').mockImplementationOnce(async () => {
      throw new MissingPermissionsError(chat);
    });
    const warn = vi.spyOn(e.logger, 'warn');
    await e.bridge.deps.scheduler.tick(e.clock.now);
    expect(warn).toHaveBeenCalled();
    await ticks();
    const jobsNow = await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB));
    expect(jobsNow).toHaveLength(1);
    expect(jobsNow[0]!.doneAt).not.toBeNull();
    expect(jobsNow[0]!.attempts).toBe(1);
    // The refused one stays on Discord (logged); the two after it are gone.
    expect(ms.map((m) => e.gw.messages.has(m.discordMessageId!))).toEqual([true, false, false]);
  });

  it('a message that became sent while the erase ran is in the job with its Discord id', async () => {
    const s = await setup();
    const { e, sasha, chat, hookChat } = s;
    const row = await e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: sasha,
      content: 'on its way',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    const real = e.bridge.uploads.eraseIdentity.bind(e.bridge.uploads);
    let discordId = '';
    vi.spyOn(e.bridge.uploads, 'eraseIdentity').mockImplementation(async (id) => {
      await real(id);
      // The delivery ends here: Discord took it and the row gets its id.
      const sent = await e.gw.executeWebhook({ id: hookChat.id, token: hookChat.token }, {
        content: 'on its way',
        username: 'Sasha',
        files: [],
      } as never);
      discordId = sent.id;
      await e.bridge.repo.markSent(row.id, { discordMessageId: sent.id, attachments: [], embeds: [] });
    });
    await eraseBridgeData(e.bridge, sasha);
    const [job] = await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB));
    expect((job!.payload as { items: unknown[] }).items).toEqual([{ channelId: chat, messageId: discordId }]);
    await e.bridge.deps.scheduler.tick(e.clock.now);
    expect(e.gw.messages.has(discordId)).toBe(false);
  });

  it('when queueing fails nothing is deleted and a new erase finds the rows again', async () => {
    const s = await setup();
    const { e, sasha, chat, send, mine, ticks } = s;
    const m = await send(chat, sasha, 'x');
    vi.spyOn(e.bridge.deps.scheduler, 'enqueueIn').mockRejectedValueOnce(new Error('db down'));
    await expect(eraseBridgeData(e.bridge, sasha)).rejects.toThrow('db down');
    expect(await mine()).toHaveLength(1);
    expect(await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB))).toEqual([]);
    await eraseBridgeData(e.bridge, sasha);
    expect(await mine()).toEqual([]);
    await ticks();
    expect(e.gw.messages.has(m.discordMessageId!)).toBe(false);
  });

  it('keeps the messages the person wrote on Discord', async () => {
    const s = await setup();
    const { e, sasha, chat, send, mine, ticks } = s;
    await send(chat, sasha, 'from the portal');
    const { id } = await e.discordSays(chat, '300000000000000009', 'from Discord');
    await db
      .update(bridgeMessages)
      .set({ authorIdentityId: sasha })
      .where(eq(bridgeMessages.discordMessageId, id));
    await eraseBridgeData(e.bridge, sasha);
    await ticks();
    expect((await mine()).map((r) => r.content)).toEqual(['from Discord']);
    expect(e.gw.messages.has(id)).toBe(true);
  });

  it('queues nothing when the person has no message on Discord', async () => {
    const { e, sasha } = await setup();
    await eraseBridgeData(e.bridge, sasha);
    expect(await db.select().from(jobs).where(eq(jobs.type, ERASE_JOB))).toEqual([]);
  });
});
