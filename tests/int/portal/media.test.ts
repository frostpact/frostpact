import type { FileHandle } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages } from '../../../src/core/db/schema.ts';
import type { ChatAttachment, ChatReaction } from '../../../src/core/gateway/types.ts';
import { contentDisposition } from '../../../src/modules/portal/routes/media.ts';
import { pngWithText } from '../../fixtures/images.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

/** Every FileHandle the code under test opens: a test checks that each one is closed by the code, not by the GC. */
const opened = vi.hoisted(() => [] as FileHandle[]);
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      opened.push(handle);
      return handle;
    },
  };
});

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const CDN = 'https://cdn.discordapp.com/attachments/1/';
const enc = (s: string) => new TextEncoder().encode(s);
const EMOJI = '800000000000000001';

async function setup() {
  const e = await chatEnv(db);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  let next = 5000;
  const attachment = (over: Partial<ChatAttachment> = {}): ChatAttachment => {
    const id = String(700000000000000000n + BigInt(next++));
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
  const seed = async (
    channel: string,
    over: { attachments?: ChatAttachment[]; content?: string; reactions?: ChatReaction[] } = {},
  ) => {
    const row = await e.bridge.repo.insertFromDiscord({
      channelId: e.idOf(channel),
      discordMessageId: String(900000000000000000n + BigInt(next++)),
      authorIdentityId: null,
      authorDiscordId: null,
      authorName: 'x',
      content: over.content ?? '',
      replyToId: null,
      embeds: [],
      attachments: over.attachments ?? [],
      reactions: over.reactions ?? [],
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
      editedAt: null,
    });
    if (!row) throw new Error('not saved');
    return row;
  };
  const media = (rowId: number | string, attachmentId: string, c: string | null = cookie) =>
    e.portalGet(`/media/a/${rowId}/${attachmentId}`, c);
  const emoji = (id: string, c: string | null = cookie) => e.portalGet(`/media/e/${id}`, c);
  return { ...e, sasha, cookie, attachment, seed, media, emoji };
}

describe('/media/a', () => {
  it('serves an image of a channel the person sees, for a day, private and inline', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const res = await e.media(row.id, a.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=86400');
    expect(res.headers.get('Content-Disposition')).toBeNull();
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(pngWithText());
  });

  it('serves HTML and SVG as a download, whatever the CDN or the name say', async () => {
    const e = await setup();
    const html = e.attachment({ name: 'page.html', contentType: 'text/html', url: `${CDN}1/page.html` });
    const svg = e.attachment({ name: 'logo.png', contentType: 'image/png', url: `${CDN}1/logo.png` });
    const row = await e.seed('elm-chat', { attachments: [html, svg] });
    e.cdn.put(html.url, enc('<script>alert(1)</script>'), 'text/html');
    e.cdn.put(svg.url, enc('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'), 'image/png');
    const a = await e.media(row.id, html.id);
    expect(a.status).toBe(200);
    expect(a.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(a.headers.get('Content-Disposition')).toBe(
      `attachment; filename="page.html"; filename*=UTF-8''page.html`,
    );
    const b = await e.media(row.id, svg.id);
    expect(b.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(b.headers.get('Content-Disposition')).toMatch(/^attachment; /);
  });

  it('answers 401 without a session', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    expect((await e.media(row.id, a.id, null)).status).toBe(401);
  });

  it('answers 404, the same as for a message that does not exist, for a channel the person does not see', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-staff', { attachments: [a] });
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const hidden = await e.media(row.id, a.id);
    const missing = await e.media(row.id + 1000, a.id);
    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await hidden.text()).toBe(await missing.text());
    expect(e.cdn.calls).toEqual([]);
  });

  it('shows a message that is not sent only to its author', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    e.cdn.put(a.url, pngWithText(), 'image/png');
    await db
      .update(bridgeMessages)
      .set({ status: 'failed', authorIdentityId: e.sasha.id, viaPortal: true })
      .where(eq(bridgeMessages.id, row.id));
    expect((await e.media(row.id, a.id)).status).toBe(200);
    await e.approved('lena', 'R2', '411111122').then(async (p) => {
      const other = await e.portalCookie(p.id);
      expect((await e.media(row.id, a.id, other)).status).toBe(404);
    });
  });

  it('answers 404 for an attachment the message does not have and for ids that are not a row', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    expect((await e.media(row.id, '700000000000099999')).status).toBe(404);
    expect((await e.media('999999999999999999', a.id)).status).toBe(404);
    expect((await e.media('abc', a.id)).status).toBe(404);
  });

  it('answers 503 discord_unavailable when the CDN fails', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    e.cdn.put(a.url, pngWithText(), 'image/png');
    e.cdn.fail(a.url);
    const res = await e.media(row.id, a.id);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      error: { code: 'discord_unavailable', message: "Discord isn't answering. Try again in a minute." },
    });
  });

  it('tries again once when the file went between the cache and the read, then answers 404', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    e.cdn.put(a.url, pngWithText(), 'image/png');
    const real = await e.bridge.media.attachment(row.id, a.id);
    if (!real) throw new Error('not cached');
    const gone = { ...real, path: `${real.path}.gone` };
    const spy = vi.spyOn(e.bridge.media, 'attachment');
    spy.mockResolvedValueOnce(gone);
    const once = await e.media(row.id, a.id);
    expect(once.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockReset();
    spy.mockResolvedValue(gone);
    expect((await e.media(row.id, a.id)).status).toBe(404);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('files that are not read to the end', () => {
  it('closes the file on HEAD: the answer has the headers and no body, and the route closes the handle itself', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    e.cdn.put(a.url, pngWithText(), 'image/png');
    expect((await e.media(row.id, a.id)).status).toBe(200);
    const start = opened.length;
    for (let i = 0; i < 40; i++) {
      const res = await e.portal.request(`/media/a/${row.id}/${a.id}`, {
        method: 'HEAD',
        headers: { cookie: e.cookie },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/png');
      expect(await res.text()).toBe('');
    }
    expect(opened.length - start).toBe(40);
    expect(opened.slice(start).every((h) => h.fd === -1)).toBe(true);
  });

  it('closes the file itself when the client stops reading', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    const big = new Uint8Array(2 * 1024 * 1024);
    big.set(pngWithText());
    e.cdn.put(a.url, big, 'image/png');
    expect((await e.media(row.id, a.id)).status).toBe(200);
    const start = opened.length;
    for (let i = 0; i < 20; i++) {
      const res = await e.media(row.id, a.id);
      const reader = res.body?.getReader();
      await reader?.read();
      await reader?.cancel();
    }
    expect(opened.length - start).toBe(20);
    expect(opened.slice(start).every((h) => h.fd === -1)).toBe(true);
  });
});

describe('local failures', () => {
  it('answers 500 for an error that is not the CDN (a disk or database failure), not 503', async () => {
    const e = await setup();
    const a = e.attachment();
    const row = await e.seed('elm-chat', { attachments: [a] });
    vi.spyOn(e.bridge.media, 'attachment').mockRejectedValue(
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );
    const res = await e.media(row.id, a.id);
    expect(res.status).toBe(500);
  });
});

describe('contentDisposition', () => {
  it('drops the bidi controls too (U+202E and the like)', () => {
    const value = contentDisposition('evil\u202Egpj.exe\u200B\u2066');
    expect(value).toBe(`attachment; filename="evilgpj.exe"; filename*=UTF-8''evilgpj.exe`);
  });

  it('cleans the name: no quotes, line breaks, controls, paths or lone surrogates', () => {
    const value = contentDisposition('a"b\r\nc\u0000d/e\\f\ud800.html');
    expect(value).not.toMatch(/[\r\n\u0000]/);
    expect(value).toBe(`attachment; filename="abcdef_.html"; filename*=UTF-8''abcdef%EF%BF%BD.html`);
  });

  it('keeps an accented name in filename* and an ASCII fallback in filename', () => {
    const value = contentDisposition("Mappa è (1)*'.png");
    expect(value).toBe(
      `attachment; filename="Mappa _ (1)*'.png"; filename*=UTF-8''Mappa%20%C3%A8%20%281%29%2A%27.png`,
    );
  });

  it('falls back to "file" for an empty name and cuts a very long one', () => {
    expect(contentDisposition('\r\n"')).toBe(`attachment; filename="file"; filename*=UTF-8''file`);
    expect(contentDisposition('x'.repeat(500)).length).toBeLessThan(500);
  });
});

describe('/media/e', () => {
  it('serves an emoji that appears in a message or a reaction of a channel the person sees', async () => {
    const e = await setup();
    const url = `https://cdn.discordapp.com/emojis/${EMOJI}.webp?size=96&animated=true`;
    e.cdn.put(url, pngWithText(), 'image/webp');
    await e.seed('elm-chat', { content: `wow <:party:${EMOJI}>` });
    const res = await e.emoji(EMOJI);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    const other = '800000000000000002';
    e.cdn.put(
      `https://cdn.discordapp.com/emojis/${other}.webp?size=96&animated=true`,
      pngWithText(),
      'image/webp',
    );
    await e.seed('elm-chat', {
      reactions: [{ emoji: { id: other, name: 'party', animated: false }, count: 2 }],
    });
    expect((await e.emoji(other)).status).toBe(200);
  });

  it('answers 404, without asking the CDN, for an emoji that no visible message uses', async () => {
    const e = await setup();
    await e.seed('elm-staff', { content: `<:secret:${EMOJI}>` });
    expect((await e.emoji(EMOJI)).status).toBe(404);
    expect((await e.emoji('800000000000000009')).status).toBe(404);
    expect(e.cdn.calls).toEqual([]);
  });

  it('asks the database once for the same emoji and channels, for a hit and for a miss', async () => {
    const e = await setup();
    e.cdn.put(
      `https://cdn.discordapp.com/emojis/${EMOJI}.webp?size=96&animated=true`,
      pngWithText(),
      'image/webp',
    );
    await e.seed('elm-chat', { content: `<:party:${EMOJI}>` });
    const spy = vi.spyOn(e.bridge.repo, 'emojiSeen');
    for (let i = 0; i < 3; i++) expect((await e.emoji(EMOJI)).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await e.emoji('800000000000000007')).status).toBe(404);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('wants the real format of an emoji in the text: `:<id>>` and a bare `:id>` do not count', async () => {
    const e = await setup();
    e.cdn.put(
      `https://cdn.discordapp.com/emojis/${EMOJI}.webp?size=96&animated=true`,
      pngWithText(),
      'image/webp',
    );
    await e.seed('elm-chat', { content: `:<${EMOJI}>> and :${EMOJI}> and <:x:${EMOJI}0>` });
    expect((await e.emoji(EMOJI)).status).toBe(404);
    await e.seed('elm-chat', { content: `<a:dance:800000000000000003>` });
    e.cdn.put(
      'https://cdn.discordapp.com/emojis/800000000000000003.webp?size=96&animated=true',
      pngWithText(),
      'image/webp',
    );
    expect((await e.emoji('800000000000000003')).status).toBe(200);
  });

  it('limits a session to 120 emoji requests a minute', async () => {
    const e = await setup();
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await e.emoji('800000000000000009')).status;
    expect(last).toBe(429);
  });

  it('answers 401 without a session', async () => {
    const e = await setup();
    expect((await e.emoji(EMOJI, null)).status).toBe(401);
  });
});

describe('/media/e in a ticket', () => {
  it('serves an emoji of a ticket only to the people who see the ticket', async () => {
    const e = await setup();
    const olga = await e.approved('olga', 'R2', '411111131');
    const actor = async (id: typeof olga.id) => {
      const check = await e.services.auth.resolve(id);
      if (!check.ok) throw new Error('no person');
      return check.who.actor;
    };
    const ticket = await e.portalDeps.tickets!.service.open(
      await actor(e.sasha.id),
      { type: 'support', topic: 'Nickname', description: 'wrong' },
      e.clock.now,
    );
    await e.settle();
    expect(e.bridge.linked.place(ticket.channelId)?.kind).toBe('ticket');
    e.cdn.put(
      `https://cdn.discordapp.com/emojis/${EMOJI}.webp?size=96&animated=true`,
      pngWithText(),
      'image/webp',
    );
    const row = await e.bridge.repo.insertFromDiscord({
      channelId: ticket.channelId,
      discordMessageId: '900000000000000777',
      authorIdentityId: null,
      authorDiscordId: null,
      authorName: 'x',
      content: `hi <:party:${EMOJI}>`,
      replyToId: null,
      embeds: [],
      attachments: [],
      reactions: [],
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
      editedAt: null,
    });
    expect(row).not.toBeNull();
    expect((await e.emoji(EMOJI)).status).toBe(200);
    expect((await e.emoji(EMOJI, await e.portalCookie(olga.id))).status).toBe(404);
  });
});
