import { open, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { errorMessage } from '../../../core/logger.ts';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { rateLimit, RateLimiter } from '../../../core/web/security.ts';
import { viewerOf } from '../../bridge/access.ts';
import { CdnError, type CachedFile } from '../../bridge/media.ts';
import { rowIdOf } from '../chat/ids.ts';
import { requireApproved, type PortalContext, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import { requireChat, type ChatServices, type PortalServices } from './services.ts';

const MAX_NAME_CHARS = 200;
/** How long, and for how many entries, the answer "is this emoji in a message the person sees" is kept. */
const EMOJI_TTL_MS = 60_000;
const EMOJI_CACHE_MAX = 2000;
/** Emoji requests a minute for a session; the browser keeps each emoji for a day. */
export const EMOJI_PER_MINUTE = 120;

/**
 * `Content-Disposition` of a file that is downloaded, never shown. The name comes from Discord, so it
 * is cleaned first: no quotes, backslashes, slashes, line breaks, control or format characters (the bidi ones that turn `gpj.exe` around), lone surrogates become U+FFFD
 * (`encodeURIComponent` throws on them). `filename*` has the real name (RFC 5987), `filename` an ASCII copy for old
 * browsers.
 */
export function contentDisposition(name: string): string {
  const chars = [...name.toWellFormed().replace(/["\\/]|[\p{Cc}\p{Cf}]/gu, '')].slice(0, MAX_NAME_CHARS);
  const clean = chars.join('') || 'file';
  const ascii = clean.replace(/[^\x20-\x7e]/gu, '_');
  // encodeURIComponent leaves ' ( ) * alone; attr-char of RFC 5987 does not allow them.
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** An open file with the size it has now, or null when it is gone (a `trim` took it between the answer and here). */
async function openFile(file: CachedFile): Promise<{ handle: FileHandle; size: number } | null> {
  let handle: FileHandle;
  try {
    handle = await open(file.path, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    return { handle, size: (await handle.stat()).size };
  } catch (err) {
    await handle.close();
    throw err;
  }
}

/** Closes a handle that may be closed already. */
const closeQuietly = (handle: FileHandle) => handle.close().catch(() => undefined);

/**
 * The file as the browser gets it. Only the four raster image types are shown (`file.inline`, decided
 * from the first bytes when the file was saved, never from the CDN); everything else, SVG and HTML included, is
 * `application/octet-stream` and a download. Read from the open handle: a file removed after the open is still read.
 * The handle is closed here whatever happens: on HEAD (Hono runs the GET and drops the body without reading or
 * cancelling it) and when the client leaves half way, `cancel` closes it; nothing is left for the garbage collector.
 */
async function sendFile(
  c: Context,
  file: CachedFile,
  opened: { handle: FileHandle; size: number },
): Promise<Response> {
  c.header('Content-Type', file.inline ? file.contentType : 'application/octet-stream');
  c.header('Content-Length', String(opened.size));
  c.header('Cache-Control', 'private, max-age=86400');
  if (!file.inline) c.header('Content-Disposition', contentDisposition(file.name));
  const { handle } = opened;
  if (c.req.method === 'HEAD') {
    await closeQuietly(handle);
    return c.body(null);
  }
  const stream = handle.createReadStream();
  const chunks = stream[Symbol.asyncIterator]();
  return c.body(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await chunks.next();
          if (next.done) controller.close();
          else controller.enqueue(new Uint8Array(next.value as Buffer));
        } catch (err) {
          stream.destroy();
          await closeQuietly(handle);
          controller.error(err);
        }
      },
      async cancel() {
        stream.destroy();
        await closeQuietly(handle);
      },
    }),
  );
}

/** GET /media/a/... and /media/e/...: the files of Discord for phones that cannot reach its CDN. */
export function mountMediaRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const notFound = () => new ApiError(404, 'not_found', webStrings.notFound);
  /** The file, read again once when it went between the answer of the cache and the open (a race with `trim`). */
  const serve = async (c: Context, find: () => Promise<CachedFile | null>): Promise<Response> => {
    let file: CachedFile | null;
    try {
      file = await find();
      let opened = file && (await openFile(file));
      if (file && !opened) {
        file = await find();
        opened = file && (await openFile(file));
      }
      if (!file || !opened) throw notFound();
      return await sendFile(c, file, opened);
    } catch (err) {
      // Only what Discord did not give is a 503; a disk, a database or a bug of ours stays a 500 with its stack.
      if (!(err instanceof CdnError)) throw err;
      // The CDN did not answer (a 5xx, a timeout, no network): the same answer as every call to Discord. The reason
      // only: the error of a download may carry the signed URL.
      s.deps.logger.warn({ reason: errorMessage(err) }, 'could not get a file of Discord for the portal');
      throw new ApiError(503, 'discord_unavailable', portalStrings.discordUnavailable);
    }
  };

  app.get('/media/a/:messageId{[0-9]{1,18}}/:attachmentId{[0-9]{17,20}}', async (c) => {
    const { who } = requireApproved(c);
    const chat = requireChat(s);
    const rowId = rowIdOf(c.req.param('messageId'));
    const row = rowId === null ? null : await chat.bridge.repo.message(rowId);
    // A message that does not exist, one in a channel the person does not see and one that is not sent (and not
    // theirs) answer the same 404: nothing says which it was.
    const mine = row?.authorIdentityId === who.person.id;
    const place =
      row && (row.status === 'sent' || mine)
        ? await chat.bridge.access.inChannel(viewerOf(who), row.channelId)
        : null;
    if (!row || !place) throw notFound();
    const attachmentId = c.req.param('attachmentId');
    return serve(c, () => chat.bridge.media.attachment(row.id, attachmentId));
  });

  // The answer of `emojiSeen` is a scan of the messages of the channels: kept for a minute, hits and misses, under a cap
  // (the oldest entry goes first), and a session may ask only so often.
  const seen = new Map<string, { at: number; value: boolean }>();
  const perSession = new RateLimiter(EMOJI_PER_MINUTE, 60_000);
  const emojiSeen = async (chat: ChatServices, emojiId: string, channels: string[]): Promise<boolean> => {
    const key = createHash('sha1')
      .update(`${emojiId}|${[...channels].sort().join(',')}`)
      .digest('hex');
    const now = s.deps.now().getTime();
    const hit = seen.get(key);
    if (hit && now - hit.at < EMOJI_TTL_MS) return hit.value;
    const value = await chat.bridge.repo.emojiSeen(emojiId, channels);
    seen.delete(key);
    seen.set(key, { at: now, value });
    if (seen.size > EMOJI_CACHE_MAX) seen.delete(seen.keys().next().value as string);
    return value;
  };

  app.get(
    '/media/e/:emojiId{[0-9]{17,20}}',
    rateLimit(perSession, (c) => (c.var.portal as PortalContext | null)?.token ?? null),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      const emojiId = c.req.param('emojiId');
      // Only an emoji that a message or a reaction of a channel the person sees shows: not a way to have the bot
      // download any id from the CDN, or to fill its cache.
      const channels = [...(await chat.bridge.access.visibleIds(viewerOf(who)))];
      if (!(await emojiSeen(chat, emojiId, channels))) throw notFound();
      return serve(c, () => chat.bridge.media.emoji(emojiId));
    },
  );
}
