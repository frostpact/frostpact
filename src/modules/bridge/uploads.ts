import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { and, asc, eq, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';
import { bridgeMessages, portalUploads } from '../../core/db/schema.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { WebhookFile } from '../../core/gateway/types.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import { IMAGE_EXTENSIONS, detectImage, type ImageType } from '../../core/media/imageType.ts';
import { ImageError, stripMetadata } from '../../core/media/stripMetadata.ts';
import type { BridgeDeps } from './deps.ts';
import { writeAtomic } from './files.ts';
import type { OutboxFiles } from './outbox.ts';
import { bridgeStrings } from './strings.ts';

export const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
export const UPLOAD_TTL_MS = 3_600_000;
export const MAX_IMAGES = 4;

/** A file of uploads/ without a row is a save that is still going on until it is this old. */
const ORPHAN_AGE_MS = 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Thrown inside the transaction of `claim` to undo what it took. */
class PartialClaim extends Error {}

export interface SavedUpload {
  id: string;
  mime: ImageType;
  size: number;
}

/** The images sent from the portal: without metadata, for an hour or until their message is on Discord. */
export class UploadStore implements OutboxFiles {
  private readonly deps: BridgeDeps;

  constructor(deps: BridgeDeps) {
    this.deps = deps;
  }

  private path(id: string): string {
    return join(this.deps.mediaDir, 'uploads', id);
  }

  async save(identityId: IdentityId, bytes: Uint8Array): Promise<SavedUpload> {
    if (bytes.length > UPLOAD_MAX_BYTES) {
      const max = UPLOAD_MAX_BYTES / (1024 * 1024);
      throw new UserFacingError(bridgeStrings.uploadTooBig(max), {
        key: ERROR_KEYS.uploadTooBig,
        params: { max },
      });
    }
    // The type comes from the first bytes, never from the name or the Content-Type of the browser.
    const mime = detectImage(bytes);
    if (mime === null) throw new UserFacingError(bridgeStrings.uploadType, { key: ERROR_KEYS.uploadType });
    let clean: Uint8Array;
    try {
      clean = stripMetadata(bytes, mime);
    } catch (err) {
      if (err instanceof ImageError) {
        throw new UserFacingError(bridgeStrings.uploadUnreadable, { key: ERROR_KEYS.uploadUnreadable });
      }
      throw err;
    }
    const id = randomUUID();
    await writeAtomic(this.path(id), clean);
    try {
      await this.deps.db.insert(portalUploads).values({
        id,
        identityId,
        mime,
        size: clean.length,
        createdAt: this.deps.now(),
      });
    } catch (err) {
      await rm(this.path(id), { force: true });
      throw err;
    }
    return { id, mime, size: clean.length };
  }

  /**
   * The uploads exist, are the person's, are not used and are younger than an hour; else `chat.uploadGone`. `max`: the
   * images of a message; the writing help reads more screenshots than a message carries.
   */
  async check(
    identityId: IdentityId,
    ids: readonly string[],
    now: Date = this.deps.now(),
    max: number = MAX_IMAGES,
  ): Promise<void> {
    const gone = () => new UserFacingError(bridgeStrings.uploadGone, { key: ERROR_KEYS.chatUploadGone });
    if (ids.length === 0) return;
    if (ids.length > max || new Set(ids).size !== ids.length || !ids.every((id) => UUID.test(id))) {
      throw gone();
    }
    const rows = await this.deps.db
      .select({ id: portalUploads.id, createdAt: portalUploads.createdAt })
      .from(portalUploads)
      .where(
        and(
          inArray(portalUploads.id, [...ids]),
          eq(portalUploads.identityId, identityId),
          isNull(portalUploads.messageId),
        ),
      );
    const fresh = rows.filter((r) => now.getTime() - r.createdAt.getTime() < UPLOAD_TTL_MS);
    if (fresh.length !== ids.length) throw gone();
  }

  /** All or none: false when any of them is not the person's, or already has a message. */
  async claim(identityId: IdentityId, ids: readonly string[], messageId: number): Promise<boolean> {
    if (ids.length === 0) return true;
    if (ids.length > MAX_IMAGES || new Set(ids).size !== ids.length || !ids.every((id) => UUID.test(id))) {
      return false;
    }
    return this.deps.db
      .transaction(async (tx) => {
        const taken = await tx
          .update(portalUploads)
          .set({ messageId })
          .where(
            and(
              eq(portalUploads.identityId, identityId),
              isNull(portalUploads.messageId),
              inArray(portalUploads.id, [...ids]),
            ),
          )
          .returning({ id: portalUploads.id });
        if (taken.length !== ids.length) throw new PartialClaim();
        return true;
      })
      .catch((err: unknown) => {
        if (err instanceof PartialClaim) return false;
        throw err;
      });
  }

  /** How many images are tied to a message. */
  async count(messageId: number): Promise<number> {
    const rows = await this.deps.db
      .select({ id: portalUploads.id })
      .from(portalUploads)
      .where(eq(portalUploads.messageId, messageId));
    return rows.length;
  }

  async filesFor(messageId: number): Promise<WebhookFile[]> {
    const rows = await this.deps.db
      .select()
      .from(portalUploads)
      .where(eq(portalUploads.messageId, messageId))
      .orderBy(asc(portalUploads.createdAt), asc(portalUploads.id));
    const files: WebhookFile[] = [];
    for (const [i, row] of rows.entries()) {
      // `image-{n}.{ext}`: the name of the phone is not kept, and an id (a uuid) never reaches Discord.
      files.push({
        name: `image-${i + 1}.${IMAGE_EXTENSIONS[row.mime]}`,
        data: new Uint8Array(await readFile(this.path(row.id))),
      });
    }
    return files;
  }

  /**
   * The images of these uploads of the person not taken by a message yet, in the order given: the first message of a
   * post, which has no row before Discord makes the post. An id that is not there is left out (check() ran before).
   */
  async filesOf(identityId: IdentityId, ids: readonly string[]): Promise<WebhookFile[]> {
    if (ids.length === 0) return [];
    const rows = await this.deps.db
      .select()
      .from(portalUploads)
      .where(
        and(
          inArray(portalUploads.id, [...ids]),
          eq(portalUploads.identityId, identityId),
          isNull(portalUploads.messageId),
        ),
      );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const files: WebhookFile[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) continue;
      // `image-{n}.{ext}`, as filesFor: the name of the phone is not kept, and an id never reaches Discord.
      files.push({
        name: `image-${files.length + 1}.${IMAGE_EXTENSIONS[row.mime]}`,
        data: new Uint8Array(await readFile(this.path(row.id))),
      });
    }
    return files;
  }

  async release(messageId: number): Promise<void> {
    await this.remove(eq(portalUploads.messageId, messageId));
  }

  /** Not used and over an hour old, or the message is on Discord; returns how many went. */
  async purge(now: Date = this.deps.now()): Promise<number> {
    const cutoff = new Date(now.getTime() - UPLOAD_TTL_MS);
    // The conditions are in the DELETE itself: a `claim` that comes in between is not lost.
    return this.remove(
      or(
        and(isNull(portalUploads.messageId), lt(portalUploads.createdAt, cutoff)),
        inArray(
          portalUploads.messageId,
          this.deps.db
            .select({ id: bridgeMessages.id })
            .from(bridgeMessages)
            .where(eq(bridgeMessages.status, 'sent')),
        ),
      )!,
    );
  }

  /**
   * The files of uploads/ without a row and over a minute old: what the cascade of a deleted message or channel left,
   * a crash between the file and the row, a `.tmp`. Returns how many went.
   */
  async sweep(): Promise<number> {
    const dir = join(this.deps.mediaDir, 'uploads');
    const known = new Set(
      (await this.deps.db.select({ id: portalUploads.id }).from(portalUploads)).map((r) => r.id),
    );
    let removed = 0;
    for (const name of await readdir(dir)) {
      if (known.has(name)) continue;
      const info = await stat(join(dir, name)).catch(() => null);
      if (!info?.isFile() || Date.now() - info.mtimeMs < ORPHAN_AGE_MS) continue;
      await rm(join(dir, name), { force: true });
      removed++;
    }
    return removed;
  }

  async eraseIdentity(identityId: IdentityId): Promise<void> {
    await this.remove(eq(portalUploads.identityId, identityId));
  }

  private async remove(where: SQL): Promise<number> {
    const gone = await this.deps.db.delete(portalUploads).where(where).returning({ id: portalUploads.id });
    for (const row of gone) await rm(this.path(row.id), { force: true });
    return gone.length;
  }
}
