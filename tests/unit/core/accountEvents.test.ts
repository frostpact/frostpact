import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { AccountEvents } from '../../../src/core/accountEvents.ts';
import { testIdentity } from '../../helpers/people.ts';

const logger = () => ({ warn: vi.fn() }) as unknown as Logger & { warn: ReturnType<typeof vi.fn> };

describe('AccountEvents', () => {
  it('tells every listener that a user has accounts with gift codes on, even after one throws', async () => {
    const events = new AccountEvents();
    const calls: string[] = [];
    events.onGiftcodesOn('giftcodes', async (identityId) => void calls.push(`giftcodes:${identityId}`));
    events.onGiftcodesOn('broken', async () => {
      throw new Error('db down');
    });
    events.onGiftcodesOn('other', async (identityId) => void calls.push(`other:${identityId}`));
    const log = logger();
    await expect(events.giftcodesOn(testIdentity('u1'), log)).resolves.toBeUndefined();
    expect(calls).toEqual([`giftcodes:${testIdentity('u1')}`, `other:${testIdentity('u1')}`]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ module: 'broken', identityId: testIdentity('u1') }),
      'an account event listener failed',
    );
  });

  it('refuses a second listener for the same module', () => {
    const events = new AccountEvents();
    events.onGiftcodesOn('giftcodes', async () => undefined);
    expect(() => events.onGiftcodesOn('giftcodes', async () => undefined)).toThrow(/Duplicate/);
  });
});
