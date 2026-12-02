/**
 * Discord refuses a new read of every server member for a while (gateway opcode 8 rate limited) and the bot has no
 * full copy to give instead. `retryAfterMs`: when a new read may start.
 */
export class MembersBusyError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number) {
    super(`the server members cannot be read again for ${Math.ceil(retryAfterMs / 1000)} s`);
    this.name = 'MembersBusyError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** The webhook no longer exists on Discord (deleted by hand). Carries the id, never the token. */
export class WebhookGoneError extends Error {
  readonly webhookId: string;

  constructor(webhookId: string) {
    super(`webhook ${webhookId} no longer exists`);
    this.name = 'WebhookGoneError';
    this.webhookId = webhookId;
  }
}

/** The channel no longer exists on Discord. */
export class ChannelGoneError extends Error {
  readonly channelId: string;

  constructor(channelId: string) {
    super(`channel ${channelId} no longer exists`);
    this.name = 'ChannelGoneError';
    this.channelId = channelId;
  }
}

/** Discord refused the call for lack of permissions (50013). */
export class MissingPermissionsError extends Error {
  readonly channelId: string;

  constructor(channelId: string) {
    super(`the bot lacks permissions in channel ${channelId}`);
    this.name = 'MissingPermissionsError';
    this.channelId = channelId;
  }
}

/** The channel already has the most webhooks Discord allows. */
export class TooManyWebhooksError extends Error {
  readonly channelId: string;

  constructor(channelId: string) {
    super(`channel ${channelId} has too many webhooks`);
    this.name = 'TooManyWebhooksError';
    this.channelId = channelId;
  }
}

/** Discord refused an action in an archived thread (50083): the outbox opens it and tries once more. */
export class ThreadArchivedError extends Error {
  readonly threadId: string;

  constructor(threadId: string) {
    super(`thread ${threadId} is archived`);
    this.name = 'ThreadArchivedError';
    this.threadId = threadId;
  }
}

/** The thread is locked (160005): only Manage Threads writes there; for the portal a refusal. */
export class ThreadLockedError extends Error {
  readonly threadId: string;

  constructor(threadId: string) {
    super(`thread ${threadId} is locked`);
    this.name = 'ThreadLockedError';
    this.threadId = threadId;
  }
}
