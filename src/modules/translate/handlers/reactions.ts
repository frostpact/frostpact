import {
  DiscordAPIError,
  Events,
  RESTJSONErrorCodes,
  type Client,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from 'discord.js';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { Logger } from '../../../core/logger.ts';
import type { FlagResult, ReactionService } from '../reactionService.ts';

export interface ReactionDeps {
  guildId: string;
  flags: ReadonlyMap<string, string>;
  reactions: ReactionService;
  identities: IdentityRepo;
  logger: Logger;
}

/**
 * A reaction added anywhere the bot sees (channels, threads, forum posts): only the flags of translate.yaml count.
 * The message is read from the API only for a flag (Message Content intent of the app, as for ticket transcripts),
 * and always: without the GuildMessages intent no edit reaches the bot, so a copy in the cache of discord.js
 * (after an earlier flag or the message menu) keeps the text it had then. `fetch()` forces the request.
 */
export async function onReaction(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  deps: ReactionDeps,
): Promise<FlagResult | 'ignored'> {
  if (user.bot === true) return 'ignored';
  // A custom emoji has an id; a unicode emoji (a flag) has only its name.
  const emoji = reaction.emoji.id === null ? reaction.emoji.name : null;
  if (emoji === null || !deps.flags.has(emoji)) return 'ignored';
  if (reaction.message.guildId !== deps.guildId) return 'ignored';
  const message = await reaction.message.fetch();
  return deps.reactions.onFlag({
    identityId: await deps.identities.forDiscord(user.id),
    emoji,
    message: {
      id: message.id,
      channelId: message.channelId,
      // A bot or webhook author gets an identity too: its id is a snowflake like any other.
      authorId: await deps.identities.forDiscord(message.author.id),
      content: message.content,
    },
  });
}

/** The fetch of a message the bot cannot read: deleted after the reaction (or its channel), or Missing Access. */
const UNREADABLE: readonly unknown[] = [
  RESTJSONErrorCodes.UnknownMessage,
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.MissingAccess,
];

export function listenForFlags(client: Client, deps: ReactionDeps): void {
  client.on(Events.MessageReactionAdd, (reaction, user) => {
    onReaction(reaction, user, deps).then(
      (result) => deps.logger.debug({ messageId: reaction.message.id, result }, 'flag reaction'),
      (err: unknown) => {
        const expected = err instanceof DiscordAPIError && UNREADABLE.includes(err.code);
        deps.logger[expected ? 'warn' : 'error'](
          { err, messageId: reaction.message.id },
          'could not handle a flag reaction',
        );
      },
    );
  });
}
