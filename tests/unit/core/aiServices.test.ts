import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { AiLedger } from '../../../src/core/ai/ledger.ts';
import { PURGE_AI_CALLS_JOB, registerAiHousekeeping } from '../../../src/core/ai/services.ts';
import { UserDataRegistry } from '../../../src/core/userData.ts';
import { testIdentity } from '../../helpers/people.ts';

describe('registerAiHousekeeping', () => {
  it('purges the AI calls every day and takes a person out of them on Delete my data', async () => {
    const scheduler = { registerRecurring: vi.fn() };
    const userData = new UserDataRegistry();
    const ledger = { purge: vi.fn(async () => 3), eraseUser: vi.fn(async () => undefined) };
    const logger = { info: vi.fn(), warn: vi.fn() } as unknown as Logger;
    registerAiHousekeeping({ scheduler, userData, ledger: ledger as unknown as AiLedger, logger });
    expect(PURGE_AI_CALLS_JOB).toBe('ai.purge_calls');
    expect(scheduler.registerRecurring.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [PURGE_AI_CALLS_JOB, 86_400_000],
    ]);
    const now = new Date('2026-12-04T03:00:00Z');
    await scheduler.registerRecurring.mock.calls[0]?.[2]({}, { jobId: 1, attempt: 1, now });
    expect(ledger.purge).toHaveBeenCalledWith(now);
    expect(await userData.erase(testIdentity('u1'), logger)).toEqual([]);
    expect(ledger.eraseUser).toHaveBeenCalledWith(testIdentity('u1'));
  });
});
