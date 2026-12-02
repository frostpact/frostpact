import { bridgeStrings } from './strings.ts';

/** Discord did not answer an edit or a delete of the portal: nothing changed, the person can try again. */
export class DiscordUnavailableError extends Error {
  constructor(cause?: unknown) {
    super(bridgeStrings.discordUnavailable, { cause });
    this.name = 'DiscordUnavailableError';
  }
}
