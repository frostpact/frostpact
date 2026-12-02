import { EmbedBuilder, type APIEmbed } from 'discord.js';
import { isIdentityId } from '../identity/types.ts';
import type { MessagePayloadLike } from './types.ts';

/** A guard refused a payload: an identity of the portal was about to reach Discord. A new attempt cannot change that. */
export class IdentityLeakError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityLeakError';
  }
}

/** A user id that goes to Discord. An identity id here is a bug: the person was not resolved to a snowflake. */
export function assertDiscordUserId(id: string, where: string): void {
  if (isIdentityId(id))
    throw new IdentityLeakError(`${where}: got an identity id instead of a Discord user id`);
}

export const IDENTITY_MENTION = /<@!?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}>/i;

/** The same for a message: no `<@uuid>` in the text and no uuid among the users to ping. */
export function assertNoIdentityMentions(
  payload: { content?: string | null; allowedMentions?: { users?: readonly string[] } },
  where: string,
): void {
  if (payload.content && IDENTITY_MENTION.test(payload.content)) {
    throw new IdentityLeakError(`${where}: an identity id is mentioned instead of a Discord user`);
  }
  for (const id of payload.allowedMentions?.users ?? []) assertDiscordUserId(id, where);
}

export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
export const ROLE_UUID_MENTION = /<@&[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}>/i;
export const PORTAL_MENTION = /<portal:[0-9a-f-]{36}>/i;

/**
 * A message of the webhook of the portal: no identity in the text (neither `<@uuid>` nor a portal
 * token, which the portal turns into `@nickname` first), in the name of the webhook or among the users to ping.
 */
export function assertNoIdentityInWebhook(
  payload: {
    content?: string | null;
    username?: string;
    files?: readonly { name: string }[];
    allowedMentions?: { users?: readonly string[]; roles?: readonly string[] };
  },
  where: string,
): void {
  assertNoIdentityMentions(payload, where);
  if (payload.content && ROLE_UUID_MENTION.test(payload.content)) {
    throw new IdentityLeakError(`${where}: an identity id is mentioned as a role`);
  }
  for (const id of payload.allowedMentions?.roles ?? []) {
    if (UUID.test(id)) throw new IdentityLeakError(`${where}: an identity id is among the roles to ping`);
  }
  for (const f of payload.files ?? []) {
    if (UUID.test(f.name)) throw new IdentityLeakError(`${where}: an identity id is in the name of a file`);
  }
  if (payload.content && PORTAL_MENTION.test(payload.content)) {
    throw new IdentityLeakError(`${where}: a portal token is in the text`);
  }
  if (payload.username && UUID.test(payload.username)) {
    throw new IdentityLeakError(`${where}: an identity id is in the name of the webhook`);
  }
}

/** A pattern of this file for replace: every match (they have no g flag, for test()). */
export const everywhere = (re: RegExp) => new RegExp(re.source, 'gi');

/**
 * A `<portal:uuid>`, `<@uuid>` or `<@&uuid>` a person typed by hand never reaches Discord with its uuid (the guards would
 * fail the message, and the id would show): the uuid becomes `…`. The tokens the portal itself converts are already
 * `@nickname` by then.
 */
export function neutralizeIdentityTokens(text: string): string {
  return text
    .replaceAll(everywhere(ROLE_UUID_MENTION), '<@&…>')
    .replaceAll(everywhere(IDENTITY_MENTION), '<@…>')
    .replaceAll(everywhere(PORTAL_MENTION), '<portal:…>');
}

/**
 * How the text of a payload treats a `<@uuid>`. `strict`, a message in a channel: it is a person never resolved to a
 * snowflake, and it throws. `typed`, a DM or the first message of a forum post: the text carries what people type in
 * free fields (a reason, the title of a suggestion), and it is neutralized as in the embeds.
 */
export type GuardedText = 'strict' | 'typed';

/**
 * What the bot posts, edits, sends in a DM or opens as a forum post. A uuid among the users to ping
 * always throws. In the text a `<@uuid>` throws or is neutralized as `text` says. The embeds carry what people type in
 * free fields (a ticket, a suggestion, a message to translate, a Ko-fi message): every identity token in their texts
 * (title, description, fields, footer, author) is neutralized. A portal token or a `<@&uuid>` in the text is neutralized
 * too: the message goes, the uuid does not.
 */
export function guardPayload(
  payload: MessagePayloadLike,
  where: string,
  text: GuardedText = 'strict',
): MessagePayloadLike {
  if (text === 'strict') assertNoIdentityMentions(payload, where);
  else for (const id of payload.allowedMentions?.users ?? []) assertDiscordUserId(id, where);
  const embeds = payload.embeds?.map((embed) => {
    const json = JSON.stringify(embed.toJSON());
    // `<@…>`, `<@&…>` and `<portal:…>` have no quote and no backslash: the JSON stays valid.
    const safe = neutralizeIdentityTokens(json);
    return safe === json ? embed : new EmbedBuilder(JSON.parse(safe) as APIEmbed);
  });
  return {
    ...payload,
    ...(payload.content !== undefined && { content: neutralizeIdentityTokens(payload.content) }),
    ...(embeds !== undefined && { embeds }),
  };
}
