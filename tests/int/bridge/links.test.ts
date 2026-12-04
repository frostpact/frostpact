import { PermissionFlagsBits as P, SnowflakeUtil } from 'discord.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  auditLog,
  bridgeMessages,
  portalChannelMutes,
  portalChannels,
  portalReads,
} from '../../../src/core/db/schema.ts';
import { ChannelGoneError, MissingPermissionsError } from '../../../src/core/gateway/errors.ts';
import { SecretBoxError } from '../../../src/core/secretBox.ts';
import { UserFacingError } from '../../../src/core/errors.ts';
import { coreStrings } from '../../../src/core/strings.ts';
import { bridgeStrings } from '../../../src/modules/bridge/strings.ts';
import { PERSONAS } from '../helpers/adminEnv.ts';
import { bridgeEnv } from '../helpers/bridgeEnv.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import type { Actor } from '../../../src/core/permissions.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

async function setup(brand?: string) {
  const e = await bridgeEnv(db, brand === undefined ? {} : { brand });
  // Everything the logger is told, as text: the tokens must not be in it.
  const logged: string[] = [];
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
    vi.spyOn(e.logger, level).mockImplementation(((...args: unknown[]) => {
      logged.push(
        JSON.stringify(args, (_k, v: unknown) => (v instanceof Error ? `${v.name}: ${v.message}` : v)),
      );
    }) as never);
  }
  const actorOf = async (persona: keyof typeof PERSONAS): Promise<Actor> => {
    const info = await e.gw.getMember(PERSONAS[persona].id);
    if (!info) throw new Error(`no member ${persona}`);
    return e.actors.fromMember(info);
  };
  const view = await e.gw.permissionView();
  const byType = (type: string) => {
    const c = [...view.channels.values()].find((x) => x.type === type);
    if (!c) throw new Error(`no ${type} channel`);
    return c.id;
  };
  const byName = (name: string) => {
    const c = [...view.channels.values()].find((x) => x.name === name);
    if (!c) throw new Error(`no channel ${name}`);
    return c.id;
  };
  const hooksIn = (channelId: string) => [...e.gw.webhooks.values()].filter((w) => w.channelId === channelId);
  const row = async (channelId: string) => {
    const [r] = await db.select().from(portalChannels).where(eq(portalChannels.channelId, channelId));
    return r;
  };
  /** Neither a token nor its sealed text in the logger, #bot-log or the audit. */
  const expectNoSecrets = async (...secrets: string[]) => {
    const everything = [...logged, ...e.posted, JSON.stringify(await db.select().from(auditLog))].join('\n');
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(8);
      expect(everything).not.toContain(secret);
    }
  };
  /** The token of a webhook of the fake server and the sealed text of the row of the channel. */
  const secretsOf = async (channelId: string) => {
    const stored = await row(channelId);
    return [...hooksIn(channelId).map((w) => w.token), stored?.webhookTokenEnc ?? ''];
  };
  return {
    e,
    logged,
    expectNoSecrets,
    secretsOf,
    actorOf,
    byType,
    byName,
    hooksIn,
    row,
    chat: byName('elm-chat'),
  };
}

describe('ChannelLinks.link', () => {
  it('names the webhook after the installation (BRAND_NAME)', async () => {
    const { e, actorOf, hooksIn, chat } = await setup('Ice & Fire');
    await e.bridge.links.link(await actorOf('root'), chat);
    expect(hooksIn(chat).map((h) => h.name)).toEqual(['Ice & Fire Portal']);
  });

  it('makes a webhook, seals its token, loads the last 100 messages and audits', async () => {
    const { e, logged, actorOf, hooksIn, row, chat } = await setup();
    for (let i = 0; i < 120; i++) e.gw.addChatMessage(chat, PERSONAS.vik.id, `message ${i}`);
    const root = await actorOf('root');

    const result = await e.bridge.links.link(root, chat);

    expect(result).toEqual({ kind: 'linked', loaded: 100, notes: [] });
    const hooks = hooksIn(chat);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]?.name).toBe('Frostpact Portal');
    const stored = await row(chat);
    if (!stored) throw new Error('no row');
    const token = hooks[0]?.token ?? '';
    expect(stored.webhookTokenEnc).not.toBe(token);
    expect(stored.webhookTokenEnc).not.toContain(token);
    expect(e.bridge.vault.open(stored)).toEqual({ id: stored.webhookId, token });
    expect(stored.linkedBy).toBe(root.identityId);
    expect(e.bridge.linked.has(chat)).toBe(true);
    expect(await db.select().from(bridgeMessages)).toHaveLength(100);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.link'));
    expect(audit).toMatchObject({ target: `<#${chat}>`, details: { loaded: 100 } });
    const everything = [JSON.stringify(audit), ...logged, ...e.posted].join('\n');
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(stored.webhookTokenEnc);
  });

  it('keeps the history before the messages that arrive while it loads', async () => {
    const { e, actorOf, chat } = await setup();
    for (let i = 0; i < 3; i++) e.gw.addChatMessage(chat, PERSONAS.vik.id, `old ${i}`);
    // The history takes its time: the live events of the channel arrive meanwhile.
    const latest = e.gw.latestMessages.bind(e.gw);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    e.gw.latestMessages = async (channelId, count) => {
      await gate;
      return latest(channelId, count);
    };
    const linking = e.bridge.links.link(await actorOf('root'), chat);
    await vi.waitFor(() => expect(e.bridge.linked.has(chat)).toBe(true), { interval: 1 });
    const liveId = e.gw.addChatMessage(chat, PERSONAS.vik.id, 'live');
    const live = e.bridge.inbox.created(e.gw.chatOf(liveId));
    release();
    await linking;
    await live;
    const rows = await db.select().from(bridgeMessages).orderBy(bridgeMessages.id);
    expect(rows.map((r) => r.content)).toEqual(['old 0', 'old 1', 'old 2', 'live']);
  });

  it('sets last_message_id at the link, also for an empty channel', async () => {
    const { e, actorOf, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    // Ten seconds before the clock: a clock of the VPS a little ahead of Discord's must not skip messages.
    const empty = (await row(chat))?.lastMessageId;
    expect(empty).not.toBeNull();
    expect(SnowflakeUtil.timestampFrom(empty ?? '0')).toBe(e.clock.now.getTime() - 10_000);

    const other = [...(await e.gw.permissionView()).channels.values()].find((c) => c.name === 'general')?.id;
    if (!other) throw new Error('no general');
    const hi = e.gw.addChatMessage(other, PERSONAS.vik.id, 'hi');
    await e.bridge.links.link(await actorOf('root'), other);
    expect((await row(other))?.lastMessageId).toBe(hi);
  });

  it('recovers after a restart the messages written after the link of an empty channel', async () => {
    const { e, actorOf, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    e.gw.addChatMessage(chat, PERSONAS.vik.id, 'written while the bot was off');
    await e.bridge.inbox.catchUp();
    expect((await db.select().from(bridgeMessages)).map((r) => r.content)).toEqual([
      'written while the bot was off',
    ]);
  });

  it('refuses a person who is not an Admin', async () => {
    const { e, actorOf, hooksIn, chat } = await setup();
    await expect(e.bridge.links.link(await actorOf('vik'), chat)).rejects.toThrow(coreStrings.noPermission);
    expect(hooksIn(chat)).toHaveLength(0);
  });

  it('refuses a channel where the bot cannot manage webhooks, without a webhook', async () => {
    const { e, actorOf, hooksIn, chat } = await setup();
    const view = await e.gw.permissionView();
    const channel = view.channels.get(chat);
    if (!channel) throw new Error('no chat');
    await e.gw.setOverwrites(chat, [
      ...channel.overwrites,
      { id: 'bot-role', type: 'role', allow: 0n, deny: P.ManageWebhooks },
    ]);
    const err = await e.bridge.links.link(await actorOf('root'), chat).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as Error).message).toBe('The bot needs Manage Webhooks in this channel.');
    expect(hooksIn(chat)).toHaveLength(0);
    expect(await db.select().from(portalChannels)).toHaveLength(0);
  });

  it('refuses voice channels and categories, and #suggestions with its own text; takes announcement channels', async () => {
    const { e, actorOf, byType, byName, chat } = await setup();
    const root = await actorOf('root');
    for (const id of [byType('voice'), byType('category')]) {
      await expect(e.bridge.links.link(root, id)).rejects.toThrow(bridgeStrings.notTextChannel);
    }
    await expect(e.bridge.links.link(root, byName('suggestions'))).rejects.toThrow(
      bridgeStrings.suggestionsForum,
    );
    expect(await db.select().from(portalChannels)).toHaveLength(0);
    e.gw.announcements.add(chat);
    expect((await e.bridge.links.link(root, chat)).kind).toBe('linked');
  });

  it('refuses a channel that does not exist', async () => {
    const { e, actorOf } = await setup();
    await expect(e.bridge.links.link(await actorOf('root'), '999')).rejects.toThrow('Channel not found.');
  });

  it('answers already for the same channel twice, with one webhook', async () => {
    const { e, actorOf, hooksIn, chat } = await setup();
    const root = await actorOf('root');
    await e.bridge.links.link(root, chat);
    expect(await e.bridge.links.link(root, chat)).toEqual({ kind: 'already' });
    expect(hooksIn(chat)).toHaveLength(1);
  });

  it('answers already and drops the second webhook when two Admins link at once', async () => {
    const { e, actorOf, hooksIn, chat } = await setup();
    const root = await actorOf('root');
    const create = vi.spyOn(e.gw, 'createWebhook');
    const results = await Promise.all([e.bridge.links.link(root, chat), e.bridge.links.link(root, chat)]);
    expect(results.map((r) => r.kind).sort()).toEqual(['already', 'linked']);
    // Both made a webhook, the loser deleted its own.
    expect(create).toHaveBeenCalledTimes(2);
    expect(hooksIn(chat)).toHaveLength(1);
  });

  it('explains that Discord has no webhooks left', async () => {
    const { e, actorOf, chat } = await setup();
    for (let i = 0; i < 15; i++) await e.gw.createWebhook(chat, 'other', null);
    await expect(e.bridge.links.link(await actorOf('root'), chat)).rejects.toThrow(
      'Discord has no webhooks left here (15 per channel, 1000 per server): delete some on Discord, then try again.',
    );
    expect(await db.select().from(portalChannels)).toHaveLength(0);
  });

  it('links with a note when the recent messages cannot be loaded', async () => {
    const { e, actorOf, expectNoSecrets, secretsOf, chat } = await setup();
    e.gw.failOn = 'latestMessages';
    const result = await e.bridge.links.link(await actorOf('root'), chat);
    await expectNoSecrets(...(await secretsOf(chat)));
    expect(result).toEqual({
      kind: 'linked',
      loaded: 0,
      notes: [bridgeStrings.loadFailed],
    });
    expect(result.kind === 'linked' && result.notes[0]).toMatch(/^The recent messages could not be loaded/);
    expect(e.bridge.linked.has(chat)).toBe(true);
  });

  it('reports a webhook it could not delete after losing the race, by id and without the token', async () => {
    const { e, actorOf, expectNoSecrets, logged, hooksIn, chat } = await setup();
    const root = await actorOf('root');
    e.gw.failOn = 'deleteWebhook';
    await Promise.all([e.bridge.links.link(root, chat), e.bridge.links.link(root, chat)]);
    // The loser's webhook stays on Discord: two, one of them not in the portal.
    const hooks = hooksIn(chat);
    expect(hooks).toHaveLength(2);
    const stored = (await db.select().from(portalChannels))[0];
    const orphan = [...e.gw.webhooks].find(([id]) => id !== stored?.webhookId);
    if (!orphan) throw new Error('no orphan');
    expect(e.posted).toContain(bridgeStrings.webhookLeft('Frostpact', chat, orphan[0]));
    expect(logged.some((l) => l.includes(orphan[0]))).toBe(true);
    await expectNoSecrets(orphan[1].token, stored?.webhookTokenEnc ?? '');
  });

  it('reports the webhook it could not delete when the row cannot be written', async () => {
    const { e, actorOf, expectNoSecrets, logged, hooksIn, chat } = await setup();
    vi.spyOn(e.bridge.repo, 'insertChannel').mockRejectedValueOnce(new Error('db down'));
    e.gw.failOn = 'deleteWebhook';
    await expect(e.bridge.links.link(await actorOf('root'), chat)).rejects.toThrow('db down');
    const entry = [...e.gw.webhooks][0];
    if (!entry) throw new Error('no webhook');
    const [id, hook] = entry;
    expect(hooksIn(chat)).toHaveLength(1);
    expect(e.posted).toContain(bridgeStrings.webhookLeft('Frostpact', chat, id));
    expect(logged.some((l) => l.includes(id))).toBe(true);
    await expectNoSecrets(hook.token);
  });

  it('says the channel was not found when it disappears between the view and the webhook', async () => {
    const { e, actorOf, chat } = await setup();
    vi.spyOn(e.gw, 'createWebhook').mockRejectedValueOnce(new ChannelGoneError(chat));
    await expect(e.bridge.links.link(await actorOf('root'), chat)).rejects.toThrow('Channel not found.');
    expect(await db.select().from(portalChannels)).toHaveLength(0);
  });

  it('says the bot needs Manage Webhooks when Discord refuses with Missing Permissions', async () => {
    const { e, actorOf, chat } = await setup();
    vi.spyOn(e.gw, 'createWebhook').mockRejectedValueOnce(new MissingPermissionsError(chat));
    await expect(e.bridge.links.link(await actorOf('root'), chat)).rejects.toThrow(
      'The bot needs Manage Webhooks in this channel.',
    );
  });
});

describe('ChannelLinks.unlink', () => {
  it('deletes the webhook and everything saved, and audits', async () => {
    const { e, actorOf, hooksIn, row, chat } = await setup();
    const root = await actorOf('root');
    e.gw.addChatMessage(chat, PERSONAS.vik.id, 'hi');
    await e.bridge.links.link(root, chat);
    const [saved] = await db.select().from(bridgeMessages);
    if (!saved) throw new Error('no message');
    await db
      .insert(portalReads)
      .values({ identityId: root.identityId, channelId: chat, lastReadId: saved.id });
    await db.insert(portalChannelMutes).values({ identityId: root.identityId, channelId: chat });

    const result = await e.bridge.links.unlink(root, chat);

    expect(result).toEqual({ unlinked: true, notes: [] });
    expect(hooksIn(chat)).toHaveLength(0);
    expect(await row(chat)).toBeUndefined();
    expect(await db.select().from(bridgeMessages)).toHaveLength(0);
    expect(await db.select().from(portalReads)).toHaveLength(0);
    expect(await db.select().from(portalChannelMutes)).toHaveLength(0);
    expect(e.bridge.linked.has(chat)).toBe(false);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.unlink'));
    expect(audit).toMatchObject({ target: `<#${chat}>`, details: { webhookDeleted: true } });
  });

  it('is not an error when the webhook was deleted by hand', async () => {
    const { e, actorOf, row, chat } = await setup();
    const root = await actorOf('root');
    await e.bridge.links.link(root, chat);
    e.gw.webhooks.clear();
    expect(await e.bridge.links.unlink(root, chat)).toEqual({ unlinked: true, notes: [] });
    expect(await row(chat)).toBeUndefined();
  });

  it('unlinks with a note when the webhook cannot be deleted', async () => {
    const { e, actorOf, row, expectNoSecrets, secretsOf, logged, chat } = await setup();
    const root = await actorOf('root');
    await e.bridge.links.link(root, chat);
    const secrets = await secretsOf(chat);
    const webhookId = (await row(chat))?.webhookId ?? '';
    e.gw.failOn = 'deleteWebhook';
    expect(await e.bridge.links.unlink(root, chat)).toEqual({
      unlinked: true,
      notes: [bridgeStrings.webhookNotDeleted('Frostpact')],
    });
    expect(await row(chat)).toBeUndefined();
    await expectNoSecrets(...secrets);
    // The webhook left on Discord is reported by id, in the log and in #bot-log.
    expect(logged.some((l) => l.includes('could not delete a webhook') && l.includes(webhookId))).toBe(true);
    expect(e.posted).toContain(bridgeStrings.webhookLeft('Frostpact', chat, webhookId));
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.unlink'));
    expect(audit).toMatchObject({ details: { webhookDeleted: false } });
  });

  it('says nothing was unlinked for a channel that is not linked, and refuses a non-Admin', async () => {
    const { e, actorOf, chat } = await setup();
    expect(await e.bridge.links.unlink(await actorOf('root'), chat)).toEqual({ unlinked: false, notes: [] });
    await expect(e.bridge.links.unlink(await actorOf('vik'), chat)).rejects.toThrow(coreStrings.noPermission);
  });
});

describe('ChannelLinks.recreateWebhook and dropDeleted', () => {
  it('makes a new webhook, updates the row, deletes the old one and tells #bot-log', async () => {
    const { e, actorOf, hooksIn, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    const before = await row(chat);
    if (!before) throw new Error('no row');
    e.posted.length = 0;

    const hook = await e.bridge.links.recreateWebhook(chat);

    const after = await row(chat);
    expect(after?.webhookId).toBe(hook.id);
    expect(after?.webhookId).not.toBe(before.webhookId);
    expect(e.bridge.vault.open(after ?? before)).toEqual(hook);
    expect(hooksIn(chat).map((w) => w.token)).toEqual([hook.token]);
    expect(e.posted).toContain(bridgeStrings.webhookRecreated(chat));
    // The sealed text of the old webhook is not valid for the new row only by luck: it is another seal.
    expect(after?.webhookTokenEnc).not.toBe(before.webhookTokenEnc);
  });

  it('cannot open a token sealed with another key', async () => {
    const { e, actorOf, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    const stored = await row(chat);
    if (!stored) throw new Error('no row');
    const other = new (await import('../../../src/modules/bridge/vault.ts')).WebhookVault(
      Buffer.alloc(32, 7),
    );
    expect(() => other.open(stored)).toThrow(SecretBoxError);
  });

  it('drops a channel deleted on Discord: row, set, #bot-log and the audit of the system', async () => {
    const { e, actorOf, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    e.posted.length = 0;

    await e.bridge.links.dropDeleted(chat);

    expect(await row(chat)).toBeUndefined();
    expect(e.bridge.linked.has(chat)).toBe(false);
    expect(e.posted).toEqual([
      `⚠️ A channel of the portal was deleted on Discord (${chat}): it is no longer in the portal.`,
    ]);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, 'portal.channel.unlink'));
    expect(audit).toMatchObject({ actorId: null, target: `<#${chat}>`, details: { reason: 'deleted' } });
  });

  /** createWebhook held until `release()`: the other calls of the test happen while it is in flight. */
  function holdCreateWebhook(e: Awaited<ReturnType<typeof setup>>['e']) {
    const real = e.gw.createWebhook.bind(e.gw);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const spy = vi.spyOn(e.gw, 'createWebhook').mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    return { spy, release, real };
  }

  it('makes one webhook when two recreations run at once', async () => {
    const { e, actorOf, hooksIn, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    const create = vi.spyOn(e.gw, 'createWebhook');
    const [a, b] = await Promise.all([
      e.bridge.links.recreateWebhook(chat),
      e.bridge.links.recreateWebhook(chat),
    ]);
    expect(a).toEqual(b);
    expect(create).toHaveBeenCalledTimes(1);
    expect(hooksIn(chat).map((w) => w.token)).toEqual([a.token]);
    expect((await row(chat))?.webhookId).toBe(a.id);
  });

  it('deletes its new webhook and answers with the row when another process recreated first', async () => {
    const { e, actorOf, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    const old = (await row(chat))?.webhookId ?? '';
    const { spy, release, real } = holdCreateWebhook(e);
    const recreating = e.bridge.links.recreateWebhook(chat);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { interval: 1 });
    // Another process: a new webhook in the row while ours is being made.
    const other = await real(chat, 'Test Portal', null);
    expect(await e.bridge.repo.setWebhook(chat, other.id, e.bridge.vault.seal(chat, other.token), old)).toBe(
      true,
    );
    release();
    expect(await recreating).toEqual(other);
    expect((await row(chat))?.webhookId).toBe(other.id);
    // Ours is gone; the old one is for the process that swapped the row.
    expect([...e.gw.webhooks.keys()].sort()).toEqual([old, other.id].sort());
  });

  it('leaves no webhook behind when the channel is unlinked during a recreation', async () => {
    const { e, actorOf, hooksIn, chat } = await setup();
    const root = await actorOf('root');
    await e.bridge.links.link(root, chat);
    const { spy, release } = holdCreateWebhook(e);
    const recreating = e.bridge.links.recreateWebhook(chat);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { interval: 1 });
    await e.bridge.links.unlink(root, chat);
    release();
    await expect(recreating).rejects.toThrow('is not in the portal');
    expect(hooksIn(chat)).toHaveLength(0);
  });

  it('reports the old webhook it could not delete, without the token', async () => {
    const { e, actorOf, expectNoSecrets, secretsOf, logged, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    const old = (await row(chat))?.webhookId ?? '';
    const before = await secretsOf(chat);
    e.gw.failOn = 'deleteWebhook';
    const hook = await e.bridge.links.recreateWebhook(chat);
    await vi.waitFor(() => expect(e.posted).toContain(bridgeStrings.webhookLeft('Frostpact', chat, old)));
    expect(logged.some((l) => l.includes(old))).toBe(true);
    await expectNoSecrets(...before, hook.token, (await row(chat))?.webhookTokenEnc ?? '');
  });

  it('drops at the start the channels deleted on Discord while the bot was off', async () => {
    const { e, actorOf, row, byName, chat } = await setup();
    const root = await actorOf('root');
    const general = byName('general');
    await e.bridge.links.link(root, chat);
    await e.bridge.links.link(root, general);
    e.gw.channels.delete(chat);
    e.posted.length = 0;
    expect(await e.bridge.links.dropMissing()).toEqual([chat]);
    expect(await row(chat)).toBeUndefined();
    expect(await row(general)).toBeDefined();
    expect(e.bridge.linked.has(chat)).toBe(false);
    expect(e.posted).toContain(bridgeStrings.channelDeleted(chat));
  });

  it('drops nothing, and warns, when the server has no channels in the cache', async () => {
    const { e, actorOf, logged, row, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    e.gw.channels.clear();
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    expect(await row(chat)).toBeDefined();
    expect(e.bridge.linked.has(chat)).toBe(true);
    expect(logged.some((l) => l.includes('no channels in the cache'))).toBe(true);
  });

  it('drops nothing, and warns, when more than half of the linked channels are missing', async () => {
    const { e, actorOf, logged, row, byName, chat } = await setup();
    const root = await actorOf('root');
    const general = byName('general');
    await e.bridge.links.link(root, chat);
    await e.bridge.links.link(root, general);
    e.gw.channels.delete(chat);
    e.gw.channels.delete(general);
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    expect(await row(chat)).toBeDefined();
    expect(await row(general)).toBeDefined();
    expect(logged.some((l) => l.includes('more than half'))).toBe(true);
  });

  it('tells #bot-log that it checked nothing when the server has no channels in the cache', async () => {
    const { e, actorOf, chat } = await setup();
    await e.bridge.links.link(await actorOf('root'), chat);
    e.gw.channels.clear();
    e.posted.length = 0;
    const all = vi.spyOn(e.bridge.repo, 'allChannels');
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    expect(e.posted).toEqual([bridgeStrings.dropMissingNoCache]);
    // Without a view nothing can be decided: the rows are not even read.
    expect(all).not.toHaveBeenCalled();
  });

  it('tells #bot-log that it dropped nothing when more than half of the channels are missing', async () => {
    const { e, actorOf, byName, chat } = await setup();
    const root = await actorOf('root');
    const general = byName('general');
    await e.bridge.links.link(root, chat);
    await e.bridge.links.link(root, general);
    e.gw.channels.delete(chat);
    e.gw.channels.delete(general);
    e.posted.length = 0;
    expect(await e.bridge.links.dropMissing()).toEqual([]);
    expect(e.posted).toEqual([bridgeStrings.dropMissingTooMany(2, 2)]);
  });

  it('keeps the error of the caller when the note in #bot-log fails too', async () => {
    const { e, actorOf, chat } = await setup();
    vi.spyOn(e.bridge.repo, 'insertChannel').mockRejectedValueOnce(new Error('db down'));
    e.gw.failOn = 'deleteWebhook';
    vi.spyOn(e.bridge.deps.audit, 'notify').mockRejectedValueOnce(new Error('bot-log down'));
    await expect(e.bridge.links.link(await actorOf('root'), chat)).rejects.toThrow('db down');
  });
});
