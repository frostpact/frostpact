import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { testIdentity } from '../../helpers/people.ts';

const logger = () => ({ warn: vi.fn() }) as unknown as Logger & { warn: ReturnType<typeof vi.fn> };

describe('UserDataRegistry', () => {
  it('runs every eraser with the user id, even after one throws', async () => {
    const registry = new UserDataRegistry();
    const calls: string[] = [];
    registry.onErase('events', async (identityId) => void calls.push(`events:${identityId}`));
    registry.onErase('suggestions', async () => {
      throw new Error('db down');
    });
    registry.onErase('giftcodes', async (identityId) => void calls.push(`giftcodes:${identityId}`));
    const log = logger();
    expect(await registry.erase(testIdentity('u1'), log)).toEqual(['suggestions']);
    expect(calls).toEqual([`events:${testIdentity('u1')}`, `giftcodes:${testIdentity('u1')}`]);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ module: 'suggestions' }),
      'could not erase user data',
    );
  });

  it('refuses a second eraser for the same module', () => {
    const registry = new UserDataRegistry();
    registry.onErase('suggestions', async () => undefined);
    expect(() => registry.onErase('suggestions', async () => undefined)).toThrow(/Duplicate/);
  });
});
