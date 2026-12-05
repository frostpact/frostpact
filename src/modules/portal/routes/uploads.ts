import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ApiError, webStrings } from '../../../core/web/errors.ts';
import { RateLimiter } from '../../../core/web/security.ts';
import { viewerOf } from '../../bridge/access.ts';
import { UPLOAD_MAX_BYTES } from '../../bridge/uploads.ts';
import { assertCanWrite } from '../silence.ts';
import type { PortalUpload } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import { requireChat, type PortalServices } from './services.ts';

/** The one route of the API whose body is a form and not JSON (app.ts leaves it out of the JSON rule). */
export const UPLOAD_PATH = '/api/portal/uploads';

/** An image for a message, without its metadata, kept for an hour. */
export function mountUploadRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const uploadsPerHour = new RateLimiter(s.deps.uploadsPerHour ?? 20, 3_600_000);
  app.post(
    UPLOAD_PATH,
    // The limit is on the body, before the form is parsed: a huge body is never read into memory.
    bodyLimit({
      maxSize: UPLOAD_MAX_BYTES + 64 * 1024,
      onError: () => {
        throw new ApiError(413, 'too_large', portalStrings.uploadTooBig);
      },
    }),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      if (!/^multipart\/form-data;/i.test(c.req.header('Content-Type') ?? '')) {
        throw new ApiError(415, 'unsupported', portalStrings.uploadForm);
      }
      // Per person, not per session: the key is the identity. The token goes before the form is read: a request that is not valid does not get 8 MB read for nothing.
      const taken = uploadsPerHour.take(who.person.id);
      if (!taken.ok) {
        throw new ApiError(429, 'rate_limited', portalStrings.slowDown, { retryAfter: taken.retryAfter });
      }
      let form: Record<string, unknown>;
      try {
        form = await c.req.parseBody();
      } catch (err) {
        // The limit of the body can fire while the form is read (no Content-Length): that stays a 413.
        if (err instanceof ApiError) throw err;
        // A body that is not a form (a boundary that does not match, a part that never ends).
        throw new ApiError(400, 'invalid', webStrings.invalid);
      }
      const { file, channelId } = form;
      if (!(file instanceof File) || typeof channelId !== 'string' || !/^\d{1,20}$/.test(channelId)) {
        throw new ApiError(400, 'invalid', webStrings.invalid);
      }
      const viewer = viewerOf(who);
      // A place where the person sends images, or a forum where they make posts with images.
      const place = await chat.bridge.access.inChannel(viewer, channelId);
      const forum = place ? null : await chat.bridge.access.inForum(viewer, channelId);
      if (!(place?.can.attach || forum?.forum.attach))
        throw new ApiError(403, 'forbidden', portalStrings.forbidden);
      // Who cannot write now (silence, timeout) gets no upload that they could not send.
      await assertCanWrite(s.deps.db, viewer, s.deps.now());
      const saved = await chat.bridge.uploads.save(who.person.id, new Uint8Array(await file.arrayBuffer()));
      const upload: PortalUpload = { id: saved.id, mime: saved.mime, size: saved.size };
      return c.json({ upload }, 201);
    },
  );
}
