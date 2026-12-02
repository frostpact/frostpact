import { readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { portalUploads } from '../../../src/core/db/schema.ts';
import { ERROR_KEYS } from '../../../src/core/errorKeys.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { stripMetadata } from '../../../src/core/media/stripMetadata.ts';
import { MAX_IMAGES, UPLOAD_MAX_BYTES, UPLOAD_TTL_MS } from '../../../src/modules/bridge/uploads.ts';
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
  const chat = [...view.channels.values()].find((c) => c.name === 'elm-chat')?.id ?? '';
  await e.linkRow(chat);
  const sasha = await e.identities.createPortal();
  const lena = await e.identities.createPortal();
  const dir = join(e.bridge.deps.mediaDir, 'uploads');
  const message = () =>
    e.bridge.repo.insertFromPortal({
      channelId: chat,
      authorIdentityId: sasha,
      content: 'pic',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
  return { e, sasha, lena, dir, message, uploads: e.bridge.uploads };
}

const failsWith = async (p: Promise<unknown>, key: string, params?: Record<string, number>) => {
  const err = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(err).toBeInstanceOf(UserFacingError);
  expect((err as UserFacingError).detail).toEqual({ key, ...(params ? { params } : {}) });
};

describe('UploadStore.save', () => {
  it('saves a JPEG without its GPS, with the detected type and the size of the clean file, mode 0600', async () => {
    const { sasha, dir, uploads } = await setup();
    const saved = await uploads.save(sasha, jpegWithGps());
    const clean = stripMetadata(jpegWithGps(), 'image/jpeg');
    expect(saved.mime).toBe('image/jpeg');
    expect(saved.size).toBe(clean.length);
    const onDisk = await readFile(join(dir, saved.id));
    expect(new Uint8Array(onDisk)).toEqual(clean);
    expect(onDisk.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(onDisk.includes(Buffer.from('taken at home'))).toBe(false);
    expect((await stat(join(dir, saved.id))).mode & 0o777).toBe(0o600);
    const [row] = await db.select().from(portalUploads);
    expect(row).toMatchObject({
      id: saved.id,
      identityId: sasha,
      mime: 'image/jpeg',
      size: clean.length,
      messageId: null,
    });
    expect(await readdir(dir)).toEqual([saved.id]);
  });

  it('refuses a PDF, 9 MB and a cut JPEG, leaving nothing behind', async () => {
    const { sasha, dir, uploads } = await setup();
    await failsWith(uploads.save(sasha, new TextEncoder().encode('%PDF-1.4 hello')), ERROR_KEYS.uploadType);
    await failsWith(uploads.save(sasha, new Uint8Array(9 * 1024 * 1024)), ERROR_KEYS.uploadTooBig, {
      max: 8,
    });
    expect(UPLOAD_MAX_BYTES).toBe(8 * 1024 * 1024);
    await failsWith(uploads.save(sasha, jpegWithGps().slice(0, 30)), ERROR_KEYS.uploadUnreadable);
    expect(await db.select().from(portalUploads)).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('UploadStore.check and claim', () => {
  it('check passes for your own fresh upload and says chat.uploadGone for another person, an old one or a used one', async () => {
    const { e, sasha, lena, message, uploads } = await setup();
    const own = await uploads.save(sasha, pngWithText());
    await uploads.check(sasha, [own.id]);
    await failsWith(uploads.check(lena, [own.id]), ERROR_KEYS.chatUploadGone);
    await failsWith(
      uploads.check(sasha, ['00000000-0000-4000-8000-000000000000']),
      ERROR_KEYS.chatUploadGone,
    );
    await failsWith(uploads.check(sasha, ['not-a-uuid']), ERROR_KEYS.chatUploadGone);
    await failsWith(uploads.check(sasha, [own.id, own.id]), ERROR_KEYS.chatUploadGone);
    const later = new Date(e.clock.now.getTime() + UPLOAD_TTL_MS + 1000);
    await failsWith(uploads.check(sasha, [own.id], later), ERROR_KEYS.chatUploadGone);
    const m = await message();
    expect(await uploads.claim(sasha, [own.id], m.id)).toBe(true);
    await failsWith(uploads.check(sasha, [own.id]), ERROR_KEYS.chatUploadGone);
  });

  it('claim works once: the second one is false and takes nothing; a partial claim is rolled back', async () => {
    const { sasha, lena, message, uploads } = await setup();
    const a = await uploads.save(sasha, pngWithText());
    const b = await uploads.save(sasha, pngWithText());
    const m1 = await message();
    const m2 = await message();
    expect(await uploads.claim(sasha, [a.id], m1.id)).toBe(true);
    expect(await uploads.claim(sasha, [a.id], m2.id)).toBe(false);
    // a is taken, b is free: all or nothing.
    expect(await uploads.claim(sasha, [a.id, b.id], m2.id)).toBe(false);
    expect((await db.select().from(portalUploads)).filter((r) => r.messageId === m2.id)).toEqual([]);
    // Somebody else's upload cannot be claimed.
    expect(await uploads.claim(lena, [b.id], m2.id)).toBe(false);
    expect(await uploads.claim(sasha, [b.id], m2.id)).toBe(true);
  });
});

describe('UploadStore.filesFor, release, purge, eraseIdentity', () => {
  it('names the files image-1.jpg, image-2.png in the order of the upload, with the clean bytes; release deletes files and rows', async () => {
    const { e, sasha, dir, message, uploads } = await setup();
    const jpg = await uploads.save(sasha, jpegWithGps());
    e.clock.now = new Date(e.clock.now.getTime() + 1000);
    const png = await uploads.save(sasha, pngWithText());
    const m = await message();
    expect(await uploads.claim(sasha, [jpg.id, png.id], m.id)).toBe(true);
    const files = await uploads.filesFor(m.id);
    expect(files.map((f) => f.name)).toEqual(['image-1.jpg', 'image-2.png']);
    expect(new Uint8Array(files[0]!.data)).toEqual(stripMetadata(jpegWithGps(), 'image/jpeg'));
    expect(new Uint8Array(files[1]!.data)).toEqual(stripMetadata(pngWithText(), 'image/png'));
    await uploads.release(m.id);
    expect(await uploads.filesFor(m.id)).toEqual([]);
    expect(await db.select().from(portalUploads)).toEqual([]);
    expect(await readdir(dir)).toEqual([]);
  });

  it('purge removes an unused upload after an hour and one of a sent message, and keeps one of a sending message', async () => {
    const { e, sasha, dir, message, uploads } = await setup();
    const t0 = e.clock.now;
    const stale = await uploads.save(sasha, pngWithText());
    const sending = await uploads.save(sasha, pngWithText());
    const sent = await uploads.save(sasha, pngWithText());
    const m1 = await message();
    const m2 = await message();
    await uploads.claim(sasha, [sending.id], m1.id);
    await uploads.claim(sasha, [sent.id], m2.id);
    await e.bridge.repo.markSent(m2.id, { discordMessageId: '9001', attachments: [], embeds: [] });
    expect(await uploads.purge(new Date(t0.getTime() + 59 * 60_000))).toBe(1); // only the sent one
    e.clock.now = new Date(t0.getTime() + 30 * 60_000);
    const young = await uploads.save(sasha, pngWithText());
    e.clock.now = new Date(t0.getTime() + 61 * 60_000);
    const fresh = await uploads.save(sasha, pngWithText());
    expect(await uploads.purge()).toBe(1); // only stale is over an hour old: young is 31 minutes old
    const ids = (await db.select().from(portalUploads)).map((r) => r.id).sort();
    expect(ids).toEqual([sending.id, fresh.id, young.id].sort());
    expect((await readdir(dir)).sort()).toEqual(ids);
    expect(ids).not.toContain(stale.id);
  });

  it('eraseIdentity removes the rows and files of the person only', async () => {
    const { sasha, lena, dir, uploads } = await setup();
    await uploads.save(sasha, pngWithText());
    await uploads.save(sasha, jpegWithGps());
    const keep = await uploads.save(lena, pngWithText());
    await uploads.eraseIdentity(sasha);
    expect((await db.select().from(portalUploads)).map((r) => r.id)).toEqual([keep.id]);
    expect(await readdir(dir)).toEqual([keep.id]);
  });
});

describe('files without a row', () => {
  const aged = async (path: string) => {
    const old = new Date(Date.now() - 120_000);
    await utimes(path, old, old);
  };

  it('leaves no file behind when the message of an upload is deleted (the cascade takes the row first)', async () => {
    const { e, sasha, dir, message, uploads } = await setup();
    const up = await uploads.save(sasha, pngWithText());
    const m = await message();
    expect(await uploads.claim(sasha, [up.id], m.id)).toBe(true);
    await e.bridge.outbox.remove(m.id);
    expect(await db.select().from(portalUploads)).toEqual([]);
    expect(await readdir(dir)).toEqual([up.id]); // young: it could be a save in progress
    expect(await uploads.sweep()).toBe(0);
    await aged(join(dir, up.id));
    expect(await uploads.sweep()).toBe(1);
    expect(await readdir(dir)).toEqual([]);
  });

  it('the same when the channel is unlinked', async () => {
    const { e, sasha, dir, message, uploads } = await setup();
    const up = await uploads.save(sasha, pngWithText());
    const m = await message();
    await uploads.claim(sasha, [up.id], m.id);
    await e.bridge.repo.deleteChannel(m.channelId);
    expect(await db.select().from(portalUploads)).toEqual([]);
    await aged(join(dir, up.id));
    await uploads.purge();
    await uploads.sweep();
    expect(await readdir(dir)).toEqual([]);
  });

  it('sweeps a crash between the file and the row and a leftover .tmp, and keeps the files that have a row', async () => {
    const { sasha, dir, uploads } = await setup();
    const keep = await uploads.save(sasha, pngWithText());
    await writeFile(join(dir, '00000000-0000-4000-8000-000000000000'), 'x');
    await writeFile(join(dir, `${keep.id}.1234.tmp`), 'x');
    await writeFile(join(dir, 'young-orphan'), 'x');
    for (const name of await readdir(dir)) if (name !== 'young-orphan') await aged(join(dir, name));
    expect(await uploads.sweep()).toBe(2);
    expect((await readdir(dir)).sort()).toEqual([keep.id, 'young-orphan'].sort());
  });

  it('purge does not take an upload that a claim linked to a sending message', async () => {
    const { e, sasha, message, uploads } = await setup();
    const up = await uploads.save(sasha, pngWithText());
    const m = await message();
    await uploads.claim(sasha, [up.id], m.id);
    expect(await uploads.purge(new Date(e.clock.now.getTime() + 5 * UPLOAD_TTL_MS))).toBe(0);
    expect(await db.select().from(portalUploads)).toHaveLength(1);
  });
});

describe('at most four images', () => {
  it('check and claim refuse more than MAX_IMAGES ids', async () => {
    const { sasha, message, uploads } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < MAX_IMAGES + 1; i++) ids.push((await uploads.save(sasha, pngWithText())).id);
    await failsWith(uploads.check(sasha, ids), ERROR_KEYS.chatUploadGone);
    const m = await message();
    expect(await uploads.claim(sasha, ids, m.id)).toBe(false);
    expect(await uploads.claim(sasha, ids.slice(0, MAX_IMAGES), m.id)).toBe(true);
  });
});
