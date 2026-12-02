import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson } from '../../helpers/people.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup() {
  const e = await chatEnv(db, { messagesPerTenSeconds: 100 });
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const put = (body: unknown, c: string = cookie) => e.portalSend('PUT', '/api/portal/watching', body, c);
  return { ...e, sasha, cookie, put };
}

describe('PUT /api/portal/watching', () => {
  it('answers 204 for a channel or null, 400 for what is not a snowflake, 403 for a pending person', async () => {
    const e = await setup();
    expect((await e.put({ channelId: e.idOf('elm-chat') })).status).toBe(204);
    expect((await e.put({ channelId: null })).status).toBe(204);
    expect((await e.put({ channelId: 'x' })).status).toBe(400);
    expect((await e.put({ channelId: '1', extra: 1 })).status).toBe(400);
    expect((await e.put({})).status).toBe(400);
    const mirek = await portalPerson(db, 'mirek');
    await e.members.submitRequest(mirek.id, e.elm.id, lookedUp('411111133'), e.clock.now);
    expect((await e.put({ channelId: '1' }, await e.portalCookie(mirek.id))).status).toBe(403);
    expect((await e.put({ channelId: '1' }, '')).status).toBe(401);
  });

  it('records the channel of the session, and the stream gates it', async () => {
    const e = await setup();
    const channel = e.idOf('elm-chat');
    await e.put({ channelId: channel });
    const now = e.clock.now.getTime();
    // No stream is open: the channel does not count.
    expect(e.services.watching.watching(e.sasha.id, channel, now)).toBe(false);
    const stream = await e.portalGet('/api/portal/stream', e.cookie);
    expect(stream.status).toBe(200);
    expect(e.services.watching.watching(e.sasha.id, channel, now)).toBe(true);
    await e.put({ channelId: null });
    expect(e.services.watching.watching(e.sasha.id, channel, now)).toBe(false);
    await e.closeStreams();
  });

  it('is outside the 60 changes a minute, and has 120 of its own', async () => {
    const e = await setup();
    for (let i = 0; i < 61; i++) expect((await e.put({ channelId: String(1000 + i) })).status).toBe(204);
    expect((await e.portalSend('PUT', '/api/portal/me/prefs', { language: 'ru' }, e.cookie)).status).toBe(
      204,
    );
    for (let i = 61; i < 120; i++) expect((await e.put({ channelId: null })).status).toBe(204);
    const over = await e.put({ channelId: null });
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('Retry-After'))).toBeGreaterThan(0);
    // Sending a message is still possible: the open of channels used nothing of the 60 changes.
    expect((await e.send(e.cookie, 'elm-chat', { content: 'hi' })).status).toBe(201);
  });
});
