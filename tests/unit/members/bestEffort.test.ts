import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { bestEffort } from '../../../src/modules/members/bestEffort.ts';

describe('bestEffort', () => {
  it('is true unless the action answers false', async () => {
    const logger = { warn: vi.fn() } as unknown as Logger;
    expect(await bestEffort(logger, 'x', async () => undefined)).toBe(true);
    expect(await bestEffort(logger, 'x', async () => 'message-id')).toBe(true);
    expect(await bestEffort(logger, 'x', async () => false)).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('swallows and logs a failure', async () => {
    const warn = vi.fn();
    const logger = { warn } as unknown as Logger;
    expect(
      await bestEffort(logger, 'nickname', async () => {
        throw new Error('boom');
      }),
    ).toBe(false);
    expect(warn).toHaveBeenCalledWith({ err: expect.any(Error) }, 'nickname failed');
  });
});
