import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { asc, eq, inArray, lt, sql } from 'drizzle-orm';
import { mediaCache } from '../../core/db/schema.ts';
import { detectImage } from '../../core/media/imageType.ts';
import type { BridgeDeps } from './deps.ts';
import type { BridgeRepo } from './repo.ts';

/** Discord (its CDN or its API) did not give the file: a failure of theirs, not of ours (the portal answers 503). */
export class CdnError extends Error {}

export const MAX_PROXY_BYTES = 25 * 1024 * 1024;
export const INLINE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
]);
const DISCORD_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const SNOWFLAKE = /^\d{1,25}$/;
/** A file of cache/ without a row is a download that is still being saved until it is this old. */
const ORPHAN_AGE_MS = 60_000;
/** `trim` leaves the cache at this share of the cap, so the next download does not trim again. */
const TRIM_TARGET = 0.9;

export interface CachedFile {
  path: string;
  contentType: string;
  size: number;
  inline: boolean;
  name: string;
}

/** A download written to a temporary file as it came; `head` is its first bytes (the type is read from them). */
interface Saved {
  tmp: string;
  size: number;
  head: Uint8Array;
  name: string;
}
type Download = { kind: 'ok'; tmp: string; size: number; head: Uint8Array } | { kind: 'expired' };

/** A file used in the last minute is not trimmed: it may be on its way to the browser. */
const TRIM_GRACE_MS = 60_000;

/**
 * The files of Discord for phones that cannot reach its CDN: downloaded on the first request, kept
 * on disk under a cap, the least used removed first. Only the hosts of Discord, only up to 25 MB.
 */
export class MediaCache {
  private readonly inflight = new Map<string, Promise<CachedFile | null>>();

  private readonly deps: BridgeDeps;
  private readonly repo: BridgeRepo;

  constructor(deps: BridgeDeps, repo: BridgeRepo) {
    this.deps = deps;
    this.repo = repo;
  }

  private get dir(): string {
    return join(this.deps.mediaDir, 'cache');
  }

  attachment(bridgeMessageId: number, attachmentId: string): Promise<CachedFile | null> {
    // The ids end up in a key and in a query; only digits (snowflakes) are accepted (no `..`, no `/`).
    if (!Number.isSafeInteger(bridgeMessageId) || bridgeMessageId < 1 || !SNOWFLAKE.test(attachmentId)) {
      return Promise.resolve(null);
    }
    const nameOf = async () => {
      const row = await this.repo.message(bridgeMessageId);
      return row?.attachments.find((a) => a.id === attachmentId)?.name ?? null;
    };
    return this.once(`a:${bridgeMessageId}:${attachmentId}`, bridgeMessageId, nameOf, async (key) => {
      const row = await this.repo.message(bridgeMessageId);
      const file = row?.attachments.find((a) => a.id === attachmentId);
      if (!row || !file || file.size > MAX_PROXY_BYTES) return null;
      let got = await this.download(file.url, key);
      if (got?.kind === 'expired' && row.discordMessageId !== null) {
        // The signed URL expired: the message read again has new ones.
        const fresh = await this.deps
          .gateway()
          .chatMessage(row.channelId, row.discordMessageId)
          .catch((err: unknown) => {
            throw new CdnError('could not read the message again', { cause: err });
          });
        const again = fresh?.attachments.find((a) => a.id === attachmentId);
        if (!fresh || !again) return null;
        await this.repo.setAttachments(row.id, fresh.attachments);
        got = await this.download(again.url, key);
      }
      return got?.kind === 'ok' ? { ...got, name: file.name } : null;
    });
  }

  emoji(emojiId: string): Promise<CachedFile | null> {
    if (!SNOWFLAKE.test(emojiId)) return Promise.resolve(null);
    return this.once(
      `e:${emojiId}`,
      null,
      async () => `${emojiId}.webp`,
      async (key) => {
        const got = await this.download(
          `https://cdn.discordapp.com/emojis/${emojiId}.webp?size=96&animated=true`,
          key,
        );
        return got?.kind === 'ok' ? { ...got, name: `${emojiId}.webp` } : null;
      },
    );
  }

  /** The least used files out until the cache is at 90% of its cap; returns how many went. */
  async trim(): Promise<number> {
    const cap = this.deps.mediaCacheBytes;
    const [total] = await this.deps.db
      .select({ sum: sql<string>`coalesce(sum(${mediaCache.size}), 0)` })
      .from(mediaCache);
    let size = Number(total?.sum ?? 0);
    if (size <= cap) return 0;
    const rows = await this.deps.db
      .select({ key: mediaCache.key, file: mediaCache.file, size: mediaCache.size })
      .from(mediaCache)
      .where(lt(mediaCache.lastUsedAt, new Date(this.deps.now().getTime() - TRIM_GRACE_MS)))
      .orderBy(asc(mediaCache.lastUsedAt), asc(mediaCache.createdAt));
    const out: typeof rows = [];
    for (const row of rows) {
      if (size <= cap * TRIM_TARGET) break;
      out.push(row);
      size -= row.size;
    }
    if (out.length === 0) return 0;
    await this.deps.db.delete(mediaCache).where(
      inArray(
        mediaCache.key,
        out.map((r) => r.key),
      ),
    );
    for (const row of out) await rm(join(this.dir, row.file), { force: true });
    return out.length;
  }

  /** The files of cache/ without a row (their message went, or a crash cut a download) and over a minute old. */
  async sweep(): Promise<number> {
    const known = new Set(
      (await this.deps.db.select({ file: mediaCache.file }).from(mediaCache)).map((r) => r.file),
    );
    let removed = 0;
    for (const name of await readdir(this.dir)) {
      if (known.has(name)) continue;
      const path = join(this.dir, name);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || Date.now() - info.mtimeMs < ORPHAN_AGE_MS) continue;
      await rm(path, { force: true });
      removed++;
    }
    return removed;
  }

  /** null: a host that is not Discord's, or a file over the limit; 'expired': 403, 404 or 410. */
  private async download(url: string, key: string): Promise<Download | null> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    if (
      parsed.protocol !== 'https:' ||
      !DISCORD_HOSTS.has(parsed.hostname) ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      return null;
    }
    let res: Response;
    try {
      res = await this.deps.fetch(parsed, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      throw new CdnError('the CDN of Discord did not answer', { cause: err });
    }
    if (res.status === 403 || res.status === 404 || res.status === 410) {
      await res.body?.cancel();
      return { kind: 'expired' };
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new CdnError(`the CDN of Discord answered ${res.status}`);
    }
    if (Number(res.headers.get('Content-Length') ?? '0') > MAX_PROXY_BYTES) {
      await res.body.cancel();
      return null;
    }
    // Written to a temporary file as it comes (never the whole body in memory), and counted: Content-Length is not
    // trusted. Over the limit, the stream is destroyed and the file removed.
    const tmp = `${this.fileOf(key)}.${randomUUID()}.tmp`;
    const head: number[] = [];
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > MAX_PROXY_BYTES) return done(new TooBig());
        for (let i = 0; head.length < 16 && i < chunk.length; i++) head.push(chunk[i]!);
        done(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
        counter,
        createWriteStream(tmp, { mode: 0o600 }),
      );
    } catch (err) {
      await rm(tmp, { force: true });
      if (err instanceof TooBig) return null;
      // A file system error (the disk, the rights) is ours; a body that stopped coming is Discord's.
      if (typeof err === 'object' && err !== null && 'syscall' in err) throw err;
      throw new CdnError('the body of the CDN of Discord was cut', { cause: err });
    }
    return { kind: 'ok', tmp, size, head: Uint8Array.from(head) };
  }

  private fileOf(key: string): string {
    return join(this.dir, createHash('sha256').update(key).digest('hex'));
  }

  private once(
    key: string,
    bridgeMessageId: number | null,
    nameOf: () => Promise<string | null>,
    load: (key: string) => Promise<Saved | null>,
  ): Promise<CachedFile | null> {
    const running = this.inflight.get(key);
    if (running) return running;
    const promise = this.resolve(key, bridgeMessageId, nameOf, load).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  private async resolve(
    key: string,
    bridgeMessageId: number | null,
    nameOf: () => Promise<string | null>,
    load: (key: string) => Promise<Saved | null>,
  ): Promise<CachedFile | null> {
    const { db } = this.deps;
    const [hit] = await db.select().from(mediaCache).where(eq(mediaCache.key, key));
    if (hit) {
      const path = join(this.dir, hit.file);
      const name = await nameOf();
      if (name !== null && (await stat(path).catch(() => null))?.isFile()) {
        await db.update(mediaCache).set({ lastUsedAt: this.deps.now() }).where(eq(mediaCache.key, key));
        return {
          path,
          contentType: hit.contentType,
          size: hit.size,
          inline: INLINE_TYPES.has(hit.contentType),
          name,
        };
      }
    }
    const loaded = await load(key);
    if (!loaded) return null;
    // Inline only what the first bytes say is a raster image: never a Content-Type, never SVG.
    const type = detectImage(loaded.head);
    const inline = type !== null && INLINE_TYPES.has(type);
    const contentType = inline ? type : 'application/octet-stream';
    const path = this.fileOf(key);
    try {
      await rename(loaded.tmp, path);
    } catch (err) {
      await rm(loaded.tmp, { force: true });
      throw err;
    }
    const now = this.deps.now();
    try {
      await db
        .insert(mediaCache)
        .values({
          key,
          bridgeMessageId,
          file: basename(path),
          contentType,
          size: loaded.size,
          createdAt: now,
          lastUsedAt: now,
        })
        .onConflictDoUpdate({
          target: mediaCache.key,
          set: { file: basename(path), contentType, size: loaded.size, lastUsedAt: now },
        });
    } catch (err) {
      // The message went while the file came: no row, no file.
      await rm(path, { force: true });
      if (isForeignKeyViolation(err)) return null;
      throw err;
    }
    await this.trim();
    return { path, contentType, size: loaded.size, inline, name: loaded.name };
  }
}

class TooBig extends Error {}

function isForeignKeyViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 5; depth++) {
    if (typeof current !== 'object' || current === null) return false;
    const e = current as { code?: unknown; cause?: unknown };
    if (e.code === '23503') return true;
    current = e.cause;
  }
  return false;
}
