import { PermissionFlagsBits as P } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeMessages, members, portalNotifications } from '../../../src/core/db/schema.ts';
import { chatEvent } from '../../../src/modules/bridge/live.ts';
import type { ChatMessageEvent, PortalNotification } from '../../../src/modules/portal/api/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { forumEnv } from '../helpers/forumEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** The text of a stream until `until` matches; `<end>` when it closes first. */
async function read(res: Response, until: RegExp): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const decoder = new TextDecoder();
  let text = '';
  while (!until.test(text)) {
    const { done, value } = await reader.read();
    if (done) return `${text}<end>`;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text;
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Ev {
  event: string;
  id: string | undefined;
  data: unknown;
}
/** The events of a stream text. */
function events(text: string): Ev[] {
  return text
    .split('\n\n')
    .filter((b) => b.includes('event:'))
    .map((block) => {
      const line = (k: string) =>
        block
          .split('\n')
          .find((l) => l.startsWith(`${k}: `))
          ?.slice(k.length + 2);
      return {
        event: line('event') ?? '',
        id: line('id'),
        data: JSON.parse(line('data') ?? 'null') as unknown,
      };
    });
}
const contents = (evs: Ev[]) => evs.map((x) => (x.data as ChatMessageEvent).message.content);

async function setup(sse: { recheckMs?: number; batchMs?: number; maxQueued?: number } = { batchMs: 10 }) {
  const e = await chatEnv(db, { sse });
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const mirek = await e.approved('mirek', 'R2', '411111122');
  const cookie = await e.portalCookie(sasha.id);
  const open = async (c: string | null = cookie, path = '/api/portal/stream', headers = {}) => {
    const res = await e.portalGet(path, c, headers);
    if (res.status === 200) await read(res, /retry: 5000\n\n/);
    return res;
  };
  /** The streams end and what they carried is returned. */
  const rest = async (res: Response) => {
    await e.closeStreams();
    return read(res, /never/);
  };
  const own = (author: { id: typeof sasha.id }, content: string, channel = 'elm-chat') =>
    e.bridge.repo.insertFromPortal({
      channelId: e.idOf(channel),
      authorIdentityId: author.id,
      content,
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
  const rowOf = async (content: string) =>
    (await db.select().from(bridgeMessages).where(eq(bridgeMessages.content, content)))[0]!;
  return { ...e, sasha, mirek, cookie, open, rest, own, rowOf };
}

describe('stream of the chat', () => {
  it('sends a message only to the sessions that see its channel', async () => {
    const e = await setup();
    await e.approvedPersona('dax', 'R4', '411111121');
    const sasha = await e.open();
    const dax = await e.open(await e.portalCookie(testIdentity(PERSONAS.dax.id)));
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'hello');
    await e.discordSays('elm-staff', PERSONAS.vik.id, 'secret');
    const hello = await e.rowOf('hello');
    const daxGot = events(await read(dax, /secret[\s\S]*\n\n/));
    expect(contents(daxGot)).toEqual(['hello', 'secret']);
    expect(daxGot[0]).toMatchObject({ event: 'chat.message', id: String(hello.id) });
    expect((daxGot[0]?.data as ChatMessageEvent).message).toMatchObject({ channelId: e.idOf('elm-chat') });
    const sashaGot = events(await e.rest(sasha));
    expect(contents(sashaGot)).toEqual(['hello']);
  });

  it('sends the notification of a notice only to the person it is about (the stream)', async () => {
    const e = await setup();
    const sasha = await e.open();
    const mirek = await e.open(await e.portalCookie(e.mirek.id));
    await e.approvedPersona('dax', 'R4', '411111121');
    const dax = await e.portalCookie(testIdentity(PERSONAS.dax.id));
    const res = await e.portalSend(
      'PUT',
      `/api/portal/people/${e.sasha.id}/silence`,
      { minutes: 60, reason: 'noise' },
      dax,
    );
    expect(res.status).toBe(200);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'later');
    const got = events(await read(sasha, /later[\s\S]*\n\n/));
    const note = got.find((x) => x.event === 'notification');
    expect(note?.data).toMatchObject({ type: 'silenced', read: false, params: { reason: 'noise' } });
    const row = await db
      .select()
      .from(portalNotifications)
      .where(eq(portalNotifications.identityId, e.sasha.id));
    expect((note?.data as PortalNotification).id).toBe(String(row[0]?.id));
    // Mirek's stream is alive (it carries `later`) and has no notification of Sasha.
    const seen = events(await read(mirek, /later[\s\S]*\n\n/));
    expect(contents(seen.filter((x) => x.event === 'chat.message'))).toEqual(['later']);
    expect(seen.map((x) => x.event)).not.toContain('notification');
    await e.closeStreams();
  });

  it('never sends the row of another person, even when the event on the bus is wrong', async () => {
    const e = await setup();
    const sasha = await e.open();
    const others = (await e.services.notifications.add(e.mirek.id, 'unsilenced', {}))!;
    // The event says Sasha, the notification is Mirek's.
    e.live.publish({ kind: 'notice', identityId: e.sasha.id, notificationId: others });
    const own = await e.services.notifications.add(e.sasha.id, 'unsilenced', {});
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'later');
    const got = events(await read(sasha, /later[\s\S]*\n\n/));
    const notes = got.filter((x) => x.event === 'notification').map((x) => (x.data as PortalNotification).id);
    expect(notes).toEqual([String(own)]);
    await e.closeStreams();
  });

  it('sends the notification without the chat', async () => {
    const e = await setup();
    const { createPortalApp } = await import('../../../src/modules/portal/app.ts');
    const { app, closeStreams, services } = createPortalApp({ ...e.portalDeps, chat: null });
    const res = await app.request('/api/portal/stream', { headers: { cookie: e.cookie } });
    expect(res.status).toBe(200);
    await read(res, /retry/);
    const id = await services.notifications.add(e.sasha.id, 'silenced', { reason: 'x' });
    const got = events(await read(res, /notification[\s\S]*\n\n/));
    expect(got.map((x) => x.event)).toEqual(['notification']);
    expect((got[0]?.data as PortalNotification).id).toBe(String(id));
    await closeStreams();
  });

  it('shows a sending message only to its author, then everyone when it is sent', async () => {
    const e = await setup();
    const sasha = await e.open();
    const mirek = await e.open(await e.portalCookie(e.mirek.id));
    const row = await e.own(e.sasha, 'mine');
    e.live.publish(chatEvent('message', row));
    const mine = events(await read(sasha, /mine[\s\S]*\n\n/));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ event: 'chat.message', id: undefined });
    const sent = await e.bridge.repo.markSent(row.id, {
      discordMessageId: '999',
      attachments: [],
      embeds: [],
    });
    e.live.publish(chatEvent('message', sent!));
    expect(events(await read(sasha, /id: \d+\n/))[0]).toMatchObject({ id: String(row.id) });
    const seen = events(await e.rest(mirek));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ event: 'chat.message', id: String(row.id) });
  });

  it('never sends a failed message of someone else, live or in the replay', async () => {
    const e = await setup();
    const row = await e.own(e.mirek, 'his');
    await e.bridge.repo.markFailed(row.id);
    const sasha = await e.portalGet('/api/portal/stream?after=0', e.cookie);
    e.live.publish(chatEvent('edit', { ...row, status: 'failed' }));
    const text = await read(sasha, /invalidate[\s\S]*\n\n/);
    await tick(50);
    const got = events(text + (await e.rest(sasha)));
    expect(got.map((x) => x.event)).toEqual(['invalidate']);
  });

  it('sends edits, deletions and reactions', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'one');
    const row = await e.rowOf('one');
    const sasha = await e.open();
    e.live.publish(chatEvent('edit', row));
    e.live.publish(chatEvent('reaction', row));
    e.live.publish(chatEvent('delete', row));
    const got = events(await read(sasha, /chat\.delete[\s\S]*\n\n/));
    expect(got.map((x) => x.event)).toEqual(['chat.edit', 'chat.reaction', 'chat.delete']);
    expect(got[0]?.id).toBeUndefined();
    expect(got[1]?.data).toMatchObject({ channelId: e.idOf('elm-chat'), id: String(row.id), reactions: [] });
    expect(got[2]?.data).toEqual({ channelId: e.idOf('elm-chat'), id: String(row.id) });
    await e.closeStreams();
  });

  it('replays what a tab missed from Last-Event-ID or ?after=, then invalidates the chat', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'before');
    const before = await e.rowOf('before');
    for (const t of ['a', 'b', 'c']) await e.discordSays('elm-chat', PERSONAS.vik.id, t);
    await e.discordSays('elm-staff', PERSONAS.vik.id, 'staff');
    const viaHeader = await e.portalGet('/api/portal/stream', e.cookie, {
      'Last-Event-ID': String(before.id),
    });
    const viaQuery = await e.portalGet(`/api/portal/stream?after=${before.id}`, e.cookie);
    for (const res of [viaHeader, viaQuery]) {
      const got = events(await read(res, /invalidate[\s\S]*\n\n/));
      expect(contents(got.slice(0, 3))).toEqual(['a', 'b', 'c']);
      expect(got.slice(0, 3).every((x) => x.id !== undefined)).toBe(true);
      expect(got[3]).toMatchObject({ event: 'invalidate', data: { groups: ['chat'] } });
      expect(got).toHaveLength(4);
    }
    await e.closeStreams();
  });

  it('does not repeat a message that arrives while the replay is read', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'a');
    const a = await e.rowOf('a');
    const res = await e.portalGet('/api/portal/stream?after=0', e.cookie);
    // The message is written and published before the replay is read or while it is: either way it comes once.
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'b');
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'c');
    const got = events(await read(res, /"content":"c"[\s\S]*\n\n/));
    const names = contents(got.filter((x) => x.event === 'chat.message'));
    expect(names.filter((n) => n === 'b')).toHaveLength(1);
    expect(names.filter((n) => n === 'a')).toHaveLength(1);
    expect(a.id).toBeGreaterThan(0);
    await e.closeStreams();
  });

  it('tells a tab that a channel was linked or unlinked', async () => {
    const e = await setup();
    const sasha = await e.open();
    await e.audit.record({
      actorId: testIdentity(PERSONAS.vik.id),
      action: 'portal.channel.link',
      target: '#x',
    });
    expect(events(await read(sasha, /invalidate[\s\S]*\n\n/))[0]).toMatchObject({
      event: 'invalidate',
      data: { groups: ['chat'] },
    });
    await e.closeStreams();
  });

  it('stops sending a channel the person loses, and ends the stream of a revoked session', async () => {
    const e = await setup({ recheckMs: 30, batchMs: 10 });
    await e.approvedPersona('dax', 'R4', '411111121');
    const daxId = testIdentity(PERSONAS.dax.id);
    const dax = await e.open(await e.portalCookie(daxId));
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'before');
    await read(dax, /before[\s\S]*\n\n/);
    const chat = e.idOf('elm-chat');
    const overwrites = (await e.gw.permissionView()).channels.get(chat)?.overwrites ?? [];
    await e.gw.setOverwrites(chat, [
      ...overwrites,
      { id: PERSONAS.dax.id, type: 'member', allow: 0n, deny: P.ViewChannel },
    ]);
    await tick(120);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'after');
    await e.discordSays('elm-staff', PERSONAS.vik.id, 'staff');
    await read(dax, /staff[\s\S]*\n\n/);
    const row = await e.rowOf('after');
    e.live.publish(chatEvent('message', row));
    await e.sessions.revokeSubject('portal', 'portal_member', daxId);
    const rest = await read(dax, /never/);
    expect(rest).not.toContain('"after"');
    expect(rest).toContain('event: signed_out');
  });

  it('allows three streams of a session, then 429; a pending person gets 403; a signed-out request gets 401', async () => {
    const e = await setup();
    for (let i = 0; i < 3; i++) expect((await e.portalGet('/api/portal/stream', e.cookie)).status).toBe(200);
    const fourth = await e.portalGet('/api/portal/stream', e.cookie);
    expect(fourth.status).toBe(429);
    await e.closeStreams();

    const eli = await portalPerson(db, 'eli');
    await e.members.submitRequest(eli.id, e.elm.id, lookedUp('411111133'), e.clock.now);
    expect((await e.portalGet('/api/portal/stream', await e.portalCookie(eli.id))).status).toBe(403);
    expect((await e.portalGet('/api/portal/stream', null)).status).toBe(401);
  });

  it('opens without the chat and carries only invalidate', async () => {
    const e = await setup();
    const { createPortalApp } = await import('../../../src/modules/portal/app.ts');
    const { app, closeStreams } = createPortalApp({ ...e.portalDeps, chat: null });
    const res = await app.request('/api/portal/stream', { headers: { cookie: e.cookie } });
    expect(res.status).toBe(200);
    await read(res, /retry/);
    e.live.publish(chatEvent('message', await e.own(e.mirek, 'x')));
    await e.audit.record({
      actorId: testIdentity(PERSONAS.vik.id),
      action: 'portal.channel.link',
      target: '#x',
    });
    expect(events(await read(res, /invalidate[\s\S]*\n\n/)).map((x) => x.event)).toEqual(['invalidate']);
    await closeStreams();
  });

  it('renders once per event and keeps the name of a channel a session does not see out of its copy', async () => {
    const e = await setup();
    await e.approvedPersona('dax', 'R4', '411111121');
    const sasha = await e.open();
    const dax = await e.open(await e.portalCookie(testIdentity(PERSONAS.dax.id)));
    const staff = e.idOf('elm-staff');
    await e.discordSays('elm-chat', PERSONAS.vik.id, `see <#${staff}>`);
    const forDax = events(await read(dax, /see[\s\S]*\n\n/))[0]?.data as ChatMessageEvent;
    const forSasha = events(await read(sasha, /see[\s\S]*\n\n/))[0]?.data as ChatMessageEvent;
    expect(forDax.names.channels).toEqual({ [staff]: 'elm-staff' });
    expect(forSasha.names.channels).toEqual({});
    await e.closeStreams();
  });

  it('reads and renders the row once per event, whatever the number of open streams', async () => {
    const e = await setup();
    const streams = [
      await e.open(),
      await e.open(),
      await e.open(await e.portalCookie(e.mirek.id)),
      await e.open(await e.portalCookie(e.mirek.id)),
    ];
    const reads = vi.spyOn(e.bridge.repo, 'message');
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'once');
    for (const res of streams) expect(contents(events(await read(res, /once[\s\S]*\n\n/)))).toEqual(['once']);
    expect(reads).toHaveBeenCalledTimes(1);
    await e.closeStreams();
  });

  it('stops sending a channel at the next event after an overwrite, without waiting for the check', async () => {
    const e = await setup();
    await e.approvedPersona('dax', 'R4', '411111121');
    const dax = await e.open(await e.portalCookie(testIdentity(PERSONAS.dax.id)));
    const chat = e.idOf('elm-chat');
    const overwrites = (await e.gw.permissionView()).channels.get(chat)?.overwrites ?? [];
    await e.gw.setOverwrites(chat, [
      ...overwrites,
      { id: PERSONAS.dax.id, type: 'member', allow: 0n, deny: P.ViewChannel },
    ]);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'hidden now');
    await e.discordSays('elm-staff', PERSONAS.vik.id, 'marker');
    const got = events(await read(dax, /marker[\s\S]*\n\n/));
    expect(contents(got)).toEqual(['marker']);
    await e.closeStreams();
  });

  it('names a channel the person sees even when it is not linked, live and in the replay', async () => {
    const e = await setup();
    const view = await e.gw.permissionView();
    const chat = view.channels.get(e.idOf('elm-chat'))!;
    const side = await e.gw.createChannel({
      name: 'side',
      type: 'text',
      parentId: chat.parentId!,
      overwrites: chat.overwrites,
    });
    const live = await e.open();
    await e.discordSays('elm-chat', PERSONAS.vik.id, `go <#${side}>`);
    const liveGot = events(await read(live, /go[\s\S]*\n\n/))[0]?.data as ChatMessageEvent;
    expect(liveGot.names.channels).toEqual({ [side]: 'side' });
    const replay = await e.portalGet('/api/portal/stream?after=0', e.cookie);
    const replayGot = events(await read(replay, /invalidate[\s\S]*\n\n/))[0]?.data as ChatMessageEvent;
    expect(replayGot.names.channels).toEqual({ [side]: 'side' });
    await e.closeStreams();
  });

  it('replays the own sending message without an id', async () => {
    const e = await setup();
    await e.own(e.sasha, 'still sending');
    const res = await e.portalGet('/api/portal/stream?after=0', e.cookie);
    const got = events(await read(res, /invalidate[\s\S]*\n\n/));
    expect(got.map((x) => x.event)).toEqual(['chat.message', 'invalidate']);
    expect(got[0]?.id).toBeUndefined();
    expect(contents(got.slice(0, 1))).toEqual(['still sending']);
    await e.closeStreams();
  });

  it.each([['abc'], ['-1'], ['12.5'], ['99999999999999999999']])(
    'ignores a Last-Event-ID that is not an id (%s): no replay, the stream works',
    async (value) => {
      const e = await setup();
      await e.discordSays('elm-chat', PERSONAS.vik.id, 'old');
      const res = await e.portalGet('/api/portal/stream', e.cookie, { 'Last-Event-ID': value });
      expect(res.status).toBe(200);
      await read(res, /retry: 5000\n\n/);
      await e.discordSays('elm-chat', PERSONAS.vik.id, 'new');
      expect(contents(events(await read(res, /new[\s\S]*\n\n/)))).toEqual(['new']);
      await e.closeStreams();
    },
  );

  it('accepts the largest id a row can have in Last-Event-ID', async () => {
    const e = await setup();
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'old');
    const res = await e.portalGet('/api/portal/stream', e.cookie, { 'Last-Event-ID': '999999999999999999' });
    expect(events(await read(res, /invalidate[\s\S]*\n\n/)).map((x) => x.event)).toEqual(['invalidate']);
    await e.closeStreams();
  });

  it('sends nothing to a person who is not an approved member any more', async () => {
    const e = await setup({ recheckMs: 30, batchMs: 10 });
    const res = await e.open();
    await db.update(members).set({ status: 'rejected' }).where(eq(members.identityId, e.sasha.id));
    await tick(150);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'late');
    await tick(50);
    const text = await e.rest(res);
    expect(text).not.toContain('late');
  });

  it('ends the stream of a person who deleted their data', async () => {
    const e = await setup({ recheckMs: 30, batchMs: 10 });
    const res = await e.open();
    const del = await e.portalSend('DELETE', '/api/portal/me', { confirm: 'DELETE' }, e.cookie);
    expect(del.status).toBe(204);
    expect(await read(res, /never/)).toContain('event: signed_out');
  });

  it('warns once, not once per stream, when an event cannot be rendered', async () => {
    const e = await setup();
    const streams = [await e.open(), await e.open(await e.portalCookie(e.mirek.id))];
    const warn = vi.spyOn(e.logger, 'warn');
    vi.spyOn(e.bridge.repo, 'message').mockRejectedValueOnce(new Error('db down'));
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'lost');
    for (const res of streams)
      expect(events(await read(res, /invalidate[\s\S]*\n\n/))[0]?.event).toBe('invalidate');
    expect(warn.mock.calls.filter((c) => c[1] === 'chat stream event not rendered')).toHaveLength(1);
    await e.closeStreams();
  });
});

describe('stream and the events', () => {
  it('carries the occurrence of an announcement in chat.message', async () => {
    const e = await setup();
    await e.link('elm-events');
    const event = await e.eventRepo.insertEvent({
      allianceId: e.elm.id,
      presetKey: null,
      name: 'Bear Trap',
      emoji: '🐻',
      recurrence: { kind: 'once' },
      startsAt: new Date(e.clock.now.getTime() + 2 * 3_600_000),
      durationMinutes: 30,
      reminderOffsetsMin: [],
      postAheadHours: 24,
      mentionRole: false,
      rsvpOptions: ['Yes', 'No'],
      channelId: e.idOf('elm-events'),
      createdBy: testIdentity('seed'),
    });
    const occurrence = await e.eventRepo.upsertOccurrence(event.id, event.anchorAt);
    await e.eventRepo.markPosted(occurrence.id, '910000000000000001', ['Yes', 'No']);
    const sasha = await e.open();
    for (const id of ['910000000000000001', '910000000000000002']) {
      const row = await e.bridge.repo.insertFromDiscord({
        channelId: e.idOf('elm-events'),
        discordMessageId: id,
        authorIdentityId: null,
        authorDiscordId: null,
        authorName: 'Test bot',
        content: id,
        replyToId: null,
        embeds: [],
        attachments: [],
        reactions: [],
        mentionedIdentityIds: [],
        createdAt: e.clock.now,
        editedAt: null,
      });
      e.live.publish(chatEvent('message', row!));
    }
    const got = events(await read(sasha, /910000000000000002[\s\S]*\n\n/));
    expect(got.map((x) => (x.data as ChatMessageEvent).message.eventOccurrenceId)).toEqual([
      String(occurrence.id),
      null,
    ]);
    await e.closeStreams();
  });

  it('invalidates the events when an event is edited', async () => {
    const e = await setup();
    const sasha = await e.open();
    await e.audit.record({
      actorId: testIdentity(PERSONAS.vik.id),
      action: 'event.edit',
      target: 'Bear Trap',
    });
    expect(events(await read(sasha, /invalidate[\s\S]*\n\n/))[0]).toMatchObject({
      event: 'invalidate',
      data: { groups: ['events'] },
    });
    await e.closeStreams();
  });

  it('gives its answers to an announcement the bridge saved before the occurrence knew its message', async () => {
    const e = await setup();
    const { channelId } = await e.link('elm-events');
    // The service posts in the events channel of the alliance: the test links that one.
    expect(await e.setup.channelId('events', e.elm.id)).toBe(channelId);
    const event = await e.eventRepo.insertEvent({
      allianceId: e.elm.id,
      presetKey: null,
      name: 'Bear Trap',
      emoji: '🐻',
      recurrence: { kind: 'once' },
      startsAt: new Date(e.clock.now.getTime() + 2 * 3_600_000),
      durationMinutes: 30,
      reminderOffsetsMin: [],
      postAheadHours: 24,
      mentionRole: false,
      rsvpOptions: ['Yes', 'No'],
      channelId,
      createdBy: testIdentity('seed'),
    });
    const occurrence = await e.eventRepo.upsertOccurrence(event.id, event.anchorAt);
    const sasha = await e.open();
    // The bridge is first: the announcement is saved, rendered and sent to the tab before markPosted writes its message.
    const markPosted = e.eventRepo.markPosted.bind(e.eventRepo);
    let first = '';
    vi.spyOn(e.eventRepo, 'markPosted').mockImplementation(async (id, messageId, options) => {
      await e.bridge.inbox.created(e.gw.chatOf(messageId));
      first = await read(sasha, /event: chat\.message[\s\S]*\n\n/);
      return markPosted(id, messageId, options);
    });
    await e.occurrences.handlePost({ occurrenceId: occurrence.id });
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'after');
    const then = events(await read(sasha, /after[\s\S]*\n\n/));
    const occurrenceOf = (x: Ev) => (x.data as ChatMessageEvent).message.eventOccurrenceId;
    expect(events(first).map((x) => [x.event, occurrenceOf(x)])).toEqual([['chat.message', null]]);
    expect(
      then
        .filter((x) => (x.data as ChatMessageEvent).message.channelId === channelId)
        .map((x) => [x.event, occurrenceOf(x)]),
    ).toEqual([['chat.edit', String(occurrence.id)]]);
    await e.closeStreams();
  });
});

describe('stream of the tickets', () => {
  /** The chat messages of a stream text, leaving out the invalidations the opening of a ticket brings. */
  const said = (evs: Ev[]) => contents(evs.filter((x) => x.event === 'chat.message'));
  const DAX = testIdentity(PERSONAS.dax.id);
  async function ticketEnv(
    sse: { recheckMs?: number; batchMs?: number; maxQueued?: number } = { batchMs: 10 },
  ) {
    const e = await setup(sse);
    const olga = await e.approved('olga', 'R2', '411111131');
    const actorOf = async (id: typeof olga.id) => {
      const check = await e.services.auth.resolve(id);
      if (!check.ok) throw new Error('no person');
      return check.who.actor;
    };
    const support = { type: 'support' as const, topic: 'Nickname', description: 'wrong' };
    const openTicket = async (id = e.sasha.id) =>
      e.portalDeps.tickets!.service.open(await actorOf(id), support, e.clock.now);
    /** A person writes in a channel of any kind and the gateway tells the inbox. */
    const says = async (channelId: string, userId: string, content: string) => {
      const id = e.gw.addChatMessage(channelId, userId, content);
      await e.bridge.inbox.created(e.gw.chatOf(id));
    };
    return { ...e, olga, actorOf, openTicket, says, olgaCookie: await e.portalCookie(olga.id) };
  }

  it('sends the messages of a ticket to its author and not to a person outside it, until she is added', async () => {
    const e = await ticketEnv({ recheckMs: 30, batchMs: 10 });
    await e.approvedPersona('dax', 'R4', '411111121');
    const ticket = await e.openTicket();
    await e.settle();
    const sasha = await e.open();
    const olga = await e.open(e.olgaCookie);
    await e.says(ticket.channelId, PERSONAS.dax.id, 'first');
    expect(said(events(await read(sasha, /first[\s\S]*\n\n/)))).toEqual(['first']);
    await e.portalDeps.tickets!.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    await e.settle();
    await tick(100);
    await e.says(ticket.channelId, PERSONAS.dax.id, 'second');
    expect(said(events(await read(olga, /second[\s\S]*\n\n/)))).toEqual(['second']);
    await e.closeStreams();
  });

  it('stops sending a ticket to a participant removed, from the moment of the removal', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10 });
    await e.approvedPersona('dax', 'R4', '411111121');
    const ticket = await e.openTicket();
    await e.portalDeps.tickets!.service.addUser(await e.actorOf(DAX), ticket.id, e.olga, e.clock.now);
    await e.settle();
    const olga = await e.open(e.olgaCookie);
    await e.says(ticket.channelId, PERSONAS.dax.id, 'in');
    await read(olga, /in[\s\S]*\n\n/);
    e.bridge.linked.setParticipants(ticket.channelId, []);
    await e.says(ticket.channelId, PERSONAS.dax.id, 'out');
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'marker');
    const got = events(await read(olga, /marker[\s\S]*\n\n/));
    expect(contents(got)).toEqual(['marker']);
    await e.closeStreams();
  });

  it('sends at once a ticket linked after the stream opened, without waiting for the check', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10 });
    await e.approvedPersona('dax', 'R4', '411111121');
    const sasha = await e.open();
    const ticket = await e.openTicket();
    await e.settle();
    await e.says(ticket.channelId, PERSONAS.dax.id, 'late ticket');
    // The card of the ticket, written by the bot, may come first.
    expect(said(events(await read(sasha, /late ticket[\s\S]*\n\n/))).at(-1)).toBe('late ticket');
    await e.closeStreams();
  });

  it('does not replay the messages of a ticket the person does not see, and replays her own', async () => {
    const e = await ticketEnv();
    await e.approvedPersona('dax', 'R4', '411111121');
    const ticket = await e.openTicket();
    await e.settle();
    await e.says(ticket.channelId, PERSONAS.dax.id, 'private');
    const olga = await e.portalGet('/api/portal/stream?after=0', e.olgaCookie);
    const sasha = await e.portalGet('/api/portal/stream?after=0', e.cookie);
    expect(contents(events(await read(olga, /invalidate[\s\S]*\n\n/)).slice(0, -1))).toEqual([]);
    expect(contents(events(await read(sasha, /invalidate[\s\S]*\n\n/)).slice(0, -1))).toContain('private');
    await e.closeStreams();
  });

  /** Deletions the person does not see: published on the bus as the bot does after "Delete my data". */
  const burst = (e: Awaited<ReturnType<typeof ticketEnv>>, channelId: string, n: number, base: number) => {
    for (let i = 0; i < n; i++) {
      e.live.publish(
        chatEvent('delete', { id: base + i, channelId, status: 'sent', authorIdentityId: null }),
      );
    }
  };

  it('does not count a burst in a chat channel the person does not see for her queue', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10, maxQueued: 3 });
    const sasha = await e.open();
    burst(e, e.idOf('elm-staff'), 5, 990_000);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'marker');
    const text = await read(sasha, /marker[\s\S]*\n\n|<end>/);
    expect(text.endsWith('<end>')).toBe(false);
    expect(said(events(text))).toEqual(['marker']);
    await e.closeStreams();
  });

  it('does not count a burst in the ticket of someone else for her queue, and still sends a new ticket at once', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10, maxQueued: 3 });
    const theirs = await e.openTicket(e.olga.id);
    await e.settle();
    const sasha = await e.open();
    burst(e, theirs.channelId, 5, 991_000);
    await e.discordSays('elm-chat', PERSONAS.vik.id, 'marker');
    const text = await read(sasha, /marker[\s\S]*\n\n|<end>/);
    expect(text.endsWith('<end>')).toBe(false);
    expect(said(events(text))).toEqual(['marker']);
    // Her own ticket, linked after the stream opened, arrives at once.
    const mine = await e.openTicket();
    await e.settle();
    await e.says(mine.channelId, PERSONAS.dax.id, 'mine');
    expect(said(events(await read(sasha, /mine[\s\S]*\n\n/))).at(-1)).toBe('mine');
    await e.closeStreams();
  });

  it('sends a ticket to a person with Discord added to it while her stream is open, without waiting for the check', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10 });
    await e.approvedPersona('dax', 'R4', '411111121');
    const ticket = await e.openTicket();
    await e.settle();
    // A member with Discord who does not see the ticket: the overwrite of Add user is written after her stream opened.
    const id = '300000000000000099';
    e.gw.addMember(id, {
      displayName: 'Rex',
      username: 'rex',
      roleIds: [(await e.setup.roleId('member', e.elm.id)) ?? ''],
    });
    const rex = testIdentity(id);
    await e.members.addApproved(
      rex,
      e.elm.id,
      lookedUp('411111140', { nickname: 'Rex' }),
      'R2',
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    const stream = await e.open(await e.portalCookie(rex));
    await e.says(ticket.channelId, PERSONAS.dax.id, 'hidden');
    await e.portalDeps.tickets!.service.addUser(
      await e.actorOf(DAX),
      ticket.id,
      { id: rex, discordUserId: id },
      e.clock.now,
    );
    await e.settle();
    await e.says(ticket.channelId, PERSONAS.dax.id, 'shown');
    const got = said(events(await read(stream, /shown[\s\S]*\n\n/)));
    expect(got.at(-1)).toBe('shown');
    expect(got).not.toContain('hidden');
  });

  it('reads again only the streams of the person who linked Discord', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10 });
    const sasha = await e.open();
    const resolve = vi.spyOn(e.services.auth, 'resolve');
    e.live.publish({ kind: 'audit', action: 'portal.discord.linked', allianceId: null, subject: e.olga.id });
    await tick(100);
    expect(resolve).not.toHaveBeenCalled();
    e.live.publish({ kind: 'audit', action: 'portal.discord.linked', allianceId: null, subject: e.sasha.id });
    await vi.waitFor(() => expect(resolve).toHaveBeenCalled());
    void sasha;
    await e.closeStreams();
  });

  it('reads the person again when she links Discord, so her ticket keeps arriving', async () => {
    const e = await ticketEnv({ recheckMs: 600_000, batchMs: 10 });
    await e.approvedPersona('dax', 'R4', '411111121');
    const ticket = await e.openTicket();
    await e.settle();
    const sasha = await e.open();
    await e.says(ticket.channelId, PERSONAS.dax.id, 'before');
    expect(said(events(await read(sasha, /before[\s\S]*\n\n/)))).toEqual(['before']);
    e.gw.addMember('sasha-d', { displayName: 'Sasha', username: 'sashad' });
    await e.services.discordLink.link(await e.actorOf(DAX), e.sasha.id, 'sasha-d');
    await e.settle();
    await tick(100);
    await e.says(ticket.channelId, PERSONAS.dax.id, 'after');
    expect(said(events(await read(sasha, /after[\s\S]*\n\n/)))).toEqual(['after']);
    await e.closeStreams();
  });

  it('invalidates the tickets after ticket.claim and the suggestions after suggestion.status', async () => {
    const e = await ticketEnv();
    const sasha = await e.open();
    for (const [action, group] of [
      ['ticket.claim', 'tickets'],
      ['suggestion.status', 'suggestions'],
    ] as const) {
      await e.audit.record({ actorId: testIdentity(PERSONAS.vik.id), action, target: 'x' });
      expect(events(await read(sasha, new RegExp(`${group}[\\s\\S]*\\n\\n`)))).toContainEqual(
        expect.objectContaining({ event: 'invalidate', data: { groups: [group] } }),
      );
    }
    await e.closeStreams();
  });
});

describe('the event of a forum', () => {
  it('reaches who sees the forum, with its id only, and nobody else', async () => {
    const e = await forumEnv(db, { sse: { batchMs: 10 } });
    const guides = await e.makeForum('guides');
    await e.linkForum(guides.id);
    const sasha = await e.approved('sasha', 'R2', '411111120');
    const olga = await e.approved('olga', 'R2', '411111121', e.oak);
    const open = async (id: typeof sasha.id) => {
      const res = await e.portalGet('/api/portal/stream', await e.portalCookie(id));
      expect(res.status).toBe(200);
      await read(res, /retry: 5000\n\n/);
      return res;
    };
    const seeing = await open(sasha.id);
    const blind = await open(olga.id);
    e.live.publish({ kind: 'forum', forumId: guides.id });
    await tick(50);
    await e.closeStreams();
    expect(events(await read(seeing, /never/)).filter((x) => x.event === 'forum')).toEqual([
      { event: 'forum', id: undefined, data: { forumId: guides.id } },
    ]);
    expect(events(await read(blind, /never/)).some((x) => x.event === 'forum')).toBe(false);
  });

  it('coalesces a burst of events of one forum, so the stream stays open', async () => {
    const e = await forumEnv(db, { sse: { batchMs: 10 } });
    const guides = await e.makeForum('guides');
    await e.linkForum(guides.id);
    const sasha = await e.approved('sasha', 'R2', '411111120');
    const res = await e.portalGet('/api/portal/stream', await e.portalCookie(sasha.id));
    await read(res, /retry: 5000\n\n/);
    // Read all along, as a tab does: a stream nobody reads holds its writes back.
    const tail = read(res, /never/);
    for (let i = 0; i < 500; i++) e.live.publish({ kind: 'forum', forumId: guides.id });
    await tick(500);
    e.live.publish({ kind: 'forum', forumId: guides.id });
    await tick(200);
    await e.closeStreams();
    const got = events(await tail).filter((x) => x.event === 'forum');
    // Far fewer than 501, at least the first and the one after the burst; the stream was never closed on the way.
    expect(got.length).toBeGreaterThanOrEqual(2);
    expect(got.length).toBeLessThan(10);
  });

  it('sends the events of a forum linked again after it was unlinked while one of its events waited', async () => {
    const e = await forumEnv(db, { sse: { batchMs: 10 } });
    const guides = await e.makeForum('guides');
    await e.linkForum(guides.id);
    const sasha = await e.approved('sasha', 'R2', '411111120');
    const res = await e.portalGet('/api/portal/stream', await e.portalCookie(sasha.id));
    await read(res, /retry: 5000\n\n/);
    const tail = read(res, /never/);
    e.live.publish({ kind: 'forum', forumId: guides.id });
    // Unlinked after the stream took the event and before it wrote it (in memory, as unlink does), then linked again.
    e.bridge.linked.delete(guides.id);
    await tick(50);
    e.bridge.linked.add(guides.id, { kind: 'forum', parentId: null });
    e.live.publish({ kind: 'forum', forumId: guides.id });
    await tick(50);
    await e.closeStreams();
    expect(events(await tail).filter((x) => x.event === 'forum')).toEqual([
      { event: 'forum', id: undefined, data: { forumId: guides.id } },
    ]);
  });
});
