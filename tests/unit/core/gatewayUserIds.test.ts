import { EmbedBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  assertDiscordUserId,
  assertNoIdentityInWebhook,
  assertNoIdentityMentions,
  guardPayload,
  neutralizeIdentityTokens,
} from '../../../src/core/gateway/userIds.ts';
import { FakeGateway } from '../../fakes/fakeGateway.ts';
import { testIdentity } from '../../helpers/people.ts';

describe('gateway user ids', () => {
  it('lets snowflakes and test names through and stops identity ids', () => {
    expect(() => assertDiscordUserId('100000000000000001', 'getMember')).not.toThrow();
    expect(() => assertDiscordUserId('u1', 'getMember')).not.toThrow();
    expect(() => assertDiscordUserId(testIdentity('u1'), 'getMember')).toThrow(
      'getMember: got an identity id instead of a Discord user id',
    );
  });

  it('stops a mention or a ping of an identity id', () => {
    const id = testIdentity('u1');
    expect(() => assertNoIdentityMentions({ content: `hi <@${id}>` }, 'sendMessage')).toThrow('sendMessage');
    expect(() => assertNoIdentityMentions({ allowedMentions: { users: [id] } }, 'sendMessage')).toThrow();
    expect(() =>
      assertNoIdentityMentions({ content: 'hi <@100000000000000001>' }, 'sendMessage'),
    ).not.toThrow();
  });

  it('stops a member overwrite of an identity id on the fake gateway', async () => {
    const gw = new FakeGateway();
    const overwrite = { id: testIdentity('u1'), type: 'member' as const, allow: 1n, deny: 0n };
    await expect(gw.createCategory('c', [overwrite])).rejects.toThrow('createCategory');
    const category = await gw.createCategory('c', []);
    await expect(gw.setOverwrites(category, [overwrite])).rejects.toThrow('setOverwrites');
    await expect(
      gw.createChannel({ name: 'x', type: 'text', parentId: category, overwrites: [overwrite] }),
    ).rejects.toThrow('createChannel');
  });
});

describe('assertNoIdentityInWebhook', () => {
  const id = testIdentity('u1');
  const ok = { content: 'hi @Sasha', username: 'Sasha · portal', allowedMentions: { users: [] } };

  it('stops an identity id in the text, in a portal token, in the name and among the users to ping', () => {
    expect(() => assertNoIdentityInWebhook({ ...ok, content: `hi <@${id}>` }, 'executeWebhook')).toThrow(
      'executeWebhook',
    );
    expect(() =>
      assertNoIdentityInWebhook({ ...ok, content: `hi <portal:${id}>` }, 'executeWebhook'),
    ).toThrow('portal token');
    expect(() => assertNoIdentityInWebhook({ ...ok, username: `${id} · portal` }, 'executeWebhook')).toThrow(
      'name of the webhook',
    );
    expect(() =>
      assertNoIdentityInWebhook({ ...ok, allowedMentions: { users: [id] } }, 'executeWebhook'),
    ).toThrow('executeWebhook');
  });

  it('stops an identity id in a file name, a role mention, the roles to ping and the name of a new webhook', () => {
    const files = [{ name: `${id}.png`, data: new Uint8Array() }];
    expect(() => assertNoIdentityInWebhook({ ...ok, files }, 'executeWebhook')).toThrow('file');
    expect(() => assertNoIdentityInWebhook({ ...ok, content: `hi <@&${id}>` }, 'executeWebhook')).toThrow(
      'executeWebhook',
    );
    expect(() =>
      assertNoIdentityInWebhook({ ...ok, allowedMentions: { roles: [id] } }, 'executeWebhook'),
    ).toThrow('executeWebhook');
    expect(() => assertNoIdentityInWebhook({ username: `${id}` }, 'createWebhook')).toThrow();
    expect(() => assertNoIdentityInWebhook({ ...ok, files: [{ name: 'a.png' }] }, 'x')).not.toThrow();
  });

  it('lets a nickname, a Discord mention and a normal name through', () => {
    expect(() => assertNoIdentityInWebhook(ok, 'executeWebhook')).not.toThrow();
    expect(() =>
      assertNoIdentityInWebhook({ ...ok, content: 'hi <@300000000000000001>' }, 'executeWebhook'),
    ).not.toThrow();
    expect(() => assertNoIdentityInWebhook({ content: 'edited' }, 'editWebhookMessage')).not.toThrow();
  });
});

describe('guardPayload', () => {
  const id = testIdentity('u1');
  const none = { parse: [] as [] };

  it('masks a portal token in the text and in every text of an embed, and keeps a Discord mention', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTimestamp(at)
      .setTitle(`t <portal:${id}>`)
      .setDescription(`d <portal:${id.toUpperCase()}>`)
      .addFields({ name: `n <portal:${id}>`, value: `v <portal:${id}>` })
      .setFooter({ text: `f <portal:${id}>` })
      .setAuthor({ name: `a <portal:${id}>` });
    const safe = guardPayload(
      { content: `hi <portal:${id}> and <@100000000000000001>`, embeds: [embed], allowedMentions: none },
      'sendMessage',
    );
    expect(safe.content).toBe('hi <portal:…> and <@100000000000000001>');
    // A role mention of an identity never throws: it loses its uuid, in a channel message too.
    expect(guardPayload({ content: `role <@&${id}>`, allowedMentions: none }, 'sendMessage').content).toBe(
      'role <@&…>',
    );
    expect(safe.embeds?.[0]?.toJSON()).toMatchObject({
      title: 't <portal:…>',
      description: 'd <portal:…>',
      fields: [{ name: 'n <portal:…>', value: 'v <portal:…>' }],
      footer: { text: 'f <portal:…>' },
      author: { name: 'a <portal:…>' },
      // The rebuilt embed keeps what is not text.
      color: 0x5865f2,
      timestamp: at.toISOString(),
    });
  });

  it('neutralizes a mention of an identity in an embed, typed in a free field, and still stops one in the text', () => {
    const embed = new EmbedBuilder()
      .setDescription(`see <@${id}> please, <@!${id.toUpperCase()}> too`)
      .addFields({ name: 'Reported user', value: '<@100000000000000001>' })
      .setFooter({ text: `by <@${id}>` });
    const safe = guardPayload({ embeds: [embed], allowedMentions: none }, 'editMessage');
    expect(safe.embeds?.[0]?.toJSON()).toMatchObject({
      description: 'see <@…> please, <@…> too',
      fields: [{ name: 'Reported user', value: '<@100000000000000001>' }],
      footer: { text: 'by <@…>' },
    });
    expect(() =>
      guardPayload({ content: `by <@${id}>`, embeds: [embed], allowedMentions: none }, 'editMessage'),
    ).toThrow('editMessage');
    expect(() =>
      guardPayload({ content: 'hi', allowedMentions: { parse: [], users: [id] } }, 'sendMessage'),
    ).toThrow('sendMessage');
  });

  it('neutralizes every token of an identity in a typed text (a DM, a forum post), and still stops a uuid to ping', () => {
    const safe = guardPayload(
      { content: `see <@${id}> please, <@&${id}> and <portal:${id}>`, allowedMentions: none },
      'sendDm',
      'typed',
    );
    expect(safe.content).toBe('see <@…> please, <@&…> and <portal:…>');
    expect(() =>
      guardPayload({ content: 'hi', allowedMentions: { parse: [], users: [id] } }, 'sendDm', 'typed'),
    ).toThrow('sendDm');
  });

  it('leaves a payload with nothing of an identity as it is', () => {
    const embed = new EmbedBuilder().setDescription('by <@100000000000000001>');
    const payload = { content: 'hi', embeds: [embed], allowedMentions: none };
    const safe = guardPayload(payload, 'sendMessage');
    expect(safe.content).toBe('hi');
    expect(safe.embeds?.[0]).toBe(embed);
  });
});

describe('the fake gateway guards a DM and a forum post as the real one', () => {
  const id = testIdentity('u1');
  const none = { parse: [] as [] };

  it('neutralizes a typed <@uuid> in a DM and stops a uuid to ping, and masks a portal token in a message and a post', async () => {
    const gw = new FakeGateway();
    gw.addMember('100000000000000001');
    await gw.sendDm('100000000000000001', { content: `hi <portal:${id}>`, allowedMentions: none });
    expect(gw.dms[0]?.payload.content).toBe('hi <portal:…>');
    await gw.sendDm('100000000000000001', { content: `see <@${id}> please`, allowedMentions: none });
    expect(gw.dms[1]?.payload.content).toBe('see <@…> please');
    await expect(
      gw.sendDm('100000000000000001', { content: 'hi', allowedMentions: { parse: [], users: [id] } }),
    ).rejects.toThrow('sendDm');
    const category = await gw.createCategory('c', []);
    const text = await gw.createChannel({ name: 'chat', type: 'text', parentId: category });
    const sent = await gw.sendMessage(text, { content: `by <portal:${id}>`, allowedMentions: none });
    expect(gw.messages.get(sent)?.payload.content).toBe('by <portal:…>');
    const forum = await gw.createChannel({ name: 'ideas', type: 'forum', parentId: category });
    const post = await gw.createPost(forum, {
      name: `Idea of <portal:${id}>`,
      message: {
        content: `by <portal:${id}>`,
        embeds: [new EmbedBuilder().setDescription(`see <@${id}> please`)],
        allowedMentions: none,
      },
      tagIds: [],
    });
    expect(gw.posts.get(post)?.name).toBe('Idea of <portal:…>');
    expect(gw.messages.get(post)?.payload.content).toBe('by <portal:…>');
    expect(gw.messages.get(post)?.payload.embeds?.[0]?.toJSON().description).toBe('see <@…> please');
    const typed = await gw.createPost(forum, {
      name: `Idea <@${id}> <@&${id}>`,
      message: { content: `see <@${id}> please`, allowedMentions: none },
      tagIds: [],
    });
    expect(gw.posts.get(typed)?.name).toBe('Idea <@…> <@&…>');
    expect(gw.messages.get(typed)?.payload.content).toBe('see <@…> please');
  });
});

describe('neutralizeIdentityTokens', () => {
  const UUID = '123e4567-e89b-42d3-a456-426614174000';

  it('masks the uuid of what the person typed by hand, so the guard accepts it', () => {
    const typed = `a <portal:${UUID}> b <@${UUID}> c <@!${UUID}> d <@&${UUID}> e`;
    const out = neutralizeIdentityTokens(typed);
    expect(out).toBe('a <portal:…> b <@…> c <@…> d <@&…> e');
    expect(out).not.toContain(UUID);
    expect(() => assertNoIdentityInWebhook({ content: out, username: 'x' }, 'test')).not.toThrow();
  });

  it('leaves normal text and Discord mentions alone', () => {
    const text = 'hi <@200000000000000002> <@&300000000000000001> <#1> a-b';
    expect(neutralizeIdentityTokens(text)).toBe(text);
  });
});
