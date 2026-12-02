import { describe, expect, it } from 'vitest';
import type { IdentityId } from '../../../src/core/identity/types.ts';
import { chatEvent } from '../../../src/modules/bridge/live.ts';

const author = 'a0000000-0000-5000-a000-000000000001' as IdentityId;
const row = { id: 7, channelId: 'c1', authorIdentityId: author };

describe('chatEvent', () => {
  it('reaches everyone who sees the channel for a sent message', () => {
    expect(chatEvent('message', { ...row, status: 'sent' })).toEqual({
      kind: 'chat',
      type: 'message',
      channelId: 'c1',
      messageId: 7,
      onlyFor: null,
    });
  });

  it('reaches only the author while the message is sending or failed', () => {
    expect(chatEvent('edit', { ...row, status: 'sending' }).onlyFor).toBe(author);
    expect(chatEvent('delete', { ...row, status: 'failed' }).onlyFor).toBe(author);
  });
});
