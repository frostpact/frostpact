import { openSecret, sealSecret } from '../../core/secretBox.ts';
import type { WebhookRef } from '../../core/gateway/types.ts';
import type { PortalChannelRow } from './repo.ts';

/** The tokens of the webhooks: sealed for their channel, opened only to call Discord. */
export class WebhookVault {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    this.key = key;
  }

  seal(channelId: string, token: string): string {
    return sealSecret(token, this.key, `portal-channel:${channelId}`);
  }

  /** SecretBoxError when it does not open (a rotated DISCORD_CLIENT_SECRET): the outbox makes a new webhook. */
  open(
    link: Pick<PortalChannelRow, 'channelId' | 'webhookId' | 'webhookTokenEnc' | 'kind' | 'parentId'>,
  ): WebhookRef {
    const token = openSecret(link.webhookTokenEnc, this.key, `portal-channel:${link.channelId}`);
    // A thread of #suggestions writes with the webhook of its forum, into the thread.
    return link.kind === 'suggestion' && link.parentId !== null
      ? { id: link.webhookId, token, threadId: link.channelId }
      : { id: link.webhookId, token };
  }
}
