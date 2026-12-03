import { readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { bridgeMessages, mediaCache } from '../../../src/core/db/schema.ts';
import type { ChatAttachment } from '../../../src/core/gateway/types.ts';
import { MAX_PROXY_BYTES, MediaCache } from '../../../src/modules/bridge/media.ts';
import { pngWithText } from '../../fixtures/images.ts';
import { bridgeEnv } from '../helpers/bridgeEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const CDN = 'https://cdn.discordapp.com/attachments/1/';
const enc = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const e = await bridgeEnv(db);
  const view = await e.gw.permissionView();
  const chat = [...view.channels.values()].find((c) => c.name === 'elm-chat')?.id ?? '';
  await e.linkRow(chat);
  let next = 5000;
  const attachment = (over: Partial<ChatAttachment> = {}): ChatAttachment => {
    const id = String(next++);
    return {
      id,
      name: `${id}.png`,
      size: 10,
      contentType: 'image/png',
      width: 1,
      height: 1,
      url: `${CDN}${id}/${id}.png`,
      description: null,
      ...over,
    };
  };
  const seed = async (attachments: ChatAttachment[], discordMessageId: string | null = String(next++)) => {
    const row = await e.bridge.repo.insertFromDiscord({
      channelId: chat,
      discordMessageId,
      authorIdentityId: null,
      authorDiscordId: null,
      authorName: 'x',
      content: '',
      replyToId: null,
      embeds: [],
      attachments,
      reactions: [],
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
      editedAt: null,
    });
    if (!row) throw new Error('not saved');
    return row;
  };
  const cacheDir = join(e.bridge.deps.mediaDir, 'cache');
  return { e, chat, attachment, seed, cacheDir, media: e.bridge.media };
}

describe('MediaCache', () => {
  it('downloads an attachment once, then serves it from disk and moves last_used_at forward', async () => {
    const { e, attachment, seed, cacheDir, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const first = await media.attachment(row.id, a.id);
    expect(first).toMatchObject({ contentType: 'image/png', inline: true, name: a.name });
    expect(first?.path.startsWith(cacheDir)).toBe(true);
    expect(e.cdn.calls).toEqual([a.url]);
    const [saved] = await db.select().from(mediaCache);
    expect(saved).toMatchObject({ key: `a:${row.id}:${a.id}`, bridgeMessageId: row.id, size: first?.size });
    expect(await readdir(cacheDir)).toEqual([saved?.file]);

    e.clock.now = new Date(e.clock.now.getTime() + 60_000);
    const second = await media.attachment(row.id, a.id);
    expect(second?.path).toBe(first?.path);
    expect(e.cdn.calls).toHaveLength(1);
    const [again] = await db.select().from(mediaCache);
    expect(again?.lastUsedAt.getTime()).toBe(e.clock.now.getTime());
    expect(again!.lastUsedAt.getTime()).toBeGreaterThan(saved!.lastUsedAt.getTime());
  });

  it('reads the message again when the signed URL expired and saves the new URLs', async () => {
    const { e, chat, attachment, seed, media } = await setup();
    const old = attachment({ url: `${CDN}7001/old.png`, id: '7001' });
    const fresh = { ...old, url: `${CDN}7001/new.png?ex=2` };
    const discordId = e.gw.addChatMessage(chat, '1', 'pic', {
      chat: { attachments: [fresh], embeds: [], reactions: [], mentions: [] },
    });
    const row = await seed([old], discordId);
    e.cdn.put(old.url, pngWithText(), 'image/png');
    e.cdn.expire(old.url);
    e.cdn.put(fresh.url, pngWithText(), 'image/png');
    const got = await media.attachment(row.id, old.id);
    expect(got?.inline).toBe(true);
    expect(e.cdn.calls).toEqual([old.url, fresh.url]);
    const saved = await e.bridge.repo.message(row.id);
    expect(saved?.attachments[0]?.url).toBe(fresh.url);
  });

  it('refuses an attachment over 25 MB without downloading it', async () => {
    const { e, attachment, seed, media } = await setup();
    const a = attachment({ size: MAX_PROXY_BYTES + 1 });
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    expect(await media.attachment(row.id, a.id)).toBeNull();
    expect(e.cdn.calls).toEqual([]);
  });

  it('downloads only from the hosts of the CDN of Discord (no SSRF), over https, without credentials', async () => {
    const { e, attachment, seed, media } = await setup();
    const urls = [
      'https://evil.example/attachments/1/2/a.png',
      'https://cdn.discordapp.com.evil.example/a.png',
      'https://evil.example/cdn.discordapp.com/a.png',
      'https://cdn.discordapp.com@evil.example/a.png',
      'http://cdn.discordapp.com/attachments/1/2/a.png',
      'https://cdn.discordapp.com:8443/attachments/1/2/a.png',
      'http://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      'not a url',
    ];
    for (const url of urls) {
      const a = attachment({ url });
      const row = await seed([a]);
      e.cdn.put(url, pngWithText(), 'image/png');
      expect(await media.attachment(row.id, a.id), url).toBeNull();
    }
    expect(e.cdn.calls).toEqual([]);
    // media.discordapp.net is the second host that is allowed.
    const ok = attachment({ url: 'https://media.discordapp.net/attachments/1/2/a.png' });
    const row = await seed([ok]);
    e.cdn.put(ok.url, pngWithText(), 'image/png');
    expect(await media.attachment(row.id, ok.id)).not.toBeNull();
  });

  it('uses only digits for the ids in the keys and the paths (no path traversal)', async () => {
    const { e, attachment, seed, cacheDir, media } = await setup();
    const bad = attachment({ id: '../../x' });
    const row = await seed([bad]);
    e.cdn.put(bad.url, pngWithText(), 'image/png');
    expect(await media.attachment(row.id, '../../x')).toBeNull();
    expect(await media.attachment(row.id, 'a/b')).toBeNull();
    expect(await media.attachment(1.5, '123')).toBeNull();
    expect(await media.emoji('../../etc/passwd')).toBeNull();
    expect(await media.emoji('12a')).toBeNull();
    expect(await media.emoji('')).toBeNull();
    expect(e.cdn.calls).toEqual([]);
    expect(await readdir(cacheDir)).toEqual([]);
    // What is written is named by a hash, never by an id.
    const good = attachment();
    const row2 = await seed([good]);
    e.cdn.put(good.url, pngWithText(), 'image/png');
    const got = await media.attachment(row2.id, good.id);
    expect(got?.path).toMatch(/\/cache\/[0-9a-f]{64}$/);
  });

  it('does not follow redirects and stops a body over 25 MB even when Content-Length is missing or lies', async () => {
    const { e, attachment, seed } = await setup();
    const seen: (RequestInit | undefined)[] = [];
    const big = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(4 * 1024 * 1024));
        },
      });
    const lying = new MediaCache(
      {
        ...e.bridge.deps,
        fetch: (async (_url: unknown, init?: RequestInit) => {
          seen.push(init);
          return new Response(big(), {
            status: 200,
            headers: { 'Content-Type': 'image/png', 'Content-Length': '10' },
          });
        }) as typeof fetch,
      },
      e.bridge.repo,
    );
    const a = attachment();
    const row = await seed([a]);
    expect(await lying.attachment(row.id, a.id)).toBeNull();
    expect(seen[0]?.redirect).toBe('error');
    expect(await readdir(join(e.bridge.deps.mediaDir, 'cache'))).toEqual([]);
    expect(await db.select().from(mediaCache)).toEqual([]);
  });

  it('collapses two simultaneous requests for the same file into one call to the CDN', async () => {
    const { e, attachment, seed, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const [x, y] = await Promise.all([media.attachment(row.id, a.id), media.attachment(row.id, a.id)]);
    expect(x?.path).toBe(y?.path);
    expect(e.cdn.calls).toHaveLength(1);
  });

  it('serves only real images inline: html and svg are octet-stream downloads, whatever the CDN declares', async () => {
    const { e, attachment, seed, media } = await setup();
    const html = attachment({ name: 'a.html' });
    const svg = attachment({ name: 'a.svg' });
    const fake = attachment({ name: 'fake.png' });
    const png = attachment();
    const row = await seed([html, svg, fake, png]);
    e.cdn.put(html.url, enc('<script>alert(1)</script>'), 'text/html');
    e.cdn.put(svg.url, enc('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml');
    e.cdn.put(fake.url, enc('<script>alert(1)</script>'), 'image/png');
    e.cdn.put(png.url, pngWithText(), 'image/png');
    for (const a of [html, svg, fake]) {
      expect(await media.attachment(row.id, a.id), a.name).toMatchObject({
        inline: false,
        contentType: 'application/octet-stream',
        name: a.name,
      });
    }
    expect(await media.attachment(row.id, png.id)).toMatchObject({ inline: true, contentType: 'image/png' });
  });

  it('removes the least recently used file when the cap is passed', async () => {
    const { e, attachment, seed, cacheDir } = await setup();
    const png = pngWithText();
    // The cap holds three files and a half: the fourth one takes the oldest out.
    const media = new MediaCache(
      { ...e.bridge.deps, mediaCacheBytes: Math.floor(png.length * 3.5) },
      e.bridge.repo,
    );
    const made: { rowId: number; id: string }[] = [];
    for (let i = 0; i < 4; i++) {
      const a = attachment();
      const row = await seed([a]);
      e.cdn.put(a.url, png, 'image/png');
      e.clock.now = new Date(e.clock.now.getTime() + 120_000);
      await media.attachment(row.id, a.id);
      made.push({ rowId: row.id, id: a.id });
    }
    const keys = (await db.select().from(mediaCache)).map((r) => r.key).sort();
    expect(keys).toEqual(
      made
        .slice(1)
        .map((m) => `a:${m.rowId}:${m.id}`)
        .sort(),
    );
    expect(await readdir(cacheDir)).toHaveLength(3);
  });

  it('drops the cache row with its message and sweeps the orphan file', async () => {
    const { e, attachment, seed, cacheDir, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    await media.attachment(row.id, a.id);
    await db.delete(bridgeMessages).where(eq(bridgeMessages.id, row.id));
    expect(await db.select().from(mediaCache)).toEqual([]);
    expect(await readdir(cacheDir)).toHaveLength(1);
    expect(await media.sweep()).toBe(0); // too young: it could be a download that is still being saved
    const [file] = await readdir(cacheDir);
    const old = new Date(Date.now() - 120_000);
    await utimes(join(cacheDir, file!), old, old);
    expect(await media.sweep()).toBe(1);
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('keeps a file that has a row when it sweeps', async () => {
    const { e, attachment, seed, cacheDir, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    await media.attachment(row.id, a.id);
    const [file] = await readdir(cacheDir);
    const old = new Date(Date.now() - 120_000);
    await utimes(join(cacheDir, file!), old, old);
    expect(await media.sweep()).toBe(0);
    expect((await stat(join(cacheDir, file!))).isFile()).toBe(true);
  });

  it('asks the CDN for the emoji as an animated webp of 96 pixels', async () => {
    const { e, media } = await setup();
    const url = 'https://cdn.discordapp.com/emojis/123456789012345678.webp?size=96&animated=true';
    e.cdn.put(url, pngWithText(), 'image/webp');
    const got = await media.emoji('123456789012345678');
    expect(e.cdn.calls).toEqual([url]);
    expect(got?.name).toBe('123456789012345678.webp');
    await media.emoji('123456789012345678');
    expect(e.cdn.calls).toHaveLength(1);
  });

  it('lets a network error out and a missing file give null', async () => {
    const { e, attachment, seed, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    e.cdn.fail(a.url);
    await expect(media.attachment(row.id, a.id)).rejects.toThrow(/answered 500/);
    expect(await media.attachment(row.id, '999999')).toBeNull();
    expect(await media.attachment(row.id + 1000, a.id)).toBeNull();
  });

  it('never serves a leftover file in cache/ that has no row: it downloads and replaces it', async () => {
    const { e, attachment, seed, cacheDir, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const key = `a:${row.id}:${a.id}`;
    const { createHash } = await import('node:crypto');
    const stray = join(cacheDir, createHash('sha256').update(key).digest('hex'));
    await writeFile(stray, 'stray');
    const got = await media.attachment(row.id, a.id);
    expect(e.cdn.calls).toEqual([a.url]);
    expect(got?.path).toBe(stray);
    expect(new Uint8Array(await readFile(stray))).toEqual(pngWithText());
  });

  it('downloads again when the row is there and the file is gone', async () => {
    const { e, attachment, seed, cacheDir, media } = await setup();
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const first = await media.attachment(row.id, a.id);
    await rm(first!.path);
    const again = await media.attachment(row.id, a.id);
    expect(e.cdn.calls).toHaveLength(2);
    expect(again?.path).toBe(first?.path);
    expect(await readdir(cacheDir)).toHaveLength(1);
    expect(await db.select().from(mediaCache)).toHaveLength(1);
  });

  it('gives null and leaves no file or row when the message is deleted while the file comes (foreign key)', async () => {
    const { e, attachment, seed, cacheDir } = await setup();
    const a = attachment();
    const row = await seed([a]);
    const media = new MediaCache(
      {
        ...e.bridge.deps,
        fetch: (async () => {
          await db.delete(bridgeMessages).where(eq(bridgeMessages.id, row.id));
          return new Response(Buffer.from(pngWithText()), { status: 200 });
        }) as typeof fetch,
      },
      e.bridge.repo,
    );
    expect(await media.attachment(row.id, a.id)).toBeNull();
    expect(await readdir(cacheDir)).toEqual([]);
    expect(await db.select().from(mediaCache)).toEqual([]);
  });

  it('does not trim a file that was used in the last minute', async () => {
    const { e, attachment, seed, cacheDir } = await setup();
    const png = pngWithText();
    const media = new MediaCache({ ...e.bridge.deps, mediaCacheBytes: 1 }, e.bridge.repo);
    const a = attachment();
    const row = await seed([a]);
    e.cdn.put(a.url, png, 'image/png');
    const got = await media.attachment(row.id, a.id);
    expect((await stat(got!.path)).isFile()).toBe(true);
    expect(await media.trim()).toBe(0);
    e.clock.now = new Date(e.clock.now.getTime() + 120_000);
    expect(await media.trim()).toBe(1);
    expect(await readdir(cacheDir)).toEqual([]);
  });

  it('closes the body of a 404, a 500 and a too large Content-Length', async () => {
    const { e, attachment, seed } = await setup();
    const cancelled: number[] = [];
    const answer = (status: number, headers: Record<string, string> = {}) => {
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          c.enqueue(new Uint8Array(8));
        },
        cancel() {
          cancelled.push(status);
        },
      });
      return new Response(body, { status, headers });
    };
    let next: () => Response = () => answer(404);
    const media = new MediaCache(
      { ...e.bridge.deps, fetch: (async () => next()) as typeof fetch },
      e.bridge.repo,
    );
    const a = attachment({ size: 5 });
    const row = await seed([a], null);
    expect(await media.attachment(row.id, a.id)).toBeNull();
    next = () => answer(500);
    await expect(media.attachment(row.id, a.id)).rejects.toThrow(/500/);
    next = () => answer(200, { 'Content-Length': String(MAX_PROXY_BYTES + 1) });
    expect(await media.attachment(row.id, a.id)).toBeNull();
    expect(cancelled.sort()).toEqual([200, 404, 500]);
  });
});
