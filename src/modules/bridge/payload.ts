import type { MessageMentionOptions } from 'discord.js';
import { everywhere, UUID } from '../../core/gateway/userIds.ts';

export const MAX_TEXT = 2000;
/** A post of a forum made from the portal: its title (Discord's limit), its text (split into messages), its tags. */
export const MAX_POST_TITLE = 100;
export const MAX_POST_TEXT = 10_000;
export const MAX_POST_TAGS = 5;
/** The reply line takes at most MAX_PREFIX, so a reply stays within the 2000 characters of Discord. */
export const MAX_REPLY_TEXT = 1700;
export const MAX_PREFIX = 300;
export const REPLY_EXCERPT = 80;
const NAME_MAX = 80;
const SUFFIX = ' · portal';
const ZWSP = '​';

const cut = (text: string, max: number) => {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
};

/** The name of the webhook for a message, within the rules of Discord. */
export function webhookUsername(name: string): string {
  let clean = name;
  // Taking one thing out can make another appear (`di@scord`, a uuid cut in two): until nothing changes.
  for (let previous = ''; previous !== clean;) {
    previous = clean;
    clean = clean
      .replaceAll(everywhere(UUID), '')
      .replaceAll(/[@#:`]/g, '')
      .replaceAll(/(?<=disc)o(?=rd)/gi, '0')
      .replaceAll(/(?<=clyd)e/gi, '3')
      .replaceAll(/\s+/g, ' ')
      .trim();
  }
  const base = clean.length > 0 ? clean : 'Portal member';
  return `${[...base]
    .slice(0, NAME_MAX - SUFFIX.length)
    .join('')
    .trimEnd()}${SUFFIX}`;
}

export function messageLink(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

/**
 * The first line of a reply on Discord: a webhook makes no real replies. The quoted text pings
 * nobody (a zero-width space after every @) and stays on one line.
 */
export function replyPrefix(r: { authorName: string; content: string; link: string }): string {
  const name = cut(r.authorName.replaceAll(/\s+/g, ' ').trim(), 32).replaceAll('@', `@${ZWSP}`);
  const text = r.content.replaceAll(/\s+/g, ' ').trim();
  const build = (max: number) => `> ↪ ${name}: ${cut(text, max).replaceAll('@', `@${ZWSP}`)}\n> ${r.link}\n`;
  // Every @ costs two characters once escaped: a quote full of them gives back some of its length to stay in MAX_PREFIX.
  let max = REPLY_EXCERPT;
  let prefix = build(max);
  while (prefix.length > MAX_PREFIX && max > 0) prefix = build(--max);
  return prefix;
}

/** The users the portal converted; @everyone and @here only with MentionEveryone; never roles. */
export function allowedMentionsFor(
  content: string,
  opts: { users: readonly string[]; mentionEveryone: boolean },
): MessageMentionOptions {
  const everyone = opts.mentionEveryone && /@(everyone|here)\b/.test(content);
  // Never `parse: ['users']` next to `users`: Discord answers 400.
  return { parse: everyone ? ['everyone'] : [], users: [...new Set(opts.users)].slice(0, 100), roles: [] };
}
