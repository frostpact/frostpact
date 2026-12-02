import { describe, expect, it } from 'vitest';
import {
  MAX_PREFIX,
  allowedMentionsFor,
  messageLink,
  replyPrefix,
  webhookUsername,
} from '../../../src/modules/bridge/payload.ts';

const ZW = '​';
const UUID = '123e4567-e89b-42d3-a456-426614174000';

describe('webhookUsername', () => {
  it('adds the suffix and cleans what Discord refuses', () => {
    expect(webhookUsername('Sasha')).toBe('Sasha · portal');
    expect(webhookUsername('Discord King')).toBe('Disc0rd King · portal');
    expect(webhookUsername('clyde')).toBe('clyd3 · portal');
    expect(webhookUsername('@here #1: x')).toBe('here 1 x · portal');
    expect(webhookUsername('a`b')).toBe('ab · portal');
  });
  it('keeps the whole name within 80 characters, suffix included', () => {
    const name = webhookUsername('x'.repeat(100));
    expect([...name]).toHaveLength(80);
    expect(name.endsWith(' · portal')).toBe(true);
  });
  it('does not leave a Discord or a Clyde that overlaps itself, or one made by taking characters out', () => {
    expect(webhookUsername('discordiscord')).toBe('disc0rdisc0rd · portal');
    expect(webhookUsername('di@scord')).toBe('disc0rd · portal');
    expect(webhookUsername('clydeclyde')).toBe('clyd3clyd3 · portal');
    expect(webhookUsername('CLYDE')).toBe('CLYD3 · portal');
    expect(webhookUsername('dis@cdiscordord')).not.toMatch(/discord/i);
  });
  it('takes a uuid out of the name', () => {
    expect(webhookUsername(`Sasha ${UUID}`)).toBe('Sasha · portal');
    expect(webhookUsername(`${UUID.slice(0, 20)}${UUID}${UUID.slice(20)}`)).toBe('Portal member · portal');
  });
  it('falls back for an empty name', () => {
    expect(webhookUsername('')).toBe('Portal member · portal');
    expect(webhookUsername('   ')).toBe('Portal member · portal');
  });
});

describe('replyPrefix', () => {
  const link = messageLink('1', '2', '3');
  it('quotes without pinging', () => {
    expect(replyPrefix({ authorName: 'Vik', content: 'hello <@200000000000000002> @everyone', link })).toBe(
      `> ↪ Vik: hello <@${ZW}200000000000000002> @${ZW}everyone\n> ${link}\n`,
    );
  });
  it('pings nobody through the name of the author either', () => {
    expect(replyPrefix({ authorName: '@everyone', content: 'x', link })).toContain(`@${ZW}everyone`);
  });
  it('cuts a long text to 80 characters', () => {
    const p = replyPrefix({ authorName: 'Vik', content: 'a'.repeat(200), link });
    expect(p).toContain(`${'a'.repeat(80)}…`);
    expect(p).not.toContain('a'.repeat(81));
  });
  it('stays within MAX_PREFIX in the worst case', () => {
    const p = replyPrefix({
      authorName: 'n'.repeat(32),
      content: '@'.repeat(200),
      link: `https://discord.com/${'x'.repeat(100)}`,
    });
    expect(p.length).toBeLessThanOrEqual(MAX_PREFIX);
  });
});

describe('allowedMentionsFor', () => {
  it('lists the users, never parses users, never roles', () => {
    expect(allowedMentionsFor('hi @everyone', { users: ['1'], mentionEveryone: false })).toEqual({
      parse: [],
      users: ['1'],
      roles: [],
    });
    const m = allowedMentionsFor('hi', { users: ['1'], mentionEveryone: true });
    expect(m.parse).toEqual([]);
    expect(m.parse).not.toContain('users');
  });
  it('allows @everyone only with the permission and the text', () => {
    expect(allowedMentionsFor('hi @everyone', { users: ['1'], mentionEveryone: true }).parse).toEqual([
      'everyone',
    ]);
    expect(allowedMentionsFor('hi @here', { users: [], mentionEveryone: true }).parse).toEqual(['everyone']);
    expect(allowedMentionsFor('hi', { users: [], mentionEveryone: true }).parse).toEqual([]);
  });
  it('takes at most 100 users, once each', () => {
    const users = Array.from({ length: 150 }, (_, i) => String(i));
    expect(allowedMentionsFor('x', { users: [...users, '1'], mentionEveryone: false }).users).toHaveLength(
      100,
    );
  });
  it('never has parse users together with users (Discord answers 400)', () => {
    const m = allowedMentionsFor('@everyone', { users: ['1', '2'], mentionEveryone: true });
    expect(m.parse?.includes('users') && (m.users?.length ?? 0) > 0).toBe(false);
  });
});
