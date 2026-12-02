import { PermissionFlagsBits as P } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, bridgeMessages, members, portalSilences } from '../../../src/core/db/schema.ts';
import { NotApprovedError } from '../../../src/modules/bridge/repo.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import type { ChatMessageEvent, PortalMessagePage } from '../../../src/modules/portal/api/types.ts';
import { pngWithText } from '../../fixtures/images.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { chatEnv } from '../helpers/chatEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const HOUR = 3_600_000;

async function setup(over: Parameters<typeof chatEnv>[1] = { messagesPerTenSeconds: 100 }) {
  const e = await chatEnv(db, over);
  const sasha = await e.approved('sasha', 'R2', '411111120');
  const cookie = await e.portalCookie(sasha.id);
  const json = async <T>(res: Response) => ({ status: res.status, body: (await res.json()) as T });
  const sendJson = async <T = ChatMessageEvent>(channel: string, body: unknown, c: string = cookie) =>
    json<T & { error?: { code: string; message: string; key?: string; params?: Record<string, unknown> } }>(
      await e.send(c, channel, body),
    );
  /** What our webhook wrote in a channel, oldest first. */
  const onDiscord = (channel: string) =>
    [...e.gw.messages]
      .filter(([, m]) => m.channelId === e.idOf(channel) && m.webhookId !== undefined)
      .map(([id, m]) => ({ id, ...m }));
  const rowOf = async (id: string) => (await e.bridge.repo.message(Number(id))) ?? null;
  const page = async (channel: string, c: string = cookie) =>
    json<PortalMessagePage>(await e.portalGet(`/api/portal/channels/${e.idOf(channel)}/messages`, c));
  const dax = async () => {
    await e.approvedPersona('dax', 'R4', '411111121');
    return e.portalCookie(testIdentity(PERSONAS.dax.id));
  };
  const overwrite = async (channel: string, userId: string, allow: bigint) => {
    const id = e.idOf(channel);
    const overwrites = (await e.gw.permissionView()).channels.get(id)?.overwrites ?? [];
    await e.gw.setOverwrites(id, [...overwrites, { id: userId, type: 'member', allow, deny: 0n }]);
  };
  return { ...e, sasha, cookie, sendJson, onDiscord, rowOf, page, dax, overwrite, json };
}

describe('send', () => {
  it('answers 201 with a sending message and delivers it through the webhook as "Sasha · portal"', async () => {
    const e = await setup();
    const res = await e.sendJson('elm-chat', { content: 'hello' });
    expect(res.status).toBe(201);
    expect(res.body.message).toMatchObject({ content: 'hello', status: 'sending', viaPortal: true });
    expect(res.body.message.author).toMatchObject({ name: 'Sasha', kind: 'portal' });
    await e.bridge.outbox.idle();
    const [sent] = e.onDiscord('elm-chat');
    expect(sent?.username).toBe('Sasha · portal');
    expect(sent?.payload.content).toBe('hello');
    const page = await e.page('elm-chat');
    expect(page.body.messages.map((m) => [m.content, m.status])).toEqual([['hello', 'sent']]);
  });

  it('refuses what the permissions, the limits and the body do not allow', async () => {
    const e = await setup();
    const denied = await e.sendJson('elm-announcements', { content: 'x' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatchObject({ code: 'forbidden', message: "You can't do this here." });
    const hidden = await e.sendJson('elm-staff', { content: 'x' });
    expect(hidden.status).toBe(403);

    const long = await e.sendJson('elm-chat', { content: 'a'.repeat(2001) });
    expect(long.status).toBe(422);
    expect(long.body.error).toMatchObject({ key: 'chat.tooLong', params: { max: 2000 } });
    expect((await e.sendJson('elm-chat', { content: 'a'.repeat(2000) })).status).toBe(201);

    const empty = await e.sendJson('elm-chat', { content: '  ' });
    expect(empty.status).toBe(422);
    expect(empty.body.error).toMatchObject({ key: 'chat.empty' });

    const uuid = '123e4567-e89b-42d3-a456-426614174000';
    const five = await e.sendJson('elm-chat', { content: 'x', uploadIds: Array(5).fill(uuid) });
    expect(five.status).toBe(400);
    expect(five.body.error?.code).toBe('invalid');
    const gone = await e.sendJson('elm-chat', { content: 'x', uploadIds: [uuid] });
    expect(gone.status).toBe(422);
    expect(gone.body.error?.key).toBe('chat.uploadGone');
    await e.bridge.outbox.idle();
  });

  it('sends an image with the message, and refuses images where the channel does not allow attachments', async () => {
    const e = await setup();
    const upload = await e.bridge.uploads.save(e.sasha.id, pngWithText());
    const res = await e.sendJson('elm-chat', { content: '', uploadIds: [upload.id] });
    expect(res.status).toBe(201);
    await e.bridge.outbox.idle();
    const [sent] = e.onDiscord('elm-chat');
    expect(sent?.attachments).toEqual(['image-1.png']);
    // Without AttachFiles in the channel: 403, and the upload is still the person's.
    const chat = e.idOf('elm-chat');
    const overwrites = (await e.gw.permissionView()).channels.get(chat)?.overwrites ?? [];
    const member = await e.role('member', e.elm.id);
    const own = overwrites.find((o) => o.id === member);
    await e.gw.setOverwrites(chat, [
      ...overwrites.filter((o) => o.id !== member),
      {
        id: member,
        type: 'role',
        allow: (own?.allow ?? 0n) & ~P.AttachFiles,
        deny: (own?.deny ?? 0n) | P.AttachFiles,
      },
    ]);
    const second = await e.bridge.uploads.save(e.sasha.id, pngWithText());
    const denied = await e.sendJson('elm-chat', { content: 'x', uploadIds: [second.id] });
    expect(denied.status).toBe(403);
    expect((await e.sendJson('elm-chat', { content: 'text only' })).status).toBe(201);
    await e.bridge.outbox.idle();
    await e.bridge.uploads.check(e.sasha.id, [second.id]);
  });

  it('allows 1700 characters in a reply and no more', async () => {
    const e = await setup();
    const vik = await e.discordSays('elm-chat', PERSONAS.vik.id, 'a question');
    const target = String((await e.bridge.repo.byDiscordId(vik))?.id);
    const long = await e.sendJson('elm-chat', { content: 'a'.repeat(1701), replyToId: target });
    expect(long.status).toBe(422);
    expect(long.body.error).toMatchObject({ key: 'chat.tooLong', params: { max: 1700 } });
    expect((await e.sendJson('elm-chat', { content: 'a'.repeat(1700), replyToId: target })).status).toBe(201);
    await e.bridge.outbox.idle();
  });

  it('answers 429 to the sixth message in ten seconds', async () => {
    const e = await setup({});
    for (let i = 0; i < 5; i++) expect((await e.sendJson('elm-chat', { content: `m${i}` })).status).toBe(201);
    const sixth = await e.sendJson('elm-chat', { content: 'm5' });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toMatchObject({ code: 'rate_limited', message: 'Slow down a little.' });
    await e.bridge.outbox.idle();
  });

  it('answers 403 silenced to a silenced person and to a timeout of Discord, not to a past one', async () => {
    const e = await setup();
    const until = new Date(e.clock.now.getTime() + HOUR);
    await db.insert(portalSilences).values({ identityId: e.sasha.id, until, reason: 'noise' });
    const silenced = await e.sendJson('elm-chat', { content: 'x' });
    expect(silenced.status).toBe(403);
    expect(silenced.body.error).toMatchObject({
      code: 'silenced',
      params: { time: until.toISOString() },
    });
    expect(silenced.body.error?.message).toMatch(/^You can't write until /);

    const dax = await e.dax();
    const member = e.gw.members.get(PERSONAS.dax.id);
    if (!member) throw new Error('no dax');
    member.timeoutUntil = until;
    const timedOut = await e.sendJson('elm-chat', { content: 'x' }, dax);
    expect(timedOut.status).toBe(403);
    expect(timedOut.body.error).toMatchObject({ code: 'silenced', params: { time: until.toISOString() } });
    // The Administrator is not subject to the timeout; a timeout in the past blocks nobody.
    member.administrator = true;
    expect((await e.sendJson('elm-chat', { content: 'admin' }, dax)).status).toBe(201);
    member.administrator = false;
    member.timeoutUntil = new Date(e.clock.now.getTime() - HOUR);
    expect((await e.sendJson('elm-chat', { content: 'past' }, dax)).status).toBe(201);
    await e.bridge.outbox.idle();
  });

  it('refuses to attach images while a timeout is on, even for the owner of an upload it holds', async () => {
    const e = await setup();
    const dax = await e.dax();
    const member = e.gw.members.get(PERSONAS.dax.id);
    if (member) member.timeoutUntil = new Date(e.clock.now.getTime() + HOUR);
    const upload = await e.bridge.uploads.save(testIdentity(PERSONAS.dax.id), pngWithText());
    const res = await e.sendJson('elm-chat', { content: 'x', uploadIds: [upload.id] }, dax);
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('silenced');
    // Nothing was taken from the person: the upload is still theirs and unused.
    await e.bridge.uploads.check(testIdentity(PERSONAS.dax.id), [upload.id]);
  });

  it('turns the mentions into what Discord understands, with no identity id in it', async () => {
    const e = await setup();
    const mirek = await e.approved('mirek', 'R2', '411111122');
    const olga = await e.approved('olga', 'R2', '411111123', e.oak);
    const dax = await e.dax();
    await e.overwrite('elm-chat', PERSONAS.dax.id, P.MentionEveryone);
    const first = await e.sendJson('elm-chat', {
      content: `hi <portal:${mirek.id}>, <portal:${olga.id}> and <@${PERSONAS.dax.id}>`,
    });
    expect(first.status).toBe(201);
    expect(first.body.message.mentioned).toEqual([mirek.id, testIdentity(PERSONAS.dax.id)]);
    const lone = await e.sendJson('elm-chat', { content: `<portal:${mirek.id}> <portal:${mirek.id}>` });
    expect(lone.status).toBe(201);
    expect((await e.sendJson('elm-chat', { content: '@everyone from sasha' })).status).toBe(201);
    expect((await e.sendJson('elm-chat', { content: '@everyone from dax' }, dax)).status).toBe(201);
    await e.bridge.outbox.idle();
    const sent = e.onDiscord('elm-chat');
    expect(sent[0]?.payload.content).toBe(`hi @Mirek, @Olga and <@${PERSONAS.dax.id}>`);
    expect(sent[0]?.payload.allowedMentions).toMatchObject({ parse: [], users: [PERSONAS.dax.id] });
    expect(sent[1]?.payload.content).toBe('@Mirek @Mirek');
    expect(sent[2]?.payload.allowedMentions?.parse).toEqual([]);
    expect(sent[3]?.payload.allowedMentions?.parse).toEqual(['everyone']);
    for (const m of sent) {
      expect(JSON.stringify([m.payload.content, m.username])).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    }
  });

  it('leaves a token for a person who does not exist as text', async () => {
    const e = await setup();
    const unknown = '123e4567-e89b-42d3-a456-426614174000';
    const res = await e.sendJson('elm-chat', { content: `hi <portal:${unknown}>` });
    expect(res.status).toBe(201);
    expect(res.body.message.mentioned).toEqual([]);
    await e.bridge.outbox.idle();
    expect(e.onDiscord('elm-chat')[0]?.payload.content).toBe('hi <portal:…>');
  });

  it('answers a message of someone else with a quoted line and a replyTo, and refuses a deleted one', async () => {
    const e = await setup();
    const chat = e.idOf('elm-chat');
    const vik = await e.discordSays('elm-chat', PERSONAS.vik.id, 'meet at nine');
    const target = await e.bridge.repo.byDiscordId(vik);
    const res = await e.sendJson('elm-chat', { content: 'ok', replyToId: String(target?.id) });
    expect(res.status).toBe(201);
    expect(res.body.message.replyTo).toMatchObject({
      id: String(target?.id),
      author: 'Vik',
      excerpt: 'meet at nine',
    });
    await e.bridge.outbox.idle();
    expect(e.onDiscord('elm-chat')[0]?.payload.content).toBe(
      `> ↪ Vik: meet at nine\n> https://discord.com/channels/guild-1/${chat}/${vik}\nok`,
    );
    await e.bridge.repo.deleteMessage(target?.id ?? 0);
    const gone = await e.sendJson('elm-chat', { content: 'ok', replyToId: String(target?.id) });
    expect(gone.status).toBe(422);
    expect(gone.body.error?.key).toBe('chat.replyGone');
  });

  it('writes the row only while the person is still an approved member (Delete my data in flight)', async () => {
    const e = await setup();
    const real = e.members.get.bind(e.members);
    let once = true;
    vi.spyOn(e.members, 'get').mockImplementation(async (id) => {
      const member = await real(id);
      if (once) {
        once = false;
        // The request is authenticated; now Delete my data removes the registration.
        await db.delete(members).where(eq(members.identityId, id));
      }
      return member;
    });
    const res = await e.sendJson('elm-chat', { content: 'too late' });
    expect(res.status).toBe(403);
    expect(res.body.error?.message).toBe('Only approved members can do this.');
    expect(await db.select().from(bridgeMessages)).toHaveLength(0);
    expect(e.onDiscord('elm-chat')).toHaveLength(0);
  });

  it('the repository insert alone refuses a person who is not an approved member', async () => {
    const e = await setup();
    const stranger = await e.identities.createPortal();
    const base = {
      channelId: e.idOf('elm-chat'),
      content: 'x',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    };
    await expect(
      e.bridge.repo.insertFromPortal({ ...base, authorIdentityId: stranger, approvedOnly: true }),
    ).rejects.toThrow(NotApprovedError);
    expect(await db.select().from(bridgeMessages)).toHaveLength(0);
    const ok = await e.bridge.repo.insertFromPortal({
      ...base,
      authorIdentityId: e.sasha.id,
      approvedOnly: true,
    });
    expect(ok.status).toBe('sending');
  });
});

describe('edit and delete', () => {
  const sendOne = async (e: Awaited<ReturnType<typeof setup>>, content: string, extra: object = {}) => {
    const res = await e.sendJson('elm-chat', { content, ...extra });
    await e.bridge.outbox.idle();
    return res.body.message;
  };

  it('edits an own message on Discord and in the portal, keeping the quote of a reply', async () => {
    const e = await setup();
    const plain = await sendOne(e, 'first');
    const edited = await e.json<ChatMessageEvent>(
      await e.portalSend('PATCH', `/api/portal/messages/${plain.id}`, { content: 'second' }, e.cookie),
    );
    expect(edited.status).toBe(200);
    expect(edited.body.message).toMatchObject({ content: 'second', status: 'sent' });
    expect(edited.body.message.editedAt).not.toBeNull();
    expect(e.onDiscord('elm-chat')[0]?.payload.content).toBe('second');

    const vik = await e.discordSays('elm-chat', PERSONAS.vik.id, 'question');
    const target = await e.bridge.repo.byDiscordId(vik);
    const answer = await sendOne(e, 'answer', { replyToId: String(target?.id) });
    await e.portalSend('PATCH', `/api/portal/messages/${answer.id}`, { content: 'better answer' }, e.cookie);
    const onDiscord = e.onDiscord('elm-chat')[1]?.payload.content;
    expect(onDiscord).toMatch(/^> ↪ Vik: question\n> https:\/\/discord\.com\/channels\/.*\nbetter answer$/);
    expect((await e.rowOf(answer.id))?.content).toBe('better answer');
  });

  it('keeps the mention of a person without Discord while the edit still carries @nickname, and drops it otherwise', async () => {
    const e = await setup();
    const mirek = await e.approved('mirek', 'R2', '411111122');
    const patch = async (id: string, content: string) =>
      e.json<ChatMessageEvent>(
        await e.portalSend('PATCH', `/api/portal/messages/${id}`, { content }, e.cookie),
      );
    const sent = await sendOne(e, `hi <portal:${mirek.id}>`);
    expect(sent.mentioned).toEqual([mirek.id]);
    expect((await patch(sent.id, 'hello @Mirek')).body.message.mentioned).toEqual([mirek.id]);
    // A longer word that starts with the nickname is not the person.
    expect((await patch(sent.id, 'hello @Mirekk')).body.message.mentioned).toEqual([]);
    const again = await sendOne(e, `hi <portal:${mirek.id}>`);
    expect((await patch(again.id, 'bye')).body.message.mentioned).toEqual([]);
  });

  it('refuses the message of another person or of Discord, and one of a channel the person does not see', async () => {
    const e = await setup();
    const vik = await e.discordSays('elm-chat', PERSONAS.vik.id, 'from discord');
    const vikRow = await e.bridge.repo.byDiscordId(vik);
    const patch = (id: unknown) =>
      e.portalSend('PATCH', `/api/portal/messages/${String(id)}`, { content: 'x' }, e.cookie);
    expect((await patch(vikRow?.id)).status).toBe(403);
    const other = await e.approved('mirek', 'R2', '411111122');
    const theirs = await e.bridge.repo.insertFromPortal({
      channelId: e.idOf('elm-chat'),
      authorIdentityId: other.id,
      content: 'his',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    await e.bridge.repo.markSent(theirs.id, {
      discordMessageId: '900000000000000002',
      attachments: [],
      embeds: [],
    });
    expect((await patch(theirs.id)).status).toBe(403);
    // A row of her own in a channel she cannot see, and one that does not exist: the same answer.
    const hidden = await e.bridge.repo.insertFromPortal({
      channelId: e.idOf('elm-staff'),
      authorIdentityId: e.sasha.id,
      content: 'hidden',
      replyToId: null,
      mentionedIdentityIds: [],
      createdAt: e.clock.now,
    });
    await e.bridge.repo.markSent(hidden.id, {
      discordMessageId: '900000000000000003',
      attachments: [],
      embeds: [],
    });
    const missing = await patch(999_999_999);
    expect(missing.status).toBe(403);
    const forbidden = await patch(hidden.id);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual(await missing.json());
    expect((await e.portalSend('DELETE', `/api/portal/messages/${hidden.id}`, {}, e.cookie)).status).toBe(
      403,
    );
    expect((await e.portalSend('DELETE', `/api/portal/messages/${vikRow?.id}`, {}, e.cookie)).status).toBe(
      403,
    );
    expect(await e.rowOf(String(vikRow?.id))).not.toBeNull();
    expect(await e.rowOf(String(hidden.id))).not.toBeNull();
  });

  it('answers 503 discord_unavailable when Discord does not answer the edit', async () => {
    const e = await setup();
    const sent = await sendOne(e, 'first');
    vi.spyOn(e.gw, 'editWebhookMessage').mockRejectedValue(new Error('no answer'));
    const res = await e.json<{ error: { code: string; message: string } }>(
      await e.portalSend('PATCH', `/api/portal/messages/${sent.id}`, { content: 'second' }, e.cookie),
    );
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({
      code: 'discord_unavailable',
      message: "Discord isn't answering. Try again in a minute.",
    });
    expect((await e.rowOf(sent.id))?.content).toBe('first');
  });

  it('deletes an own message from Discord and the portal', async () => {
    const e = await setup();
    const sent = await sendOne(e, 'bye');
    const res = await e.portalSend('DELETE', `/api/portal/messages/${sent.id}`, {}, e.cookie);
    expect(res.status).toBe(204);
    expect(e.onDiscord('elm-chat')).toHaveLength(0);
    expect(await e.rowOf(sent.id)).toBeNull();
  });

  it('lets a moderator with Manage Messages delete the messages of others, with an audit row each', async () => {
    const e = await setup();
    const dax = await e.dax();
    await e.overwrite('elm-chat', PERSONAS.dax.id, P.ManageMessages);
    const sent = await sendOne(e, 'rude');
    const vik = await e.discordSays('elm-chat', PERSONAS.vik.id, 'also rude');
    const vikRow = await e.bridge.repo.byDiscordId(vik);
    expect((await e.portalSend('DELETE', `/api/portal/messages/${sent.id}`, {}, dax)).status).toBe(204);
    expect((await e.portalSend('DELETE', `/api/portal/messages/${vikRow?.id}`, {}, dax)).status).toBe(204);
    expect(e.gw.messages.has(vik)).toBe(false);
    expect(await e.rowOf(sent.id)).toBeNull();
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'chat.delete'));
    expect(audit.map((a) => a.target).sort()).toEqual(
      [`<portal:${e.sasha.id}>`, `<@${PERSONAS.vik.id}>`].sort(),
    );
    expect(audit[0]?.actorId).toBe(testIdentity(PERSONAS.dax.id));
    expect(audit[0]?.details).toMatchObject({ channel: `<#${e.idOf('elm-chat')}>` });
  });
});

describe('retrying a message that failed', () => {
  it('sends a failed message again, and refuses one that was sent', async () => {
    const e = await setup();
    e.gw.failWebhookTimes = 3;
    const res = await e.sendJson('elm-chat', { content: 'again' });
    await e.bridge.outbox.idle();
    const id = res.body.message.id;
    expect((await e.rowOf(id))?.status).toBe('failed');
    const retried = await e.json<ChatMessageEvent>(
      await e.portalSend('POST', `/api/portal/messages/${id}/retry`, {}, e.cookie),
    );
    expect(retried.status).toBe(200);
    expect(retried.body.message.status).toBe('sending');
    await e.bridge.outbox.idle();
    expect((await e.rowOf(id))?.status).toBe('sent');
    expect(e.onDiscord('elm-chat')[0]?.payload.content).toBe('again');
    const twice = await e.json<{ error: { key: string } }>(
      await e.portalSend('POST', `/api/portal/messages/${id}/retry`, {}, e.cookie),
    );
    expect(twice.status).toBe(422);
    expect(twice.body.error.key).toBe('chat.notFailed');
  });

  it('refuses the failed message of another person or of a channel the person does not see', async () => {
    const e = await setup();
    const other = await e.approved('mirek', 'R2', '411111122');
    const failed = async (channel: string, author: typeof other) => {
      const row = await e.bridge.repo.insertFromPortal({
        channelId: e.idOf(channel),
        authorIdentityId: author.id,
        content: 'x',
        replyToId: null,
        mentionedIdentityIds: [],
        createdAt: e.clock.now,
      });
      await e.bridge.repo.markFailed(row.id);
      return row.id;
    };
    const theirs = await failed('elm-chat', other);
    const hidden = await failed('elm-staff', e.sasha);
    for (const id of [theirs, hidden]) {
      expect((await e.portalSend('POST', `/api/portal/messages/${id}/retry`, {}, e.cookie)).status).toBe(403);
    }
    expect((await e.rowOf(String(theirs)))?.status).toBe('failed');
  });
});

describe('fix round 1', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => String(300000000000000100n + BigInt(i)));

  it('never asks Discord for a member to send or to read a message full of mentions', async () => {
    const e = await setup();
    const text = ids(95)
      .map((id) => `<@${id}>`)
      .join('');
    const before = e.gw.memberReads;
    const res = await e.sendJson('elm-chat', { content: text });
    expect(res.status).toBe(201);
    await e.bridge.outbox.idle();
    expect((await e.page('elm-chat')).status).toBe(200);
    expect(e.gw.memberReads).toBe(before);
  });

  it('pings at most once each of the people a text mentions', async () => {
    const e = await setup();
    await e.dax();
    const dax = `<@${PERSONAS.dax.id}>`;
    const res = await e.sendJson('elm-chat', { content: `${dax} ${dax} ${dax}` });
    expect(res.status).toBe(201);
    await e.bridge.outbox.idle();
    expect(e.onDiscord('elm-chat')[0]?.payload.allowedMentions?.users).toEqual([PERSONAS.dax.id]);
  });

  it('does not count a pending member as mentioned, even in a channel open to everyone', async () => {
    const e = await setup();
    const pending = await portalPerson(db, 'pending');
    await e.members.submitRequest(
      pending.id,
      e.elm.id,
      lookedUp('411111130', { nickname: 'Pending' }),
      e.clock.now,
    );
    // #general is open to @everyone, so a person without roles sees it.
    const general = e.idOf('general');
    const current = (await e.gw.permissionView()).channels.get(general)?.overwrites ?? [];
    const everyone = e.gw.everyoneRoleId;
    await e.gw.setOverwrites(general, [
      ...current.filter((o) => o.id !== everyone),
      { id: everyone, type: 'role', allow: P.ViewChannel | P.ReadMessageHistory | P.SendMessages, deny: 0n },
    ]);
    const mirek = await e.approved('mirek', 'R2', '411111122');
    const res = await e.sendJson('general', { content: `<portal:${pending.id}> <portal:${mirek.id}>` });
    expect(res.status).toBe(201);
    expect(res.body.message.mentioned).toEqual([mirek.id]);
    await e.bridge.outbox.idle();
  });

  it('does not name a channel the reader cannot see', async () => {
    const e = await setup();
    const staff = e.idOf('elm-staff');
    const general = e.idOf('general');
    await e.discordSays('elm-chat', PERSONAS.vik.id, `see <#${staff}> and <#${general}>`);
    const { body } = await e.page('elm-chat');
    expect(body.names.channels).toEqual({ [general]: 'general' });
  });

  it('refuses to send a failed message with images again where attaching is not allowed', async () => {
    const e = await setup();
    const upload = await e.bridge.uploads.save(e.sasha.id, pngWithText());
    e.gw.failWebhookTimes = 3;
    const res = await e.sendJson('elm-chat', { content: 'pic', uploadIds: [upload.id] });
    await e.bridge.outbox.idle();
    const id = res.body.message.id;
    expect((await e.rowOf(id))?.status).toBe('failed');
    const chat = e.idOf('elm-chat');
    const overwrites = (await e.gw.permissionView()).channels.get(chat)?.overwrites ?? [];
    const member = await e.role('member', e.elm.id);
    const own = overwrites.find((o) => o.id === member);
    await e.gw.setOverwrites(chat, [
      ...overwrites.filter((o) => o.id !== member),
      {
        id: member,
        type: 'role',
        allow: (own?.allow ?? 0n) & ~P.AttachFiles,
        deny: (own?.deny ?? 0n) | P.AttachFiles,
      },
    ]);
    const retry = await e.portalSend('POST', `/api/portal/messages/${id}/retry`, {}, e.cookie);
    expect(retry.status).toBe(403);
    expect((await e.rowOf(id))?.status).toBe('failed');
  });

  it('counts edits and retries in the limit, not the refused ones, and tells how long to wait', async () => {
    const e = await setup({ messagesPerTenSeconds: 3 });
    const patch = (id: string, content: string, c = e.cookie) =>
      e.portalSend('PATCH', `/api/portal/messages/${id}`, { content }, c);
    const first = (await e.sendJson('elm-chat', { content: 'one' })).body.message;
    await e.bridge.outbox.idle();
    // Refused for the text: no place is used.
    for (let i = 0; i < 5; i++) {
      expect((await e.sendJson('elm-chat', { content: '  ' })).status).toBe(422);
      expect((await e.sendJson('elm-chat', { content: 'a'.repeat(2001) })).status).toBe(422);
      expect((await patch(first.id, '')).status).toBe(422);
    }
    expect((await patch(first.id, 'two')).status).toBe(200);
    expect((await patch(first.id, 'three')).status).toBe(200);
    const limited = await patch(first.id, 'four');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    // A second session of the same person shares the limit.
    const other = await e.portalCookie(e.sasha.id);
    expect((await e.sendJson('elm-chat', { content: 'again' }, other)).status).toBe(429);
    // The window slides with the clock of the portal.
    e.clock.now = new Date(e.clock.now.getTime() + 11_000);
    expect((await e.sendJson('elm-chat', { content: 'later' }, other)).status).toBe(201);
    await e.bridge.outbox.idle();
  });

  it('answers 404 to every route of the chat when the bot runs without the bridge', async () => {
    const e = await setup({ chat: null });
    const chat = e.idOf('elm-chat');
    const calls: [string, string, unknown][] = [
      ['GET', `/api/portal/channels/${chat}/messages?limit=999`, undefined],
      ['POST', `/api/portal/channels/${chat}/messages`, { nonsense: true }],
      ['PATCH', '/api/portal/messages/1', { nonsense: true }],
      ['DELETE', '/api/portal/messages/1', {}],
      ['POST', '/api/portal/messages/1/retry', {}],
    ];
    for (const [method, path, body] of calls) {
      const res =
        method === 'GET'
          ? await e.portalGet(path, e.cookie)
          : await e.portalSend(method, path, body, e.cookie);
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
  });

  it('refuses a before that is not a number a row can have, and an empty edit', async () => {
    const e = await setup();
    const bad = await e.portalGet(
      `/api/portal/channels/${e.idOf('elm-chat')}/messages?before=${'9'.repeat(18)}`,
      e.cookie,
    );
    expect(bad.status).toBe(400);
    const sent = (await e.sendJson('elm-chat', { content: 'one' })).body.message;
    await e.bridge.outbox.idle();
    const empty = await e.portalSend('PATCH', `/api/portal/messages/${sent.id}`, { content: '' }, e.cookie);
    expect(empty.status).toBe(422);
    expect(((await empty.json()) as { error: { key: string } }).error.key).toBe('chat.empty');
  });

  it('does not let a moderator delete a sending or failed message of someone else, and answers 503 on Discord down', async () => {
    const e = await setup();
    const dax = await e.dax();
    await e.overwrite('elm-chat', PERSONAS.dax.id, P.ManageMessages);
    e.gw.failWebhookTimes = 3;
    const failed = (await e.sendJson('elm-chat', { content: 'oops' })).body.message;
    await e.bridge.outbox.idle();
    expect((await e.rowOf(failed.id))?.status).toBe('failed');
    expect((await e.portalSend('DELETE', `/api/portal/messages/${failed.id}`, {}, dax)).status).toBe(403);
    expect(await e.rowOf(failed.id)).not.toBeNull();
    const sent = (await e.sendJson('elm-chat', { content: 'fine' })).body.message;
    await e.bridge.outbox.idle();
    vi.spyOn(e.gw, 'deleteWebhookMessage').mockRejectedValue(new Error('no answer'));
    const down = await e.portalSend('DELETE', `/api/portal/messages/${sent.id}`, {}, e.cookie);
    expect(down.status).toBe(503);
    expect(((await down.json()) as { error: { code: string } }).error.code).toBe('discord_unavailable');
    expect(await e.rowOf(sent.id)).not.toBeNull();
  });

  it('runs the erasers again after the registration is deleted, and deletes what came in between', async () => {
    const e = await setup();
    const sent = (await e.sendJson('elm-chat', { content: 'before' })).body.message;
    await e.bridge.outbox.idle();
    let late = true;
    // An eraser that registers last: a request on its way writes a row after the eraser of the bridge ran.
    e.membersDeps.userData.onErase('late-writer', async () => {
      if (!late) return;
      late = false;
      await e.bridge.repo.insertFromPortal({
        channelId: e.idOf('elm-chat'),
        authorIdentityId: e.sasha.id,
        content: 'in between',
        replyToId: null,
        mentionedIdentityIds: [],
        createdAt: e.clock.now,
      });
    });
    await e.portalDeps.accounts.unregister(e.sasha.id, e.clock.now);
    expect(late).toBe(false);
    expect(await e.rowOf(sent.id)).toBeNull();
    const rows = await db
      .select()
      .from(bridgeMessages)
      .where(eq(bridgeMessages.authorIdentityId, e.sasha.id));
    expect(rows).toHaveLength(0);
  });
});

describe('the author answered is mentioned', () => {
  const answer = async (
    e: Awaited<ReturnType<typeof setup>>,
    cookie: string,
    to: string,
    content: string,
  ) => {
    const res = await e.sendJson('elm-chat', { content, replyToId: to }, cookie);
    await e.bridge.outbox.idle();
    return res;
  };

  it('puts the author of a portal message in mentioned, counts it for them, and keeps it on edit', async () => {
    const e = await setup();
    const olga = await e.approved('olga', 'R2', '411111130');
    const olgaCookie = await e.portalCookie(olga.id);
    const first = await e.sendJson('elm-chat', { content: 'question' });
    await e.bridge.outbox.idle();
    const reply = await answer(e, olgaCookie, first.body.message.id, 'answer');
    expect(reply.status).toBe(201);
    expect(reply.body.message.mentioned).toEqual([e.sasha.id]);
    expect((await e.rowOf(reply.body.message.id))?.mentionedIdentityIds).toEqual([e.sasha.id]);
    const channels = await e.json<{ channels: { name: string; mentions: number }[] }>(
      await e.portalGet('/api/portal/channels', e.cookie),
    );
    expect(channels.body.channels.find((c) => c.name === 'elm-chat')?.mentions).toBe(1);
    const edited = await e.json<ChatMessageEvent>(
      await e.portalSend(
        'PATCH',
        `/api/portal/messages/${reply.body.message.id}`,
        { content: 'better answer' },
        olgaCookie,
      ),
    );
    expect(edited.body.message.mentioned).toEqual([e.sasha.id]);
  });

  it('does not add the writer when they answer themselves, and does not repeat a person already mentioned', async () => {
    const e = await setup();
    const mine = await e.sendJson('elm-chat', { content: 'one' });
    await e.bridge.outbox.idle();
    const self = await answer(e, e.cookie, mine.body.message.id, 'two');
    expect(self.body.message.mentioned).toEqual([]);
    const olga = await e.approved('olga', 'R2', '411111130');
    const olgaCookie = await e.portalCookie(olga.id);
    const twice = await answer(e, olgaCookie, mine.body.message.id, `hi <portal:${e.sasha.id}>`);
    expect(twice.body.message.mentioned).toEqual([e.sasha.id]);
  });

  it('puts the identity of a person who wrote on Discord in mentioned', async () => {
    const e = await setup();
    await e.approvedPersona('vik', 'R4', '411111121');
    const vik = await e.discordSays('elm-chat', PERSONAS.vik.id, 'from discord');
    const target = await e.bridge.repo.byDiscordId(vik);
    const res = await answer(e, e.cookie, String(target?.id), 'ok');
    expect(res.body.message.mentioned).toEqual([testIdentity(PERSONAS.vik.id)]);
  });
});
