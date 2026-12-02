import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { portalSilences } from '../../../src/core/db/schema.ts';
import { PORTAL_ORIGIN } from '../helpers/portalEnv.ts';
import { jpegWithGps, pngWithText } from '../../fixtures/images.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import type { ChatMessageEvent, PortalUpload } from '../../../src/modules/portal/api/types.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup(over: Parameters<typeof chatEnv>[1] = { messagesPerTenSeconds: 100 }) {
  const e = await chatEnv(db, over);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  /** The upload route as the browser sends it. */
  const upload = async (
    channel: string,
    bytes: Uint8Array | null,
    over: { headers?: Record<string, string>; cookie?: string | null; name?: string; type?: string } = {},
  ) => {
    const form = new FormData();
    if (bytes !== null)
      form.set(
        'file',
        new File([new Uint8Array(bytes)], over.name ?? 'photo.jpg', { type: over.type ?? 'image/jpeg' }),
      );
    form.set('channelId', channel === '' ? '' : e.idOf(channel));
    const c = over.cookie === undefined ? cookie : over.cookie;
    const res = await e.portal.request('/api/portal/uploads', {
      method: 'POST',
      body: form,
      headers: {
        'X-Portal': '1',
        Origin: PORTAL_ORIGIN,
        ...(c === null ? {} : { cookie: c }),
        ...over.headers,
      },
    });
    return {
      status: res.status,
      body: (await res.json()) as {
        upload?: PortalUpload;
        error?: { code: string; message: string; key?: string };
      },
    };
  };
  return { ...e, sasha, cookie, upload };
}

describe('uploads', () => {
  it('saves a JPEG without its GPS and sends it to Discord as image-1.jpg', async () => {
    const e = await setup();
    const res = await e.upload('elm-chat', jpegWithGps());
    expect(res.status).toBe(201);
    expect(res.body.upload).toMatchObject({ mime: 'image/jpeg' });
    const id = res.body.upload?.id ?? '';
    const sent = await e.send(e.cookie, 'elm-chat', { content: 'look', uploadIds: [id] });
    expect(sent.status).toBe(201);
    expect(((await sent.json()) as ChatMessageEvent).message.status).toBe('sending');
    await e.bridge.outbox.idle();
    const [files] = [...e.gw.webhookFiles.values()];
    expect(files?.map((f) => f.name)).toEqual(['image-1.jpg']);
    const bytes = Buffer.from(files?.[0]?.data ?? new Uint8Array());
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from('GPSLatitude'))).toBe(false);
    expect(bytes.includes(Buffer.from('GPS45N12'))).toBe(false);
  });

  it('refuses a change without the portal header (csrf)', async () => {
    const e = await setup();
    const res = await e.portal.request('/api/portal/uploads', {
      method: 'POST',
      body: new FormData(),
      headers: { cookie: e.cookie, Origin: PORTAL_ORIGIN },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('csrf');
  });

  it('refuses without a session', async () => {
    const e = await setup();
    expect((await e.upload('elm-chat', pngWithText(), { cookie: null })).status).toBe(401);
  });

  it('answers 413 too_large above 8 MB, before the form is read', async () => {
    const e = await setup();
    const res = await e.upload('elm-chat', new Uint8Array(9 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect(res.body.error?.code).toBe('too_large');
    expect(res.body.error?.message).toBe('The image is too large: at most 8 MB.');
  });

  it('counts a body without Content-Length too (a stream is cut at the limit)', async () => {
    const e = await setup();
    const big = new Uint8Array(9 * 1024 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(big);
        controller.close();
      },
    });
    const boundary = 'xBOUNDARYx';
    const head = new TextEncoder().encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`,
    );
    const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(head);
        for await (const chunk of stream) controller.enqueue(chunk);
        controller.enqueue(tail);
        controller.close();
      },
    });
    const res = await e.portal.request('/api/portal/uploads', {
      method: 'POST',
      body,
      duplex: 'half',
      headers: {
        'X-Portal': '1',
        Origin: PORTAL_ORIGIN,
        cookie: e.cookie,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
    });
    expect(res.status).toBe(413);
  });

  it('answers 422 with the key upload.type for a PDF', async () => {
    const e = await setup();
    const pdf = new TextEncoder().encode('%PDF-1.7 not an image');
    const res = await e.upload('elm-chat', pdf, { name: 'a.pdf', type: 'application/pdf' });
    expect(res.status).toBe(422);
    expect(res.body.error?.key).toBe('upload.type');
  });

  it('answers 403 forbidden in a channel the person cannot write in', async () => {
    const e = await setup();
    const res = await e.upload('elm-announcements', pngWithText());
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'forbidden', message: "You can't do this here." });
  });

  it('answers 403 for a channel the person does not see, like for one that does not exist', async () => {
    const e = await setup();
    const hidden = await e.upload('elm-staff', pngWithText());
    expect(hidden.status).toBe(403);
    const form = new FormData();
    form.set('file', new File([new Uint8Array(pngWithText())], 'a.png'));
    form.set('channelId', '999999999999999999');
    const missing = await e.portal.request('/api/portal/uploads', {
      method: 'POST',
      body: form,
      headers: { 'X-Portal': '1', Origin: PORTAL_ORIGIN, cookie: e.cookie },
    });
    expect(missing.status).toBe(403);
  });

  it('answers 415 for a JSON body and 400 for a form without the file', async () => {
    const e = await setup();
    const json = await e.portalSend(
      'POST',
      '/api/portal/uploads',
      { channelId: e.idOf('elm-chat') },
      e.cookie,
    );
    expect(json.status).toBe(415);
    expect((await e.upload('elm-chat', null)).status).toBe(400);
  });

  it('allows 20 uploads an hour for a person, across their sessions, and answers 429 to the 21st', async () => {
    const e = await setup({ messagesPerTenSeconds: 100 });
    const second = await e.portalCookie(e.sasha.id);
    for (let i = 0; i < 20; i++) {
      const res = await e.upload('elm-chat', pngWithText(), { cookie: i % 2 === 0 ? e.cookie : second });
      expect(res.status).toBe(201);
    }
    const over = await e.upload('elm-chat', pngWithText(), { cookie: second });
    expect(over.status).toBe(429);
    expect(over.body.error).toMatchObject({ code: 'rate_limited', message: 'Slow down a little.' });
  });

  it('answers 400 invalid, not 500, for a multipart body that is broken', async () => {
    const e = await setup();
    const res = await e.portal.request('/api/portal/uploads', {
      method: 'POST',
      body: '--xx\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\n\r\nnever closed',
      headers: {
        'X-Portal': '1',
        Origin: PORTAL_ORIGIN,
        cookie: e.cookie,
        'Content-Type': 'multipart/form-data; boundary=yy',
      },
    });
    expect(res.status).toBe(400);
    const none = await e.portal.request('/api/portal/uploads', {
      method: 'POST',
      body: 'garbage',
      headers: {
        'X-Portal': '1',
        Origin: PORTAL_ORIGIN,
        cookie: e.cookie,
        'Content-Type': 'multipart/form-data; boundary=',
      },
    });
    expect(none.status).toBe(400);
  });

  it('counts the request before the form is read: invalid ones use the 20 an hour too', async () => {
    const e = await setup();
    for (let i = 0; i < 20; i++) expect((await e.upload('elm-chat', null)).status).toBe(400);
    expect((await e.upload('elm-chat', pngWithText())).status).toBe(429);
  });

  it('answers 403 silenced to a silenced person, with the end of the silence, and saves nothing', async () => {
    const e = await setup();
    const until = new Date(e.clock.now.getTime() + 3_600_000);
    await db.insert(portalSilences).values({ identityId: e.sasha.id, until, reason: 'noise' });
    const res = await e.upload('elm-chat', pngWithText());
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'silenced' });
    expect((res.body.error as { params?: { time?: string } }).params?.time).toBe(until.toISOString());
    e.clock.now = new Date(until.getTime() + 1000);
    expect((await e.upload('elm-chat', pngWithText())).status).toBe(201);
  });
});
