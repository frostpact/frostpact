import { describe, expect, it } from 'vitest';
import { SecretBoxError } from '../../../src/core/secretBox.ts';
import { deriveKey } from '../../../src/core/web/cookies.ts';
import { WebhookVault } from '../../../src/modules/bridge/vault.ts';

const key = deriveKey('test-secret', 'bridge-webhook');

describe('WebhookVault', () => {
  it('opens what it sealed for the same channel', () => {
    const vault = new WebhookVault(key);
    const sealed = vault.seal('c1', 'tok-123');
    expect(sealed).not.toContain('tok-123');
    expect(
      vault.open({
        channelId: 'c1',
        webhookId: 'w1',
        webhookTokenEnc: sealed,
        kind: 'linked',
        parentId: null,
      }),
    ).toEqual({
      id: 'w1',
      token: 'tok-123',
    });
  });

  it('does not open the sealed text of a channel on another channel', () => {
    const vault = new WebhookVault(key);
    const sealed = vault.seal('c1', 'tok-123');
    expect(() =>
      vault.open({
        channelId: 'c2',
        webhookId: 'w1',
        webhookTokenEnc: sealed,
        kind: 'linked',
        parentId: null,
      }),
    ).toThrow(SecretBoxError);
  });

  it('does not open with another key', () => {
    const sealed = new WebhookVault(key).seal('c1', 'tok-123');
    const other = new WebhookVault(deriveKey('another-secret', 'bridge-webhook'));
    expect(() =>
      other.open({
        channelId: 'c1',
        webhookId: 'w1',
        webhookTokenEnc: sealed,
        kind: 'linked',
        parentId: null,
      }),
    ).toThrow(SecretBoxError);
  });

  it('opens a suggestion thread with its thread_id and the others without', () => {
    const vault = new WebhookVault(key);
    const sealed = vault.seal('20', 'tok-123');
    const row = { channelId: '20', webhookId: 'w1', webhookTokenEnc: sealed };
    expect(vault.open({ ...row, kind: 'suggestion', parentId: '10' })).toEqual({
      id: 'w1',
      token: 'tok-123',
      threadId: '20',
    });
    for (const [kind, parentId] of [
      ['ticket', null],
      ['linked', null],
      ['suggestion', null],
    ] as const) {
      expect(vault.open({ ...row, kind, parentId })).not.toHaveProperty('threadId');
    }
  });
});
